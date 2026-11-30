const CACHE = 'psx-v101-shell-3';
const SHELL = ['./index.html', './manifest.webmanifest', './manifest-v3.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', event => {
 event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(
  SHELL.map(url => new Request(url, {cache: 'reload'}))
 )).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
 event.waitUntil(caches.keys().then(keys => Promise.all(
  keys.filter(k => k.startsWith('psx-v101-shell-') && k !== CACHE).map(k => caches.delete(k))
 )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
 const url = new URL(event.request.url);
 if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
     !url.href.startsWith(self.registration.scope)) return;

 // Market envelopes always go to the network. Only the application shell has an offline fallback.
 const path = event.request.mode === 'navigate'
  ? './index.html'
  : SHELL.find(asset => new URL(asset, self.registration.scope).href === url.href);
 if (!path) return;
 event.respondWith((async () => {
  const cache = await caches.open(CACHE);
  try {
   const response = await fetch(event.request, {cache: 'no-cache'});
   if (response.ok) {
    const root = new URL('./', self.registration.scope).href;
    const app = new URL('./index.html', self.registration.scope).href;
    if (event.request.mode !== 'navigate' || url.href === root || url.href === app) {
     await cache.put(path, response.clone()).catch(() => {});
    }
   }
   return response;
  } catch (error) {
   const offline = await cache.match(path);
   if (offline) return offline;
   throw error;
  }
 })());
});
