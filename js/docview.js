// Belge ekranı: üst çubuk, uyarı şeritleri, görüntüleyici, araç tepsisi, sekmeler; belge durumu ve otomatik kayıt.
import { engine, EngineError } from "./engine.js";
import { Viewer } from "./viewer.js";
import * as store from "./store.js";
import { h, icon, iconBtn, toast, menu, confirmBox, errorBox, alertBox, promptBox, progress, sheet } from "./ui.js";
import { offerFiles, safeName } from "./share.js";
import { TOOLS, SelectController } from "./tools.js";
import { SearchBar } from "./search.js";

const AUTOSAVE_MS = 1500;

export class DocScreen {
  constructor(app, rec, info) {
    this.app = app;
    this.rec = rec;
    this.info = info;
    this.state = { can_undo: false, can_redo: false, modified: !!info.modified };
    this.pages = [];
    this.mode = null;
    this.tool = null;
    this.toolName = null;
    this.busy = 0;
    this.closed = false;
    this.charsCache = new Map();
    this.objCache = new Map();
    this.annotCache = new Map();
    this.fieldCache = new Map();
    this.linkCache = new Map();
    this.zoomHooks = new Set();
    this.fieldsSync = new Map();
    this.el = h("div", { class: "screen viewer" });
    this._build();
    this.unsub = engine.on("state", (s) => this._onState(s));
    this.select = new SelectController(this);
    this.viewer.setTool(this.select);
    this._onVis = () => { if (document.visibilityState === "hidden") this.flushAutosave(); };
    document.addEventListener("visibilitychange", this._onVis);
    window.addEventListener("pagehide", this._onVis);
  }

  // ================================================================ arayüz
  _build() {
    this.btnUndo = iconBtn("undo", "Geri al", () => this.undo());
    this.btnRedo = iconBtn("redo", "Yinele", () => this.redo());
    this.titleEl = h("div", { class: "title", onclick: () => this.showInfo() });
    this.topbar = h("div", { class: "bar" },
      iconBtn("chevronLeft", "Belgeler", () => this.app.closeDoc()),
      this.btnUndo, this.btnRedo, this.titleEl,
      iconBtn("magnify", "Ara", () => this.openSearch()),
      iconBtn("exportVariant", "Paylaş", () => this.share()),
      iconBtn("dotsHorizontal", "Diğer", () => this.moreMenu()));
    this.banners = h("div");
    this.wrap = h("div", { class: "vw-wrap" });
    this.tray = h("div", { class: "tray hidden" });
    // araç ipucu belgenin üstünde yüzer; birkaç saniye sonra ya da dokununca solar
    this.hint = h("div", { class: "tool-hint hidden", onclick: () => this.hint.classList.add("fade") });
    this.tabs = {};
    const tab = (key, ic, label) => (this.tabs[key] = h("button", { class: "tab", onclick: () => this.tabClicked(key) }, icon(ic), label));
    this.tabbar = h("div", { class: "tabbar" },
      tab("annot", "commentTextOutline", "Yorum"), tab("edit", "squareEditOutline", "Düzenle"),
      tab("sign", "signatureFreehand", "İmza"), tab("pages", "fileMultipleOutline", "Sayfalar"),
      tab("tools", "dotsHorizontal", "Araçlar"));
    this.dock = h("div", { class: "dock" }, this.tray, this.tabbar);
    this.el.append(this.topbar, this.banners, this.wrap, this.dock);
    this.viewer = new Viewer(this.wrap, {
      onTap: (hit, e) => this._tap(hit, e),
      onLongPress: (hit, e) => this.select.longPress(hit, e),
      onPage: () => {},
      onZoom: () => { this.select.refreshOverlays(); for (const f of this.zoomHooks) f(); },
      onVisible: (a, b) => this.select.visible(a, b),
    });
    this.viewer.onPillTap = () => this.goToPrompt();
    this.wrap.append(this.hint);
    this._title();
    this._banners();
  }

