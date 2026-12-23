// Belge tarama: kamera ya da Fotoğraflar → köşe algılama ve kırpma → görünüm (Sihirli, Renkli, Gri,
// Siyah-beyaz) → sayfalar → PDF. iPhone tarayıcısı Zeko Tara'nın Zeko PDF'e taşınmış halidir.
// - Görüntü işleme scan/core altında, ayrı bir Web Worker'da yapılır (scan-engine.js). PDF motoru yalnızca
//   sonda, oluşan PDF'i açarken ya da belgeye eklerken kullanılır.
// - Sayfalar PDF oluşturulana kadar taslak olarak telefonda saklanır (drafts.js): iOS kamera açıkken
//   uygulamayı yeniden yüklese bile tarama kaybolmaz; "Belge tara" yarım kalan taramayla açılır.
// - PDF, sayfaların JPEG'leri yeniden sıkıştırılmadan gömülerek yazılır (core/pdf.js).
import * as store from "../store.js";
import { h, icon, iconBtn, menu, sheet, field, segmented, toast, confirmBox, errorBox, progress, pickFiles, IMAGE_ACCEPT } from "../ui.js";
import { isImageFile } from "../images.js";
import { ScanEngine } from "./scan-engine.js";
import * as drafts from "./drafts.js";
import { CropView } from "./crop-view.js";
import { fileToCanvas, scaledCanvas, rgbaToCanvas, canvasToBlob, releaseCanvas } from "./image-io.js";
import { enableReorder } from "./reorder.js";
import { FILTERS, DEFAULT_STRENGTH } from "./core/filters.js";
import { fullFrame, normalizeQuad } from "./core/geometry.js";
import { buildPdf } from "./core/pdf.js";

const DRAFT_NEW = "yeni";      // ana ekrandan: yeni PDF
const DRAFT_INSERT = "ekle";   // Sayfalar > Ekle: açık belgeye eklenecek sayfalar
let active = null;             // açık tarama ekranı (aynı anda bir tane)

export const scanner = {
  /** Ana ekrandaki "Belge tara": yeni PDF. Yarım kalan tarama varsa onunla açılır. */
  async start(app) {
    if (active) return;
    const doc = await drafts.getDoc(DRAFT_NEW).catch(() => null);
    if (doc?.pageIds?.length && (await new ScanScreen(app, { mode: "new" }).openDraft())) {
      toast(`Yarım kalan tarama açıldı (${doc.pageIds.length} sayfa).`);
      return;
    }
    chooseSource("Belge tara", (files) => openWithFiles(app, { mode: "new" }, files));
  },

  /** Sayfalar > Ekle > Belge tara: taranan sayfalar açık belgede `at` konumuna eklenir. */
  async insert(app, ds, at, onDone) {
    if (active) return;
    const opts = { mode: "insert", ds, at, onDone };
    const doc = await drafts.getDoc(DRAFT_INSERT).catch(() => null);
    if (doc?.pageIds?.length && (await new ScanScreen(app, opts).openDraft())) {
      toast(`Önceki taramadan ${doc.pageIds.length} sayfa duruyor.`);
      return;
    }
    chooseSource("Belge tara", (files) => openWithFiles(app, opts, files));
  },

  /** Açık tarama ekranı (testler için). */
  get active() {
    return active;
  },
};

// iOS dosya seçiciyi yalnızca dokunma olayının içinde açar: seçim, menü öğesinin onClick'inde hemen yapılır.
function pickPhotos(kind, onFiles) {
  const opts = kind === "camera" ? { capture: "environment" } : { multiple: true };
  pickFiles({ accept: IMAGE_ACCEPT, ...opts }).then((files) => {
    if (files.length) onFiles(files);
  });
}

function chooseSource(title, onFiles) {
  menu([
    { label: "Kamerayla çek", sub: "Belgeyi düz bir zemine koyup yukarıdan çekin", icon: "camera", value: "camera",
      onClick: () => pickPhotos("camera", onFiles) },
    { label: "Fotoğraflardan seç", sub: "Birden çok fotoğraf seçebilirsiniz", icon: "imageMultipleOutline", value: "gallery",
      onClick: () => pickPhotos("gallery", onFiles) },
  ], { title });
}

