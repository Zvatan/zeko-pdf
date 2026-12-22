// Metin tanıma (OCR): sayfa resmi PDF motorunda çizilir, tesseract.js ile tanınır, sonuç görünmez metin
// katmanı olarak belgeye yazılır. Tüm sayfalar tek geri alma adımıdır; iptal edilirse belge değişmez.
// Masaüstü sürüm MuPDF'in içindeki Tesseract'ı kullanır; tarayıcı derlemesinde o yok, aynı motorun
// JavaScript sürümü (tesseract.js, Apache-2.0) ve aynı dil dosyaları kullanılır.
import { engine } from "./engine.js";

const ROOT = new URL("../", import.meta.url);
const url = (p) => new URL(p, ROOT).href;

let modP = null;
function tesseractModule() {
  modP ||= import(url("vendor/tesseract/tesseract.esm.min.js")).catch((e) => { modP = null; throw e; });
  return modP;
}

async function simdSupported() {
  try {
    // v128 kullanan en küçük modül
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch {
    return false;
  }
}

/** Dil verisi boyutu (MB, gzip) — kullanıcıya önceden söylenir. */
export const OCR_SIZES = { fast: { tur: 2.0, eng: 2.0 }, best: { tur: 4.8, eng: 12.8 }, core: 4.0 };

export function ocrDownloadMB(lang, quality) {
  return OCR_SIZES.core + lang.split("+").reduce((s, l) => s + (OCR_SIZES[quality][l] || 0), 0);
}

let workerP = null;
let workerKey = "";

async function getWorker(lang, quality, onStatus) {
  const key = `${lang}|${quality}`;
  if (workerP && workerKey === key) return workerP;
  if (workerP) {
    try { (await workerP).terminate(); } catch {}
  }
  workerKey = key;
  workerP = (async () => {
    const T = await tesseractModule();
    const createWorker = T.createWorker || T.default?.createWorker;
    const core = (await simdSupported()) ? "tesseract-core-simd-lstm.wasm.js" : "tesseract-core-lstm.wasm.js";
    return createWorker(lang, 1, {
      workerPath: url("vendor/tesseract/worker.min.js"),
      corePath: url(`vendor/tesseract/${core}`),
      langPath: url(`vendor/tessdata/${quality}`),
      gzip: true,
      cacheMethod: "none",
      workerBlobURL: false,
      logger: (m) => onStatus?.(m),
    });
  })().catch((e) => {
    workerP = null;
    throw e;
  });
  return workerP;
}

export async function terminateOcr() {
  if (workerP) {
    try { (await workerP).terminate(); } catch {}
    workerP = null;
  }
}

/** Tesseract sonucunu satır listesine çevirir (bbox resim pikseli). */
function linesOf(data) {
  const out = [];
  for (const b of data.blocks || []) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        const words = (l.words || []).filter((w) => w.text && w.text.trim() && w.confidence > 10)
          .map((w) => ({ text: w.text, bbox: [w.bbox.x0, w.bbox.y0, w.bbox.x1, w.bbox.y1] }));
        if (!words.length) continue;
        const bl = l.baseline && l.baseline.has_baseline !== false && Number.isFinite(l.baseline.y0)
          ? [l.baseline.x0, l.baseline.y0, l.baseline.x1, l.baseline.y1] : null;
        out.push({ bbox: [l.bbox.x0, l.bbox.y0, l.bbox.x1, l.bbox.y1], baseline: bl, words });
      }
    }
  }
  return out;
}

/**
 * pages sayfalarında OCR. onProgress(yapılan, toplam, mesaj). signal: AbortSignal.
 * Dönüş: {pages: tanınan sayfa, skipped: atlanan}
 */
export async function runOcr({ pages, lang = "tur+eng", quality = "fast", dpi = 300, skipText = true, onProgress, signal }) {
  let done = 0;
  let skipped = 0;
  onProgress?.(0, pages.length, "Metin tanıma hazırlanıyor (ilk kullanımda dosyalar indirilir)…");
  const worker = await getWorker(lang, quality, (m) => {
    if (m.status && /load|initializ/.test(m.status)) onProgress?.(0, pages.length, "Metin tanıma hazırlanıyor…");
  });
  await engine.call("ocr_begin");
  try {
    for (let k = 0; k < pages.length; k++) {
      if (signal?.aborted) throw new DOMException("İptal", "AbortError");
      const pno = pages[k];
      onProgress?.(k, pages.length, `Sayfa ${pno + 1} tanınıyor`);
      const img = await engine.call("ocr_page_image", { pno, dpi, skip_text: skipText });
      if (img.skip) {
        skipped++;
        continue;
      }
      const blob = new Blob([img.png], { type: "image/png" });
      const res = await worker.recognize(blob, {}, { blocks: true, text: false });
      if (signal?.aborted) throw new DOMException("İptal", "AbortError");
      const lines = linesOf(res.data);
      if (lines.length) {
        await engine.call("ocr_apply_page", { pno, scale: img.scale, lines });
        done++;
      }
    }
    onProgress?.(pages.length, pages.length, "Belgeye uygulanıyor");
    await engine.call("tx_end", { commit: true });
    return { pages: done, skipped };
  } catch (e) {
    await engine.call("tx_end", { commit: false }).catch(() => {});
    throw e;
  }
}