  _title() {
    this.titleEl.replaceChildren(this.rec.name.replace(/\.pdf$/i, ""), h("small", {}, this.state.modified ? "Düzenlendi" : `${this.pages.length || this.info.page_count} sayfa`));
    this.btnUndo.disabled = !this.state.can_undo;
    this.btnRedo.disabled = !this.state.can_redo;
  }

  _banners() {
    this.banners.replaceChildren();
    const f = this.info;
    const add = (text, actionLabel, action, key) => {
      if (this._hiddenBanners?.has(key)) return;
      const b = h("div", { class: "banner" }, icon("alertCircleOutline", "s"), h("div", { class: "grow" }, text),
        actionLabel ? h("button", { onclick: action }, actionLabel) : null,
        h("button", { class: "x", "aria-label": "Kapat", onclick: () => { (this._hiddenBanners ||= new Set()).add(key); b.remove(); } }, icon("close", "s")));
      this.banners.append(b);
    };
    if (f.restricted && !this.state.unlocked) add("Bu belgede değişiklikler kısıtlanmış.", "Kilidi aç", () => this.unlock(), "restricted");
    if (f.textless) add("Bu belgede okunabilir metin yok (taranmış olabilir). Arama, kopyalama ve Excel'e aktarma çalışmaz.", "Metin tanı", () => this.app.convert.ocr(this), "textless");
    if (f.signed) add("Belge dijital olarak imzalı; kaydederseniz mevcut imza geçersiz olur.", null, null, "signed");
    if (f.xfa) add("Bu bir XFA formu; XFA formları desteklenmez, alanlar görünmeyebilir.", null, null, "xfa");
    if (f.repaired) add("Dosya bozuktu ve onarılarak açıldı.", null, null, "repaired");
  }

  async start() {
    const st = await this.call("state");
    if (!this.pages.length) throw new Error("Belge açılamadı.");
    this.viewer.fit = store.getSettings().zoom === "page" ? "page" : "width";
    this.viewer.setPages(this.pages);
    if (this.rec.lastPage) this.viewer.goToPage(this.rec.lastPage);
    if (!this.rec.thumb) this._thumbLater();      // son dosyalar listesindeki küçük resim
    return st;
  }

  // ================================================================ durum
  _onState(s) {
    if (this.closed) return;
    const prevModified = this.state.modified;
    const prevUndo = this.state.can_undo;
    Object.assign(this.state, s);
    let structural = false;
    if (s.pages) {
      structural = s.pages.length !== this.pages.length || s.pages.some((g, i) => !this.pages[i] || this.pages[i][0] !== g[0]);
      this.pages = s.pages;
      this._pruneCaches();
      if (this.viewer.pages.length) this.viewer.setPages(this.pages, { keepView: true });
    }
    if (s.dirty?.length) {
      for (const i of s.dirty) this._dropPageCaches(i);
      this.viewer.refresh(s.dirty);
    }
    this._title();
    if (structural || s.dirty?.length || s.structure) this.select.docChanged();
    if (s.modified && (structural || s.dirty?.length || s.structure || s.can_undo !== prevUndo || !prevModified)) this.scheduleAutosave();
  }

  _pruneCaches() {
    const live = new Set(this.pages.map((g) => g[0]));
    for (const c of [this.charsCache, this.objCache, this.annotCache, this.fieldCache, this.linkCache, this.fieldsSync]) {
      for (const k of [...c.keys()]) if (!live.has(k)) c.delete(k);
    }
  }

  _dropPageCaches(i) {
    const id = this.pages[i]?.[0];
    for (const c of [this.charsCache, this.objCache, this.annotCache, this.fieldCache, this.linkCache, this.fieldsSync]) c.delete(id);
  }

  pageId(i) {
    return this.pages[i]?.[0];
  }

  async _cachedCall(cache, method, i) {
    const id = this.pageId(i);
    if (id === undefined) return null;
    if (cache.has(id)) return cache.get(id);
    const p = this.call(method, { pno: i }).then((r) => {
      if (cache.get(id) === p) cache.set(id, r);
      return r;
    }).catch((e) => { cache.delete(id); throw e; });
    cache.set(id, p);
    return p;
  }

