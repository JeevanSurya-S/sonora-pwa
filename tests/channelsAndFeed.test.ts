import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig, MIN_FEED_POLL_INTERVAL_MS } from '../server/config.js';
import { parseChannelInput } from '../src/shared/youtubeUrl.js';
import { parseYouTubeAtomFeed } from '../server/services/feedService.js';
import { buildYtDlpBaseArgs } from '../server/services/ytdlpArgs.js';
import { createCookiesService } from '../server/services/cookiesService.js';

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

describe('Channels, RSS rolling feed, cookies settings & zero-Google checks', () => {
  it('parses channel URLs, @handles, video/Shorts links, and plain names', () => {
    expect(parseChannelInput('@LofiGirl')).toEqual({
      kind: 'handle',
      handle: '@LofiGirl',
      url: 'https://www.youtube.com/@LofiGirl',
    });
    expect(parseChannelInput(`https://www.youtube.com/channel/${SAMPLE_UC}`).kind).toBe('channelId');
    expect(parseChannelInput('https://www.youtube.com/c/TinyDesk').kind).toBe('channelUrl');
    expect(parseChannelInput('https://youtu.be/dQw4w9WgXcQ')).toEqual({
      kind: 'video',
      videoId: 'dQw4w9WgXcQ',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    });
    expect(parseChannelInput('https://www.youtube.com/shorts/abcDEF12345').kind).toBe('video');
    expect(parseChannelInput('Deep Focus Radio')).toEqual({
      kind: 'query',
      query: 'Deep Focus Radio',
    });
  });

  it('enforces minimum 60000ms FEED_POLL_INTERVAL_MS floor and removes Google/API code', () => {
    const cfg = loadConfig({ FEED_POLL_INTERVAL_MS: '5000' });
    expect(cfg.feedPollIntervalMs).toBe(MIN_FEED_POLL_INTERVAL_MS);

    const scanDirs = [path.join(process.cwd(), 'src'), path.join(process.cwd(), 'server')];
    for (const rootDir of scanDirs) {
      const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (/\.(ts|tsx)$/.test(entry.name)) {
            const content = fs.readFileSync(full, 'utf8');
            expect(content).not.toMatch(/googleapis\.com\/youtube\/v3/i);
            expect(content).not.toMatch(/YOUTUBE_API_KEY/);
          }
        }
      };
      walk(rootDir);
    }
  });

  it('resolves channels and builds a stateless 72h feed without storing subscriptions', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-feed-'));
    const recentIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const oldIso = new Date(Date.now() - 96 * 3_600_000).toISOString();
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      // UULF unavailable here, so Shorts must be filtered from the full feed
      if (String(input).includes('UULF')) return new Response('', { status: 404 });
      if (String(input).includes('/feeds/videos.xml')) {
        return new Response(
          makeAtomXml([
            { id: 'NEWVIDEO001', title: 'Fresh Episode', published: recentIso },
            { id: 'OLDVIDEO001', title: 'Too Old Episode', published: oldIso },
            { id: 'NODATEVID01', title: 'Undated', published: 'not-a-date' },
            { id: 'SHORTVID001', title: 'Clip #shorts', published: recentIso },
          ]),
          { status: 200 },
        );
      }
      return new Response(SAMPLE_HTML, { status: 200 });
    });
    const config = loadConfig({ DATA_DIR: tmpData, STATIC_DIR: path.join(tmpData, 'none') });
    const created = createApp({ config, fetchFn: fetchMock as unknown as typeof fetch });

    const addRes = await request(created.app).post('/api/channels/resolve').send({ input: '@LofiGirl' });
    expect(addRes.status).toBe(200);
    expect(addRes.body.channel.channelId).toBe(SAMPLE_UC);
    expect(fs.existsSync(path.join(tmpData, 'channels.json'))).toBe(false);

    const feed = await request(created.app).get(`/api/feed?ids=${SAMPLE_UC},junk&maxAgeHours=72`);
    expect(feed.body.items.map((i: { videoId: string }) => i.videoId)).toEqual(['NEWVIDEO001']);
    expect(feed.body.channelCount).toBe(1);

    const calls = fetchMock.mock.calls.length;
    await request(created.app).get(`/api/feed?ids=${SAMPLE_UC}`);
    expect(fetchMock.mock.calls.length).toBe(calls); // cached
    await request(created.app).get(`/api/feed?ids=${SAMPLE_UC}&force=1`);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);

    const empty = await request(created.app).get('/api/feed');
    expect(empty.body.items).toEqual([]);
  });

  it('exposes no public write, cookie, or stream endpoints', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-closed-'));
    const config = loadConfig({ DATA_DIR: tmpData, STATIC_DIR: path.join(tmpData, 'none') });
    const created = createApp({ config });
    const app = request(created.app);
    expect((await app.post('/api/settings/cookies').send({ cookies: 'x' })).status).toBe(404);
    expect((await app.delete('/api/settings/cookies')).status).toBe(404);
    expect((await app.post('/api/channels/sync').send({ channels: [] })).status).toBe(404);
    expect((await app.delete(`/api/channels/${SAMPLE_UC}`)).status).toBe(404);
    expect((await app.get('/api/stream/dQw4w9WgXcQ')).status).toBe(404);
  });

  it('decodes YTDLP_COOKIES_B64 to a 0600 file and wires into buildYtDlpBaseArgs without leaking secrets', () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-b64-'));
    const b64Path = path.join(tmpData, 'sonora-cookies.txt');
    const rawCookie = '.youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\ttopsecretvalue999';
    const b64 = Buffer.from(rawCookie, 'utf8').toString('base64');

    const config = loadConfig({
      DATA_DIR: tmpData,
      YTDLP_COOKIES_B64: b64,
      YTDLP_COOKIES_B64_PATH: b64Path,
    });
    cleanups.push(() => fs.rmSync(tmpData, { recursive: true, force: true }));

    const cookiesSvc = createCookiesService(config);
    const status = cookiesSvc.getStatus();
    expect(status.configured).toBe(true);
    expect(status.source).toBe('env');
    expect(status.lineCount).toBe(1);
    expect(JSON.stringify(status)).not.toContain('topsecretvalue999');

    const mode = fs.statSync(b64Path).mode & 0o777;
    expect(mode).toBe(0o600);

    const args = buildYtDlpBaseArgs(config, cookiesSvc);
    expect(args).toContain('--cookies');
    expect(args).toContain(b64Path);
    expect(args).not.toContain('youtube:player_client=tv_embedded,web_safari,ios,mweb');
  });

  it('parses Atom XML accurately including Shorts flag', () => {
    const xml = makeAtomXml([
      { id: 'LONGVID0001', title: 'Full Podcast Episode', published: '2026-12-26T10:00:00Z' },
      {
        id: 'SHRTVID0002',
        title: 'Teaser #Shorts',
        published: '2026-12-26T11:00:00Z',
        href: 'https://www.youtube.com/shorts/SHRTVID0002',
      },
    ]);
    const items = parseYouTubeAtomFeed(xml, {
      channelId: SAMPLE_UC,
      handle: '@LofiGirl',
      title: 'Lofi Girl',
      avatar: '',
      url: `https://www.youtube.com/channel/${SAMPLE_UC}`,
      addedAt: '2026-12-26T00:00:00Z',
    });
    expect(items).toHaveLength(2);
    expect(items[0]?.isShort).toBe(false);
    expect(items[1]?.isShort).toBe(true);
  });
});