async function openWithFiles(app, opts, files) {
  files = files.filter(isImageFile);
  if (!files.length) return errorBox("Seçilen dosyalar resim değil.");
  if (active) return;
  const s = new ScanScreen(app, opts);
  try {
    await s.loadDraft();
  } catch (e) {
    console.error(e);
    s.close();
    return errorBox("Tarama başlatılamadı: telefonda depolama kullanılamıyor.");
  }
  await s.startSession(files);
}

// --- tercihler (son görünüm ve Sihirli yoğunluğu, yeni sayfaya uygulanır) -------------------------------
function lastFilter() {
  const v = store.getSettings().scanFilter;
  return FILTERS.some((f) => f.id === v) ? v : "magic";
}

function lastStrength() {
  const v = store.getSettings().scanStrength;
  return Number.isFinite(v) && v >= 0 && v <= 100 ? v : DEFAULT_STRENGTH;
}

function rememberFilter(id, strength) {
  const patch = { scanFilter: id };
  if (FILTERS.find((f) => f.id === id)?.adjustable) patch.scanStrength = strength;
  store.saveSettings(patch);
}

function defaultTitle() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `Tarama ${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}.${p(d.getMinutes())}`;
}

/** Kısa işlerde pencere yanıp sönmesin: ilerleme penceresi ancak 250 ms sonra görünür. */
function busy(title) {
  let p = null;
  const timer = setTimeout(() => { p = progress(title); }, 250);
  return {
    close() {
      clearTimeout(timer);
      p?.close();
      p = null;
    },
  };
}

function sameQuad(a, b) {
  return a && b && a.every((v, i) => Math.abs(v - b[i]) < 0.5);
}

class ScanScreen {
  constructor(app, { mode, ds = null, at = 0, onDone = null }) {
    active = this;
    this.app = app;
    this.mode = mode;
    this.ds = ds;
    this.at = at;
    this.onDone = onDone;
    this.draftId = mode === "insert" ? DRAFT_INSERT : DRAFT_NEW;
    this.engine = new ScanEngine();
    this.doc = null;               // taslak: { id, title, pageIds[] }
    this.pages = [];               // taslağın sayfa kayıtları
    this.session = null;           // süren çekim/düzenleme
    this.thumbs = new Map();       // sayfa kimliği -> nesne adresi
    this.previewToken = 0;
    this.previewRunning = false;
    this.previewAgain = false;
    this.views = { pages: this.buildPages(), crop: this.buildCrop(), filter: this.buildFilter() };
    this.el = h("div", { class: "screen scan rise" }, Object.values(this.views));
    app.root.append(this.el);
    this.cropView = new CropView(this.cropStage, { onInvalid: () => toast("Geçersiz seçim") });
    this.cropView.onChange((valid) => {
      this.applyBtn.disabled = !valid;
      this.updateCropToggle();
    });
    this.stopReorder = enableReorder(this.grid, {
      itemSelector: ".scan-tile",
      scroller: this.scroll,
      onTap: (tile) => this.openExistingPage(tile.dataset.id),
      onReorder: (ids) => this.reordered(ids),
    });
    this._back = { close: () => this.back() };
    app.pushLayer?.(this._back);
  }

  // ================================================================ ekranlar
  buildPages() {
    this.pagesTitle = h("small");
    this.grid = h("div", { class: "scan-grid" });
    this.hint = h("p", { class: "scan-hint hidden" }, "Sıralamak için sayfaya basılı tutup sürükleyin. Düzenlemek için dokunun.");
    this.scroll = h("div", { class: "scan-scroll" }, this.grid, this.hint);
    this.finishBtn = h("button", { class: "btn primary grow", onclick: () => this.finish() },
      icon(this.mode === "insert" ? "filePlusOutline" : "filePdfBox"), this.mode === "insert" ? "Belgeye ekle" : "PDF oluştur");
    const add = (kind, ic, label) => h("button", { class: "btn", "aria-label": label, title: label,
      onclick: () => pickPhotos(kind, (files) => this.startSession(files.filter(isImageFile))) }, icon(ic), h("span", { class: "plus" }, "+"));
    return h("div", { class: "scan-view" },
      h("div", { class: "bar" },
        iconBtn("chevronLeft", "Geri", () => this.leave()),
        h("div", { class: "title" }, this.mode === "insert" ? "Taranan sayfalar" : "Tarama", this.pagesTitle),
        iconBtn("deleteOutline", "Taramayı sil", () => this.discard())),
      this.scroll,
      h("div", { class: "bar bottom scan-dock" },
        add("camera", "camera", "Kamerayla sayfa ekle"), add("gallery", "imageMultipleOutline", "Fotoğraflardan sayfa ekle"), this.finishBtn));
  }

