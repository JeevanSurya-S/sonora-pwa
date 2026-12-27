import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSponsorBlockCache,
  fetchSponsorSegments,
  sha256HexPrefix,
} from '../src/lib/sponsorBlock.ts';

describe('Client-side SponsorBlock lookup', () => {
  beforeEach(() => {
    clearSponsorBlockCache();
  });

  it('uses 4-char SHA-256 prefix lookup, filters categories, and caches responses', async () => {
    const prefix = await sha256HexPrefix('dQw4w9WgXcQ', 4);
    expect(prefix).toMatch(/^[0-9a-f]{4}$/);

    const seenUrls: string[] = [];
    const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
      seenUrls.push(String(input));
      return new Response(
        JSON.stringify([
          {
            videoID: 'dQw4w9WgXcQ',
            segments: [
              { UUID: 'u1', category: 'sponsor', segment: [10, 40], actionType: 'skip', votes: 5, videoDuration: 213 },
              { UUID: 'u2', category: 'outro', segment: [190, 213], actionType: 'skip', votes: 2, videoDuration: 213 },
            ],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const segs = await fetchSponsorSegments('dQw4w9WgXcQ', ['sponsor'], {
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(segs).toHaveLength(1);
    expect(segs[0]?.uuid).toBe('u1');
    expect(seenUrls[0]).toContain(`https://sponsor.ajay.app/api/skipSegments/${prefix}?`);
    expect(seenUrls[0]).not.toContain('dQw4w9WgXcQ');

    // Second call uses cache
    const cached = await fetchSponsorSegments('dQw4w9WgXcQ', ['sponsor'], {
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(cached).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns empty array cleanly on 404 or network errors', async () => {
    const failFetch = vi.fn(async () => new Response('not found', { status: 404 }));
    expect(
      await fetchSponsorSegments('abcDEF12345', ['sponsor'], { fetchFn: failFetch as unknown as typeof fetch }),
    ).toEqual([]);
  });
});
