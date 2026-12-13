const CACHE_NAME = 'dai-gio-am-v4';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/css/styles.css',
  './stations.json',
  './src/main.js',
  './src/storage.js',
  './src/audio/player.js',
  './src/audio/mediaSession.js',
  './src/audio/sleepTimer.js',
  './src/audio/speech.js',
  './src/pwa/install.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

const AUDIO_EXT_RE = /\.(m3u8|ts|m4s|aac|mp3|m4a|ogg|opus|pls|m3u)(\?|$)/i;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;

  const url = new URL(request.url);

  // Strictly bypass all cross-origin traffic (live streams, Archive.org, proxy worker)
  if (url.origin !== self.location.origin) return;
  if (AUDIO_EXT_RE.test(url.pathname)) return;

  const isDocumentOrCatalog =
    request.mode === 'navigate' ||
    url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/stations.json') ||
    url.pathname === '/';

  if (isDocumentOrCatalog) {
    // Network-first so channel updates arrive immediately when online
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  // Cache-first with background refresh for app shell assets and optional vendor/hls.min.js
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
