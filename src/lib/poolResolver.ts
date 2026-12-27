import type {
  CustomInstancesConfig,
  InstanceHealthRecord,
  InstanceKind,
  PoolInstanceCandidate,
} from '../shared/types.ts';
import { fetchInstances } from './api.ts';
import {
  loadCustomInstances,
  loadInstanceHealthMap,
  saveInstanceHealthMap,
} from '../state/storage.ts';

export interface ResolvedAudioStream {
  videoId: string;
  url: string;
  mimeType: string;
  bitrate: number;
  instanceUrl: string;
  instanceKind: InstanceKind;
  instanceName: string;
  latencyMs: number;
  expiresAtMs: number;
}

export interface PoolResolverOptions {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  timeoutMs?: number;
  concurrency?: number;
  candidates?: PoolInstanceCandidate[];
  skipRangeProbe?: boolean;
}

const DEFAULT_TIMEOUT_MS = 6000;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_TTL_MS = 30 * 60_000;
const EXPIRE_SAFETY_MARGIN_MS = 60_000;
const EWMA_ALPHA = 0.35;
const BASE_QUARANTINE_MS = 30_000;
const MAX_QUARANTINE_MS = 30 * 60_000;
const SKIP_HOSTS = new Set<string>(['yt.chocolatemoo53.com']);

const resolvedCache = new Map<string, ResolvedAudioStream>();
let registryCache: { at: number; items: PoolInstanceCandidate[] } | null = null;
const REGISTRY_MEMORY_TTL_MS = 10 * 60_000;

export function parseUpstreamExpireMs(streamUrl: string, nowMs = Date.now()): number {
  try {
    const parsed = new URL(streamUrl);
    const exp = parsed.searchParams.get('expire');
    if (exp && /^\d{9,12}$/.test(exp)) {
      const ms = Number.parseInt(exp, 10) * 1000 - EXPIRE_SAFETY_MARGIN_MS;
      if (ms > nowMs + 10_000) return ms;
      return nowMs + 10_000;
    }
  } catch {
    // ignore
  }
  return nowMs + DEFAULT_TTL_MS;
}

function getOrCreateRecord(
  map: Record<string, InstanceHealthRecord>,
  candidate: PoolInstanceCandidate,
): InstanceHealthRecord {
  const existing = map[candidate.url];
  if (existing) return existing;
  return {
    url: candidate.url,
    kind: candidate.kind,
    ewmaMs: null,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    quarantinedUntilMs: 0,
    lastError: null,
    lastStatus: null,
    lastCheckedAtMs: 0,
  };
}

export function recordInstanceSuccess(
  url: string,
  kind: InstanceKind,
  latencyMs: number,
  nowMs = Date.now(),
): void {
  const map = loadInstanceHealthMap();
  const prev = getOrCreateRecord(map, {
    url,
    kind,
    name: url,
    apiEnabled: true,
    cors: true,
    source: 'registry',
  });
  const nextEwma =
    prev.ewmaMs === null ? latencyMs : Math.round(EWMA_ALPHA * latencyMs + (1 - EWMA_ALPHA) * prev.ewmaMs);
  map[url] = {
    ...prev,
    ewmaMs: nextEwma,
    successes: prev.successes + 1,
    consecutiveFailures: 0,
    quarantinedUntilMs: 0,
    lastError: null,
    lastStatus: 206,
    lastCheckedAtMs: nowMs,
  };
  saveInstanceHealthMap(map);
}

export function recordInstanceFailure(
  url: string,
  kind: InstanceKind,
  status: number | null,
  reason: string,
  nowMs = Date.now(),
): void {
  const map = loadInstanceHealthMap();
  const prev = getOrCreateRecord(map, {
    url,
    kind,
    name: url,
    apiEnabled: true,
    cors: true,
    source: 'registry',
  });
  const consecutive = prev.consecutiveFailures + 1;
  const shouldQuarantine =
    status === null || status === 403 || status === 429 || (status >= 500 && status <= 599) || status === 410;
  const backoffMs = shouldQuarantine
    ? Math.min(MAX_QUARANTINE_MS, BASE_QUARANTINE_MS * Math.pow(2, consecutive - 1))
    : 15_000;
  map[url] = {
    ...prev,
    failures: prev.failures + 1,
    consecutiveFailures: consecutive,
    quarantinedUntilMs: nowMs + backoffMs,
    lastError: reason.slice(0, 140),
    lastStatus: status,
    lastCheckedAtMs: nowMs,
  };
  saveInstanceHealthMap(map);
}

