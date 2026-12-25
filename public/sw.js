// Alerts only. Nothing is stored offline, so people always see the current version.
addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('push', e => { const m = e.data ? e.data.json() : {}; e.waitUntil(registration.showNotification(m.title || 'Dəstə', { body: m.body || '', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: m.url || '/' } })); });
addEventListener('notificationclick', e => { e.notification.close(); const url = new URL(e.notification.data.url, location.origin).href; e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async l => { const c = l[0]; if (!c) return clients.openWindow(url); await c.focus(); c.postMessage({ go: url }); })); });
