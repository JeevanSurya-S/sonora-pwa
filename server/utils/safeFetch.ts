import dns from 'node:dns/promises';
import net from 'node:net';
import { AppError } from './errors.js';

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface SafeFetchResult {
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
}

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const DEFAULT_MAX_REDIRECTS = 5;

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.home.arpa'];

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

function isPublicIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  const [a, b, c] = octets;

  if (a === 0) return false; // 0.0.0.0/8 unspecified / current network
  if (a === 10) return false; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved / broadcast
  return true;
}

function expandIpv6Groups(raw: string): number[] | null {
  let ip = raw.toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);

  // Convert trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) to two hex groups
  if (ip.includes('.')) {
    const lastColon = ip.lastIndexOf(':');
    if (lastColon < 0) return null;
    const octets = parseIpv4Octets(ip.slice(lastColon + 1));
    if (!octets) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const sides = ip.split('::');
  if (sides.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(':');
    const out: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };

  const left = parseSide(sides[0] ?? '');
  if (!left) return null;

  if (sides.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parseSide(sides[1] ?? '');
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPublicIpv6(raw: string): boolean {
  const g = expandIpv6Groups(raw);
  if (!g) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // Unspecified :: and loopback ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 <= 1) {
    return false;
  }

  // IPv4-compatible ::a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return false;
  }

  // IPv4-mapped ::ffff:0:0/96 -> delegate to IPv4 check
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    const ip4 = `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
    return isPublicIpv4(ip4);
  }

  // Discard prefix 100::/64
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return false;

  // NAT64 well-known / local-use prefixes (64:ff9b::/96, 64:ff9b:1::/48)
  if (g0 === 0x0064 && g1 === 0xff9b) return false;

  // Documentation 2001:db8::/32
  if (g0 === 0x2001 && g1 === 0x0db8) return false;

  // Unique local fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) return false;

  // Link-local fe80::/10 and deprecated site-local fec0::/10
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return false;

  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return false;

  return true;
}

export function isPublicIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPublicIpv4(ip);
  if (family === 6) return isPublicIpv6(ip);
  return false;
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/**
 * Validates URL syntax strictly (public https:// on port 443, no credentials, no local hostnames or private IP literals).
 * Suitable for both server-side pre-checks and validating podcast enclosure/artwork URLs.
 */
export function isAllowedHttpsUrlSyntax(rawUrl: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '443') return null;

  const bareHost = stripBrackets(parsed.hostname).toLowerCase().replace(/\.+$/, '');
  if (!bareHost) return null;
  if (bareHost === 'localhost' || BLOCKED_HOSTNAME_SUFFIXES.some((s) => bareHost.endsWith(s))) {
    return null;
  }

  // If IP literal (including IPv6), check range immediately
  if (net.isIP(bareHost) !== 0) {
    if (!isPublicIp(bareHost)) return null;
    return parsed;
  }

  // Block ambiguous decimal/hex/octal single-label IPv4 tricks like http://2130706433 or 0x7f000001
  if (!bareHost.includes('.')) return null;
  if (/^\d+$/.test(bareHost) || /^0x[0-9a-f]+$/i.test(bareHost)) return null;
  if (/^[\d.x]+$/i.test(bareHost) && !parseIpv4Octets(bareHost)) return null;

  return parsed;
}

async function defaultLookup(hostname: string): Promise<Array<{ address: string; family: number }>> {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

export async function assertPublicHttpsUrl(
  rawUrl: string,
  lookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>> = defaultLookup,
): Promise<URL> {
  const parsed = isAllowedHttpsUrlSyntax(rawUrl);
  if (!parsed) {
    throw new AppError(400, 'INVALID_URL', 'Blocked non-HTTPS or disallowed URL host.', false);
  }

  const bareHost = stripBrackets(parsed.hostname).toLowerCase().replace(/\.+$/, '');
  if (net.isIP(bareHost) !== 0) {
    if (!isPublicIp(bareHost)) {
      throw new AppError(400, 'INVALID_URL', 'Blocked private or non-public IP address.', false);
    }
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(bareHost);
  } catch {
    throw new AppError(502, 'UPSTREAM_ERROR', 'Could not resolve feed host.', true);
  }

  if (!records || records.length === 0) {
    throw new AppError(400, 'INVALID_URL', 'Feed host resolved to no addresses.', false);
  }

  for (const record of records) {
    if (!isPublicIp(record.address)) {
      throw new AppError(400, 'INVALID_URL', 'Blocked private or non-public host resolution.', false);
    }
  }

  return parsed;
}

async function readBodyWithLimit(res: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new AppError(502, 'UPSTREAM_ERROR', 'Upstream response exceeded size limit.', false);
    }
  }

  if (!res.body) {
    return Buffer.alloc(0);
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new AppError(502, 'UPSTREAM_ERROR', 'Upstream response exceeded size limit.', false);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

/**
 * Fetches a URL enforcing public HTTPS only on the initial request and every redirect hop,
 * with explicit timeout and response byte limit.
 */
export async function safeFetchPublicHttps(
  initialUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const fetchFn = options.fetchFn ?? fetch;
  const lookupFn = options.lookupFn ?? defaultLookup;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;

  let currentUrl = initialUrl;

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const safeUrl = await assertPublicHttpsUrl(currentUrl, lookupFn);
      const res = await fetchFn(safeUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: options.headers,
        signal: combinedSignal,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location) {
          throw new AppError(502, 'UPSTREAM_ERROR', 'Redirect response missing Location header.', true);
        }
        if (hop >= maxRedirects) {
          throw new AppError(502, 'UPSTREAM_ERROR', 'Too many redirects while fetching feed.', false);
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new AppError(502, 'UPSTREAM_ERROR', `Upstream returned HTTP ${res.status}.`, true);
      }

      const body = await readBodyWithLimit(res, maxBytes);
      return {
        url: safeUrl.toString(),
        status: res.status,
        contentType: res.headers.get('content-type') ?? '',
        body,
      };
    }

    throw new AppError(502, 'UPSTREAM_ERROR', 'Too many redirects while fetching feed.', false);
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (controller.signal.aborted) {
      throw new AppError(504, 'UPSTREAM_ERROR', 'Feed request timed out.', true);
    }
    throw new AppError(
      502,
      'UPSTREAM_ERROR',
      err instanceof Error ? err.message : 'Failed to fetch upstream feed.',
      true,
    );
  } finally {
    clearTimeout(timer);
  }
}
