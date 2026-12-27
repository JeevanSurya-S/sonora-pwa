import crypto from 'node:crypto';
import type {
  EpisodesError,
  EpisodesResponse,
  PodcastEpisode,
  PodcastShow,
} from '../../src/shared/types.js';
import { AppError } from '../utils/errors.js';
import { isAllowedHttpsUrlSyntax, safeFetchPublicHttps } from '../utils/safeFetch.js';

export interface PodcastServiceOptions {
  fetchFn?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  cacheTtlMs?: number;
  rssTimeoutMs?: number;
  rssMaxBytes?: number;
  itunesMaxBytes?: number;
  nowFn?: () => number;
}

export interface GetEpisodesOptions {
  maxAgeHours?: number;
  limitPerShow?: number | null;
  signal?: AbortSignal;
}

export interface PodcastService {
  getEpisodes(collectionIds: string[], options?: GetEpisodesOptions): Promise<EpisodesResponse>;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000; // 5 minutes
const DEFAULT_RSS_TIMEOUT_MS = 8000;
const DEFAULT_RSS_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const DEFAULT_ITUNES_MAX_BYTES = 1 * 1024 * 1024; // 1 MB
const MAX_SHOWS_PER_REQUEST = 50;
const MAX_CACHED_SHOWS = 200;
const MAX_STORED_EPISODES_PER_SHOW = 50;
const FETCH_CONCURRENCY = 4;

const AUDIO_EXT_RE = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|mp4|m4b)(?:[?#]|$)/i;

export function isValidCollectionId(raw: string): boolean {
  return /^\d{1,15}$/.test(raw.trim());
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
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

function extractAttrFromTag(block: string, tagName: string, attrName: string): string {
  const escapedTag = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagMatch = block.match(new RegExp(`<${escapedTag}\\b([^>]*)>`, 'i'));
  if (!tagMatch?.[1]) return '';
  const attrs = tagMatch[1];
  const escapedAttr = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const dq = attrs.match(new RegExp(`\\b${escapedAttr}\\s*=\\s*"([^"]*)"`, 'i'));
  if (dq?.[1] !== undefined) return decodeXmlEntities(dq[1]).trim();
  const sq = attrs.match(new RegExp(`\\b${escapedAttr}\\s*=\\s*'([^']*)'`, 'i'));
  if (sq?.[1] !== undefined) return decodeXmlEntities(sq[1]).trim();
  return '';
}

/**
 * Parses iTunes duration strings: "HH:MM:SS", "MM:SS", or integer seconds.
 */
export function parseItunesDuration(raw: string | undefined | null): number {
  if (!raw) return 0;
  const cleaned = raw.trim();
  if (!cleaned) return 0;

  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const secs = Math.floor(Number.parseFloat(cleaned));
    return Number.isFinite(secs) && secs > 0 ? secs : 0;
  }

  if (/^\d+(?::\d{1,2}){1,2}$/.test(cleaned)) {
    const parts = cleaned.split(':').map((p) => Number.parseInt(p, 10));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
    if (parts.length === 2) return (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
    if (parts.length === 3) return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  }

  return 0;
}

function isAudioEnclosure(url: string, rawType: string): boolean {
  const type = rawType.trim().toLowerCase().split(';')[0] ?? '';
  if (type.startsWith('audio/')) return true;
  if (type.startsWith('video/') || type.startsWith('image/') || type.startsWith('text/')) {
    return false;
  }
  return AUDIO_EXT_RE.test(url);
}

function sanitizeHttpsUrl(raw: string | undefined | null): string {
  if (!raw) return '';
  const safe = isAllowedHttpsUrlSyntax(raw);
  return safe ? safe.toString() : '';
}

function makeEpisodeId(collectionId: string, guid: string, audioUrl: string): string {
  const basis = (guid || audioUrl).trim();
  const digest = crypto.createHash('sha256').update(basis).digest('hex').slice(0, 16);
  return `${collectionId}:${digest}`;
}

/**
 * Parses a podcast RSS 2.0 XML feed into normalized PodcastEpisode entries sorted newest-first.
 * Drops items without a valid public HTTPS audio enclosure URL.
 */
export function parsePodcastRss(xml: string, show: PodcastShow): PodcastEpisode[] {
  const headerSlice = xml.split(/<item\b/i)[0] ?? xml;
  const channelArtwork =
    sanitizeHttpsUrl(extractAttrFromTag(headerSlice, 'itunes:image', 'href')) ||
    sanitizeHttpsUrl(extractTag(extractTag(headerSlice, 'image'), 'url')) ||
    sanitizeHttpsUrl(show.artwork);

  const episodes: PodcastEpisode[] = [];
  const seenIds = new Set<string>();
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;

  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1] ?? '';
    const rawEnclosureUrl = extractAttrFromTag(block, 'enclosure', 'url');
    const rawEnclosureType = extractAttrFromTag(block, 'enclosure', 'type');
    const audioUrl = sanitizeHttpsUrl(rawEnclosureUrl);
    if (!audioUrl) continue;
    if (!isAudioEnclosure(audioUrl, rawEnclosureType)) continue;

    const title = extractTag(block, 'title') || 'Untitled episode';
    const rawDate =
      extractTag(block, 'pubDate') ||
      extractTag(block, 'dc:date') ||
      extractTag(block, 'published') ||
      '';
    const parsedMs = rawDate ? Date.parse(rawDate) : Number.NaN;
    const publishedAt = Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : null;

    const duration = parseItunesDuration(extractTag(block, 'itunes:duration'));
    const artwork =
      sanitizeHttpsUrl(extractAttrFromTag(block, 'itunes:image', 'href')) ||
      sanitizeHttpsUrl(extractAttrFromTag(block, 'media:thumbnail', 'url')) ||
      channelArtwork;

    const guid = extractTag(block, 'guid');
    const id = makeEpisodeId(show.collectionId, guid, audioUrl);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const normalizedType = rawEnclosureType.trim().toLowerCase().split(';')[0] ?? '';

    episodes.push({
      id,
      collectionId: show.collectionId,
      showTitle: show.title,
      publisher: show.publisher,
      title,
      publishedAt,
      duration,
      artwork,
      audioUrl,
      audioType: normalizedType.startsWith('audio/') ? normalizedType : 'audio/mpeg',
    });
  }

  episodes.sort((a, b) => {
    const ta = a.publishedAt ? Date.parse(a.publishedAt) : Number.NaN;
    const tb = b.publishedAt ? Date.parse(b.publishedAt) : Number.NaN;
    const aValid = Number.isFinite(ta);
    const bValid = Number.isFinite(tb);
    if (aValid && bValid) return tb - ta;
    if (aValid) return -1;
    if (bValid) return 1;
    return 0;
  });

  return episodes;
}

/**
 * Keeps episodes published within the last `maxAgeHours` hours (drops undated items when window > 0).
 * When `maxAgeHours <= 0`, returns all episodes unchanged.
 */
export function filterEpisodesByAge(
  episodes: PodcastEpisode[],
  maxAgeHours: number,
  nowMs = Date.now(),
): PodcastEpisode[] {
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) {
    return episodes;
  }
  const cutoffMs = nowMs - maxAgeHours * 3_600_000;
  return episodes.filter((ep) => {
    if (!ep.publishedAt) return false;
    const ts = Date.parse(ep.publishedAt);
    return Number.isFinite(ts) && ts >= cutoffMs;
  });
}

