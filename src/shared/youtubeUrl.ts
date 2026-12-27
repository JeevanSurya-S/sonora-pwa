export const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;
export const PLAYLIST_ID_REGEX = /^[A-Za-z0-9_-]{10,64}$/;
export const CHANNEL_ID_REGEX = /^UC[A-Za-z0-9_-]{22}$/;
export const HANDLE_REGEX = /^@[A-Za-z0-9._-]{3,40}$/;

export type ParsedYouTubeInput =
  | { kind: 'video'; videoId: string; playlistId: string | null }
  | { kind: 'playlist'; playlistId: string }
  | { kind: 'search'; query: string };

export type ParsedChannelInput =
  | { kind: 'channelId'; channelId: string; url: string }
  | { kind: 'handle'; handle: string; url: string }
  | { kind: 'channelUrl'; url: string }
  | { kind: 'video'; videoId: string; url: string }
  | { kind: 'query'; query: string };

export function isValidVideoId(value: string): boolean {
  return VIDEO_ID_REGEX.test(value) && !value.startsWith('-');
}

export function isValidPlaylistId(value: string): boolean {
  return PLAYLIST_ID_REGEX.test(value) && !value.startsWith('-');
}

export function isValidChannelId(value: string): boolean {
  return CHANNEL_ID_REGEX.test(value) && !value.startsWith('-');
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

function parseCandidateUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed);
    } catch {
      return null;
    }
  }
  if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(trimmed)) {
    try {
      return new URL(`https://${trimmed}`);
    } catch {
      return null;
    }
  }
  return null;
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

  const candidateUrl = parseCandidateUrl(trimmed);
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

/**
 * Detects YouTube channel URLs (@handle, /channel/UC..., /c/..., /user/...),
 * bare UC IDs, bare @handles, video/Shorts URLs, or plain channel names.
 */
export function parseChannelInput(raw: string): ParsedChannelInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: 'query', query: '' };
  }

  if (isValidChannelId(trimmed)) {
    return {
      kind: 'channelId',
      channelId: trimmed,
      url: `https://www.youtube.com/channel/${trimmed}`,
    };
  }

  if (HANDLE_REGEX.test(trimmed)) {
    return {
      kind: 'handle',
      handle: trimmed,
      url: `https://www.youtube.com/${trimmed}`,
    };
  }

  const candidateUrl = parseCandidateUrl(trimmed);
  if (candidateUrl && isYouTubeHost(candidateUrl.hostname)) {
    const parsedVideo = parseYouTubeInput(trimmed);
    if (parsedVideo.kind === 'video') {
      return {
        kind: 'video',
        videoId: parsedVideo.videoId,
        url: `https://www.youtube.com/watch?v=${parsedVideo.videoId}`,
      };
    }

    const parts = candidateUrl.pathname.split('/').filter(Boolean);
    const first = parts[0] ?? '';
    const second = parts[1] ?? '';

    if (first === 'channel' && isValidChannelId(second)) {
      return {
        kind: 'channelId',
        channelId: second,
        url: `https://www.youtube.com/channel/${second}`,
      };
    }

    if (first.startsWith('@') && HANDLE_REGEX.test(decodeURIComponent(first))) {
      const handle = decodeURIComponent(first);
      return {
        kind: 'handle',
        handle,
        url: `https://www.youtube.com/${handle}`,
      };
    }

    if ((first === 'c' || first === 'user') && second && /^[A-Za-z0-9._%-]{2,80}$/.test(second)) {
      return {
        kind: 'channelUrl',
        url: `https://www.youtube.com/${first}/${second}`,
      };
    }

    if (first && !['watch', 'playlist', 'shorts', 'embed', 'live', 'feed', 'results'].includes(first.toLowerCase())) {
      return {
        kind: 'channelUrl',
        url: `https://www.youtube.com/${first}`,
      };
    }
  }

  return { kind: 'query', query: trimmed };
}

export function buildYouTubeThumbnail(videoId: string, quality: 'hq' | 'sd' | 'maxres' = 'hq'): string {
  const filename =
    quality === 'maxres' ? 'maxresdefault.jpg' : quality === 'sd' ? 'sddefault.jpg' : 'hqdefault.jpg';
  return `https://i.ytimg.com/vi/${videoId}/${filename}`;
}
