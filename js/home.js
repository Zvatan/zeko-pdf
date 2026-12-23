// Ana ekran: işlem kartları, son dosyalar, motor durumu, tercihler ve hakkında.
import { engine } from "./engine.js";
import * as store from "./store.js";
import { VERSION, BUILD } from "./build-info.js";
import { h, icon, iconBtn, menu, sheet, field, segmented, checkRow, toast, confirmBox, promptBox, errorBox, humanSize, fmtDate,
  pickFiles, PDF_ACCEPT } from "./ui.js";
import { offerFiles, safeName } from "./share.js";

export const SOURCE_URL = "https://github.com/Zvatan/zeko-pdf";

export class Home {
  constructor(app) {
    this.app = app;
    this.status = h("div", { class: "engine-note hidden" });
    this.list = h("div");
    // Üstte iki büyük eylem (PDF aç, Belge tara), altında renkli ikon karolu araç kartları
    const hero = (cls, ic, label, sub, fn) => h("button", { class: `${cls} hero`, onclick: fn },
      h("span", { class: "hero-ic" }, icon(ic)), h("b", {}, label), h("span", { class: "hero-sub" }, sub));
    const card = (cls, ic, label, fn) => h("button", { class: `card ${cls}`, onclick: fn }, h("span", { class: "tile" }, icon(ic)), h("b", {}, label));
    this.el = h("div", { class: "screen" },
      h("div", { class: "home-scroll" },
        h("div", { class: "home-head" }, h("img", { src: "icons/logo.png", alt: "" }), h("h1", {}, "Zeko PDF"),
          iconBtn("cog", "Tercihler", () => this.settings())),
        this.status,
        h("div", { class: "hero-row" },
          hero("open-card", "folderOpenOutline", "PDF aç", "Dosyalar, iCloud Drive", () => this.openPicker()),
          hero("card scan", "documentScan", "Belge tara", "Kamera ya da fotoğraf", () => app.scanner.start(app))),
        h("div", { class: "section-title" }, "Araçlar"),
        h("div", { class: "cards" },
          card("images", "imageMultipleOutline", "Resimlerden PDF", () => app.convert.imagesToPdf(app)),
          card("merge", "callMerge", "PDF birleştir", () => app.convert.merge(app)),
          card("word", "fileWordOutline", "PDF'ten Word", () => app.convert.wordFromFile()),
          card("excel", "fileExcelOutline", "PDF'ten Excel", () => app.convert.excelFromFile()),
          card("compare wide", "fileCompare", "PDF karşılaştır", () => app.convert.compare(null))),
        h("div", { class: "section-title" }, h("span", { class: "grow" }, "Son dosyalar")),
        this.list,
        h("div", { class: "home-foot" },
          h("span", { class: "priv" }, icon("lockOutline", "xs"), "Dosyalarınız yalnızca bu telefonda saklanır; hiçbir sunucuya gönderilmez."), h("br"),
          h("a", { href: "#", onclick: (e) => { e.preventDefault(); this.about(); } }, `Zeko PDF ${VERSION} · Hakkında ve lisanslar`))));
  }

  async openPicker() {
    const files = await pickFiles({ accept: `${PDF_ACCEPT},image/*` });
    if (files.length) this.app.openFile(files[0]);
  }

  /** iPhone Safari sekmesinde: önce ana ekrana ekleme adımları (ana ekran uygulamasının depolaması Safari'den
   * ayrıdır; motor Safari'de indirilirse ana ekrandan açınca yeniden iner). */
  showInstallGuide(onContinue) {
    const step = (n, text, ic) => h("div", { class: "mi" }, h("b", { style: { width: "22px", color: "var(--accent)" } }, n),
      h("span", { class: "mi-text" }, text), ic ? icon(ic) : null);
    this.status.classList.remove("hidden");
    this.status.style.display = "block";
    this.status.replaceChildren(
      h("b", { style: { color: "var(--text)", fontSize: "15px" } }, "Uygulama olarak kurun"),
      h("p", { class: "small", style: { margin: "4px 0 8px" } }, "Zeko PDF'i ana ekrandan açtığınızda tam ekran ve internetsiz çalışır."),
      h("div", { class: "menu", style: { marginBottom: "8px" } },
        step("1", "Safari'nin alt çubuğundaki Paylaş düğmesine dokunun", "exportVariant"),
        step("2", "“Ana Ekrana Ekle”yi seçin, sonra “Ekle”", "plus"),
        step("3", "Ana ekrandaki Zeko PDF simgesinden açın", null)),
      h("button", { class: "btn ghost", style: { minHeight: "36px", padding: "0 4px" }, onclick: () => { this.status.style.display = ""; onContinue(); } },
        "Kurmadan, tarayıcıda kullan"));
  }

