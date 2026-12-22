// Zeko PDF telefon sürümünü yayınlanacak klasöre derler.
// Kullanım: node mobil/build.mjs            -> %LOCALAPPDATA%\ZekoPDF-dev\mobil-site
//           node mobil/build.mjs <hedef>
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MOBIL = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.dirname(MOBIL);
const DEVROOT = path.join(process.env.LOCALAPPDATA, "ZekoPDF-dev");
const DEV = path.join(DEVROOT, "mobil-dev");
const SITE = path.resolve(process.argv[2] || path.join(DEVROOT, "mobil-site"));
const PY = path.join(DEVROOT, "venv", "Scripts", "python.exe");
const HELP = path.join(MOBIL, "tools", "build_helpers.py");

const WHEELS = {
  main: ["pymupdf-1.28.2-cp313-abi3-pyemscripten_2025_0_wasm32.whl", "fonttools-4.56.0-py3-none-any.whl",
         "openpyxl-3.1.5-py2.py3-none-any.whl", "et_xmlfile-2.0.0-py3-none-any.whl"],
  docx: ["numpy-2.2.5-cp313-cp313-pyemscripten_2025_0_wasm32.whl",
         "opencv_python-4.11.0.86-cp313-cp313-pyemscripten_2025_0_wasm32.whl",
         "lxml-6.0.2-cp313-cp313-pyemscripten_2025_0_wasm32.whl", "typing_extensions-4.16.0-py3-none-any.whl",
         "python_docx-1.2.0-py3-none-any.whl", "pdf2docx-0.5.13-py3-none-any.whl"],
};
const PYODIDE_FILES = ["pyodide.mjs", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];

const log = (...a) => console.log("•", ...a);

function rmContents(dir) {
  if (!fs.existsSync(dir)) return fs.mkdirSync(dir, { recursive: true });
  for (const e of fs.readdirSync(dir)) {
    if (e === ".git") continue;
    fs.rmSync(path.join(dir, e), { recursive: true, force: true });
  }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function py(...args) {
  execFileSync(PY, ["-X", "utf8", HELP, ...args], { stdio: "inherit", env: { ...process.env, ZEKO_PROJECT: PROJECT, PYTHONWARNINGS: "ignore" } });
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p).replaceAll("\\", "/"));
  }
  return out;
}

// ---------------------------------------------------------------- 1. temizle, kaynakları kopyala
log("hedef:", SITE);
rmContents(SITE);
copyDir(path.join(MOBIL, "web"), SITE);
fs.writeFileSync(path.join(SITE, ".nojekyll"), "");

// ---------------------------------------------------------------- 2. Python kodu
fs.mkdirSync(path.join(SITE, "py"), { recursive: true });
py("pyzip", PROJECT, path.join(SITE, "py", "zeko.zip"));

// ---------------------------------------------------------------- 3. Pyodide ve tekerlekler
const pyoDst = path.join(SITE, "vendor", "pyodide");
fs.mkdirSync(pyoDst, { recursive: true });
for (const f of PYODIDE_FILES) fs.copyFileSync(path.join(DEV, "node_modules", "pyodide", f), path.join(pyoDst, f));
const whDst = path.join(SITE, "vendor", "wheels");
fs.mkdirSync(whDst, { recursive: true });
const cache = path.join(DEV, "cache");
fs.mkdirSync(cache, { recursive: true });
for (const w of [...WHEELS.main, ...WHEELS.docx]) {
  const src = path.join(DEV, "wheels", w);
  if (w.startsWith("pymupdf-")) {
    const packed = path.join(cache, w);
    if (!fs.existsSync(packed) || fs.statSync(packed).mtimeMs < fs.statSync(src).mtimeMs ||
        fs.statSync(packed).mtimeMs < fs.statSync(HELP).mtimeMs) {
      py("wheel", src, packed);
    }
    fs.copyFileSync(packed, path.join(whDst, w));
  } else {
    fs.copyFileSync(src, path.join(whDst, w));
  }
}

// ---------------------------------------------------------------- 4. yazı tipleri
const fontDst = path.join(SITE, "fonts");
fs.mkdirSync(fontDst, { recursive: true });
const fontSrc = path.join(DEV, "vendor", "fonts-src");
const libDir = path.join(fontSrc, "liberation-fonts-ttf-2.1.5");
const FONT_FILES = [];
for (const f of fs.readdirSync(libDir).filter((f) => f.endsWith(".ttf"))) {
  fs.copyFileSync(path.join(libDir, f), path.join(fontDst, f));
  FONT_FILES.push(f);
}
for (const f of fs.readdirSync(fontSrc).filter((f) => /^(Carlito|Caladea)-.*\.ttf$/.test(f))) {
  fs.copyFileSync(path.join(fontSrc, f), path.join(fontDst, f));
  FONT_FILES.push(f);
}
FONT_FILES.sort();
py("fontindex", fontDst, path.join(fontDst, "index.json"));
FONT_FILES.push("index.json");
fs.copyFileSync(path.join(fontSrc, "DancingScript.ttf"), path.join(fontDst, "DancingScript.ttf"));

// ---------------------------------------------------------------- 5. ikonlar
py("icons", path.join(PROJECT, "zekopdf", "resources", "logo_kaynak.png"), path.join(SITE, "icons"));

