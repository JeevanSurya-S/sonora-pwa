import type { PodcastEpisode } from '../shared/types.ts';

export interface MediaSessionCallbacks {
  onPlay: () => void;
  onPause: () => void;
  onSeekBackward: (offsetSeconds: number) => void;
  onSeekForward: (offsetSeconds: number) => void;
  onSeekTo: (timeSeconds: number, fastSeek?: boolean) => void;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
}

export const DEFAULT_SEEK_BACK_SECONDS = 15;
export const DEFAULT_SEEK_FORWARD_SECONDS = 30;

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
            : DEFAULT_SEEK_BACK_SECONDS;
        callbacks.onSeekBackward(offset);
      },
    ],
    [
      'seekforward',
      (details) => {
        const offset =
          typeof details.seekOffset === 'number' && details.seekOffset > 0
            ? details.seekOffset
            : DEFAULT_SEEK_FORWARD_SECONDS;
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

export function updateMediaMetadata(episode: PodcastEpisode | null): void {
  const session = getMediaSession();
  if (!session) return;

  if (!episode) {
    session.metadata = null;
    session.playbackState = 'none';
    return;
  }

  if (typeof MediaMetadata === 'undefined') return;

  const artwork: MediaImage[] = [];
  if (episode.artwork && /^https:\/\//i.test(episode.artwork)) {
    artwork.push({ src: episode.artwork, sizes: '600x600' });
  }
  artwork.push({ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' });

  session.metadata = new MediaMetadata({
    title: episode.title,
    artist: episode.publisher || episode.showTitle,
    album: episode.showTitle || 'Sonora',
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
    // iOS Safari may reject transient out-of-range states during transitions
  }
}
