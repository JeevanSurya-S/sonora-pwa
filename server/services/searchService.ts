import type { AppConfig } from '../config.js';
import type { PlaylistResponse, SearchRecency, SearchResponse, Track } from '../../src/shared/types.js';
import { buildYouTubeThumbnail, isValidPlaylistId, isValidVideoId } from '../../src/shared/youtubeUrl.js';
import {
  parseDurationText,
  parseRelativePublishedTime,
  parseYtDlpUploadDate,
} from '../../src/shared/format.js';
import { AppError, classifyYtDlpError } from '../utils/errors.js';
import type { ProcessRunner } from './processRunner.js';
import type { CookiesService } from './cookiesService.js';
import { buildYtDlpBaseArgs } from './ytdlpArgs.js';

export { buildYtDlpBaseArgs } from './ytdlpArgs.js';

export interface SearchOptions {
  limit?: number;
  pageToken?: string;
  recency?: SearchRecency;
  signal?: AbortSignal;
}

export interface SearchService {
  searchVideos(query: string, options?: SearchOptions): Promise<SearchResponse>;
  resolveVideo(videoId: string, signal?: AbortSignal): Promise<Track>;
  resolvePlaylist(playlistId: string, signal?: AbortSignal): Promise<PlaylistResponse>;
}

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SEARCH_HTML_TIMEOUT_MS = 8000;

export const RECENCY_SP_MAP: Record<Exclude<SearchRecency, 'all'>, string> = {
  today: 'EgIIAg%3D%3D',
  week: 'EgIIAw%3D%3D',
  month: 'EgIIBA%3D%3D',
};

interface YtDlpEntry {
  id?: string;
  title?: string;
  channel?: string;
  uploader?: string;
  uploader_id?: string;
  duration?: number | null;
  thumbnail?: string | null;
  thumbnails?: Array<{ url?: string; width?: number; height?: number }>;
  upload_date?: string | null;
  release_timestamp?: number | null;
  timestamp?: number | null;
}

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

function normalizeYtDlpEntry(entry: YtDlpEntry, nowMs = Date.now()): Track | null {
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!isValidVideoId(id)) return null;

  let publishedAt: string | null = parseYtDlpUploadDate(entry.upload_date);
  if (!publishedAt && typeof entry.release_timestamp === 'number' && entry.release_timestamp > 0) {
    publishedAt = new Date(entry.release_timestamp * 1000).toISOString();
  } else if (!publishedAt && typeof entry.timestamp === 'number' && entry.timestamp > 0) {
    publishedAt = new Date(entry.timestamp * 1000).toISOString();
  }

  let ageSeconds: number | null | undefined;
  if (publishedAt) {
    const ts = Date.parse(publishedAt);
    if (!Number.isNaN(ts)) {
      ageSeconds = Math.max(0, Math.floor((nowMs - ts) / 1000));
    }
  }

  const track: Track = {
    videoId: id,
    title: (entry.title ?? 'Untitled audio').trim(),
    channel: (entry.channel ?? entry.uploader ?? entry.uploader_id ?? 'Unknown channel').trim(),
    duration:
      typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration > 0
        ? Math.floor(entry.duration)
        : 0,
    thumbnail: pickThumbnailUrl(id, entry.thumbnails, entry.thumbnail),
    publishedAt,
  };
  if (ageSeconds !== undefined) {
    track.ageSeconds = ageSeconds;
  }
  return track;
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
        const jsonSlice = html.slice(startBrace, i + 1);
        try {
          return JSON.parse(jsonSlice) as unknown;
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

function parseNdjson(stdout: string): YtDlpEntry[] {
  const entries: YtDlpEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed) as YtDlpEntry);
    } catch {
      // Ignore non-JSON diagnostic lines emitted by yt-dlp
    }
  }
  return entries;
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