// ---------------------------------------------------------------- 6. OCR (tesseract.js) — isteğe bağlı indirme
const tessSrc = path.join(DEV, "vendor", "tesseract");
if (fs.existsSync(tessSrc)) copyDir(tessSrc, path.join(SITE, "vendor", "tesseract"));
const tessdataSrc = path.join(DEV, "vendor", "tessdata");
if (fs.existsSync(tessdataSrc)) copyDir(tessdataSrc, path.join(SITE, "vendor", "tessdata"));

// ---------------------------------------------------------------- 7. lisanslar
const licDst = path.join(SITE, "LICENSES");
fs.mkdirSync(licDst, { recursive: true });
fs.copyFileSync(path.join(PROJECT, "LISANSLAR.txt"), path.join(licDst, "LISANSLAR-masaustu.txt"));
fs.copyFileSync(path.join(libDir, "LICENSE"), path.join(licDst, "Liberation-fonts-OFL.txt"));
for (const f of ["OFL-Carlito.txt", "OFL-Caladea.txt", "OFL-DancingScript.txt"]) {
  if (fs.existsSync(path.join(fontSrc, f))) fs.copyFileSync(path.join(fontSrc, f), path.join(licDst, f));
}
if (fs.existsSync(path.join(MOBIL, "LICENSES"))) copyDir(path.join(MOBIL, "LICENSES"), licDst);

// ---------------------------------------------------------------- 7b. depo dosyaları ve derleme kaynakları (AGPL)
for (const f of ["README.md", "LICENSE"]) fs.copyFileSync(path.join(MOBIL, "repo", f), path.join(SITE, f));
const src = path.join(SITE, "kaynak");
fs.mkdirSync(path.join(src, "tools"), { recursive: true });
fs.copyFileSync(path.join(MOBIL, "build.mjs"), path.join(src, "build.mjs"));
fs.copyFileSync(path.join(MOBIL, "version.json"), path.join(src, "version.json"));
fs.copyFileSync(path.join(MOBIL, "tools", "build_helpers.py"), path.join(src, "tools", "build_helpers.py"));
fs.copyFileSync(path.join(MOBIL, "README.md"), path.join(src, "README.md"));
copyDir(path.join(MOBIL, "py"), path.join(src, "py"));
for (const d of ["__pycache__"]) fs.rmSync(path.join(src, "py", d), { recursive: true, force: true });

// ---------------------------------------------------------------- 8. sürüm kimliği, önbellek listesi
const all = walk(SITE).filter((f) => !["js/build-info.js", "sw.js"].includes(f)).sort();
const h = createHash("sha1");
for (const f of all) {
  h.update(f);
  h.update(fs.readFileSync(path.join(SITE, f)));
}
const BUILD = h.digest("hex").slice(0, 10);
const VERSION = JSON.parse(fs.readFileSync(path.join(MOBIL, "version.json"), "utf8")).version;
fs.writeFileSync(path.join(SITE, "js", "build-info.js"),
  `// derleme sırasında üretilir (mobil/build.mjs)\n` +
  `export const BUILD = ${JSON.stringify(BUILD)};\nexport const VERSION = ${JSON.stringify(VERSION)};\n` +
  `export const WHEELS = ${JSON.stringify(WHEELS)};\nexport const FONT_FILES = ${JSON.stringify(FONT_FILES)};\n`);

// Önbellek listeleri: uygulama dosyaları (sürüme bağlı) ve kurulumda indirilecek motor dosyaları.
// Büyük motor dosyaları ayrı önbellekte durur; yalnızca içerikleri değişince yeniden indirilir.
const isVendor = (f) => f.startsWith("vendor/") || (f.startsWith("fonts/") && !f.endsWith("index.json"));
const vh = createHash("sha1");
for (const f of all.filter(isVendor)) {
  vh.update(f);
  vh.update(fs.readFileSync(path.join(SITE, f)));
}
const VENDOR_HASH = vh.digest("hex").slice(0, 10);
const notApp = (f) => f.startsWith("LICENSES/") || f.startsWith("icons/splash-") || f.startsWith("kaynak/") ||
  [".nojekyll", "README.md", "LICENSE"].includes(f);
const appFiles = ["./", ...all.filter((f) => !isVendor(f) && !notApp(f)), "js/build-info.js", "sw.js"]
  .filter((f) => f !== "sw.js");
const coreVendor = [...PYODIDE_FILES.map((f) => `vendor/pyodide/${f}`), ...WHEELS.main.map((w) => `vendor/wheels/${w}`)];
let sw = fs.readFileSync(path.join(SITE, "sw.js"), "utf8");
sw = sw.replace("__BUILD__", BUILD).replace("__VENDOR__", VENDOR_HASH)
  .replace("[/*__APP__*/]", JSON.stringify(appFiles)).replace("[/*__CORE__*/]", JSON.stringify(coreVendor));
fs.writeFileSync(path.join(SITE, "sw.js"), sw);
for (const f of ["index.html"]) {
  const p = path.join(SITE, f);
  fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll("__BUILD__", BUILD).replaceAll("__VERSION__", VERSION));
}
const precache = [...appFiles.filter((f) => f !== "./"), ...coreVendor];

let total = 0;
for (const f of walk(SITE)) total += fs.statSync(path.join(SITE, f)).size;
const pre = precache.filter((f) => f !== "./").reduce((s, f) => s + fs.statSync(path.join(SITE, f)).size, 0);
log(`sürüm ${VERSION} (${BUILD}) — toplam ${(total / 1e6).toFixed(1)} MB, ilk kurulumda ${(pre / 1e6).toFixed(1)} MB`);
