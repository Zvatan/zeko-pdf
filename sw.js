// Çevrimdışı çalışma: uygulama dosyaları sürüme bağlı önbellekte, büyük motor dosyaları ayrı ve kalıcı
// önbellekte tutulur (uygulama güncellendiğinde motor yeniden indirilmez). Derleme betiği yer tutucuları doldurur.
const BUILD = "2069d702fb";
const VENDOR = "aa3accc4cb";
const APP_FILES = ["./","css/app.css","fonts/index.json","icons/apple-touch-icon.png","icons/favicon.png","icons/icon-192.png","icons/icon-512.png","icons/icon-maskable-512.png","icons/logo.png","index.html","js/app.js","js/convert.js","js/docview.js","js/editor.js","js/engine-worker.js","js/engine.js","js/extras.js","js/forms.js","js/home.js","js/icons.js","js/images.js","js/ocr.js","js/pages.js","js/scan/core/detect.js","js/scan/core/filters.js","js/scan/core/geometry.js","js/scan/core/imageops.js","js/scan/core/pdf.js","js/scan/core/session.js","js/scan/crop-view.js","js/scan/drafts.js","js/scan/image-io.js","js/scan/reorder.js","js/scan/scan-engine.js","js/scan/scanner.js","js/scan/worker.js","js/search.js","js/share.js","js/signature.js","js/store.js","js/tools.js","js/ui.js","js/viewer.js","manifest.webmanifest","py/zeko.zip","js/build-info.js"];
const CORE_VENDOR = ["vendor/pyodide/pyodide.mjs","vendor/pyodide/pyodide.asm.js","vendor/pyodide/pyodide.asm.wasm","vendor/pyodide/python_stdlib.zip","vendor/pyodide/pyodide-lock.json","vendor/wheels/pymupdf-1.28.2-cp313-abi3-pyemscripten_2025_0_wasm32.whl","vendor/wheels/fonttools-4.56.0-py3-none-any.whl","vendor/wheels/openpyxl-3.1.5-py2.py3-none-any.whl","vendor/wheels/et_xmlfile-2.0.0-py3-none-any.whl"];
const APP_CACHE = `zeko-app-${BUILD}`;
const VENDOR_CACHE = `zeko-vendor-${VENDOR}`;

const scope = new URL(self.registration.scope);
const abs = (p) => new URL(p, scope).href;
void CORE_VENDOR;
const isVendor = (path) => path.startsWith("vendor/") || (path.startsWith("fonts/") && !path.endsWith("index.json"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Önbellek işlemleri bazı tarayıcılarda (özellikle Safari) nadiren yanıt vermeyebiliyor; sayfa "yükleniyor"da asılı
// kalmasın diye önbellekten okuma süreyle sınırlıdır. Süre dolarsa ya da kayıt yoksa dosya ağdan alınır.
function fromCache(name, url, ms) {
  return Promise.race([caches.open(name).then((c) => c.match(url)), sleep(ms).then(() => undefined)]).catch(() => undefined);
}

async function addMissing(cache, urls) {
  for (let k = 0; k < urls.length; k += 6) {
    await Promise.all(urls.slice(k, k + 6).map(async (u) => {
      if (await cache.match(u)) return;
      const r = await fetch(u, { cache: "no-cache" });
      if (!r.ok) throw new Error(`${u}: ${r.status}`);
      await cache.put(u, r);
    }));
  }
}

// Kurulumda yalnızca küçük uygulama dosyaları indirilir. Büyük motor dosyaları (CORE_VENDOR) sayfa bu
// service worker'ın denetimine girdikten sonra motor açılırken bir kez indirilip önbelleğe yazılır
// (ilk açılışta aynı dosyaların iki kez inmemesi için).
self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    await addMissing(await caches.open(APP_CACHE), APP_FILES.map(abs));
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    // Eski sürüm önbelleklerini silmek yalnızca temizliktir; takılırsa etkinleşmeyi (ve sayfa açılışını) bekletmez,
    // kalanlar bir sonraki etkinleşmede silinir. Aynı adresteki (zvatan.github.io) başka uygulamaların önbellekleri
    // (ör. Zeko Tara "zeko-tara-…", zekofoto "zeko-foto-…") ortak depoda durur: yalnızca kendi önbelleklerimiz silinir.
    const ours = (k) => k.startsWith("zeko-app-") || k.startsWith("zeko-vendor-");
    const cleanup = (async () => {
      for (const k of await caches.keys()) {
        if (ours(k) && k !== APP_CACHE && k !== VENDOR_CACHE) await caches.delete(k);
      }
    })().catch(() => {});
    await Promise.race([cleanup, sleep(3000)]);
    await self.clients.claim();
  })());
});

self.addEventListener("message", (e) => {
  if (e.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (u.origin !== scope.origin || !u.href.startsWith(scope.href)) return;
  const path = u.pathname.slice(scope.pathname.length);
  const key = abs(path || "./");
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      const hit = (await fromCache(APP_CACHE, abs("./"), 2500)) || (await fromCache(APP_CACHE, abs("index.html"), 1000));
      if (hit) return hit;
      try {
        return await fetch(req);
      } catch (err) {
        const any = await Promise.race([caches.match(abs("./")), sleep(2500)]).catch(() => undefined);
        if (any) return any;
        throw err;
      }
    })());
    return;
  }
  e.respondWith((async () => {
    const vendor = isVendor(path);
    const name = vendor ? VENDOR_CACHE : APP_CACHE;
    const hit = await fromCache(name, key, vendor ? 8000 : 2500);
    if (hit) return hit;
    try {
      const r = await fetch(req);
      if (r.ok && (vendor || APP_FILES.includes(path))) {
        // yanıt hemen sayfaya verilir; önbelleğe yazma arka planda sürer (büyük motor dosyaları beklemesin)
        const copy = r.clone();
        e.waitUntil(caches.open(name).then((c) => c.put(key, copy)).catch(() => {}));
      }
      return r;
    } catch (err) {
      const any = await Promise.race([caches.match(key), sleep(2500)]).catch(() => undefined);
      if (any) return any;
      throw err;
    }
  })());
});
