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
    keys: vi.fn(async () => []),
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
    dispatchFetch(url: string, init: { method?: string; mode?: string; headers?: Record<string, string> } = {}) {
      const headersMap = new Map(
        Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      const event = {
        request: {
          url,
          method: init.method ?? 'GET',
          mode: init.mode ?? 'cors',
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
    cachesMock,
    fetchMock,
  };
}

describe('Service Worker stream-route exclusion', () => {
  it('explicitly bypasses /api/stream/*, /api/*, Range requests, and cross-origin URLs', () => {
    const sw = loadServiceWorkerHarness();

    const streamEvent = sw.dispatchFetch('https://sonora.example/api/stream/dQw4w9WgXcQ');
    expect(streamEvent.respondWith).not.toHaveBeenCalled();

    const strictStreamEvent = sw.dispatchFetch(
      'https://sonora.example/api/stream/dQw4w9WgXcQ?sb=1&categories=sponsor',
      { headers: { Range: 'bytes=0-1' } },
    );
    expect(strictStreamEvent.respondWith).not.toHaveBeenCalled();

    const segmentsEvent = sw.dispatchFetch('https://sonora.example/api/segments/dQw4w9WgXcQ');
    expect(segmentsEvent.respondWith).not.toHaveBeenCalled();

    const searchEvent = sw.dispatchFetch('https://sonora.example/api/search?q=lofi');
    expect(searchEvent.respondWith).not.toHaveBeenCalled();

    const staticRangeEvent = sw.dispatchFetch('https://sonora.example/some-file.m4a', {
      headers: { Range: 'bytes=0-100' },
    });
    expect(staticRangeEvent.respondWith).not.toHaveBeenCalled();

    const crossOriginEvent = sw.dispatchFetch('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(crossOriginEvent.respondWith).not.toHaveBeenCalled();
  });

  it('intercepts same-origin app shell assets and navigation requests', () => {
    const sw = loadServiceWorkerHarness();

    const navEvent = sw.dispatchFetch('https://sonora.example/', { mode: 'navigate' });
    expect(navEvent.respondWith).toHaveBeenCalledTimes(1);

    const iconEvent = sw.dispatchFetch('https://sonora.example/icons/icon-192.png');
    expect(iconEvent.respondWith).toHaveBeenCalledTimes(1);
  });
});
