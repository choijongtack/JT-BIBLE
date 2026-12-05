// Bump this whenever the deployed bundle changes so GitHub Pages does not
// keep serving an older index.html or JavaScript bundle indefinitely.
const CACHE_NAME = 'jt-bible-cache-network-v7';
const BASE_URL = new URL(self.registration.scope).pathname;
const urlsToCache = [
  BASE_URL,
  `${BASE_URL}index.html`
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(urlsToCache))
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') {
    return;
  }

  const requestUrl = new URL(event.request.url);
  const isSameOrigin = requestUrl.origin === self.location.origin;
  const isStaticAsset = ['document', 'script', 'style', 'image', 'font'].includes(event.request.destination);
  if (!isSameOrigin || !isStaticAsset) {
    return;
  }

  // Always refresh HTML and unversioned files; reuse only hashed build assets.
  const isHashedAsset = /\/assets\/[^/]+-[\w-]{8,}\.(js|css)$/.test(requestUrl.pathname);
  if (!isHashedAsset) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(event.request);
        if (response.ok) await cache.put(event.request, response.clone());
        return response;
      } catch (error) {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        throw error;
      }
    })());
    return;
  }

  event.respondWith(
    caches.open(CACHE_NAME).then(cache =>
      cache.match(event.request).then(response => {
        if (response) {
          return response;
        }

        return fetch(event.request).then(networkResponse => {
          if (networkResponse && networkResponse.ok) {
            cache.put(event.request, networkResponse.clone());
          }

          return networkResponse;
        });
      })
    )
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(cacheNames =>
      Promise.all(
        cacheNames.map(cacheName => {
          if (cacheName !== CACHE_NAME && (cacheName.startsWith('jt-bible-cache-') || cacheName.startsWith('bible-study-cache-'))) {
            return caches.delete(cacheName);
          }
        })
      )
    ).then(() => self.clients.claim())
  );
});
