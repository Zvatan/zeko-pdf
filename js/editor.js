// Sayfa üstünde yerinde metin düzenleme (masaüstü ui/inline.py RichEditor karşılığı).
// Her karakter özgün PDF stilini (si) ve kullanıcının değiştirdiği biçimleri taşır; yazılan metin önündeki
// karakterin biçimini alır. Return: kaydet · "Yeni satır" düğmesi (ya da Shift+Return): satır sonu.
import { h, icon, toast, errorBox, swatchRow, rangeRow, field, sheet, rgbCss, intToRgb, rgbToInt } from "./ui.js";
import { ts, textStyleSheet, fontLabel } from "./tools.js";

// ---------------------------------------------------------------- iOS klavyesi
// iOS, klavyeyi yalnızca dokunma anında odaklanan alan için açar. Dokunmada bu gizli alana odaklanılır,
// düzenleyici hazır olunca odak ona aktarılır (klavye açık kalır).
let proxy = null;
export function focusKeyboardProxy() {
  if (!proxy) {
    proxy = h("textarea", { "aria-hidden": "true", tabindex: "-1",
      style: { position: "fixed", left: "0", top: "40%", width: "1px", height: "1px", opacity: "0", fontSize: "16px", border: "0", padding: "0" } });
    document.body.append(proxy);
  }
  proxy.focus({ preventScroll: true });
}
export function blurKeyboardProxy() {
  if (proxy && document.activeElement === proxy) proxy.blur();
}

export function cssFamily(family) {
  const f = family || "Liberation Sans";
  const low = f.toLowerCase();
  const generic = /mono|courier|consol/.test(low) ? "monospace" : /serif|times|roman|caladea|cambria|georgia|garamond/.test(low) && !/sans/.test(low) ? "serif" : "sans-serif";
  return `"${f}", ${generic}`;
}

const hex = (n) => "#" + (n >>> 0).toString(16).padStart(6, "0").slice(-6);

// ---------------------------------------------------------------- biçim çubuğu (klavyenin üstünde)
class FormatBar {
  constructor(buttons) {
    this.el = h("div", { class: "fmtbar" });
    this.set(buttons);
    document.body.append(this.el);
    this._vv = () => this.place();
    window.visualViewport?.addEventListener("resize", this._vv);
    window.visualViewport?.addEventListener("scroll", this._vv);
    this.place();
  }
  set(buttons) {
    this.el.replaceChildren(...buttons.map((b) => {
      if (b === "|") return h("span", { class: "sep" });
      const el = h("button", { class: b.cls || "", "aria-label": b.label }, b.icon ? icon(b.icon, "s") : null,
        "text" in b ? h("span", { class: "t" }, b.text) : null, b.dot ? h("i", { class: "cdot", style: { background: b.dot } }) : null);
      // odak düzenleyicide kalsın
      el.addEventListener("pointerdown", (e) => e.preventDefault());
      el.addEventListener("mousedown", (e) => e.preventDefault());
      el.addEventListener("click", (e) => { e.preventDefault(); b.onClick(); });
      if (b.key) el.dataset.key = b.key;
      return el;
    }));
  }
  mark(key, on) {
    this.el.querySelector(`[data-key="${key}"]`)?.classList.toggle("on", !!on);
  }
  place() {
    const vv = window.visualViewport;
    const kb = vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
    this.el.style.bottom = `${kb}px`;
    this.el.style.paddingBottom = kb > 0 ? "6px" : "calc(6px + env(safe-area-inset-bottom))";
  }
  remove() {
    window.visualViewport?.removeEventListener("resize", this._vv);
    window.visualViewport?.removeEventListener("scroll", this._vv);
    this.el.remove();
  }
}

// ---------------------------------------------------------------- ortak düzenleyici tabanı
class EditorBase {
  constructor(ds, pno) {
    this.ds = ds;
    this.v = ds.viewer;
    this.pno = pno;
    this.done = false;
    this.el = h("div", { class: "rich-ed", contenteditable: "true", spellcheck: "false", autocapitalize: "off", autocorrect: "off",
      enterkeyhint: "done", role: "textbox", "aria-multiline": "true" });
    this.el.addEventListener("keydown", (e) => this._key(e));
    this.el.addEventListener("paste", (e) => this._paste(e));
    this.el.addEventListener("input", () => this._input());
    this._sel = () => this._saveRange();
    document.addEventListener("selectionchange", this._sel);
    this._zoomHook = () => this.layout();
    ds.zoomHooks.add(this._zoomHook);
  }

  get page() { return this.v.pages[this.pno]; }

