import type { AppConfig } from '../config.js';
import type { ChannelSubscription, FeedError, FeedItem, FeedResponse } from '../../src/shared/types.js';
import { buildYouTubeThumbnail, isValidChannelId, isValidVideoId } from '../../src/shared/youtubeUrl.js';

export interface FeedQueryOptions {
  maxAgeHours?: number;
  excludeShorts?: boolean;
  force?: boolean;
  signal?: AbortSignal;
}

export interface FeedService {
  getFeed(channelIds: string[], options?: FeedQueryOptions): Promise<FeedResponse>;
}

const MAX_CHANNELS_PER_REQUEST = 20;
const MAX_FEED_ITEMS = 200;
const POLL_CONCURRENCY = 4;
const RSS_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 4 * 60_000;
const CACHE_MAX_ENTRIES = 200;

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number.parseInt(n, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
      const code = Number.parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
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

    const parsedDate =
      published && !Number.isNaN(Date.parse(published)) ? new Date(published).toISOString() : null;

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

export function createFeedService(
  config: AppConfig,
  fetchFn: typeof fetch = fetch,
  nowFn: () => number = Date.now,
): FeedService {
  const cache = new Map<string, { at: number; items: FeedItem[] }>();

  /** Drops items missing a valid publishedAt or older than maxAgeHours. */
  function withinWindow(items: FeedItem[], maxAgeHours: number, nowMs: number): FeedItem[] {
    const cutoffMs = maxAgeHours > 0 ? nowMs - maxAgeHours * 3_600_000 : 0;
    return items.filter((item) => {
      if (!item.publishedAt) return false;
      const ts = Date.parse(item.publishedAt);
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

  async function fetchChannelRss(
    channel: ChannelSubscription,
    excludeShorts: boolean,
    signal?: AbortSignal,
  ): Promise<FeedItem[]> {
    const idWithoutUc = channel.channelId.startsWith('UC')
      ? channel.channelId.slice(2)
      : channel.channelId;

    // Use UULF playlist by default to exclude Shorts server-side at YouTube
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

    throw new Error(`YouTube RSS returned HTTP ${rss.status || 'network error'}`);
  }

  async function cachedChannelFeed(
    channelId: string,
    excludeShorts: boolean,
    force: boolean,
    signal?: AbortSignal,
  ): Promise<{ items: FeedItem[]; warning?: string }> {
    const key = `${channelId}:${excludeShorts}`;
    const hit = cache.get(key);
    const nowMs = nowFn();
    if (hit && !force && nowMs - hit.at < CACHE_TTL_MS) return { items: hit.items };

    const channel: ChannelSubscription = {
      channelId,
      handle: null,
      title: channelId,
      avatar: '',
      url: `https://www.youtube.com/channel/${channelId}`,
      addedAt: '',
    };

    try {
      const items = await fetchChannelRss(channel, excludeShorts, signal);
      cache.delete(key);
      cache.set(key, { at: nowMs, items });
      if (cache.size > CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      return { items };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Feed fetch failed';
      if (hit) {
        return { items: hit.items, warning: `Showing cached uploads (${msg})` };
      }
      throw err;
    }
  }

  return {
    async getFeed(channelIds, options = {}) {
      const nowMs = nowFn();
      const maxAgeHours =
        typeof options.maxAgeHours === 'number' && Number.isFinite(options.maxAgeHours) && options.maxAgeHours >= 0
          ? options.maxAgeHours
          : config.feedMaxAgeHours;
      const excludeShorts = options.excludeShorts ?? true;
      const ids = [...new Set(channelIds.map((id) => id.trim()).filter(isValidChannelId))].slice(
        0,
        MAX_CHANNELS_PER_REQUEST,
      );
      const errors: FeedError[] = [];
      const byId = new Map<string, FeedItem>();

      for (let i = 0; i < ids.length; i += POLL_CONCURRENCY) {
        await Promise.all(
          ids.slice(i, i + POLL_CONCURRENCY).map(async (id) => {
            try {
              const result = await cachedChannelFeed(id, excludeShorts, options.force === true, options.signal);
              for (const item of result.items) byId.set(item.videoId, item);
              if (result.warning) {
                errors.push({ channelId: id, title: id, error: result.warning });
              }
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

      let items = withinWindow([...byId.values()], maxAgeHours, nowMs);
      if (excludeShorts) items = items.filter((item) => !item.isShort);
      items.sort((a, b) => Date.parse(b.publishedAt!) - Date.parse(a.publishedAt!));

      return {
        items: items.slice(0, MAX_FEED_ITEMS),
        lastRefreshedAt: new Date(nowMs).toISOString(),
        maxAgeHours,
        excludeShorts,
        channelCount: ids.length,
        errors,
      };
    },
  };
}