  buildCrop() {
    this.cropProgress = h("small");
    this.cropAllBtn = h("button", { class: "icon-btn hidden", onclick: () => this.addAllRemaining() }, "Tümünü ekle");
    this.cropStage = h("div", { class: "scan-stage crop-stage" });
    this.cropToggle = h("button", { class: "tool", onclick: () => this.toggleCrop() });
    this.applyBtn = h("button", { class: "btn primary", onclick: () => this.applyCrop() }, icon("check"), "Uygula");
    return h("div", { class: "scan-view" },
      h("div", { class: "bar" },
        h("button", { class: "icon-btn", onclick: () => this.cancelCrop() }, "Vazgeç"),
        h("div", { class: "title" }, "Köşeleri ayarla", this.cropProgress),
        this.cropAllBtn),
      this.cropStage,
      h("div", { class: "bar bottom scan-tools" }, this.cropToggle, h("div", { class: "grow" }), this.applyBtn));
  }

  buildFilter() {
    this.filterProgress = h("small");
    this.deleteBtn = iconBtn("deleteOutline", "Sayfayı sil", () => this.deletePage(), "danger hidden");
    this.preview = h("canvas", { class: "scan-preview", width: 1, height: 1, "aria-label": "Sayfa önizlemesi" });
    this.spinner = h("div", { class: "scan-spin hidden" }, h("i"));
    this.strengthInput = h("input", { type: "range", min: 0, max: 100, step: 1, "aria-label": "Sihirli efekt yoğunluğu",
      oninput: (e) => this.setStrength(+e.target.value),
      // bırakınca görünüm küçük resimleri de yeni yoğunluğa güncellenir
      onchange: () => { if (this.session?.page) this.renderThumbs(); } });
    this.strengthOut = h("output");
    this.strengthRow = h("div", { class: "scan-strength hidden" }, h("span", {}, "Yoğunluk"), this.strengthInput, this.strengthOut);
    this.chips = FILTERS.map((f) => h("button", { class: "scan-chip", role: "radio", dataset: { id: f.id }, onclick: () => this.selectFilter(f.id) },
      h("span", { class: "img" }, h("canvas", { width: 1, height: 1 })), h("span", {}, f.label)));
    this.saveBtn = h("button", { class: "btn primary", onclick: () => this.savePage() });
    return h("div", { class: "scan-view" },
      h("div", { class: "bar" },
        h("button", { class: "icon-btn", onclick: () => this.cancelFilter() }, "Vazgeç"),
        h("div", { class: "title" }, "Görünüm", this.filterProgress),
        this.deleteBtn),
      h("div", { class: "scan-stage preview-stage" }, this.preview, this.spinner),
      h("div", { class: "scan-panel" }, this.strengthRow, h("div", { class: "scan-filters", role: "radiogroup", "aria-label": "Görünüm" }, this.chips)),
      h("div", { class: "bar bottom scan-tools" },
        h("button", { class: "tool", onclick: () => this.showCrop() }, icon("crop"), "Kırp"),
        h("button", { class: "tool", onclick: () => this.rotate() }, icon("rotateRight"), "Döndür"),
        h("div", { class: "grow" }), this.saveBtn));
  }

  // Ekranlar visibility ile gizlenir (display:none değil): kırpma görünümü gizliyken de boyutunu ölçebilmeli.
  go(name) {
    for (const [k, v] of Object.entries(this.views)) {
      v.classList.toggle("on", k === name);
      v.inert = k !== name;
    }
    this.view = name;
  }

  /** Geri hareketi / Esc. */
  back() {
    if (this.view === "crop") this.cancelCrop();
    else if (this.view === "filter") this.cancelFilter();
    else this.leave();
  }

  close() {
    if (active !== this) return;
    active = null;
    this.releasePage();
    this.engine.dispose();
    this.cropView.destroy();
    this.stopReorder();
    for (const url of this.thumbs.values()) if (url) URL.revokeObjectURL(url);
    this.thumbs.clear();
    releaseCanvas(this.preview);
    this.el.remove();
    this.app.popLayer?.(this._back);
  }

