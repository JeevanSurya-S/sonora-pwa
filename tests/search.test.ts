import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { buildYouTubeSearchUrl, parseYouTubeSearchHtml } from '../server/services/searchService.js';
import { parseRelativePublishedTime } from '../src/shared/format.js';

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
  return `<!doctype html><html><body><script>var ytInitialData = ${JSON.stringify(initialData)};</script></body></html>`;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

describe('Newest-first HTML /api/search, /api/health, and SPA fallback', () => {
  it('parses relative publish ages and sorts results strictly newest-first with sp recency filters', async () => {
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
      },
      {
        videoId: 'LIVEVID0001',
        title: { runs: [{ text: '24/7 Lofi Radio' }] },
        ownerText: { runs: [{ text: 'Lofi Girl' }] },
        badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW', label: 'LIVE' } }],
      },
      {
        videoId: 'NEWVIDEO001',
        title: { runs: [{ text: 'Fresh Drop' }] },
        ownerText: { runs: [{ text: 'Chan B' }] },
        lengthText: { simpleText: '4:12' },
        publishedTimeText: { simpleText: '1h ago' },
      },
      {
        videoId: 'MIDVIDEO001',
        title: { runs: [{ text: 'Yesterday Session' }] },
        ownerText: { runs: [{ text: 'Chan C' }] },
        lengthText: { simpleText: '12:00' },
        publishedTimeText: { simpleText: 'Streamed 16h ago' },
      },
    ]);

    const parsed = parseYouTubeSearchHtml(html, fixedNow);
    expect(parsed.map((t) => t.videoId)).toEqual(['NEWVIDEO001', 'MIDVIDEO001', 'OLDVIDEO001', 'LIVEVID0001']);

    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      seenUrls.push(String(input));
      return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-search-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const created = createApp({
      config: loadConfig({ STATIC_DIR: path.join(tmp, 'none') }),
      fetchFn: fetchMock as unknown as typeof fetch,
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

    const bad = await request(created.app).get('/api/search?q=%20%20');
    expect(bad.status).toBe(400);
  });

  it('reports relay health status and serves Express 5 SPA fallback', async () => {
    const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-spa-'));
    cleanups.push(() => fs.rmSync(tmpStatic, { recursive: true, force: true }));
    fs.writeFileSync(path.join(tmpStatic, 'index.html'), '<!doctype html><html><body>SPA_OK</body></html>');

    const created = createApp({
      config: loadConfig({ STATIC_DIR: tmpStatic, RELAY_DAILY_MB_CAP: '250' }),
    });

    const health = await request(created.app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({
      status: 'ok',
      relayConfigured: false,
      relayDailyMbCap: 250,
      sabrEnabled: false,
    });

    const spa = await request(created.app).get('/channels/deep-link');
    expect(spa.status).toBe(200);
    expect(spa.text).toContain('SPA_OK');

    const api404 = await request(created.app).get('/api/does-not-exist');
    expect(api404.status).toBe(404);
  });
});
