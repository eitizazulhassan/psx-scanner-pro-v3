const BUILD = '2026.12.01-quote-integrity-r2';
const CACHE = 'psx-v101-shell-' + BUILD;
const SHELL = ['./index.html', './manifest.webmanifest', './manifest-v3.webmanifest', './icon-192.png', './icon-512.png'];

async function remember(path, response) {
 if (path === './index.html' && !(await response.clone().text()).includes('<meta name="psx-build" content="' + BUILD + '">')) return;
 await (await caches.open(CACHE)).put(path, response);
}

self.addEventListener('install', event => {
 event.waitUntil(Promise.all(SHELL.map(async path => {
  const response = await fetch(path, {cache: 'reload'});
  if (response.ok) await remember(path, response);
 })).then(() => self.skipWaiting()));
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
  try {
   const response = await fetch(event.request, {cache: 'no-cache'});
   if (response.ok) {
    const root = new URL('./', self.registration.scope).href;
    const app = new URL('./index.html', self.registration.scope).href;
    if (event.request.mode !== 'navigate' || url.href === root || url.href === app) {
     await remember(path, response.clone()).catch(() => {});
    }
   }
   return response;
  } catch (error) {
   const offline = await caches.match(path, {cacheName: CACHE});
   if (offline && (path !== './index.html' || (await offline.clone().text()).includes('<meta name="psx-build" content="' + BUILD + '">'))) return offline;
   throw error;
  }
 })());
});
