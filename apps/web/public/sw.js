const CACHE = 'beamdrop-shell-v1';
const BASE_PATH = new URL(self.registration.scope).pathname.replace(/\/$/, '');
self.addEventListener('install', event => { self.skipWaiting(); });
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.pathname.startsWith(`${BASE_PATH}/share-target`)) {
    event.respondWith((async () => {
      const form = await event.request.formData();
      const files = form.getAll('files').filter(item => item instanceof File && item.size > 0);
      const title = form.get('title'); const text = form.get('text'); const sharedUrl = form.get('url');
      if (files.length) {
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open('beamdrop-share', 1);
          request.onupgradeneeded = () => request.result.createObjectStore('shared', { keyPath: 'id', autoIncrement: true });
          request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        });
        await new Promise((resolve, reject) => {
          const tx = db.transaction('shared', 'readwrite'); const store = tx.objectStore('shared');
          files.forEach(file => store.add({ file })); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
        });
      }
      const params = new URLSearchParams();
      if (typeof title === 'string' && title) params.set('sharedTitle', title);
      if (typeof text === 'string' && text) params.set('sharedText', text);
      if (typeof sharedUrl === 'string' && sharedUrl) params.set('sharedUrl', sharedUrl);
      return Response.redirect(`${BASE_PATH}/${params.size ? '?' + params.toString() : ''}`, 303);
    })());
  }
});