  mount() {
    this.page.el.append(this.el);
    this.layout();
    this.el.focus({ preventScroll: true });
    blurKeyboardProxy();
  }

  _key(e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      this.commit();
    } else if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      this.newline();
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.cancel();
    } else if ((e.ctrlKey || e.metaKey) && (e.key === "b" || e.key === "i")) {
      e.preventDefault();
      this.toggle?.(e.key === "b" ? "bold" : "italic");
    }
  }

  _paste(e) {
    e.preventDefault();
    const text = (e.clipboardData?.getData("text/plain") || "").replace(/\r\n?/g, "\n");
    this.insertText(text);
  }

  _input() {
    this.normalize?.();
    this.layout();
  }

  _saveRange() {
    const s = window.getSelection();
    if (s.rangeCount && this.el.contains(s.getRangeAt(0).commonAncestorContainer)) this.range = s.getRangeAt(0).cloneRange();
  }

  insertText(text) {
    const s = window.getSelection();
    let r = s.rangeCount ? s.getRangeAt(0) : null;
    if (!r || !this.el.contains(r.commonAncestorContainer)) {
      if (!this.range) return;
      r = this.range;
    }
    r.deleteContents();
    // metin, imlecin bulunduğu metin düğümüne eklenir (o karakterin biçimi devralınır)
    let node = r.startContainer;
    let off = r.startOffset;
    if (node.nodeType !== Node.TEXT_NODE) {
      const prev = node.childNodes[off - 1];
      if (prev && prev.nodeType === Node.ELEMENT_NODE && prev.lastChild?.nodeType === Node.TEXT_NODE) {
        node = prev.lastChild;
        off = node.data.length;
      } else if (prev && prev.nodeType === Node.TEXT_NODE) {
        node = prev;
        off = node.data.length;
      }
    }
    if (node.nodeType === Node.TEXT_NODE) {
      node.insertData(off, text);
      const nr = document.createRange();
      nr.setStart(node, off + text.length);
      nr.collapse(true);
      s.removeAllRanges();
      s.addRange(nr);
    } else {
      const t = document.createTextNode(text);
      r.insertNode(t);
      r.setStartAfter(t);
      r.collapse(true);
      s.removeAllRanges();
      s.addRange(r);
    }
    this._input();
  }

  newline() {
    this.insertText("\n");
  }

  teardown() {
    if (this.done) return;
    this.done = true;
    document.removeEventListener("selectionchange", this._sel);
    this.ds.zoomHooks.delete(this._zoomHook);
    this.el.blur();
    this.el.remove();
    this.bar?.remove();
    this.ds.select.commitEditing = null;
    this.opts?.onDone?.();
  }
}

// ---------------------------------------------------------------- mevcut metni düzenle
export class RichEditor extends EditorBase {
  constructor(ds, pno, unit, opts = {}) {
    super(ds, pno);
    this.unit = unit;
    this.opts = opts;
    this.styles = unit.styles;
    this.defaultSi = unit.sis[0];
    this.el.classList.toggle("nowrap", !unit.wrap);
    this.load(unit.text, unit.sis.map((si) => ({ si })));
    this.bar = new FormatBar(this._buttons());
    this.mount();
    this.setCaret(unit.cursor, unit.cursor);
    this._refreshBar();
    this._selBar = () => this._refreshBar();
    document.addEventListener("selectionchange", this._selBar);
  }

  _buttons() {
    const mode = this.opts.mode || "paragraph";
    return [
      { icon: "close", label: "Vazgeç", onClick: () => this.cancel() },
      "|",
      { icon: "formatBold", label: "Kalın", key: "bold", onClick: () => this.toggle("bold") },
      { icon: "formatItalic", label: "İtalik", key: "italic", onClick: () => this.toggle("italic") },
      { icon: "palette", label: "Renk", key: "color", dot: "#000", onClick: () => this.pickColor() },
      { icon: "formatSize", label: "Boyut", key: "size", text: "", onClick: () => this.pickSize() },
      { icon: "formatFont", label: "Yazı tipi", onClick: () => this.pickFamily() },
      { icon: "keyboardReturn", label: "Yeni satır", onClick: () => this.newline() },
      "|",
      { text: mode === "paragraph" ? "Paragraf" : "Tek satır", label: "Birim", onClick: () => this.switchMode() },
      { icon: "check", text: "Kaydet", cls: "ok", label: "Kaydet", onClick: () => this.commit() },
    ];
  }

