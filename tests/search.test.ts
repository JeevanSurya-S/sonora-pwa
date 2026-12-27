import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import type { ProcessRunner } from '../server/services/processRunner.js';

function createMockRunner(stdout: string, exitCode = 0, stderr = ''): ProcessRunner {
  return {
    run: vi.fn(async () => ({ stdout, stderr, exitCode })),
    spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
  };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('/api/search (yt-dlp hardened), /api/playlist & Express 5 SPA routing', () => {
  it('normalizes yt-dlp --flat-playlist results, paginates, and passes hardened anti-block args', async () => {
    const ndjson = [
      JSON.stringify({
        id: 'dQw4w9WgXcQ',
        title: 'Acoustic Session #1',
        channel: 'Studio One',
        duration: 213,
        upload_date: '20251012',
        thumbnails: [
          { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/default.jpg', width: 120 },
          { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', width: 480 },
        ],
      }),
      JSON.stringify({
        id: 'abcDEF12345',
        title: 'Late Night Jazz Mix',
        uploader: 'Blue Note Radio',
        duration: 3605,
        timestamp: 1730000000,
      }),
      JSON.stringify({
        id: 'xyz98765432',
        title: 'Focus Lo-Fi Beats',
        channel: 'Chill Lab',
        duration: 1800,
      }),
    ].join('\n');

    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-search-'));
    const runner = createMockRunner(ndjson);
    const config = loadConfig({ DATA_DIR: tmpData, YTDLP_PROXY: 'http://127.0.0.1:8888' });
    const created = createApp({ config, runner });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpData, { recursive: true, force: true });
    });

    const res = await request(created.app).get('/api/search?q=acoustic&limit=2');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('yt-dlp');
    expect(res.body.hasMore).toBe(true);
    expect(res.body.nextPageToken).toBe('offset:2');
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items[0]).toEqual({
      videoId: 'dQw4w9WgXcQ',
      title: 'Acoustic Session #1',
      channel: 'Studio One',
      duration: 213,
      thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      publishedAt: '2025-10-12T00:00:00.000Z',
    });

    const page2 = await request(created.app).get('/api/search?q=acoustic&limit=2&pageToken=offset:2');
    expect(page2.status).toBe(200);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.items[0].videoId).toBe('xyz98765432');
    expect(page2.body.hasMore).toBe(false);
    expect(page2.body.nextPageToken).toBeNull();

    // Ensure hardened yt-dlp flags (--js-runtimes node, -4, --sleep-requests 1, --extractor-args, --proxy, --)
    expect(runner.run).toHaveBeenCalledWith(
      'yt-dlp',
      expect.arrayContaining([
        '--js-runtimes',
        'node',
        '-4',
        '--sleep-requests',
        '1',
        '--extractor-args',
        'youtube:player_client=tv_embedded,web_safari,ios,mweb',
        '--proxy',
        'http://127.0.0.1:8888',
        '--dump-json',
        '--flat-playlist',
        '--',
        'ytsearch3:acoustic',
      ]),
      expect.any(Object),
    );
  });

  it('rejects empty query and caps playlists at configured MAX_PLAYLIST_ITEMS', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-pl-'));
    const entries = Array.from({ length: 5 }, (_, i) => ({
      id: `vid0000000${i}`,
      title: `Track ${i}`,
      channel: 'Playlist Creator',
      duration: 120 + i,
    }));
    const runner = createMockRunner(
      JSON.stringify({
        title: 'Road Trip',
        channel: 'DJ',
        playlist_count: 120,
        entries,
      }),
    );

    const config = loadConfig({ DATA_DIR: tmpData, MAX_PLAYLIST_ITEMS: '3' });
    const created = createApp({ config, runner });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpData, { recursive: true, force: true });
    });

    const bad = await request(created.app).get('/api/search?q=%20%20');
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_QUERY');

    const pl = await request(created.app).get('/api/playlist?list=PL1234567890abcdef');
    expect(pl.status).toBe(200);
    expect(pl.body.items).toHaveLength(3);
    expect(pl.body.truncated).toBe(true);
    expect(pl.body.totalCount).toBe(120);
  });

  it('reports health without youtubeApiKey fields and serves Express 5 SPA fallback', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-spa-data-'));
    const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-spa-'));
    fs.writeFileSync(path.join(tmpStatic, 'index.html'), '<!doctype html><html><body>SPA_OK</body></html>');
    const config = { ...loadConfig({ DATA_DIR: tmpData }), staticDir: tmpStatic };
    const created = createApp({ config, runner: createMockRunner('2026.12.12') });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpStatic, { recursive: true, force: true });
      fs.rmSync(tmpData, { recursive: true, force: true });
    });

    const health = await request(created.app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect('youtubeApiConfigured' in health.body).toBe(false);
    expect(health.body.channelCount).toBe(0);
    expect(health.body.cookiesConfigured).toBe(false);

    const spaRes = await request(created.app).get('/listen/some-deep-link');
    expect(spaRes.status).toBe(200);
    expect(spaRes.text).toContain('SPA_OK');

    const api404 = await request(created.app).get('/api/does-not-exist');
    expect(api404.status).toBe(404);
    expect(api404.body.code).toBe('UNAVAILABLE');
  });
});
