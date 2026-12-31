/* Stock Research service worker — caches the app shell so it opens
 * like a native app. Live data requests (cross-origin) always go to
 * the network; only same-origin shell files are cached.
 * Bump CACHE when shipping changes so clients fetch the new version. */
var CACHE = 'stock-research-20261231050958';
var FILES = [
  './',
  './index.html',
  './styles.css',
  './charts.js',
  './dca.js',
  './app.js',
  './supabase-config.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return c.addAll(FILES.map(function (u) { return new Request(u, { cache: 'reload' }); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

/* Alerts (2026-11-28): the Worker sends at most a handful of
 * pushes a day (target-price crosses, new flags). Show what
 * arrived; a tap focuses the app or opens it. */
self.addEventListener('push', function (e) {
  var data = { title: 'Mispriced', body: '' };
  try { if (e.data) { var j = e.data.json(); for (var k in j) data[k] = j[k]; } } catch (err) {}
  e.waitUntil(self.registration.showNotification(data.title || 'Mispriced', {
    body: data.body || '',
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: data.tag || undefined,
    data: { url: data.url || './' }
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        if ('focus' in list[i]) return list[i].focus();
      }
      if (clients.openWindow) return clients.openWindow(url);
    })
  );
});

self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // data calls: network only
  // The scan snapshot must always come from the network: a cached
  // copy (or worse, a cached error from a deploy-propagation race)
  // silently defeats the app's cold-start rescue.
  if (url.pathname.slice(-14) === 'scan-data.json') {
    e.respondWith(fetch(e.request));
    return;
  }
  // The fresh-start test page must always run its current code:
  // never serve it from cache.
  if (url.pathname.slice(-10) === 'fresh.html') {
    e.respondWith(fetch(e.request));
    return;
  }
  e.respondWith(
    caches.match(e.request).then(function (hit) {
      if (hit) return hit;
      return fetch(e.request).then(function (resp) {
        if (resp.ok) {
          var copy = resp.clone();
          caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
        }
        return resp;
      });
    })
  );
});
