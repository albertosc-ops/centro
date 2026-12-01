/* Service Worker para Firebase Cloud Messaging — CENTRO */
importScripts('https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.5/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDpA3-fE2Tu5K2EfX9OQz3MsGM7ZmnpzCo',
  authDomain: 'centro-labert-c298c.firebaseapp.com',
  projectId: 'centro-labert-c298c',
  messagingSenderId: '250614871288',
  appId: '1:250614871288:web:ee18f042c87ac93f72770d'
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage(function(payload) {
  const data = payload.data || {};
  const notification = payload.notification || {};
  const title = notification.title || data.title || 'CENTRO';
  const body = notification.body || data.body || '';
  self.registration.showNotification(title, {
    body: body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: data,
    tag: data.tag || 'centro-push'
  });
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    clients.matchAll({type: 'window', includeUncontrolled: true}).then(function(list) {
      for (const c of list) {
        if (c.url.indexOf(self.location.origin) >= 0 && 'focus' in c) {
          c.navigate(url);
          return c.focus();
        }
      }
      if (clients.openWindow) return clients.openWindow(url);
    })
  );
});
