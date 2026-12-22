// Dönüştürme ve uzun işler: Word, Excel, resim, metin, OCR, sıkıştırma, karşılaştırma, resimlerden PDF, birleştirme.
// Uzun işler masaüstündeki gibi ayrı işçide çalışır ve iptal edilebilir.
import { engine, Cancelled } from "./engine.js";
import * as store from "./store.js";
import { h, icon, sheet, field, segmented, checkRow, toast, confirmBox, alertBox, errorBox, progress, pickFiles, promptBox,
  humanSize, PDF_ACCEPT, IMAGE_ACCEPT, iconBtn } from "./ui.js";
import { offerFiles, safeName } from "./share.js";
import { pageRange } from "./extras.js";
import { runOcr, ocrDownloadMB } from "./ocr.js";
import { readImageFile, isImageFile, isPdfFile } from "./images.js";

const DOCX_MB = 16;
const baseName = (name) => safeName((name || "belge").replace(/\.[^.]+$/, ""));

/** Uzun iş: ilerleme penceresi + iptal. */
async function runJob(title, job, args, { extra = [], firstNote = "" } = {}) {
  const p = progress(title, { cancel: true, message: firstNote || "Hazırlanıyor…" });
  try {
    return await engine.job(job, args, {
      extra, signal: p.signal,
      onPhase: (ph) => {
        if (ph === "engine") p.message(firstNote || "PDF motoru yükleniyor…");
        if (ph === "run") p.message("Çalışıyor…");
      },
      onProgress: (x) => p.set(x.done, x.total, x.msg || "Çalışıyor…"),
    });
  } catch (e) {
    if (e instanceof Cancelled || e.cancelled) {
      toast("İptal edildi.");
      return null;
    }
    await errorBox(`İşlem başarısız:\n${e.message || e}`);
    return null;
  } finally {
    p.close();
  }
}

/** Telefondan PDF seçtirir; parola gerekiyorsa sorar. Dönüş: {data, name, password} | null */
export async function pickPdf() {
  const files = await pickFiles({ accept: PDF_ACCEPT });
  if (!files.length) return null;
  const f = files[0];
  if (!isPdfFile(f)) {
    await errorBox("Lütfen bir PDF dosyası seçin.");
    return null;
  }
  const data = new Uint8Array(await f.arrayBuffer());
  const password = await askPasswordIfNeeded(data, f.name);
  if (password === false) return null;
  return { data, name: f.name, password: password || null };
}

/** PDF parola istiyorsa sorar. Dönüş: parola | "" (gerekmez) | false (vazgeçildi) */
export async function askPasswordIfNeeded(data, name) {
  let pw = null;
  for (let attempt = 0; ; attempt++) {
    const r = await engine.call("probe", { data, password: pw }).catch((e) => ({ error: e }));
    if (r.error) {
      await errorBox(r.error.message || String(r.error));
      return false;
    }
    if (!r.needs_password) return pw || "";
    pw = await promptBox(attempt ? "Parola yanlış. Yeniden deneyin:" : `“${name}” parola korumalı. Parolayı girin:`, { title: "Parola", type: "password" });
    if (!pw) return false;
  }
}

async function jobInput(ds) {
  const r = await ds.call("job_input");
  return r ? { data: r.data, password: r.password || null } : null;
}

