import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ActiveEngine,
  LockScreenControlMode,
  PlayerSettings,
  QueueItem,
  SponsorBlockSettings,
  SponsorSegment,
} from '../shared/types.ts';
import type { ToastMessage } from '../components/ToastStack.tsx';
import {
  registerMediaSessionHandlers,
  updateMediaMetadata,
  updatePlaybackState,
  updatePositionState,
} from '../lib/mediaSession.ts';
import {
  getCachedResolvedStream,
  prefetchAudioFromPool,
  quarantineInstance,
  resolveAudioFromPool,
  type ResolvedAudioStream,
} from '../lib/poolResolver.ts';
import { cacheUrlToOpfs, getCachedAudioBlobUrl } from '../lib/opfsCache.ts';
import { fetchSponsorSegments } from '../lib/sponsorBlock.ts';
import type { SabrSessionHandle } from '../lib/sabrFallback.ts';

export interface AudioEngineInput {
  currentTrack: QueueItem | null;
  nextTrack: QueueItem | null;
  playbackRate: number;
  lockScreenMode: LockScreenControlMode;
  playerSettings: PlayerSettings;
  sabrServerEnabled: boolean;
  sponsorBlockSettings: SponsorBlockSettings;
  sleepEndOfTrack: boolean;
  onConsumeSleepEndOfTrack: () => void;
  onAdvanceNext: (fromEnded: boolean) => QueueItem | null;
  onAdvancePrev: () => QueueItem | null;
  onSavePosition: (videoId: string, seconds: number) => void;
  onMarkHeard?: (videoId: string) => void;
  onPushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  getSavedPosition: (videoId: string) => number;
  initialPosition: number;
}

export interface AudioEngineState {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  activeEngine: ActiveEngine;
  activeInstanceLabel: string | null;
  sponsorSegments: SponsorSegment[];
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playbackError: string | null;
  allEnginesFailed: boolean;
  playTrackSync: (track: QueueItem, resumeAt?: number) => void;
  playPause: () => void;
  playCurrent: (forceStart?: number) => void;
  seekTo: (seconds: number) => void;
  skipBy: (deltaSeconds: number) => void;
  retryCurrent: () => void;
  stopForSleepTimer: () => void;
  clearError: () => void;
}

const STALL_WATCHDOG_MS = 10_000;
const MAX_POOL_FAILOVERS = 3;

