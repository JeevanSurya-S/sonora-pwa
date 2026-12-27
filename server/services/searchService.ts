import type { SearchRecency, SearchResponse, Track } from '../../src/shared/types.js';
import { buildYouTubeThumbnail, isValidVideoId } from '../../src/shared/youtubeUrl.js';
import { parseDurationText, parseRelativePublishedTime } from '../../src/shared/format.js';
import { AppError } from '../utils/errors.js';

export interface SearchOptions {
  limit?: number;
  pageToken?: string;
  recency?: SearchRecency;
  signal?: AbortSignal;
}

export interface SearchService {
  searchVideos(query: string, options?: SearchOptions): Promise<SearchResponse>;
  resolveVideo(videoId: string, signal?: AbortSignal): Promise<Track>;
}

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SEARCH_HTML_TIMEOUT_MS = 8000;

export const RECENCY_SP_MAP: Record<Exclude<SearchRecency, 'all'>, string> = {
  today: 'EgIIAg%3D%3D',
  week: 'EgIIAw%3D%3D',
  month: 'EgIIBA%3D%3D',
};

interface YtTextContainer {
  simpleText?: string;
  runs?: Array<{ text?: string }>;
}

interface YtVideoRenderer {
  videoId?: string;
  title?: YtTextContainer;
  ownerText?: YtTextContainer;
  longBylineText?: YtTextContainer;
  shortBylineText?: YtTextContainer;
  lengthText?: YtTextContainer;
  publishedTimeText?: YtTextContainer;
  thumbnail?: { thumbnails?: Array<{ url?: string; width?: number; height?: number }> };
  badges?: Array<{ metadataBadgeRenderer?: { style?: string; label?: string } }>;
  thumbnailOverlays?: Array<{
    thumbnailOverlayTimeStatusRenderer?: { style?: string; text?: YtTextContainer };
  }>;
}

