import type {
  ApiErrorBody,
  ChannelSubscription,
  FeedResponse,
  PlaylistResponse,
  SearchRecency,
  SearchResponse,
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

export async function resolveChannel(input: string): Promise<ChannelSubscription> {
  const res = await fetch('/api/channels/resolve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input }),
  });
  if (!res.ok) throw await parseError(res);
  return ((await res.json()) as { channel: ChannelSubscription }).channel;
}

export async function fetchFeed(
  channelIds: string[],
  options: { maxAgeHours?: number; excludeShorts?: boolean; force?: boolean } = {},
): Promise<FeedResponse> {
  const url = new URL('/api/feed', window.location.origin);
  url.searchParams.set('ids', channelIds.join(','));
  if (options.maxAgeHours !== undefined) url.searchParams.set('maxAgeHours', String(options.maxAgeHours));
  if (options.excludeShorts !== undefined) url.searchParams.set('excludeShorts', options.excludeShorts ? '1' : '0');
  if (options.force) url.searchParams.set('force', '1');
  const res = await fetch(url.toString());
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as FeedResponse;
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
