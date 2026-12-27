/* Sonora Service Worker — App Shell Cache Only
 * CRITICAL: Explicitly bypasses all /api/* routes, cross-origin URLs,
 * audio/video destinations, media file extensions, and HTTP Range requests
 * so iOS Safari AVFoundation Range 206 streaming and lock-screen seeks never deadlock.
 */
const CACHE_NAME = 'sonora-shell-v3';
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/favicon.svg',
];

const AUDIO_EXT_RE = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|wav|flac|mp4|webm)(?:[?#]|$)/i;

function shouldBypassRequest(request, url) {
  if (!request || request.method !== 'GET') return true;
  if (url.origin !== self.location.origin) return true;
  if (request.destination === 'audio' || request.destination === 'video') return true;
  if (AUDIO_EXT_RE.test(url.pathname)) return true;
  if (url.pathname.startsWith('/api/')) return true;
  if (request.headers && request.headers.has('range')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (shouldBypassRequest(request, url)) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached || Response.error())),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || networkFetch;
    }),
  );
});
