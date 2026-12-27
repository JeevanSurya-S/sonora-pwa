import type { AppConfig } from '../config.js';
import { isValidVideoId } from '../../src/shared/youtubeUrl.js';
import { AppError, classifyYtDlpError } from '../utils/errors.js';
import type { ProcessRunner } from './processRunner.js';
import type { CookiesService } from './cookiesService.js';
import { buildYtDlpBaseArgs } from './ytdlpArgs.js';

export interface ResolvedStream {
  videoId: string;
  url: string;
  headers: Record<string, string>;
  contentType: string;
  contentLength: number | null;
  duration: number;
  ext: string;
  acodec: string;
  isIosNativeM4a: boolean;
  title: string;
  channel: string;
  expiresAt: number;
}

export interface StreamService {
  resolveStream(
    videoId: string,
    options?: { forceRefresh?: boolean; signal?: AbortSignal },
  ): Promise<ResolvedStream>;
  invalidate(videoId: string): void;
  clearCache(): void;
}

interface YtDlpFormat {
  url?: string;
  ext?: string;
  acodec?: string;
  vcodec?: string;
  filesize?: number | null;
  filesize_approx?: number | null;
  http_headers?: Record<string, string>;
  has_drm?: boolean;
  drm?: boolean;
  protocol?: string;
}

interface YtDlpStreamInfo extends YtDlpFormat {
  id?: string;
  title?: string;
  channel?: string;
  uploader?: string;
  duration?: number | null;
  is_live?: boolean;
  live_status?: string;
  requested_formats?: YtDlpFormat[];
  formats?: YtDlpFormat[];
}

function extractUrlExpireMs(streamUrl: string, fallbackTtlMs: number): number {
  const now = Date.now();
  try {
    const parsed = new URL(streamUrl);
    const expireParam = parsed.searchParams.get('expire');
    if (expireParam && /^\d+$/.test(expireParam)) {
      const expireMs = Number(expireParam) * 1000 - 60_000;
      if (expireMs > now) {
        return Math.min(now + fallbackTtlMs, expireMs);
      }
    }
  } catch {
    // Ignore malformed URL
  }
  return now + fallbackTtlMs;
}

function resolveMimeType(ext: string, acodec: string): { contentType: string; isIosNativeM4a: boolean } {
  const lowerExt = ext.toLowerCase();
  const lowerCodec = acodec.toLowerCase();
  if (lowerExt === 'm4a' || lowerExt === 'mp4' || lowerCodec.startsWith('mp4a')) {
    return { contentType: 'audio/mp4', isIosNativeM4a: true };
  }
  if (lowerExt === 'mp3' || lowerCodec === 'mp3') {
    return { contentType: 'audio/mpeg', isIosNativeM4a: true };
  }
  if (lowerExt === 'aac') {
    return { contentType: 'audio/aac', isIosNativeM4a: true };
  }
  if (lowerExt === 'webm') {
    return { contentType: 'audio/webm', isIosNativeM4a: false };
  }
  if (lowerExt === 'opus' || lowerExt === 'ogg') {
    return { contentType: 'audio/ogg', isIosNativeM4a: false };
  }
  return { contentType: 'audio/mp4', isIosNativeM4a: false };
}

function sanitizeUpstreamHeaders(raw?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!raw) return headers;
  for (const [k, v] of Object.entries(raw)) {
    const lower = k.toLowerCase();
    if (lower === 'host' || lower === 'accept-encoding' || lower === 'range' || lower === 'content-length') {
      continue;
    }
    if (typeof v === 'string' && v.trim()) {
      headers[k] = v;
    }
  }
  return headers;
}

const MAX_CACHE_ENTRIES = 100;

