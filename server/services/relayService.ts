import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { AppError } from '../utils/errors.js';
import { assertPublicHttpsUrl, isAllowedHttpsUrlSyntax } from '../utils/safeFetch.js';

export interface RelayStats {
  configured: boolean;
  dailyMbCap: number;
  usedBytes: number;
  remainingBytes: number;
  dayUtc: string;
}

export interface RelayService {
  handle(req: Request, res: Response): Promise<void>;
  getStats(): RelayStats;
}

export interface RelayDeps {
  config: AppConfig;
  fetchFn?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  nowFn?: () => number;
}

const MAX_RELAY_REDIRECTS = 3;
const MAX_REQUEST_BODY_BYTES = 1 * 1024 * 1024; // 1 MB max upload (InnerTube/SABR/WAA payloads are small)
const RATE_WINDOW_MS = 60_000;
const RATE_MAP_MAX = 2000;

const ALLOWED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-type',
  'range',
  'user-agent',
  'x-goog-api-key',
  'x-user-agent',
  'x-youtube-client-name',
  'x-youtube-client-version',
  'x-youtube-bootstrap-logged-in',
  'x-goog-visitor-id',
] as const;

const ALLOWED_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'cache-control',
  'etag',
  'last-modified',
  'x-goog-visitor-id',
] as const;

export function isAllowedRelayHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'youtube.com' || host.endsWith('.youtube.com')) return true;
  if (host.endsWith('.googlevideo.com')) return true;
  if (host.endsWith('.ytimg.com')) return true;
  if (host === 'jnn-pa.googleapis.com') return true;
  return false;
}

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

