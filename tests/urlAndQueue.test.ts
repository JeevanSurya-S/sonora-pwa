import { describe, expect, it } from 'vitest';
import { parseYouTubeInput, isValidVideoId } from '../src/shared/youtubeUrl.ts';
import { formatDuration, parseIso8601Duration, parseYtDlpUploadDate } from '../src/shared/format.ts';
import {
  buildShuffleOrder,
  computeSleepRemainingMs,
  getNextIndex,
  getPrevIndex,
  insertNext,
  moveQueueItem,
  removeQueueItem,
} from '../src/state/queueLogic.ts';
import type { QueueItem, Track } from '../src/shared/types.ts';

function makeTrack(id: string): Track {
  return {
    videoId: id,
    title: `Title ${id}`,
    channel: 'Channel',
    duration: 180,
    thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    publishedAt: null,
  };
}

function makeQueue(ids: string[]): QueueItem[] {
  return ids.map((id, i) => ({ ...makeTrack(id), queueId: `q-${i}` }));
}

describe('YouTube URL parser, formatters & queue state machine', () => {
  it('detects video URLs, playlist URLs, free-text queries, and rejects bad IDs', () => {
    expect(parseYouTubeInput('https://youtu.be/dQw4w9WgXcQ')).toEqual({
      kind: 'video',
      videoId: 'dQw4w9WgXcQ',
      playlistId: null,
    });
    expect(parseYouTubeInput('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1234567890')).toEqual({
      kind: 'video',
      videoId: 'dQw4w9WgXcQ',
      playlistId: 'PL1234567890',
    });
    expect(parseYouTubeInput('https://www.youtube.com/shorts/abcDEF12345')).toEqual({
      kind: 'video',
      videoId: 'abcDEF12345',
      playlistId: null,
    });
    expect(parseYouTubeInput('https://www.youtube.com/playlist?list=PLabcdef123456')).toEqual({
      kind: 'playlist',
      playlistId: 'PLabcdef123456',
    });
    expect(parseYouTubeInput('tiny desk concert')).toEqual({
      kind: 'search',
      query: 'tiny desk concert',
    });
    expect(isValidVideoId('-evilFlag12')).toBe(false);
    expect(isValidVideoId('short')).toBe(false);
  });

  it('formats durations, ISO 8601 durations, and yt-dlp upload dates', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3661)).toBe('1:01:01');
    expect(parseIso8601Duration('PT1H2M30S')).toBe(3750);
    expect(parseIso8601Duration('PT4M9S')).toBe(249);
    expect(parseYtDlpUploadDate('20261225')).toBe('2026-12-25T00:00:00.000Z');
  });

  it('handles insertNext, move, remove, shuffle cursor preservation, repeat & sleep timer', () => {
    const q = makeQueue(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
    const afterNext = insertNext(q, 0, makeTrack('ddddddddddd'));
    expect(afterNext.queue.map((x) => x.videoId)).toEqual([
      'aaaaaaaaaaa',
      'ddddddddddd',
      'bbbbbbbbbbb',
      'ccccccccccc',
    ]);
    expect(afterNext.currentIndex).toBe(0);

    const moved = moveQueueItem(afterNext.queue, 0, 2, 0);
    expect(moved.currentIndex).toBe(1);
    expect(moved.queue[0]?.videoId).toBe('bbbbbbbbbbb');

    const removed = removeQueueItem(moved.queue, 1, 0);
    expect(removed.currentIndex).toBe(0);
    expect(removed.removedCurrent).toBe(false);

    const shuffle = buildShuffleOrder(4, 2, () => 0.3);
    expect(shuffle[0]).toBe(2);
    expect(shuffle.sort()).toEqual([0, 1, 2, 3]);

    expect(
      getNextIndex({ length: 3, currentIndex: 2, repeat: 'off', shuffle: false, shuffleOrder: [] }),
    ).toBeNull();
    expect(
      getNextIndex({ length: 3, currentIndex: 2, repeat: 'all', shuffle: false, shuffleOrder: [] }),
    ).toBe(0);
    expect(
      getNextIndex({
        length: 3,
        currentIndex: 1,
        repeat: 'one',
        shuffle: false,
        shuffleOrder: [],
        fromEnded: true,
      }),
    ).toBe(1);
    expect(
      getPrevIndex({ length: 3, currentIndex: 0, repeat: 'all', shuffle: false, shuffleOrder: [] }),
    ).toBe(2);

    expect(
      computeSleepRemainingMs({ mode: 'countdown', endsAtMs: 10_000, durationMinutes: 1 }, 4_500),
    ).toBe(5_500);
  });
});
