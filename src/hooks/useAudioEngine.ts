import { useCallback, useEffect, useRef, useState } from 'react';
import type { EpisodeQueueItem } from '../shared/types.ts';
import type { ToastMessage } from '../components/ToastStack.tsx';
import {
  registerMediaSessionHandlers,
  updateMediaMetadata,
  updatePlaybackState,
  updatePositionState,
} from '../lib/mediaSession.ts';

export interface AudioEngineInput {
  currentEpisode: EpisodeQueueItem | null;
  playbackRate: number;
  sleepEndOfTrack: boolean;
  onConsumeSleepEndOfTrack: () => void;
  onAdvanceNext: (fromEnded: boolean) => EpisodeQueueItem | null;
  onAdvancePrev: () => EpisodeQueueItem | null;
  onSavePosition: (episodeId: string, seconds: number) => void;
  onMarkHeard?: (episodeId: string) => void;
  onPushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  getSavedPosition: (episodeId: string) => number;
  initialPosition: number;
}

export interface AudioEngineState {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  playbackError: string | null;
  playEpisodeSync: (episode: EpisodeQueueItem, resumeAt?: number) => void;
  playPause: () => void;
  playCurrent: (forceStart?: number) => void;
  seekTo: (seconds: number) => void;
  skipBy: (deltaSeconds: number) => void;
  retryCurrent: () => void;
  stopForSleepTimer: () => void;
  clearError: () => void;
}

const MAX_RECOVERY_ATTEMPTS = 3;
const RECOVERY_DELAYS_MS = [800, 2000, 4000];
const STALL_WATCHDOG_MS = 10_000;

/**
 * Direct HTML5 <audio> engine adapted from 6b27216:src/hooks/useAudioEngine.ts.
 * Plays podcast enclosure HTTPS URLs directly with zero YouTube streaming or SponsorBlock.
 * Sets .src and calls .play() synchronously on user tap and on "ended" so iPhone Safari
 * keeps playing across lock-screen transitions.
 */
