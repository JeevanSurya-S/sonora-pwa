export const MIN_FEED_POLL_INTERVAL_MS = 60_000;

export interface AppConfig {
  port: number;
  nodeEnv: string;
  allowedOrigin: string;
  feedMaxAgeHours: number;
  feedPollIntervalMs: number;
  instancesCacheTtlMs: number;
  relaySecret: string;
  relayDailyMbCap: number;
  relayRateLimitPerMin: number;
  relayTimeoutMs: number;
  relayMaxBytesPerRequest: number;
  sabrEnabled: boolean;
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
  const rawPollInterval = parseIntEnv(env.FEED_POLL_INTERVAL_MS, 300_000, 1);

  return {
    port: parseIntEnv(env.PORT, 3000, 1),
    nodeEnv: env.NODE_ENV ?? 'development',
    allowedOrigin: (env.ALLOWED_ORIGIN ?? '').trim(),
    feedMaxAgeHours: parseIntEnv(env.FEED_MAX_AGE_HOURS, 72, 0),
    feedPollIntervalMs: Math.max(MIN_FEED_POLL_INTERVAL_MS, rawPollInterval),
    instancesCacheTtlMs: parseIntEnv(env.INSTANCES_CACHE_TTL_MS, 24 * 60 * 60 * 1000, 60_000),
    relaySecret: (env.RELAY_SECRET ?? '').trim(),
    relayDailyMbCap: parseIntEnv(env.RELAY_DAILY_MB_CAP, 250, 1),
    relayRateLimitPerMin: parseIntEnv(env.RELAY_RATE_LIMIT_PER_MIN, 120, 10),
    relayTimeoutMs: parseIntEnv(env.RELAY_TIMEOUT_MS, 20_000, 1000),
    relayMaxBytesPerRequest: parseIntEnv(
      env.RELAY_MAX_BYTES_PER_REQUEST,
      64 * 1024 * 1024,
      1024 * 1024,
    ),
    sabrEnabled: (env.SABR_ENABLED ?? '1').trim() !== '0',
    staticDir: env.STATIC_DIR ? env.STATIC_DIR : `${cwd}/dist`,
  };
}