  setEngineStatus(phase, firstRun) {
    if (phase === "ready" || phase === "error-hidden") {
      this.status.classList.add("hidden");
      return;
    }
    this.status.classList.remove("hidden");
    if (phase === "error") {
      this.status.replaceChildren(icon("alertCircleOutline", "s"), h("span", { class: "grow" }, "PDF motoru yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin."),
        h("button", { class: "btn", style: { minHeight: "34px" }, onclick: () => this.app.bootEngine() }, "Yeniden dene"));
      return;
    }
    const text = firstRun ? "İlk açılış: PDF motoru indiriliyor (yaklaşık 42 MB, bir kez; Wi-Fi önerilir). Sonra internetsiz çalışır." : "PDF motoru hazırlanıyor…";
    this.status.replaceChildren(h("span", {}, text), h("div", { class: "bar-track" }, h("div", { class: "bar-fill" })));
  }

  async refresh() {
    const docs = await store.listDocs();
    if (!docs.length) {
      this.list.replaceChildren(h("div", { class: "list" }, h("div", { class: "empty" }, icon("fileDocumentOutline"), h("b", {}, "Henüz belge yok"),
        h("span", {}, "“PDF aç” ile telefonunuzdaki bir PDF'i açın ya da “Belge tara” ile kâğıt bir belgeyi tarayın."))));
      return;
    }
    this.list.replaceChildren(h("div", { class: "list" }, docs.map((d) => {
      const thumb = h("div", { class: "thumb" });
      const tu = store.thumbUrl(d);
      if (tu) thumb.style.backgroundImage = `url(${tu})`;
      else thumb.append(icon("filePdfBox"));      // küçük resim henüz yok: PDF simgesi
      return h("div", { class: "row", onclick: () => this.app.openRecent(d) }, thumb,
        h("div", { class: "meta" }, h("b", {}, d.name),
          h("span", {}, `${fmtDate(d.updated || d.opened || d.created)} · ${humanSize(d.size)}`, d.modified ? h("span", { class: "badge" }, "Düzenlendi") : null)),
        h("button", { class: "icon-btn plain", "aria-label": "Diğer", onclick: (e) => { e.stopPropagation(); this.rowMenu(d); } }, icon("dotsHorizontal")));
    })));
  }

  async rowMenu(d) {
    const c = await menu([
      { label: "Aç", icon: "folderOpenOutline", value: "open" },
      { label: "Paylaş / Dosyalara kaydet", icon: "exportVariant", value: "share" },
      { label: "Yeniden adlandır", icon: "squareEditOutline", value: "rename" },
      "-",
      { label: "Telefondan kaldır", icon: "deleteOutline", danger: true, value: "delete" },
    ], { title: d.name });
    if (c === "open") this.app.openRecent(d);
    else if (c === "share") {
      const data = await store.getBytes(d.id);
      if (!data) return errorBox("Dosya bulunamadı.");
      offerFiles([{ name: d.name, data }], { title: "PDF" });
    } else if (c === "rename") {
      const n = await promptBox("Belgenin adı:", { title: "Yeniden adlandır", value: d.name.replace(/\.pdf$/i, "") });
      if (n) { await store.updateDoc(d.id, { name: `${safeName(n)}.pdf` }); this.refresh(); }
    } else if (c === "delete") {
      if (await confirmBox(`“${d.name}” bu telefondan kaldırılsın mı? (Dosyalar uygulamasındaki aslı etkilenmez.)`, { ok: "Kaldır", danger: true })) {
        await store.deleteDoc(d.id);
        this.refresh();
      }
    }
  }

