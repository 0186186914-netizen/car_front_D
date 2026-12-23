// 오프라인 사용: 앱 파일·라이브러리·AI 모델을 설치할 때 모두 휴대폰에 저장
const CACHE = 'fwarn-v6';
const MODEL_URL = 'https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/model.json';
const CORE = ['./', 'index.html', 'manifest.json', 'icon-192.png', 'icon-512.png', 'lib/tf.min.js', 'lib/coco-ssd.min.js', 'view3d.js'];

async function cacheModel(c) {
  const res = await fetch(MODEL_URL, { cache: 'reload' });
  if (!res.ok) throw new Error('model.json ' + res.status);
  await c.put(MODEL_URL, res.clone());
  const j = await res.json(), base = MODEL_URL.replace(/[^/]*$/, '');
  const files = j.weightsManifest.flatMap(g => g.paths.map(p => base + p));
  await c.addAll(files);                       // 모델 가중치 파일들
}
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(CORE);
    try { await cacheModel(c); } catch (err) { /* 인터넷이 약하면 첫 실행 때 다시 저장 */ }
    self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
    const c = await caches.open(CACHE);
    if (!(await c.match(MODEL_URL))) { try { await cacheModel(c); } catch (err) {} }
    (await self.clients.matchAll()).forEach(cl => cl.postMessage('cached'));
  })());
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith((async () => {
    const hit = await caches.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(e.request);
      if (res && res.ok) { const c = await caches.open(CACHE); c.put(e.request, res.clone()); }
      return res;
    } catch (err) {
      if (e.request.mode === 'navigate') return caches.match('index.html');
      throw err;
    }
  })());
});