interface ItunesLookupResult {
  wrapperType?: string;
  kind?: string;
  collectionId?: number;
  collectionName?: string;
  trackName?: string;
  artistName?: string;
  feedUrl?: string;
  artworkUrl600?: string;
  artworkUrl100?: string;
  primaryGenreName?: string;
  trackCount?: number;
}

interface CachedShowEntry {
  at: number;
  show: PodcastShow;
  episodes: PodcastEpisode[];
}

export function createPodcastService(options: PodcastServiceOptions = {}): PodcastService {
  const fetchFn = options.fetchFn ?? fetch;
  const lookupFn = options.lookupFn;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const rssTimeoutMs = options.rssTimeoutMs ?? DEFAULT_RSS_TIMEOUT_MS;
  const rssMaxBytes = options.rssMaxBytes ?? DEFAULT_RSS_MAX_BYTES;
  const itunesMaxBytes = options.itunesMaxBytes ?? DEFAULT_ITUNES_MAX_BYTES;
  const nowFn = options.nowFn ?? Date.now;

  const cache = new Map<string, CachedShowEntry>();

  function setCache(collectionId: string, entry: CachedShowEntry) {
    cache.delete(collectionId);
    cache.set(collectionId, entry);
    if (cache.size > MAX_CACHED_SHOWS) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  async function lookupFeedsFromItunes(
    ids: string[],
    signal?: AbortSignal,
  ): Promise<Map<string, { show: PodcastShow; feedUrl: string }>> {
    const out = new Map<string, { show: PodcastShow; feedUrl: string }>();
    if (ids.length === 0) return out;

    const url = `https://itunes.apple.com/lookup?id=${encodeURIComponent(ids.join(','))}&entity=podcast`;
    const res = await safeFetchPublicHttps(url, {
      timeoutMs: rssTimeoutMs,
      maxBytes: itunesMaxBytes,
      headers: { Accept: 'application/json' },
      signal,
      fetchFn,
      lookupFn,
    });

    let parsed: { results?: ItunesLookupResult[] };
    try {
      parsed = JSON.parse(res.body.toString('utf8')) as { results?: ItunesLookupResult[] };
    } catch {
      throw new AppError(502, 'UPSTREAM_ERROR', 'iTunes lookup returned invalid JSON.', true);
    }

    const nowIso = new Date(nowFn()).toISOString();
    for (const item of parsed.results ?? []) {
      if (!item || typeof item.collectionId !== 'number') continue;
      const cid = String(item.collectionId);
      if (!isValidCollectionId(cid)) continue;
      const feedUrl = typeof item.feedUrl === 'string' ? item.feedUrl.trim() : '';
      if (!feedUrl) continue;

      const show: PodcastShow = {
        collectionId: cid,
        title: (item.collectionName ?? item.trackName ?? `Show ${cid}`).trim(),
        publisher: (item.artistName ?? 'Unknown publisher').trim(),
        artwork: sanitizeHttpsUrl(item.artworkUrl600 ?? item.artworkUrl100 ?? ''),
        genre: typeof item.primaryGenreName === 'string' ? item.primaryGenreName : undefined,
        trackCount: typeof item.trackCount === 'number' ? item.trackCount : undefined,
        addedAt: nowIso,
      };
      out.set(cid, { show, feedUrl });
    }

    return out;
  }

  return {
    async getEpisodes(collectionIds, reqOptions = {}): Promise<EpisodesResponse> {
      const nowMs = nowFn();
      const maxAgeHours =
        typeof reqOptions.maxAgeHours === 'number' &&
        Number.isFinite(reqOptions.maxAgeHours) &&
        reqOptions.maxAgeHours >= 0
          ? reqOptions.maxAgeHours
          : 72;
      const limitPerShow =
        typeof reqOptions.limitPerShow === 'number' &&
        Number.isFinite(reqOptions.limitPerShow) &&
        reqOptions.limitPerShow > 0
          ? Math.min(50, Math.floor(reqOptions.limitPerShow))
          : null;

      const ids = [...new Set(collectionIds.map((id) => id.trim()).filter(isValidCollectionId))].slice(
        0,
        MAX_SHOWS_PER_REQUEST,
      );

      if (ids.length === 0) {
        return {
          episodes: [],
          shows: {},
          fetchedAt: new Date(nowMs).toISOString(),
          maxAgeHours,
          limitPerShow,
          errors: [],
        };
      }

      const shows: Record<string, PodcastShow> = {};
      const collected: PodcastEpisode[] = [];
      const errors: EpisodesError[] = [];
      const staleIds: string[] = [];

      for (const id of ids) {
        const hit = cache.get(id);
        if (hit && nowMs - hit.at < cacheTtlMs) {
          shows[id] = hit.show;
          const perShowItems = limitPerShow ? hit.episodes.slice(0, limitPerShow) : hit.episodes;
          collected.push(...perShowItems);
        } else {
          staleIds.push(id);
        }
      }

      if (staleIds.length > 0) {
        let lookupMap: Map<string, { show: PodcastShow; feedUrl: string }> | null = null;
        try {
          lookupMap = await lookupFeedsFromItunes(staleIds, reqOptions.signal);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'iTunes lookup failed.';
          for (const id of staleIds) {
            const hit = cache.get(id);
            if (hit) {
              shows[id] = hit.show;
              collected.push(...(limitPerShow ? hit.episodes.slice(0, limitPerShow) : hit.episodes));
            } else {
              errors.push({ collectionId: id, title: `Show ${id}`, error: message });
            }
          }
        }

        if (lookupMap) {
          for (let i = 0; i < staleIds.length; i += FETCH_CONCURRENCY) {
            const batch = staleIds.slice(i, i + FETCH_CONCURRENCY);
            await Promise.all(
              batch.map(async (id) => {
                const hit = cache.get(id);
                const meta = lookupMap!.get(id);
                if (!meta) {
                  if (hit) {
                    shows[id] = hit.show;
                    collected.push(
                      ...(limitPerShow ? hit.episodes.slice(0, limitPerShow) : hit.episodes),
                    );
                  } else {
                    errors.push({
                      collectionId: id,
                      title: `Show ${id}`,
                      error: 'No RSS feed found for this podcast ID.',
                    });
                  }
                  return;
                }

                try {
                  const res = await safeFetchPublicHttps(meta.feedUrl, {
                    timeoutMs: rssTimeoutMs,
                    maxBytes: rssMaxBytes,
                    headers: {
                      Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
                      'User-Agent': 'SonoraPodcastReader/1.0 (+https://sonora-pwa-production.up.railway.app)',
                    },
                    signal: reqOptions.signal,
                    fetchFn,
                    lookupFn,
                  });
                  const xml = res.body.toString('utf8');
                  if (!xml.includes('<rss') && !xml.includes('<item') && !xml.includes('<channel')) {
                    throw new AppError(502, 'UPSTREAM_ERROR', 'Feed did not return valid RSS XML.', true);
                  }
                  const parsed = parsePodcastRss(xml, meta.show).slice(0, MAX_STORED_EPISODES_PER_SHOW);
                  setCache(id, { at: nowMs, show: meta.show, episodes: parsed });
                  shows[id] = meta.show;
                  collected.push(...(limitPerShow ? parsed.slice(0, limitPerShow) : parsed));
                } catch (err) {
                  if (hit) {
                    shows[id] = hit.show;
                    collected.push(
                      ...(limitPerShow ? hit.episodes.slice(0, limitPerShow) : hit.episodes),
                    );
                  } else {
                    errors.push({
                      collectionId: id,
                      title: meta.show.title,
                      error: err instanceof Error ? err.message : 'Failed to fetch podcast RSS.',
                    });
                  }
                }
              }),
            );
          }
        }
      }

      const filtered = filterEpisodesByAge(collected, maxAgeHours, nowMs);
      filtered.sort((a, b) => {
        const ta = a.publishedAt ? Date.parse(a.publishedAt) : Number.NaN;
        const tb = b.publishedAt ? Date.parse(b.publishedAt) : Number.NaN;
        const aValid = Number.isFinite(ta);
        const bValid = Number.isFinite(tb);
        if (aValid && bValid) return tb - ta;
        if (aValid) return -1;
        if (bValid) return 1;
        return 0;
      });

      return {
        episodes: filtered,
        shows,
        fetchedAt: new Date(nowMs).toISOString(),
        maxAgeHours,
        limitPerShow,
        errors,
      };
    },
  };
}