  // --- model: karakter başına biçim {si, family, size, color, bold, italic}
  eff(f) {
    const st = this.styles[String(f.si)] || this.unit.main;
    return {
      family: f.family ?? st.family, size: f.size ?? st.size, color: f.color ?? st.color,
      bold: f.bold ?? st.bold, italic: f.italic ?? st.italic,
    };
  }

  spanFor(text, f) {
    const e = this.eff(f);
    const z = this.v.pz(this.pno);
    const sp = h("span", { style: { fontFamily: cssFamily(e.family), fontSize: `${(e.size * z).toFixed(2)}px`, fontWeight: e.bold ? "700" : "400",
      fontStyle: e.italic ? "italic" : "normal", color: hex(e.color) } }, text);
    sp.dataset.si = f.si;
    for (const k of ["family", "size", "color", "bold", "italic"]) if (f[k] !== undefined && f[k] !== null) sp.dataset[k] = String(f[k]);
    return sp;
  }

  fmtOf(node) {
    const sp = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const d = sp?.closest?.("span[data-si]")?.dataset;
    if (!d) return null;
    const f = { si: +d.si };
    if (d.family !== undefined) f.family = d.family;
    if (d.size !== undefined) f.size = +d.size;
    if (d.color !== undefined) f.color = +d.color;
    if (d.bold !== undefined) f.bold = d.bold === "true";
    if (d.italic !== undefined) f.italic = d.italic === "true";
    return f;
  }