export function createStreamService(
  config: AppConfig,
  runner: ProcessRunner,
  cookiesService?: CookiesService,
): StreamService {
  const cache = new Map<string, ResolvedStream>();
  const inflight = new Map<string, Promise<ResolvedStream>>();

  function setCache(videoId: string, entry: ResolvedStream) {
    if (cache.has(videoId)) {
      cache.delete(videoId);
    } else if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(videoId, entry);
  }

  return {
    async resolveStream(videoId, options = {}): Promise<ResolvedStream> {
      if (!isValidVideoId(videoId)) {
        throw new AppError(400, 'INVALID_ID', 'Invalid YouTube video ID.', false);
      }

      const now = Date.now();
      if (!options.forceRefresh) {
        const hit = cache.get(videoId);
        if (hit && hit.expiresAt > now) {
          cache.delete(videoId);
          cache.set(videoId, hit);
          return hit;
        }
        if (hit) cache.delete(videoId);
      } else {
        cache.delete(videoId);
      }

      const existing = inflight.get(videoId);
      if (existing && !options.forceRefresh) {
        return existing;
      }

      const job = (async (): Promise<ResolvedStream> => {
        const formatSelector = 'bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio';
        const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;

        const runAttempt = async (label: string, playerClients?: string) => {
          const args = [
            ...buildYtDlpBaseArgs(config, cookiesService, playerClients ? { playerClients } : undefined),
            '--no-playlist',
            '--dump-single-json',
            '--no-warnings',
            '--skip-download',
            '-f',
            formatSelector,
            '--',
            videoUrl,
          ];
          const result = await runner.run(config.ytdlpPath, args, {
            timeoutMs: config.processTimeoutMs,
            signal: options.signal,
          });
          if (result.exitCode !== 0) {
            const stderrSnippet = result.stderr.trim().slice(0, 2000) || '(empty stderr)';
            console.error(
              `[sonora:stream] yt-dlp failed for ${videoId} (attempt=${label}, exit=${result.exitCode}): ${stderrSnippet}`,
            );
          }
          return result;
        };

        const canUseFallback = !config.ytdlpPlayerClients || config.ytdlpPlayerClients.toLowerCase() === 'default';
        let result = await runAttempt(canUseFallback ? 'default' : config.ytdlpPlayerClients);
        let parsedInfo: YtDlpStreamInfo | null = null;

        if (result.exitCode === 0) {
          try {
            parsedInfo = JSON.parse(result.stdout) as YtDlpStreamInfo;
          } catch {
            console.error(
              `[sonora:stream] yt-dlp returned invalid JSON for ${videoId} (attempt=primary): ${result.stdout.slice(0, 400)}`,
            );
          }
        }

        if ((!parsedInfo || result.exitCode !== 0) && canUseFallback && !options.signal?.aborted) {
          const primaryErr =
            result.exitCode !== 0
              ? classifyYtDlpError(result.stderr, 'Failed to resolve YouTube audio stream.')
              : new AppError(502, 'EXTRACTOR_ERROR', 'yt-dlp returned invalid JSON metadata.', true);

          if (primaryErr.code === 'EXTRACTOR_ERROR' || primaryErr.code === 'RATE_LIMITED') {
            const fallbackClients = 'mweb,tv,web_safari';
            const fbResult = await runAttempt(`fallback:${fallbackClients}`, fallbackClients);
            if (fbResult.exitCode === 0) {
              try {
                parsedInfo = JSON.parse(fbResult.stdout) as YtDlpStreamInfo;
                result = fbResult;
              } catch {
                console.error(
                  `[sonora:stream] yt-dlp returned invalid JSON for ${videoId} (attempt=fallback): ${fbResult.stdout.slice(0, 400)}`,
                );
              }
            } else {
              const fbErr = classifyYtDlpError(fbResult.stderr, 'Failed to resolve YouTube audio stream.');
              throw fbErr.code === 'RATE_LIMITED' ? fbErr : primaryErr.code === 'RATE_LIMITED' ? primaryErr : fbErr;
            }
          } else {
            throw primaryErr;
          }
        }

        if (result.exitCode !== 0) {
          throw classifyYtDlpError(result.stderr, 'Failed to resolve YouTube audio stream.');
        }

        if (!parsedInfo) {
          throw new AppError(502, 'EXTRACTOR_ERROR', 'yt-dlp returned invalid JSON metadata.', true);
        }

        const info: YtDlpStreamInfo = parsedInfo;

        if (info.has_drm || info.drm) {
          throw new AppError(
            422,
            'DRM_PROTECTED',
            'This video is DRM-protected and cannot be streamed here.',
            false,
          );
        }

        if (info.is_live || info.live_status === 'is_live' || info.live_status === 'is_upcoming') {
          throw new AppError(
            422,
            'LIVE_UNSUPPORTED',
            'Live streams and upcoming premieres are not supported for audio-only seeking.',
            false,
          );
        }

        const chosen: YtDlpFormat = info.url ? info : info.requested_formats?.[0] ?? info;
        if (chosen.has_drm || chosen.drm) {
          throw new AppError(
            422,
            'DRM_PROTECTED',
            'This video stream is DRM-protected and cannot be streamed here.',
            false,
          );
        }

        if (!chosen.url || typeof chosen.url !== 'string') {
          throw new AppError(404, 'UNAVAILABLE', 'No playable audio stream was found for this video.', false);
        }

        const ext = (chosen.ext ?? info.ext ?? '').trim();
        const acodec = (chosen.acodec ?? info.acodec ?? '').trim();
        const { contentType, isIosNativeM4a } = resolveMimeType(ext, acodec);
        const contentLength =
          typeof chosen.filesize === 'number' && chosen.filesize > 0
            ? chosen.filesize
            : typeof info.filesize === 'number' && info.filesize > 0
              ? info.filesize
              : null;

        const entry: ResolvedStream = {
          videoId,
          url: chosen.url,
          headers: sanitizeUpstreamHeaders(chosen.http_headers ?? info.http_headers),
          contentType,
          contentLength,
          duration:
            typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0
              ? Math.floor(info.duration)
              : 0,
          ext,
          acodec,
          isIosNativeM4a,
          title: (info.title ?? 'Untitled audio').trim(),
          channel: (info.channel ?? info.uploader ?? 'Unknown channel').trim(),
          expiresAt: extractUrlExpireMs(chosen.url, config.streamCacheTtlMs),
        };

        setCache(videoId, entry);
        return entry;
      })();

      inflight.set(videoId, job);
      try {
        return await job;
      } finally {
        if (inflight.get(videoId) === job) {
          inflight.delete(videoId);
        }
      }
    },

    invalidate(videoId: string) {
      cache.delete(videoId);
    },

    clearCache() {
      cache.clear();
    },
  };
}
