import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PLAYER_CLIENTS = '';
export const DEFAULT_COOKIES_B64_PATH = '/tmp/sonora-cookies.txt';
export const MIN_FEED_POLL_INTERVAL_MS = 60_000;

export interface AppConfig {
  port: number;
  nodeEnv: string;
  allowedOrigin: string;
  dataDir: string;
  ytdlpPath: string;
  ffmpegPath: string;
  ytdlpJsRuntime: string;
  ytdlpPlayerClients: string;
  ytdlpProxy: string;
  ytdlpCookiesFile: string;
  ytdlpCookiesB64: string;
  ytdlpCookiesB64Path: string;
  streamCacheTtlMs: number;
  maxPlaylistItems: number;
  feedMaxAgeHours: number;
  feedPollIntervalMs: number;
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
  const dataDir = (env.DATA_DIR ?? '').trim() || path.join(cwd, 'data');
  const rawPollInterval = parseIntEnv(env.FEED_POLL_INTERVAL_MS, 300_000, 1);

  return {
    port: parseIntEnv(env.PORT, 3000, 1),
    nodeEnv: env.NODE_ENV ?? 'development',
    allowedOrigin: (env.ALLOWED_ORIGIN ?? '').trim(),
    dataDir,
    ytdlpPath: (env.YTDLP_PATH ?? 'yt-dlp').trim(),
    ffmpegPath: (env.FFMPEG_PATH ?? 'ffmpeg').trim(),
    ytdlpJsRuntime: (env.YTDLP_JS_RUNTIME ?? 'node').trim(),
    ytdlpPlayerClients: (env.YTDLP_PLAYER_CLIENTS ?? DEFAULT_PLAYER_CLIENTS).trim(),
    ytdlpProxy: (env.YTDLP_PROXY ?? '').trim(),
    ytdlpCookiesFile: (env.YTDLP_COOKIES_FILE ?? '').trim(),
    ytdlpCookiesB64: (env.YTDLP_COOKIES_B64 ?? '').trim(),
    ytdlpCookiesB64Path: (env.YTDLP_COOKIES_B64_PATH ?? DEFAULT_COOKIES_B64_PATH).trim(),
    streamCacheTtlMs: parseIntEnv(env.STREAM_CACHE_TTL_MS, 10 * 60 * 1000, 1000),
    maxPlaylistItems: Math.min(100, parseIntEnv(env.MAX_PLAYLIST_ITEMS, 50, 1)),
    feedMaxAgeHours: parseIntEnv(env.FEED_MAX_AGE_HOURS, 72, 0),
    feedPollIntervalMs: Math.max(MIN_FEED_POLL_INTERVAL_MS, rawPollInterval),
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
