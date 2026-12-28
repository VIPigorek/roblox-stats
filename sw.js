'use strict';

const ROOT = new URL(self.registration.scope);
const CACHE_PREFIX = `low-end-lab:${ROOT.pathname}:`;
const CACHE = `${CACHE_PREFIX}11`;
const INDEX = new URL('index.html', ROOT).href;
const FILES = [
  'index.html', 'styles.css','studio.css', 'app.js', 'audio-worker.js', 'excursion.js',
  'analysis-tools.js', 'analysis-tools.css',
  'playback.js', 'microphone.js', 'favicon.svg', 'manifest.json', 'icon-192.png',
  'icon-512.png', 'sundown-angle.png', 'speaker.js', 'vendor/lame.min.js', 'vendor/three.js'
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

