// Service Worker for I Am The Casino - Offline Casino Floor Mode
// Caches: /, /articles/casino/advantage-plays.html, /directory/, /data/casinos.json, /assets/*

const CACHE_NAME = 'iatc-cache-v1.6';
const OFFLINE_CORE = [
  '/',
  '/about.html',
  '/articles/casino/advantage-plays.html',
  '/articles/casino/craps-pass-line-and-odds.html',
  '/articles/casino/blackjack-basic-strategy.html',
  '/articles/casino/baccarat-banker-vs-player.html',
  '/articles/casino/roulette-european-vs-american.html',
  '/manifest.json',
  '/assets/logo.webp',
  '/assets/deep-link.js',
  '/assets/consent.js',
  '/assets/consent.css',
  '/assets/hub-layout.css',
  '/directory/',
  '/directory/index.html',
  '/directory/assets/directory.css',
  '/directory/assets/directory.js',
  '/directory/assets/config.js',
  '/directory/sitemap.xml',
  '/data/casinos.json'
];

// Install - cache core assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(OFFLINE_CORE))
      .then(() => self.skipWaiting())
  );
});

// Activate - clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch - network first, fallback to cache
self.addEventListener('fetch', (event) => {
  // Only handle GET requests
  if (event.request.method !== 'GET') return;

  // Skip non-http(s) requests
  if (!event.request.url.startsWith('http')) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        // Cache successful responses
        if (response.ok) {
          const responseClone = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseClone);
          });
        }
        return response;
      })
      .catch(() => {
        // Network failed - try cache
        return caches.match(event.request)
          .then((cachedResponse) => {
            if (cachedResponse) {
              return cachedResponse;
            }
            // Fallback for navigation requests
            if (event.request.mode === 'navigate') {
              return caches.match('/articles/casino/advantage-plays.html');
            }
            return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
          });
      })
  );
});

// Background sync for offline actions (if needed later)
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-forms') {
    event.waitUntil(syncForms());
  }
});

async function syncForms() {
  // Placeholder for future form sync
  console.log('Background sync triggered');
}
