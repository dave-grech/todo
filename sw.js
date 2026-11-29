// Notifications for the phone view (see "Your list on your phone" in the README).
// It shows the pushes the Worker sends and opens the list when one is tapped. It
// caches nothing and handles no page requests, so the list always loads fresh.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  const text = v => (typeof v === 'string' ? v : '');
  // Every push shows a notification: iOS drops subscriptions that receive silent ones.
  e.waitUntil(self.registration.showNotification(text(d.title) || 'To-do', {
    body: text(d.body),
    tag: text(d.tag) || undefined,
    silent: d.quiet === true
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const list = open.find(c => c.url.startsWith(self.registration.scope));
    // The page refreshes its copy when it comes back into view.
    if (list) return list.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
