import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi, afterEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import type { ProcessRunner } from '../server/services/processRunner.js';
import { buildYouTubeSearchUrl, parseYouTubeSearchHtml } from '../server/services/searchService.js';
import { parseRelativePublishedTime } from '../src/shared/format.js';

function createMockRunner(stdout: string, exitCode = 0, stderr = ''): ProcessRunner {
  return {
    run: vi.fn(async () => ({ stdout, stderr, exitCode })),
    spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
  };
}

function makeSearchHtml(items: Array<Record<string, unknown>>): string {
  const initialData = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: items.map((vr) => ({ videoRenderer: vr })),
                },
              },
            ],
          },
        },
      },
    },
  };
  return `<!doctype html><html><head></head><body><script>var ytInitialData = ${JSON.stringify(initialData)};</script></body></html>`;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('/api/search (YouTube HTML newest-first + yt-dlp fallback), /api/playlist & Express 5 SPA routing', () => {
  it('parses relative publish ages (full & abbreviated) and sorts YouTube HTML results strictly newest-first with sp recency filters', async () => {
    const fixedNow = Date.parse('2026-12-27T18:00:00.000Z');
    expect(parseRelativePublishedTime('2 hours ago', fixedNow)?.ageSeconds).toBe(7200);
    expect(parseRelativePublishedTime('13d ago', fixedNow)?.ageSeconds).toBe(13 * 86_400);
    expect(parseRelativePublishedTime('Streamed 16h ago', fixedNow)?.ageSeconds).toBe(16 * 3600);
    expect(parseRelativePublishedTime('Just now', fixedNow)?.ageSeconds).toBe(0);

    expect(buildYouTubeSearchUrl('lofi', 'all')).toBe('https://www.youtube.com/results?search_query=lofi');
    expect(buildYouTubeSearchUrl('lofi', 'today')).toContain('&sp=EgIIAg%3D%3D');
    expect(buildYouTubeSearchUrl('lofi', 'week')).toContain('&sp=EgIIAw%3D%3D');
    expect(buildYouTubeSearchUrl('lofi', 'month')).toContain('&sp=EgIIBA%3D%3D');

    const html = makeSearchHtml([
      {
        videoId: 'OLDVIDEO001',
        title: { runs: [{ text: 'Older Mix' }] },
        ownerText: { runs: [{ text: 'Chan A' }] },
        lengthText: { simpleText: '1:05:48' },
        publishedTimeText: { simpleText: '13d ago' },
        thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/OLDVIDEO001/hqdefault.jpg', width: 480 }] },
      },
      {
        videoId: 'LIVEVID0001',
        title: { runs: [{ text: '24/7 Lofi Radio' }] },
        ownerText: { runs: [{ text: 'Lofi Girl' }] },
        badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW', label: 'LIVE' } }],
        thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/LIVEVID0001/hqdefault.jpg', width: 480 }] },
      },
      {
        videoId: 'NEWVIDEO001',
        title: { runs: [{ text: 'Fresh Drop' }] },
        ownerText: { runs: [{ text: 'Chan B' }] },
        lengthText: { simpleText: '4:12' },
        publishedTimeText: { simpleText: '1h ago' },
        thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/NEWVIDEO001/hqdefault.jpg', width: 480 }] },
      },
      {
        videoId: 'MIDVIDEO001',
        title: { runs: [{ text: 'Yesterday Session' }] },
        ownerText: { runs: [{ text: 'Chan C' }] },
        lengthText: { simpleText: '12:00' },
        publishedTimeText: { simpleText: 'Streamed 16h ago' },
        thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/MIDVIDEO001/hqdefault.jpg', width: 480 }] },
      },
    ]);

    const parsed = parseYouTubeSearchHtml(html, fixedNow);
    expect(parsed.map((t) => t.videoId)).toEqual(['NEWVIDEO001', 'MIDVIDEO001', 'OLDVIDEO001', 'LIVEVID0001']);
    expect(parsed[0]?.duration).toBe(252);
    expect(parsed[0]?.ageSeconds).toBe(3600);
    expect(parsed[0]?.publishedAt).toBe('2026-12-27T17:00:00.000Z');
    expect(parsed[3]?.publishedAt).toBeNull();
    expect(parsed[3]?.duration).toBe(0);

    const seenUrls: string[] = [];
    const seenCookies: string[] = [];
    const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
      seenUrls.push(String(input));
      seenCookies.push(((init?.headers as Record<string, string>) ?? {}).Cookie ?? '');
      return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });

    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-html-search-'));
    const runner = createMockRunner('');
    const created = createApp({
      config: loadConfig({ DATA_DIR: tmpData }),
      runner,
      fetchFn: fetchMock as typeof fetch,
    });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpData, { recursive: true, force: true });
    });

    const res = await request(created.app).get('/api/search?q=lofi&limit=3&recency=today');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('youtube-html');
    expect(res.body.recency).toBe('today');
    expect(res.body.items.map((t: { videoId: string }) => t.videoId)).toEqual([
      'NEWVIDEO001',
      'MIDVIDEO001',
      'OLDVIDEO001',
    ]);
    expect(res.body.hasMore).toBe(true);
    expect(res.body.nextPageToken).toBe('offset:3');
    expect(seenUrls[0]).toBe('https://www.youtube.com/results?search_query=lofi&sp=EgIIAg%3D%3D');
    expect(seenCookies[0]).toBe('CONSENT=YES+');
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('falls back to yt-dlp without hardcoded player_client when HTML search fails, and sorts dated results newest-first', async () => {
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
        timestamp: 1765000000,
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
    const failingFetch = vi.fn(async () => new Response('blocked', { status: 503 }));
    const config = loadConfig({ DATA_DIR: tmpData, YTDLP_PROXY: 'http://127.0.0.1:8888' });
    const created = createApp({ config, runner, fetchFn: failingFetch as typeof fetch });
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
    // Newest first: abcDEF12345 (2025-12-06) before dQw4w9WgXcQ (2025-10-12)
    expect(res.body.items[0].videoId).toBe('abcDEF12345');
    expect(res.body.items[1]).toMatchObject({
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

    // Ensure yt-dlp uses default client strategy (no outdated hardcoded player_client)
    const callArgs = vi.mocked(runner.run).mock.calls[0]?.[1] ?? [];
    expect(callArgs).toEqual(
      expect.arrayContaining([
        '--js-runtimes',
        'node',
        '-4',
        '--sleep-requests',
        '1',
        '--proxy',
        'http://127.0.0.1:8888',
        '--dump-json',
        '--flat-playlist',
        '--',
        'ytsearch3:acoustic',
      ]),
    );
    expect(callArgs).not.toContain('--extractor-args');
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