export const convert = {
  // ---------------------------------------------------------------- Word
  async toWord(ds, src = null) {
    if (ds) {
      if (!(await ds.allowed("copy", "içerik kopyalama"))) return;
      const chk = await ds.call("text_checks");
      if (chk && !chk.has_visible_text && !(await confirmBox("Bu PDF taranmış bir belge gibi görünüyor (sayfalarda yazı değil resim var).\nWord belgesinde sayfalar resim olarak yer alır; metni düzenleyemezsiniz.\n\nYine de dönüştürülsün mü?", { ok: "Dönüştür" }))) return;
      src = await jobInput(ds);
      if (!src) return;
      src.name = ds.rec.name;
    }
    const firstNote = (await isCached("docx")) ? "" : `İlk kullanımda Word dönüştürücüsü indirilir (yaklaşık ${DOCX_MB} MB).`;
    const r = await runJob("PDF Word'e dönüştürülüyor", "pdf2docx", { data: src.data, password: src.password }, { extra: ["docx"], firstNote });
    if (!r) return;
    markCached("docx");
    offerFiles([{ name: `${baseName(src.name)}.docx`, data: r.data }], { title: "Word belgesi hazır",
      note: "Karmaşık sayfalarda düzen birebir korunmayabilir." });
  },

  async wordFromFile() {
    const src = await pickPdf();
    if (src) await this.toWord(null, src);
  },

  // ---------------------------------------------------------------- Excel
  async toExcel(ds, src = null) {
    if (ds) {
      if (!(await ds.allowed("copy", "içerik kopyalama"))) return;
      const chk = await ds.call("text_checks");
      if (chk && !chk.has_text) {
        return alertBox("Bu PDF'te okunabilir metin yok: taranmış bir belge ya da yazılar çizim olarak kaydedilmiş.\nÖnce Araçlar > Metin tanıma (OCR) uygulayın, sonra yeniden deneyin.");
      }
      src = await jobInput(ds);
      if (!src) return;
      src.name = ds.rec.name;
    }
    const r = await runJob("PDF Excel'e dönüştürülüyor", "pdf2xlsx", { data: src.data, password: src.password });
    if (!r) return;
    const note = r.fallback ? "Belgede tablo bulunamadı; sayfa metni satır satır aktarıldı." : r.tables > 1 ? `${r.tables} tablo aktarıldı.` : "Tablo aktarıldı.";
    offerFiles([{ name: `${baseName(src.name)}.xlsx`, data: r.data }], { title: "Excel dosyası hazır", note });
  },

  async excelFromFile() {
    const src = await pickPdf();
    if (src) await this.toExcel(null, src);
  },

  // ---------------------------------------------------------------- resim
  async toImages(ds, pagesPreset = null) {
    const n = ds.pages.length;
    const pr = pageRange(n, ds.viewer.curPage);
    if (pagesPreset) pr.setRange(pagesPreset.map((p) => p + 1).join(", "));
    const st = { fmt: "jpg", dpi: 150 };
    const go = await new Promise((resolve) => {
      sheet((sh) => {
        sh.setFoot([{ label: "Hazırla", primary: true, onClick: () => {
          try { st.pages = pr.pages(); } catch (e) { return errorBox(e.message); }
          sh.close(true);
        } }]);
        return h("div", {},
          field("Biçim", segmented([["jpg", "JPG (küçük dosya)"], ["png", "PNG (kayıpsız)"]], st.fmt, (v) => (st.fmt = v))),
          field("Çözünürlük", h("select", { class: "input", onchange: (e) => (st.dpi = +e.target.value) },
            [72, 96, 150, 200, 300, 600].map((d) => h("option", { value: d, selected: d === st.dpi }, `${d} dpi`)))),
          field("Sayfalar", pr.el),
          h("p", { class: "small" }, "Resimler hazırlanınca Paylaş penceresinden “Resimleri Kaydet” ile Fotoğraflar'a ya da Dosyalar'a kaydedebilirsiniz."));
      }, { title: "Sayfaları resim olarak kaydet" }).done.then(resolve);
    });
    if (!go) return;
    const src = await jobInput(ds);
    if (!src) return;
    const r = await runJob("Sayfalar resme dönüştürülüyor", "pdf2images", { data: src.data, password: src.password, pages: st.pages, dpi: st.dpi,
      fmt: st.fmt, quality: 90, base: baseName(ds.rec.name) });
    if (!r) return;
    offerFiles(r.files, { title: `${r.files.length} resim hazır` });
  },

  // ---------------------------------------------------------------- metin
  async toText(ds) {
    const text = await ds.call("to_text");
    if (text === null) return;
    if (!text.trim()) return alertBox("Belgede metin bulunamadı. Taranmış bir belgeyse önce Metin tanıma (OCR) uygulayın.");
    const data = new TextEncoder().encode("\ufeff" + text.replace(/\f/g, ""));
    offerFiles([{ name: `${baseName(ds.rec.name)}.txt`, data }], { title: "Metin dosyası hazır" });
  },

  // ---------------------------------------------------------------- OCR
  async ocr(ds) {
    if (!(await ds.allowed("modify", "değişiklik"))) return;
    const n = ds.pages.length;
    const pr = pageRange(n, ds.viewer.curPage);
    const st = { lang: "tur+eng", quality: "fast", dpi: 300, skip: true };
    const size = h("p", { class: "small" });
    const upd = () => { size.textContent = `İlk kullanımda yaklaşık ${Math.round(ocrDownloadMB(st.lang, st.quality))} MB dil verisi indirilir (sonra çevrimdışı çalışır).`; };
    upd();
    const go = await new Promise((resolve) => {
      sheet((sh) => {
        sh.setFoot([{ label: "Başlat", primary: true, onClick: () => {
          try { st.pages = pr.pages(); } catch (e) { return errorBox(e.message); }
          sh.close(true);
        } }]);
        return h("div", {},
          h("p", {}, "Taranmış sayfalardaki yazı tanınır ve görünmez bir metin katmanı olarak eklenir. Böylece belge aranabilir, metni seçilip kopyalanabilir. Görünüm değişmez."),
          field("Dil", h("select", { class: "input", onchange: (e) => { st.lang = e.target.value; upd(); } },
            [["tur+eng", "Türkçe + İngilizce"], ["tur", "Türkçe"], ["eng", "İngilizce"]].map(([v, l]) => h("option", { value: v }, l)))),
          field("Kalite", segmented([["fast", "Hızlı"], ["best", "Hassas (daha yavaş)"]], st.quality, (v) => { st.quality = v; upd(); })),
          field("Çözünürlük", h("select", { class: "input", onchange: (e) => (st.dpi = +e.target.value) },
            [[300, "300 dpi (önerilen)"], [200, "200 dpi (hızlı)"], [400, "400 dpi (küçük yazılar)"]].map(([v, l]) => h("option", { value: v }, l)))),
          field("Sayfalar", pr.el),
          checkRow("Zaten metin içeren sayfaları atla", true, (v) => (st.skip = v)),
          size);
      }, { title: "Metin tanıma (OCR)" }).done.then(resolve);
    });
    if (!go) return;
    await ds.app.fonts.ensure();
    const p = progress("Metin tanınıyor (OCR)", { cancel: true });
    let r = null;
    try {
      r = await runOcr({ pages: st.pages, lang: st.lang, quality: st.quality, dpi: st.dpi, skipText: st.skip, signal: p.signal,
        onProgress: (d, t, m) => p.set(d, t, m) });
    } catch (e) {
      p.close();
      if (e.name === "AbortError") return toast("İptal edildi; belge değiştirilmedi.");
      return errorBox(`Metin tanıma başarısız:\n${e.message || e}`);
    }
    p.close();
    if (!r.pages) {
      return alertBox(r.skipped ? "Seçili sayfaların hepsinde zaten metin vardı; değişiklik yapılmadı.\nYine de tanıma yapmak için “Zaten metin içeren sayfaları atla” seçeneğini kaldırın."
        : "Sayfalarda tanınacak yazı bulunamadı.");
    }
    ds.info.textless = false;
    ds._banners();
    await alertBox(`${r.pages} sayfada metin tanındı. Artık belgede arama yapabilir ve metni kopyalayabilirsiniz.`, "Metin tanıma");
  },

  // ---------------------------------------------------------------- sıkıştırma
  async compress(ds) {
    let preset = "orta";
    const go = await new Promise((resolve) => {
      sheet((sh) => {
        sh.setFoot([{ label: "Sıkıştır", primary: true, onClick: () => sh.close(true) }]);
        const opts = [["yuksek", "Yüksek kalite (150 dpi)", "Az küçülme"], ["orta", "Dengeli (110 dpi)", "Önerilen"], ["dusuk", "En küçük dosya (72 dpi)", "Ekranda okuma için"]];
        const list = h("div", { class: "menu" });
        const draw = () => list.replaceChildren(...opts.map(([k, t, s]) => h("button", { class: "mi", onclick: () => { preset = k; draw(); } },
          icon(preset === k ? "checkCircleOutline" : "checkboxBlankCircleOutline"), h("span", { class: "mi-text" }, t, h("small", {}, s)))));
        draw();
        return h("div", {}, h("p", {}, "Resimler yeniden örneklenir, kullanılmayan veriler temizlenir. Sonuç belgeye uygulanır; beğenmezseniz Geri al ile dönebilirsiniz."), list);
      }, { title: "PDF sıkıştır" }).done.then(resolve);
    });
    if (!go) return;
    const src = await jobInput(ds);
    if (!src) return;
    const r = await runJob("PDF sıkıştırılıyor", "compress", { data: src.data, password: src.password, preset });
    if (!r) return;
    const b = r.before;
    const a = r.after;
    if (a >= b * 0.98) return alertBox(`Belge zaten iyi sıkıştırılmış; anlamlı bir küçülme sağlanamadı (${humanSize(b)}).`);
    if (await ds.edit("replace_bytes", { data: r.data, label: "Sıkıştırma" })) {
      await alertBox(`Dosya boyutu ${humanSize(b)} → ${humanSize(a)} (%${100 - Math.floor((a * 100) / Math.max(b, 1))} küçüldü).\nPaylaşırken küçük hali gönderilir.`, "Sıkıştırma");
    }
  },

  // ---------------------------------------------------------------- karşılaştırma
  async compare(ds = null) {
    const items = { old: null, new: null };
    if (ds) {
      const src = await jobInput(ds);
      if (src) items.old = { ...src, name: ds.rec.name, current: true };
    }
    const go = await new Promise((resolve) => {
      sheet((sh) => {
        const row = (key, label) => {
          const b = h("button", { class: "mi", onclick: async () => {
            const f = await pickPdf();
            if (!f) return;
            items[key] = f;
            render();
          } }, icon("filePdfBox"), h("span", { class: "mi-text" }, label, h("small", {}, items[key]?.name || "PDF seçin")), icon("chevronRight", "chev"));
          return b;
        };
        const box = h("div");
        const render = () => {
          box.replaceChildren(h("div", { class: "menu" }, row("old", "Eski PDF"), row("new", "Yeni PDF")));
          sh.setFoot([{ label: "Karşılaştır", primary: true, disabled: !(items.old && items.new), onClick: () => sh.close(true) }]);
        };
        render();
        return h("div", {}, h("p", {}, "Örneğin bir carinin önceki ve güncel ekstresi. Tablolu belgelerde ana tablonun satırları, tablosuz belgelerde metin satırları karşılaştırılır."), box);
      }, { title: "PDF karşılaştır" }).done.then(resolve);
    });
    if (!go) return;
    const r = await runJob("Belgeler karşılaştırılıyor", "compare", {
      old: { data: items.old.data, password: items.old.password, name: items.old.name },
      new: { data: items.new.data, password: items.new.password, name: items.new.name } });
    if (!r) return;
    showCompare(r, items.old.name, items.new.name);
  },

  // ---------------------------------------------------------------- resimlerden PDF
  async imagesToPdf(app, initial = null) {
    let files = initial || (await pickFiles({ accept: IMAGE_ACCEPT, multiple: true }));
    if (!files?.length) return;
    files = files.filter(isImageFile);
    if (!files.length) return errorBox("Seçilen dosyalar resim değil.");
    const p = progress("Resimler okunuyor");
    const imgs = [];
    try {
      for (let k = 0; k < files.length; k++) {
        p.set(k, files.length, files[k].name);
        imgs.push(await readImageFile(files[k]));
      }
    } catch (e) {
      p.close();
      return errorBox(e);
    }
    p.close();
    const st = { fit: "a4", margin: 0 };
    const go = await new Promise((resolve) => {
      sheet((sh) => {
        const list = h("div", { class: "menu" });
        const draw = () => {
          list.replaceChildren(...imgs.map((im, k) => h("div", { class: "mi" },
            h("img", { src: URL.createObjectURL(new Blob([im.data], { type: im.type })), style: { width: "40px", height: "40px", objectFit: "cover", borderRadius: "6px" } }),
            h("span", { class: "mi-text" }, `${k + 1}. ${im.name}`, h("small", {}, `${im.w}×${im.h}`)),
            iconBtn("chevronUp", "Yukarı", () => { if (k > 0) { [imgs[k - 1], imgs[k]] = [imgs[k], imgs[k - 1]]; draw(); } }, "plain"),
            iconBtn("close", "Çıkar", () => { imgs.splice(k, 1); draw(); if (!imgs.length) sh.close(false); }, "plain"))));
        };
        draw();
        sh.setFoot([{ label: "Ekle", onClick: async () => {
          const more = (await pickFiles({ accept: IMAGE_ACCEPT, multiple: true })).filter(isImageFile);
          for (const f of more) imgs.push(await readImageFile(f).catch(() => null));
          for (let k = imgs.length - 1; k >= 0; k--) if (!imgs[k]) imgs.splice(k, 1);
          draw();
        } }, { label: "PDF oluştur", primary: true, onClick: () => sh.close(true) }]);
        return h("div", {}, h("p", {}, "Her resim bir sayfa olur."), list,
          field("Sayfa boyutu", segmented([["a4", "A4'e sığdır"], ["original", "Resmin boyutunda"]], st.fit, (v) => (st.fit = v))),
          field("Kenar boşluğu", h("select", { class: "input", onchange: (e) => (st.margin = +e.target.value) },
            [0, 10, 20, 36, 54, 72].map((m) => h("option", { value: m }, m ? `${m} pt` : "Yok")))));
      }, { title: "Resimlerden PDF" }).done.then(resolve);
    });
    if (!go || !imgs.length) return;
    const name = imgs.length === 1 ? `${baseName(imgs[0].name)}.pdf` : `Resimler ${new Date().toLocaleDateString("tr-TR")}.pdf`;
    const pr = progress("PDF oluşturuluyor");
    try {
      const info = await engine.call("open_converted", { items: imgs.map((im) => ({ data: im.data, name: im.name })), name, fit: st.fit, margin: st.margin });
      pr.close();
      await app.adoptOpened(info, name, true);
    } catch (e) {
      pr.close();
      errorBox(e);
    }
  },

  // ---------------------------------------------------------------- birleştirme
  async merge(app) {
    const items = [];
    const add = async () => {
      const files = await pickFiles({ accept: `${PDF_ACCEPT},image/*`, multiple: true });
      for (const f of files) {
        if (isImageFile(f)) {
          const im = await readImageFile(f).catch(() => null);
          if (im) items.push({ name: im.name, data: im.data });
        } else if (isPdfFile(f)) {
          const data = new Uint8Array(await f.arrayBuffer());
          const pw = await askPasswordIfNeeded(data, f.name);
          if (pw === false) continue;
          items.push({ name: f.name, data, password: pw || null });
        }
      }
    };
    await add();
    if (!items.length) return;
    const go = await new Promise((resolve) => {
      sheet((sh) => {
        const list = h("div", { class: "menu" });
        const draw = () => {
          list.replaceChildren(...items.map((it, k) => h("div", { class: "mi" }, icon(isPdfName(it.name) ? "filePdfBox" : "fileImageOutline"),
            h("span", { class: "mi-text" }, `${k + 1}. ${it.name}`, h("small", {}, humanSize(it.data.byteLength))),
            iconBtn("chevronUp", "Yukarı", () => { if (k > 0) { [items[k - 1], items[k]] = [items[k], items[k - 1]]; draw(); } }, "plain"),
            iconBtn("close", "Çıkar", () => { items.splice(k, 1); draw(); }, "plain"))));
          sh.setFoot([{ label: "Dosya ekle", onClick: async () => { await add(); draw(); } },
            { label: "Birleştir", primary: true, disabled: items.length < 2, onClick: () => sh.close(true) }]);
        };
        draw();
        return h("div", {}, h("p", {}, "Dosyalar bu sırayla birleştirilir. Sonuç yeni bir belge olarak açılır."), list);
      }, { title: "PDF birleştir" }).done.then(resolve);
    });
    if (!go) return;
    const pr = progress("PDF'ler birleştiriliyor");
    try {
      const name = "Birleştirilmiş.pdf";
      const info = await engine.call("merge", { items, name }, { onProgress: (x) => pr.set(x.done, x.total, x.msg) });
      pr.close();
      await app.adoptOpened(info, name, true);
    } catch (e) {
      pr.close();
      errorBox(e);
    }
  },
};

