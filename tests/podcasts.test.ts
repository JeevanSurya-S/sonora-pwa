import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import {
  isAllowedHttpsUrlSyntax,
  isPublicIp,
  safeFetchPublicHttps,
} from '../server/utils/safeFetch.js';
import {
  filterEpisodesByAge,
  isValidCollectionId,
  parseItunesDuration,
  parsePodcastRss,
} from '../server/services/podcastService.js';
import { pickBestPodcastMatch } from '../src/lib/podcastSearch.js';
import type { PodcastShow } from '../src/shared/types.js';

const SAMPLE_SHOW: PodcastShow = {
  collectionId: '1434243584',
  title: 'Example Interview Podcast',
  publisher: 'Example Studio',
  artwork: 'https://cdn.example.com/show-fallback.jpg',
  addedAt: '2026-12-27T00:00:00.000Z',
};

const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

function makeRssFeed(itemsXml: string, channelImage = 'https://cdn.example.com/channel.jpg'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Example Interview Podcast</title>
    <itunes:image href="${channelImage}" />
    ${itemsXml}
  </channel>
</rss>`;
}

describe('Podcast duration & RSS parsing', () => {
  it('parses HH:MM:SS, MM:SS, integer seconds, and rejects invalid durations', () => {
    expect(parseItunesDuration('01:02:03')).toBe(3723);
    expect(parseItunesDuration('45:30')).toBe(2730);
    expect(parseItunesDuration('1820')).toBe(1820);
    expect(parseItunesDuration('1820.9')).toBe(1820);
    expect(parseItunesDuration('')).toBe(0);
    expect(parseItunesDuration('invalid')).toBe(0);
    expect(parseItunesDuration('-5')).toBe(0);
  });

  it('validates numeric iTunes collectionIds strictly', () => {
    expect(isValidCollectionId('1434243584')).toBe(true);
    expect(isValidCollectionId('https://example.com/feed.xml')).toBe(false);
    expect(isValidCollectionId('123abc')).toBe(false);
    expect(isValidCollectionId('')).toBe(false);
  });

  it('parses CDATA/entities, filters unsafe or non-audio enclosures, sorts newest-first, and uses deterministic IDs', () => {
    const olderDate = 'Mon, 21 Dec 2026 10:00:00 GMT';
    const newerDate = 'Sun, 27 Dec 2026 08:00:00 GMT';

    const xml = makeRssFeed(`
      <item>
        <title><![CDATA[Older &amp; Wiser]]></title>
        <guid>ep-older</guid>
        <pubDate>${olderDate}</pubDate>
        <itunes:duration>1:00:00</itunes:duration>
        <enclosure url="https://cdn.example.com/older.mp3?token=1&amp;v=2" type="audio/mpeg" length="1234" />
      </item>
      <item>
        <title>Newest Interview &#8212; Part 1</title>
        <guid>ep-newer</guid>
        <pubDate>${newerDate}</pubDate>
        <itunes:duration>32:10</itunes:duration>
        <itunes:image href="https://cdn.example.com/ep-newer.jpg" />
        <enclosure url="https://cdn.example.com/newer.m4a" type="audio/mp4; codecs=mp4a" />
      </item>
      <item>
        <title>Insecure HTTP Enclosure</title>
        <guid>ep-http</guid>
        <pubDate>${newerDate}</pubDate>
        <enclosure url="http://cdn.example.com/insecure.mp3" type="audio/mpeg" />
      </item>
      <item>
        <title>Video Enclosure Ignored</title>
        <guid>ep-video</guid>
        <pubDate>${newerDate}</pubDate>
        <enclosure url="https://cdn.example.com/video.mp4" type="video/mp4" />
      </item>
      <item>
        <title>Private IP Enclosure Ignored</title>
        <guid>ep-ssrf</guid>
        <pubDate>${newerDate}</pubDate>
        <enclosure url="https://127.0.0.1/secret.mp3" type="audio/mpeg" />
      </item>
      <item>
        <title>Undated Bonus</title>
        <guid>ep-undated</guid>
        <enclosure url="https://cdn.example.com/bonus.mp3" type="" />
      </item>
    `);

    const episodesFirst = parsePodcastRss(xml, SAMPLE_SHOW);
    const episodesSecond = parsePodcastRss(xml, SAMPLE_SHOW);

    expect(episodesFirst).toHaveLength(3);
    expect(episodesFirst.map((e) => e.title)).toEqual([
      'Newest Interview — Part 1',
      'Older & Wiser',
      'Undated Bonus',
    ]);
    expect(episodesFirst[0]?.duration).toBe(1930);
    expect(episodesFirst[0]?.artwork).toBe('https://cdn.example.com/ep-newer.jpg');
    expect(episodesFirst[0]?.audioType).toBe('audio/mp4');
    expect(episodesFirst[1]?.audioUrl).toBe('https://cdn.example.com/older.mp3?token=1&v=2');
    expect(episodesFirst[1]?.artwork).toBe('https://cdn.example.com/channel.jpg');
    expect(episodesFirst[2]?.publishedAt).toBeNull();
    expect(episodesFirst[2]?.audioType).toBe('audio/mpeg');
    expect(episodesFirst[0]?.id).toBe(episodesSecond[0]?.id);
  });
});

describe('3-day age filter', () => {
  it('keeps episodes within 72 hours, drops older and undated, and keeps all when maxAgeHours is 0', () => {
    const nowMs = Date.parse('2026-12-27T12:00:00.000Z');
    const episodes = [
      {
        id: '1',
        collectionId: '1',
        showTitle: 'S',
        publisher: 'P',
        title: 'Fresh 2h',
        publishedAt: new Date(nowMs - 2 * 3_600_000).toISOString(),
        duration: 600,
        artwork: '',
        audioUrl: 'https://cdn.example.com/1.mp3',
        audioType: 'audio/mpeg',
      },
      {
        id: '2',
        collectionId: '1',
        showTitle: 'S',
        publisher: 'P',
        title: 'Border 72h',
        publishedAt: new Date(nowMs - 72 * 3_600_000).toISOString(),
        duration: 600,
        artwork: '',
        audioUrl: 'https://cdn.example.com/2.mp3',
        audioType: 'audio/mpeg',
      },
      {
        id: '3',
        collectionId: '1',
        showTitle: 'S',
        publisher: 'P',
        title: 'Too old 73h',
        publishedAt: new Date(nowMs - 73 * 3_600_000).toISOString(),
        duration: 600,
        artwork: '',
        audioUrl: 'https://cdn.example.com/3.mp3',
        audioType: 'audio/mpeg',
      },
      {
        id: '4',
        collectionId: '1',
        showTitle: 'S',
        publisher: 'P',
        title: 'Undated',
        publishedAt: null,
        duration: 600,
        artwork: '',
        audioUrl: 'https://cdn.example.com/4.mp3',
        audioType: 'audio/mpeg',
      },
    ];

    expect(filterEpisodesByAge(episodes, 72, nowMs).map((e) => e.id)).toEqual(['1', '2']);
    expect(filterEpisodesByAge(episodes, 0, nowMs).map((e) => e.id)).toEqual(['1', '2', '3', '4']);
  });
});

describe('URL safety & SSRF protection', () => {
  it('distinguishes public and non-public IPv4/IPv6 addresses', () => {
    expect(isPublicIp('93.184.216.34')).toBe(true);
    expect(isPublicIp('1.1.1.1')).toBe(true);
    expect(isPublicIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(true);

    expect(isPublicIp('127.0.0.1')).toBe(false);
    expect(isPublicIp('10.0.0.1')).toBe(false);
    expect(isPublicIp('172.16.5.4')).toBe(false);
    expect(isPublicIp('192.168.1.1')).toBe(false);
    expect(isPublicIp('169.254.169.254')).toBe(false);
    expect(isPublicIp('100.64.0.1')).toBe(false);
    expect(isPublicIp('0.0.0.0')).toBe(false);
    expect(isPublicIp('::1')).toBe(false);
    expect(isPublicIp('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicIp('::ffff:10.0.0.5')).toBe(false);
    expect(isPublicIp('fc00::1')).toBe(false);
    expect(isPublicIp('fe80::1')).toBe(false);
    expect(isPublicIp('64:ff9b::127.0.0.1')).toBe(false);
  });

  it('rejects non-HTTPS, credentials, non-443 ports, local names, and obfuscated IPs', () => {
    expect(isAllowedHttpsUrlSyntax('https://feeds.example.com/podcast.xml')).not.toBeNull();
    expect(isAllowedHttpsUrlSyntax('http://feeds.example.com/podcast.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://user:pass@feeds.example.com/podcast.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://feeds.example.com:8443/podcast.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://localhost/feed.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://printer.local/feed.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://metadata.internal/feed.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://2130706433/feed.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://0x7f000001/feed.xml')).toBeNull();
    expect(isAllowedHttpsUrlSyntax('https://[::1]/feed.xml')).toBeNull();
  });

  it('blocks DNS resolving to private IPs and redirects to http:// or private hosts', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));

    await expect(
      safeFetchPublicHttps('https://evil.example.com/rss', {
        fetchFn: fetchMock as unknown as typeof fetch,
        lookupFn: async () => [{ address: '10.0.0.2', family: 4 }],
      }),
    ).rejects.toThrow(/private or non-public/i);
    expect(fetchMock).not.toHaveBeenCalled();

    const redirectToHttp = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'http://feeds.example.com/insecure.xml' },
        }),
    );
    await expect(
      safeFetchPublicHttps('https://feeds.example.com/start.xml', {
        fetchFn: redirectToHttp as unknown as typeof fetch,
        lookupFn: PUBLIC_LOOKUP,
      }),
    ).rejects.toThrow(/non-HTTPS|disallowed/i);

    const redirectToPrivate = vi.fn(async (url: URL | RequestInfo) => {
      if (String(url).includes('start')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://internal.example.com/secret.xml' },
        });
      }
      return new Response('secret', { status: 200 });
    });
    await expect(
      safeFetchPublicHttps('https://feeds.example.com/start.xml', {
        fetchFn: redirectToPrivate as unknown as typeof fetch,
        lookupFn: async (hostname) =>
          hostname === 'internal.example.com'
            ? [{ address: '169.254.169.254', family: 4 }]
            : [{ address: '93.184.216.34', family: 4 }],
      }),
    ).rejects.toThrow(/private or non-public/i);
    expect(redirectToPrivate).toHaveBeenCalledTimes(1);
  });

  it('enforces maxRedirects, response byte size limit, and timeout', async () => {
    const loopFetch = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://feeds.example.com/loop' },
        }),
    );
    await expect(
      safeFetchPublicHttps('https://feeds.example.com/loop', {
        maxRedirects: 2,
        fetchFn: loopFetch as unknown as typeof fetch,
        lookupFn: PUBLIC_LOOKUP,
      }),
    ).rejects.toThrow(/Too many redirects/i);

    const bigFetch = vi.fn(async () => new Response('x'.repeat(2048), { status: 200 }));
    await expect(
      safeFetchPublicHttps('https://feeds.example.com/huge.xml', {
        maxBytes: 512,
        fetchFn: bigFetch as unknown as typeof fetch,
        lookupFn: PUBLIC_LOOKUP,
      }),
    ).rejects.toThrow(/size limit/i);

    const slowFetch = vi.fn(
      (_url: URL | RequestInfo, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    await expect(
      safeFetchPublicHttps('https://feeds.example.com/slow.xml', {
        timeoutMs: 30,
        fetchFn: slowFetch as unknown as typeof fetch,
        lookupFn: PUBLIC_LOOKUP,
      }),
    ).rejects.toThrow(/timed out/i);
  });
});

describe('GET /api/episodes endpoint', () => {
  it('rejects raw URLs, ignores invalid IDs, caches for 5 minutes, and supports maxAgeHours=0&limit=10', async () => {
    const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sonora-ep-'));
    const nowMs = Date.now();
    const items = Array.from({ length: 12 }, (_, idx) => {
      const hoursAgo = idx === 0 ? 4 : 100 + idx * 24;
      const pubDate = new Date(nowMs - hoursAgo * 3_600_000).toUTCString();
      return `
        <item>
          <title>Episode ${idx + 1}</title>
          <guid>ep-${idx + 1}</guid>
          <pubDate>${pubDate}</pubDate>
          <itunes:duration>15:00</itunes:duration>
          <enclosure url="https://cdn.example.com/ep-${idx + 1}.mp3" type="audio/mpeg" />
        </item>`;
    }).join('\n');

    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.startsWith('https://itunes.apple.com/lookup')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                collectionId: 1434243584,
                collectionName: 'Example Show',
                artistName: 'Example Host',
                feedUrl: 'https://feeds.example.com/rss.xml',
                artworkUrl600: 'https://cdn.example.com/art.jpg',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://feeds.example.com/rss.xml') {
        return new Response(makeRssFeed(items), {
          status: 200,
          headers: { 'Content-Type': 'application/rss+xml' },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const config = loadConfig({ DATA_DIR: tmpData, STATIC_DIR: path.join(tmpData, 'none') });
    const created = createApp({
      config,
      fetchFn: fetchMock as unknown as typeof fetch,
      lookupFn: PUBLIC_LOOKUP,
    });

    const badUrl = await request(created.app).get('/api/episodes?url=https://example.com/feed.xml');
    expect(badUrl.status).toBe(400);

    const badFeedUrl = await request(created.app).get('/api/episodes?feedUrl=https://example.com/feed.xml');
    expect(badFeedUrl.status).toBe(400);

    const recent = await request(created.app).get('/api/episodes?ids=1434243584,not-an-id&maxAgeHours=72');
    expect(recent.status).toBe(200);
    expect(recent.body.episodes).toHaveLength(1);
    expect(recent.body.episodes[0].title).toBe('Episode 1');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Second call hits 5-minute cache: no additional upstream fetches
    const cached = await request(created.app).get('/api/episodes?ids=1434243584&maxAgeHours=0&limit=10');
    expect(cached.status).toBe(200);
    expect(cached.body.episodes).toHaveLength(10);
    expect(cached.body.episodes[0].title).toBe('Episode 1');
    expect(cached.body.episodes[9].title).toBe('Episode 10');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('pickBestPodcastMatch', () => {
  it('picks strong podcast matches and returns null for unrelated results', () => {
    const candidates: PodcastShow[] = [
      {
        collectionId: '1',
        title: 'Lex Fridman Podcast',
        publisher: 'Lex Fridman',
        artwork: '',
        addedAt: '2026-12-27T00:00:00.000Z',
      },
      {
        collectionId: '2',
        title: 'Unrelated Gardening Daily',
        publisher: 'Plant Co',
        artwork: '',
        addedAt: '2026-12-27T00:00:00.000Z',
      },
    ];

    expect(pickBestPodcastMatch('Lex Fridman', candidates)?.collectionId).toBe('1');
    expect(pickBestPodcastMatch('Completely Different Channel', candidates)).toBeNull();
  });
});
