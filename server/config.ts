import os from 'node:os';
import path from 'node:path';

export interface AppConfig {
  port: number;
  nodeEnv: string;
  allowedOrigin: string;
  youtubeApiKey: string;
  ytdlpPath: string;
  ffmpegPath: string;
  ytdlpJsRuntime: string;
  ytdlpCookiesFile: string;
  streamCacheTtlMs: number;
  maxPlaylistItems: number;
  sponsorBlockApiUrl: string;
  sponsorBlockCacheTtlMs: number;
  sponsorBlockEmptyCacheTtlMs: number;
  sponsorBlockTimeoutMs: number;
  sponsorBlockTmpDir: string;
  sponsorBlockTmpTtlMs: number;
  sponsorBlockTmpMaxEntries: number;
  processTimeoutMs: number;
  staticDir: string;
}

function parseIntEnv(raw: string | undefined, fallback: number, min = 1): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const cwd = process.cwd();
  return {
    port: parseIntEnv(env.PORT, 3000, 1),
    nodeEnv: env.NODE_ENV ?? 'development',
    allowedOrigin: (env.ALLOWED_ORIGIN ?? '').trim(),
    youtubeApiKey: (env.YOUTUBE_API_KEY ?? '').trim(),
    ytdlpPath: (env.YTDLP_PATH ?? 'yt-dlp').trim(),
    ffmpegPath: (env.FFMPEG_PATH ?? 'ffmpeg').trim(),
    ytdlpJsRuntime: (env.YTDLP_JS_RUNTIME ?? 'node').trim(),
    ytdlpCookiesFile: (env.YTDLP_COOKIES_FILE ?? '').trim(),
    streamCacheTtlMs: parseIntEnv(env.STREAM_CACHE_TTL_MS, 10 * 60 * 1000, 1000),
    maxPlaylistItems: Math.min(100, parseIntEnv(env.MAX_PLAYLIST_ITEMS, 50, 1)),
    sponsorBlockApiUrl: (env.SPONSORBLOCK_API_URL ?? 'https://sponsor.ajay.app').replace(/\/+$/, ''),
    sponsorBlockCacheTtlMs: parseIntEnv(env.SPONSORBLOCK_CACHE_TTL_MS, 30 * 60 * 1000, 1000),
    sponsorBlockEmptyCacheTtlMs: parseIntEnv(env.SPONSORBLOCK_EMPTY_CACHE_TTL_MS, 10 * 60 * 1000, 1000),
    sponsorBlockTimeoutMs: parseIntEnv(env.SPONSORBLOCK_TIMEOUT_MS, 4000, 200),
    sponsorBlockTmpDir:
      (env.SPONSORBLOCK_TMP_DIR ?? '').trim() || path.join(os.tmpdir(), 'sonora-sb-tmp'),
    sponsorBlockTmpTtlMs: parseIntEnv(env.SPONSORBLOCK_TMP_TTL_MS, 15 * 60 * 1000, 1000),
    sponsorBlockTmpMaxEntries: parseIntEnv(env.SPONSORBLOCK_TMP_MAX_ENTRIES, 8, 1),
    processTimeoutMs: parseIntEnv(env.PROCESS_TIMEOUT_MS, 30_000, 1000),
    staticDir: path.join(cwd, 'dist'),
  };
}
