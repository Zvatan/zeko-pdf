// Belge komutları: özellikler, güvenlik, yer imleri, yorum listesi, sayfa numarası, filigran, kırpma,
// karartma, form (masaüstü mainwindow.py komutlarıyla aynı seçenekler).
import * as store from "./store.js";
import { h, icon, sheet, field, segmented, rangeRow, swatchRow, checkRow, toast, confirmBox, promptBox, errorBox, alertBox,
  humanSize, progress, fmtDate } from "./ui.js";
import { fontLabel } from "./tools.js";

// ---------------------------------------------------------------- sayfa aralığı
export function parseRanges(text, n) {
  const out = [];
  const t = (text || "").replace(/;/g, ",").trim();
  if (!t) throw new Error("Sayfa aralığı boş.");
  for (let part of t.split(",")) {
    part = part.trim();
    if (!part) continue;
    let a;
    let b;
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) {
      a = m[1] ? +m[1] : 1;
      b = m[2] ? +m[2] : n;
    } else if (/^\d+$/.test(part)) {
      a = b = +part;
    } else {
      throw new Error(`Anlaşılamayan sayfa aralığı: '${part}'`);
    }
    if (a < 1 || b > n || a > b) throw new Error(`Geçersiz aralık: '${part}' (belgede ${n} sayfa var)`);
    out.push([a - 1, b - 1]);
  }
  if (!out.length) throw new Error("Sayfa aralığı boş.");
  return out;
}

export function rangesToPages(ranges) {
  const seen = new Set();
  const out = [];
  for (const [a, b] of ranges) for (let p = a; p <= b; p++) if (!seen.has(p)) { seen.add(p); out.push(p); }
  return out;
}

/** Tümü / bu sayfa / aralık seçimi. pages() hatalı aralıkta Error fırlatır. */
export function pageRange(n, current, { allowCurrent = true, initial = "all" } = {}) {
  let mode = initial;
  const inp = h("input", { class: "input", placeholder: `ör. 1-3, 5, 8-${n}`, inputmode: "numeric", style: { marginTop: "8px" },
    oninput: () => { if (mode !== "range") { mode = "range"; seg.querySelectorAll("button").forEach((b, k) => b.classList.toggle("on", k === opts.length - 1)); } } });
  const opts = [["all", "Tümü"], ...(allowCurrent ? [["cur", `Bu sayfa (${current + 1})`]] : []), ["range", "Aralık"]];
  const seg = segmented(opts, mode, (m) => { mode = m; inp.classList.toggle("hidden", m !== "range"); if (m === "range") inp.focus(); });
  inp.classList.toggle("hidden", mode !== "range");
  return {
    el: h("div", {}, seg, inp),
    pages() {
      if (mode === "all") return [...Array(n).keys()];
      if (mode === "cur") return [current];
      return rangesToPages(parseRanges(inp.value, n));
    },
    setRange(text) { mode = "range"; inp.value = text; inp.classList.remove("hidden"); seg.querySelectorAll("button").forEach((b, k) => b.classList.toggle("on", k === opts.length - 1)); },
  };
}

function fontSelect(app, value, onChange) {
  const fams = app.fontFamilies || ["Liberation Sans"];
  const v = value === "Arial" ? "Liberation Sans" : value;
  return h("select", { class: "input", onchange: (e) => onChange(e.target.value) },
    fams.map((f) => h("option", { value: f, selected: f === v }, fontLabel(f))));
}

const pdfDate = (s) => {
  s = (s || "").replace("D:", "");
  if (s.length >= 8 && /^\d{8}/.test(s)) {
    let out = `${s.slice(6, 8)}.${s.slice(4, 6)}.${s.slice(0, 4)}`;
    if (s.length >= 12 && /^\d{4}$/.test(s.slice(8, 12))) out += ` ${s.slice(8, 10)}:${s.slice(10, 12)}`;
    return out;
  }
  return s;
};