  chars(i) {
    return this._cachedCall(this.charsCache, "page_text", i).then((r) => r && (r.parsed ||= parseChars(r)));
  }
  objects(i) { return this._cachedCall(this.objCache, "objects", i); }
  annots(i) { return this._cachedCall(this.annotCache, "annots", i); }
  fields(i) {
    const id = this.pageId(i);
    return this._cachedCall(this.fieldCache, "fields", i).then((r) => { if (r) this.fieldsSync.set(id, r); return r; });
  }
  links(i) { return this._cachedCall(this.linkCache, "links", i); }

  // ================================================================ motor çağrıları
  /** Motor çağrısı; kullanıcı hatası gösterilir ve null döner. opts.quiet: hata gösterme. */
  async call(method, args = {}, opts = {}) {
    try {
      return await engine.call(method, args, opts);
    } catch (e) {
      if (opts.throws) throw e;
      if (!opts.quiet) await errorBox(e instanceof EngineError ? e.message : `Beklenmeyen hata: ${e.message || e}`);
      return null;
    }
  }

  /** Belgeyi değiştiren işlem: true/sonuç ya da hata halinde null. */
  async edit(method, args = {}, opts = {}) {
    this.busy++;
    try {
      const r = await this.call(method, args, opts);
      return r === undefined ? true : r;
    } finally {
      this.busy--;
    }
  }

  async undo() {
    await this.select.commitEditing?.();
    if (!this.state.can_undo) return;
    const label = this.state.undo_label;
    if (await this.edit("undo")) toast(label ? `Geri alındı: ${label}` : "Geri alındı", 1600);
  }

  async redo() {
    if (!this.state.can_redo) return;
    const label = this.state.redo_label;
    if (await this.edit("redo")) toast(label ? `Yinelendi: ${label}` : "Yinelendi", 1600);
  }

  // ================================================================ otomatik kayıt
  scheduleAutosave() {
    clearTimeout(this._asTimer);
    this._asTimer = setTimeout(() => this.flushAutosave(), AUTOSAVE_MS);
  }

  async flushAutosave() {
    clearTimeout(this._asTimer);
    if (this.closed && !this._finalFlush) return;
    if (this._saving) {
      this._again = true;
      return this._saving;
    }
    if (!this.state.modified && !this._dirtySinceSave) return;
    this._saving = (async () => {
      try {
        const bytes = await engine.call("working_bytes");
        this.rec.size = bytes.byteLength;
        this.rec.modified = !!this.state.modified;
        this.rec.updated = Date.now();
        this.rec.pageCount = this.pages.length;
        this.rec.lastPage = this.viewer.curPage;
        await store.putDoc(this.rec, bytes);
        this._thumbLater();
      } catch (e) {
        console.warn("autosave", e);
        if (!this._warned) {
          this._warned = true;
          toast("Değişiklikler telefona kaydedilemedi (depolama dolu olabilir).", 4000);
        }
      } finally {
        this._saving = null;
        if (this._again) {
          this._again = false;
          this.flushAutosave();
        }
      }
    })();
    return this._saving;
  }

  _thumbLater() {
    clearTimeout(this._thTimer);
    this._thPending = true;
    this._thTimer = setTimeout(() => { if (!this.closed) this._makeThumb(); }, 2500);
  }

  async _makeThumb() {
    this._thPending = false;
    try {
      const t = await engine.call("thumb", { pno: 0, size: 200, fmt: "jpg" });
      this.rec.thumb = new Blob([t.data], { type: "image/jpeg" });
      await store.updateDoc(this.rec.id, { thumb: this.rec.thumb });
    } catch {}
  }

  // ================================================================ kaydet / paylaş
  async saveBytes() {
    await this.select.commitEditing?.();
    const p = progress("Belge hazırlanıyor");
    try {
      const data = await engine.call("save_bytes");
      this.rec.size = data.byteLength;
      this.rec.modified = false;
      this.rec.updated = Date.now();
      await store.putDoc(this.rec, data).catch(() => {});
      return data;
    } catch (e) {
      await errorBox(e);
      return null;
    } finally {
      p.close();
    }
  }