  // ------------------------------------------------------------ tercihler
  async settings() {
    const s = store.getSettings();
    const info = await store.storageInfo();
    const docs = await store.listDocs();
    sheet((sh) => h("div", {},
      field("Yorumlarda görünen yazar adı", h("input", { class: "input", value: s.author, placeholder: "Adınız", autocomplete: "name",
        onchange: async (e) => { await store.saveSettings({ author: e.target.value.trim() }); engine.call("set_author", { author: e.target.value.trim() }).catch(() => {}); } })),
      field("Belge açılışta", segmented([["width", "Genişliğe sığdır"], ["page", "Sayfaya sığdır"]], s.zoom, (v) => store.saveSettings({ zoom: v }))),
      checkRow("Form alanlarını vurgula", s.showFields, (v) => store.saveSettings({ showFields: v })),
      h("div", { class: "menu-title" }, "Depolama"),
      h("div", { class: "menu" },
        h("div", { class: "mi" }, icon("cellphone"), h("span", { class: "mi-text" }, `${docs.length} belge`,
          h("small", {}, `Bu uygulama telefonda ${humanSize(info.used)} kullanıyor${info.persisted ? " (kalıcı)" : ""}`))),
        h("button", { class: "mi danger", onclick: async () => {
          if (!(await confirmBox("Telefondaki tüm Zeko PDF belgeleri silinsin mi? İmzalarınız ve ayarlarınız kalır. Dosyalar uygulamasındaki asılları etkilenmez.", { ok: "Hepsini sil", danger: true }))) return;
          await store.deleteAllDocs();
          sh.close();
          this.refresh();
          toast("Belgeler silindi.");
        } }, icon("deleteOutline"), h("span", { class: "mi-text" }, "Tüm belgeleri sil"))),
      h("div", { class: "menu-title" }, "Uygulama"),
      h("div", { class: "menu" },
        h("button", { class: "mi", onclick: () => { sh.close(); this.app.checkUpdate(true); } }, icon("restore"), h("span", { class: "mi-text" }, "Güncellemeleri denetle")),
        h("button", { class: "mi", onclick: () => { sh.close(); this.about(); } }, icon("informationOutline"), h("span", { class: "mi-text" }, "Hakkında ve lisanslar")))),
    { title: "Tercihler" });
  }

  about() {
    const comp = [
      ["MuPDF / PyMuPDF", "AGPL-3.0", "PDF çizimi, düzenleme, metin"],
      ["Pyodide (Python 3.13)", "MPL-2.0", "Masaüstü çekirdeğinin tarayıcıda çalışması"],
      ["tesseract.js", "Apache-2.0", "Metin tanıma (OCR)"],
      ["pdf2docx", "GPL-3.0", "PDF'ten Word"],
      ["python-docx, openpyxl, fontTools", "MIT", "Word / Excel yazma, yazı tipleri"],
      ["NumPy, OpenCV, lxml", "BSD / Apache-2.0", "PDF'ten Word yardımcıları"],
      ["Liberation, Carlito, Caladea, Dancing Script", "SIL OFL-1.1", "Yazı tipleri"],
      ["Material Design Icons", "Apache-2.0", "İkonlar"],
    ];
    sheet(() => h("div", {},
      h("div", { style: { display: "flex", alignItems: "center", gap: "12px", margin: "4px 0 12px" } },
        h("img", { src: "icons/logo.png", alt: "", style: { width: "56px", height: "56px" } }),
        h("div", {}, h("b", { style: { fontSize: "20px" } }, "Zeko PDF"), h("div", { class: "muted small" }, `Telefon sürümü ${VERSION} (${BUILD})`))),
      h("p", {}, "Masaüstü Zeko PDF'in telefon sürümü. Belgeler telefonda işlenir; hiçbir dosya sunucuya gönderilmez. İnternet yalnızca ilk kurulumda ve güncellemelerde gerekir."),
      h("div", { class: "hint-box" }, "Bu uygulama açık kaynak bileşenlerle yapılmıştır. MuPDF'in AGPL lisansı gereği uygulamanın kaynak kodu herkese açıktır: ",
        h("a", { href: SOURCE_URL, target: "_blank", rel: "noopener" }, SOURCE_URL)),
      h("div", { class: "menu-title" }, "Bileşenler ve lisanslar"),
      h("div", { class: "menu" }, comp.map(([n, l, u]) => h("div", { class: "mi" }, h("span", { class: "mi-text" }, n, h("small", {}, u)), h("span", { class: "val" }, l)))),
      h("p", { class: "small" }, "Office'ten PDF (Word/Excel/PowerPoint) Microsoft Office gerektirdiği için telefonda yoktur; iPhone'da Word/Excel uygulamasından “PDF olarak dışa aktar”ı kullanabilirsiniz."),
      h("p", { class: "small" }, "İmza aracı görsel imza ekler; nitelikli elektronik (sertifikalı) e-imza değildir.")),
    { title: "Hakkında" });
  }
}
