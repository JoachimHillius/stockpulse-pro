// StockPulse service worker: push alarms and taps ONLY. It never caches anything and never answers page requests
// (there is no fetch handler), so the app can never get stuck on an old version.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let msg = {};
  try { msg = e.data ? e.data.json() : {}; } catch (_) { /* not JSON: show the generic alarm */ }
  // iPhone requires a visible notification for every push, so always show one
  const title = String(msg.title || 'StockPulse alarm').slice(0, 120);
  e.waitUntil(self.registration.showNotification(title, {
    body: String(msg.body || '').slice(0, 300), tag: String(msg.tag || 'sp-alarm'), renotify: true,
    icon: '/icon-192.png', badge: '/icon-192.png', data: { url: typeof msg.url === 'string' && /^\/([^\/\\]|$)/.test(msg.url) ? msg.url : '/' },   // only a path on this site: '//host' and '/\\host' would leave it
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.location.origin));
    if (open) return open.focus().then(c => (c && 'navigate' in c && c.url !== url ? c.navigate(url) : c));
    return self.clients.openWindow(url);
  }));
});