  async save() {
    const data = await this.saveBytes();
    if (data) toast("Kaydedildi (bu telefonda).");
  }

  async share() {
    const data = await this.saveBytes();
    if (!data) return;
    const name = safeName(this.rec.name.toLowerCase().endsWith(".pdf") ? this.rec.name : `${this.rec.name}.pdf`);
    offerFiles([{ name, data }], { title: "PDF hazır" });
  }

  async saveCopyAs() {
    const name = await promptBox("Yeni kopyanın adı:", { title: "Farklı kaydet", value: this.rec.name.replace(/\.pdf$/i, "") + " (kopya)" });
    if (!name) return;
    const data = await this.saveBytes();
    if (!data) return;
    const rec = { ...this.rec, id: store.uid(), name: safeName(name) + ".pdf", created: Date.now(), opened: Date.now(), modified: false };
    await store.putDoc(rec, data);
    this.rec = rec;
    this._title();
    toast("Kopya oluşturuldu; şimdi kopya üzerinde çalışıyorsunuz.");
  }

  async rename() {
    const name = await promptBox("Belgenin adı:", { title: "Yeniden adlandır", value: this.rec.name.replace(/\.pdf$/i, "") });
    if (!name) return;
    this.rec.name = safeName(name) + ".pdf";
    await store.updateDoc(this.rec.id, { name: this.rec.name });
    this._title();
  }

  // ================================================================ kapatma
  async close() {
    await this.select.commitEditing?.();
    this.setMode(null);
    this._finalFlush = true;
    this.rec.lastPage = this.viewer.curPage;
    await this.flushAutosave();
    await store.updateDoc(this.rec.id, { lastPage: this.viewer.curPage, opened: Date.now() }).catch(() => {});
    // bekleyen ya da hiç üretilmemiş küçük resim kapanmadan üretilir (listede ilk sayfa görünsün)
    if (this._thPending || !this.rec.thumb) {
      clearTimeout(this._thTimer);
      await this._makeThumb();
    }
    this.closed = true;
    this.unsub();
    document.removeEventListener("visibilitychange", this._onVis);
    window.removeEventListener("pagehide", this._onVis);
    this.search?.close();
    this.viewer.destroy();
    engine.call("close").catch(() => {});
  }

  // ================================================================ kipler ve araçlar
  tabClicked(key) {
    if (key === "pages") return this.app.pages.open(this);
    if (key === "tools") return this.toolsMenu();
    this.setMode(this.mode === key ? null : key);
  }

  setMode(mode) {
    if (this.mode === mode && mode !== "sign") return;
    this.mode = mode;
    for (const [k, b] of Object.entries(this.tabs)) b.classList.toggle("on", k === mode);
    this.setTool(null);
    this.select.clear();
    this.tray.replaceChildren();
    if (!mode) {
      this.tray.classList.add("hidden");
      this.hint.classList.add("hidden");
      return;
    }
    const groups = {
      annot: [["highlight", "marker", "Vurgula"], ["underline", "formatUnderline", "Altını çiz"], ["strike", "formatStrikethrough", "Üstünü çiz"],
        ["squiggly", "waves", "Dalgalı"], "|", ["note", "noteTextOutline", "Not"], ["ink", "pencilOutline", "Kalem"],
        ["rect", "rectangleOutline", "Dikdörtgen"], ["ellipse", "ellipseOutline", "Elips"], ["line", "vectorLine", "Çizgi"], ["arrow", "arrowTopRight", "Ok"]],
      edit: [["edittext", "textBoxEditOutline", "Metni düzenle"], ["addtext", "textBoxPlusOutline", "Metin ekle"], ["image", "imageOutline", "Resim"],
        "|", ["redact", "markerCancel", "Karartma"], ["crop", "crop", "Kırp"]],
    };
    this.tray.classList.remove("hidden");
    if (mode === "sign") {
      this.app.signatures.fillTray(this);
      return;
    }
    for (const t of groups[mode]) {
      if (t === "|") { this.tray.append(h("span", { class: "sep" })); continue; }
      const [name, ic, label] = t;
      this.tray.append(h("button", { class: "tool", dataset: { tool: name }, onclick: () => this.setTool(this.toolName === name ? null : name) }, icon(ic), label));
    }
    this.styleBtn = h("button", { class: "swatch-btn hidden", "aria-label": "Araç ayarları", onclick: () => this.tool?.styleSheet?.() }, h("i"));
    this.tray.append(h("span", { class: "sep" }), this.styleBtn);
    const first = { annot: "highlight", edit: "edittext" }[mode];
    this.setTool(first);
  }

