/* האפליקציה נטענת מהמטמון גם בלי קליטה; עדכון נבדק ברקע. בקשות מדידה לא נשמרות לעולם. */
const CACHE = 'signalmap-v1.4.0';
const FILES = [
  './', 'index.html', 'manifest.json', 'css/app.css', 'data/blocklist.json',
  'js/app.js', 'js/ui.js', 'js/platform.js', 'js/mapview.js', 'js/heatmap.js', 'js/score.js', 'js/advice.js', 'js/demo.js', 'js/locate.js', 'js/terrain.js', 'js/finder.js', 'js/outage.js', 'js/timeline.js',
  'fonts/heebo-hebrew-wght-normal.woff2', 'fonts/heebo-latin-wght-normal.woff2', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('signalmap-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then((r) => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
    return fresh;
  }));
});
