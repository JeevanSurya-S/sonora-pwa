import type { LockScreenControlMode, Track } from '../shared/types.ts';

export interface MediaSessionCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onSeekBackward: (offsetSeconds: number) => void;
  onSeekForward: (offsetSeconds: number) => void;
  onSeekTo: (timeSeconds: number, fastSeek?: boolean) => void;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
}

export const DEFAULT_SEEK_SECONDS = 15;

export function getMediaSession(): MediaSession | null {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return null;
  }
  return navigator.mediaSession ?? null;
}

function setHandlerSafe(
  session: MediaSession,
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null,
): void {
  try {
    session.setActionHandler(action, handler);
  } catch {
    // Ignore unsupported actions
  }
}

/**
 * Registers MediaSession handlers. On iOS Safari, the lock screen displays only one pair
 * of secondary controls: either ±15s skip (`skip`) OR Previous/Next (`track`).
 * We explicitly clear the inactive pair so iOS honors the user's chosen toggle.
 */
export function registerMediaSessionHandlers(
  callbacks: MediaSessionCallbacks,
  mode: LockScreenControlMode,
): () => void {
  const session = getMediaSession();
  if (!session) return () => {};

  const allActions: MediaSessionAction[] = [
    'play',
    'pause',
    'seekbackward',
    'seekforward',
    'seekto',
    'previoustrack',
    'nexttrack',
  ];

  setHandlerSafe(session, 'play', () => callbacks.onPlay());
  setHandlerSafe(session, 'pause', () => callbacks.onPause());
  setHandlerSafe(session, 'seekto', (details) => {
    if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
      callbacks.onSeekTo(Math.max(0, details.seekTime), details.fastSeek);
    }
  });

  if (mode === 'skip') {
    setHandlerSafe(session, 'previoustrack', null);
    setHandlerSafe(session, 'nexttrack', null);
    setHandlerSafe(session, 'seekbackward', (details) => {
      const offset =
        typeof details.seekOffset === 'number' && details.seekOffset > 0
          ? details.seekOffset
          : DEFAULT_SEEK_SECONDS;
      callbacks.onSeekBackward(offset);
    });
    setHandlerSafe(session, 'seekforward', (details) => {
      const offset =
        typeof details.seekOffset === 'number' && details.seekOffset > 0
          ? details.seekOffset
          : DEFAULT_SEEK_SECONDS;
      callbacks.onSeekForward(offset);
    });
  } else {
    setHandlerSafe(session, 'seekbackward', null);
    setHandlerSafe(session, 'seekforward', null);
    setHandlerSafe(session, 'previoustrack', () => callbacks.onPreviousTrack());
    setHandlerSafe(session, 'nexttrack', () => callbacks.onNextTrack());
  }

  return () => {
    for (const action of allActions) {
      setHandlerSafe(session, action, null);
    }
  };
}

export function updateMediaMetadata(track: Track | null): void {
  const session = getMediaSession();
  if (!session) return;

  if (!track) {
    session.metadata = null;
    session.playbackState = 'none';
    return;
  }

  if (typeof MediaMetadata === 'undefined') return;

  const artwork: MediaImage[] = [];
  if (track.thumbnail && /^https:\/\//i.test(track.thumbnail)) {
    artwork.push({ src: track.thumbnail, sizes: '480x360' });
  }
  artwork.push({ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' });

  session.metadata = new MediaMetadata({
    title: track.title,
    artist: track.channel || 'YouTube',
    album: 'Sonora',
    artwork,
  });
}

export function updatePlaybackState(state: MediaSessionPlaybackState): void {
  const session = getMediaSession();
  if (!session) return;
  try {
    session.playbackState = state;
  } catch {
    // ignore
  }
}

export function updatePositionState(params: {
  duration: number;
  position: number;
  playbackRate: number;
}): void {
  const session = getMediaSession();
  if (!session || typeof session.setPositionState !== 'function') return;
  const duration = Number.isFinite(params.duration) && params.duration > 0 ? params.duration : 0;
  if (duration <= 0) return;
  const position = Math.min(duration, Math.max(0, Number.isFinite(params.position) ? params.position : 0));
  const playbackRate =
    Number.isFinite(params.playbackRate) && params.playbackRate > 0 ? params.playbackRate : 1;
  try {
    session.setPositionState({ duration, playbackRate, position });
  } catch {
    // iOS Safari may throw transiently during source transitions
  }
}