export function quarantineInstance(url: string, kind: InstanceKind, reason: string, status: number | null = null): void {
  recordInstanceFailure(url, kind, status, reason);
  // Evict any cached stream URLs from this failed instance
  for (const [vid, item] of resolvedCache.entries()) {
    if (item.instanceUrl === url) resolvedCache.delete(vid);
  }
}

export function resetInstanceHealth(): void {
  saveInstanceHealthMap({});
  resolvedCache.clear();
}

export function getHealthSnapshot(): Record<string, InstanceHealthRecord> {
  return loadInstanceHealthMap();
}

export function mergeCustomInstances(
  registry: PoolInstanceCandidate[],
  custom: CustomInstancesConfig,
): PoolInstanceCandidate[] {
  const out: PoolInstanceCandidate[] = [];
  const seen = new Set<string>();

  const add = (item: PoolInstanceCandidate) => {
    try {
      const host = new URL(item.url).hostname.toLowerCase();
      if (SKIP_HOSTS.has(host)) return;
    } catch {
      return;
    }
    if (seen.has(item.url)) return;
    seen.add(item.url);
    out.push(item);
  };

  for (const url of custom.piped) {
    add({ kind: 'piped', url, name: new URL(url).hostname, apiEnabled: true, cors: null, source: 'custom' });
  }
  for (const url of custom.invidious) {
    add({
      kind: 'invidious',
      url,
      name: new URL(url).hostname,
      apiEnabled: true,
      cors: null,
      source: 'custom',
    });
  }
  for (const url of custom.cobalt) {
    add({ kind: 'cobalt', url, name: new URL(url).hostname, apiEnabled: true, cors: null, source: 'custom' });
  }
  for (const item of registry) {
    add(item);
  }
  return out;
}

export async function loadCandidatePool(force = false): Promise<PoolInstanceCandidate[]> {
  const custom = loadCustomInstances();
  if (!force && registryCache && Date.now() - registryCache.at < REGISTRY_MEMORY_TTL_MS) {
    return mergeCustomInstances(registryCache.items, custom);
  }
  try {
    const resp = await fetchInstances({ force });
    registryCache = { at: Date.now(), items: resp.instances };
    return mergeCustomInstances(resp.instances, custom);
  } catch {
    return mergeCustomInstances(registryCache?.items ?? [], custom);
  }
}

export function rankHealthyCandidates(
  candidates: PoolInstanceCandidate[],
  healthMap: Record<string, InstanceHealthRecord>,
  nowMs = Date.now(),
  excludeUrls?: Set<string>,
): PoolInstanceCandidate[] {
  const eligible = candidates.filter((c) => {
    if (excludeUrls?.has(c.url)) return false;
    const h = healthMap[c.url];
    if (h && h.quarantinedUntilMs > nowMs) return false;
    return true;
  });

  return eligible.sort((a, b) => {
    // Prefer custom user-added instances first, then lower EWMA latency, then API-confirmed
    if (a.source === 'custom' && b.source !== 'custom') return -1;
    if (b.source === 'custom' && a.source !== 'custom') return 1;
    const ha = healthMap[a.url];
    const hb = healthMap[b.url];
    const la = ha?.ewmaMs ?? 1500;
    const lb = hb?.ewmaMs ?? 1500;
    if (la !== lb) return la - lb;
    if (a.apiEnabled && !b.apiEnabled) return -1;
    if (b.apiEnabled && !a.apiEnabled) return 1;
    return 0;
  });
}

function isSafariMp4Audio(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  if (!lower.includes('audio/mp4')) return false;
  if (lower.includes('codecs=')) return lower.includes('mp4a');
  return true;
}

