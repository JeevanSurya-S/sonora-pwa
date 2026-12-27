import type { ChannelSubscription } from '../../src/shared/types.js';
import { isValidChannelId, parseChannelInput } from '../../src/shared/youtubeUrl.js';
import { AppError } from '../utils/errors.js';

/** Stateless pure-HTTP channel lookup (zero yt-dlp, zero stored subscriptions). */
export interface ChannelService {
  resolveChannel(input: string, signal?: AbortSignal): Promise<ChannelSubscription>;
}

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => {
      const code = Number.parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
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
      html.match(
        /<link\s+itemprop="url"\s+href="https?:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/i,
      ) ??
      html.match(/"browseId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"/);
    if (extMatch?.[1]) channelId = extMatch[1];
  }

  const titleMatch =
    html.match(/<meta\s+property="og:title"\s+content="([^"]+)"/i) ??
    html.match(/<meta\s+name="title"\s+content="([^"]+)"/i) ??
    html.match(/"channelMetadataRenderer"\s*:\s*\{\s*"title"\s*:\s*"([^"]+)"/) ??
    html.match(/"author"\s*:\s*"([^"]+)"/) ??
    html.match(/<title>([^<]+)<\/title>/i);
  let title = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1]).replace(/\s*-\s*YouTube\s*$/i, '').trim()
    : null;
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

export function createChannelService(fetchFn: typeof fetch = fetch): ChannelService {
  async function fetchHtml(url: string, signal?: AbortSignal): Promise<string | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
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
      return await res.text();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async resolveChannel(rawInput: string, signal?: AbortSignal): Promise<ChannelSubscription> {
      const trimmed = rawInput.trim();
      if (!trimmed) {
        throw new AppError(
          400,
          'INVALID_CHANNEL',
          'Enter a YouTube channel URL, @handle, video link, or name.',
          false,
        );
      }

      const parsed = parseChannelInput(trimmed);

      if (parsed.kind === 'channelId') {
        const html = await fetchHtml(parsed.url, signal);
        const meta = html ? extractChannelMetaFromHtml(html) : null;
        return {
          channelId: parsed.channelId,
          handle: meta?.handle ?? null,
          title: meta?.title ?? parsed.channelId,
          avatar: meta?.avatar ?? '',
          url: meta?.handle ? `https://www.youtube.com/${meta.handle}` : parsed.url,
          addedAt: new Date().toISOString(),
        };
      }

      if (parsed.kind === 'handle' || parsed.kind === 'channelUrl') {
        const html = await fetchHtml(parsed.url, signal);
        const meta = html ? extractChannelMetaFromHtml(html) : null;
        if (!meta?.channelId || !isValidChannelId(meta.channelId)) {
          throw new AppError(
            404,
            'INVALID_CHANNEL',
            'Could not resolve YouTube channel ID from that URL or @handle.',
            false,
          );
        }
        const handle = parsed.kind === 'handle' ? parsed.handle : meta.handle;
        return {
          channelId: meta.channelId,
          handle,
          title: meta.title ?? handle ?? meta.channelId,
          avatar: meta.avatar ?? '',
          url: handle
            ? `https://www.youtube.com/${handle}`
            : `https://www.youtube.com/channel/${meta.channelId}`,
          addedAt: new Date().toISOString(),
        };
      }

      if (parsed.kind === 'video') {
        const html = await fetchHtml(parsed.url, signal);
        const meta = html ? extractChannelMetaFromHtml(html) : null;
        if (!meta?.channelId || !isValidChannelId(meta.channelId)) {
          throw new AppError(404, 'INVALID_CHANNEL', 'Could not resolve channel from that video URL.', false);
        }
        const chanHtml = await fetchHtml(`https://www.youtube.com/channel/${meta.channelId}`, signal);
        const chanMeta = chanHtml ? extractChannelMetaFromHtml(chanHtml) : null;
        return {
          channelId: meta.channelId,
          handle: chanMeta?.handle ?? meta.handle,
          title: chanMeta?.title ?? meta.title ?? meta.channelId,
          avatar: chanMeta?.avatar ?? '',
          url: chanMeta?.handle
            ? `https://www.youtube.com/${chanMeta.handle}`
            : `https://www.youtube.com/channel/${meta.channelId}`,
          addedAt: new Date().toISOString(),
        };
      }

      // Plain channel name query -> search YouTube channels (sp=EgIQAg%3D%3D filters to channels)
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(parsed.query)}&sp=EgIQAg%3D%3D`;
      const html = await fetchHtml(searchUrl, signal);
      const idMatch = html?.match(/"channelRenderer"\s*:\s*\{\s*"channelId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"/);
      const fallbackMatch = idMatch ?? html?.match(/"browseId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"/);
      const channelId = fallbackMatch?.[1];
      if (!channelId || !isValidChannelId(channelId)) {
        throw new AppError(404, 'INVALID_CHANNEL', 'Could not find a matching YouTube channel.', false);
      }
      const chanHtml = await fetchHtml(`https://www.youtube.com/channel/${channelId}`, signal);
      const chanMeta = chanHtml ? extractChannelMetaFromHtml(chanHtml) : null;
      return {
        channelId,
        handle: chanMeta?.handle ?? null,
        title: chanMeta?.title ?? parsed.query,
        avatar: chanMeta?.avatar ?? '',
        url: chanMeta?.handle
          ? `https://www.youtube.com/${chanMeta.handle}`
          : `https://www.youtube.com/channel/${channelId}`,
        addedAt: new Date().toISOString(),
      };
    },
  };
}