  setTool(name, opts = {}) {
    if (this.tool) {
      this.tool.deactivate?.();
      this.tool = null;
    }
    this.toolName = name;
    for (const b of this.tray.querySelectorAll(".tool")) b.classList.toggle("on", b.dataset.tool === name);
    if (!name) {
      this.viewer.setTool(this.select);
      this.hint.classList.add("hidden");
      this.styleBtn?.classList.add("hidden");
      return;
    }
    const T = TOOLS[name];
    this.tool = new T(this, name, opts);
    this.viewer.setTool(this.tool);
    this.tool.activate?.();
    this.updateHint();
    this.updateStyleBtn();
  }

  updateHint(text) {
    const t = text ?? this.tool?.hint ?? "";
    clearTimeout(this._hintTimer);
    this.hint.textContent = t;
    this.hint.classList.toggle("hidden", !t);
    this.hint.classList.remove("fade");
    if (t) this._hintTimer = setTimeout(() => this.hint.classList.add("fade"), 4500);
  }

  updateStyleBtn() {
    if (!this.styleBtn) return;
    const c = this.tool?.swatch?.();
    this.styleBtn.classList.toggle("hidden", c === undefined);
    if (c !== undefined) this.styleBtn.querySelector("i").style.background = c || "transparent";
  }

  _tap(hit, e) {
    if (this.tool?.tap) return this.tool.tap(hit, e);
    return this.select.tap(hit, e);
  }

  // ================================================================ menüler
  async moreMenu() {
    const s = this.state;
    const restricted = this.info.restricted && !this.state.unlocked;
    await menu([
      { icon: "contentSaveOutline", label: "Kaydet", sub: "Telefonda, Zeko PDF içinde", onClick: () => this.save() },
      { icon: "exportVariant", label: "Paylaş / Dosyalara kaydet", onClick: () => this.share() },
      { icon: "contentDuplicate", label: "Farklı kaydet (kopya)", onClick: () => this.saveCopyAs() },
      { icon: "printer", label: "Yazdır", sub: "Paylaş penceresinden Yazdır'ı seçin", onClick: () => this.print() },
      "-",
      { icon: "squareEditOutline", label: "Yeniden adlandır", onClick: () => this.rename() },
      { icon: "informationOutline", label: "Belge özellikleri", onClick: () => this.app.extras.properties(this) },
      { icon: "shieldLockOutline", label: "Parola ve güvenlik", onClick: () => this.app.extras.security(this) },
      restricted ? { icon: "lockOpenVariantOutline", label: "Kısıtlamaları kaldır", onClick: () => this.unlock() } : null,
      "-",
      { icon: "bookmarkOutline", label: "Yer imleri", onClick: () => this.app.extras.outline(this) },
      { icon: "commentTextMultipleOutline", label: "Yorumlar", onClick: () => this.app.extras.comments(this) },
      { icon: "fitToPageOutline", label: "Sayfaya sığdır", onClick: () => this.viewer.fitTo("page") },
      { icon: "arrowExpandHorizontal", label: "Genişliğe sığdır", onClick: () => this.viewer.fitTo("width") },
      void s,
    ], { title: this.rec.name });
  }

