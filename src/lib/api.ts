import type {
  ApiErrorBody,
  ChannelsResponse,
  ChannelSubscription,
  CookiesStatusResponse,
  FeedResponse,
  PlaylistResponse,
  SearchRecency,
  SearchResponse,
  SegmentsResponse,
  SponsorBlockCategory,
  Track,
} from '../shared/types.ts';

export class ClientApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(status: number, body: ApiErrorBody) {
    super(body.error);
    this.name = 'ClientApiError';
    this.status = status;
    this.code = body.code;
    this.retryable = body.retryable;
  }
}

async function parseError(res: Response): Promise<ClientApiError> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    if (body?.error && body?.code) {
      return new ClientApiError(res.status, body);
    }
  } catch {
    // Fallback below
  }
  return new ClientApiError(res.status, {
    error: `Request failed (HTTP ${res.status}).`,
    code: 'UPSTREAM_ERROR',
    retryable: res.status >= 500 || res.status === 429,
  });
}

export async function fetchChannels(signal?: AbortSignal): Promise<ChannelSubscription[]> {
  const res = await fetch('/api/channels', { signal });
  if (!res.ok) throw await parseError(res);
  const json = (await res.json()) as ChannelsResponse;
  return json.channels;
}

export async function addChannel(input: string): Promise<{ channel: ChannelSubscription; channels: ChannelSubscription[] }> {
  const res = await fetch('/api/channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input }),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as { channel: ChannelSubscription; channels: ChannelSubscription[] };
}

export async function syncChannels(
  channels: ChannelSubscription[],
  options: { maxAgeHours?: number; excludeShorts?: boolean } = {},
): Promise<ChannelSubscription[]> {
  const res = await fetch('/api/channels/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channels, ...options }),
  });
  if (!res.ok) throw await parseError(res);
  const json = (await res.json()) as ChannelsResponse;
  return json.channels;
}

export async function removeChannel(channelId: string): Promise<ChannelSubscription[]> {
  const res = await fetch(`/api/channels/${encodeURIComponent(channelId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await parseError(res);
  const json = (await res.json()) as ChannelsResponse;
  return json.channels;
}

export async function fetchFeed(
  options: { maxAgeHours?: number; excludeShorts?: boolean; channelId?: string; signal?: AbortSignal } = {},
): Promise<FeedResponse> {
  const url = new URL('/api/feed', window.location.origin);
  if (typeof options.maxAgeHours === 'number') {
    url.searchParams.set('maxAgeHours', String(options.maxAgeHours));
  }
  if (typeof options.excludeShorts === 'boolean') {
    url.searchParams.set('excludeShorts', options.excludeShorts ? '1' : '0');
  }
  if (options.channelId) {
    url.searchParams.set('channelId', options.channelId);
  }
  const res = await fetch(url.toString(), { signal: options.signal });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as FeedResponse;
}

export async function refreshFeed(
  options: { maxAgeHours?: number; excludeShorts?: boolean; signal?: AbortSignal } = {},
): Promise<FeedResponse> {
  const res = await fetch('/api/feed/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      maxAgeHours: options.maxAgeHours,
      excludeShorts: options.excludeShorts,
    }),
    signal: options.signal,
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as FeedResponse;
}

export async function fetchCookiesStatus(): Promise<CookiesStatusResponse> {
  const res = await fetch('/api/settings/cookies');
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CookiesStatusResponse;
}

export async function saveCookiesText(cookies: string): Promise<CookiesStatusResponse> {
  const res = await fetch('/api/settings/cookies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cookies }),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CookiesStatusResponse;
}

export async function clearCookiesText(): Promise<CookiesStatusResponse> {
  const res = await fetch('/api/settings/cookies', { method: 'DELETE' });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as CookiesStatusResponse;
}

export async function searchTracks(
  query: string,
  options: { limit?: number; pageToken?: string; recency?: SearchRecency; signal?: AbortSignal } = {},
): Promise<SearchResponse> {
  const url = new URL('/api/search', window.location.origin);
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(options.limit ?? 15));
  if (options.recency && options.recency !== 'all') {
    url.searchParams.set('recency', options.recency);
  }
  if (options.pageToken) {
    url.searchParams.set('pageToken', options.pageToken);
  }
  const res = await fetch(url.toString(), { signal: options.signal });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as SearchResponse;
}

export async function resolveVideoById(videoId: string, signal?: AbortSignal): Promise<Track> {
  const url = new URL('/api/resolve', window.location.origin);
  url.searchParams.set('videoId', videoId);
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) throw await parseError(res);
  const json = (await res.json()) as { kind: 'video'; track: Track };
  return json.track;
}

export async function fetchPlaylist(playlistId: string, signal?: AbortSignal): Promise<PlaylistResponse> {
  const url = new URL('/api/playlist', window.location.origin);
  url.searchParams.set('list', playlistId);
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as PlaylistResponse;
}

export async function fetchSegments(
  videoId: string,
  categories: readonly SponsorBlockCategory[],
  signal?: AbortSignal,
): Promise<SegmentsResponse> {
  const url = new URL(`/api/segments/${encodeURIComponent(videoId)}`, window.location.origin);
  if (categories.length > 0) {
    url.searchParams.set('categories', categories.join(','));
  }
  const res = await fetch(url.toString(), { signal });
  if (!res.ok) {
    return {
      videoId,
      categories: [...categories],
      segments: [],
      cached: false,
      fallback: 'error',
    };
  }
  return (await res.json()) as SegmentsResponse;
}

export function buildStreamUrl(
  videoId: string,
  options: {
    refresh?: boolean;
    attempt?: number;
    startSeconds?: number;
    strictSponsorBlock?: boolean;
    categories?: readonly SponsorBlockCategory[];
  } = {},
): string {
  const params = new URLSearchParams();
  if (options.refresh) params.set('refresh', '1');
  if (options.attempt && options.attempt > 0) params.set('r', String(options.attempt));
  if (options.startSeconds && options.startSeconds > 1) {
    params.set('t', String(Math.floor(options.startSeconds)));
  }
  if (options.strictSponsorBlock && options.categories && options.categories.length > 0) {
    params.set('sb', '1');
    params.set('categories', options.categories.join(','));
  }
  const qs = params.toString();
  return `/api/stream/${encodeURIComponent(videoId)}${qs ? `?${qs}` : ''}`;
}

export async function probeStreamFailure(
  streamUrl: string,
): Promise<{ mode: string | null; error: ClientApiError | null }> {
  try {
    const res = await fetch(streamUrl, { method: 'GET', headers: { Range: 'bytes=0-0' } });
    const mode = res.headers.get('X-Stream-Mode');
    if (res.ok || res.status === 206) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      return { mode, error: null };
    }
    return { mode, error: await parseError(res) };
  } catch {
    return {
      mode: null,
      error: new ClientApiError(0, {
        error: 'Network connection interrupted while streaming audio.',
        code: 'UPSTREAM_ERROR',
        retryable: true,
      }),
    };
  }
}
