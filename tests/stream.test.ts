import http from 'node:http';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import type { ProcessRunner, StreamingProcess } from '../server/services/processRunner.js';

const SAMPLE_AUDIO = Buffer.alloc(4096);
for (let i = 0; i < SAMPLE_AUDIO.length; i += 1) {
  SAMPLE_AUDIO[i] = i % 256;
}

let originServer: http.Server;
let originUrl = '';
let rejectFirstToken = false;
let originHits = 0;

beforeAll(async () => {
  originServer = http.createServer((req, res) => {
    originHits += 1;
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (rejectFirstToken && reqUrl.searchParams.get('tok') === 'expired') {
      res.statusCode = 403;
      res.end('Expired URL');
      return;
    }

    const total = SAMPLE_AUDIO.length;
    const range = req.headers.range;
    res.setHeader('Content-Type', 'audio/mp4');
    res.setHeader('Accept-Ranges', 'bytes');

    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${total}`);
        res.end();
        return;
      }
      const start = m[1] === '' ? 0 : Number.parseInt(m[1]!, 10);
      const end = m[2] === '' ? total - 1 : Math.min(total - 1, Number.parseInt(m[2]!, 10));
      if (start >= total || end < start) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${total}`);
        res.end();
        return;
      }
      const slice = SAMPLE_AUDIO.subarray(start, end + 1);
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', String(slice.length));
      if (req.method === 'HEAD') res.end();
      else res.end(slice);
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Length', String(total));
    if (req.method === 'HEAD') res.end();
    else res.end(SAMPLE_AUDIO);
  });

  await new Promise<void>((resolve) => {
    originServer.listen(0, '127.0.0.1', () => {
      const addr = originServer.address() as { port: number };
      originUrl = `http://127.0.0.1:${addr.port}/audio.m4a`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => originServer.close(() => resolve()));
});

const cleanups: Array<() => void> = [];
afterEach(() => {
  rejectFirstToken = false;
  originHits = 0;
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('/api/stream/:videoId Range 206 proxy, errors, recovery & ADTS AAC fallback', () => {
  it('supports HEAD and GET HTTP 206 Partial Content byte-range requests', async () => {
    const runner: ProcessRunner = {
      run: vi.fn(async () => ({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          id: 'dQw4w9WgXcQ',
          url: originUrl,
          ext: 'm4a',
          acodec: 'mp4a.40.2',
          filesize: SAMPLE_AUDIO.length,
          duration: 213,
          title: 'Test Track',
          channel: 'Test Channel',
        }),
      })),
      spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
    };

    const created = createApp({ config: loadConfig(), runner });
    cleanups.push(created.cleanup);

    const headRes = await request(created.app).head('/api/stream/dQw4w9WgXcQ');
    expect(headRes.status).toBe(200);
    expect(headRes.headers['accept-ranges']).toBe('bytes');
    expect(headRes.headers['content-type']).toBe('audio/mp4');
    expect(headRes.headers['content-length']).toBe(String(SAMPLE_AUDIO.length));

    const probe = await request(created.app)
      .get('/api/stream/dQw4w9WgXcQ')
      .set('Range', 'bytes=0-1')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(probe.status).toBe(206);
    expect(probe.headers['accept-ranges']).toBe('bytes');
    expect(probe.headers['content-range']).toBe(`bytes 0-1/${SAMPLE_AUDIO.length}`);
    expect(probe.headers['content-length']).toBe('2');
    expect(probe.headers['content-type']).toBe('audio/mp4');
    expect(probe.headers['x-stream-mode']).toBe('direct-m4a');
    expect(Buffer.compare(probe.body, SAMPLE_AUDIO.subarray(0, 2))).toBe(0);

    const mid = await request(created.app)
      .get('/api/stream/dQw4w9WgXcQ')
      .set('Range', 'bytes=100-199')
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(mid.status).toBe(206);
    expect(mid.headers['content-range']).toBe(`bytes 100-199/${SAMPLE_AUDIO.length}`);
    expect(Buffer.compare(mid.body, SAMPLE_AUDIO.subarray(100, 200))).toBe(0);

    // Should have resolved via yt-dlp only ONCE thanks to in-memory URL TTL cache
    expect(runner.run).toHaveBeenCalledTimes(1);

    // Unsatisfiable range returns 416
    const badRange = await request(created.app)
      .get('/api/stream/dQw4w9WgXcQ')
      .set('Range', 'bytes=99999-100050');
    expect(badRange.status).toBe(416);

    // ?refresh=1 forces cache bypass
    await request(created.app).head('/api/stream/dQw4w9WgXcQ?refresh=1');
    expect(runner.run).toHaveBeenCalledTimes(2);
  });

  it('re-resolves once when cached signed CDN URL returns 403', async () => {
    rejectFirstToken = true;
    let call = 0;
    const runner: ProcessRunner = {
      run: vi.fn(async () => {
        call += 1;
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            id: 'dQw4w9WgXcQ',
            url: `${originUrl}?tok=${call === 1 ? 'expired' : 'fresh'}`,
            ext: 'm4a',
            acodec: 'mp4a.40.2',
            filesize: SAMPLE_AUDIO.length,
          }),
        };
      }),
      spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
    };

    const created = createApp({ config: loadConfig(), runner });
    cleanups.push(created.cleanup);

    const res = await request(created.app)
      .get('/api/stream/dQw4w9WgXcQ')
      .set('Range', 'bytes=0-15');
    expect(res.status).toBe(206);
    expect(runner.run).toHaveBeenCalledTimes(2);
    expect(originHits).toBe(2);
  });

  it('returns clear errors for invalid ID, DRM, private, and unavailable videos', async () => {
    const runner: ProcessRunner = {
      run: vi.fn(async (_cmd, args) => {
        const target = args[args.length - 1] ?? '';
        if (target.includes('DRM00000001')) {
          return { exitCode: 1, stdout: '', stderr: 'ERROR: This video is DRM protected' };
        }
        if (target.includes('PRIV0000001')) {
          return { exitCode: 1, stdout: '', stderr: 'ERROR: Private video. Sign in to view this video.' };
        }
        return { exitCode: 1, stdout: '', stderr: 'ERROR: Video unavailable' };
      }),
      spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
    };

    const created = createApp({ config: loadConfig(), runner });
    cleanups.push(created.cleanup);

    const invalid = await request(created.app).get('/api/stream/not-valid!');
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('INVALID_ID');

    const drm = await request(created.app).get('/api/stream/DRM00000001');
    expect(drm.status).toBe(422);
    expect(drm.body.code).toBe('DRM_PROTECTED');
    expect(drm.body.retryable).toBe(false);

    const priv = await request(created.app).get('/api/stream/PRIV0000001');
    expect(priv.status).toBe(403);
    expect(priv.body.code).toBe('PRIVATE_VIDEO');

    const unavail = await request(created.app).get('/api/stream/UNAV0000001');
    expect(unavail.status).toBe(404);
    expect(unavail.body.code).toBe('UNAVAILABLE');
  });

  it('uses progressive ADTS AAC (never fragmented MP4) for ffmpeg live fallback', async () => {
    const capturedArgs: string[] = [];
    const runner: ProcessRunner = {
      run: vi.fn(async () => ({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          id: 'OPUS0000001',
          url: originUrl,
          ext: 'webm',
          acodec: 'opus',
          duration: 180,
        }),
      })),
      spawnStream: vi.fn((_cmd, args) => {
        capturedArgs.push(...args);
        const child = new EventEmitter() as StreamingProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        Object.assign(child, {
          stdout,
          stderr,
          killed: false,
          kill: () => true,
        });
        setImmediate(() => {
          stdout.end(Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x01, 0x00, 0xfc])); // ADTS syncword
          child.emit('close', 0);
        });
        return child;
      }),
    };

    const created = createApp({ config: loadConfig(), runner });
    cleanups.push(created.cleanup);

    const res = await request(created.app).get('/api/stream/OPUS0000001?t=42');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('audio/aac');
    expect(res.headers['accept-ranges']).toBe('none');
    expect(res.headers['x-stream-mode']).toBe('ffmpeg-adts-aac');

    expect(capturedArgs).toContain('-f');
    expect(capturedArgs[capturedArgs.indexOf('-f') + 1]).toBe('adts');
    expect(capturedArgs).not.toContain('mp4');
    expect(capturedArgs).toContain('-ss');
    expect(capturedArgs[capturedArgs.indexOf('-ss') + 1]).toBe('42.00');
  });

  it('retries once with fallback player clients on retryable extraction failure and logs stderr', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let call = 0;
    const seenArgs: string[][] = [];
    const runner: ProcessRunner = {
      run: vi.fn(async (_cmd, args) => {
        call += 1;
        seenArgs.push([...args]);
        if (call === 1) {
          return { exitCode: 1, stdout: '', stderr: 'ERROR: Sign in to confirm you’re not a bot' };
        }
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            id: 'FALLBACK001',
            url: originUrl,
            ext: 'm4a',
            acodec: 'mp4a.40.2',
            filesize: SAMPLE_AUDIO.length,
            duration: 120,
          }),
        };
      }),
      spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
    };

    const created = createApp({ config: loadConfig(), runner });
    cleanups.push(() => {
      errSpy.mockRestore();
      created.cleanup();
    });

    const res = await request(created.app)
      .get('/api/stream/FALLBACK001')
      .set('Range', 'bytes=0-15');
    expect(res.status).toBe(206);
    expect(res.headers['content-type']).toBe('audio/mp4');
    expect(call).toBe(2);
    expect(seenArgs[0]).not.toContain('--extractor-args');
    expect(seenArgs[1]).toEqual(
      expect.arrayContaining(['--extractor-args', 'youtube:player_client=mweb,tv,web_safari']),
    );
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('not a bot'));
  });
});
