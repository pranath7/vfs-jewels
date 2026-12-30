const CACHE = 'vfs-admin-v15';
const ASSETS = [
  '/admin/admin.html',
  '/admin/admin.css',
  '/admin/admin.js',
  '/admin/manifest.json'
];

self.addEventListener('install', e => {
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.map(k => {
        if (k !== CACHE) return caches.delete(k);
      }))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  // Only handle same-origin GET requests; never cache mutations, APIs, or cross-origin traffic
  if (e.request.method !== 'GET') return;
  let url;
  try {
    url = new URL(e.request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Network-first strategy for admin panel so updates apply immediately
  e.respondWith(
    fetch(e.request)
      .then(res => {
        if (res && res.ok && res.type === 'basic') {
          const resClone = res.clone();
          caches.open(CACHE)
            .then(cache => cache.put(e.request, resClone))
            .catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(e.request).then(cached => {
          if (cached) return cached;
          if (e.request.mode === 'navigate') {
            return caches.match('/admin/admin.html').then(page => page || Response.error());
          }
          return Response.error();
        })
      )
  );
});
