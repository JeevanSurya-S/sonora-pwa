import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig, MIN_FEED_POLL_INTERVAL_MS } from '../server/config.js';
import { parseChannelInput } from '../src/shared/youtubeUrl.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const SAMPLE_UC = 'UCSJ4gkVC6NrvII8umztf0Ow';
const SAMPLE_HTML = `
  <html>
    <head>
      <meta property="og:title" content="Lofi Girl - YouTube" />
      <meta property="og:image" content="https://yt3.googleusercontent.com/avatar.jpg" />
      <link rel="alternate" type="application/rss+xml" href="https://www.youtube.com/feeds/videos.xml?channel_id=${SAMPLE_UC}" />
    </head>
    <script>var x={"canonicalBaseUrl":"/@LofiGirl"};</script>
  </html>
`;

function makeAtomXml(items: Array<{ id: string; title: string; published: string; href?: string }>): string {
  const entries = items
    .map(
      (i) => `
      <entry>
        <id>yt:video:${i.id}</id>
        <yt:videoId>${i.id}</yt:videoId>
        <title>${i.title}</title>
        <link rel="alternate" href="${i.href ?? `https://www.youtube.com/watch?v=${i.id}`}"/>
        <author><name>Lofi Girl</name></author>
        <published>${i.published}</published>
        <media:group>
          <media:thumbnail url="https://i.ytimg.com/vi/${i.id}/hqdefault.jpg" />
        </media:group>
      </entry>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">${entries}</feed>`;
}

describe('Stateless channels, 72h RSS feed, UULF Shorts exclusion & removed routes', () => {
  it('parses channel URLs, @handles, video/Shorts links, and plain names', () => {
    expect(parseChannelInput('@LofiGirl')).toEqual({
      kind: 'handle',
      handle: '@LofiGirl',
      url: 'https://www.youtube.com/@LofiGirl',
    });
    expect(parseChannelInput(`https://www.youtube.com/channel/${SAMPLE_UC}`).kind).toBe('channelId');
    expect(parseChannelInput('https://www.youtube.com/c/TinyDesk').kind).toBe('channelUrl');
    expect(parseChannelInput('https://youtu.be/dQw4w9WgXcQ').kind).toBe('video');
    expect(parseChannelInput('Deep Focus Radio').kind).toBe('query');
  });

  it('enforces FEED_POLL_INTERVAL_MS floor and removes Google API / yt-dlp references', () => {
    expect(loadConfig({ FEED_POLL_INTERVAL_MS: '5000' }).feedPollIntervalMs).toBe(MIN_FEED_POLL_INTERVAL_MS);
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const content = fs.readFileSync(full, 'utf8');
          expect(content).not.toMatch(/googleapis\.com\/youtube\/v3/i);
          expect(content).not.toMatch(/YOUTUBE_API_KEY/);
        }
      }
    };
    walk(path.join(process.cwd(), 'src'));
    walk(path.join(process.cwd(), 'server'));
  });

  it('resolves channels via GET /api/channels/resolve, prunes >72h & undated items, caps feed at 20 IDs, and keeps stale cache on failure', async () => {
    const tmpStatic = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-feed-'));
    cleanups.push(() => fs.rmSync(tmpStatic, { recursive: true, force: true }));

    let nowMs = Date.parse('2026-12-27T18:00:00.000Z');
    const recentIso = new Date(nowMs - 2 * 3_600_000).toISOString();
    const oldIso = new Date(nowMs - 96 * 3_600_000).toISOString();
    let failRss = false;
    const seenUrls: string[] = [];

    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('/feeds/videos.xml')) {
        if (failRss) return new Response('boom', { status: 503 });
        if (url.includes('playlist_id=UULF')) {
          return new Response(
            makeAtomXml([
              { id: 'NEWVIDEO001', title: 'Fresh Episode', published: recentIso },
              { id: 'OLDVIDEO001', title: 'Too Old Episode', published: oldIso },
              { id: 'NODATEVID01', title: 'Undated', published: 'invalid-date' },
            ]),
            { status: 200 },
          );
        }
        return new Response('', { status: 404 });
      }
      return new Response(SAMPLE_HTML, { status: 200 });
    });

    const created = createApp({
      config: loadConfig({ STATIC_DIR: path.join(tmpStatic, 'none') }),
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    // Read-only GET /api/channels/resolve
    const resolveRes = await request(created.app).get('/api/channels/resolve?input=%40LofiGirl');
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.channel.channelId).toBe(SAMPLE_UC);

    // Feed prunes >72h and undated, prefers UULF by default
    const feedRes = await request(created.app).get(`/api/feed?ids=${SAMPLE_UC},bad-id&maxAgeHours=72`);
    expect(feedRes.status).toBe(200);
    expect(feedRes.body.items.map((i: { videoId: string }) => i.videoId)).toEqual(['NEWVIDEO001']);
    expect(seenUrls.some((u) => u.includes('playlist_id=UULF'))).toBe(true);

    // Force refresh while RSS is failing -> keeps stale cached item with warning error entry
    failRss = true;
    nowMs += 5 * 60_000;
    const staleRes = await request(created.app).get(`/api/feed?ids=${SAMPLE_UC}&force=1&maxAgeHours=72`);
    expect(staleRes.status).toBe(200);
    expect(staleRes.body.items.map((i: { videoId: string }) => i.videoId)).toEqual(['NEWVIDEO001']);
    expect(staleRes.body.errors.length).toBe(1);

    // Cap at max 20 channel IDs
    const manyIds = Array.from({ length: 25 }, (_, i) => `UC${String(i).padStart(22, '0')}`).join(',');
    const capRes = await request(created.app).get(`/api/feed?ids=${manyIds}`);
    expect(capRes.status).toBe(200);
    expect(capRes.body.channelCount).toBe(20);
  });

  it('returns 404 for all removed podcast, write, cookie, and stream routes', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-404-'));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const created = createApp({ config: loadConfig({ STATIC_DIR: path.join(tmp, 'none') }) });

    const checks = [
      request(created.app).get('/api/episodes?ids=1434243584'),
      request(created.app).post('/api/settings/cookies').send({ cookies: 'x' }),
      request(created.app).delete('/api/settings/cookies'),
      request(created.app).post('/api/channels/sync').send({ channels: [] }),
      request(created.app).post('/api/channels/resolve').send({ input: '@LofiGirl' }),
      request(created.app).delete(`/api/channels/${SAMPLE_UC}`),
      request(created.app).get('/api/stream/dQw4w9WgXcQ'),
      request(created.app).get('/api/segments/dQw4w9WgXcQ'),
    ];
    for (const req of checks) {
      const res = await req;
      expect(res.status).toBe(404);
    }
  });
});
