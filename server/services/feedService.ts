import type { AppConfig } from '../config.js';
import type { ChannelSubscription, FeedError, FeedItem, FeedResponse } from '../../src/shared/types.js';
import { buildYouTubeThumbnail, isValidChannelId, isValidVideoId } from '../../src/shared/youtubeUrl.js';
import { parseYtDlpUploadDate } from '../../src/shared/format.js';
import type { ProcessRunner } from './processRunner.js';
import type { CookiesService } from './cookiesService.js';
import { buildYtDlpBaseArgs } from './ytdlpArgs.js';

export interface FeedQueryOptions {
  maxAgeHours?: number;
  excludeShorts?: boolean;
  force?: boolean;
  signal?: AbortSignal;
}

export interface FeedService {
  getFeed(channelIds: string[], options?: FeedQueryOptions): Promise<FeedResponse>;
}

const MAX_FEED_ITEMS = 250;
const POLL_CONCURRENCY = 3;
const RSS_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 4 * 60_000;
const CACHE_MAX_ENTRIES = 300;

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(Number.parseInt(h, 16)));
}

function extractTag(block: string, tagName: string): string {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
  return m?.[1] ? decodeXmlEntities(m[1]).trim() : '';
}

function extractAttr(block: string, tagName: string, attrName: string): string {
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = block.match(new RegExp(`<${escapedTag}\\b[^>]*\\b${attrName}="([^"]+)"`, 'i'));
  return m?.[1] ? decodeXmlEntities(m[1]).trim() : '';
}

/**
 * Parses YouTube public Atom RSS XML into normalized FeedItem entries.
 */
export function parseYouTubeAtomFeed(xml: string, channel: ChannelSubscription): FeedItem[] {
  const items: FeedItem[] = [];
  const entryRegex = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match: RegExpExecArray | null;

  while ((match = entryRegex.exec(xml)) !== null) {
    const entry = match[1] ?? '';
    let videoId = extractTag(entry, 'yt:videoId');
    if (!videoId) {
      const idTag = extractTag(entry, 'id');
      const idMatch = idTag.match(/yt:video:([A-Za-z0-9_-]{11})/);
      videoId = idMatch?.[1] ?? '';
    }
    if (!isValidVideoId(videoId)) continue;

    const title = extractTag(entry, 'title') || 'Untitled audio';
    const published = extractTag(entry, 'published') || extractTag(entry, 'updated') || null;
    const authorBlock = extractTag(entry, 'author');
    const authorName = extractTag(authorBlock, 'name') || channel.title;
    const thumb = extractAttr(entry, 'media:thumbnail', 'url') || buildYouTubeThumbnail(videoId, 'hq');
    const linkHref = extractAttr(entry, 'link', 'href');
    const isShort = /\/shorts\//i.test(linkHref) || /#shorts\b/i.test(title);

    const parsedDate = published && !Number.isNaN(Date.parse(published))
      ? new Date(published).toISOString()
      : null;

    items.push({
      videoId,
      title,
      channel: authorName,
      channelId: channel.channelId,
      channelHandle: channel.handle,
      channelAvatar: channel.avatar,
      duration: 0,
      thumbnail: thumb,
      publishedAt: parsedDate,
      isShort,
    });
  }

  return items;
}

interface YtDlpFlatEntry {
  id?: string;
  title?: string;
  channel?: string;
  uploader?: string;
  duration?: number | null;
  thumbnail?: string | null;
  thumbnails?: Array<{ url?: string; width?: number }>;
  upload_date?: string | null;
  timestamp?: number | null;
  release_timestamp?: number | null;
  url?: string;
}

function parseYtDlpFeedOutput(stdout: string, channel: ChannelSubscription): FeedItem[] {
  const items: FeedItem[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let entry: YtDlpFlatEntry;
    try {
      entry = JSON.parse(trimmed) as YtDlpFlatEntry;
    } catch {
      continue;
    }
    const videoId = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!isValidVideoId(videoId)) continue;

    let publishedAt = parseYtDlpUploadDate(entry.upload_date);
    if (!publishedAt && typeof entry.release_timestamp === 'number' && entry.release_timestamp > 0) {
      publishedAt = new Date(entry.release_timestamp * 1000).toISOString();
    } else if (!publishedAt && typeof entry.timestamp === 'number' && entry.timestamp > 0) {
      publishedAt = new Date(entry.timestamp * 1000).toISOString();
    }

    let thumb = buildYouTubeThumbnail(videoId, 'hq');
    if (entry.thumbnails && entry.thumbnails.length > 0) {
      const sorted = [...entry.thumbnails]
        .filter((t): t is { url: string; width?: number } => Boolean(t.url))
        .sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
      const best = sorted.find((t) => (t.width ?? 0) <= 640) ?? sorted[0];
      if (best?.url) thumb = best.url.startsWith('//') ? `https:${best.url}` : best.url;
    } else if (entry.thumbnail) {
      thumb = entry.thumbnail.startsWith('//') ? `https:${entry.thumbnail}` : entry.thumbnail;
    }

    const title = (entry.title ?? 'Untitled audio').trim();
    const duration =
      typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration > 0
        ? Math.floor(entry.duration)
        : 0;
    const isShort =
      /\/shorts\//i.test(entry.url ?? '') || /#shorts\b/i.test(title) || (duration > 0 && duration <= 60);

    items.push({
      videoId,
      title,
      channel: (entry.channel ?? entry.uploader ?? channel.title).trim(),
      channelId: channel.channelId,
      channelHandle: channel.handle,
      channelAvatar: channel.avatar,
      duration,
      thumbnail: thumb,
      publishedAt,
      isShort,
    });
  }
  return items;
}

