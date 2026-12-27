import type { SponsorBlockCategory, SponsorSegment } from '../shared/types.ts';

const SPONSORBLOCK_API_BASE = 'https://sponsor.ajay.app/api/skipSegments';
const CACHE_TTL_MS = 30 * 60_000;
const EMPTY_CACHE_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 4500;

interface CacheEntry {
  at: number;
  ttl: number;
  segments: SponsorSegment[];
}

const cache = new Map<string, CacheEntry>();

export async function sha256HexPrefix(input: string, length = 4): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0');
  }
  return hex.slice(0, length);
}

interface RawSponsorGroup {
  videoID?: string;
  segments?: Array<{
    UUID?: string;
    category?: string;
    segment?: [number, number];
    actionType?: string;
    votes?: number;
    videoDuration?: number;
  }>;
}

/**
 * Privacy-preserving client-side SponsorBlock lookup using 4-char SHA-256 videoId hash prefix.
 */
export async function fetchSponsorSegments(
  videoId: string,
  categories: SponsorBlockCategory[],
  options: { fetchFn?: typeof fetch; signal?: AbortSignal } = {},
): Promise<SponsorSegment[]> {
  if (!videoId || categories.length === 0) return [];
  const sortedCats = [...new Set(categories)].sort();
  const key = `${videoId}:${sortedCats.join(',')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) {
    return hit.segments;
  }

  const fetchFn = options.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const combined = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;

  try {
    const prefix = await sha256HexPrefix(videoId, 4);
    const params = new URLSearchParams({
      categories: JSON.stringify(sortedCats),
      actionTypes: JSON.stringify(['skip']),
    });
    const res = await fetchFn(`${SPONSORBLOCK_API_BASE}/${prefix}?${params.toString()}`, {
      signal: combined,
      headers: { Accept: 'application/json' },
    });

    if (res.status === 404) {
      cache.set(key, { at: Date.now(), ttl: EMPTY_CACHE_TTL_MS, segments: [] });
      return [];
    }
    if (!res.ok) {
      return [];
    }

    const groups = (await res.json()) as RawSponsorGroup[];
    const match = Array.isArray(groups) ? groups.find((g) => g?.videoID === videoId) : undefined;
    const catSet = new Set<string>(sortedCats);
    const segments: SponsorSegment[] = (match?.segments ?? [])
      .filter((s) => s && Array.isArray(s.segment) && s.segment.length === 2 && catSet.has(s.category ?? ''))
      .map((s) => ({
        uuid: String(s.UUID ?? `${s.segment![0]}-${s.segment![1]}`),
        category: s.category as SponsorBlockCategory,
        start: Math.max(0, Number(s.segment![0]) || 0),
        end: Math.max(0, Number(s.segment![1]) || 0),
        actionType: String(s.actionType ?? 'skip'),
        votes: Number(s.votes ?? 0),
        videoDuration: Number(s.videoDuration ?? 0),
      }))
      .filter((s) => s.end > s.start + 0.5)
      .sort((a, b) => a.start - b.start);

    cache.set(key, {
      at: Date.now(),
      ttl: segments.length > 0 ? CACHE_TTL_MS : EMPTY_CACHE_TTL_MS,
      segments,
    });
    return segments;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function clearSponsorBlockCache(): void {
  cache.clear();
}
