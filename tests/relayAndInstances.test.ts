import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';

const PUBLIC_LOOKUP = async () => [{ address: '142.251.151.4', family: 4 }];
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('Locked-down /api/relay & 24h-cached /api/instances', () => {
  it('returns 503 when RELAY_SECRET is unset', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-r503-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const created = createApp({ config: loadConfig({ STATIC_DIR: path.join(tmp, 'none'), RELAY_SECRET: '' }) });
    const res = await request(created.app).get('/api/relay?url=https%3A%2F%2Fwww.youtube.com%2F');
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('RELAY_DISABLED');
  });

  it('enforces X-Sonora-Key auth, same-origin Origin check, host allowlist, DNS SSRF blocking, rate limit, and daily MB cap', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-relay-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const secret = 'test-relay-secret-value-12345';
    const seenHeaders: Array<Record<string, string>> = [];
    let bodySize = 1024;
    const fetchMock = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      seenHeaders.push((init?.headers as Record<string, string>) ?? {});
      return new Response(new Uint8Array(bodySize), {
        status: 206,
        headers: {
          'Content-Type': 'audio/mp4',
          'Content-Range': `bytes 0-${bodySize - 1}/9999999`,
          'Set-Cookie': 'evil=1',
        },
      });
    });

    const created = createApp({
      config: loadConfig({
        STATIC_DIR: path.join(tmp, 'none'),
        RELAY_SECRET: secret,
        RELAY_DAILY_MB_CAP: '1',
        RELAY_RATE_LIMIT_PER_MIN: '10',
      }),
      fetchFn: fetchMock as unknown as typeof fetch,
      lookupFn: async (host) =>
        host === 'priv.youtube.com' ? [{ address: '10.0.0.5', family: 4 }] : PUBLIC_LOOKUP(),
    });

    const target = encodeURIComponent('https://rr1---sn-test.googlevideo.com/videoplayback');

    // Missing / wrong key
    expect((await request(created.app).get(`/api/relay?url=${target}`)).status).toBe(401);
    expect(
      (await request(created.app).get(`/api/relay?url=${target}`).set('X-Sonora-Key', 'wrong')).status,
    ).toBe(403);

    // Cross-origin Origin rejected
    expect(
      (
        await request(created.app)
          .get(`/api/relay?url=${target}`)
          .set('X-Sonora-Key', secret)
          .set('Origin', 'https://evil.example')
      ).status,
    ).toBe(403);

    // Non-YouTube host & non-HTTPS rejected
    expect(
      (
        await request(created.app)
          .get(`/api/relay?url=${encodeURIComponent('https://example.com/')}`)
          .set('X-Sonora-Key', secret)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(created.app)
          .get(`/api/relay?url=${encodeURIComponent('http://www.youtube.com/')}`)
          .set('X-Sonora-Key', secret)
      ).status,
    ).toBe(400);
    expect(
      (
        await request(created.app)
          .get(`/api/relay?url=${encodeURIComponent('https://www.youtube.com:8443/')}`)
          .set('X-Sonora-Key', secret)
      ).status,
    ).toBe(400);

    // DNS resolving to private IP rejected
    expect(
      (
        await request(created.app)
          .get(`/api/relay?url=${encodeURIComponent('https://priv.youtube.com/')}`)
          .set('X-Sonora-Key', secret)
      ).status,
    ).toBe(400);

    // Valid streaming passthrough: strips X-Sonora-Key / Cookie / Set-Cookie, rewrites Origin
    const ok = await request(created.app)
      .get(`/api/relay?url=${target}`)
      .set('X-Sonora-Key', secret)
      .set('Cookie', 'secret=1')
      .set('Range', 'bytes=0-1023');
    expect(ok.status).toBe(206);
    expect(ok.headers['set-cookie']).toBeUndefined();
    expect(seenHeaders[0]?.['x-sonora-key']).toBeUndefined();
    expect(seenHeaders[0]?.cookie).toBeUndefined();
    expect(seenHeaders[0]?.origin).toBe('https://www.youtube.com');

    // Daily egress circuit breaker (1 MB cap): request crossing the cap aborts mid-stream, next returns 429
    bodySize = 1024 * 1024;
    await request(created.app)
      .get(`/api/relay?url=${target}`)
      .set('X-Sonora-Key', secret)
      .catch(() => {});
    const capped = await request(created.app).get(`/api/relay?url=${target}`).set('X-Sonora-Key', secret);
    expect(capped.status).toBe(429);
  });

  it('merges Piped (with docs fallback) + Invidious registries, skips yt.chocolatemoo53.com, and caches 24h', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-inst-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.includes('piped-instances.kavin.rocks')) {
        throw new Error('ETIMEDOUT');
      }
      if (url.includes('TeamPiped/documentation')) {
        return new Response(
          `| Name | API | Location |\n|---|---|---|\n| Coffee | https://api.piped.private.coffee | EU |`,
          { status: 200 },
        );
      }
      if (url.includes('api.invidious.io')) {
        return new Response(
          JSON.stringify([
            ['yt.chocolatemoo53.com', { type: 'https', uri: 'https://yt.chocolatemoo53.com', api: true, cors: true }],
            ['invidious.nerdvpn.de', { type: 'https', uri: 'https://invidious.nerdvpn.de', api: false, cors: false }],
            ['inv.good.example', { type: 'https', uri: 'https://inv.good.example', api: true, cors: true }],
          ]),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const created = createApp({
      config: loadConfig({ STATIC_DIR: path.join(tmp, 'none'), INSTANCES_CACHE_TTL_MS: '86400000' }),
      fetchFn: fetchMock as unknown as typeof fetch,
      lookupFn: PUBLIC_LOOKUP,
    });

    const first = await request(created.app).get('/api/instances');
    expect(first.status).toBe(200);
    expect(first.body.cached).toBe(false);
    expect(first.body.instances.map((i: { url: string }) => i.url)).toEqual([
      'https://api.piped.private.coffee',
      'https://inv.good.example',
    ]);
    const callsAfterFirst = fetchMock.mock.calls.length;

    const second = await request(created.app).get('/api/instances');
    expect(second.status).toBe(200);
    expect(second.body.cached).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });
});
