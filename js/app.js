// Zeko PDF telefon uygulaması: başlatma, ekranlar arası geçiş, dosya açma, güncelleme.
import { engine, EngineError } from "./engine.js";
import * as store from "./store.js";
import { $, h, toast, errorBox, promptBox, progress, topLayer, alertBox } from "./ui.js";
import { Home } from "./home.js";
import { DocScreen } from "./docview.js";
import { forms } from "./forms.js";
import { convert } from "./convert.js";
import { extras } from "./extras.js";
import { pages } from "./pages.js";
import { signatures } from "./signature.js";
import { scanner } from "./scan/scanner.js";
import { isImageFile, isPdfFile } from "./images.js";
import { safeName } from "./share.js";

class App {
  constructor() {
    this.root = $("#app");
    this.forms = forms;
    this.convert = convert;
    this.extras = extras;
    this.pages = pages;
    this.signatures = signatures;
    this.scanner = scanner;
    this.doc = null;
    this.fontFamilies = ["Liberation Sans", "Liberation Serif", "Liberation Mono", "Carlito", "Caladea"];
    this.fonts = {
      ensure: () => (this._fontsP ||= engine.call("__fonts__").catch((e) => { this._fontsP = null; throw e; })),
    };
    this.layers = [];
  }

  async start() {
    await store.loadSettings();
    this.home = new Home(this);
    this.root.append(this.home.el);
    this.home.refresh();
    this.swReady = this.registerSW();
    // iPhone'da Safari sekmesinde (ana ekrandan değil) açıldıysa önce kurulum adımları gösterilir;
    // motor (yaklaşık 42 MB) ana ekran uygulamasında indirilsin diye kendiliğinden başlatılmaz.
    if (navigator.standalone === false && !store.getSettings().useInBrowser) {
      this.home.showInstallGuide(() => {
        store.saveSettings({ useInBrowser: true });
        this.bootEngine();
      });
    } else {
      this.bootEngine();
    }
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") topLayer()?.close?.();
    });
    // iOS: tarayıcı yakınlaştırması kapalı (görüntüleyici kendi yakınlaştırmasını yapar)
    document.addEventListener("gesturestart", (e) => e.preventDefault());
    document.addEventListener("dblclick", (e) => e.preventDefault());
  }

  pushLayer(l) { this.layers.push(l); }
  popLayer(l) { const i = this.layers.indexOf(l); if (i >= 0) this.layers.splice(i, 1); }

  /** Sayfa service worker denetimine girene kadar bekler (ilk açılışta motor dosyaları önbelleğe yazılsın). */
  async swControlled(timeout = 6000) {
    if (!("serviceWorker" in navigator) || navigator.serviceWorker.controller) return;
    await Promise.race([
      new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })),
      new Promise((r) => setTimeout(r, timeout)),
    ]);
  }

  async bootEngine() {
    const first = !store.getSettings().engineOnce;
    this.home.setEngineStatus("loading", first);
    try {
      await this.swReady?.catch(() => {});
      await this.swControlled();
      await engine.start();
      const s = store.getSettings();
      const r = await engine.call("init", { author: s.author || "" });
      if (r?.families?.length) this.fontFamilies = r.families;
      if (first) store.saveSettings({ engineOnce: true });
      this.home.setEngineStatus("ready");
      setTimeout(() => this.warmFonts(), 2500);
    } catch (e) {
      console.error(e);
      this.home.setEngineStatus("error");
    }
  }

  /** Yazı tiplerini arka planda önbelleğe alır: metin düzenleme sonradan internetsiz de çalışsın. */
  async warmFonts() {
    if (this._warmed || !navigator.onLine || !navigator.serviceWorker?.controller) return;
    this._warmed = true;
    const { FONT_FILES } = await import("./build-info.js");
    for (const f of [...FONT_FILES.filter((x) => x !== "index.json"), "DancingScript.ttf"]) {
      try {
        await fetch(`fonts/${f}`).then((r) => r.arrayBuffer());
      } catch {
        this._warmed = false;
        return;
      }
    }
  }

  // ------------------------------------------------------------ dosya açma
  async openFile(file) {
    if (isImageFile(file) && !isPdfFile(file)) return this.convert.imagesToPdf(this, [file]);
    if (!isPdfFile(file)) {
      if (/\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/i.test(file.name)) {
        return alertBox("Word, Excel ve PowerPoint dosyalarını PDF'e çevirmek için Microsoft Office gerekir.\niPhone'da dosyayı Word/Excel uygulamasında açıp Paylaş > PDF olarak dışa aktar'ı kullanın, sonra PDF'i burada açın.");
      }
      return errorBox("Bu dosya türü açılamıyor. PDF ya da resim seçin.");
    }
    const p = progress("Açılıyor", { message: file.name });
    let data;
    try {
      data = new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      p.close();
      return errorBox(`Dosya okunamadı: ${e.message || e}`);
    }
    p.close();
    const rec = { id: store.uid(), name: safeName(file.name.toLowerCase().endsWith(".pdf") ? file.name : `${file.name}.pdf`),
      size: data.byteLength, created: Date.now(), opened: Date.now(), updated: Date.now(), modified: false };
    const info = await this._open(data, rec.name, false);
    if (!info) return;
    rec.pageCount = info.page_count;
    try {
      await store.putDoc(rec, data);
      store.askPersist();
    } catch (e) {
      toast("Belge telefona kaydedilemedi (depolama dolu olabilir); yine de açılıyor.", 4000);
    }
    await this.showDoc(rec, info);
  }

  async openRecent(rec) {
    const data = await store.getBytes(rec.id).catch(() => null);
    if (!data) {
      await errorBox("Bu belgenin telefondaki kopyası bulunamadı; listeden kaldırılıyor.");
      await store.deleteDoc(rec.id);
      return this.home.refresh();
    }
    const info = await this._open(data, rec.name, !!rec.modified);
    if (!info) return;
    rec.opened = Date.now();
    store.updateDoc(rec.id, { opened: rec.opened }).catch(() => {});
    await this.showDoc(rec, info);
  }

  /** PDF'i motorda açar; parola gerekirse sorar. */
  async _open(data, name, modified) {
    let password = null;
    const p = progress("Açılıyor", { message: engine.ready ? name : "PDF motoru hazırlanıyor…" });
    try {
      for (;;) {
        const info = await engine.call("open_pdf", { data, name, password, modified });
        if (!info.needs_password) return info;
        p.close();
        password = await promptBox(info.wrong ? "Parola yanlış. Yeniden deneyin:" : `“${name}” parola korumalı. Parolayı girin:`, { title: "Parola", type: "password" });
        if (!password) return null;
      }
    } catch (e) {
      await errorBox(e instanceof EngineError ? e.message : `Açılamadı: ${e.message || e}`);
      return null;
    } finally {
      p.close();
    }
  }

  /** Uygulamada üretilen yeni PDF'i (belge tarama) motorda açar, telefona kaydeder ve gösterir. */
  async openNewPdf(data, name) {
    const rec = { id: store.uid(), name: safeName(name), size: data.byteLength, created: Date.now(), opened: Date.now(), updated: Date.now(),
      modified: true };
    const info = await this._open(data, rec.name, true);
    if (!info) return false;
    rec.pageCount = info.page_count;
    try {
      await store.putDoc(rec, data);
      store.askPersist();
    } catch (e) {
      toast("Belge telefona kaydedilemedi (depolama dolu olabilir); yine de açılıyor.", 4000);
    }
    await this.showDoc(rec, info);
    return true;
  }

  /** Motorda zaten açılmış yeni belgeyi (birleştirme, resimlerden PDF) kayda alır ve gösterir. */
  async adoptOpened(info, name, isNew) {
    const data = await engine.call("working_bytes");
    const rec = { id: store.uid(), name: safeName(name), size: data.byteLength, created: Date.now(), opened: Date.now(), updated: Date.now(),
      modified: !!isNew, pageCount: info.page_count };
    await store.putDoc(rec, data).catch(() => {});
    await this.showDoc(rec, { ...info, modified: !!isNew });
  }

  async showDoc(rec, info) {
    if (this.doc) await this.closeDoc(true);
    const ds = new DocScreen(this, rec, info);
    this.doc = ds;
    ds.el.classList.add("enter");          // sağdan kayarak açılır
    ds.el.addEventListener("animationend", () => ds.el.classList.remove("enter"), { once: true });
    this.root.append(ds.el);
    try {
      await ds.start();
    } catch (e) {
      await errorBox(e.message || String(e));
      await this.closeDoc();
      return;
    }
    this.home.el.classList.add("hidden");
  }

  async closeDoc(silent = false) {
    const ds = this.doc;
    if (!ds) return;
    this.doc = null;
    await ds.close();
    this.home.el.classList.remove("hidden");
    const refreshed = this.home.refresh();
    await slideOut(ds.el);
    ds.el.remove();
    await refreshed;
    if (!silent && ds.rec.modified) toast("Değişiklikler bu telefonda saklandı.", 2200);
    if (this._updateWaiting) this.offerUpdate();
  }

  // ------------------------------------------------------------ çevrimdışı ve güncelleme
  async registerSW() {
    if (!("serviceWorker" in navigator)) return;
    // ilk kurulumda (sayfayı henüz bir service worker yönetmiyorken) "yeni sürüm" denmez
    const hadController = !!navigator.serviceWorker.controller;
    try {
      this.reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
      const watch = (w) => {
        if (!w) return;
        w.addEventListener("statechange", () => {
          if (w.state === "installed" && hadController) {
            this._updateWaiting = w;
            if (!this.doc) this.offerUpdate();
          }
        });
      };
      if (this.reg.waiting && hadController) {
        this._updateWaiting = this.reg.waiting;
        this.offerUpdate();
      }
      this.reg.addEventListener("updatefound", () => watch(this.reg.installing));
      let reloading = false;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (reloading || !this._wantReload) return;
        reloading = true;
        location.reload();
      });
    } catch (e) {
      console.warn("service worker", e);
    }
  }

  async checkUpdate(verbose = false) {
    if (!this.reg) return verbose && toast("Güncelleme denetlenemedi.");
    try {
      await this.reg.update();
      if (!this.reg.installing && !this.reg.waiting && verbose) toast("Uygulama güncel.");
      if (this.reg.installing && verbose) toast("Güncelleme indiriliyor…");
    } catch {
      if (verbose) toast("İnternet bağlantısı yok; güncelleme denetlenemedi.");
    }
  }

  offerUpdate() {
    if (this._offered || !this._updateWaiting) return;
    this._offered = true;
    const bar = h("div", { class: "banner", style: { position: "fixed", left: "12px", right: "12px", bottom: "calc(16px + var(--sab))", borderRadius: "14px", zIndex: 90,
      background: "var(--surface)", color: "var(--text)", boxShadow: "0 6px 24px rgba(0,0,0,0.2)" } },
    h("div", { class: "grow" }, "Zeko PDF'in yeni sürümü hazır."),
    h("button", { onclick: () => {
      this._wantReload = true;
      this._updateWaiting.postMessage({ type: "SKIP_WAITING" });
      bar.remove();
    } }, "Yeniden başlat"),
    h("button", { class: "x", onclick: () => bar.remove() }, "Sonra"));
    document.body.append(bar);
  }
}

/** Ekranı sağa kaydırarak kapatır; hareketi azalt ayarı açıksa hemen. */
function slideOut(el) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();
  return new Promise((resolve) => {
    el.classList.remove("enter");
    el.classList.add("leave");
    el.addEventListener("animationend", () => resolve(), { once: true });
    setTimeout(resolve, 400);
  });
}

const app = new App();
window.__zeko = app;
app.start();
