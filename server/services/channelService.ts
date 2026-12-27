import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import type { ChannelSubscription } from '../../src/shared/types.js';
import { isValidChannelId, parseChannelInput } from '../../src/shared/youtubeUrl.js';
import { AppError, classifyYtDlpError } from '../utils/errors.js';
import type { ProcessRunner } from './processRunner.js';
import type { CookiesService } from './cookiesService.js';
import { buildYtDlpBaseArgs } from './ytdlpArgs.js';

export interface ChannelService {
  listChannels(): ChannelSubscription[];
  addChannel(input: string, signal?: AbortSignal): Promise<ChannelSubscription>;
  syncChannels(incoming: unknown[]): ChannelSubscription[];
  removeChannel(channelId: string): { removed: boolean; channelId: string; channels: ChannelSubscription[] };
}

const MAX_CHANNELS = 100;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(Number.parseInt(h, 16)));
}

export function extractChannelMetaFromHtml(html: string): {
  channelId: string | null;
  title: string | null;
  avatar: string | null;
  handle: string | null;
} {
  let channelId: string | null = null;
  const rssMatch =
    html.match(/feeds\/videos\.xml\?channel_id=(UC[A-Za-z0-9_-]{22})/) ??
    html.match(/"rssUrl"\s*:\s*"[^"]*channel_id=(UC[A-Za-z0-9_-]{22})"/);
  if (rssMatch?.[1]) channelId = rssMatch[1];

  if (!channelId) {
    const extMatch =
      html.match(/"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"/) ??
      html.match(/"channelId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"/) ??
      html.match(/<meta\s+itemprop="channelId"\s+content="(UC[A-Za-z0-9_-]{22})"/i) ??
      html.match(/<link\s+itemprop="url"\s+href="https?:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/i);
    if (extMatch?.[1]) channelId = extMatch[1];
  }

  const titleMatch =
    html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i) ??
    html.match(/<meta\s+name="title"\s+content="([^"]+)"/i) ??
    html.match(/"channelMetadataRenderer"\s*:\s*\{\s*"title"\s*:\s*"([^"]+)"/) ??
    html.match(/<title>([^<]+)<\/title>/i);
  let title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).replace(/\s*-\s*YouTube\s*$/i, '').trim() : null;
  if (!title || /before you continue to youtube/i.test(title)) title = null;

  const avatarMatch =
    html.match(/<meta\s+property="og:image"\s+content="([^"]+)"/i) ??
    html.match(/<link\s+rel="image_src"\s+href="([^"]+)"/i) ??
    html.match(/"avatar"\s*:\s*\{\s*"thumbnails"\s*:\s*\[\s*\{\s*"url"\s*:\s*"(https?:[^"]+)"/);
  const avatar = avatarMatch?.[1]
    ? decodeHtmlEntities(avatarMatch[1].replace(/\\u0026/g, '&')).trim()
    : null;

  const handleMatch =
    html.match(/"canonicalBaseUrl"\s*:\s*"\/(@[A-Za-z0-9._-]{3,40})"/) ??
    html.match(/"vanityChannelUrl"\s*:\s*"https?:\/\/www\.youtube\.com\/(@[A-Za-z0-9._-]{3,40})"/);
  const handle = handleMatch?.[1] ? handleMatch[1] : null;

  return { channelId, title, avatar, handle };
}

function sanitizeChannel(raw: unknown): ChannelSubscription | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ChannelSubscription>;
  const channelId = typeof obj.channelId === 'string' ? obj.channelId.trim() : '';
  if (!isValidChannelId(channelId)) return null;

  const title =
    typeof obj.title === 'string' && obj.title.trim()
      ? obj.title.trim().slice(0, 140)
      : channelId;
  const handle =
    typeof obj.handle === 'string' && obj.handle.trim().startsWith('@')
      ? obj.handle.trim().slice(0, 50)
      : null;
  const avatar =
    typeof obj.avatar === 'string' && /^https?:\/\//i.test(obj.avatar.trim())
      ? obj.avatar.trim().slice(0, 500)
      : '';
  const url =
    typeof obj.url === 'string' && /^https:\/\/www\.youtube\.com\//i.test(obj.url.trim())
      ? obj.url.trim()
      : handle
        ? `https://www.youtube.com/${handle}`
        : `https://www.youtube.com/channel/${channelId}`;
  const addedAt =
    typeof obj.addedAt === 'string' && !Number.isNaN(Date.parse(obj.addedAt))
      ? obj.addedAt
      : new Date().toISOString();

  return { channelId, handle, title, avatar, url, addedAt };
}