async function probeRangeCors(
  mediaUrl: string,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const res = await fetchFn(mediaUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-1023' },
      signal,
    });
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    await res.body?.cancel().catch(() => {});
    if (res.status !== 206 && res.status !== 200) return false;
    if (ct && !ct.includes('mp4') && !ct.includes('audio') && !ct.includes('octet-stream')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function resolveFromInstance(
  candidate: PoolInstanceCandidate,
  videoId: string,
  fetchFn: typeof fetch,
  signal: AbortSignal,
  skipRangeProbe: boolean,
  nowMs: number,
): Promise<ResolvedAudioStream> {
  const t0 = nowMs;
  const startedAt = Date.now();
  let streamUrl = '';
  let mimeType = 'audio/mp4';
  let bitrate = 0;

  try {
    if (candidate.kind === 'piped') {
      const res = await fetchFn(`${candidate.url}/streams/${encodeURIComponent(videoId)}`, {
        headers: { Accept: 'application/json' },
        signal,
      });
      if (!res.ok) {
        recordInstanceFailure(candidate.url, candidate.kind, res.status, `HTTP ${res.status}`, nowMs);
        throw new Error(`Piped HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        audioStreams?: Array<{ url?: string; mimeType?: string; codec?: string; bitrate?: number }>;
      };
      const mp4s = (data.audioStreams ?? [])
        .filter((s) => s.url && isSafariMp4Audio(`${s.mimeType ?? ''}; codecs="${s.codec ?? ''}"`))
        .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
      const chosen = mp4s[0];
      if (!chosen?.url) {
        recordInstanceFailure(candidate.url, candidate.kind, 422, 'No audio/mp4 stream', nowMs);
        throw new Error('No audio/mp4 stream');
      }
      streamUrl = chosen.url;
      mimeType = chosen.mimeType ?? 'audio/mp4';
      bitrate = chosen.bitrate ?? 0;
    } else if (candidate.kind === 'invidious') {
      const res = await fetchFn(
        `${candidate.url}/api/v1/videos/${encodeURIComponent(videoId)}?fields=adaptiveFormats`,
        {
          headers: { Accept: 'application/json' },
          signal,
        },
      );
      if (!res.ok) {
        recordInstanceFailure(candidate.url, candidate.kind, res.status, `HTTP ${res.status}`, nowMs);
        throw new Error(`Invidious HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        adaptiveFormats?: Array<{ url?: string; type?: string; bitrate?: string | number }>;
      };
      const mp4s = (data.adaptiveFormats ?? [])
        .filter((f) => f.url && isSafariMp4Audio(f.type ?? ''))
        .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
      const chosen = mp4s[0];
      if (!chosen?.url) {
        recordInstanceFailure(candidate.url, candidate.kind, 422, 'No audio/mp4 format', nowMs);
        throw new Error('No audio/mp4 format');
      }
      streamUrl = chosen.url;
      mimeType = chosen.type ?? 'audio/mp4';
      bitrate = Number(chosen.bitrate) || 0;
    } else {
      // Cobalt API (v10 JSON POST)
      const res = await fetchFn(`${candidate.url}/`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          url: `https://www.youtube.com/watch?v=${videoId}`,
          downloadMode: 'audio',
          audioFormat: 'm4a',
        }),
        signal,
      });
      if (!res.ok) {
        recordInstanceFailure(candidate.url, candidate.kind, res.status, `HTTP ${res.status}`, nowMs);
        throw new Error(`Cobalt HTTP ${res.status}`);
      }
      const data = (await res.json()) as { status?: string; url?: string; error?: { code?: string } };
      if (!data.url || (data.status !== 'tunnel' && data.status !== 'redirect' && data.status !== 'stream')) {
        recordInstanceFailure(
          candidate.url,
          candidate.kind,
          422,
          data.error?.code ?? `Cobalt status ${data.status ?? 'error'}`,
          nowMs,
        );
        throw new Error(`Cobalt ${data.status ?? 'error'}`);
      }
      streamUrl = data.url;
      mimeType = 'audio/mp4';
      bitrate = 128_000;
    }

    if (!/^https:\/\//i.test(streamUrl)) {
      recordInstanceFailure(candidate.url, candidate.kind, 422, 'Non-HTTPS media URL', nowMs);
      throw new Error('Non-HTTPS media URL');
    }

    if (!skipRangeProbe) {
      const probeOk = await probeRangeCors(streamUrl, fetchFn, signal);
      if (!probeOk) {
        recordInstanceFailure(candidate.url, candidate.kind, 403, 'Media Range/CORS probe failed', nowMs);
        throw new Error('Media Range/CORS probe failed');
      }
    }

    const latencyMs = Math.max(1, Date.now() - startedAt);
    recordInstanceSuccess(candidate.url, candidate.kind, latencyMs, t0);
    return {
      videoId,
      url: streamUrl,
      mimeType,
      bitrate,
      instanceUrl: candidate.url,
      instanceKind: candidate.kind,
      instanceName: candidate.name,
      latencyMs,
      expiresAtMs: parseUpstreamExpireMs(streamUrl, t0),
    };
  } catch (err) {
    if (signal.aborted) {
      // Distinguish timeout from losing a hedged race (do not penalize race losers!)
      throw err;
    }
    throw err;
  }
}

