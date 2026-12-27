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
import type { ProcessRunner } from '../server/services/processRunner.js';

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

  it('adds, persists, syncs, and removes channels + filters 72h rolling feed with UULF Shorts exclusion & yt-dlp fallback', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-feed-'));
    const recentIso = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const oldIso = new Date(Date.now() - 96 * 3_600_000).toISOString();
    let rssShouldFail = false;
    const requestedUrls: string[] = [];

    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const urlStr = String(input);
      requestedUrls.push(urlStr);
      if (urlStr.includes('/feeds/videos.xml')) {
        if (rssShouldFail) return new Response('error', { status: 503 });
        const xml = makeAtomXml([
          { id: 'NEWVIDEO001', title: 'Fresh Chill Mix', published: recentIso },
          { id: 'OLDVIDEO001', title: 'Too Old Episode', published: oldIso },
          {
            id: 'SHORTVID001',
            title: 'Quick Clip #shorts',
            published: recentIso,
            href: 'https://www.youtube.com/shorts/SHORTVID001',
          },
        ]);
        return new Response(xml, { status: 200, headers: { 'Content-Type': 'application/atom+xml' } });
      }
      return new Response(SAMPLE_HTML, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });

    const runner: ProcessRunner = {
      run: vi.fn(async () => ({
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          id: 'YTDLPFALL01',
          title: 'Fallback Upload',
          channel: 'Lofi Girl',
          duration: 300,
          timestamp: Math.floor(Date.now() / 1000) - 3600,
        }),
      })),
      spawnStream: vi.fn() as unknown as ProcessRunner['spawnStream'],
    };

    const config = loadConfig({ DATA_DIR: tmpData, FEED_MAX_AGE_HOURS: '72' });
    const created = createApp({ config, runner, fetchFn: fetchMock as typeof fetch });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpData, { recursive: true, force: true });
    });

    // POST /api/channels via @handle
    const addRes = await request(created.app).post('/api/channels').send({ input: '@LofiGirl' });
    expect(addRes.status).toBe(201);
    expect(addRes.body.channel.channelId).toBe(SAMPLE_UC);
    expect(addRes.body.channel.title).toBe('Lofi Girl');
    expect(fs.existsSync(path.join(tmpData, 'channels.json'))).toBe(true);

    // Refresh feed with Exclude Shorts = true -> should query UULF playlist_id
    const feedRes = await request(created.app).post('/api/feed/refresh').send({
      maxAgeHours: 72,
      excludeShorts: true,
    });
    expect(feedRes.status).toBe(200);
    expect(requestedUrls.some((u) => u.includes(`playlist_id=UULF${SAMPLE_UC.slice(2)}`))).toBe(true);
    expect(feedRes.body.items.map((i: { videoId: string }) => i.videoId)).toContain('NEWVIDEO001');
    expect(feedRes.body.items.map((i: { videoId: string }) => i.videoId)).not.toContain('OLDVIDEO001');

    // Trigger RSS failure -> falls back to yt-dlp --flat-playlist --playlist-end 15
    rssShouldFail = true;
    const fbRes = await request(created.app).post('/api/feed/refresh').send({
      maxAgeHours: 72,
      excludeShorts: false,
    });
    expect(fbRes.status).toBe(200);
    expect(fbRes.body.items.map((i: { videoId: string }) => i.videoId)).toContain('YTDLPFALL01');
    expect(runner.run).toHaveBeenCalledWith(
      'yt-dlp',
      expect.arrayContaining(['--flat-playlist', '--playlist-end', '15', '--']),
      expect.any(Object),
    );

    // Verify GET /api/feed purges items older than requested maxAgeHours
    const readRes = await request(created.app).get('/api/feed?maxAgeHours=72');
    expect(readRes.status).toBe(200);
    expect(readRes.body.items.every((i: { videoId: string }) => i.videoId !== 'OLDVIDEO001')).toBe(true);

    // DELETE /api/channels/:channelId
    const delRes = await request(created.app).delete(`/api/channels/${SAMPLE_UC}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.removed).toBe(true);
    expect(delRes.body.channels).toHaveLength(0);

    // POST /api/channels/sync restores subscriptions from localStorage mirror
    const syncRes = await request(created.app).post('/api/channels/sync').send({
      channels: [addRes.body.channel],
    });
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.syncedCount).toBe(1);
    expect(syncRes.body.channels[0].channelId).toBe(SAMPLE_UC);
  });

  it('saves/clears cookies.txt via API without echoing secrets and wires into buildYtDlpBaseArgs', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-cookies-'));
    const config = loadConfig({ DATA_DIR: tmpData });
    const created = createApp({ config });
    cleanups.push(() => {
      created.cleanup();
      fs.rmSync(tmpData, { recursive: true, force: true });
    });

    const saveRes = await request(created.app)
      .post('/api/settings/cookies')
      .send({ cookies: '.youtube.com\tTRUE\t/\tTRUE\t0\tTEST_COOKIE\tsupersecret123' });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.configured).toBe(true);
    expect(saveRes.body.source).toBe('data-file');
    expect(saveRes.body.lineCount).toBe(1);
    expect(JSON.stringify(saveRes.body)).not.toContain('supersecret123');

    const getRes = await request(created.app).get('/api/settings/cookies');
    expect(getRes.body.configured).toBe(true);
    expect(JSON.stringify(getRes.body)).not.toContain('supersecret123');

    const cookiesSvc = createCookiesService(config);
    const args = buildYtDlpBaseArgs(config, cookiesSvc);
    expect(args).toContain('--cookies');
    expect(args).toContain(path.join(tmpData, 'cookies.txt'));
    expect(args).toContain('-4');
    expect(args).toContain('--sleep-requests');

    const delRes = await request(created.app).delete('/api/settings/cookies');
    expect(delRes.body.configured).toBe(false);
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
