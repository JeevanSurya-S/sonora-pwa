import type {
  ApiErrorBody,
  ApiErrorCode,
  ChannelSubscription,
  FeedResponse,
  HealthResponse,
  InstancesResponse,
  SearchRecency,
  SearchResponse,
  Track,
} from '../shared/types.ts';

export class ClientApiError extends Error {
  public readonly status: number;
  public readonly code: ApiErrorCode;
  public readonly retryable: boolean;

  constructor(status: number, body: ApiErrorBody) {
    super(body.error);
    this.name = 'ClientApiError';
    this.status = status;
    this.code = body.code;
    this.retryable = body.retryable;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let body: ApiErrorBody = {
      error: `Request failed (HTTP ${res.status}).`,
      code: 'UPSTREAM_ERROR',
      retryable: res.status >= 500 || res.status === 429,
    };
    try {
      const parsed = (await res.json()) as Partial<ApiErrorBody>;
      if (typeof parsed.error === 'string' && parsed.code) {
        body = {
          error: parsed.error,
          code: parsed.code,
          retryable: Boolean(parsed.retryable),
        };
      }
    } catch {
      // ignore non-JSON body
    }
    throw new ClientApiError(res.status, body);
  }
  return (await res.json()) as T;
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return fetchJson<HealthResponse>('/api/health', { signal, cache: 'no-store' });
}

export function fetchInstances(options?: { force?: boolean; signal?: AbortSignal }): Promise<InstancesResponse> {
  const params = new URLSearchParams();
  if (options?.force) params.set('force', '1');
  const qs = params.toString();
  return fetchJson<InstancesResponse>(`/api/instances${qs ? `?${qs}` : ''}`, { signal: options?.signal });
}

export async function resolveChannel(input: string, signal?: AbortSignal): Promise<ChannelSubscription> {
  const params = new URLSearchParams({ input });
  const data = await fetchJson<{ channel: ChannelSubscription }>(
    `/api/channels/resolve?${params.toString()}`,
    { signal },
  );
  return data.channel;
}

export function fetchFeed(
  channelIds: string[],
  options: { maxAgeHours?: number; excludeShorts?: boolean; force?: boolean; signal?: AbortSignal } = {},
): Promise<FeedResponse> {
  const params = new URLSearchParams({ ids: channelIds.slice(0, 20).join(',') });
  if (options.maxAgeHours !== undefined) params.set('maxAgeHours', String(options.maxAgeHours));
  if (options.excludeShorts !== undefined) params.set('excludeShorts', options.excludeShorts ? '1' : '0');
  if (options.force) params.set('force', '1');
  return fetchJson<FeedResponse>(`/api/feed?${params.toString()}`, {
    signal: options.signal,
    cache: 'no-store',
  });
}

export function searchVideos(
  query: string,
  options: { recency?: SearchRecency; limit?: number; pageToken?: string; signal?: AbortSignal } = {},
): Promise<SearchResponse> {
  const params = new URLSearchParams({ q: query });
  if (options.recency) params.set('recency', options.recency);
  if (options.limit) params.set('limit', String(options.limit));
  if (options.pageToken) params.set('pageToken', options.pageToken);
  return fetchJson<SearchResponse>(`/api/search?${params.toString()}`, {
    signal: options.signal,
    cache: 'no-store',
  });
}

export async function resolveVideo(
  input: { videoId?: string; url?: string },
  signal?: AbortSignal,
): Promise<Track> {
  const params = new URLSearchParams();
  if (input.videoId) params.set('videoId', input.videoId);
  else if (input.url) params.set('url', input.url);
  const data = await fetchJson<{ kind: 'video'; track: Track }>(`/api/resolve?${params.toString()}`, {
    signal,
  });
  return data.track;
}