export function createFeedService(
  config: AppConfig,
  runner: ProcessRunner,
  cookiesService?: CookiesService,
  fetchFn: typeof fetch = fetch,
): FeedService {
  const cache = new Map<string, { at: number; items: FeedItem[] }>();

  /** Only items with a real publish date inside the window; undated items are dropped. */
  function withinWindow(items: FeedItem[], maxAgeHours: number): FeedItem[] {
    const cutoffMs = maxAgeHours > 0 ? Date.now() - maxAgeHours * 3_600_000 : 0;
    return items.filter((item) => {
      const ts = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
      return Number.isFinite(ts) && ts >= cutoffMs;
    });
  }

  async function fetchRss(url: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; body: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RSS_TIMEOUT_MS);
    timer.unref();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      const res = await fetchFn(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          Accept: 'application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
          Cookie: 'CONSENT=YES+',
        },
        signal: combined,
      });
      if (!res.ok) return { ok: false, status: res.status, body: '' };
      const body = await res.text();
      if (!body.includes('<feed') && !body.includes('<entry')) {
        return { ok: false, status: res.status, body: '' };
      }
      return { ok: true, status: res.status, body };
    } catch {
      return { ok: false, status: 0, body: '' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchChannelFeed(
    channel: ChannelSubscription,
    excludeShorts: boolean,
    signal?: AbortSignal,
  ): Promise<FeedItem[]> {
    const idWithoutUc = channel.channelId.startsWith('UC')
      ? channel.channelId.slice(2)
      : channel.channelId;

    // Try UULF (long-form uploads excluding Shorts) when requested; fall back to full channel_id RSS
    if (excludeShorts) {
      const longFormUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${encodeURIComponent(idWithoutUc)}`;
      const lf = await fetchRss(longFormUrl, signal);
      if (lf.ok) {
        return parseYouTubeAtomFeed(lf.body, channel).map((i) => ({ ...i, isShort: false }));
      }
    }

    const rssUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channel.channelId)}`;
    const rss = await fetchRss(rssUrl, signal);
    if (rss.ok) {
      return parseYouTubeAtomFeed(rss.body, channel);
    }

    // Automatic fallback to yt-dlp --flat-playlist
    const args = [
      ...buildYtDlpBaseArgs(config, cookiesService),
      '--flat-playlist',
      '--dump-json',
      '--playlist-end',
      '15',
      '--no-warnings',
      '--skip-download',
      '--',
      `https://www.youtube.com/channel/${channel.channelId}/videos`,
    ];

    const result = await runner.run(config.ytdlpPath, args, {
      timeoutMs: config.processTimeoutMs,
      signal,
    });

    if (result.exitCode !== 0 && !result.stdout.trim()) {
      throw new Error(result.stderr.trim().split('\n')[0] || 'RSS and yt-dlp feed fetch failed');
    }

    return parseYtDlpFeedOutput(result.stdout, channel);
  }

  async function cachedChannelFeed(
    channelId: string,
    excludeShorts: boolean,
    force: boolean,
    signal?: AbortSignal,
  ): Promise<FeedItem[]> {
    const key = `${channelId}:${excludeShorts}`;
    const hit = cache.get(key);
    if (hit && !force && Date.now() - hit.at < CACHE_TTL_MS) return hit.items;

    const channel: ChannelSubscription = {
      channelId,
      handle: null,
      title: channelId,
      avatar: '',
      url: `https://www.youtube.com/channel/${channelId}`,
      addedAt: '',
    };
    try {
      const items = await fetchChannelFeed(channel, excludeShorts, signal);
      cache.delete(key);
      cache.set(key, { at: Date.now(), items });
      if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
      return items;
    } catch (err) {
      if (hit) return hit.items; // keep the last good list through a temporary outage
      throw err;
    }
  }

  return {
    async getFeed(channelIds, options = {}) {
      const maxAgeHours =
        typeof options.maxAgeHours === 'number' && Number.isFinite(options.maxAgeHours) && options.maxAgeHours >= 0
          ? options.maxAgeHours
          : config.feedMaxAgeHours;
      const excludeShorts = options.excludeShorts ?? true;
      const ids = [...new Set(channelIds.filter(isValidChannelId))].slice(0, 100);
      const errors: FeedError[] = [];
      const byId = new Map<string, FeedItem>();

      for (let i = 0; i < ids.length; i += POLL_CONCURRENCY) {
        await Promise.all(
          ids.slice(i, i + POLL_CONCURRENCY).map(async (id) => {
            try {
              const items = await cachedChannelFeed(id, excludeShorts, options.force === true, options.signal);
              for (const item of items) byId.set(item.videoId, item);
            } catch (err) {
              errors.push({
                channelId: id,
                title: id,
                error: err instanceof Error ? err.message : 'Feed fetch failed',
              });
            }
          }),
        );
      }

      let items = withinWindow([...byId.values()], maxAgeHours);
      if (excludeShorts) items = items.filter((item) => !item.isShort);
      items.sort((a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!));

      return {
        items: items.slice(0, MAX_FEED_ITEMS),
        lastRefreshedAt: new Date().toISOString(),
        polling: false,
        maxAgeHours,
        excludeShorts,
        channelCount: ids.length,
        errors,
      };
    },
  };
}