  async toolsMenu() {
    const c = this.app.convert;
    const x = this.app.extras;
    await menu([
      { title: "Belge" },
      { icon: "magnify", label: "Ara", onClick: () => this.openSearch() },
      { icon: "findReplace", label: "Bul ve değiştir", onClick: () => this.openSearch(true) },
      { icon: "pageNextOutline", label: "Sayfaya git", onClick: () => this.goToPrompt() },
      { title: "Sayfa" },
      { icon: "formatListNumbered", label: "Sayfa numarası / alt bilgi", onClick: () => x.pageNumbers(this) },
      { icon: "watermark", label: "Filigran", onClick: () => x.watermark(this) },
      { icon: "crop", label: "Kırp", onClick: () => { this.setMode("edit"); this.setTool("crop"); } },
      { icon: "fileUndoOutline", label: "Kırpmayı kaldır", onClick: () => x.resetCrop(this) },
      { title: "Gizli bilgi (karartma)" },
      { icon: "markerCancel", label: "Alan karart", onClick: () => { this.setMode("edit"); this.setTool("redact"); } },
      { icon: "magnify", label: "Metin ara ve karart", onClick: () => x.redactSearch(this) },
      { icon: "checkCircleOutline", label: "Karartmaları uygula", onClick: () => x.applyRedactions(this) },
      { title: "Form" },
      { icon: "formTextbox", label: store.getSettings().showFields ? "Form alanı vurgusunu kapat" : "Form alanlarını vurgula", onClick: () => this.toggleFields() },
      { icon: "broom", label: "Formu temizle", onClick: () => x.resetForm(this) },
      { icon: "layersOutline", label: "Formu düzleştir", sub: "Değerler ve yorumlar sayfaya gömülür", onClick: () => x.flatten(this) },
      { title: "Dönüştür" },
      { icon: "fileWordOutline", label: "Word'e dönüştür", onClick: () => c.toWord(this) },
      { icon: "fileExcelOutline", label: "Excel'e dönüştür", onClick: () => c.toExcel(this) },
      { icon: "fileImageOutline", label: "Sayfaları resim olarak kaydet", onClick: () => c.toImages(this) },
      { icon: "fileDocumentOutline", label: "Metin olarak kaydet", onClick: () => c.toText(this) },
      { icon: "textRecognition", label: "Metin tanıma (OCR)", onClick: () => c.ocr(this) },
      { icon: "zipBoxOutline", label: "Sıkıştır", onClick: () => c.compress(this) },
      { icon: "fileCompare", label: "PDF karşılaştır", onClick: () => c.compare(this) },
    ], { title: "Araçlar" });
  }

  async goToPrompt() {
    const n = this.pages.length;
    const v = await promptBox(`Sayfa numarası (1–${n}):`, { title: "Sayfaya git", value: String(this.viewer.curPage + 1), inputmode: "numeric", type: "text" });
    if (!v) return;
    const k = parseInt(v, 10);
    if (k >= 1 && k <= n) this.viewer.goToPage(k - 1);
  }

  openSearch(replace = false) {
    if (!this.search) this.search = new SearchBar(this);
    this.search.open(replace);
  }

  async toggleFields() {
    const on = !store.getSettings().showFields;
    await store.saveSettings({ showFields: on });
    this.select.refreshOverlays();
  }

  async unlock() {
    const pw = await promptBox("Belge sahibinin (izin) parolası:", { title: "Kısıtlamaları kaldır", type: "password" });
    if (!pw) return;
    const r = await this.call("unlock", { password: pw });
    if (r?.ok) {
      this.state.unlocked = true;
      this.info.restricted = false;
      this._banners();
      this.viewer.invalidateAll();
      toast("Kısıtlamalar bu oturum için kaldırıldı.");
    } else if (r) {
      await errorBox("Parola yanlış.");
    }
  }

  async print() {
    const ok = await this.call("allowed", { perm: "print" });
    if (ok === false) return errorBox("Bu belgede yazdırma kısıtlanmış.");
    await alertBox("Yazdırmak için açılacak paylaş penceresinde “Yazdır”ı seçin.", "Yazdır");
    this.share();
  }

  async showInfo() {
    this.app.extras.properties(this);
  }