  /** DOM -> [karakter, biçim] listesi */
  chars() {
    const out = [];
    let last = { si: this.defaultSi };
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === Node.TEXT_NODE) {
          const f = this.fmtOf(c) || last;
          last = f;
          for (const ch of c.data) out.push([ch, f]);
        } else if (c.nodeName === "BR") {
          if (c.nextSibling || c.parentNode !== this.el) out.push(["\n", last]);
        } else if (c.nodeName === "DIV" || c.nodeName === "P") {
          if (out.length && out[out.length - 1][0] !== "\n") out.push(["\n", last]);
          walk(c);
        } else {
          walk(c);
        }
      }
    };
    walk(this.el);
    return out;
  }

  load(text, fmts) {
    const arr = [...text].map((ch, k) => [ch, fmts[k] || { si: this.defaultSi }]);
    this._render(arr);
  }

  _render(arr) {
    this.el.replaceChildren();
    let k = 0;
    while (k < arr.length) {
      let j = k + 1;
      while (j < arr.length && sameFmt(arr[j][1], arr[k][1])) j++;
      this.el.append(this.spanFor(arr.slice(k, j).map((x) => x[0]).join(""), arr[k][1]));
      k = j;
    }
    if (!arr.length) this.el.append(this.spanFor("", { si: this.defaultSi }));
  }

  /** Yapı bozulduysa (Safari'nin eklediği <br>/<div>, çıplak metin) modelden yeniden kurar. */
  normalize() {
    let bad = false;
    for (const c of this.el.childNodes) {
      if (c.nodeName !== "SPAN" || c.childNodes.length > 1 || (c.firstChild && c.firstChild.nodeType !== Node.TEXT_NODE)) { bad = true; break; }
    }
    if (!bad) return;
    const [a, b] = this.offsets();
    const arr = this.chars();
    this._render(arr);
    this.setCaret(a, b);
  }

  offsets() {
    const s = window.getSelection();
    const r = s.rangeCount && this.el.contains(s.getRangeAt(0).commonAncestorContainer) ? s.getRangeAt(0) : this.range;
    if (!r) return [0, 0];
    const pos = (node, off) => {
      const pre = document.createRange();
      pre.selectNodeContents(this.el);
      try { pre.setEnd(node, off); } catch { return 0; }
      return [...pre.toString()].length;
    };
    return [pos(r.startContainer, r.startOffset), pos(r.endContainer, r.endOffset)];
  }

  setCaret(a, b = a) {
    const find = (n) => {
      let left = n;
      const walker = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT);
      let node;
      let lastNode = null;
      while ((node = walker.nextNode())) {
        const len = [...node.data].length;
        if (left <= len) return [node, codeUnitOffset(node.data, left)];
        left -= len;
        lastNode = node;
      }
      return lastNode ? [lastNode, lastNode.data.length] : [this.el, 0];
    };
    const r = document.createRange();
    const [sn, so] = find(a);
    const [en, eo] = find(b);
    r.setStart(sn, so);
    r.setEnd(en, eo);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    this.range = r.cloneRange();
  }

  // --- biçim uygulama: seçime, seçim yoksa imlecin bulunduğu kelimeye
  apply(patch) {
    let [a, b] = this.offsets();
    const arr = this.chars();
    const caret = a === b;
    if (caret) [a, b] = wordBounds(arr, a);
    if (a === b) return;
    for (let k = a; k < b; k++) arr[k] = [arr[k][0], { ...arr[k][1], ...patch }];
    this._render(arr);
    if (caret) {
      const [c] = this.offsets();
      void c;
      this.setCaret(b, b);
    } else {
      this.setCaret(a, b);
    }
    this.layout();
    this._refreshBar();
  }

  current() {
    const [a, b] = this.offsets();
    const arr = this.chars();
    const k = Math.max(0, Math.min(arr.length - 1, a === b ? a - 1 : a));
    return arr.length ? this.eff(arr[k < 0 ? 0 : k][1]) : this.unit.main;
  }

  toggle(kind) {
    const cur = this.current();
    this.apply({ [kind]: !cur[kind] });
  }

  pickColor() {
    const cur = this.current();
    this.bar.set([
      { icon: "chevronLeft", label: "Geri", onClick: () => this.bar.set(this._buttons()) },
      ...[0x000000, 0x57606a, 0xffffff, 0xdb2626, 0xf5731a, 0xffdb00, 0x33b34d, 0x1a73f2, 0x1a33bf, 0x8c40d9].map((c) => ({
        label: "renk", dot: hex(c), cls: c === cur.color ? "on" : "", onClick: () => { this.apply({ color: c }); this.bar.set(this._buttons()); this._refreshBar(); } })),
    ]);
  }

  pickSize() {
    const cur = this.current();
    const sizes = [6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 48];
    this.bar.set([
      { icon: "chevronLeft", label: "Geri", onClick: () => this.bar.set(this._buttons()) },
      { text: "−", label: "küçült", onClick: () => this.apply({ size: Math.max(4, Math.round((this.current().size - 0.5) * 2) / 2) }) },
      { text: "+", label: "büyüt", onClick: () => this.apply({ size: Math.round((this.current().size + 0.5) * 2) / 2 }) },
      ...sizes.map((s) => ({ text: String(s), label: `${s} pt`, cls: Math.abs(s - cur.size) < 0.25 ? "on" : "", onClick: () => { this.apply({ size: s }); this.bar.set(this._buttons()); this._refreshBar(); } })),
    ]);
  }

  pickFamily() {
    const fams = this.ds.app.fontFamilies || [];
    const cur = this.current();
    this.bar.set([
      { icon: "chevronLeft", label: "Geri", onClick: () => this.bar.set(this._buttons()) },
      ...fams.map((f) => ({ text: fontLabel(f).replace(/ \(.*\)$/, ""), label: f, cls: f === cur.family ? "on" : "",
        onClick: () => { this.apply({ family: f }); this.bar.set(this._buttons()); this._refreshBar(); } })),
    ]);
  }

  async switchMode() {
    const mode = (this.opts.mode || "paragraph") === "paragraph" ? "line" : "paragraph";
    this.opts.onMode?.(mode);
    toast(mode === "paragraph" ? "Birim: paragraf (dokunulan satırın paragrafı açılır)" : "Birim: tek satır", 2200);
    this.opts.mode = mode;
    this.bar.set(this._buttons());
    this._refreshBar();
  }

  _refreshBar() {
    if (this.done) return;
    const c = this.current();
    this.bar.mark("bold", c.bold);
    this.bar.mark("italic", c.italic);
    const dot = this.bar.el.querySelector('[data-key="color"] .cdot');
    if (dot) dot.style.background = hex(c.color);
    const sz = this.bar.el.querySelector('[data-key="size"] .t');
    if (sz) sz.textContent = String(Math.round(c.size * 10) / 10);
  }

  layout() {
    if (this.done) return;
    const z = this.v.pz(this.pno);
    const d = this.v.rectToDisplay(this.pno, this.unit.box);
    const st = this.el.style;
    // satır kutusunun yüksekliği ana yazı boyutuna göre (aksi halde varsayılan 16 px satır aralığı açar)
    st.fontSize = `${(this.unit.main.size * z).toFixed(2)}px`;
    st.lineHeight = "1.22";
    st.left = `${d[0] * z - 4}px`;
    st.top = `${d[1] * z - 3}px`;
    if (this.unit.wrap) {
      st.width = `${(d[2] - d[0]) * z + 10}px`;
      st.minWidth = "";
    } else {
      st.width = "";
      st.minWidth = `${Math.max(40, (d[2] - d[0]) * z + 24)}px`;
    }
    st.minHeight = `${(d[3] - d[1]) * z + 6}px`;
    for (const sp of this.el.querySelectorAll("span[data-si]")) {
      const f = this.fmtOf(sp);
      sp.style.fontSize = `${(this.eff(f).size * z).toFixed(2)}px`;
    }
  }

  async commit() {
    if (this.done || this.committing) return;
    this.committing = true;
    const arr = this.chars();
    const runs = [];
    let k = 0;
    while (k < arr.length) {
      let j = k + 1;
      while (j < arr.length && sameFmt(arr[j][1], arr[k][1])) j++;
      const f = arr[k][1];
      runs.push([arr.slice(k, j).map((x) => x[0]).join(""), { si: f.si, family: f.family ?? null, size: f.size ?? null, color: f.color ?? null,
        bold: f.bold ?? null, italic: f.italic ?? null }]);
      k = j;
    }
    document.removeEventListener("selectionchange", this._selBar);
    const token = this.unit.token;
    this.teardown();
    await this.ds.app.fonts?.ensure();
    const r = await this.ds.edit("edit_commit", { token, runs });
    if (r && r.changed === false) return;
  }

  async cancel() {
    if (this.done) return;
    document.removeEventListener("selectionchange", this._selBar);
    const token = this.unit.token;
    this.teardown();
    this.ds.call("edit_cancel", { token }, { quiet: true });
  }
}

