/* HelpDesk Pro service worker: shows phone notifications and opens the right page on tap.
   No offline caching yet (that comes with the engineer app in Phase 4). */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'HelpDesk Pro', body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'HelpDesk Pro';
  const options = {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    requireInteraction: /^New job|^Job cancelled|^Job rescheduled|^ERPNext sync failed/.test(title),
    vibrate: [200, 100, 200],
    data: { link: data.link || '/notifications', id: data.id },
  };
  event.waitUntil(
    (async () => {
      await self.registration.showNotification(title, options);
      // Open app windows refresh their bell at once
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      windows.forEach((w) => w.postMessage({ type: 'notification' }));
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || '/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const w of windows) {
        if (new URL(w.url).origin === self.location.origin) {
          await w.focus();
          w.postMessage({ type: 'open', link });
          return;
        }
      }
      await self.clients.openWindow(link);
    })(),
  );
});
