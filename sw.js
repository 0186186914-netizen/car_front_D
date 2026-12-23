// 오프라인: 앱 파일과 three.js를 설치할 때 모두 휴대폰에 저장 (AI 모델 없음)
const CACHE = 'fwarn2-v1';
const CORE = ['./', 'index.html', 'engine.js', 'view3d_gl.js', 'lib/three.module.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil((async () => { for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k); await self.clients.claim(); })()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => { if (res.ok) caches.open(CACHE).then(c => c.put(e.request, res.clone())); return res; }).catch(() => e.request.mode === 'navigate' ? caches.match('index.html') : Promise.reject())));
});
