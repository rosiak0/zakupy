// Trzyma aplikację w pamięci telefonu: start z ikony nie czeka na sieć i działa bez internetu.
// Dane listy idą osobno przez zakupy-api i tędy nie przechodzą.
const CACHE = 'zakupy-v1';
const SHELL = ['./', 'manifest.webmanifest', 'icon-192.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
    e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
    e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('zakupy-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// Pobiera stronę w tle; gdy się zmieniła, zapisuje ją i daje znać otwartej aplikacji
async function refresh(cache, cached) {
    const res = await fetch('./', { cache: 'no-cache' });
    if (!res.ok) return res;
    const [now, before] = await Promise.all([res.clone().text(), cached ? cached.text() : null]);
    // Strona logowania sieci Wi-Fi albo urwana odpowiedź nie może zastąpić aplikacji
    if (!now.includes('id="globalSearchInput"') || !now.trimEnd().endsWith('</html>')) return res;
    if (now !== before) {
        await cache.put('./', res.clone());
        if (before !== null) (await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })).forEach(c => c.postMessage('new-version'));
    }
    return res;
}

self.addEventListener('fetch', e => {
    const url = new URL(e.request.url), scope = new URL(self.registration.scope);
    if (e.request.method !== 'GET' || url.origin !== scope.origin) return;
    if (e.request.mode === 'navigate') {
        if (url.pathname !== scope.pathname && url.pathname !== scope.pathname + 'index.html') return;
        const work = caches.open(CACHE).then(async cache => {
            const cached = await cache.match('./');
            return { cached, fresh: refresh(cache, cached && cached.clone()) };
        });
        e.waitUntil(work.then(w => w.fresh).catch(() => {}));
        e.respondWith(work.then(w => w.cached || w.fresh));
        return;
    }
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
