import type { AppConfig } from '../config.js';
import type { PlaylistResponse, SearchResponse, Track } from '../../src/shared/types.js';
import { buildYouTubeThumbnail, isValidPlaylistId, isValidVideoId } from '../../src/shared/youtubeUrl.js';
import { parseYtDlpUploadDate } from '../../src/shared/format.js';
import { AppError, classifyYtDlpError } from '../utils/errors.js';
import type { ProcessRunner } from './processRunner.js';
import type { CookiesService } from './cookiesService.js';
import { buildYtDlpBaseArgs } from './ytdlpArgs.js';

export { buildYtDlpBaseArgs } from './ytdlpArgs.js';

export interface SearchOptions {
  limit?: number;
  pageToken?: string;
  signal?: AbortSignal;
}

export interface SearchService {
  searchVideos(query: string, options?: SearchOptions): Promise<SearchResponse>;
  resolveVideo(videoId: string, signal?: AbortSignal): Promise<Track>;
  resolvePlaylist(playlistId: string, signal?: AbortSignal): Promise<PlaylistResponse>;
}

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

function pickYtDlpThumbnail(videoId: string, entry: YtDlpEntry): string {
  if (entry.thumbnails && entry.thumbnails.length > 0) {
    const sorted = [...entry.thumbnails]
      .filter((t): t is { url: string; width?: number; height?: number } => Boolean(t.url))
      .sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
    const best = sorted.find((t) => (t.width ?? 0) <= 1280) ?? sorted[0];
    if (best?.url) {
      return best.url.startsWith('//') ? `https:${best.url}` : best.url;
    }
  }
  if (entry.thumbnail) {
    return entry.thumbnail.startsWith('//') ? `https:${entry.thumbnail}` : entry.thumbnail;
  }
  return buildYouTubeThumbnail(videoId, 'hq');
}

function normalizeYtDlpEntry(entry: YtDlpEntry): Track | null {
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!isValidVideoId(id)) return null;

  let publishedAt: string | null = parseYtDlpUploadDate(entry.upload_date);
  if (!publishedAt && typeof entry.release_timestamp === 'number' && entry.release_timestamp > 0) {
    publishedAt = new Date(entry.release_timestamp * 1000).toISOString();
  } else if (!publishedAt && typeof entry.timestamp === 'number' && entry.timestamp > 0) {
    publishedAt = new Date(entry.timestamp * 1000).toISOString();
  }

  return {
    videoId: id,
    title: (entry.title ?? 'Untitled audio').trim(),
    channel: (entry.channel ?? entry.uploader ?? entry.uploader_id ?? 'Unknown channel').trim(),
    duration:
      typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration > 0
        ? Math.floor(entry.duration)
        : 0,
    thumbnail: pickYtDlpThumbnail(id, entry),
    publishedAt,
  };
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

export function createSearchService(
  config: AppConfig,
  runner: ProcessRunner,
  cookiesService?: CookiesService,
): SearchService {
  return {
    async searchVideos(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
      const trimmed = query.trim();
      if (!trimmed) {
        throw new AppError(400, 'INVALID_QUERY', 'Search query cannot be empty.', false);
      }

      const limit = Math.max(1, Math.min(50, options.limit ?? 15));
      const offset = decodeOffsetToken(options.pageToken);
      const fetchCount = Math.min(offset + limit + 1, 150);
      const safeQuery = trimmed.replace(/[\r\n]+/g, ' ').trim();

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

      const pageItems = normalized.slice(offset, offset + limit);
      const hasMore = normalized.length > offset + limit && offset + limit < 150;
      const nextPageToken = hasMore ? `offset:${offset + limit}` : null;

      return {
        query: safeQuery,
        source: 'yt-dlp',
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
