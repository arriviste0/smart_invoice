// Offline Service Worker for Vyapar Sathi v2.0.2
const CACHE_NAME = 'vyapar-sathi-v2.0.6';
const ASSETS = [
  './',
  './index.html',
  './license-config.js',
  './license.js',
  './companies.js',
  './custom-units.js',
  './payment-ageing.js',
  './xlsx.full.min.js',
  './exports.js',
  './invoice-scanner.js',
  './manifest.json',
  './assets/app-launcher-192.png',
  './assets/app-launcher-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Activation checks go directly to the HTTPS Worker. They are never cached
  // with invoices or other app assets, so a newly revoked device is seen as
  // soon as it next has an internet connection.
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const clone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          if (event.request.mode === 'navigate') {
            return caches.match('./index.html');
          }
        });
      })
  );
});
