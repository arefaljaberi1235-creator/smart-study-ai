'use strict';

const PREFIX = 'smart-study-ai-';
const CACHE = PREFIX + 'pwa-v11';
const scope = new URL(self.registration.scope);
const page = new URL('index.html', scope);
const modules = ['attachment-ui.mjs', 'image-ocr.mjs', 'document-text.mjs', 'legacy-office.mjs'];
const moduleAssets = new Set(modules.map(name => new URL(name, scope).href));
const assets = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', ...modules]
  .map(name => new URL(name, scope).href);
const staticAssets = new Set(assets);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll([page.href, ...assets].map(url => new Request(url, {cache: 'reload'})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith(PREFIX) && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function openPage(request, url) {
  let networkResponse;
  try {
    networkResponse = await fetch(request, {cache: 'no-cache'});
  } catch {
    // Fall back when the browser cannot reach the site.
  }

  if (networkResponse && networkResponse.status < 500) {
    const isPage = networkResponse.ok && !networkResponse.redirected &&
      (networkResponse.headers.get('content-type') || '').includes('text/html');
    if (isPage && !url.search) {
      try {
        const cache = await caches.open(CACHE);
        await cache.put(page.href, networkResponse.clone());
      } catch {
        // A full or unavailable cache must not prevent online use.
      }
    }
    return networkResponse;
  }

  try {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(page.href);
    if (saved) return saved;
  } catch {
    // If storage is unavailable, return the actual network error.
  }
  return networkResponse || new Response('تعذر فتح المعلّم الذكي. تحقق من اتصالك بالإنترنت.', {
    status: 503,
    headers: {'Content-Type': 'text/plain; charset=utf-8'},
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;

  if (request.mode === 'navigate' &&
      (url.pathname === scope.pathname || url.pathname === page.pathname)) {
    event.respondWith(openPage(request, url));
  } else if (staticAssets.has(url.href)) {
    event.respondWith((async () => {
      if (moduleAssets.has(url.href)) {
        try {
          const live = await fetch(request, {cache:'no-cache'});
          if (live.ok) {
            try { const cache = await caches.open(CACHE); await cache.put(request, live.clone()); } catch {}
            return live;
          }
          if (live.status < 500) return live;
        } catch {}
      }
      try {
        const cache = await caches.open(CACHE);
        const saved = await cache.match(request);
        if (saved) return saved;
      } catch {
        // Static files are still available online if storage fails.
      }
      return fetch(request);
    })());
  }
});