export function getCachedResolvedStream(videoId: string, nowMs = Date.now()): ResolvedAudioStream | null {
  const hit = resolvedCache.get(videoId);
  if (hit && hit.expiresAtMs > nowMs) return hit;
  if (hit) resolvedCache.delete(videoId);
  return null;
}

/**
 * Races the top 3 healthy pool instances concurrently (6s timeout each) using Promise.any,
 * aborting losing requests immediately and caching the winner until upstream expire=.
 */
export async function resolveAudioFromPool(
  videoId: string,
  options: PoolResolverOptions & { excludeUrls?: Set<string> } = {},
): Promise<ResolvedAudioStream> {
  const nowFn = options.nowFn ?? Date.now;
  const nowMs = nowFn();

  if (!options.excludeUrls?.size) {
    const cached = getCachedResolvedStream(videoId, nowMs);
    if (cached) return cached;
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const concurrency = Math.max(1, Math.min(5, options.concurrency ?? DEFAULT_CONCURRENCY));
  const candidates = options.candidates ?? (await loadCandidatePool());
  const ranked = rankHealthyCandidates(candidates, loadInstanceHealthMap(), nowMs, options.excludeUrls);

  if (ranked.length === 0) {
    throw new Error('No healthy public audio pool instances available.');
  }

  const winners = ranked.slice(0, concurrency);
  const controllers = winners.map(() => new AbortController());
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  let winnerSettled = false;

  const racePromises = winners.map((candidate, idx) => {
    const ac = controllers[idx]!;
    const timer = setTimeout(() => {
      if (!winnerSettled) {
        recordInstanceFailure(candidate.url, candidate.kind, null, 'Timeout (6s)', nowFn());
      }
      ac.abort(new Error('timeout'));
    }, timeoutMs);
    timers.push(timer);

    return resolveFromInstance(
      candidate,
      videoId,
      fetchFn,
      ac.signal,
      Boolean(options.skipRangeProbe),
      nowMs,
    ).then((result) => {
      winnerSettled = true;
      return result;
    });
  });

  try {
    const winner = await Promise.any(racePromises);
    resolvedCache.set(videoId, winner);
    return winner;
  } catch {
    // If all 3 top instances failed and more healthy instances exist, try the next wave once
    if (ranked.length > concurrency) {
      const nextExclude = new Set(options.excludeUrls ?? []);
      for (const w of winners) nextExclude.add(w.url);
      return resolveAudioFromPool(videoId, { ...options, excludeUrls: nextExclude });
    }
    throw new Error('All public audio pool instances failed to resolve an audio/mp4 stream.');
  } finally {
    for (const t of timers) clearTimeout(t);
    for (const ac of controllers) {
      if (!ac.signal.aborted) ac.abort(new Error('lost-race'));
    }
  }
}

export function prefetchAudioFromPool(videoId: string): void {
  if (!videoId || getCachedResolvedStream(videoId)) return;
  void resolveAudioFromPool(videoId).catch(() => {
    // Best-effort prefetch; errors surface if/when the track actually plays
  });
}

export function clearResolvedStreamCache(): void {
  resolvedCache.clear();
}
