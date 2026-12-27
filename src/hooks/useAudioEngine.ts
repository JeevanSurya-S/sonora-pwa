import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SPONSORBLOCK_CATEGORY_META,
  type QueueItem,
  type RepeatMode,
  type SponsorBlockSettings,
  type SponsorSegment,
} from '../shared/types.ts';
import { formatTimeShort } from '../shared/format.ts';
import { buildStreamUrl, fetchSegments, probeStreamFailure } from '../lib/api.ts';
import {
  registerMediaSessionHandlers,
  updateMediaMetadata,
  updatePlaybackState,
  updatePositionState,
} from '../lib/mediaSession.ts';

export interface ToastMessage {
  id: string;
  kind: 'error' | 'info';
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface AudioEngineInput {
  currentTrack: QueueItem | null;
  currentIndex: number;
  queueLength: number;
  repeat: RepeatMode;
  playbackRate: number;
  sponsorBlock: SponsorBlockSettings;
  sleepEndOfTrack: boolean;
  onConsumeSleepEndOfTrack: () => void;
  onAdvanceNext: (fromEnded: boolean) => QueueItem | null;
  onAdvancePrev: () => QueueItem | null;
  onSavePosition: (seconds: number) => void;
  onMarkHeard?: (videoId: string) => void;
  onPushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  initialPosition: number;
}

export interface AudioEngineState {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  streamError: string | null;
  streamModeLabel: string;
  segments: SponsorSegment[];
  strictApplied: boolean;
  playPause: () => void;
  playCurrent: (forceStart?: number) => void;
  seekTo: (seconds: number, userInitiated?: boolean) => void;
  skipBy: (deltaSeconds: number) => void;
  retryCurrent: () => void;
  stopForSleepTimer: () => void;
  clearError: () => void;
}

const MAX_RECOVERY_ATTEMPTS = 3;
const RECOVERY_DELAYS_MS = [800, 2000, 4000];
const STALL_WATCHDOG_MS = 8500;

export function useAudioEngine(input: AudioEngineInput): AudioEngineState {
  const {
    currentTrack,
    playbackRate,
    sponsorBlock,
    sleepEndOfTrack,
    onConsumeSleepEndOfTrack,
    onAdvanceNext,
    onAdvancePrev,
    onSavePosition,
    onMarkHeard,
    onPushToast,
    initialPosition,
  } = input;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(initialPosition);
  const [duration, setDuration] = useState(currentTrack?.duration ?? 0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [streamModeLabel, setStreamModeLabel] = useState<string>('M4A · Range');
  const [segments, setSegments] = useState<SponsorSegment[]>([]);
  const [strictApplied, setStrictApplied] = useState(false);

  // Refs prevent stale closures inside native DOM & MediaSession listeners
  const currentTrackRef = useRef<QueueItem | null>(currentTrack);
  const shouldPlayRef = useRef(false);
  const playbackRateRef = useRef(playbackRate);
  const sponsorBlockRef = useRef(sponsorBlock);
  const segmentsRef = useRef<SponsorSegment[]>([]);
  const strictAppliedRef = useRef(false);
  const sleepEndRef = useRef(sleepEndOfTrack);
  const onAdvanceNextRef = useRef(onAdvanceNext);
  const onAdvancePrevRef = useRef(onAdvancePrev);
  const onConsumeSleepRef = useRef(onConsumeSleepEndOfTrack);
  const onSavePositionRef = useRef(onSavePosition);
  const onMarkHeardRef = useRef(onMarkHeard);
  const onPushToastRef = useRef(onPushToast);

  const lastQueueIdRef = useRef<string | null>(null);
  const lastGoodPositionRef = useRef(initialPosition);
  const pendingResumeTimeRef = useRef<number | null>(initialPosition > 1 ? initialPosition : null);
  const recoveryAttemptsRef = useRef(0);
  const recoveryTimerRef = useRef<number | null>(null);
  const lastProgressWallRef = useRef(Date.now());
  const lastProgressPosRef = useRef(0);
  const lastPosSyncWallRef = useRef(0);
  const lastSkippedUuidRef = useRef<string | null>(null);
  const bypassedUuidsRef = useRef<Set<string>>(new Set());
  const activeStreamUrlRef = useRef<string>('');
  const strictKeyRef = useRef<string>('');
  const heardSecondsRef = useRef(0);
  const heardMarkedForQueueIdRef = useRef<string | null>(null);
  const lastHeardTickPosRef = useRef(0);

  currentTrackRef.current = currentTrack;
  playbackRateRef.current = playbackRate;
  sponsorBlockRef.current = sponsorBlock;
  segmentsRef.current = segments;
  strictAppliedRef.current = strictApplied;
  sleepEndRef.current = sleepEndOfTrack;
  onAdvanceNextRef.current = onAdvanceNext;
  onAdvancePrevRef.current = onAdvancePrev;
  onConsumeSleepRef.current = onConsumeSleepEndOfTrack;
  onSavePositionRef.current = onSavePosition;
  onMarkHeardRef.current = onMarkHeard;
  onPushToastRef.current = onPushToast;

  const clearRecoveryTimer = () => {
    if (recoveryTimerRef.current !== null) {
      window.clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  };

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

  const attachAndPlayTrack = useCallback(
    (track: QueueItem, options: { autoplay: boolean; refresh?: boolean; attempt?: number; resumeAt?: number }) => {
      const audio = audioRef.current;
      if (!audio) return;

      clearRecoveryTimer();
      const sb = sponsorBlockRef.current;
      const useStrict = sb.enabled && sb.strictLockScreenMode && sb.categories.length > 0;
      const url = buildStreamUrl(track.videoId, {
        refresh: options.refresh,
        attempt: options.attempt,
        startSeconds: options.resumeAt,
        strictSponsorBlock: useStrict,
        categories: sb.categories,
      });

      activeStreamUrlRef.current = url;
      pendingResumeTimeRef.current = options.resumeAt && options.resumeAt > 0.5 ? options.resumeAt : null;
      setStreamModeLabel(useStrict ? 'SB Strict · M4A' : 'M4A · Range');
      setStreamError(null);
      setIsBuffering(options.autoplay);
      shouldPlayRef.current = options.autoplay;

      audio.src = url;
      audio.playbackRate = playbackRateRef.current;
      audio.load();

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

  const triggerRecovery = useCallback(
    async (reason: 'error' | 'stalled') => {
      const audio = audioRef.current;
      const track = currentTrackRef.current;
      if (!audio || !track || !shouldPlayRef.current) return;
      if (recoveryTimerRef.current !== null) return;

      const savedPos =
        Number.isFinite(audio.currentTime) && audio.currentTime > 0
          ? audio.currentTime
          : lastGoodPositionRef.current;
      lastGoodPositionRef.current = savedPos;

      // On hard error, probe HTTP status first so non-retryable DRM/private errors stop immediately
      if (reason === 'error' && activeStreamUrlRef.current) {
        const probe = await probeStreamFailure(activeStreamUrlRef.current);
        if (probe.error && !probe.error.retryable) {
          shouldPlayRef.current = false;
          setIsPlaying(false);
          setIsBuffering(false);
          setStreamError(probe.error.message);
          updatePlaybackState('paused');
          onPushToastRef.current({ kind: 'error', text: probe.error.message });
          return;
        }
        if (probe.mode === 'ffmpeg-adts-aac') {
          setStreamModeLabel('AAC · Live');
        } else if (probe.mode === 'sponsorblock-strict-m4a') {
          setStreamModeLabel('SB Strict · M4A');
          setStrictApplied(true);
        }
      }

      if (recoveryAttemptsRef.current >= MAX_RECOVERY_ATTEMPTS) {
        shouldPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        const msg = 'Audio stream disconnected. Tap Retry to resume.';
        setStreamError(msg);
        updatePlaybackState('paused');
        onPushToastRef.current({ kind: 'error', text: msg });
        return;
      }

      const attempt = recoveryAttemptsRef.current + 1;
      recoveryAttemptsRef.current = attempt;
      const delayMs = RECOVERY_DELAYS_MS[attempt - 1] ?? 4000;
      setIsBuffering(true);

      recoveryTimerRef.current = window.setTimeout(() => {
        recoveryTimerRef.current = null;
        if (!currentTrackRef.current || currentTrackRef.current.queueId !== track.queueId) return;
        attachAndPlayTrack(track, {
          autoplay: true,
          refresh: true,
          attempt,
          resumeAt: savedPos,
        });
      }, delayMs);
    },
    [attachAndPlayTrack],
  );

  // Sync playback rate onto the single persistent <audio> element
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = playbackRate;
    updatePositionState({
      duration: Number.isFinite(audio.duration) ? audio.duration : duration,
      position: Number.isFinite(audio.currentTime) ? audio.currentTime : currentTime,
      playbackRate,
    });
  }, [playbackRate, duration, currentTime]);

  // Fetch SponsorBlock segments whenever track or SponsorBlock settings change
  useEffect(() => {
    if (!currentTrack || !sponsorBlock.enabled || sponsorBlock.categories.length === 0) {
      setSegments([]);
      setStrictApplied(false);
      return;
    }

    const controller = new AbortController();
    fetchSegments(currentTrack.videoId, sponsorBlock.categories, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setSegments(res.segments);
        const willBeStrict = sponsorBlock.strictLockScreenMode && res.segments.length > 0;
        setStrictApplied(willBeStrict);
        if (willBeStrict) {
          setStreamModeLabel('SB Strict · M4A');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setSegments([]);
          setStrictApplied(false);
        }
      });

    return () => controller.abort();
  }, [currentTrack?.videoId, sponsorBlock.enabled, sponsorBlock.strictLockScreenMode, sponsorBlock.categories.join(',')]);

  // Reload active track if Strict Lock-Screen Mode toggle or its categories change mid-session
  useEffect(() => {
    const key = `${sponsorBlock.enabled && sponsorBlock.strictLockScreenMode ? '1' : '0'}:${sponsorBlock.categories.slice().sort().join(',')}`;
    if (!strictKeyRef.current) {
      strictKeyRef.current = key;
      return;
    }
    if (strictKeyRef.current === key) return;
    const prevStrict = strictKeyRef.current.startsWith('1:');
    strictKeyRef.current = key;
    const nextStrict = key.startsWith('1:');
    if (currentTrackRef.current && (prevStrict || nextStrict)) {
      const audio = audioRef.current;
      const resumeAt = audio && audio.currentTime > 1 ? audio.currentTime : 0;
      attachAndPlayTrack(currentTrackRef.current, {
        autoplay: shouldPlayRef.current,
        resumeAt: nextStrict ? 0 : resumeAt,
      });
    }
  }, [sponsorBlock.enabled, sponsorBlock.strictLockScreenMode, sponsorBlock.categories.join(','), attachAndPlayTrack]);

  // Load new track when currentQueueId changes (avoid double-load after synchronous ended advance)
  useEffect(() => {
    if (!currentTrack) {
      lastQueueIdRef.current = null;
      clearRecoveryTimer();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
      setIsPlaying(false);
      setIsBuffering(false);
      setCurrentTime(0);
      setDuration(0);
      setBufferedEnd(0);
      setStreamError(null);
      updateMediaMetadata(null);
      return;
    }

    if (lastQueueIdRef.current === currentTrack.queueId) {
      return;
    }

    const isInitialMountRestore = lastQueueIdRef.current === null && initialPosition > 1;
    lastQueueIdRef.current = currentTrack.queueId;
    recoveryAttemptsRef.current = 0;
    lastSkippedUuidRef.current = null;
    bypassedUuidsRef.current.clear();
    heardSecondsRef.current = 0;
    heardMarkedForQueueIdRef.current = null;
    lastHeardTickPosRef.current = isInitialMountRestore ? initialPosition : 0;
    setDuration(currentTrack.duration);
    setCurrentTime(isInitialMountRestore ? initialPosition : 0);
    setBufferedEnd(0);
    lastGoodPositionRef.current = isInitialMountRestore ? initialPosition : 0;

    attachAndPlayTrack(currentTrack, {
      autoplay: !isInitialMountRestore,
      resumeAt: isInitialMountRestore ? initialPosition : undefined,
    });
  }, [currentTrack, initialPosition, attachAndPlayTrack]);

  // Attach native HTML5 <audio> lifecycle listeners ONCE
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleLoadedMetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
      if (pendingResumeTimeRef.current !== null && pendingResumeTimeRef.current > 0) {
        const target = pendingResumeTimeRef.current;
        pendingResumeTimeRef.current = null;
        try {
          audio.currentTime =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? Math.min(target, Math.max(0, audio.duration - 0.5))
              : target;
        } catch {
          // ignore if seekable not ready yet
        }
      }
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
      setStreamError(null);
      recoveryAttemptsRef.current = 0;
      lastProgressWallRef.current = Date.now();
      lastProgressPosRef.current = audio.currentTime || 0;
      updatePlaybackState('playing');
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentTrackRef.current?.duration ?? 0,
        position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handlePlaying = () => {
      setIsPlaying(true);
      setIsBuffering(false);
      recoveryAttemptsRef.current = 0;
      lastProgressWallRef.current = Date.now();
      lastProgressPosRef.current = audio.currentTime || 0;
      updatePlaybackState('playing');
    };

    const handlePause = () => {
      setIsPlaying(false);
      setIsBuffering(false);
      updatePlaybackState('paused');
      if (Number.isFinite(audio.currentTime)) {
        onSavePositionRef.current(audio.currentTime);
      }
    };

    const handleWaiting = () => {
      if (shouldPlayRef.current) setIsBuffering(true);
    };

    const handleTimeUpdate = () => {
      const t = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : currentTrackRef.current?.duration ?? 0;

      if (Math.abs(t - lastProgressPosRef.current) > 0.1) {
        lastProgressPosRef.current = t;
        lastProgressWallRef.current = Date.now();
      }
      // Track real accumulated playback time (seeks > 3s are ignored so jumping ahead doesn't falsely mark Heard)
      if (shouldPlayRef.current && currentTrackRef.current) {
        const delta = t - lastHeardTickPosRef.current;
        if (delta > 0 && delta < 3) {
          heardSecondsRef.current += delta;
        }
        lastHeardTickPosRef.current = t;
        if (
          heardSecondsRef.current >= 15 &&
          heardMarkedForQueueIdRef.current !== currentTrackRef.current.queueId
        ) {
          heardMarkedForQueueIdRef.current = currentTrackRef.current.queueId;
          onMarkHeardRef.current?.(currentTrackRef.current.videoId);
        }
      }
      lastGoodPositionRef.current = t;
      setCurrentTime(t);
      if (d > 0) setDuration(d);
      setBufferedEnd(computeBufferedEnd(audio));

      // Client-side SponsorBlock auto-skip (skipped when Strict Lock-Screen Mode already removed them server-side)
      const sb = sponsorBlockRef.current;
      if (sb.enabled && !strictAppliedRef.current && segmentsRef.current.length > 0 && shouldPlayRef.current) {
        for (const seg of segmentsRef.current) {
          if (!sb.categories.includes(seg.category)) continue;
          if (bypassedUuidsRef.current.has(seg.uuid)) continue;
          if (t >= seg.start && t < seg.end - 0.15) {
            if (lastSkippedUuidRef.current !== seg.uuid) {
              lastSkippedUuidRef.current = seg.uuid;
              const jumpTo = d > 0 ? Math.min(seg.end, d) : seg.end;
              try {
                audio.currentTime = jumpTo;
              } catch {
                break;
              }
              const meta = SPONSORBLOCK_CATEGORY_META[seg.category];
              const savedSec = Math.max(1, Math.round(seg.end - seg.start));
              onPushToastRef.current({
                kind: 'info',
                text: `Skipped ${meta.shortLabel.toLowerCase()} · ${formatTimeShort(savedSec)}`,
                actionLabel: 'Undo',
                onAction: () => {
                  bypassedUuidsRef.current.add(seg.uuid);
                  const el = audioRef.current;
                  if (el) {
                    el.currentTime = Math.max(0, seg.start);
                  }
                },
              });
            }
            break;
          }
        }
      }

      const now = Date.now();
      if (now - lastPosSyncWallRef.current >= 1000) {
        lastPosSyncWallRef.current = now;
        onSavePositionRef.current(t);
        updatePositionState({
          duration: d,
          position: t,
          playbackRate: audio.playbackRate || 1,
        });
      }
    };

    const handleProgress = () => {
      setBufferedEnd(computeBufferedEnd(audio));
    };

    const handleSeeked = () => {
      const t = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      lastGoodPositionRef.current = t;
      setCurrentTime(t);
      lastProgressWallRef.current = Date.now();
      lastProgressPosRef.current = t;
      lastHeardTickPosRef.current = t;
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentTrackRef.current?.duration ?? 0,
        position: t,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handleRateChange = () => {
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentTrackRef.current?.duration ?? 0,
        position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handleEnded = () => {
      if (currentTrackRef.current) {
        onMarkHeardRef.current?.(currentTrackRef.current.videoId);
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

      // CRITICAL for iOS lock-screen background playback:
      // Update .src and call .play() synchronously on the EXACT SAME <audio> element!
      const nextTrack = onAdvanceNextRef.current(true);
      if (!nextTrack) {
        shouldPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        updatePlaybackState('none');
        return;
      }

      lastQueueIdRef.current = nextTrack.queueId;
      currentTrackRef.current = nextTrack;
      recoveryAttemptsRef.current = 0;
      lastSkippedUuidRef.current = null;
      bypassedUuidsRef.current.clear();
      heardSecondsRef.current = 0;
      heardMarkedForQueueIdRef.current = null;
      lastHeardTickPosRef.current = 0;
      lastGoodPositionRef.current = 0;
      pendingResumeTimeRef.current = null;
      setCurrentTime(0);
      setDuration(nextTrack.duration);
      setBufferedEnd(0);
      setStreamError(null);
      setIsBuffering(true);
      shouldPlayRef.current = true;

      const sb = sponsorBlockRef.current;
      const useStrict = sb.enabled && sb.strictLockScreenMode && sb.categories.length > 0;
      const nextUrl = buildStreamUrl(nextTrack.videoId, {
        strictSponsorBlock: useStrict,
        categories: sb.categories,
      });
      activeStreamUrlRef.current = nextUrl;

      audio.src = nextUrl;
      audio.playbackRate = playbackRateRef.current;
      updateMediaMetadata(nextTrack);
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          void triggerRecovery('error');
        });
      }
    };

    const handleError = () => {
      if (!audio.getAttribute('src')) return;
      void triggerRecovery('error');
    };

    const handleStalled = () => {
      if (!shouldPlayRef.current || audio.paused) return;
      // Only recover on stall when buffer isn't advancing
      const stalledLongEnough = Date.now() - lastProgressWallRef.current >= STALL_WATCHDOG_MS;
      if (stalledLongEnough && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
        void triggerRecovery('stalled');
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
    audio.addEventListener('ratechange', handleRateChange);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);
    audio.addEventListener('stalled', handleStalled);

    // Watchdog interval handles silent iOS network freezes where 'stalled' fires only once
    const watchdog = window.setInterval(() => {
      if (!shouldPlayRef.current || audio.paused) return;
      if (
        audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA &&
        Date.now() - lastProgressWallRef.current >= STALL_WATCHDOG_MS
      ) {
        void triggerRecovery('stalled');
      }
    }, 2500);

    return () => {
      window.clearInterval(watchdog);
      clearRecoveryTimer();
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('playing', handlePlaying);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('waiting', handleWaiting);
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('progress', handleProgress);
      audio.removeEventListener('seeked', handleSeeked);
      audio.removeEventListener('ratechange', handleRateChange);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('stalled', handleStalled);
    };
  }, [triggerRecovery]);

  const playCurrent = useCallback(
    (forceStart?: number) => {
      const audio = audioRef.current;
      const track = currentTrackRef.current;
      if (!audio || !track) return;
      if (typeof forceStart === 'number' && Number.isFinite(forceStart)) {
        audio.currentTime = Math.max(0, forceStart);
      }
      if (!audio.getAttribute('src')) {
        attachAndPlayTrack(track, { autoplay: true, resumeAt: forceStart });
        return;
      }
      shouldPlayRef.current = true;
      setStreamError(null);
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          void triggerRecovery('error');
        });
      }
    },
    [attachAndPlayTrack, triggerRecovery],
  );

  const playPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrackRef.current) return;
    if (audio.paused) {
      playCurrent();
    } else {
      shouldPlayRef.current = false;
      clearRecoveryTimer();
      audio.pause();
    }
  }, [playCurrent]);

  const seekTo = useCallback((seconds: number, userInitiated = false) => {
    const audio = audioRef.current;
    if (!audio) return;
    const max =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : currentTrackRef.current?.duration ?? seconds;
    const clamped = Math.max(0, Math.min(seconds, max > 0 ? max : seconds));
    if (userInitiated) {
      lastSkippedUuidRef.current = null;
    }
    try {
      audio.currentTime = clamped;
    } catch {
      pendingResumeTimeRef.current = clamped;
    }
    lastGoodPositionRef.current = clamped;
    setCurrentTime(clamped);
  }, []);

  const skipBy = useCallback(
    (deltaSeconds: number) => {
      const audio = audioRef.current;
      const base = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : lastGoodPositionRef.current;
      seekTo(base + deltaSeconds, true);
    },
    [seekTo],
  );

  const retryCurrent = useCallback(() => {
    const track = currentTrackRef.current;
    if (!track) return;
    recoveryAttemptsRef.current = 0;
    attachAndPlayTrack(track, {
      autoplay: true,
      refresh: true,
      attempt: 1,
      resumeAt: lastGoodPositionRef.current,
    });
  }, [attachAndPlayTrack]);

  const stopForSleepTimer = useCallback(() => {
    const audio = audioRef.current;
    shouldPlayRef.current = false;
    clearRecoveryTimer();
    if (audio) audio.pause();
    setIsPlaying(false);
    setIsBuffering(false);
    updatePlaybackState('paused');
    onPushToastRef.current({ kind: 'info', text: 'Sleep timer paused playback.' });
  }, []);

  // Register MediaSession lock-screen controls (all 7 handlers)
  useEffect(() => {
    return registerMediaSessionHandlers({
      onPlay: () => playCurrent(),
      onPause: () => {
        shouldPlayRef.current = false;
        clearRecoveryTimer();
        audioRef.current?.pause();
      },
      onSeekBackward: (offset) => skipBy(-offset),
      onSeekForward: (offset) => skipBy(offset),
      onSeekTo: (time) => seekTo(time, true),
      onPreviousTrack: () => {
        const audio = audioRef.current;
        if (audio && audio.currentTime > 4) {
          seekTo(0, true);
          return;
        }
        onAdvancePrevRef.current();
      },
      onNextTrack: () => {
        onAdvanceNextRef.current(false);
      },
    });
  }, [playCurrent, skipBy, seekTo]);

  return {
    audioRef,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    streamError,
    streamModeLabel,
    segments,
    strictApplied,
    playPause,
    playCurrent,
    seekTo,
    skipBy,
    retryCurrent,
    stopForSleepTimer,
    clearError: () => setStreamError(null),
  };
}
