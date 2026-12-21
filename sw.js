const CACHE = 'earnandsave-v4';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Stale-while-revalidate for same-origin GETs: works offline, updates in background.
self.addEventListener('fetch', e => {
  const req = e.request;
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin || u.pathname.endsWith('version.json')) return; // version.json always comes from the network
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => {
    const net = fetch(req, { cache: 'no-cache' }).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => hit || caches.match('./index.html'));
    return hit || net;
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('./#/home');
  }));
});

/* Background reminders: the app mirrors its schedule into IndexedDB ("queue"); fire what is due. */
const idb = () => new Promise((res, rej) => { const r = indexedDB.open('earnandsave', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const kvGet = (db, k) => new Promise(res => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => res(undefined); });
const kvSet = (db, k, v) => new Promise(res => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; });
async function fireDue() {
  const db = await idb(), queue = (await kvGet(db, 'queue')) || [], sent = (await kvGet(db, 'sent')) || {}, now = Date.now();
  let changed = false;
  for (const i of queue) {
    if (i.at > now || sent[i.key]) continue;
    sent[i.key] = now; changed = true;
    if (now - i.at < 2 * 864e5) await self.registration.showNotification(i.title, { body: i.body, tag: i.key, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' });
  }
  if (changed) await kvSet(db, 'sent', sent);
}
self.addEventListener('periodicsync', e => { if (e.tag === 'eas-check') e.waitUntil(fireDue()); });
