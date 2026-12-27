import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

function loadServiceWorkerHarness() {
  const code = fs.readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const cachePut = vi.fn(async () => {});
  const cacheMatch = vi.fn(async () => undefined);
  const cacheAddAll = vi.fn(async () => {});

  const cachesMock = {
    open: vi.fn(async () => ({ put: cachePut, addAll: cacheAddAll, match: cacheMatch })),
    match: cacheMatch,
    keys: vi.fn(async (): Promise<string[]> => []),
    delete: vi.fn(async () => true),
  };

  const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));

  const selfMock = {
    location: { origin: 'https://sonora.example' },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}) },
  };

  const context = vm.createContext({
    self: selfMock,
    caches: cachesMock,
    fetch: fetchMock,
    URL,
    Response,
    Promise,
  });

  vm.runInContext(code, context);

  return {
    dispatchFetch(
      url: string,
      init: {
        method?: string;
        mode?: string;
        destination?: string;
        headers?: Record<string, string>;
      } = {},
    ) {
      const headersMap = new Map(
        Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      const event = {
        request: {
          url,
          method: init.method ?? 'GET',
          mode: init.mode ?? 'cors',
          destination: init.destination ?? '',
          headers: {
            has: (name: string) => headersMap.has(name.toLowerCase()),
            get: (name: string) => headersMap.get(name.toLowerCase()) ?? null,
          },
        },
        respondWith: vi.fn(),
      };
      for (const fn of listeners.get('fetch') ?? []) {
        fn(event);
      }
      return event;
    },
    async dispatchInstall() {
      const waits: Promise<unknown>[] = [];
      const event = {
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      };
      for (const fn of listeners.get('install') ?? []) {
        fn(event);
      }
      await Promise.all(waits);
    },
    async dispatchActivate(existingKeys: string[]) {
      cachesMock.keys.mockResolvedValueOnce(existingKeys);
      const waits: Promise<unknown>[] = [];
      const event = {
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      };
      for (const fn of listeners.get('activate') ?? []) {
        fn(event);
      }
      await Promise.all(waits);
    },
    cachesMock,
    fetchMock,
  };
}

describe('Service Worker cache version and audio/Range exclusion', () => {
  it('installs sonora-shell-v2 and clears older cache versions on activate', async () => {
    const sw = loadServiceWorkerHarness();
    await sw.dispatchInstall();
    expect(sw.cachesMock.open).toHaveBeenCalledWith('sonora-shell-v2');

    await sw.dispatchActivate(['sonora-shell-v1', 'sonora-shell-v2']);
    expect(sw.cachesMock.delete).toHaveBeenCalledWith('sonora-shell-v1');
    expect(sw.cachesMock.delete).not.toHaveBeenCalledWith('sonora-shell-v2');
  });

  it('explicitly bypasses audio destinations, audio files, /api/*, Range requests, and cross-origin URLs', () => {
    const sw = loadServiceWorkerHarness();

    const audioDestEvent = sw.dispatchFetch('https://sonora.example/media/ep1', {
      destination: 'audio',
    });
    expect(audioDestEvent.respondWith).not.toHaveBeenCalled();

    const mp3Event = sw.dispatchFetch('https://sonora.example/audio/episode.mp3');
    expect(mp3Event.respondWith).not.toHaveBeenCalled();

    const episodesEvent = sw.dispatchFetch('https://sonora.example/api/episodes?ids=1434243584');
    expect(episodesEvent.respondWith).not.toHaveBeenCalled();

    const streamEvent = sw.dispatchFetch('https://sonora.example/api/stream/dQw4w9WgXcQ');
    expect(streamEvent.respondWith).not.toHaveBeenCalled();

    const strictStreamEvent = sw.dispatchFetch(
      'https://sonora.example/api/stream/dQw4w9WgXcQ?sb=1&categories=sponsor',
      { headers: { Range: 'bytes=0-1' } },
    );
    expect(strictStreamEvent.respondWith).not.toHaveBeenCalled();

    const searchEvent = sw.dispatchFetch('https://sonora.example/api/search?q=lofi');
    expect(searchEvent.respondWith).not.toHaveBeenCalled();

    const staticRangeEvent = sw.dispatchFetch('https://sonora.example/some-file.m4a', {
      headers: { Range: 'bytes=0-100' },
    });
    expect(staticRangeEvent.respondWith).not.toHaveBeenCalled();

    const crossOriginAudioEvent = sw.dispatchFetch('https://cdn.example.com/podcast/ep1.mp3', {
      destination: 'audio',
      headers: { Range: 'bytes=0-1023' },
    });
    expect(crossOriginAudioEvent.respondWith).not.toHaveBeenCalled();

    const crossOriginImgEvent = sw.dispatchFetch('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(crossOriginImgEvent.respondWith).not.toHaveBeenCalled();
  });

  it('intercepts same-origin app shell assets and navigation requests', () => {
    const sw = loadServiceWorkerHarness();

    const navEvent = sw.dispatchFetch('https://sonora.example/', { mode: 'navigate' });
    expect(navEvent.respondWith).toHaveBeenCalledTimes(1);

    const iconEvent = sw.dispatchFetch('https://sonora.example/icons/icon-192.png');
    expect(iconEvent.respondWith).toHaveBeenCalledTimes(1);
  });
});