function readYtText(container: YtTextContainer | undefined): string {
  if (!container) return '';
  if (typeof container.simpleText === 'string') return container.simpleText.trim();
  if (Array.isArray(container.runs)) {
    return container.runs
      .map((r) => (typeof r?.text === 'string' ? r.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number.parseInt(n, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function pickThumbnailUrl(
  videoId: string,
  thumbnails?: Array<{ url?: string; width?: number; height?: number }>,
  single?: string | null,
): string {
  if (thumbnails && thumbnails.length > 0) {
    const sorted = [...thumbnails]
      .filter((t): t is { url: string; width?: number; height?: number } => Boolean(t?.url))
      .sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
    const best = sorted.find((t) => (t.width ?? 0) <= 1280) ?? sorted[0];
    if (best?.url) {
      return best.url.startsWith('//') ? `https:${best.url}` : best.url;
    }
  }
  if (single) {
    return single.startsWith('//') ? `https:${single}` : single;
  }
  return buildYouTubeThumbnail(videoId, 'hq');
}

/**
 * Extracts and parses the balanced JSON object assigned to ytInitialData in YouTube search HTML.
 */
export function extractYtInitialData(html: string): unknown | null {
  const m = html.match(
    /var\s+ytInitialData\s*=\s*\{|window\["ytInitialData"\]\s*=\s*\{|ytInitialData\s*=\s*\{/,
  );
  const startBrace = m && typeof m.index === 'number' ? m.index + m[0].length - 1 : -1;
  if (startBrace < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startBrace; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(startBrace, i + 1)) as unknown;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function collectVideoRenderers(node: unknown, out: YtVideoRenderer[], seen: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectVideoRenderers(item, out, seen);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
    const vr = obj.videoRenderer as YtVideoRenderer;
    const id = typeof vr.videoId === 'string' ? vr.videoId.trim() : '';
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(vr);
    }
    return;
  }
  for (const val of Object.values(obj)) {
    collectVideoRenderers(val, out, seen);
  }
}

export function sortTracksNewestFirst(tracks: Track[]): Track[] {
  return tracks
    .map((track, idx) => ({ track, idx }))
    .sort((a, b) => {
      const aAge =
        typeof a.track.ageSeconds === 'number' && Number.isFinite(a.track.ageSeconds)
          ? a.track.ageSeconds
          : null;
      const bAge =
        typeof b.track.ageSeconds === 'number' && Number.isFinite(b.track.ageSeconds)
          ? b.track.ageSeconds
          : null;

      if (aAge !== null && bAge !== null) {
        if (aAge !== bAge) return aAge - bAge;
        return a.idx - b.idx;
      }
      if (aAge !== null) return -1;
      if (bAge !== null) return 1;

      const aTs = a.track.publishedAt ? Date.parse(a.track.publishedAt) : Number.NaN;
      const bTs = b.track.publishedAt ? Date.parse(b.track.publishedAt) : Number.NaN;
      const aValid = Number.isFinite(aTs);
      const bValid = Number.isFinite(bTs);
      if (aValid && bValid) {
        if (aTs !== bTs) return bTs - aTs;
        return a.idx - b.idx;
      }
      if (aValid) return -1;
      if (bValid) return 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.track);
}

/**
 * Parses YouTube search results HTML (`ytInitialData` `videoRenderer` items)
 * into normalized Tracks with ISO `publishedAt` and `ageSeconds`, sorted newest-first.
 */
export function parseYouTubeSearchHtml(html: string, nowMs = Date.now()): Track[] {
  const data = extractYtInitialData(html);
  if (!data || typeof data !== 'object') return [];

  const renderers: YtVideoRenderer[] = [];
  const seen = new Set<string>();

  const sections = (
    data as {
      contents?: {
        twoColumnSearchResultsRenderer?: {
          primaryContents?: {
            sectionListRenderer?: {
              contents?: Array<{ itemSectionRenderer?: { contents?: unknown[] } }>;
            };
          };
        };
      };
    }
  ).contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;

  if (Array.isArray(sections)) {
    for (const section of sections) {
      const items = section?.itemSectionRenderer?.contents;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (item && typeof item === 'object' && 'videoRenderer' in item) {
          const vr = (item as { videoRenderer?: YtVideoRenderer }).videoRenderer;
          const id = typeof vr?.videoId === 'string' ? vr.videoId.trim() : '';
          if (vr && id && !seen.has(id)) {
            seen.add(id);
            renderers.push(vr);
          }
        }
      }
    }
  }

  if (renderers.length === 0) {
    collectVideoRenderers(data, renderers, seen);
  }

  const tracks: Track[] = [];
  for (const vr of renderers) {
    const videoId = typeof vr.videoId === 'string' ? vr.videoId.trim() : '';
    if (!isValidVideoId(videoId)) continue;

    const title = readYtText(vr.title) || 'Untitled audio';
    const channel =
      readYtText(vr.ownerText) ||
      readYtText(vr.longBylineText) ||
      readYtText(vr.shortBylineText) ||
      'Unknown channel';

    const isLiveNow =
      Boolean(
        vr.badges?.some((b) => {
          const style = b?.metadataBadgeRenderer?.style ?? '';
          const label = b?.metadataBadgeRenderer?.label ?? '';
          return style === 'BADGE_STYLE_TYPE_LIVE_NOW' || /^live$/i.test(label.trim());
        }),
      ) ||
      Boolean(
        vr.thumbnailOverlays?.some(
          (o) => o?.thumbnailOverlayTimeStatusRenderer?.style?.toUpperCase() === 'LIVE',
        ),
      );

    const duration = isLiveNow ? 0 : parseDurationText(readYtText(vr.lengthText));
    const publishedText = readYtText(vr.publishedTimeText);
    const parsedTime = isLiveNow ? null : parseRelativePublishedTime(publishedText, nowMs);

    tracks.push({
      videoId,
      title,
      channel,
      duration,
      thumbnail: pickThumbnailUrl(videoId, vr.thumbnail?.thumbnails),
      publishedAt: parsedTime?.publishedAt ?? null,
      ageSeconds: parsedTime?.ageSeconds ?? null,
    });
  }

  return sortTracksNewestFirst(tracks);
}

function decodeOffsetToken(pageToken: string | undefined): number {
  if (!pageToken) return 0;
  const match = pageToken.match(/^offset:(\d+)$/);
  if (!match?.[1]) return 0;
  return Math.max(0, Number.parseInt(match[1], 10));
}

export function buildYouTubeSearchUrl(query: string, recency: SearchRecency = 'all'): string {
  const encoded = encodeURIComponent(query);
  const sp = recency === 'all' ? '' : RECENCY_SP_MAP[recency];
  return `https://www.youtube.com/results?search_query=${encoded}${sp ? `&sp=${sp}` : ''}`;
}

export function createSearchService(fetchFn: typeof fetch = fetch): SearchService {
  async function fetchHtml(url: string, signal?: AbortSignal): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEARCH_HTML_TIMEOUT_MS);
    timer.unref();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      const res = await fetchFn(url, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'en-US,en;q=0.9',
          Accept: 'text/html,application/xhtml+xml',
          Cookie: 'CONSENT=YES+',
        },
        redirect: 'follow',
        signal: combined,
      });
      if (!res.ok) {
        throw new AppError(502, 'UPSTREAM_ERROR', `YouTube returned HTTP ${res.status}.`, true);
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async searchVideos(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
      const trimmed = query.trim();
      if (!trimmed) {
        throw new AppError(400, 'INVALID_QUERY', 'Search query cannot be empty.', false);
      }

      const limit = Math.max(1, Math.min(50, options.limit ?? 15));
      const offset = decodeOffsetToken(options.pageToken);
      const recency: SearchRecency = options.recency ?? 'all';
      const safeQuery = trimmed.replace(/[\r\n]+/g, ' ').trim();

      const html = await fetchHtml(buildYouTubeSearchUrl(safeQuery, recency), options.signal);
      const tracks = parseYouTubeSearchHtml(html);

      const pageItems = tracks.slice(offset, offset + limit);
      const hasMore = tracks.length > offset + limit;
      const nextPageToken = hasMore ? `offset:${offset + limit}` : null;

      return {
        query: safeQuery,
        source: 'youtube-html',
        recency,
        items: pageItems,
        nextPageToken,
        hasMore,
        limit,
      };
    },

    async resolveVideo(videoId: string, signal?: AbortSignal): Promise<Track> {
      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const html = await fetchHtml(`https://www.youtube.com/watch?v=${videoId}`, signal);
      const titleMatch =
        html.match(/"videoDetails"\s*:\s*\{[^}]*"title"\s*:\s*"([^"]+)"/) ??
        html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i);
      const authorMatch =
        html.match(/"videoDetails"\s*:\s*\{[^}]*"author"\s*:\s*"([^"]+)"/) ??
        html.match(/"ownerChannelName"\s*:\s*"([^"]+)"/);
      const lengthMatch = html.match(/"lengthSeconds"\s*:\s*"(\d+)"/);
      const dateMatch = html.match(/"publishDate"\s*:\s*"([^"]+)"/);

      const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).trim() : videoId;
      const channel = authorMatch?.[1] ? decodeHtmlEntities(authorMatch[1]).trim() : 'YouTube';
      const duration = lengthMatch?.[1] ? Number.parseInt(lengthMatch[1], 10) : 0;
      const publishedAt =
        dateMatch?.[1] && !Number.isNaN(Date.parse(dateMatch[1]))
          ? new Date(dateMatch[1]).toISOString()
          : null;

      return {
        videoId,
        title,
        channel,
        duration: Number.isFinite(duration) ? duration : 0,
        thumbnail: buildYouTubeThumbnail(videoId, 'hq'),
        publishedAt,
      };
    },
  };
}
