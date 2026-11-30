self.addEventListener('push', event => {
  let message = {};
  try { message = event.data?.json() || {}; } catch { message = { body: event.data?.text() || '' }; }
  event.waitUntil(self.registration.showNotification(message.title || 'RapidResQ update', {
    body: message.body || 'A new operations update is ready.',
    icon: '/rapidresq-logo.png',
    badge: '/icon.svg',
    tag: message.notificationId || 'rapidresq-update',
    data: { path: message.path || '/app/alerts' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const path = event.notification.data?.path || '/app/alerts';
  const target = `${self.location.origin}/#${path}`;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    const existing = clients.find(client => client.url.startsWith(self.location.origin));
    if (existing) return existing.navigate(target).then(() => existing.focus());
    return self.clients.openWindow(target);
  }));
});
