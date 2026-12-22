// PDF motoru: Pyodide + PyMuPDF + Zeko çekirdeği (Web Worker, ES modülü).
// "main" kipinde açık belgeyi tutar (zeko_mobile.api); "job" kipinde tek bir uzun işi çalıştırır
// (zeko_mobile.jobs) ve iş bitince ana iş parçacığı tarafından kapatılır.
import { loadPyodide } from "../vendor/pyodide/pyodide.mjs";
import { BUILD, WHEELS, FONT_FILES } from "./build-info.js";

const ROOT = new URL("../", import.meta.url);
const url = (p) => new URL(p, ROOT).href;

let py = null;
let api = null;
let current = 0;

function post(msg, transfer = []) {
  self.postMessage(msg, transfer);
}

// Python'a gidecek değerlerde null -> undefined (toPy null'ı None yerine jsnull yapar)
function clean(v) {
  if (v === null) return undefined;
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === "object" && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer)) {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = clean(x);
    return out;
  }
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return v;
}

function transfers(v, out = []) {
  if (!v || typeof v !== "object") return out;
  if (ArrayBuffer.isView(v)) {
    if (!out.includes(v.buffer)) out.push(v.buffer);
    return out;
  }
  for (const x of Array.isArray(v) ? v : Object.values(v)) transfers(x, out);
  return out;
}

async function fetchBytes(path) {
  const r = await fetch(url(path));
  if (!r.ok) throw new Error(`${path} indirilemedi (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}

async function boot({ mode = "main", extra = [] }) {
  const t0 = performance.now();
  post({ event: "phase", phase: "runtime" });
  py = await loadPyodide({
    indexURL: url("vendor/pyodide/"),
    stdout: () => {},
    stderr: (s) => console.warn("[py]", s),
  });
  post({ event: "phase", phase: "engine" });
  const wheels = [...WHEELS.main, ...extra.flatMap((k) => WHEELS[k] || [])];
  await py.loadPackage(wheels.map((w) => url(`vendor/wheels/${w}`)), { messageCallback: () => {}, errorCallback: (e) => console.warn(e) });
  post({ event: "phase", phase: "code" });
  const zip = await fetchBytes(`py/zeko.zip?v=${BUILD}`);
  py.unpackArchive(zip, "zip", { extractDir: "/app" });
  const FS = py.FS;
  try { FS.mkdir("/fonts"); } catch {}
  // Yazı tipi dizini hemen, dosyaların kendisi ilk gerektiğinde (metin yazan işlemlerden önce) yüklenir
  FS.writeFile("/fonts/index.json", await fetchBytes(`fonts/index.json?v=${BUILD}`));
  for (const f of FONT_FILES) if (f !== "index.json") FS.writeFile(`/fonts/${f}`, new Uint8Array(0));
  py.runPython("import sys\nif '/app' not in sys.path: sys.path.insert(0, '/app')");
  api = py.pyimport(mode === "job" ? "zeko_mobile.jobs" : "zeko_mobile.api");
  api.PROGRESS = (done, total, msg) => post({ id: current, progress: { done, total, msg } });
  return { ms: Math.round(performance.now() - t0) };
}

// Metin yazan işlemler: yazı tipi dosyaları önce yüklenir
const NEEDS_FONTS = new Set(["edit_commit", "text_insert", "page_numbers", "watermark", "ocr_apply_page", "replace_one",
  "replace_all_pages"]);
let fontsP = null;
function loadFonts() {
  fontsP ||= Promise.all(FONT_FILES.filter((f) => f !== "index.json").map(async (f) => {
    py.FS.writeFile(`/fonts/${f}`, await fetchBytes(`fonts/${f}`));
  })).catch((e) => {
    fontsP = null;
    throw new Error(`Yazı tipleri indirilemedi (${e.message}). İnternet bağlantısını kontrol edin.`);
  });
  return fontsP;
}

function toJs(proxy) {
  try {
    return proxy.toJs({ dict_converter: Object.fromEntries, create_pyproxies: false });
  } finally {
    proxy.destroy();
  }
}

self.onmessage = async (e) => {
  const { id, method, args } = e.data;
  current = id;
  try {
    if (method === "__boot__") {
      post({ id, ok: true, result: await boot(args || {}) });
      return;
    }
    if (method === "__fonts__") {
      await loadFonts();
      post({ id, ok: true, result: true });
      return;
    }
    if (!api) throw new Error("Motor hazır değil.");
    if (NEEDS_FONTS.has(method)) await loadFonts();
    const pyArgs = py.toPy(clean(args || {}));
    let res;
    try {
      res = method.startsWith("job:")
        ? toJs(api.run(method.slice(4), pyArgs))
        : toJs(api.dispatch(method, pyArgs));
    } finally {
      pyArgs.destroy();
    }
    res.id = id;
    post(res, transfers(res));
  } catch (err) {
    post({ id, ok: false, kind: "bug", error: String(err && err.message ? err.message : err) });
  }
};