  /** Sayfalar ekranından çıkış: taslak saklanır. */
  leave() {
    const n = this.doc?.pageIds?.length || 0;
    this.close();
    if (n) toast(`Tarama saklandı (${n} sayfa). “Belge tara” ile devam edebilirsiniz.`, 3200);
  }

  async discard() {
    const n = this.doc?.pageIds?.length || 0;
    if (n && !(await confirmBox(`Taranan ${n} sayfa silinsin mi?`, { ok: "Sil", danger: true }))) return;
    await drafts.deleteDoc(this.draftId).catch(() => {});
    this.close();
    if (n) toast("Tarama silindi.");
  }

  // ================================================================ taslak ve sayfalar ekranı
  async loadDraft() {
    this.doc = (await drafts.getDoc(this.draftId).catch(() => null)) || null;
    this.pages = this.doc ? await drafts.getPages(this.doc.pageIds) : [];
    if (this.doc && this.pages.length !== this.doc.pageIds.length) {
      // yarıda kalmış kayıt: kaydı olmayan sayfalar listeden çıkarılır
      const have = new Set(this.pages.map((p) => p.id));
      this.doc.pageIds = this.doc.pageIds.filter((id) => have.has(id));
      await drafts.saveDoc(this.doc).catch(() => {});
    }
  }

  /** Taslağı sayfalar ekranında gösterir. Sayfa kalmadıysa tarama kapanır. */
  async openDraft() {
    try {
      await this.loadDraft();
    } catch (e) {
      console.error(e);
      this.close();
      await errorBox("Taranan sayfalar okunamadı.");
      return false;
    }
    if (!this.doc?.pageIds.length) {
      await drafts.deleteDoc(this.draftId).catch(() => {});
      this.close();
      return false;
    }
    this.renderPages();
    this.go("pages");
    return true;
  }

  async thumbUrl(pageId) {
    if (this.thumbs.has(pageId)) return this.thumbs.get(pageId);
    const blob = await drafts.getBlob(`${pageId}:thumb`).catch(() => null);
    const url = blob ? URL.createObjectURL(blob) : "";
    this.thumbs.set(pageId, url);
    return url;
  }

  dropThumb(pageId) {
    const url = this.thumbs.get(pageId);
    if (url) URL.revokeObjectURL(url);
    this.thumbs.delete(pageId);
  }

  renderPages() {
    const ids = this.doc?.pageIds || [];
    this.grid.replaceChildren(...ids.map((id, i) => {
      const img = h("img", { alt: "", draggable: "false" });
      this.thumbUrl(id).then((u) => { if (u) img.src = u; });
      return h("button", { class: "scan-tile", dataset: { id }, "aria-label": `Sayfa ${i + 1}, düzenlemek için dokunun` },
        h("span", { class: "img" }, img), h("span", { class: "num" }, i + 1));
    }));
    this.hint.classList.toggle("hidden", ids.length < 2);
    this.pagesTitle.textContent = `${ids.length} sayfa`;
    this.finishBtn.disabled = !ids.length;
  }

  renumber() {
    this.grid.querySelectorAll(".scan-tile").forEach((t, i) => {
      t.querySelector(".num").textContent = i + 1;
      t.setAttribute("aria-label", `Sayfa ${i + 1}, düzenlemek için dokunun`);
    });
  }

  async reordered(ids) {
    const doc = this.doc;
    if (!doc || ids.join() === doc.pageIds.join()) return;
    doc.pageIds = ids;
    doc.updatedAt = Date.now();
    this.renumber();
    await drafts.saveDoc(doc).catch((e) => toast(`Sıralama kaydedilemedi: ${e.message}`));
  }

  // ================================================================ çekim oturumu
  // Her yeni sayfa: kırpma -> görünüm -> kaydet. Galeriden çoklu seçimde fotoğraflar sırayla aynı akıştan geçer.
  async startSession(files) {
    if (!files?.length || this.session) return;
    this.session = { edit: false, queue: files.slice(1), total: files.length, index: 1, saved: 0, page: null };
    await this.loadNewPage(files[0]);
  }

