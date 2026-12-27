// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearResolvedStreamCache,
  getCachedResolvedStream,
  getHealthSnapshot,
  mergeCustomInstances,
  parseUpstreamExpireMs,
  quarantineInstance,
  rankHealthyCandidates,
  recordInstanceFailure,
  recordInstanceSuccess,
  resetInstanceHealth,
  resolveAudioFromPool,
} from '../src/lib/poolResolver.ts';
import type { PoolInstanceCandidate } from '../src/shared/types.ts';

describe('Engine 1 multi-network pool resolver', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetInstanceHealth();
    clearResolvedStreamCache();
  });

  it('tracks EWMA latency, exponential backoff quarantine, and skips yt.chocolatemoo53.com', () => {
    const now = 1_700_000_000_000;
    recordInstanceSuccess('https://fast.example', 'piped', 200, now);
    recordInstanceSuccess('https://fast.example', 'piped', 400, now);
    const snap = getHealthSnapshot();
    expect(snap['https://fast.example']?.ewmaMs).toBe(270);

    recordInstanceFailure('https://bad.example', 'invidious', 429, 'rate limited', now);
    const firstBackoff = getHealthSnapshot()['https://bad.example']!.quarantinedUntilMs - now;
    expect(firstBackoff).toBe(30_000);

    recordInstanceFailure('https://bad.example', 'invidious', 503, 'down', now);
    const secondBackoff = getHealthSnapshot()['https://bad.example']!.quarantinedUntilMs - now;
    expect(secondBackoff).toBe(60_000);

    const merged = mergeCustomInstances(
      [
        { kind: 'invidious', url: 'https://yt.chocolatemoo53.com', name: 'bad', apiEnabled: true, cors: true, source: 'registry' },
        { kind: 'piped', url: 'https://fast.example', name: 'fast', apiEnabled: true, cors: true, source: 'registry' },
      ],
      { piped: [], invidious: [], cobalt: ['https://cobalt.example'] },
    );
    expect(merged.map((m) => m.url)).toEqual(['https://cobalt.example', 'https://fast.example']);

    const ranked = rankHealthyCandidates(
      [
        ...merged,
        { kind: 'invidious', url: 'https://bad.example', name: 'bad', apiEnabled: true, cors: true, source: 'registry' },
      ],
      getHealthSnapshot(),
      now,
    );
    expect(ranked.map((r) => r.url)).toEqual(['https://cobalt.example', 'https://fast.example']);
  });

  it('races top 3 healthy instances with Promise.any, aborts losers, caches until expire=, and fails over on quarantine', async () => {
    const expSec = Math.floor(Date.now() / 1000) + 3600;
    const abortedUrls: string[] = [];

    const candidates: PoolInstanceCandidate[] = [
      { kind: 'piped', url: 'https://slow.example', name: 'Slow', apiEnabled: true, cors: true, source: 'registry' },
      { kind: 'invidious', url: 'https://winner.example', name: 'Winner', apiEnabled: true, cors: true, source: 'registry' },
      { kind: 'cobalt', url: 'https://fail.example', name: 'Fail', apiEnabled: true, cors: true, source: 'registry' },
      { kind: 'piped', url: 'https://backup.example', name: 'Backup', apiEnabled: true, cors: true, source: 'registry' },
    ];

    const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://fail.example')) {
        return new Response('blocked', { status: 403 });
      }
      if (url.startsWith('https://slow.example')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            abortedUrls.push(url);
            reject(new DOMException('aborted', 'AbortError'));
          });
        });
      }
      if (url.startsWith('https://winner.example/api/v1/videos/')) {
        return new Response(
          JSON.stringify({
            adaptiveFormats: [
              { type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: '128000', url: `https://cdn.example/win.m4a?expire=${expSec}` },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://backup.example/streams/')) {
        return new Response(
          JSON.stringify({
            audioStreams: [
              { mimeType: 'audio/mp4', codec: 'mp4a.40.2', bitrate: 128000, url: `https://cdn.example/bak.m4a?expire=${expSec}` },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      // Range media probe
      return new Response(new Uint8Array(1024), {
        status: 206,
        headers: { 'Content-Type': 'audio/mp4', 'Content-Range': 'bytes 0-1023/10000' },
      });
    });

    const winner = await resolveAudioFromPool('jNQXAC9IVRw', {
      candidates,
      fetchFn: fetchMock as unknown as typeof fetch,
      timeoutMs: 3000,
    });
    expect(winner.instanceUrl).toBe('https://winner.example');
    expect(winner.url).toContain('https://cdn.example/win.m4a');
    expect(winner.expiresAtMs).toBe(parseUpstreamExpireMs(winner.url));
    expect(abortedUrls.some((u) => u.startsWith('https://slow.example'))).toBe(true);
    expect(getCachedResolvedStream('jNQXAC9IVRw')?.instanceUrl).toBe('https://winner.example');

    // Quarantining the winner evicts its cache and fails over to backup instance
    quarantineInstance('https://winner.example', 'invidious', 'playback stall');
    expect(getCachedResolvedStream('jNQXAC9IVRw')).toBeNull();

    const fallback = await resolveAudioFromPool('jNQXAC9IVRw', {
      candidates,
      fetchFn: fetchMock as unknown as typeof fetch,
      skipRangeProbe: true,
      timeoutMs: 150,
    });
    expect(fallback.instanceUrl).toBe('https://backup.example');
  });
});
