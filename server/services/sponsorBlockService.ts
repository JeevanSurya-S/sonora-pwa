import crypto from 'node:crypto';
import type { AppConfig } from '../config.js';
import {
  SPONSORBLOCK_CATEGORIES,
  type SegmentsResponse,
  type SponsorBlockCategory,
  type SponsorSegment,
} from '../../src/shared/types.js';
import { isValidVideoId } from '../../src/shared/youtubeUrl.js';
import { AppError } from '../utils/errors.js';

interface CacheEntry {
  response: Omit<SegmentsResponse, 'cached'>;
  expiresAt: number;
}

interface RawSponsorBlockSegment {
  category?: string;
  actionType?: string;
  segment?: [number, number];
  UUID?: string;
  videoDuration?: number;
  votes?: number;
}

interface RawSponsorBlockVideo {
  videoID?: string;
  segments?: RawSponsorBlockSegment[];
}

export interface SponsorBlockService {
  getSegments(
    videoId: string,
    categories?: readonly string[],
    options?: { forceRefresh?: boolean; signal?: AbortSignal },
  ): Promise<SegmentsResponse>;
  clearCache(): void;
}

export function computeSha256Prefix(videoId: string, length = 4): string {
  return crypto.createHash('sha256').update(videoId).digest('hex').slice(0, length);
}

export function sanitizeCategories(input?: readonly string[]): SponsorBlockCategory[] {
  if (!input || input.length === 0) {
    return [...SPONSORBLOCK_CATEGORIES];
  }
  const allowed = new Set<string>(SPONSORBLOCK_CATEGORIES);
  const unique = new Set<SponsorBlockCategory>();
  for (const raw of input) {
    const cleaned = raw.trim().toLowerCase();
    if (allowed.has(cleaned)) {
      unique.add(cleaned as SponsorBlockCategory);
    }
  }
  const sorted = [...unique].sort();
  return sorted.length > 0 ? sorted : [...SPONSORBLOCK_CATEGORIES];
}

const MAX_CACHE_ENTRIES = 500;

export function createSponsorBlockService(
  config: AppConfig,
  fetchFn: typeof fetch = fetch,
): SponsorBlockService {
  const cache = new Map<string, CacheEntry>();

  function setCache(key: string, entry: CacheEntry) {
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, entry);
  }

  return {
    async getSegments(videoId, requestedCategories, options = {}): Promise<SegmentsResponse> {
      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const categories = sanitizeCategories(requestedCategories);
      const cacheKey = `${videoId}|${categories.join(',')}`;
      const now = Date.now();

      if (!options.forceRefresh) {
        const hit = cache.get(cacheKey);
        if (hit && hit.expiresAt > now) {
          // Bump LRU position
          cache.delete(cacheKey);
          cache.set(cacheKey, hit);
          return { ...hit.response, cached: true };
        }
        if (hit) cache.delete(cacheKey);
      }

      const prefix = computeSha256Prefix(videoId, 4);
      const url = new URL(`${config.sponsorBlockApiUrl}/api/skipSegments/${prefix}`);
      url.searchParams.set('categories', JSON.stringify(categories));
      url.searchParams.set('actionTypes', JSON.stringify(['skip']));

      const timeoutController = new AbortController();
      const timeoutTimer = setTimeout(() => timeoutController.abort(), config.sponsorBlockTimeoutMs);
      timeoutTimer.unref();

      const combinedSignal = options.signal
        ? AbortSignal.any([options.signal, timeoutController.signal])
        : timeoutController.signal;

      try {
        const res = await fetchFn(url, {
          headers: { Accept: 'application/json' },
          signal: combinedSignal,
        });

        if (res.status === 404) {
          const emptyPayload: Omit<SegmentsResponse, 'cached'> = {
            videoId,
            categories,
            segments: [],
            fallback: 'not_found',
          };
          setCache(cacheKey, {
            response: emptyPayload,
            expiresAt: Date.now() + config.sponsorBlockEmptyCacheTtlMs,
          });
          return { ...emptyPayload, cached: false };
        }

        if (!res.ok) {
          return {
            videoId,
            categories,
            segments: [],
            cached: false,
            fallback: 'error',
          };
        }

        const data = (await res.json()) as RawSponsorBlockVideo[];
        const matchingVideo = Array.isArray(data)
          ? data.find((entry) => entry.videoID === videoId)
          : undefined;

        if (!matchingVideo || !Array.isArray(matchingVideo.segments)) {
          const emptyPayload: Omit<SegmentsResponse, 'cached'> = {
            videoId,
            categories,
            segments: [],
            fallback: 'not_found',
          };
          setCache(cacheKey, {
            response: emptyPayload,
            expiresAt: Date.now() + config.sponsorBlockEmptyCacheTtlMs,
          });
          return { ...emptyPayload, cached: false };
        }

        const allowedCats = new Set<string>(categories);
        const segments: SponsorSegment[] = [];

        for (const seg of matchingVideo.segments) {
          if (!seg.category || !allowedCats.has(seg.category)) continue;
          if (seg.actionType && seg.actionType !== 'skip') continue;
          if (!Array.isArray(seg.segment) || seg.segment.length !== 2) continue;
          const [start, end] = seg.segment;
          if (
            typeof start !== 'number' ||
            typeof end !== 'number' ||
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            end <= start ||
            start < 0
          ) {
            continue;
          }
          segments.push({
            uuid: seg.UUID ?? `${videoId}-${start}-${end}`,
            category: seg.category as SponsorBlockCategory,
            start,
            end,
            actionType: seg.actionType ?? 'skip',
            votes: typeof seg.votes === 'number' ? seg.votes : 0,
            videoDuration: typeof seg.videoDuration === 'number' ? seg.videoDuration : 0,
          });
        }

        segments.sort((a, b) => a.start - b.start);

        const payload: Omit<SegmentsResponse, 'cached'> = {
          videoId,
          categories,
          segments,
          fallback: null,
        };
        setCache(cacheKey, {
          response: payload,
          expiresAt:
            Date.now() +
            (segments.length > 0 ? config.sponsorBlockCacheTtlMs : config.sponsorBlockEmptyCacheTtlMs),
        });
        return { ...payload, cached: false };
      } catch (err) {
        const isTimeout =
          timeoutController.signal.aborted ||
          (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError'));
        return {
          videoId,
          categories,
          segments: [],
          cached: false,
          fallback: isTimeout ? 'timeout' : 'error',
        };
      } finally {
        clearTimeout(timeoutTimer);
      }
    },

    clearCache() {
      cache.clear();
    },
  };
}
