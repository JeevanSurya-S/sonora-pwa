import type { Track } from '../shared/types.ts';
import { buildYouTubeThumbnail } from '../shared/youtubeUrl.ts';

export interface MediaSessionCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onSeekBackward: (offsetSeconds: number) => void;
  onSeekForward: (offsetSeconds: number) => void;
  onSeekTo: (timeSeconds: number, fastSeek?: boolean) => void;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
}

export const DEFAULT_SKIP_SECONDS = 15;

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
    // Ignore unsupported actions in older browsers
  }
}

export function registerMediaSessionHandlers(callbacks: MediaSessionCallbacks): () => void {
  const session = getMediaSession();
  if (!session) return () => {};

  const actions: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
    ['play', () => callbacks.onPlay()],
    ['pause', () => callbacks.onPause()],
    [
      'seekbackward',
      (details) => {
        const offset =
          typeof details.seekOffset === 'number' && details.seekOffset > 0
            ? details.seekOffset
            : DEFAULT_SKIP_SECONDS;
        callbacks.onSeekBackward(offset);
      },
    ],
    [
      'seekforward',
      (details) => {
        const offset =
          typeof details.seekOffset === 'number' && details.seekOffset > 0
            ? details.seekOffset
            : DEFAULT_SKIP_SECONDS;
        callbacks.onSeekForward(offset);
      },
    ],
    [
      'seekto',
      (details) => {
        if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
          callbacks.onSeekTo(Math.max(0, details.seekTime), details.fastSeek);
        }
      },
    ],
    ['previoustrack', () => callbacks.onPreviousTrack()],
    ['nexttrack', () => callbacks.onNextTrack()],
  ];

  for (const [action, handler] of actions) {
    setHandlerSafe(session, action, handler);
  }

  return () => {
    for (const [action] of actions) {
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

  const hq = track.thumbnail || buildYouTubeThumbnail(track.videoId, 'hq');
  const max = buildYouTubeThumbnail(track.videoId, 'maxres');
  const artwork: MediaImage[] = [
    { src: hq, sizes: '480x360', type: 'image/jpeg' },
    { src: max, sizes: '1280x720', type: 'image/jpeg' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
  ];

  session.metadata = new MediaMetadata({
    title: track.title,
    artist: track.channel,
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

  const position = Math.min(
    duration,
    Math.max(0, Number.isFinite(params.position) ? params.position : 0),
  );
  const playbackRate =
    Number.isFinite(params.playbackRate) && params.playbackRate > 0 ? params.playbackRate : 1;

  try {
    session.setPositionState({
      duration,
      playbackRate,
      position,
    });
  } catch {
    // iOS Safari may reject transient out-of-range states during track transitions
  }
}