const isPdfName = (n) => /\.pdf$/i.test(n);

function showCompare(r, oldName, newName) {
  const c = r.counts || {};
  sheet((sh) => {
    const body = h("div");
    body.append(h("p", { class: "small" }, `Eski: ${oldName} (${r.old_rows} satır)`, h("br"), `Yeni: ${newName} (${r.new_rows} satır)`));
    body.append(h("div", { class: "cmp-summary" },
      h("div", { class: "cmp-add" }, h("b", {}, c.added || 0), "Eklendi"),
      h("div", { class: "cmp-del" }, h("b", {}, c.removed || 0), "Silindi"),
      h("div", { class: "cmp-chg" }, h("b", {}, c.changed || 0), "Değişti")));
    if (!r.diffs.length) body.append(h("div", { class: "empty" }, "Fark bulunamadı; belgeler aynı."));
    const LIMIT = 400;
    for (const d of r.diffs.slice(0, LIMIT)) {
      const cls = { added: "cmp-add", removed: "cmp-del", changed: "cmp-chg" }[d.kind];
      const label = { added: "Eklendi", removed: "Silindi", changed: "Değişti" }[d.kind];
      const row = h("div", { class: `cmp-row ${cls}` }, h("div", { class: "k" }, label +
        (d.new_page ? ` · yeni s.${d.new_page}` : d.old_page ? ` · eski s.${d.old_page}` : "")));
      if (r.mode === "table") {
        const cells = h("div", { class: "cells" });
        const vals = d.kind === "removed" ? d.old : d.new;
        (vals || []).forEach((v, k) => {
          if (!v && !(d.kind === "changed" && d.cols.includes(k))) return;
          const ch = d.kind === "changed" && d.cols.includes(k);
          cells.append(h("span", { class: ch ? "c" : "" }, `${r.header[k] ? r.header[k] + ": " : ""}${ch ? `${d.old[k] || "—"} → ${v || "—"}` : v}`));
        });
        row.append(cells);
      } else {
        row.append(h("div", {}, d.kind === "changed" ? `${d.old[0]}\n→ ${d.new[0]}` : (d.new || d.old || [""])[0]));
        row.lastChild.style.whiteSpace = "pre-wrap";
      }
      body.append(row);
    }
    if (r.diffs.length > LIMIT) body.append(h("p", { class: "small" }, `İlk ${LIMIT} fark gösteriliyor; tamamı Excel dosyasında.`));
    sh.setFoot([{ label: "Excel'e kaydet", primary: true, onClick: () => offerFiles([{ name: `Karşılaştırma ${baseName(newName)}.xlsx`, data: r.xlsx }], { title: "Karşılaştırma dosyası hazır" }) }]);
    return body;
  }, { title: "Karşılaştırma sonucu", full: true });
}

// ---------------------------------------------------------------- ilk kullanım indirmesi bilgisi
async function isCached(key) {
  return !!(store.getSettings().cached || {})[key];
}
function markCached(key) {
  store.saveSettings({ cached: { ...(store.getSettings().cached || {}), [key]: true } });
}

void Cancelled;
