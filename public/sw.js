// LUMEN SERVICE WORKER (Network-First Navigation — Never Serves Stale index.html!)
const CACHE_NAME = 'lumen-cache-v2';

// Auto self-destruct if accidentally executed inside native Capacitor or localhost
if (typeof self !== 'undefined' && self.location && (self.location.hostname === 'localhost' || self.location.hostname === '127.0.0.1')) {
  self.addEventListener('install', function() {
    if (typeof self.skipWaiting === 'function') self.skipWaiting();
  });
  self.addEventListener('activate', function(event) {
    if (self.registration && typeof self.registration.unregister === 'function') {
      event.waitUntil(
        self.registration.unregister().then(function() {
          if (self.clients && typeof self.clients.matchAll === 'function') {
            return self.clients.matchAll();
          }
          return [];
        }).then(function(clients) {
          for (var i = 0; i < clients.length; i++) {
            if (clients[i] && typeof clients[i].navigate === 'function') {
              clients[i].navigate(clients[i].url);
            }
          }
        })
      );
    }
  });
}

const STATIC_ICONS = [
  '/manifest.json',
  '/favicon.png',
  '/icon-192.png',
  '/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ICONS).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);

  // Never intercept cross-origin requests, APIs, or hashed JS/CSS assets
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/assets/') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css')
  ) {
    return;
  }

  // Always NETWORK-FIRST for HTML / navigation so new Vercel deployments load immediately!
  if (
    event.request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html'
  ) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Cache-first only for static icons/manifest
  event.respondWith(
    caches.match(event.request).then((response) => {
      return response || fetch(event.request).catch(() => response);
    })
  );
});
