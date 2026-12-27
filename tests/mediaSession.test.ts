// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerMediaSessionHandlers,
  updateMediaMetadata,
  updatePositionState,
} from '../src/lib/mediaSession.ts';
import { useAudioEngine } from '../src/hooks/useAudioEngine.ts';
import { DEFAULT_SPONSORBLOCK_SETTINGS, type QueueItem } from '../src/shared/types.ts';

class MockMediaMetadata {
  title: string;
  artist: string;
  album: string;
  artwork: MediaImage[];
  constructor(init: MediaMetadataInit) {
    this.title = init.title ?? '';
    this.artist = init.artist ?? '';
    this.album = init.album ?? '';
    this.artwork = [...(init.artwork ?? [])];
  }
}

describe('MediaSession registration, auto-advance & SponsorBlock auto-skip', () => {
  const handlers = new Map<MediaSessionAction, MediaSessionActionHandler | null>();
  const setPositionState = vi.fn();

  const mediaSessionMock = {
    metadata: null as MediaMetadata | null,
    playbackState: 'none' as MediaSessionPlaybackState,
    setActionHandler: vi.fn((action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      handlers.set(action, handler);
    }),
    setPositionState,
  };

  beforeEach(() => {
    handlers.clear();
    setPositionState.mockClear();
    mediaSessionMock.setActionHandler.mockClear();
    mediaSessionMock.metadata = null;
    mediaSessionMock.playbackState = 'none';

    Object.defineProperty(globalThis, 'MediaMetadata', {
      value: MockMediaMetadata,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'mediaSession', {
      value: mediaSessionMock,
      configurable: true,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      value: vi.fn(async () => {}),
      configurable: true,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
      value: vi.fn(),
      configurable: true,
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'load', {
      value: vi.fn(),
      configurable: true,
    });
  });

  it('registers and cleans up all 7 MediaSession handlers', () => {
    const callbacks = {
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onSeekBackward: vi.fn(),
      onSeekForward: vi.fn(),
      onSeekTo: vi.fn(),
      onPreviousTrack: vi.fn(),
      onNextTrack: vi.fn(),
    };

    const unregister = registerMediaSessionHandlers(callbacks);
    const expectedActions: MediaSessionAction[] = [
      'play',
      'pause',
      'seekbackward',
      'seekforward',
      'seekto',
      'previoustrack',
      'nexttrack',
    ];
    for (const action of expectedActions) {
      expect(handlers.get(action)).toBeTypeOf('function');
    }

    handlers.get('play')?.({ action: 'play' });
    handlers.get('pause')?.({ action: 'pause' });
    handlers.get('seekbackward')?.({ action: 'seekbackward', seekOffset: 10 });
    handlers.get('seekforward')?.({ action: 'seekforward' });
    handlers.get('seekto')?.({ action: 'seekto', seekTime: 88 });
    handlers.get('previoustrack')?.({ action: 'previoustrack' });
    handlers.get('nexttrack')?.({ action: 'nexttrack' });

    expect(callbacks.onPlay).toHaveBeenCalledTimes(1);
    expect(callbacks.onPause).toHaveBeenCalledTimes(1);
    expect(callbacks.onSeekBackward).toHaveBeenCalledWith(10);
    expect(callbacks.onSeekForward).toHaveBeenCalledWith(15);
    expect(callbacks.onSeekTo).toHaveBeenCalledWith(88, undefined);
    expect(callbacks.onPreviousTrack).toHaveBeenCalledTimes(1);
    expect(callbacks.onNextTrack).toHaveBeenCalledTimes(1);

    unregister();
    for (const action of expectedActions) {
      expect(handlers.get(action)).toBeNull();
    }
  });

  it('sets MediaMetadata artwork and safely clamps setPositionState', () => {
    updateMediaMetadata({
      videoId: 'dQw4w9WgXcQ',
      title: 'Midnight Echoes',
      channel: 'Wave Studio',
      duration: 240,
      thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      publishedAt: null,
    });
    expect(mediaSessionMock.metadata?.title).toBe('Midnight Echoes');
    expect(mediaSessionMock.metadata?.artist).toBe('Wave Studio');
    expect(mediaSessionMock.metadata?.artwork.length).toBeGreaterThanOrEqual(2);

    updatePositionState({ duration: 100, position: 150, playbackRate: 1.5 });
    expect(setPositionState).toHaveBeenCalledWith({
      duration: 100,
      playbackRate: 1.5,
      position: 100,
    });

    setPositionState.mockClear();
    updatePositionState({ duration: Number.NaN, position: 5, playbackRate: 1 });
    expect(setPositionState).not.toHaveBeenCalled();
  });

  it('reuses the exact same <audio> element on ended auto-advance and skips SponsorBlock segments', async () => {
    const { render } = await import('@testing-library/react');
    const React = await import('react');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          videoId: 'TRACK111111',
          categories: ['sponsor'],
          segments: [
            {
              uuid: 'seg-1',
              category: 'sponsor',
              start: 10,
              end: 45,
              actionType: 'skip',
              votes: 5,
              videoDuration: 200,
            },
          ],
          cached: false,
          fallback: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const track1: QueueItem = {
      queueId: 'q1',
      videoId: 'TRACK111111',
      title: 'First Track',
      channel: 'Ch1',
      duration: 200,
      thumbnail: 'https://i.ytimg.com/vi/TRACK111111/hqdefault.jpg',
      publishedAt: null,
    };
    const track2: QueueItem = {
      queueId: 'q2',
      videoId: 'TRACK222222',
      title: 'Second Track',
      channel: 'Ch2',
      duration: 180,
      thumbnail: 'https://i.ytimg.com/vi/TRACK222222/hqdefault.jpg',
      publishedAt: null,
    };

    const onPushToast = vi.fn();
    const onAdvanceNext = vi.fn(() => track2);

    function TestHost() {
      const engine = useAudioEngine({
        currentTrack: track1,
        currentIndex: 0,
        queueLength: 2,
        repeat: 'off',
        playbackRate: 1,
        sponsorBlock: { ...DEFAULT_SPONSORBLOCK_SETTINGS, categories: ['sponsor'] },
        sleepEndOfTrack: false,
        onConsumeSleepEndOfTrack: vi.fn(),
        onAdvanceNext,
        onAdvancePrev: vi.fn(() => null),
        onSavePosition: vi.fn(),
        onPushToast,
        initialPosition: 0,
      });
      return React.createElement('audio', { ref: engine.audioRef, id: 'test-audio' });
    }

    const { container } = render(React.createElement(TestHost));
    const audioEl = container.querySelector('#test-audio') as HTMLAudioElement;
    expect(audioEl).toBeTruthy();

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(audioEl.getAttribute('src')).toBe('/api/stream/TRACK111111');
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/segments/TRACK111111'),
      expect.any(Object),
    );

    // Simulate active playback entering SponsorBlock segment [10, 45]
    Object.defineProperty(audioEl, 'duration', { value: 200, configurable: true });
    let simulatedTime = 12;
    Object.defineProperty(audioEl, 'currentTime', {
      get: () => simulatedTime,
      set: (v: number) => {
        simulatedTime = v;
      },
      configurable: true,
    });

    await act(async () => {
      audioEl.dispatchEvent(new Event('play'));
      audioEl.dispatchEvent(new Event('timeupdate'));
    });

    expect(simulatedTime).toBe(45);
    expect(onPushToast).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'info',
        actionLabel: 'Undo',
      }),
    );

    // Simulate track end -> MUST update .src and call .play() on the EXACT SAME <audio> element
    const playMock = HTMLMediaElement.prototype.play as ReturnType<typeof vi.fn>;
    playMock.mockClear();

    await act(async () => {
      audioEl.dispatchEvent(new Event('ended'));
    });

    expect(onAdvanceNext).toHaveBeenCalledWith(true);
    expect(container.querySelector('#test-audio')).toBe(audioEl);
    expect(audioEl.getAttribute('src')).toBe('/api/stream/TRACK222222');
    expect(playMock).toHaveBeenCalledTimes(1);
    expect(mediaSessionMock.metadata?.title).toBe('Second Track');

    fetchSpy.mockRestore();
  });
});