  /** İzin denetimi; yoksa açıklama gösterir. */
  async allowed(perm, what) {
    const ok = await this.call("allowed", { perm });
    if (ok === false) {
      await errorBox(`Bu belgede ${what} kısıtlanmış. Menüdeki “Kısıtlamaları kaldır” ile sahip parolasını girin.`);
      return false;
    }
    return !!ok;
  }
}

/** page_text sonucunu dizilere çevirir. */
function parseChars(r) {
  const rects = new Float32Array(r.rects.buffer.slice(r.rects.byteOffset, r.rects.byteOffset + r.rects.byteLength));
  const lines = new Int32Array(r.lines.buffer.slice(r.lines.byteOffset, r.lines.byteOffset + r.lines.byteLength));
  const lineRects = new Float32Array(r.line_rects.buffer.slice(r.line_rects.byteOffset, r.line_rects.byteOffset + r.line_rects.byteLength));
  return { chars: r.chars, rects, lines, lineRects, n: r.chars.length };
}

// --- metin seçme yardımcıları (masaüstü textsel.PageChars ile aynı mantık)
export function charRect(pc, k) {
  return [pc.rects[4 * k], pc.rects[4 * k + 1], pc.rects[4 * k + 2], pc.rects[4 * k + 3]];
}

export function hitChar(pc, x, y, snap = true) {
  if (!pc || !pc.n) return null;
  for (let i = 0; i < pc.n; i++) {
    const r = charRect(pc, i);
    if (x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]) {
      if (x < (r[0] + r[2]) / 2) return i;
      return i + 1 < pc.n && pc.lines[i + 1] === pc.lines[i] ? i + 1 : i;
    }
  }
  if (!snap) return null;
  let bestLine = null;
  let bestD = null;
  const nl = pc.lineRects.length / 4;
  for (let k = 0; k < nl; k++) {
    const x0 = pc.lineRects[4 * k], y0 = pc.lineRects[4 * k + 1], x1 = pc.lineRects[4 * k + 2], y1 = pc.lineRects[4 * k + 3];
    let d;
    if (y >= y0 && y <= y1) d = x >= x0 && x <= x1 ? 0 : Math.min(Math.abs(x - x0), Math.abs(x - x1)) * 0.01;
    else d = Math.min(Math.abs(y - y0), Math.abs(y - y1));
    if (bestD === null || d < bestD) { bestLine = k; bestD = d; }
  }
  const idxs = [];
  for (let i = 0; i < pc.n; i++) if (pc.lines[i] === bestLine) idxs.push(i);
  if (!idxs.length) return null;
  for (const i of idxs) {
    const r = charRect(pc, i);
    if (x < (r[0] + r[2]) / 2) return i;
  }
  const last = idxs[idxs.length - 1];
  return last + 1 < pc.n ? last + 1 : last;
}

export function wordAt(pc, x, y) {
  if (!pc) return null;
  let i = null;
  for (let k = 0; k < pc.n; k++) {
    const r = charRect(pc, k);
    if (x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]) { i = k; break; }
  }
  if (i === null || /\s/.test(pc.chars[i])) return null;
  let a = i;
  let b = i;
  const line = pc.lines[i];
  while (a > 0 && !/\s/.test(pc.chars[a - 1]) && pc.lines[a - 1] === line) a--;
  while (b + 1 < pc.n && !/\s/.test(pc.chars[b + 1]) && pc.lines[b + 1] === line) b++;
  return [a, b + 1];
}

export function rangeRects(pc, a, b) {
  if (a > b) [a, b] = [b, a];
  a = Math.max(0, a);
  b = Math.min(pc.n, b);
  const out = new Map();
  for (let k = a; k < b; k++) {
    const r = charRect(pc, k);
    const l = pc.lines[k];
    const cur = out.get(l);
    out.set(l, cur ? [Math.min(cur[0], r[0]), Math.min(cur[1], r[1]), Math.max(cur[2], r[2]), Math.max(cur[3], r[3])] : r);
  }
  return [...out.values()];
}