  async loadNewPage(file) {
    const s = this.session;
    this.go("crop");
    const b = busy(s.total > 1 ? `Fotoğraf ${s.index}/${s.total} hazırlanıyor` : "Belge algılanıyor");
    try {
      s.page = await this.preparePage(file);
      this.showCrop();
      if (!s.page.autoCorners) toast("Belge kenarı bulunamadı. Köşeleri elle ayarlayın.", 3000);
    } catch (err) {
      console.error(err);
      toast("Fotoğraf açılamadı.");
      this.releasePage();
      await this.advance();
    } finally {
      b.close();
    }
  }

  async preparePage(file) {
    const canvas = await fileToCanvas(file);
    const srcBlob = canvasToBlob(canvas, "image/jpeg", 0.92);
    srcBlob.catch(() => {});
    let corners;
    try {
      ({ corners } = await this.engine.load(canvas, { detect: true }));
    } catch (err) {
      releaseCanvas(canvas);
      throw err;
    }
    return {
      id: null,
      canvas,
      srcBlob,
      autoCorners: corners,
      corners: corners || fullFrame(canvas.width, canvas.height),
      rotation: 0,
      filter: lastFilter(),
      strength: lastStrength(),
      createdAt: Date.now(),
    };
  }

  async openExistingPage(pageId) {
    const meta = this.pages.find((p) => p.id === pageId);
    if (!meta || this.session) return;
    const b = busy("Sayfa açılıyor");
    let canvas = null;
    try {
      const blob = await drafts.getBlob(`${pageId}:src`);
      if (!blob) throw new Error("Kaynak fotoğraf yok");
      canvas = await fileToCanvas(blob);
      // Kayıtlı köşeler kaynak boyutuna göre; boyut değiştiyse ölçekle.
      const k = canvas.width / (meta.srcW || canvas.width);
      const scale = (c) => (c ? c.map((v) => v * k) : null);
      await this.engine.load(canvas, { detect: false });
      this.session = {
        edit: true, queue: [], total: 1, index: 1, saved: 0,
        page: {
          id: meta.id,
          canvas,
          srcBlob: null,
          autoCorners: scale(meta.autoCorners),
          corners: scale(meta.corners),
          rotation: meta.rotation || 0,
          filter: meta.filter || "original",
          strength: meta.strength ?? lastStrength(),
          createdAt: meta.createdAt,
          warped: true,
        },
      };
      await this.engine.warp(this.session.page.corners, this.session.page.rotation);
      await this.showFilter();
    } catch (err) {
      console.error(err);
      toast("Sayfa açılamadı.");
      if (this.session) this.releasePage();
      else {
        releaseCanvas(canvas);
        this.engine.release().catch(() => {});
      }
      this.session = null;
      this.go("pages");
    } finally {
      b.close();
    }
  }

  releasePage() {
    const s = this.session;
    if (s?.page) {
      releaseCanvas(s.page.canvas);
      s.page = null;
    }
    this.cropView.clear();
    this.engine.release().catch(() => {});
  }

  /** Sıradaki fotoğrafa geçer; kalmadıysa sayfalar ekranına döner (hiç sayfa yoksa tarama kapanır). */
  async advance() {
    const s = this.session;
    if (s?.queue.length) {
      s.index++;
      await this.loadNewPage(s.queue.shift());
      return;
    }
    this.session = null;
    await this.openDraft();
  }

  async cancelSession({ confirmSingle = false } = {}) {
    const s = this.session;
    if (!s) return;
    if (s.queue.length) {
      const ok = await confirmBox(`Bu fotoğraf ve kalan ${s.queue.length} fotoğraf eklenmeyecek.`,
        { title: "Tarama durdurulsun mu?", ok: "Durdur", danger: true });
      if (!ok) return;
    } else if (confirmSingle) {
      if (!(await confirmBox("Bu sayfa eklenmesin mi?", { ok: "Ekleme", danger: true }))) return;
    }
    this.releasePage();
    this.session = null;
    await this.openDraft();
  }

  // ================================================================ kırpma ekranı
  showCrop() {
    const s = this.session;
    this.cropProgress.textContent = s.total > 1 ? `${s.index} / ${s.total}` : "";
    this.cropAllBtn.classList.toggle("hidden", s.edit || s.queue.length === 0);
    this.go("crop");
    this.cropView.setImage(s.page.canvas);
    this.cropView.setCorners(s.page.corners);
    this.updateCropToggle();
  }

