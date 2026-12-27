import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { computeSha256Prefix } from '../server/services/sponsorBlockService.js';
import { createSponsorBlockTempService } from '../server/services/sponsorBlockTempService.js';
import type { ProcessRunner } from '../server/services/processRunner.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('SponsorBlock /api/segments/:videoId & Strict Lock-Screen temp mode', () => {
  it('queries SHA-256 4-hex prefix API, filters hash collisions, and caches responses', async () => {
    const videoId = 'dQw4w9WgXcQ';
    const expectedPrefix = computeSha256Prefix(videoId, 4);
    let requestedUrl = '';

    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify([
          {
            videoID: 'OTHER_COLLISION_ID',
            segments: [{ category: 'sponsor', actionType: 'skip', segment: [0, 30], UUID: 'wrong-1' }],
          },
          {
            videoID: videoId,
            segments: [
              { category: 'outro', actionType: 'skip', segment: [190, 210], UUID: 'u-outro', votes: 3 },
              { category: 'sponsor', actionType: 'skip', segment: [12.5, 45.2], UUID: 'u-sponsor', votes: 9 },
              { category: 'sponsor', actionType: 'mute', segment: [60, 70], UUID: 'u-mute', votes: 1 },
              { category: 'sponsor', actionType: 'skip', segment: [80, 75], UUID: 'u-bad', votes: 1 },
            ],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const created = createApp({
      config: loadConfig(),
      fetchFn: fetchMock as typeof fetch,
    });
    cleanups.push(created.cleanup);

    const first = await request(created.app).get(
      `/api/segments/${videoId}?categories=sponsor,outro`,
    );
    expect(first.status).toBe(200);
    expect(requestedUrl).toContain(`/api/skipSegments/${expectedPrefix}`);
    expect(first.body.cached).toBe(false);
    expect(first.body.fallback).toBeNull();
    expect(first.body.segments).toHaveLength(2);
    expect(first.body.segments[0].uuid).toBe('u-sponsor');
    expect(first.body.segments[1].uuid).toBe('u-outro');

    const second = await request(created.app).get(
      `/api/segments/${videoId}?categories=outro,sponsor`,
    );
    expect(second.status).toBe(200);
    expect(second.body.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gracefully handles SponsorBlock 404 (cached) and timeout/errors', async () => {
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const urlStr = String(input);
      if (urlStr.includes(computeSha256Prefix('NOSEG000001', 4))) {
        return new Response('Not Found', { status: 404 });
      }
      if (urlStr.includes(computeSha256Prefix('TIMEO000001', 4))) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      return new Response('Server Error', { status: 500 });
    });

    const created = createApp({ config: loadConfig(), fetchFn: fetchMock as typeof fetch });
    cleanups.push(created.cleanup);

    const miss1 = await request(created.app).get('/api/segments/NOSEG000001');
    expect(miss1.status).toBe(200);
    expect(miss1.body.segments).toEqual([]);
    expect(miss1.body.fallback).toBe('not_found');
    expect(miss1.body.cached).toBe(false);

    const miss2 = await request(created.app).get('/api/segments/NOSEG000001');
    expect(miss2.status).toBe(200);
    expect(miss2.body.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const timedOut = await request(created.app).get('/api/segments/TIMEO000001');
    expect(timedOut.status).toBe(200);
    expect(timedOut.body.segments).toEqual([]);
    expect(timedOut.body.fallback).toBe('timeout');

    const errRes = await request(created.app).get('/api/segments/ERR00000001');
    expect(errRes.status).toBe(200);
    expect(errRes.body.segments).toEqual([]);
    expect(errRes.body.fallback).toBe('error');

    const badId = await request(created.app).get('/api/segments/bad!!');
    expect(badId.status).toBe(400);
    expect(badId.body.code).toBe('INVALID_ID');
  });

  it('prepares trimmed m4a via --sponsorblock-remove, serves 206 Range, and sweeps expired TTL files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-sb-test-'));
    const fakeBytes = Buffer.from('FAKE_M4A_TRIMMED_PAYLOAD_0123456789');
    let capturedArgs: string[] = [];

    const runner: ProcessRunner = {
      run: vi.fn(async (_cmd, args) => {
        capturedArgs = args;
        const outIdx = args.indexOf('-o');
        const template = args[outIdx + 1] ?? '';
        const outPath = template.replace('%(ext)s', 'm4a');
        fs.writeFileSync(outPath, fakeBytes);
        return { exitCode: 0, stdout: '', stderr: '' };
      }),
      spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
    };

    const config = loadConfig({
      SPONSORBLOCK_TMP_DIR: tmpDir,
      SPONSORBLOCK_TMP_TTL_MS: '5000',
    });
    const tempSvc = createSponsorBlockTempService(config, runner);
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify([
          {
            videoID: 'SBVID000001',
            segments: [{ category: 'sponsor', actionType: 'skip', segment: [10, 40], UUID: 's1' }],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const created = createApp({
      config,
      runner,
      sponsorBlockTempService: tempSvc,
      fetchFn: fetchMock as typeof fetch,
    });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const res = await request(created.app)
      .get('/api/stream/SBVID000001?sb=1&categories=sponsor')
      .set('Range', 'bytes=0-7')
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(206);
    expect(res.headers['x-stream-mode']).toBe('sponsorblock-strict-m4a');
    expect(res.headers['content-type']).toBe('audio/mp4');
    expect(res.headers['accept-ranges']).toBe('bytes');
    expect(res.headers['content-range']).toBe(`bytes 0-7/${fakeBytes.length}`);
    expect(Buffer.compare(res.body, fakeBytes.subarray(0, 8))).toBe(0);
    expect(capturedArgs).toContain('--sponsorblock-remove');
    expect(capturedArgs[capturedArgs.indexOf('--sponsorblock-remove') + 1]).toBe('sponsor');

    expect(tempSvc.getStats().count).toBe(1);
    const purged = tempSvc.cleanupExpired(Date.now() + 10_000);
    expect(purged).toBe(1);
    expect(tempSvc.getStats().count).toBe(0);
    expect(fs.readdirSync(tmpDir)).toHaveLength(0);
  });
});