export function useAudioEngine(input: AudioEngineInput): AudioEngineState {
  const {
    currentEpisode,
    playbackRate,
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
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(initialPosition);
  const [duration, setDuration] = useState(currentEpisode?.duration ?? 0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  // Refs prevent stale closures inside native DOM & MediaSession listeners
  const currentEpisodeRef = useRef<EpisodeQueueItem | null>(currentEpisode);
  const shouldPlayRef = useRef(false);
  const playbackRateRef = useRef(playbackRate);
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
  const recoveryAttemptsRef = useRef(0);
  const recoveryTimerRef = useRef<number | null>(null);
  const lastProgressWallRef = useRef(Date.now());
  const lastProgressPosRef = useRef(0);
  const lastPosSyncWallRef = useRef(0);

  currentEpisodeRef.current = currentEpisode;
  playbackRateRef.current = playbackRate;
  sleepEndRef.current = sleepEndOfTrack;
  onAdvanceNextRef.current = onAdvanceNext;
  onAdvancePrevRef.current = onAdvancePrev;
  onConsumeSleepRef.current = onConsumeSleepEndOfTrack;
  onSavePositionRef.current = onSavePosition;
  onMarkHeardRef.current = onMarkHeard;
  onPushToastRef.current = onPushToast;
  getSavedPositionRef.current = getSavedPosition;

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

  const attachAndPlayEpisode = useCallback(
    (episode: EpisodeQueueItem, options: { autoplay: boolean; resumeAt?: number }) => {
      const audio = audioRef.current;
      if (!audio) return;

      clearRecoveryTimer();
      const resumeAt = options.resumeAt && options.resumeAt > 1 ? options.resumeAt : 0;
      pendingResumeTimeRef.current = resumeAt > 0 ? resumeAt : null;
      lastGoodPositionRef.current = resumeAt;
      setCurrentTime(resumeAt);
      setDuration(episode.duration || 0);
      setBufferedEnd(0);
      setPlaybackError(null);
      setIsBuffering(options.autoplay);
      shouldPlayRef.current = options.autoplay;

      audio.src = episode.audioUrl;
      audio.playbackRate = playbackRateRef.current;
      updateMediaMetadata(episode);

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

  /**
   * Call directly inside a user tap handler so iOS Safari keeps user-gesture playback privilege.
   */
  const playEpisodeSync = useCallback(
    (episode: EpisodeQueueItem, resumeAt?: number) => {
      lastQueueIdRef.current = episode.queueId;
      currentEpisodeRef.current = episode;
      recoveryAttemptsRef.current = 0;
      const targetPos =
        typeof resumeAt === 'number' && Number.isFinite(resumeAt)
          ? resumeAt
          : getSavedPositionRef.current(episode.id);
      attachAndPlayEpisode(episode, { autoplay: true, resumeAt: targetPos });
    },
    [attachAndPlayEpisode],
  );

  const triggerRecovery = useCallback(
    () => {
      const audio = audioRef.current;
      const episode = currentEpisodeRef.current;
      if (!audio || !episode || !shouldPlayRef.current) return;
      if (recoveryTimerRef.current !== null) return;

      const savedPos =
        Number.isFinite(audio.currentTime) && audio.currentTime > 0
          ? audio.currentTime
          : lastGoodPositionRef.current;
      lastGoodPositionRef.current = savedPos;
      onSavePositionRef.current(episode.id, savedPos);

      if (recoveryAttemptsRef.current >= MAX_RECOVERY_ATTEMPTS) {
        shouldPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        const msg = 'Audio stream interrupted. Tap Retry to resume.';
        setPlaybackError(msg);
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
        if (!currentEpisodeRef.current || currentEpisodeRef.current.queueId !== episode.queueId) return;
        attachAndPlayEpisode(episode, {
          autoplay: true,
          resumeAt: savedPos,
        });
      }, delayMs);
    },
    [attachAndPlayEpisode],
  );

  // Sync playbackRate changes immediately
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Load episode when queue selection changes (skips double-load after synchronous tap / ended advance)
  useEffect(() => {
    if (!currentEpisode) {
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
      setPlaybackError(null);
      updateMediaMetadata(null);
      return;
    }

    if (lastQueueIdRef.current === currentEpisode.queueId) {
      return;
    }

    const isInitialMountRestore = lastQueueIdRef.current === null;
    lastQueueIdRef.current = currentEpisode.queueId;
    recoveryAttemptsRef.current = 0;

    const resumeAt = isInitialMountRestore
      ? Math.max(initialPosition, getSavedPositionRef.current(currentEpisode.id))
      : getSavedPositionRef.current(currentEpisode.id);

    attachAndPlayEpisode(currentEpisode, {
      autoplay: !isInitialMountRestore,
      resumeAt: resumeAt > 1 ? resumeAt : undefined,
    });
  }, [currentEpisode, initialPosition, attachAndPlayEpisode]);

  // Persist position on backgrounding / page close (Safari may suspend without firing pause)
  useEffect(() => {
    const persist = () => {
      const audio = audioRef.current;
      const episode = currentEpisodeRef.current;
      if (!audio || !episode) return;
      const t = Number.isFinite(audio.currentTime) ? audio.currentTime : lastGoodPositionRef.current;
      if (t > 0) onSavePositionRef.current(episode.id, t);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') persist();
    };
    window.addEventListener('pagehide', persist);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', persist);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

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
              ? Math.min(target, Math.max(0, audio.duration - 1))
              : target;
        } catch {
          // ignore if seekable not ready yet
        }
      }
      audio.playbackRate = playbackRateRef.current;
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentEpisodeRef.current?.duration ?? 0,
        position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handlePlay = () => {
      shouldPlayRef.current = true;
      setIsPlaying(true);
      setIsBuffering(false);
      setPlaybackError(null);
      recoveryAttemptsRef.current = 0;
      lastProgressWallRef.current = Date.now();
      lastProgressPosRef.current = audio.currentTime || 0;
      updatePlaybackState('playing');
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentEpisodeRef.current?.duration ?? 0,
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
      const episode = currentEpisodeRef.current;
      if (episode && Number.isFinite(audio.currentTime)) {
        onSavePositionRef.current(episode.id, audio.currentTime);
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
          : currentEpisodeRef.current?.duration ?? 0;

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
        const episode = currentEpisodeRef.current;
        if (episode) {
          onSavePositionRef.current(episode.id, t);
        }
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
      const episode = currentEpisodeRef.current;
      if (episode) onSavePositionRef.current(episode.id, t);
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentEpisodeRef.current?.duration ?? 0,
        position: t,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handleRateChange = () => {
      updatePositionState({
        duration: Number.isFinite(audio.duration) ? audio.duration : currentEpisodeRef.current?.duration ?? 0,
        position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        playbackRate: audio.playbackRate || 1,
      });
    };

    const handleEnded = () => {
      const finished = currentEpisodeRef.current;
      if (finished) {
        onMarkHeardRef.current?.(finished.id);
        onSavePositionRef.current(finished.id, 0);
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
      const nextEpisode = onAdvanceNextRef.current(true);
      if (!nextEpisode) {
        shouldPlayRef.current = false;
        setIsPlaying(false);
        setIsBuffering(false);
        updatePlaybackState('none');
        return;
      }

      lastQueueIdRef.current = nextEpisode.queueId;
      currentEpisodeRef.current = nextEpisode;
      recoveryAttemptsRef.current = 0;
      const resumeAt = getSavedPositionRef.current(nextEpisode.id);
      lastGoodPositionRef.current = resumeAt > 1 ? resumeAt : 0;
      pendingResumeTimeRef.current = resumeAt > 1 ? resumeAt : null;
      setCurrentTime(resumeAt > 1 ? resumeAt : 0);
      setDuration(nextEpisode.duration || 0);
      setBufferedEnd(0);
      setPlaybackError(null);
      setIsBuffering(true);
      shouldPlayRef.current = true;

      audio.src = nextEpisode.audioUrl;
      audio.playbackRate = playbackRateRef.current;
      updateMediaMetadata(nextEpisode);
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          triggerRecovery();
        });
      }
    };

    const handleError = () => {
      if (!audio.getAttribute('src')) return;
      triggerRecovery();
    };

    const handleStalled = () => {
      if (!shouldPlayRef.current || audio.paused) return;
      const stalledLongEnough = Date.now() - lastProgressWallRef.current >= STALL_WATCHDOG_MS;
      if (stalledLongEnough && audio.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
        triggerRecovery();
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
        triggerRecovery();
      }
    }, 3000);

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
      const episode = currentEpisodeRef.current;
      if (!audio || !episode) return;
      if (typeof forceStart === 'number' && Number.isFinite(forceStart)) {
        try {
          audio.currentTime = Math.max(0, forceStart);
        } catch {
          pendingResumeTimeRef.current = Math.max(0, forceStart);
        }
      }
      if (!audio.getAttribute('src')) {
        attachAndPlayEpisode(episode, {
          autoplay: true,
          resumeAt: forceStart ?? getSavedPositionRef.current(episode.id),
        });
        return;
      }
      shouldPlayRef.current = true;
      setPlaybackError(null);
      audio.playbackRate = playbackRateRef.current;
      const p = audio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          triggerRecovery();
        });
      }
    },
    [attachAndPlayEpisode, triggerRecovery],
  );

  const playPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentEpisodeRef.current) return;
    if (audio.paused) {
      playCurrent();
    } else {
      shouldPlayRef.current = false;
      clearRecoveryTimer();
      audio.pause();
    }
  }, [playCurrent]);

  const seekTo = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const max =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : currentEpisodeRef.current?.duration ?? seconds;
    const clamped = Math.max(0, Math.min(seconds, max > 0 ? max : seconds));
    try {
      audio.currentTime = clamped;
    } catch {
      pendingResumeTimeRef.current = clamped;
    }
    lastGoodPositionRef.current = clamped;
    setCurrentTime(clamped);
    const episode = currentEpisodeRef.current;
    if (episode) onSavePositionRef.current(episode.id, clamped);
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
    const episode = currentEpisodeRef.current;
    if (!episode) return;
    recoveryAttemptsRef.current = 0;
    attachAndPlayEpisode(episode, {
      autoplay: true,
      resumeAt: lastGoodPositionRef.current,
    });
  }, [attachAndPlayEpisode]);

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

  // Register MediaSession lock-screen & headphone controls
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
      onSeekTo: (time) => seekTo(time),
      onPreviousTrack: () => {
        const audio = audioRef.current;
        if (audio && audio.currentTime > 4) {
          seekTo(0);
          return;
        }
        const prev = onAdvancePrevRef.current();
        if (prev) playEpisodeSync(prev, getSavedPositionRef.current(prev.id));
      },
      onNextTrack: () => {
        const next = onAdvanceNextRef.current(false);
        if (next) playEpisodeSync(next, getSavedPositionRef.current(next.id));
      },
    });
  }, [playCurrent, skipBy, seekTo, playEpisodeSync]);

  return {
    audioRef,
    isPlaying,
    isBuffering,
    currentTime,
    duration,
    bufferedEnd,
    playbackError,
    playEpisodeSync,
    playPause,
    playCurrent,
    seekTo,
    skipBy,
    retryCurrent,
    stopForSleepTimer,
    clearError: () => setPlaybackError(null),
  };
}