  // "Otomatik" algılanan köşelere, "Tümü" tüm fotoğrafa geçer; düğme, dokununca geçilecek seçeneği gösterir.
  updateCropToggle() {
    const p = this.session?.page;
    if (!p) return;
    const toAuto = sameQuad(this.cropView.getCorners(), fullFrame(p.canvas.width, p.canvas.height));
    this.cropToggle.dataset.action = toAuto ? "auto" : "full";
    this.cropToggle.disabled = toAuto && !p.autoCorners;
    this.cropToggle.replaceChildren(icon(toAuto ? "autoFix" : "cropFree"), toAuto ? "Otomatik" : "Tümü");
  }

  toggleCrop() {
    const p = this.session?.page;
    if (!p) return;
    const auto = this.cropToggle.dataset.action === "auto" && p.autoCorners;
    this.cropView.setCorners(auto ? p.autoCorners : fullFrame(p.canvas.width, p.canvas.height));
  }

  async applyCrop() {
    const s = this.session;
    if (!s?.page) return;
    if (!this.cropView.valid) return toast("Geçersiz seçim");
    s.page.corners = normalizeQuad(this.cropView.getCorners());
    const b = busy("Perspektif düzeltiliyor");
    try {
      await this.engine.warp(s.page.corners, s.page.rotation);
      s.page.warped = true;
      await this.showFilter();
    } catch (err) {
      console.error(err);
      toast(`İşlenemedi: ${err.message}`);
    } finally {
      b.close();
    }
  }

  // Görünüm ekranından kırpmaya dönüldüyse "Vazgeç" değişikliği bırakıp geri döner; ilk kırpmadaysa
  // fotoğrafı eklemekten vazgeçer.
  cancelCrop() {
    const s = this.session;
    if (!s?.page) return;
    if (s.page.warped) this.showFilter();
    else this.cancelSession();
  }

  // Kalan fotoğrafları algılanan köşeler ve son görünümle tek seferde ekler.
  async addAllRemaining() {
    const s = this.session;
    if (!s?.page || !s.queue.length) return;
    if (!this.cropView.valid) return toast("Geçersiz seçim");
    const count = s.queue.length + 1;
    const ok = await confirmBox("Köşeler otomatik algılanır ve son kullandığınız görünüm uygulanır. Sayfaları sonra tek tek düzenleyebilirsiniz.",
      { title: `${count} fotoğraf otomatik eklensin mi?`, ok: "Ekle" });
    if (!ok) return;
    let failed = 0;
    const p = progress("Sayfalar ekleniyor");
    try {
      p.set(s.index - 1, s.total, `Sayfa ${s.index}/${s.total}`);
      s.page.corners = normalizeQuad(this.cropView.getCorners());
      await this.engine.warp(s.page.corners, s.page.rotation);
      await this.persistPage();
      this.releasePage();
      while (s.queue.length) {
        s.index++;
        p.set(s.index - 1, s.total, `Sayfa ${s.index}/${s.total}`);
        const file = s.queue.shift();
        try {
          s.page = await this.preparePage(file);
          await this.engine.warp(s.page.corners, 0);
          await this.persistPage();
        } catch (err) {
          console.error(err);
          failed++;
        }
        this.releasePage();
      }
    } catch (err) {
      console.error(err);
      toast(`Kaydedilemedi: ${err.message}`);
    } finally {
      p.close();
    }
    const saved = s.saved;
    this.session = null;
    await this.openDraft();
    toast(failed ? `${saved} sayfa eklendi, ${failed} fotoğraf açılamadı.` : `${saved} sayfa eklendi.`);
  }

  // ================================================================ görünüm ekranı
  markFilter(id) {
    for (const b of this.chips) {
      const on = b.dataset.id === id;
      b.classList.toggle("on", on);
      b.setAttribute("aria-checked", on);
    }
    const adjustable = !!FILTERS.find((f) => f.id === id)?.adjustable;
    this.strengthRow.classList.toggle("hidden", !adjustable);
    if (adjustable && this.session?.page) this.showStrength(this.session.page.strength);
  }

  showStrength(v) {
    this.strengthInput.value = v;
    this.strengthInput.style.setProperty("--fill", `${v}%`);
    this.strengthOut.textContent = v;
  }