export function createSearchService(
  config: AppConfig,
  runner: ProcessRunner,
  cookiesService?: CookiesService,
  fetchFn: typeof fetch = fetch,
): SearchService {
  async function searchViaHtml(
    safeQuery: string,
    recency: SearchRecency,
    signal?: AbortSignal,
  ): Promise<Track[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEARCH_HTML_TIMEOUT_MS);
    timer.unref();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

    try {
      const url = buildYouTubeSearchUrl(safeQuery, recency);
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
      if (!res.ok) return [];
      const html = await res.text();
      return parseYouTubeSearchHtml(html);
    } catch {
      return [];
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

      // Primary path: direct YouTube HTML search (preserves publishedTimeText so we can sort newest-first)
      const htmlTracks = await searchViaHtml(safeQuery, recency, options.signal);
      if (htmlTracks.length > 0) {
        const pageItems = htmlTracks.slice(offset, offset + limit);
        const hasMore = htmlTracks.length > offset + limit;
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
      }

      if (options.signal?.aborted) {
        throw new Error('Command aborted before start');
      }

      // Fallback path: yt-dlp --flat-playlist
      const fetchCount = Math.min(offset + limit + 1, 150);
      const args = [
        ...buildYtDlpBaseArgs(config, cookiesService),
        '--dump-json',
        '--flat-playlist',
        '--no-warnings',
        '--skip-download',
        '--',
        `ytsearch${fetchCount}:${safeQuery}`,
      ];

      const result = await runner.run(config.ytdlpPath, args, {
        timeoutMs: config.processTimeoutMs,
        signal: options.signal,
      });

      if (result.exitCode !== 0 && !result.stdout.trim()) {
        throw classifyYtDlpError(result.stderr, 'YouTube search failed via yt-dlp.');
      }

      const entries = parseNdjson(result.stdout);
      const normalized: Track[] = [];
      for (const entry of entries) {
        const track = normalizeYtDlpEntry(entry);
        if (track) normalized.push(track);
      }

      const sorted = sortTracksNewestFirst(normalized);
      const pageItems = sorted.slice(offset, offset + limit);
      const hasMore = sorted.length > offset + limit && offset + limit < 150;
      const nextPageToken = hasMore ? `offset:${offset + limit}` : null;

      return {
        query: safeQuery,
        source: 'yt-dlp',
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

      const args = [
        ...buildYtDlpBaseArgs(config, cookiesService),
        '--no-playlist',
        '--dump-single-json',
        '--no-warnings',
        '--skip-download',
        '--',
        `https://www.youtube.com/watch?v=${videoId}`,
      ];
      const result = await runner.run(config.ytdlpPath, args, {
        timeoutMs: config.processTimeoutMs,
        signal,
      });

      if (result.exitCode !== 0) {
        throw classifyYtDlpError(result.stderr, 'Could not load video metadata.');
      }

      let parsed: YtDlpEntry & { has_drm?: boolean; is_live?: boolean };
      try {
        parsed = JSON.parse(result.stdout) as YtDlpEntry & { has_drm?: boolean; is_live?: boolean };
      } catch {
        throw new AppError(502, 'EXTRACTOR_ERROR', 'Invalid metadata returned by yt-dlp.', true);
      }

      if (parsed.has_drm) {
        throw new AppError(
          422,
          'DRM_PROTECTED',
          'This video is DRM-protected and cannot be streamed here.',
          false,
        );
      }

      const track = normalizeYtDlpEntry({ ...parsed, id: videoId });
      if (!track) {
        throw new AppError(404, 'UNAVAILABLE', 'This video is unavailable.', false);
      }
      return track;
    },

    async resolvePlaylist(playlistId: string, signal?: AbortSignal): Promise<PlaylistResponse> {
      if (!isValidPlaylistId(playlistId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube playlist ID.', false);
      }

      const cap = config.maxPlaylistItems;
      const args = [
        ...buildYtDlpBaseArgs(config, cookiesService),
        '--flat-playlist',
        '--dump-single-json',
        '--no-warnings',
        '--skip-download',
        '--playlist-end',
        String(cap + 1),
        '--',
        `https://www.youtube.com/playlist?list=${playlistId}`,
      ];

      const result = await runner.run(config.ytdlpPath, args, {
        timeoutMs: config.processTimeoutMs,
        signal,
      });

      if (result.exitCode !== 0 && !result.stdout.trim()) {
        throw classifyYtDlpError(result.stderr, 'Could not load YouTube playlist.');
      }

      let parsed: {
        title?: string;
        channel?: string;
        uploader?: string;
        playlist_count?: number;
        entries?: YtDlpEntry[];
      };
      try {
        parsed = JSON.parse(result.stdout) as typeof parsed;
      } catch {
        throw new AppError(502, 'EXTRACTOR_ERROR', 'Invalid playlist response from yt-dlp.', true);
      }

      const rawEntries = parsed.entries ?? [];
      const tracks: Track[] = [];
      for (const entry of rawEntries) {
        const track = normalizeYtDlpEntry(entry);
        if (track) tracks.push(track);
      }

      const truncated =
        tracks.length > cap || (typeof parsed.playlist_count === 'number' && parsed.playlist_count > cap);
      const items = tracks.slice(0, cap);

      return {
        playlistId,
        title: (parsed.title ?? 'YouTube Playlist').trim(),
        channel: (parsed.channel ?? parsed.uploader ?? 'YouTube').trim(),
        items,
        truncated,
        totalCount:
          typeof parsed.playlist_count === 'number' && parsed.playlist_count >= items.length
            ? parsed.playlist_count
            : tracks.length,
      };
    },
  };
}