export function constantTimeSecretMatches(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  return crypto.timingSafeEqual(sha256(provided), sha256(expected));
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function getClientIp(req: Request): string {
  const xff = req.header('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress ?? req.ip ?? 'unknown';
}

function isOriginAllowed(req: Request, allowedOrigin: string): boolean {
  const originHeader = req.header('origin');
  const secFetchSite = req.header('sec-fetch-site')?.toLowerCase();

  if (secFetchSite === 'cross-site') {
    return false;
  }

  if (!originHeader) {
    // Non-browser clients (e.g. curl probe) or same-origin GETs may omit Origin;
    // they are still gated by X-Sonora-Key + Sec-Fetch-Site check above.
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  if (allowedOrigin) {
    try {
      const allowedParsed = new URL(allowedOrigin);
      if (parsedOrigin.origin.toLowerCase() === allowedParsed.origin.toLowerCase()) {
        return true;
      }
    } catch {
      // ignore invalid config
    }
  }

  const forwardedHost = req.header('x-forwarded-host')?.split(',')[0]?.trim();
  const reqHost = (forwardedHost || req.header('host') || '').toLowerCase();
  if (!reqHost) return false;
  return parsedOrigin.host.toLowerCase() === reqHost;
}

export function createRelayService(deps: RelayDeps): RelayService {
  const { config } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const lookupFn = deps.lookupFn;
  const nowFn = deps.nowFn ?? Date.now;

  const capBytes = config.relayDailyMbCap * 1024 * 1024;
  let currentDay = utcDayKey(nowFn());
  let usedBytes = 0;

  const rateBuckets = new Map<string, number[]>();

  function rollDayIfNeeded() {
    const today = utcDayKey(nowFn());
    if (today !== currentDay) {
      currentDay = today;
      usedBytes = 0;
    }
  }

  function checkRateLimit(ip: string): void {
    const now = nowFn();
    const cutoff = now - RATE_WINDOW_MS;
    const prev = rateBuckets.get(ip) ?? [];
    const recent = prev.filter((ts) => ts >= cutoff);
    if (recent.length >= config.relayRateLimitPerMin) {
      rateBuckets.set(ip, recent);
      throw new AppError(429, 'RATE_LIMITED', 'Relay rate limit exceeded. Try again shortly.', true);
    }
    recent.push(now);
    rateBuckets.delete(ip);
    rateBuckets.set(ip, recent);
    if (rateBuckets.size > RATE_MAP_MAX) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest !== undefined) rateBuckets.delete(oldest);
    }
  }

  async function validateTargetUrl(rawUrl: string): Promise<URL> {
    const syntax = isAllowedHttpsUrlSyntax(rawUrl);
    if (!syntax) {
      throw new AppError(400, 'INVALID_URL', 'Relay only accepts valid HTTPS port-443 URLs.', false);
    }
    if (!isAllowedRelayHost(syntax.hostname)) {
      throw new AppError(403, 'FORBIDDEN', 'Host is not in the YouTube relay allowlist.', false);
    }
    return assertPublicHttpsUrl(syntax.toString(), lookupFn);
  }

  function buildUpstreamHeaders(req: Request, targetHost: string): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const name of ALLOWED_REQUEST_HEADERS) {
      const val = req.header(name);
      if (val) headers[name] = val;
    }
    if (
      targetHost === 'youtube.com' ||
      targetHost.endsWith('.youtube.com') ||
      targetHost.endsWith('.googlevideo.com') ||
      targetHost === 'jnn-pa.googleapis.com'
    ) {
      headers.origin = 'https://www.youtube.com';
      headers.referer = 'https://www.youtube.com/';
    }
    return headers;
  }

  function getStats(): RelayStats {
    rollDayIfNeeded();
    return {
      configured: Boolean(config.relaySecret),
      dailyMbCap: config.relayDailyMbCap,
      usedBytes,
      remainingBytes: Math.max(0, capBytes - usedBytes),
      dayUtc: currentDay,
    };
  }

  async function handle(req: Request, res: Response): Promise<void> {
    if (!config.relaySecret) {
      throw new AppError(
        503,
        'RELAY_DISABLED',
        'Relay disabled: RELAY_SECRET is not configured on this server.',
        false,
      );
    }

    const providedKey = req.header('x-sonora-key')?.trim() ?? '';
    if (!providedKey) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing X-Sonora-Key header.', false);
    }
    if (!constantTimeSecretMatches(providedKey, config.relaySecret)) {
      throw new AppError(403, 'FORBIDDEN', 'Invalid X-Sonora-Key header.', false);
    }

    if (!isOriginAllowed(req, config.allowedOrigin)) {
      throw new AppError(403, 'FORBIDDEN', 'Cross-origin relay requests are forbidden.', false);
    }

    const method = req.method.toUpperCase();
    if (!['GET', 'HEAD', 'POST'].includes(method)) {
      throw new AppError(400, 'INVALID_QUERY', 'Relay supports GET, HEAD, and POST only.', false);
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl) {
      throw new AppError(400, 'INVALID_URL', 'Missing target "url" query parameter.', false);
    }

    rollDayIfNeeded();
    if (usedBytes >= capBytes) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Daily relay egress cap (${config.relayDailyMbCap} MB) reached. Resets at 00:00 UTC.`,
        false,
      );
    }

    checkRateLimit(getClientIp(req));

    let bodyBuf: Buffer | undefined;
    if (method === 'POST') {
      if (Buffer.isBuffer(req.body)) {
        bodyBuf = req.body;
      } else if (typeof req.body === 'string') {
        bodyBuf = Buffer.from(req.body, 'utf8');
      } else if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
        bodyBuf = Buffer.from(JSON.stringify(req.body), 'utf8');
      }
      if (bodyBuf && bodyBuf.byteLength > MAX_REQUEST_BODY_BYTES) {
        throw new AppError(400, 'INVALID_QUERY', 'Relay request body exceeds 1 MB limit.', false);
      }
      if (bodyBuf) {
        usedBytes += bodyBuf.byteLength;
        if (usedBytes > capBytes) {
          throw new AppError(429, 'RATE_LIMITED', 'Daily relay egress cap reached.', false);
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.relayTimeoutMs);
    timer.unref();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once('close', onClose);

    try {
      let currentUrl = rawUrl;
      let upstream: globalThis.Response | null = null;

      for (let hop = 0; hop <= MAX_RELAY_REDIRECTS; hop += 1) {
        const safeUrl = await validateTargetUrl(currentUrl);
        upstream = await fetchFn(safeUrl.toString(), {
          method,
          headers: buildUpstreamHeaders(req, safeUrl.hostname),
          body: method === 'POST' && bodyBuf ? new Uint8Array(bodyBuf) : undefined,
          redirect: 'manual',
          signal: controller.signal,
        });

        if (upstream.status >= 300 && upstream.status < 400) {
          const location = upstream.headers.get('location');
          await upstream.body?.cancel().catch(() => {});
          if (!location || hop >= MAX_RELAY_REDIRECTS) {
            throw new AppError(502, 'UPSTREAM_ERROR', 'Upstream redirect limit exceeded.', false);
          }
          currentUrl = new URL(location, safeUrl).toString();
          continue;
        }
        break;
      }

      if (!upstream) {
        throw new AppError(502, 'UPSTREAM_ERROR', 'No upstream response received.', true);
      }

      res.status(upstream.status);
      const hasEncoding = Boolean(upstream.headers.get('content-encoding'));
      for (const h of ALLOWED_RESPONSE_HEADERS) {
        if (h === 'content-length' && hasEncoding && method !== 'HEAD') continue;
        const value = upstream.headers.get(h);
        if (value) res.setHeader(h, value);
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Sonora-Relay-Remaining', String(Math.max(0, capBytes - usedBytes)));

      if (method === 'HEAD' || !upstream.body) {
        await upstream.body?.cancel().catch(() => {});
        res.end();
        return;
      }

      const reader = upstream.body.getReader();
      let reqBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          rollDayIfNeeded();
          reqBytes += value.byteLength;
          usedBytes += value.byteLength;

          if (reqBytes > config.relayMaxBytesPerRequest || usedBytes > capBytes) {
            await reader.cancel().catch(() => {});
            res.destroy();
            return;
          }

          if (!res.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => {
              const doneWait = () => {
                res.removeListener('close', doneWait);
                res.removeListener('drain', doneWait);
                resolve();
              };
              res.once('drain', doneWait);
              res.once('close', doneWait);
            });
          }
        }
        res.end();
      } finally {
        reader.releaseLock();
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (controller.signal.aborted) {
        if (!res.headersSent) {
          throw new AppError(504, 'UPSTREAM_ERROR', 'Relay upstream request timed out.', true);
        }
        res.destroy();
        return;
      }
      throw new AppError(
        502,
        'UPSTREAM_ERROR',
        err instanceof Error ? err.message : 'Relay upstream error.',
        true,
      );
    } finally {
      clearTimeout(timer);
      res.removeListener('close', onClose);
    }
  }

  return { handle, getStats };
}