  async showFilter() {
    const s = this.session;
    this.filterProgress.textContent = s.total > 1 ? `${s.index} / ${s.total}` : "";
    this.deleteBtn.classList.toggle("hidden", !s.edit);
    const label = s.edit ? "Kaydet" : s.queue.length ? "Sonraki" : this.doc?.pageIds.length ? "Ekle" : "Kaydet";
    this.saveBtn.replaceChildren(icon(s.queue.length && !s.edit ? "chevronRight" : "check"), label);
    this.markFilter(s.page.filter);
    this.go("filter");
    await Promise.all([this.renderPreview(), this.renderThumbs()]);
  }

  // Kaydırıcı sürüklenirken worker'da iş birikmesin: aynı anda tek önizleme çalışır, arada gelen
  // istekler en son değerle bir kez daha çalıştırılır.
  async renderPreview() {
    if (this.previewRunning) {
      this.previewAgain = true;
      return;
    }
    this.previewRunning = true;
    try {
      do {
        this.previewAgain = false;
        await this.drawPreview();
      } while (this.previewAgain);
    } catch (err) {
      console.error(err);
    } finally {
      this.previewRunning = false;
    }
  }

  async drawPreview() {
    const p = this.session?.page;
    if (!p) return;
    const token = ++this.previewToken;
    const timer = setTimeout(() => this.spinner.classList.remove("hidden"), 250);
    try {
      const r = await this.engine.preview(p.filter, p.strength);
      if (token !== this.previewToken || !this.session?.page) return;
      rgbaToCanvas(r.buffer, r.w, r.h, this.preview);
    } finally {
      clearTimeout(timer);
      if (token === this.previewToken) this.spinner.classList.add("hidden");
    }
  }

