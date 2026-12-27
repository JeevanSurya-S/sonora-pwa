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

describe('/api/search, /api/resolve, /api/playlist & Express 5 SPA routing', () => {
  it('normalizes yt-dlp --flat-playlist results and paginates with offset token', async () => {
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

    const runner = createMockRunner(ndjson);
    const config = loadConfig({ YOUTUBE_API_KEY: '' });
    const created = createApp({ config, runner });
    cleanups.push(created.cleanup);

    const res = await request(created.app).get('/api/search?q=acoustic&limit=2');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('yt-dlp');
    expect(res.body.fallbackUsed).toBe(false);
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

    // Ensure yt-dlp was invoked with JS runtime and safe "--" separator
    expect(runner.run).toHaveBeenCalledWith(
      'yt-dlp',
      expect.arrayContaining(['--js-runtimes', 'node', '--dump-json', '--flat-playlist', '--', 'ytsearch3:acoustic']),
      expect.any(Object),
    );
  });

  it('uses YouTube Data API v3 when YOUTUBE_API_KEY is configured and joins ISO durations', async () => {
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const urlStr = String(input);
      if (urlStr.includes('/search?')) {
        return new Response(
          JSON.stringify({
            nextPageToken: 'CBQQAA',
            items: [
              {
                id: { videoId: 'dQw4w9WgXcQ' },
                snippet: {
                  title: 'API Track',
                  channelTitle: 'API Channel',
                  publishedAt: '2026-01-15T12:00:00Z',
                  thumbnails: { high: { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' } },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.includes('/videos?')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'dQw4w9WgXcQ',
                contentDetails: { duration: 'PT1H2M5S' },
                snippet: {
                  title: 'API Track Full',
                  channelTitle: 'API Channel',
                  publishedAt: '2026-01-15T12:00:00Z',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const runner = createMockRunner('');
    const config = loadConfig({ YOUTUBE_API_KEY: 'test-key-123' });
    const created = createApp({ config, runner, fetchFn: fetchMock as typeof fetch });
    cleanups.push(created.cleanup);

    const res = await request(created.app).get('/api/search?q=podcast&limit=15');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('youtube-api');
    expect(res.body.fallbackUsed).toBe(false);
    expect(res.body.nextPageToken).toBe('CBQQAA');
    expect(res.body.items[0].duration).toBe(3725);
    expect(res.body.items[0].title).toBe('API Track Full');
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('falls back to yt-dlp when YouTube Data API v3 returns quota error (403)', async () => {
    const fetchMock = vi.fn(async () => new Response('quotaExceeded', { status: 403 }));
    const runner = createMockRunner(
      JSON.stringify({
        id: 'abcDEF12345',
        title: 'Fallback Result',
        channel: 'Fallback Channel',
        duration: 195,
      }),
    );

    const config = loadConfig({ YOUTUBE_API_KEY: 'test-key-quota' });
    const created = createApp({ config, runner, fetchFn: fetchMock as typeof fetch });
    cleanups.push(created.cleanup);

    const res = await request(created.app).get('/api/search?q=ambient&limit=5');
    expect(res.status).toBe(200);
    expect(res.headers['x-search-fallback']).toBe('yt-dlp');
    expect(res.body.source).toBe('yt-dlp');
    expect(res.body.fallbackUsed).toBe(true);
    expect(res.body.items[0].videoId).toBe('abcDEF12345');
  });

  it('rejects empty query and caps playlists at configured MAX_PLAYLIST_ITEMS', async () => {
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

    const config = loadConfig({ MAX_PLAYLIST_ITEMS: '3' });
    const created = createApp({ config, runner });
    cleanups.push(created.cleanup);

    const bad = await request(created.app).get('/api/search?q=%20%20');
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_QUERY');

    const pl = await request(created.app).get('/api/playlist?list=PL1234567890abcdef');
    expect(pl.status).toBe(200);
    expect(pl.body.items).toHaveLength(3);
    expect(pl.body.truncated).toBe(true);
    expect(pl.body.totalCount).toBe(120);
  });

  it('serves Express 5 SPA fallback HTML for non-API paths and JSON 404 for unknown /api/*', async () => {
    const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-spa-'));
    fs.writeFileSync(path.join(tmpStatic, 'index.html'), '<!doctype html><html><body>SPA_OK</body></html>');
    const config = { ...loadConfig(), staticDir: tmpStatic };
    const created = createApp({ config, runner: createMockRunner('') });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpStatic, { recursive: true, force: true });
    });

    const spaRes = await request(created.app).get('/listen/some-deep-link');
    expect(spaRes.status).toBe(200);
    expect(spaRes.text).toContain('SPA_OK');

    const api404 = await request(created.app).get('/api/does-not-exist');
    expect(api404.status).toBe(404);
    expect(api404.body.code).toBe('UNAVAILABLE');
  });
});