function codeUnitOffset(s, cpIndex) {
  let k = 0;
  let i = 0;
  for (const ch of s) {
    if (k === cpIndex) return i;
    i += ch.length;
    k++;
  }
  return s.length;
}

function sameFmt(a, b) {
  return a.si === b.si && a.family === b.family && a.size === b.size && a.color === b.color && a.bold === b.bold && a.italic === b.italic;
}

function wordBounds(arr, pos) {
  const isW = (k) => k >= 0 && k < arr.length && !/\s/.test(arr[k][0]);
  let a = pos;
  let b = pos;
  if (!isW(a) && isW(a - 1)) a--;
  if (!isW(a)) return [pos, pos];
  b = a;
  while (isW(a - 1)) a--;
  while (isW(b)) b++;
  return [a, b];
}

// ---------------------------------------------------------------- yeni metin ekle
export class PlainEditor extends EditorBase {
  constructor(ds, pno, at, opts = {}) {
    super(ds, pno);
    this.at = at;            // ekran pt: metnin sol üst köşesi
    this.opts = opts;
    this.el.classList.add("nowrap");
    this.el.append(h("span", {}, ""));
    this.style();
    this.bar = new FormatBar([
      { icon: "close", label: "Vazgeç", onClick: () => this.cancel() },
      "|",
      { icon: "formatFont", text: "Biçim", label: "Biçim", onClick: () => textStyleSheet(ds, () => this.style()) },
      { icon: "keyboardReturn", label: "Yeni satır", onClick: () => this.newline() },
      "|",
      { icon: "check", text: "Ekle", cls: "ok", label: "Ekle", onClick: () => this.commit() },
    ]);
    this.mount();
  }

  style() {
    const s = ts();
    const fam = s.text_family === "Arial" ? "Liberation Sans" : s.text_family;
    Object.assign(this.el.style, { fontFamily: cssFamily(fam), fontWeight: s.text_bold ? "700" : "400", fontStyle: s.text_italic ? "italic" : "normal",
      color: rgbCss(s.text_color) });
    this.layout();
  }

  layout() {
    if (this.done) return;
    const z = this.v.pz(this.pno);
    const s = ts();
    Object.assign(this.el.style, { left: `${this.at[0] * z - 3}px`, top: `${this.at[1] * z - 2}px`, fontSize: `${s.text_size * z}px`,
      minWidth: `${Math.max(60, 4 * s.text_size * z)}px`, lineHeight: "1.2" });
  }

  async commit() {
    if (this.done) return;
    const text = this.el.innerText.replace(/ /g, " ").replace(/\n$/, "");
    const s = ts();
    this.teardown();
    if (!text.trim()) return;
    await this.ds.app.fonts?.ensure();
    const top = this.v.toUnrot(this.pno, this.at[0], this.at[1]);
    await this.ds.edit("text_insert", { pno: this.pno, point: top, text, family: s.text_family, size: s.text_size, color: s.text_color,
      bold: s.text_bold, italic: s.text_italic });
  }

  cancel() {
    this.teardown();
  }
}

void errorBox; void swatchRow; void rangeRow; void field; void sheet; void intToRgb; void rgbToInt;