  async renderThumbs() {
    const p = this.session?.page;
    if (!p) return;
    try {
      const list = await this.engine.thumbs(p.strength);
      for (const t of list) {
        const c = this.chips.find((b) => b.dataset.id === t.id)?.querySelector("canvas");
        if (c) rgbaToCanvas(t.buffer, t.w, t.h, c);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async selectFilter(id) {
    const p = this.session?.page;
    if (!p || p.filter === id) return;
    p.filter = id;
    this.markFilter(id);
    await this.renderPreview();
  }

  setStrength(v) {
    const p = this.session?.page;
    if (!p) return;
    p.strength = v;
    this.showStrength(v);
    this.renderPreview();
  }

  async rotate() {
    const p = this.session?.page;
    if (!p) return;
    p.rotation = (p.rotation + 90) % 360;
    try {
      await this.engine.rotate(1);
      await Promise.all([this.renderPreview(), this.renderThumbs()]);
    } catch (err) {
      console.error(err);
      toast(`Döndürülemedi: ${err.message}`);
    }
  }

  cancelFilter() {
    const s = this.session;
    if (!s) return;
    if (s.edit) {
      this.releasePage();
      this.session = null;
      this.go("pages");
    } else {
      this.cancelSession({ confirmSingle: true });
    }
  }

  async savePage() {
    const s = this.session;
    if (!s?.page) return;
    const b = busy(s.total > 1 ? `Sayfa ${s.index}/${s.total} kaydediliyor` : "Kaydediliyor");
    try {
      await this.persistPage();
      this.releasePage();
      b.close();
      await this.advance();
    } catch (err) {
      console.error(err);
      toast(`Kaydedilemedi: ${err.message}`);
    } finally {
      b.close();
    }
  }

  async deletePage() {
    const s = this.session;
    if (!s?.edit) return;
    if (!(await confirmBox("Bu sayfa taramadan çıkarılır.", { title: "Sayfa silinsin mi?", ok: "Sil", danger: true }))) return;
    const pageId = s.page.id;
    this.releasePage();
    this.session = null;
    this.dropThumb(pageId);
    if (this.doc.pageIds.length <= 1) {
      await drafts.deleteDoc(this.draftId).catch(() => {});
      this.close();
      toast("Son sayfa silindiği için tarama kapatıldı.");
      return;
    }
    await drafts.deletePage(this.doc, pageId);
    await this.openDraft();
    toast("Sayfa silindi.");
  }

  // Düzeltilmiş sayfayı seçilen görünümle tam çözünürlükte işler ve taslağa kaydeder.
  async persistPage() {
    const s = this.session;
    const p = s.page;
    const r = await this.engine.render(p.filter, p.strength);
    const out = rgbaToCanvas(r.buffer, r.w, r.h);
    const outBlob = await canvasToBlob(out, "image/jpeg", 0.88);
    const small = scaledCanvas(out, 360);
    const thumbBlob = await canvasToBlob(small, "image/jpeg", 0.8);
    releaseCanvas(out);
    releaseCanvas(small);

    const now = Date.now();
    let doc = this.doc || (await drafts.getDoc(this.draftId));
    if (!doc) {
      doc = { id: this.draftId, title: defaultTitle(), createdAt: now, updatedAt: now, pageIds: [] };
      store.askPersist();
    }
    const id = p.id || drafts.newId();
    const meta = {
      id,
      docId: doc.id,
      corners: p.corners,
      autoCorners: p.autoCorners,
      rotation: p.rotation,
      filter: p.filter,
      strength: p.strength,
      srcW: p.canvas.width,
      srcH: p.canvas.height,
      outW: r.w,
      outH: r.h,
      createdAt: p.createdAt || now,
      updatedAt: now,
    };
    if (!doc.pageIds.includes(id)) doc.pageIds.push(id);
    doc.updatedAt = now;
    const blobs = { out: outBlob, thumb: thumbBlob };
    if (!p.id) blobs.src = await p.srcBlob;
    await drafts.savePage(doc, meta, blobs);
    this.doc = doc;
    const k = this.pages.findIndex((x) => x.id === id);
    if (k >= 0) this.pages[k] = meta;
    else this.pages.push(meta);
    this.dropThumb(id);
    rememberFilter(p.filter, p.strength);
    s.saved++;
  }

  // ================================================================ PDF
  askPageSize() {
    let v = store.getSettings().scanPageSize === "a4" ? "a4" : "auto";
    const insert = this.mode === "insert";
    return sheet((sh) => {
      sh.setFoot([{ label: insert ? "Belgeye ekle" : "PDF oluştur", primary: true, onClick: () => sh.close(v) }]);
      return h("div", {},
        field("Sayfa boyutu", segmented([["auto", "Otomatik"], ["a4", "A4"]], v, (x) => (v = x))),
        h("p", { class: "small muted" }, "Otomatik: her sayfa belgenin kendi oranında olur (uzun kenarı A4 boyunda). A4: sayfa A4 olur, görüntü ortalanır."),
        insert ? null : h("p", { class: "small muted" }, "PDF, Zeko PDF'te açılır; Paylaş ile Dosyalar'a kaydedebilir, metin tanıma (OCR) ile aranabilir yapabilirsiniz."));
    }, { title: insert ? `${this.doc.pageIds.length} sayfa eklenecek` : `${this.doc.pageIds.length} sayfalık PDF` }).done;
  }

  async finish() {
    const ids = this.doc?.pageIds || [];
    if (!ids.length) return;
    const pageSize = await this.askPageSize();
    if (!pageSize) return;
    store.saveSettings({ scanPageSize: pageSize });
    const b = busy("PDF hazırlanıyor");
    let data;
    try {
      const jpegs = [];
      for (const id of ids) {
        const blob = await drafts.getBlob(`${id}:out`);
        if (!blob) throw new Error("Bir sayfanın görüntüsü bulunamadı.");
        jpegs.push(new Uint8Array(await blob.arrayBuffer()));
      }
      data = new Uint8Array(await new Blob(buildPdf(jpegs, { pageSize, title: this.doc.title })).arrayBuffer());
    } catch (err) {
      console.error(err);
      return errorBox(`PDF oluşturulamadı: ${err.message || err}`);
    } finally {
      b.close();
    }
    if (this.mode === "insert") {
      const added = await this.ds.edit("pages_insert_file", { data, name: "Tarama.pdf", at: this.at });
      if (typeof added !== "number") return;      // hata ds.edit içinde gösterildi; taslak duruyor
      await drafts.deleteDoc(this.draftId).catch(() => {});
      this.close();
      this.onDone?.();
      toast(`${added} sayfa eklendi.`);
      return;
    }
    if (!(await this.app.openNewPdf(data, `${this.doc.title}.pdf`))) return;
    await drafts.deleteDoc(this.draftId).catch(() => {});
    this.close();
  }
}
