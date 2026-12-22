'use strict';

const ROOT = new URL(self.registration.scope);
const CACHE_PREFIX = `low-end-lab:${ROOT.pathname}:`;
const CACHE = `${CACHE_PREFIX}1`;
const INDEX = new URL('index.html', ROOT).href;
const FILES = [
  'index.html', 'styles.css', 'animations.css?v=1', 'app.js', 'audio-worker.js',
  'playback.js', 'microphone.js', 'favicon.svg', 'manifest.json', 'icon-192.png',
  'icon-512.png', 'vendor/lame.min.js'
].map(file => new URL(file, ROOT).href);

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(
    FILES.map(url => new Request(url, { cache: 'reload' }))
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== ROOT.origin) return;
  const isEntry = event.request.mode === 'navigate'
    && (url.pathname === ROOT.pathname || url.pathname === new URL(INDEX).pathname);
  const key = isEntry ? INDEX : url.href;
  if (isEntry || FILES.includes(key)) {
    event.respondWith(caches.open(CACHE).then(async cache => await cache.match(key) || fetch(event.request)));
  }
});