function pickAvatarFromJson(info: Record<string, unknown>): string {
  const thumbs = info.thumbnails;
  if (Array.isArray(thumbs) && thumbs.length > 0) {
    const valid = thumbs.filter(
      (t): t is { url: string; width?: number } =>
        Boolean(t && typeof t === 'object' && typeof (t as { url?: unknown }).url === 'string'),
    );
    valid.sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
    const chosen = valid.find((t) => (t.width ?? 0) <= 500) ?? valid[0];
    if (chosen?.url) {
      return chosen.url.startsWith('//') ? `https:${chosen.url}` : chosen.url;
    }
  }
  if (typeof info.thumbnail === 'string' && info.thumbnail.trim()) {
    return info.thumbnail.startsWith('//') ? `https:${info.thumbnail}` : info.thumbnail;
  }
  return '';
}

export function createChannelService(
  config: AppConfig,
  runner: ProcessRunner,
  cookiesService?: CookiesService,
  fetchFn: typeof fetch = fetch,
): ChannelService {
  const filePath = path.join(config.dataDir, 'channels.json');
  let channels: ChannelSubscription[] = loadFromDisk();

  function loadFromDisk(): ChannelSubscription[] {
    try {
      if (!fs.existsSync(filePath)) return [];
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
      if (!Array.isArray(parsed)) return [];
      const seen = new Set<string>();
      const valid: ChannelSubscription[] = [];
      for (const item of parsed) {
        const clean = sanitizeChannel(item);
        if (clean && !seen.has(clean.channelId)) {
          seen.add(clean.channelId);
          valid.push(clean);
        }
      }
      return valid.slice(0, MAX_CHANNELS);
    } catch {
      return [];
    }
  }

  function saveToDisk() {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmpPath = `${filePath}.tmp.${Date.now()}`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(channels, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  async function fetchChannelPageHtml(url: string, signal?: AbortSignal): Promise<ReturnType<typeof extractChannelMetaFromHtml> | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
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
      if (!res.ok) return null;
      const html = await res.text();
      return extractChannelMetaFromHtml(html);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function resolveViaYtDlp(targetUrlOrQuery: string, signal?: AbortSignal): Promise<ChannelSubscription> {
    const isSearch = targetUrlOrQuery.startsWith('ytsearch1:');
    const args = isSearch
      ? [
          ...buildYtDlpBaseArgs(config, cookiesService),
          '--dump-json',
          '--flat-playlist',
          '--playlist-items',
          '1',
          '--no-warnings',
          '--skip-download',
          '--',
          targetUrlOrQuery,
        ]
      : [
          ...buildYtDlpBaseArgs(config, cookiesService),
          '--dump-single-json',
          '--playlist-items',
          '1',
          '--no-warnings',
          '--skip-download',
          '--',
          targetUrlOrQuery,
        ];

    const result = await runner.run(config.ytdlpPath, args, {
      timeoutMs: config.processTimeoutMs,
      signal,
    });

    if (result.exitCode !== 0 && !result.stdout.trim()) {
      throw classifyYtDlpError(result.stderr, 'Could not resolve YouTube channel.');
    }

    const firstJsonLine = result.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.startsWith('{'));

    if (!firstJsonLine) {
      throw new AppError(404, 'INVALID_CHANNEL', 'Could not find a matching YouTube channel.', false);
    }

    let info: Record<string, unknown>;
    try {
      info = JSON.parse(firstJsonLine) as Record<string, unknown>;
    } catch {
      throw new AppError(502, 'EXTRACTOR_ERROR', 'yt-dlp returned invalid channel metadata.', true);
    }

    const rawId =
      (typeof info.channel_id === 'string' && info.channel_id) ||
      (typeof info.id === 'string' && isValidChannelId(info.id) ? info.id : '') ||
      '';

    if (!isValidChannelId(rawId)) {
      throw new AppError(404, 'INVALID_CHANNEL', 'Could not resolve canonical YouTube UC channel ID.', false);
    }

    const handleCandidate =
      typeof info.uploader_id === 'string' && info.uploader_id.startsWith('@')
        ? info.uploader_id
        : null;
    const title =
      (typeof info.channel === 'string' && info.channel.trim()) ||
      (typeof info.uploader === 'string' && info.uploader.trim()) ||
      (typeof info.title === 'string' && info.title.trim()) ||
      rawId;

    return {
      channelId: rawId,
      handle: handleCandidate,
      title,
      avatar: pickAvatarFromJson(info),
      url: handleCandidate
        ? `https://www.youtube.com/${handleCandidate}`
        : `https://www.youtube.com/channel/${rawId}`,
      addedAt: new Date().toISOString(),
    };
  }

  function upsert(sub: ChannelSubscription): ChannelSubscription {
    const existingIdx = channels.findIndex((c) => c.channelId === sub.channelId);
    if (existingIdx >= 0) {
      const existing = channels[existingIdx]!;
      const merged: ChannelSubscription = {
        ...existing,
        title: sub.title || existing.title,
        handle: sub.handle ?? existing.handle,
        avatar: sub.avatar || existing.avatar,
        url: sub.url || existing.url,
      };
      channels[existingIdx] = merged;
      saveToDisk();
      return merged;
    }
    if (channels.length >= MAX_CHANNELS) {
      throw new AppError(400, 'INVALID_CHANNEL', `Maximum of ${MAX_CHANNELS} followed channels reached.`, false);
    }
    channels.unshift(sub);
    saveToDisk();
    return sub;
  }

  return {
    listChannels(): ChannelSubscription[] {
      return [...channels];
    },

    async addChannel(rawInput: string, signal?: AbortSignal): Promise<ChannelSubscription> {
      const trimmed = rawInput.trim();
      if (!trimmed) {
        throw new AppError(400, 'INVALID_CHANNEL', 'Enter a YouTube channel URL, @handle, video link, or name.', false);
      }

      const parsed = parseChannelInput(trimmed);

      if (parsed.kind === 'channelId') {
        const htmlMeta = await fetchChannelPageHtml(parsed.url, signal);
        if (htmlMeta) {
          return upsert({
            channelId: parsed.channelId,
            handle: htmlMeta.handle,
            title: htmlMeta.title ?? parsed.channelId,
            avatar: htmlMeta.avatar ?? '',
            url: htmlMeta.handle ? `https://www.youtube.com/${htmlMeta.handle}` : parsed.url,
            addedAt: new Date().toISOString(),
          });
        }
        try {
          const viaYtDlp = await resolveViaYtDlp(parsed.url, signal);
          return upsert(viaYtDlp);
        } catch {
          return upsert({
            channelId: parsed.channelId,
            handle: null,
            title: parsed.channelId,
            avatar: '',
            url: parsed.url,
            addedAt: new Date().toISOString(),
          });
        }
      }

      if (parsed.kind === 'handle' || parsed.kind === 'channelUrl') {
        const htmlMeta = await fetchChannelPageHtml(parsed.url, signal);
        if (htmlMeta?.channelId && isValidChannelId(htmlMeta.channelId)) {
          const handle = parsed.kind === 'handle' ? parsed.handle : htmlMeta.handle;
          return upsert({
            channelId: htmlMeta.channelId,
            handle,
            title: htmlMeta.title ?? handle ?? htmlMeta.channelId,
            avatar: htmlMeta.avatar ?? '',
            url: handle ? `https://www.youtube.com/${handle}` : `https://www.youtube.com/channel/${htmlMeta.channelId}`,
            addedAt: new Date().toISOString(),
          });
        }
        const viaYtDlp = await resolveViaYtDlp(parsed.url, signal);
        return upsert({
          ...viaYtDlp,
          handle: parsed.kind === 'handle' ? parsed.handle : viaYtDlp.handle,
        });
      }

      if (parsed.kind === 'video') {
        const viaYtDlp = await resolveViaYtDlp(parsed.url, signal);
        // Best-effort avatar enrichment from channel page
        if (!viaYtDlp.avatar) {
          const htmlMeta = await fetchChannelPageHtml(`https://www.youtube.com/channel/${viaYtDlp.channelId}`, signal);
          if (htmlMeta?.avatar) viaYtDlp.avatar = htmlMeta.avatar;
          if (!viaYtDlp.handle && htmlMeta?.handle) viaYtDlp.handle = htmlMeta.handle;
        }
        return upsert(viaYtDlp);
      }

      // Bare channel name query
      const safeQuery = parsed.query.replace(/[\r\n]+/g, ' ').trim();
      const viaSearch = await resolveViaYtDlp(`ytsearch1:${safeQuery}`, signal);
      if (!viaSearch.avatar) {
        const htmlMeta = await fetchChannelPageHtml(`https://www.youtube.com/channel/${viaSearch.channelId}`, signal);
        if (htmlMeta?.avatar) viaSearch.avatar = htmlMeta.avatar;
        if (htmlMeta?.title) viaSearch.title = htmlMeta.title;
        if (!viaSearch.handle && htmlMeta?.handle) viaSearch.handle = htmlMeta.handle;
      }
      return upsert(viaSearch);
    },

    syncChannels(incoming: unknown[]): ChannelSubscription[] {
      const existingMap = new Map(channels.map((c) => [c.channelId, c]));
      const next: ChannelSubscription[] = [];
      const seen = new Set<string>();

      for (const raw of incoming) {
        const clean = sanitizeChannel(raw);
        if (!clean || seen.has(clean.channelId)) continue;
        seen.add(clean.channelId);
        const existing = existingMap.get(clean.channelId);
        next.push(existing ?? clean);
        if (next.length >= MAX_CHANNELS) break;
      }

      for (const existing of channels) {
        if (!seen.has(existing.channelId) && next.length < MAX_CHANNELS) {
          seen.add(existing.channelId);
          next.push(existing);
        }
      }

      channels = next;
      saveToDisk();
      return [...channels];
    },

    removeChannel(channelId: string) {
      if (!isValidChannelId(channelId)) {
        throw new AppError(400, 'INVALID_CHANNEL', 'Invalid YouTube channel ID.', false);
      }
      const before = channels.length;
      channels = channels.filter((c) => c.channelId !== channelId);
      const removed = channels.length !== before;
      if (removed) saveToDisk();
      return { removed, channelId, channels: [...channels] };
    },
  };
}
