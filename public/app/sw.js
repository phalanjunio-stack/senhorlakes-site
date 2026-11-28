/* CifraPalco web — guarda o app no aparelho para abrir sem internet.
   Com internet: busca sempre a versão mais nova (e guarda). Sem internet: usa a guardada.
   As músicas ficam no próprio aparelho (localStorage); a nuvem (/api) nunca passa por aqui. */
const CACHE = 'cifrapalco-web-736251db5de3';

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./","./app.js","./apple-touch-icon.png","./chord-diagrams.js","./data.js","./design.css","./fonts.css","./icone-192.png","./icone-512.png","./icone-maskable.png","./index.html","./manifest.webmanifest","./qrcode.js","./splash.css","./sr-lakes-adesivo.png","./sr-lakes-banda.jpg","./sr-lakes-icon.png","./sr-lakes-logo.png","./sr-lakes-marca.png","./sr-lakes.css","./styles.css","./web-app.js","./fonts/fredoka-latin-2.woff2","./fonts/fredoka-latin-4.woff2","./fonts/fredoka-latin-6.woff2","./fonts/fredoka-latin-ext-1.woff2","./fonts/fredoka-latin-ext-3.woff2","./fonts/fredoka-latin-ext-5.woff2","./fonts/nunito-latin-2.woff2","./fonts/nunito-latin-4.woff2","./fonts/nunito-latin-6.woff2","./fonts/nunito-latin-8.woff2","./fonts/nunito-latin-ext-1.woff2","./fonts/nunito-latin-ext-3.woff2","./fonts/nunito-latin-ext-5.woff2","./fonts/nunito-latin-ext-7.woff2","./fonts/quicksand-latin-2.woff2","./fonts/quicksand-latin-4.woff2","./fonts/quicksand-latin-ext-1.woff2","./fonts/quicksand-latin-ext-3.woff2","./fonts/rubik-latin-2.woff2","./fonts/rubik-latin-4.woff2","./fonts/rubik-latin-6.woff2","./fonts/rubik-latin-8.woff2","./fonts/rubik-latin-ext-1.woff2","./fonts/rubik-latin-ext-3.woff2","./fonts/rubik-latin-ext-5.woff2","./fonts/rubik-latin-ext-7.woff2"])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((nomes) => Promise.all(nomes.filter((n) => n.startsWith('cifrapalco-web-') && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(
    fetch(e.request)
      .then((resp) => {
        if (resp.ok) {
          const copia = resp.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copia));
        }
        return resp;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))),
  );
});
