import type { AppConfig } from '../config.js';
import type { InstancesResponse, PoolInstanceCandidate } from '../../src/shared/types.js';
import { isAllowedHttpsUrlSyntax, safeFetchPublicHttps } from '../utils/safeFetch.js';

export interface InstancesService {
  getInstances(options?: { force?: boolean; signal?: AbortSignal }): Promise<InstancesResponse>;
}

const PIPED_REGISTRY_URL = 'https://piped-instances.kavin.rocks/';
const PIPED_DOCS_FALLBACK_URL =
  'https://raw.githubusercontent.com/TeamPiped/documentation/main/content/docs/public-instances/index.md';
const INVIDIOUS_REGISTRY_URL = 'https://api.invidious.io/instances.json?sort_by=type,health';

const REGISTRY_TIMEOUT_MS = 6000;
const REGISTRY_MAX_BYTES = 2 * 1024 * 1024;

// Known API-disabled or permanently broken public hosts pruned automatically.
const BLOCKED_HOSTS = new Set<string>(['yt.chocolatemoo53.com']);

function normalizeInstanceUrl(raw: string): string | null {
  const parsed = isAllowedHttpsUrlSyntax(raw);
  if (!parsed) return null;
  const host = parsed.hostname.toLowerCase();
  if (
    host.endsWith('.onion') ||
    host.endsWith('.i2p') ||
    host.endsWith('.ygg') ||
    BLOCKED_HOSTS.has(host)
  ) {
    return null;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function parsePipedRegistryJson(json: unknown): PoolInstanceCandidate[] {
  if (!Array.isArray(json)) return [];
  const out: PoolInstanceCandidate[] = [];
  const seen = new Set<string>();
  for (const item of json) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawUrl = typeof rec.api_url === 'string' ? rec.api_url.trim() : '';
    const url = normalizeInstanceUrl(rawUrl);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      kind: 'piped',
      url,
      name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : new URL(url).hostname,
      apiEnabled: true,
      cors: true,
      region: typeof rec.locations === 'string' ? rec.locations : undefined,
      source: 'registry',
    });
  }
  return out;
}

export function parsePipedDocsMarkdown(md: string): PoolInstanceCandidate[] {
  const out: PoolInstanceCandidate[] = [];
  const seen = new Set<string>();
  for (const line of md.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cols = line.split('|').map((c) => c.trim());
    if (cols.length < 3) continue;
    const urlMatch = (cols[2] ?? '').match(/https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._-]*)*/i);
    if (!urlMatch?.[0]) continue;
    const raw = urlMatch[0].replace(/\/registered\/badge.*$/i, '');
    const url = normalizeInstanceUrl(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const name = (cols[1] ?? '').replace(/[*_`]/g, '').trim() || new URL(url).hostname;
    out.push({
      kind: 'piped',
      url,
      name,
      apiEnabled: true,
      cors: null,
      source: 'docs',
    });
  }
  return out;
}

export function parseInvidiousRegistryJson(json: unknown): PoolInstanceCandidate[] {
  if (!Array.isArray(json)) return [];
  const out: PoolInstanceCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of json) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const host = typeof entry[0] === 'string' ? entry[0].trim().toLowerCase() : '';
    const meta = entry[1];
    if (!meta || typeof meta !== 'object') continue;
    const m = meta as Record<string, unknown>;
    if (m.type !== 'https') continue;
    if (m.api === false) continue;
    if (BLOCKED_HOSTS.has(host)) continue;

    const rawUri = typeof m.uri === 'string' ? m.uri.trim() : '';
    const url = normalizeInstanceUrl(rawUri);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      kind: 'invidious',
      url,
      name: host || new URL(url).hostname,
      apiEnabled: m.api === true,
      cors: typeof m.cors === 'boolean' ? m.cors : null,
      region: typeof m.region === 'string' ? m.region : undefined,
      source: 'registry',
    });
  }
  return out;
}

export function createInstancesService(
  config: AppConfig,
  fetchFn: typeof fetch = fetch,
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>,
  nowFn: () => number = Date.now,
): InstancesService {
  let cached: { at: number; response: InstancesResponse } | null = null;
  let inflight: Promise<InstancesResponse> | null = null;

  async function refresh(signal?: AbortSignal): Promise<InstancesResponse> {
    const warnings: string[] = [];
    let piped: PoolInstanceCandidate[] = [];
    let invidious: PoolInstanceCandidate[] = [];

    const fetchPiped = async () => {
      try {
        const res = await safeFetchPublicHttps(PIPED_REGISTRY_URL, {
          timeoutMs: REGISTRY_TIMEOUT_MS,
          maxBytes: REGISTRY_MAX_BYTES,
          headers: { Accept: 'application/json' },
          signal,
          fetchFn,
          lookupFn,
        });
        piped = parsePipedRegistryJson(JSON.parse(res.body.toString('utf8')) as unknown);
      } catch (err) {
        warnings.push(
          `Piped registry unavailable (${err instanceof Error ? err.message : 'error'}); trying docs fallback.`,
        );
        try {
          const fallback = await safeFetchPublicHttps(PIPED_DOCS_FALLBACK_URL, {
            timeoutMs: REGISTRY_TIMEOUT_MS,
            maxBytes: REGISTRY_MAX_BYTES,
            headers: { Accept: 'text/plain' },
            signal,
            fetchFn,
            lookupFn,
          });
          piped = parsePipedDocsMarkdown(fallback.body.toString('utf8'));
        } catch (err2) {
          warnings.push(
            `Piped docs fallback failed (${err2 instanceof Error ? err2.message : 'error'}).`,
          );
        }
      }
    };

    const fetchInvidious = async () => {
      try {
        const res = await safeFetchPublicHttps(INVIDIOUS_REGISTRY_URL, {
          timeoutMs: REGISTRY_TIMEOUT_MS,
          maxBytes: REGISTRY_MAX_BYTES,
          headers: { Accept: 'application/json' },
          signal,
          fetchFn,
          lookupFn,
        });
        invidious = parseInvidiousRegistryJson(JSON.parse(res.body.toString('utf8')) as unknown);
      } catch (err) {
        warnings.push(
          `Invidious registry unavailable (${err instanceof Error ? err.message : 'error'}).`,
        );
      }
    };

    await Promise.all([fetchPiped(), fetchInvidious()]);

    const combined = [...piped, ...invidious];
    const nowMs = nowFn();

    if (combined.length === 0 && cached) {
      return {
        ...cached.response,
        cached: true,
        warnings: [...warnings, 'Serving stale cached instance list.'],
      };
    }

    const response: InstancesResponse = {
      instances: combined,
      fetchedAt: new Date(nowMs).toISOString(),
      cached: false,
      warnings,
    };
    cached = { at: nowMs, response };
    return response;
  }

  return {
    async getInstances(options = {}): Promise<InstancesResponse> {
      const nowMs = nowFn();
      if (!options.force && cached && nowMs - cached.at < config.instancesCacheTtlMs) {
        return {
          ...cached.response,
          cached: true,
        };
      }
      if (!inflight) {
        inflight = refresh(options.signal).finally(() => {
          inflight = null;
        });
      }
      return inflight;
    },
  };
}
