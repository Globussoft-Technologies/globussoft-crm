// Service Worker for push notifications
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'New notification', body: event.data ? event.data.text() : '' };
  }

  const title = data.title || 'Globussoft CRM';
  const options = {
    body: data.body || '',
    icon: data.icon || '/favicon.ico',
    badge: '/favicon.ico',
    data: { url: data.url || '/' },
    // Re-delivery to a rotated/duplicate browser subscription must update the
    // existing OS card instead of creating a second card for the same event.
    ...(data.tag ? { tag: data.tag } : {}),
    renotify: false,
    requireInteraction: false,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let url = (event.notification.data && event.notification.data.url) || '/';
  const notificationTitle = event.notification.title || '';
  if (
    /^\/calendar-sync(?:[?#]|$)/.test(url)
    && /conversation with tmc/i.test(notificationTitle)
    && !/[?&]eventId=/.test(url)
  ) {
    const reminderTitle = notificationTitle
      .replace(/^Meeting reminder:\s*/i, '')
      .replace(/^Meeting starting in \d+ mins:\s*/i, '')
      .trim();
    if (reminderTitle) {
      const separator = url.includes('?') ? '&' : '?';
      url = `${url}${separator}highlightTitle=${encodeURIComponent(reminderTitle)}`;
    }
  }
  event.waitUntil(
    clients.matchAll({ type: 'window' }).then((windowClients) => {
      // Focus existing tab if same URL, else open new
      for (const client of windowClients) {
        if (client.url.includes(url) && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(url);
      }
    })
  );
});
