'use strict';
// BreakFit service worker (web build; scripts/build-web.js copies it to the site root and stamps the
// asset version). Registered by src/web/host.js on https / localhost only.
//   assets/ (clips, posters, icons) and lib/ (fonts, icon font)   cache-first (they never change in place)
//   everything else of the site (html, js, css, manifest)         network-first, cache as the offline copy
//   /api/ (the self-hosted server)                                never touched: straight to the network
// Every URL is relative to the worker's own scope, so the site works under /breakfit/ and at /.
const ASSETS = 'bf-assets-__ASSET_VERSION__';
const PAGES = 'bf-pages-v1';
const SCOPE = new URL(self.registration.scope);
const rel = (url) => (url.origin === SCOPE.origin && url.pathname.startsWith(SCOPE.pathname) ? url.pathname.slice(SCOPE.pathname.length) : null);

self.addEventListener('install', (e) => {
  // the app shell, so a home-screen start works offline after the first visit
  e.waitUntil(caches.open(PAGES).then((c) => c.addAll(['./', 'web.js'].map((p) => new URL(p, SCOPE).href)).catch(() => {})).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('bf-') && k !== ASSETS && k !== PAGES).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// A cached whole file answers a Range request (video) with the asked-for slice: Safari only plays
// media from 206 responses.
async function slice(res, range) {
  const m = /bytes=(\d*)-(\d*)/.exec(range || '');
  const buf = await res.arrayBuffer();
  const size = buf.byteLength;
  let a = m && m[1] !== '' ? Number(m[1]) : 0;
  let b = m && m[2] !== '' ? Number(m[2]) : size - 1;
  if (m && m[1] === '' && m[2] !== '') { a = Math.max(0, size - Number(m[2])); b = size - 1; } // suffix range
  b = Math.min(b, size - 1);
  if (!m || a > b || a >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(buf.slice(a, b + 1), {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': res.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': `bytes ${a}-${b}/${size}`,
      'Content-Length': String(b - a + 1),
      'Accept-Ranges': 'bytes',
    },
  });
}

async function cacheFirst(e, path) {
  const req = e.request;
  const cache = await caches.open(ASSETS);
  const key = new URL(path, SCOPE).href; // one entry per file, whatever the Range header says
  const hit = await cache.match(key);
  const range = req.headers.get('range');
  if (hit) return range ? slice(hit, range) : hit;
  if (range) {
    // a clip seen for the first time: play it from the network now, keep the whole file for next time
    e.waitUntil(fetch(key).then((r) => (r.ok && r.status === 200 ? cache.put(key, r) : null)).catch(() => {}));
    return fetch(req);
  }
  const res = await fetch(req);
  if (res.ok && res.status === 200) e.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  return res;
}

async function networkFirst(e) {
  const req = e.request;
  const cache = await caches.open(PAGES);
  // pages are kept once per path (?tab= / ?theme= views share one copy)
  const key = req.mode === 'navigate' ? new URL(req.url).origin + new URL(req.url).pathname : req;
  try {
    const res = await fetch(req);
    if (res.ok && res.status === 200 && res.type === 'basic') e.waitUntil(cache.put(key, res.clone()).catch(() => {}));
    return res;
  } catch (err) {
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const shell = await cache.match(new URL('./', SCOPE).href);
      if (shell) return shell;
    }
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const path = rel(url);
  if (path === null || path.startsWith('api/')) return; // other sites, the self-hosted API: untouched
  if (path.startsWith('assets/') || path.startsWith('lib/')) e.respondWith(cacheFirst(e, path));
  else e.respondWith(networkFirst(e));
});
