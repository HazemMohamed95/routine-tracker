// Offline shell + reminders.
// App files are cached; data comes from Supabase (and the app's own local copy).
const VERSION = 'v6';
const CACHE = 'routine-' + VERSION;
const FN = 'https://szlqtfoereknmjcraywm.supabase.co/functions/v1/notify';
const SHELL = ['./', 'index.html', 'supabase.js', 'adhan.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/apple-touch-icon.png', 'icons/badge-96.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never cache API calls
  // network first so updates arrive; fall back to cache offline
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); return r; })
    .catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});

// The app asks which version is running (shown on the Reminders tab).
self.addEventListener('message', e => { if (e.data === 'version' && e.source) e.source.postMessage({ type: 'version', v: VERSION }); });

// A reminder arrives from the server.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'Routine', body: e.data ? e.data.text() : '' }; }
  const opts = {
    body: d.body || '',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    icon: 'icons/icon-192.png',
    badge: 'icons/badge-96.png',
    data: d,
  };
  if (d.kind === 'item' && d.sig) opts.actions = [{ action: 'done', title: 'Done' }, { action: 'open', title: 'Open' }];
  e.waitUntil(self.registration.showNotification(d.title || 'Routine', opts));
});

const tellApps = msg => self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => cs.forEach(c => c.postMessage(msg)));

self.addEventListener('notificationclick', e => {
  const d = e.notification.data || {};
  e.notification.close();
  if (e.action === 'done' && d.sig) {
    // Tick the task without opening the app. The request is signed by the server, so it can only tick this one task.
    e.waitUntil(
      fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'mark', date: d.date, id: d.id, sig: d.sig }) })
        .then(r => r.ok ? tellApps({ type: 'refresh' }) : self.registration.showNotification('Could not tick it off', { body: 'Open the app to tick it there.', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png' }))
        .catch(() => self.registration.showNotification('No connection', { body: 'Open the app to tick it off; it syncs when you are back online.', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png' }))
    );
    return;
  }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) { if ('focus' in c) { c.postMessage({ type: 'refresh' }); return c.focus(); } }
    return self.clients.openWindow('./');
  }));
});