export function useAudioEngine(input: AudioEngineInput): AudioEngineState {
  const {
    currentTrack,
    nextTrack,
    playbackRate,
    lockScreenMode,
    playerSettings,
    sabrServerEnabled,
    sponsorBlockSettings,
    sleepEndOfTrack,
    onConsumeSleepEndOfTrack,
    onAdvanceNext,
    onAdvancePrev,
    onSavePosition,
    onMarkHeard,
    onPushToast,
    getSavedPosition,
    initialPosition,
  } = input;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [activeEngine, setActiveEngine] = useState<ActiveEngine>(null);
  const [activeInstanceLabel, setActiveInstanceLabel] = useState<string | null>(null);
  const [sponsorSegments, setSponsorSegments] = useState<SponsorSegment[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(initialPosition);
  const [duration, setDuration] = useState(currentTrack?.duration ?? 0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [allEnginesFailed, setAllEnginesFailed] = useState(false);

  const currentTrackRef = useRef<QueueItem | null>(currentTrack);
  const shouldPlayRef = useRef(false);
  const playbackRateRef = useRef(playbackRate);
  const playerSettingsRef = useRef(playerSettings);
  const sabrServerEnabledRef = useRef(sabrServerEnabled);
  const sponsorSettingsRef = useRef(sponsorBlockSettings);
  const sponsorSegmentsRef = useRef<SponsorSegment[]>([]);
  const skippedUuidsRef = useRef<Set<string>>(new Set());
  const activeStreamRef = useRef<ResolvedAudioStream | null>(null);
  const sabrHandleRef = useRef<SabrSessionHandle | null>(null);
  const failoversRef = useRef(0);
  const triedUrlsRef = useRef<Set<string>>(new Set());
  const loadSeqRef = useRef(0);

  const sleepEndRef = useRef(sleepEndOfTrack);
  const onAdvanceNextRef = useRef(onAdvanceNext);
  const onAdvancePrevRef = useRef(onAdvancePrev);
  const onConsumeSleepRef = useRef(onConsumeSleepEndOfTrack);
  const onSavePositionRef = useRef(onSavePosition);
  const onMarkHeardRef = useRef(onMarkHeard);
  const onPushToastRef = useRef(onPushToast);
  const getSavedPositionRef = useRef(getSavedPosition);

  const lastQueueIdRef = useRef<string | null>(null);
  const lastGoodPositionRef = useRef(initialPosition);
  const pendingResumeTimeRef = useRef<number | null>(initialPosition > 1 ? initialPosition : null);
  const lastProgressWallRef = useRef(Date.now());
  const lastProgressPosRef = useRef(0);
  const lastPosSyncWallRef = useRef(0);

  currentTrackRef.current = currentTrack;
  playbackRateRef.current = playbackRate;
  playerSettingsRef.current = playerSettings;
  sabrServerEnabledRef.current = sabrServerEnabled;
  sponsorSettingsRef.current = sponsorBlockSettings;
  sponsorSegmentsRef.current = sponsorSegments;
  sleepEndRef.current = sleepEndOfTrack;
  onAdvanceNextRef.current = onAdvanceNext;
  onAdvancePrevRef.current = onAdvancePrev;
  onConsumeSleepRef.current = onConsumeSleepEndOfTrack;
  onSavePositionRef.current = onSavePosition;
  onMarkHeardRef.current = onMarkHeard;
  onPushToastRef.current = onPushToast;
  getSavedPositionRef.current = getSavedPosition;

  const disposeSabr = useCallback(() => {
    const h = sabrHandleRef.current;
    sabrHandleRef.current = null;
    if (h) void h.dispose().catch(() => {});
  }, []);

  const computeBufferedEnd = (audio: HTMLAudioElement): number => {
    try {
      const { buffered, currentTime: t } = audio;
      for (let i = 0; i < buffered.length; i += 1) {
        const start = buffered.start(i);
        const end = buffered.end(i);
        if (t >= start - 0.5 && t <= end + 0.5) return end;
      }
      if (buffered.length > 0) return buffered.end(buffered.length - 1);
    } catch {
      // ignore
    }
    return 0;
  };

  // Prefetch next queued track in the background so "ended" can advance synchronously while locked!
  useEffect(() => {
    if (nextTrack?.videoId) {
      prefetchAudioFromPool(nextTrack.videoId);
    }
  }, [nextTrack?.videoId]);

  // Fetch client-side SponsorBlock segments for current track
  useEffect(() => {
    skippedUuidsRef.current.clear();
    if (!currentTrack?.videoId || !sponsorBlockSettings.enabled || sponsorBlockSettings.categories.length === 0) {
      setSponsorSegments([]);
      return;
    }
    const controller = new AbortController();
    fetchSponsorSegments(currentTrack.videoId, sponsorBlockSettings.categories, {
      signal: controller.signal,
    })
      .then((segs) => {
        if (!controller.signal.aborted) setSponsorSegments(segs);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSponsorSegments([]);
      });
    return () => controller.abort();
  }, [currentTrack?.videoId, sponsorBlockSettings.enabled, sponsorBlockSettings.categories]);

  const startDirectSrcSync = useCallback(
    (
      track: QueueItem,
      src: string,
      engine: ActiveEngine,
      instanceLabel: string | null,
      options: { autoplay: boolean; resumeAt?: number },
    ) => {
      const audio = audioRef.current;
      if (!audio) return;
      const resumeAt = options.resumeAt && options.resumeAt > 1 ? options.resumeAt : 0;
      pendingResumeTimeRef.current = resumeAt > 0 ? resumeAt : null;
      lastGoodPositionRef.current = resumeAt;
      setCurrentTime(resumeAt);
      setDuration(track.duration || 0);
      setBufferedEnd(0);
      setPlaybackError(null);
      setAllEnginesFailed(false);
      setActiveEngine(engine);
      setActiveInstanceLabel(instanceLabel);
      setIsBuffering(options.autoplay);
      shouldPlayRef.current = options.autoplay;

      audio.src = src;
      audio.playbackRate = playbackRateRef.current;
      updateMediaMetadata(track);

      if (options.autoplay) {
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch((err) => {
            if (err?.name === 'NotAllowedError') {
              shouldPlayRef.current = false;
              setIsPlaying(false);
              setIsBuffering(false);
              updatePlaybackState('paused');
            }
          });
        }
      }
    },
    [],
  );

  const resolveAndPlay = useCallback(
    async (track: QueueItem, options: { autoplay: boolean; resumeAt?: number; isFailover?: boolean }) => {
      const mySeq = ++loadSeqRef.current;
      const audio = audioRef.current;
      if (!audio) return;

      disposeSabr();
      setIsBuffering(true);
      setPlaybackError(null);
      setAllEnginesFailed(false);
      shouldPlayRef.current = options.autoplay;
      updateMediaMetadata(track);

      const resumeAt = options.resumeAt ?? getSavedPositionRef.current(track.videoId);

      // 0) Check local OPFS cache first if enabled
      if (playerSettingsRef.current.opfsEnabled && !options.isFailover) {
        const cachedBlob = await getCachedAudioBlobUrl(track.videoId);
        if (mySeq !== loadSeqRef.current) return;
        if (cachedBlob) {
          activeStreamRef.current = null;
          startDirectSrcSync(track, cachedBlob, 'opfs', 'Local OPFS', {
            autoplay: options.autoplay,
            resumeAt,
          });
          return;
        }
      }

      // 1) Engine 1: Multi-network hedged racing pool (Piped / Invidious / Cobalt)
      try {
        const resolved = await resolveAudioFromPool(track.videoId, {
          excludeUrls: triedUrlsRef.current.size > 0 ? triedUrlsRef.current : undefined,
        });
        if (mySeq !== loadSeqRef.current) return;
        activeStreamRef.current = resolved;
        triedUrlsRef.current.add(resolved.instanceUrl);

        if (playerSettingsRef.current.cacheAudioFirst && playerSettingsRef.current.opfsEnabled) {
          onPushToastRef.current({ kind: 'info', text: 'Caching audio locally for lock-screen…' });
          const blobUrl = await cacheUrlToOpfs(track.videoId, resolved.url);
          if (mySeq !== loadSeqRef.current) return;
          if (blobUrl) {
            startDirectSrcSync(track, blobUrl, 'opfs', `${resolved.instanceName} → OPFS`, {
              autoplay: options.autoplay,
              resumeAt,
            });
            return;
          }
        }

        startDirectSrcSync(track, resolved.url, 'pool', resolved.instanceName, {
          autoplay: options.autoplay,
          resumeAt,
        });

        // Opportunistically cache active track to OPFS in background for brief drop resilience
        if (playerSettingsRef.current.opfsEnabled && !playerSettingsRef.current.cacheAudioFirst) {
          void cacheUrlToOpfs(track.videoId, resolved.url);
        }
        return;
      } catch (poolErr) {
        if (mySeq !== loadSeqRef.current) return;
        const poolReason = poolErr instanceof Error ? poolErr.message : 'Pool unavailable.';

        // 2) Engine 2: Lazy-loaded Client-side Onesie/SABR v2 via locked-down /api/relay
        const relayKey = playerSettingsRef.current.relayKey.trim();
        if (sabrServerEnabledRef.current && relayKey) {
          try {
            onPushToastRef.current({ kind: 'info', text: 'Public pool failed — trying Relay fallback…' });
            const mod = await import('../lib/sabrFallback.ts');
            if (mySeq !== loadSeqRef.current) return;
            const handle = await mod.startSabrFallback(audio, {
              videoId: track.videoId,
              relayKey,
              cacheFirst: playerSettingsRef.current.cacheAudioFirst,
            });
            if (mySeq !== loadSeqRef.current) {
              await handle.dispose().catch(() => {});
              return;
            }
            sabrHandleRef.current = handle;
            activeStreamRef.current = null;
            setActiveEngine('relay');
            setActiveInstanceLabel(handle.mode === 'opfs-blob' ? 'Relay → OPFS' : 'Relay · SABR');
            pendingResumeTimeRef.current = resumeAt > 1 ? resumeAt : null;
            audio.playbackRate = playbackRateRef.current;
            if (options.autoplay) {
              const p = audio.play();
              if (p && typeof p.catch === 'function') p.catch(() => {});
            }
            return;
          } catch (relayErr) {
            if (mySeq !== loadSeqRef.current) return;
            const relayReason = relayErr instanceof Error ? relayErr.message : 'Relay fallback failed.';
            shouldPlayRef.current = false;
            setIsPlaying(false);
            setIsBuffering(false);
            setActiveEngine(null);
            setActiveInstanceLabel(null);
            setAllEnginesFailed(true);
            setPlaybackError(`${poolReason} Relay: ${relayReason}`);
            updatePlaybackState('paused');
            return;
          }
        }

        // All available engines exhausted
        shouldPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        setActiveEngine(null);
        setActiveInstanceLabel(null);
        setAllEnginesFailed(true);
        setPlaybackError(
          relayKey
            ? `${poolReason} Relay is disabled on this server.`
            : `${poolReason} Add a Relay key in Settings or open in YouTube.`,
        );
        updatePlaybackState('paused');
      }
    },
    [disposeSabr, startDirectSrcSync],
  );

  const playTrackSync = useCallback(
    (track: QueueItem, resumeAt?: number) => {
      lastQueueIdRef.current = track.queueId;
      currentTrackRef.current = track;
      failoversRef.current = 0;
      triedUrlsRef.current.clear();
      const targetPos =
        typeof resumeAt === 'number' && Number.isFinite(resumeAt)
          ? resumeAt
          : getSavedPositionRef.current(track.videoId);

      // Synchronous path when next/selected track URL is already pre-resolved in pool cache!
      const cached = getCachedResolvedStream(track.videoId);
      if (cached && !playerSettingsRef.current.cacheAudioFirst) {
        activeStreamRef.current = cached;
        triedUrlsRef.current.add(cached.instanceUrl);
        startDirectSrcSync(track, cached.url, 'pool', cached.instanceName, {
          autoplay: true,
          resumeAt: targetPos,
        });
        if (playerSettingsRef.current.opfsEnabled) {
          void cacheUrlToOpfs(track.videoId, cached.url);
        }
        return;
      }

      void resolveAndPlay(track, { autoplay: true, resumeAt: targetPos });
    },
    [resolveAndPlay, startDirectSrcSync],
  );

  const triggerFailover = useCallback(() => {
    const audio = audioRef.current;
    const track = currentTrackRef.current;
    if (!audio || !track || !shouldPlayRef.current) return;

    const savedPos =
      Number.isFinite(audio.currentTime) && audio.currentTime > 0
        ? audio.currentTime
        : lastGoodPositionRef.current;
    lastGoodPositionRef.current = savedPos;
    onSavePositionRef.current(track.videoId, savedPos);

    if (activeStreamRef.current) {
      quarantineInstance(
        activeStreamRef.current.instanceUrl,
        activeStreamRef.current.instanceKind,
        'Playback error or stall',
        null,
      );
      activeStreamRef.current = null;
    }

    if (failoversRef.current >= MAX_POOL_FAILOVERS) {
      shouldPlayRef.current = false;
      setIsPlaying(false);
      setIsBuffering(false);
      setAllEnginesFailed(true);
      setPlaybackError('Stream interrupted across multiple providers.');
      updatePlaybackState('paused');
      return;
    }

    failoversRef.current += 1;
    void resolveAndPlay(track, { autoplay: true, resumeAt: savedPos, isFailover: true });
  }, [resolveAndPlay]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    if (!currentTrack) {
      lastQueueIdRef.current = null;
      disposeSabr();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
      setActiveEngine(null);
      setActiveInstanceLabel(null);
      setIsPlaying(false);
      setIsBuffering(false);
      setCurrentTime(0);
      setDuration(0);
      setBufferedEnd(0);
      setPlaybackError(null);
      setAllEnginesFailed(false);
      updateMediaMetadata(null);
      return;
    }

    if (lastQueueIdRef.current === currentTrack.queueId) return;

    const isInitialMountRestore = lastQueueIdRef.current === null;
    lastQueueIdRef.current = currentTrack.queueId;
    failoversRef.current = 0;
    triedUrlsRef.current.clear();

    const resumeAt = isInitialMountRestore
      ? Math.max(initialPosition, getSavedPositionRef.current(currentTrack.videoId))
      : getSavedPositionRef.current(currentTrack.videoId);

    setCurrentTime(resumeAt > 1 ? resumeAt : 0);
    setDuration(currentTrack.duration || 0);
    updateMediaMetadata(currentTrack);

    if (!isInitialMountRestore) {
      void resolveAndPlay(currentTrack, { autoplay: true, resumeAt });
    }
  }, [currentTrack, initialPosition, disposeSabr, resolveAndPlay]);

  // Persist position on pagehide / hidden
  useEffect(() => {
    const persist = () => {
      const audio = audioRef.current;
      const track = currentTrackRef.current;
      if (!audio || !track) return;
      const t = Number.isFinite(audio.currentTime) ? audio.currentTime : lastGoodPositionRef.current;
      if (t > 0) onSavePositionRef.current(track.videoId, t);
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') persist();
    };
    window.addEventListener('pagehide', persist);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', persist);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  // Native <audio> lifecycle listeners
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration);
      if (pendingResumeTimeRef.current !== null && pendingResumeTimeRef.current > 0) {
        const target = pendingResumeTimeRef.current;
        pendingResumeTimeRef.current = null;
        try {
          audio.currentTime =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? Math.min(target, Math.max(0, audio.duration - 1))
              : target;
        } catch {
          // ignore
        }
      }
      audio.playbackRate = playbackRateRef.current;
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentTrackRef.current?.duration ?? 0,
        position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handlePlay = () => {
      shouldPlayRef.current = true;
      setIsPlaying(true);
      setIsBuffering(false);
      setPlaybackError(null);
      setAllEnginesFailed(false);
      failoversRef.current = 0;
      lastProgressWallRef.current = Date.now();
      lastProgressPosRef.current = audio.currentTime || 0;
      updatePlaybackState('playing');
    };

    const handlePlaying = () => {
      setIsPlaying(true);
      setIsBuffering(false);
      failoversRef.current = 0;
      lastProgressWallRef.current = Date.now();
      lastProgressPosRef.current = audio.currentTime || 0;
      updatePlaybackState('playing');
    };

    const handlePause = () => {
      setIsPlaying(false);
      setIsBuffering(false);
      updatePlaybackState('paused');
      const track = currentTrackRef.current;
      if (track && Number.isFinite(audio.currentTime)) {
        onSavePositionRef.current(track.videoId, audio.currentTime);
      }
    };

    const handleWaiting = () => {
      if (shouldPlayRef.current) setIsBuffering(true);
    };

    const handleTimeUpdate = () => {
      const t = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      const d =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : currentTrackRef.current?.duration ?? 0;

      // Client-side SponsorBlock auto-skip with Undo toast
      if (sponsorSettingsRef.current.enabled && sponsorSegmentsRef.current.length > 0 && !audio.paused) {
        const hit = sponsorSegmentsRef.current.find(
          (seg) =>
            !skippedUuidsRef.current.has(seg.uuid) && t >= seg.start && t < seg.end - 0.5,
        );
        if (hit) {
          skippedUuidsRef.current.add(hit.uuid);
          const jumpFrom = t;
          try {
            audio.currentTime = Math.min(hit.end, d > 0 ? d - 0.5 : hit.end);
          } catch {
            // ignore
          }
          onPushToastRef.current({
            kind: 'info',
            text: `Skipped ${hit.category.replace('_', ' ')} segment.`,
            actionLabel: 'Undo',
            onAction: () => {
              if (audioRef.current) {
                audioRef.current.currentTime = jumpFrom;
              }
            },
          });
        }
      }

      if (Math.abs(t - lastProgressPosRef.current) > 0.1) {
        lastProgressPosRef.current = t;
        lastProgressWallRef.current = Date.now();
      }
      lastGoodPositionRef.current = t;
      setCurrentTime(t);
      if (d > 0) setDuration(d);
      setBufferedEnd(computeBufferedEnd(audio));

      const now = Date.now();
      if (now - lastPosSyncWallRef.current >= 1500) {
        lastPosSyncWallRef.current = now;
        const track = currentTrackRef.current;
        if (track) onSavePositionRef.current(track.videoId, t);
        updatePositionState({ duration: d, position: t, playbackRate: audio.playbackRate || 1 });
      }
    };

    const handleProgress = () => setBufferedEnd(computeBufferedEnd(audio));
    const handleSeeked = () => {
      const t = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      lastGoodPositionRef.current = t;
      setCurrentTime(t);
      lastProgressWallRef.current = Date.now();
      lastProgressPosRef.current = t;
      const track = currentTrackRef.current;
      if (track) onSavePositionRef.current(track.videoId, t);
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentTrackRef.current?.duration ?? 0,
        position: t,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handleEnded = () => {
      const finished = currentTrackRef.current;
      if (finished) {
        onMarkHeardRef.current?.(finished.videoId);
        onSavePositionRef.current(finished.videoId, 0);
      }

      if (sleepEndRef.current) {
        onConsumeSleepRef.current();
        shouldPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        updatePlaybackState('paused');
        onPushToastRef.current({ kind: 'info', text: 'Sleep timer paused playback.' });
        return;
      }

      const next = onAdvanceNextRef.current(true);
      if (!next) {
        shouldPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        updatePlaybackState('none');
        return;
      }

      lastQueueIdRef.current = next.queueId;
      currentTrackRef.current = next;
      failoversRef.current = 0;
      triedUrlsRef.current.clear();

      // CRITICAL for iOS lock-screen: if next track is pre-resolved, set .src and call .play() synchronously!
      const preResolved = getCachedResolvedStream(next.videoId);
      if (preResolved) {
        activeStreamRef.current = preResolved;
        triedUrlsRef.current.add(preResolved.instanceUrl);
        startDirectSrcSync(next, preResolved.url, 'pool', preResolved.instanceName, {
          autoplay: true,
          resumeAt: getSavedPositionRef.current(next.videoId),
        });
        return;
      }

      // Otherwise resolve asynchronously (may require screen wake on iOS if pool cache was cold)
      void resolveAndPlay(next, {
        autoplay: true,
        resumeAt: getSavedPositionRef.current(next.videoId),
      });
    };

    const handleError = () => {
      if (!audio.getAttribute('src')) return;
      triggerFailover();
    };

    const handleStalled = () => {
      if (!shouldPlayRef.current || audio.paused) return;
      if (
        Date.now() - lastProgressWallRef.current >= STALL_WATCHDOG_MS &&
        audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
      ) {
        triggerFailover();
      }
    };

    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('play', handlePlay);
    audio.addEventListener('playing', handlePlaying);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('waiting', handleWaiting);
    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('progress', handleProgress);
    audio.addEventListener('seeked', handleSeeked);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);
    audio.addEventListener('stalled', handleStalled);

    const watchdog = window.setInterval(() => {
      if (!shouldPlayRef.current || audio.paused) return;
      if (
        audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA &&
        Date.now() - lastProgressWallRef.current >= STALL_WATCHDOG_MS
      ) {
        triggerFailover();
      }
    }, 3000);

    return () => {
      window.clearInterval(watchdog);
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('playing', handlePlaying);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('waiting', handleWaiting);
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('progress', handleProgress);
      audio.removeEventListener('seeked', handleSeeked);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('stalled', handleStalled);
    };
  }, [resolveAndPlay, startDirectSrcSync, triggerFailover]);

  const playCurrent = useCallback(
    (forceStart?: number) => {
      const audio = audioRef.current;
      const track = currentTrackRef.current;
      if (!audio || !track) return;
      if (typeof forceStart === 'number' && Number.isFinite(forceStart)) {
        try {
          audio.currentTime = Math.max(0, forceStart);
        } catch {
          pendingResumeTimeRef.current = Math.max(0, forceStart);
        }
      }
      if (!audio.getAttribute('src')) {
        void resolveAndPlay(track, {
          autoplay: true,
          resumeAt: forceStart ?? getSavedPositionRef.current(track.videoId),
        });
        return;
      }
      shouldPlayRef.current = true;
      setPlaybackError(null);
      audio.playbackRate = playbackRateRef.current;
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(() => triggerFailover());
    },
    [resolveAndPlay, triggerFailover],
  );

  const playPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrackRef.current) return;
    if (audio.paused) playCurrent();
    else {
      shouldPlayRef.current = false;
      audio.pause();
    }
  }, [playCurrent]);

  const seekTo = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const max =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : currentTrackRef.current?.duration ?? seconds;
    const clamped = Math.max(0, Math.min(seconds, max > 0 ? max : seconds));
    try {
      audio.currentTime = clamped;
    } catch {
      pendingResumeTimeRef.current = clamped;
    }
    lastGoodPositionRef.current = clamped;
    setCurrentTime(clamped);
    const track = currentTrackRef.current;
    if (track) onSavePositionRef.current(track.videoId, clamped);
  }, []);

  const skipBy = useCallback(
    (deltaSeconds: number) => {
      const audio = audioRef.current;
      const base = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : lastGoodPositionRef.current;
      seekTo(base + deltaSeconds);
    },
    [seekTo],
  );

  const retryCurrent = useCallback(() => {
    const track = currentTrackRef.current;
    if (!track) return;
    failoversRef.current = 0;
    triedUrlsRef.current.clear();
    void resolveAndPlay(track, { autoplay: true, resumeAt: lastGoodPositionRef.current });
  }, [resolveAndPlay]);

  const stopForSleepTimer = useCallback(() => {
    shouldPlayRef.current = false;
    audioRef.current?.pause();
    setIsPlaying(false);
    setIsBuffering(false);
    updatePlaybackState('paused');
    onPushToastRef.current({ kind: 'info', text: 'Sleep timer paused playback.' });
  }, []);

  useEffect(() => {
    return registerMediaSessionHandlers(
      {
        onPlay: () => playCurrent(),
        onPause: () => {
          shouldPlayRef.current = false;
          audioRef.current?.pause();
        },
        onSeekBackward: (offset) => skipBy(-offset),
        onSeekForward: (offset) => skipBy(offset),
        onSeekTo: (time) => seekTo(time),
        onPreviousTrack: () => {
          const audio = audioRef.current;
          if (audio && audio.currentTime > 4) {
            seekTo(0);
            return;
          }
          const prev = onAdvancePrevRef.current();
          if (prev) playTrackSync(prev, getSavedPositionRef.current(prev.videoId));
        },
        onNextTrack: () => {
          const next = onAdvanceNextRef.current(false);
          if (next) playTrackSync(next, getSavedPositionRef.current(next.videoId));
        },
      },
      lockScreenMode,
    );
  }, [lockScreenMode, playCurrent, skipBy, seekTo, playTrackSync]);

  return {
    audioRef,
    activeEngine,
    activeInstanceLabel,
    sponsorSegments,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    playbackError,
    allEnginesFailed,
    playTrackSync,
    playPause,
    playCurrent,
    seekTo,
    skipBy,
    retryCurrent,
    stopForSleepTimer,
    clearError: () => {
      setPlaybackError(null);
      setAllEnginesFailed(false);
    },
  };
}