export const extras = {
  // ---------------------------------------------------------------- özellikler
  async properties(ds) {
    const info = await ds.call("doc_info");
    if (!info) return;
    const m = info.meta || {};
    const vals = { title: m.title || "", author: m.author || "", subject: m.subject || "", keywords: m.keywords || "" };
    const inp = (k) => h("input", { class: "input", value: vals[k], oninput: (e) => (vals[k] = e.target.value) });
    const row = (k, v) => h("div", { class: "mi" }, h("span", { class: "mi-text" }, h("small", {}, k), v || "—"));
    sheet((sh) => {
      sh.setFoot([{ label: "Kaydet", primary: true, onClick: async () => {
        sh.close();
        if (Object.entries(vals).every(([k, v]) => (m[k] || "") === v)) return;
        await ds.edit("set_metadata", { meta: vals });
      } }]);
      return h("div", {},
        field("Başlık", inp("title")), field("Yazar", inp("author")), field("Konu", inp("subject")), field("Anahtar kelimeler", inp("keywords")),
        h("div", { class: "menu-title" }, "Bilgiler"),
        h("div", { class: "menu" },
          row("Dosya", ds.rec.name), row("Boyut", humanSize(ds.rec.size)), row("Sayfa sayısı", String(info.page_count)),
          row("Sayfa boyutu (1. sayfa)", `${info.size_mm[0]} × ${info.size_mm[1]} mm`), row("PDF sürümü", m.format),
          row("Oluşturan", m.creator), row("Üretici", m.producer), row("Şifreleme", m.encryption || "Yok"),
          row("Oluşturma tarihi", pdfDate(m.creationDate)), row("Değiştirme tarihi", pdfDate(m.modDate)),
          row("Telefona eklenme", ds.rec.created ? fmtDate(ds.rec.created) : "")));
    }, { title: "Belge özellikleri" });
  },

  // ---------------------------------------------------------------- güvenlik
  async security(ds) {
    const info = await ds.call("doc_info");
    if (!info) return;
    if (info.encrypted && !info.owner_unlocked && info.restricted) {
      return errorBox("Güvenlik ayarlarını değiştirmek için önce sahip parolasıyla kilidi açın (menü > Kısıtlamaları kaldır).");
    }
    let mode = "set";
    const st = { user: "", user2: "", owner: "", perms: { print: true, copy: true, edit: false, annot: true, assemble: false } };
    const pw = (k, ph) => h("input", { class: "input", type: "password", autocomplete: "new-password", placeholder: ph, oninput: (e) => (st[k] = e.target.value) });
    const setBox = h("div", {},
      field("Açma parolası", pw("user", "Belgeyi açmak için gerekir")),
      field("Açma parolası (tekrar)", pw("user2", "")),
      field("İzin (sahip) parolası", pw("owner", "İzinleri kısıtlamak için")),
      h("div", { class: "menu-title" }, "İzin verilenler"),
      checkRow("Yazdırma", true, (v) => (st.perms.print = v)), checkRow("Metin kopyalama", true, (v) => (st.perms.copy = v)),
      checkRow("İçerik düzenleme", false, (v) => (st.perms.edit = v)), checkRow("Yorum ekleme ve form doldurma", true, (v) => (st.perms.annot = v)),
      checkRow("Sayfa ekleme/silme/döndürme", false, (v) => (st.perms.assemble = v)),
      h("div", { class: "hint-box" }, "İzinler yalnızca “izin parolası” girilirse uygulanır. Şifreleme: AES-256. Değişiklik, belge kaydedildiğinde ya da paylaşıldığında geçerli olur."));
    sheet((sh) => {
      sh.setFoot([{ label: "Uygula", primary: true, onClick: async () => {
        if (mode === "set") {
          if (st.user !== st.user2) return errorBox("Açma parolaları birbiriyle aynı değil.");
          if (!st.user && !st.owner) return errorBox("En az bir parola girin.");
          if (st.owner && st.owner === st.user) return errorBox("İzin parolası, açma parolasından farklı olmalı; aksi halde kısıtlamalar işe yaramaz.");
        }
        sh.close();
        const r = await ds.edit("set_security", mode === "remove" ? { remove: true } : { user_pw: st.user, owner_pw: st.owner, perms: st.perms });
        if (!r) return;
        const msg = mode === "remove" ? "Parola kaldırılacak." : "Parola ayarlandı.";
        if (await confirmBox(`${msg} Değişikliğin geçerli olması için belge kaydedilmeli. Şimdi kaydedilsin mi?`, { ok: "Kaydet" })) ds.save();
      } }]);
      return h("div", {},
        h("p", {}, info.encrypted ? "Belge şu anda parolalı / şifreli." : "Belge şu anda parolasız."),
        info.encrypted ? segmented([["set", "Parola koy / değiştir"], ["remove", "Parolayı kaldır"]], mode, (m) => { mode = m; setBox.classList.toggle("hidden", m === "remove"); }) : null,
        h("div", { style: { height: "6px" } }), setBox);
    }, { title: "Parola ve güvenlik" });
  },

  // ---------------------------------------------------------------- yer imleri ve yorumlar
  async outline(ds) {
    const toc = await ds.call("outline");
    if (!toc) return;
    sheet((sh) => {
      if (!toc.length) return h("div", { class: "empty" }, "Bu belgede yer imi yok.");
      return h("div", { class: "menu" }, toc.map(([lvl, title, page]) => h("button", { class: "mi", style: { paddingLeft: `${14 + (lvl - 1) * 16}px` },
        onclick: () => { sh.close(); if (page >= 0) ds.viewer.goToPage(page); } },
      h("span", { class: "mi-text" }, title || "(adsız)"), h("span", { class: "val" }, page >= 0 ? String(page + 1) : ""))));
    }, { title: "Yer imleri" });
  },

  async comments(ds) {
    const list = await ds.call("annots_all");
    if (!list) return;
    sheet((sh) => {
      if (!list.length) return h("div", { class: "empty" }, "Bu belgede yorum yok.");
      return h("div", { class: "menu" }, list.map((a) => h("button", { class: "mi", onclick: () => {
        sh.close();
        ds.viewer.ensureVisible(a.page, a.rect);
        setTimeout(() => ds.select.selectAnnot(a.page, { ...a, movable: true, resizable: false }), 250);
      } }, icon("commentTextOutline"), h("span", { class: "mi-text" }, `${a.name} · Sayfa ${a.page + 1}`,
        h("small", {}, [a.author, a.content].filter(Boolean).join(" — ") || " ")))));
    }, { title: `Yorumlar (${list.length})` });
  },

  // ---------------------------------------------------------------- sayfa numarası / filigran
  async pageNumbers(ds) {
    await ds.app.fonts.ensure();
    const n = ds.pages.length;
    const pr = pageRange(n, ds.viewer.curPage);
    const st = { template: "Sayfa {n} / {N}", position: "Alt orta", family: "Liberation Sans", size: 10, color: [0, 0, 0], margin: 28, start: 1 };
    const tpl = h("input", { class: "input", value: st.template, oninput: (e) => (st.template = e.target.value) });
    const presets = h("div", { class: "swatches" }, ["{n}", "Sayfa {n}", "Sayfa {n} / {N}", "{n} / {N}", "- {n} -", "{tarih}"].map((t) =>
      h("button", { class: "btn", style: { minHeight: "34px", padding: "0 10px", fontSize: "14px" }, onclick: () => { tpl.value = t; st.template = t; } }, t)));
    const pos = h("select", { class: "input", onchange: (e) => (st.position = e.target.value) },
      ["Alt orta", "Alt sağ", "Alt sol", "Üst orta", "Üst sağ", "Üst sol"].map((p) => h("option", { value: p, selected: p === st.position }, p)));
    sheet((sh) => {
      sh.setFoot([{ label: "Ekle", primary: true, onClick: async () => {
        let pages;
        try { pages = pr.pages(); } catch (e) { return errorBox(e.message); }
        if (!st.template.trim()) return errorBox("Biçim boş olamaz.");
        sh.close();
        if (await ds.edit("page_numbers", { pages, template: st.template, position: st.position, family: st.family, size: st.size, color: st.color,
          margin: st.margin, start: st.start })) toast("Sayfa numaraları eklendi.");
      } }]);
      return h("div", {},
        field("Biçim", tpl), presets, h("div", { class: "hint-box" }, "{n}: sayfa numarası, {N}: toplam, {tarih}: bugünün tarihi"),
        field("Konum", pos), field("Yazı tipi", fontSelect(ds.app, st.family, (v) => (st.family = v))),
        field("Boyut", rangeRow(5, 36, 1, st.size, (v) => `${v} pt`, (v) => (st.size = v))),
        field("Renk", swatchRow(st.color, (c) => (st.color = c))),
        field("Kenardan uzaklık", rangeRow(0, 120, 2, st.margin, (v) => `${v} pt`, (v) => (st.margin = v))),
        field("Başlangıç numarası", h("input", { class: "input", type: "number", inputmode: "numeric", value: 1, min: 0, oninput: (e) => (st.start = Math.max(0, parseInt(e.target.value || "1", 10))) })),
        field("Sayfalar", pr.el));
    }, { title: "Sayfa numarası / alt bilgi" });
  },

  async watermark(ds) {
    await ds.app.fonts.ensure();
    const n = ds.pages.length;
    const pr = pageRange(n, ds.viewer.curPage);
    const st = { text: "GİZLİDİR", family: "Liberation Sans", size: 72, color: [0.776, 0.157, 0.157], opacity: 0.25, angle: 45, under: false };
    sheet((sh) => {
      sh.setFoot([{ label: "Ekle", primary: true, onClick: async () => {
        if (!st.text.trim()) return errorBox("Filigran metni boş olamaz.");
        let pages;
        try { pages = pr.pages(); } catch (e) { return errorBox(e.message); }
        sh.close();
        if (await ds.edit("watermark", { pages, text: st.text, family: st.family, size: st.size, color: st.color, opacity: st.opacity,
          angle: st.angle, under: st.under, bold: true })) toast("Filigran eklendi.");
      } }]);
      return h("div", {},
        field("Metin", h("textarea", { class: "input", rows: 2, style: { minHeight: "64px" }, value: st.text, oninput: (e) => (st.text = e.target.value) })),
        field("Yazı tipi", fontSelect(ds.app, st.family, (v) => (st.family = v))),
        field("Boyut", rangeRow(12, 200, 2, st.size, (v) => `${v} pt`, (v) => (st.size = v))),
        field("Renk", swatchRow(st.color, (c) => (st.color = c))),
        field("Saydamlık", rangeRow(5, 100, 5, 25, (v) => `%${v}`, (v) => (st.opacity = v / 100))),
        field("Açı", rangeRow(-90, 90, 5, 45, (v) => `${v}°`, (v) => (st.angle = v))),
        field("Katman", segmented([[false, "İçeriğin üstünde"], [true, "İçeriğin altında"]], false, (v) => (st.under = v))),
        field("Sayfalar", pr.el));
    }, { title: "Filigran" });
  },

  async resetCrop(ds) {
    const n = ds.pages.length;
    const c = n > 1 ? await import("./ui.js").then((m) => m.choiceBox("Kırpma hangi sayfalardan kaldırılsın?", ["Tüm sayfalar", "Yalnızca bu sayfa"], { title: "Kırpmayı kaldır" })) : 0;
    if (c < 0) return;
    const pages = c === 0 ? [...Array(n).keys()] : [ds.viewer.curPage];
    if (await ds.edit("crop_reset", { pages })) toast("Sayfalar özgün boyutuna döndü.");
  },

  // ---------------------------------------------------------------- karartma
  async redactSearch(ds) {
    const text = await promptBox("Aranacak metin (tüm belgede, büyük/küçük harf duyarsız):", { title: "Ara ve karartma için işaretle" });
    if (!text || !text.trim()) return;
    const p = progress("Aranıyor");
    const r = await ds.call("redact_find", { text }, { onProgress: (x) => p.set(x.done, x.total, x.msg) });
    p.close();
    if (!r) return;
    if (!r.total) return alertBox("Eşleşme bulunamadı.");
    if (!(await confirmBox(`${r.pages} sayfada ${r.total} eşleşme bulundu. Karartma için işaretlensin mi?`, { ok: "İşaretle" }))) return;
    const fill = (store.getSettings().tool || {}).redact_fill || [0, 0, 0];
    const n = await ds.edit("redact_mark_text", { text, fill });
    if (n) toast(`${n} alan işaretlendi. Kalıcı yapmak için “Karartmaları uygula”.`, 3500);
  },

  async applyRedactions(ds) {
    const pages = await ds.call("redact_pages");
    if (!pages) return;
    if (!pages.length) return alertBox("Uygulanacak karartma işareti yok. Önce Düzenle > Karartma ile alan işaretleyin.");
    if (!(await confirmBox(`${pages.length} sayfadaki işaretli alanların içeriği (metin, resim, çizim) kalıcı olarak silinecek. Devam edilsin mi?`,
      { title: "Karartmaları uygula", ok: "Uygula", danger: true }))) return;
    if (await ds.edit("redact_apply")) {
      await alertBox("Karartmalar uygulandı. Belgeyi kaydettiğinizde ya da paylaştığınızda gizlenen içerik dosyada yer almaz.");
    }
  },

  // ---------------------------------------------------------------- form
  async resetForm(ds) {
    if (!ds.info.has_fields) return alertBox("Bu belgede form alanı yok.");
    if (await confirmBox("Tüm form alanları temizlensin mi?", { ok: "Temizle", danger: true })) await ds.edit("form_reset");
  },

  async flatten(ds) {
    if (!(await confirmBox("Form alanları ve yorumlar sayfaya kalıcı olarak gömülsün mü?\nBundan sonra alanlar doldurulamaz ve yorumlar düzenlenemez (Geri al ile dönebilirsiniz).",
      { title: "Formu düzleştir", ok: "Düzleştir" }))) return;
    if (await ds.edit("form_flatten")) toast("Form ve yorumlar sayfaya gömüldü.");
  },
};
