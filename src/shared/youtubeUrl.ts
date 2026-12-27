export const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
export const PLAYLIST_ID_REGEX = /^[A-Za-z0-9_-]{10,64}$/;

export type ParsedYouTubeInput =
  | { kind: 'video'; videoId: string; playlistId: string | null }
  | { kind: 'playlist'; playlistId: string }
  | { kind: 'search'; query: string };

export function isValidVideoId(value: string): boolean {
  return VIDEO_ID_REGEX.test(value) && !value.startsWith('-');
}

export function isValidPlaylistId(value: string): boolean {
  return PLAYLIST_ID_REGEX.test(value) && !value.startsWith('-');
}

function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'youtu.be' ||
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host === 'www.youtube-nocookie.com'
  );
}

/**
 * Detects whether a search bar input is a YouTube video URL, playlist URL,
 * or free-text search query. Rejects invalid IDs safely.
 */
export function parseYouTubeInput(raw: string): ParsedYouTubeInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'search', query: '' };
  }

  let candidateUrl: URL | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      candidateUrl = new URL(trimmed);
    } catch {
      candidateUrl = null;
    }
  } else if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(trimmed)) {
    try {
      candidateUrl = new URL(`https://${trimmed}`);
    } catch {
      candidateUrl = null;
    }
  }

  if (candidateUrl && isYouTubeHost(candidateUrl.hostname)) {
    const host = candidateUrl.hostname.toLowerCase();
    const listParam = candidateUrl.searchParams.get('list');
    const validPlaylist = listParam && isValidPlaylistId(listParam) ? listParam : null;

    if (host === 'youtu.be') {
      const seg = candidateUrl.pathname.split('/').filter(Boolean)[0] ?? '';
      if (isValidVideoId(seg)) {
        return { kind: 'video', videoId: seg, playlistId: validPlaylist };
      }
    }

    const vParam = candidateUrl.searchParams.get('v');
    if (vParam && isValidVideoId(vParam)) {
      return { kind: 'video', videoId: vParam, playlistId: validPlaylist };
    }

    const pathMatch = candidateUrl.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})(?:\/|$)/);
    if (pathMatch?.[1] && isValidVideoId(pathMatch[1])) {
      return { kind: 'video', videoId: pathMatch[1], playlistId: validPlaylist };
    }

    if (candidateUrl.pathname === '/playlist' && validPlaylist) {
      return { kind: 'playlist', playlistId: validPlaylist };
    }

    if (validPlaylist) {
      return { kind: 'playlist', playlistId: validPlaylist };
    }
  }

  return { kind: 'search', query: trimmed };
}

export function buildYouTubeThumbnail(videoId: string, quality: 'hq' | 'sd' | 'maxres' = 'hq'): string {
  const filename =
    quality === 'maxres' ? 'maxresdefault.jpg' : quality === 'sd' ? 'sddefault.jpg' : 'hqdefault.jpg';
  return `https://i.ytimg.com/vi/${videoId}/${filename}`;
}
