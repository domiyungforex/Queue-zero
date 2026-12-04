/* Cache the generic offline page and attendance pages, never tickets,
   authentication or API data. An attendance page holds only public class
   details for one session, and each class QR is a distinct URL, so a copy
   cached when the page was opened in class can be served back to the same
   student when the network drops mid-check-in. */
const CACHE = 'turnmark-shell-v4';
const OFFLINE = '/offline.html';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.add(OFFLINE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(key => (key.startsWith('queuezero-shell-') || key.startsWith('turnmark-shell-')) && key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET') return;
  let url = null;
  try { url = new URL(event.request.url); } catch { url = null; }
  if (url && url.origin === self.location.origin && url.pathname.startsWith('/attend')) {
    // Network first, so a live connection always gets the authoritative
    // page. A successful copy is kept per full URL; when the network is
    // gone, the copy from when the student opened the page in class is
    // served instead of the generic offline page, so the check-in flow
    // (and its on-device outbox) keeps working with zero network.
    event.respondWith(fetch(event.request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE).then(cache => cache.put(event.request, copy)));
      }
      return response;
    }).catch(async () =>
      (await caches.match(event.request, { ignoreSearch: false })) ??
      (await caches.match(OFFLINE)) ?? new Response('You are offline. Reconnect and reload to check your queue.', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })));
    return;
  }
  // Network first preserves redirects, normal navigation, and authoritative queue state.
  event.respondWith(fetch(event.request).catch(async () =>
    (await caches.match(OFFLINE)) ?? new Response('You are offline. Reconnect and reload to check your queue.', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })));
});
self.addEventListener('push', event => {
  let message;
  try { message = event.data.json(); } catch { return; }
  if (!message || typeof message.title !== 'string') return;
  const url = typeof message.url === 'string' && /^\/ticket\/[0-9a-f-]{36}$/.test(message.url) ? message.url : '/';
  event.waitUntil(self.registration.showNotification(message.title, {
    body: message.body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
    tag: message.tag, renotify: false, data: { url },
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? '/', self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async clients => {
    for (const client of clients) {
      if (client.url === target.href) { await client.focus(); return; }
    }
    await self.clients.openWindow(target.href);
  }));
});
