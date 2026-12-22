// Etkileşim araçları. Masaüstü ui/tools.py ile aynı işlemler, dokunmatik ekrana uyarlanmış:
// tek parmak araç, iki parmak kaydırma/yakınlaştırma. Koordinatlar: hit.x/y ekran pt, hit.u döndürülmemiş pt.
import { Viewer } from "./viewer.js";
import * as store from "./store.js";
import { h, icon, toast, sheet, menu, confirmBox, choiceBox, promptBox, errorBox, swatchRow, segmented, rangeRow, field,
  checkRow, rgbCss, HIGHLIGHTS, PALETTE, pickFiles, IMAGE_ACCEPT } from "./ui.js";
import { hitChar, wordAt, rangeRects, charRect } from "./docview.js";
import { RichEditor, PlainEditor, focusKeyboardProxy, blurKeyboardProxy } from "./editor.js";
import { offerFiles, safeName } from "./share.js";
import { readImageFile } from "./images.js";

export const DEFAULTS = {
  stroke: [0.86, 0.15, 0.15], fill: null, width: 1.5, opacity: 1.0,
  highlight: [1, 0.86, 0], underline: [0.1, 0.45, 0.95], strike: [0.9, 0.1, 0.1], squiggly: [0.1, 0.6, 0.3],
  ink: [0.1, 0.2, 0.75], ink_width: 2.0, ink_opacity: 1.0,
  text_family: "Arial", text_size: 12, text_color: [0, 0, 0], text_bold: false, text_italic: false,
  edit_mode: "paragraph", redact_fill: [0, 0, 0], note_color: [1, 0.82, 0.2],
};

export function ts() {
  return { ...DEFAULTS, ...(store.getSettings().tool || {}) };
}

function saveTs(patch) {
  store.saveSettings({ tool: { ...(store.getSettings().tool || {}), ...patch } });
}

const ACCENT = "#1f6feb";

// ======================================================================== ortak taban
class Tool {
  constructor(ds, name) {
    this.ds = ds;
    this.v = ds.viewer;
    this.name = name;
  }
  get s() { return ts(); }
  deactivate() { this.v.clearLayer("tool"); }
  cancel() { this.v.clearLayer("tool"); }
}

// ======================================================================== seçim (görüntüleme kipi)
/** Araç seçili değilken: bağlantı, form alanı, yorum seçme/taşıma, uzun basarak metin seçme. */
export class SelectController {
  constructor(ds) {
    this.ds = ds;
    this.v = ds.viewer;
    this.draws = false;
    this.sel = null;      // metin: {i, a, b}
    this.annot = null;    // yorum: {i, xref, info}
    this.drag = null;
    this.bar = null;
    this.fieldsDrawn = new Map();
  }

  // --- metin seçimi
  async longPress(hit) {
    if (!hit?.inside || this.ds.tool) return;
    this.clear();
    const pc = await this.ds.chars(hit.i);
    if (!pc?.n) {
      toast("Bu sayfada seçilebilir metin yok.");
      return;
    }
    const w = wordAt(pc, hit.u[0], hit.u[1]);
    const k = w ? null : hitChar(pc, hit.u[0], hit.u[1]);
    this.sel = w ? { i: hit.i, a: w[0], b: w[1], pc } : { i: hit.i, a: k, b: Math.min(pc.n, (k ?? 0) + 1), pc };
    this.selAnchor = this.sel.a;
    navigator.vibrate?.(10);
    this._drawSel();
  }

  longMove(hit) {
    if (!this.sel || !hit || hit.i !== this.sel.i) return;
    const k = hitChar(this.sel.pc, hit.u[0], hit.u[1]);
    if (k === null) return;
    if (k >= this.selAnchor) { this.sel.a = this.selAnchor; this.sel.b = Math.max(k, this.selAnchor + 1); }
    else { this.sel.a = k; this.sel.b = this.selAnchor + 1; }
    this._drawSel(false);
  }

  longUp() {
    if (this.sel) this._selBar();
  }

  _drawSel(bar = true) {
    const s = this.sel;
    this.v.clearLayer("sel");
    if (!s) return;
    this.v.drawRects(s.i, "sel", rangeRects(s.pc, s.a, s.b), { fill: "rgba(31,111,235,0.30)" });
    if (bar) this._selBar();
  }

  _selBar() {
    const s = this.sel;
    this.showBar([
      ["contentCopy", "Kopyala", () => this.copySel()],
      ["marker", "Vurgula", () => this.markSel("highlight")],
      ["formatUnderline", "Altını çiz", () => this.markSel("underline")],
      ["formatStrikethrough", "Üstünü çiz", () => this.markSel("strike")],
      ["selectAll", "Tümü", () => { s.a = 0; s.b = s.pc.n; this.selAnchor = 0; this._drawSel(); }],
      ["close", "Kapat", () => this.clear()],
    ]);
  }

  async copySel() {
    const s = this.sel;
    if (!s) return;
    const text = await this.ds.call("range_text", { pno: s.i, a: s.a, b: s.b });
    if (text === null) return;
    try {
      await navigator.clipboard.writeText(text);
      toast("Kopyalandı.");
    } catch {
      await promptBox("Metni seçip kopyalayın:", { value: text, multiline: true, ok: "Kapat" });
    }
    this.clear();
  }

  async markSel(kind) {
    const s = this.sel;
    if (!s) return;
    this.clear();
    const st = ts();
    await this.ds.edit("annot_add_markup", { pno: s.i, kind, a: s.a, b: s.b, color: st[kind] || st.highlight, opacity: 1 });
  }

  // --- dokunma
  async tap(hit) {
    // dokunulan yer bir metin alanıysa klavye dokunma anında açılmalı (iOS)
    if (hit?.inside && this.ds.info.has_fields) {
      const fs = this.ds.fieldsSync.get(this.ds.pageId(hit.i));
      const f0 = fs && fs.slice().reverse().find((x) => hit.u[0] >= x.rect[0] && hit.u[0] <= x.rect[2] && hit.u[1] >= x.rect[1] && hit.u[1] <= x.rect[3]);
      if (f0 && this.ds.app.forms.needsKeyboard(f0)) focusKeyboardProxy();
    }
    if (this.sel || this.annot) {
      const wasAnnot = this.annot;
      this.clear();
      if (wasAnnot && hit?.inside && this._inRect(hit, wasAnnot.info.rect, 6)) return;
      if (!hit?.inside) return;
    }
    if (!hit?.inside) return;
    const i = hit.i;
    const [fields, annots, links] = await Promise.all([
      this.ds.info.has_fields ? this.ds.fields(i) : [], this.ds.annots(i), this.ds.links(i)]);
    const [ux, uy] = hit.u;
    const f = (fields || []).slice().reverse().find((x) => ux >= x.rect[0] && ux <= x.rect[2] && uy >= x.rect[1] && uy <= x.rect[3]);
    if (f) return this.ds.app.forms.interact(this.ds, i, f);
    const xref = (annots || []).length ? await this.ds.call("annot_hit", { pno: i, point: hit.u, tol: 6 / this.v.pz(i) + 2 }, { quiet: true }) : null;
    if (xref) {
      const info = (annots || []).find((a) => a.xref === xref) || (await this.ds.call("annot_get", { pno: i, xref }));
      if (info) return this.selectAnnot(i, info);
    }
    const lk = (links || []).find((l) => ux >= l.rect[0] && ux <= l.rect[2] && uy >= l.rect[1] && uy <= l.rect[3]);
    if (lk) return this.follow(lk);
  }

  async follow(lk) {
    if (lk.page !== undefined) {
      this.v.goToPage(lk.page, 0, lk.y ?? null);
      return;
    }
    const uri = lk.uri || "";
    if (/^(https?:|mailto:|tel:)/i.test(uri)) {
      if (await confirmBox(uri, { title: "Bağlantı açılsın mı?", ok: "Aç" })) window.open(uri, "_blank", "noopener");
    } else {
      await errorBox(`Güvenlik nedeniyle bu tür bağlantılar açılmıyor:\n${uri}`);
    }
  }

  _inRect(hit, r, tolPx = 0) {
    const t = tolPx / this.v.pz(hit.i);
    return hit.u[0] >= r[0] - t && hit.u[0] <= r[2] + t && hit.u[1] >= r[1] - t && hit.u[1] <= r[3] + t;
  }

  // --- yorum seçimi, taşıma, boyutlandırma
  selectAnnot(i, info) {
    this.clear();
    this.annot = { i, xref: info.xref, info };
    this._drawAnnot();
    const acts = [];
    if (info.type === 0) acts.push(["noteTextOutline", "Not", () => this.editNote()]);
    acts.push(["palette", "Özellikler", () => this.annotProps()]);
    acts.push(["deleteOutline", "Sil", () => this.deleteAnnot(), true]);
    acts.push(["close", "Kapat", () => this.clear()]);
    this.showBar(acts);
    if (info.type === 0 && info.content) toast(info.content, 4000);
  }

  _drawAnnot(rect = null) {
    const a = this.annot;
    this.v.clearLayer("handles");
    if (!a) return;
    const r = rect || a.info.rect;
    const d = this.v.rectToDisplay(a.i, r);
    const g = this.v.layer(a.i, "handles");
    const z = this.v.pz(a.i);
    g.append(Viewer.svg("rect", { x: d[0], y: d[1], width: d[2] - d[0], height: d[3] - d[1], fill: "rgba(31,111,235,0.08)",
      stroke: ACCENT, "stroke-width": 1.5 / z, "stroke-dasharray": `${4 / z} ${3 / z}` }));
    if (a.info.resizable) {
      for (const [x, y] of handlePoints(d)) {
        g.append(Viewer.svg("circle", { cx: x, cy: y, r: 7 / z, fill: "#fff", stroke: ACCENT, "stroke-width": 1.5 / z }));
      }
    }
  }

  grab(hit) {
    const a = this.annot;
    if (!a || hit.i !== a.i || !a.info.movable) return false;
    return this._handleAt(hit) !== null || this._inRect(hit, a.info.rect, 8);
  }

  _handleAt(hit) {
    const a = this.annot;
    if (!a?.info.resizable || hit.i !== a.i) return null;
    return nearestHandle(this.v.rectToDisplay(a.i, a.info.rect), hit, this.v.pz(a.i));
  }

  down(hit) {
    const a = this.annot;
    if (!a) return false;
    this.drag = { handle: this._handleAt(hit), x0: hit.x, y0: hit.y, d0: this.v.rectToDisplay(a.i, a.info.rect), moved: false };
    this.hideBar();
    return true;
  }

  move(hit) {
    const dr = this.drag;
    if (!dr || !hit || hit.i !== this.annot.i) return;
    const dx = hit.x - dr.x0;
    const dy = hit.y - dr.y0;
    if (Math.abs(dx) + Math.abs(dy) > 2 / this.v.pz(this.annot.i)) dr.moved = true;
    dr.cur = dr.handle ? resizeRect(dr.d0, dr.handle, dx, dy, false) : [dr.d0[0] + dx, dr.d0[1] + dy, dr.d0[2] + dx, dr.d0[3] + dy];
    this._drawAnnot(this.v.rectToUnrot(this.annot.i, dr.cur));
  }

  async up() {
    const dr = this.drag;
    this.drag = null;
    const a = this.annot;
    if (!a) return;
    if (!dr?.moved || !dr.cur) {
      this._drawAnnot();
      this.selectAnnot(a.i, a.info);
      return;
    }
    const nr = this.v.rectToUnrot(a.i, dr.cur);
    const xref = await this.ds.edit("annot_transform", { pno: a.i, xref: a.xref, rect: nr });
    if (xref) {
      const info = await this.ds.call("annot_get", { pno: a.i, xref });
      if (info) this.selectAnnot(a.i, info);
      else this.clear();
    } else {
      this._drawAnnot();
    }
  }

  cancel() {
    this.drag = null;
    if (this.annot) this._drawAnnot();
  }

  async deleteAnnot() {
    const a = this.annot;
    if (!a) return;
    this.clear();
    await this.ds.edit("annot_delete", { pno: a.i, xrefs: [a.xref] });
  }

  async editNote() {
    const a = this.annot;
    if (!a) return;
    const text = await promptBox("", { title: "Not", value: a.info.content || "", multiline: true, ok: "Kaydet" });
    if (text === null || text === a.info.content) return;
    await this.ds.edit("annot_set_props", { pno: a.i, xref: a.xref, content: text });
    this.clear();
  }

  annotProps() {
    const a = this.annot;
    if (!a) return;
    const info = a.info;
    const t = info.type;
    const st = { stroke: info.stroke, fill: info.fill, width: info.width, opacity: info.opacity, content: info.content };
    const hasFill = [4, 5, 6].includes(t);          // dikdörtgen, elips, çokgen
    const hasWidth = [3, 4, 5, 6, 7, 15].includes(t);
    sheet((sh) => {
      const body = h("div", {},
        field("Renk", swatchRow(st.stroke, (c) => (st.stroke = c))),
        hasFill ? field("Dolgu", swatchRow(st.fill, (c) => (st.fill = c), { allowNone: true })) : null,
        hasWidth ? field("Kalınlık", rangeRow(0.5, 12, 0.5, st.width || 1, (v) => `${v} pt`, (v) => (st.width = v))) : null,
        field("Opaklık", rangeRow(10, 100, 5, Math.round((st.opacity ?? 1) * 100), (v) => `%${v}`, (v) => (st.opacity = v / 100))),
        field("Not metni", h("textarea", { class: "input", rows: 3, value: st.content || "", oninput: (e) => (st.content = e.target.value) })));
      sh.setFoot([{ label: "Uygula", primary: true, onClick: async () => {
        sh.close();
        const args = { pno: a.i, xref: a.xref, stroke: st.stroke, opacity: st.opacity, content: st.content };
        if (hasFill) { if (st.fill) args.fill = st.fill; else args.clear_fill = true; }
        if (hasWidth) args.width = st.width;
        this.clear();
        await this.ds.edit("annot_set_props", args);
      } }]);
      return body;
    }, { title: info.name || "Yorum" });
  }

  // --- eylem çubuğu
  showBar(actions) {
    this.hideBar();
    this.bar = h("div", { class: "actionbar" }, actions.map(([ic, label, fn, danger]) =>
      h("button", { class: danger ? "danger" : "", onclick: fn }, icon(ic), label)));
    this.ds.wrap.append(this.bar);
  }

  hideBar() {
    this.bar?.remove();
    this.bar = null;
  }

  clear() {
    this.sel = null;
    this.annot = null;
    this.drag = null;
    this.v.clearLayer("sel");
    this.v.clearLayer("handles");
    this.hideBar();
  }

  docChanged() {
    this.clear();
    this.fieldsDrawn.clear();
    this.refreshOverlays();
  }

  refreshOverlays() {
    this.fieldsDrawn.clear();
    if (this.annot) this._drawAnnot();
    this.visible(...this._lastVisible || [0, 0]);
  }

  /** Görünen sayfaların form alanı vurgusu. */
  async visible(a, b) {
    this._lastVisible = [a, b];
    if (!this.ds.info.has_fields) return;
    const show = store.getSettings().showFields;
    for (let i = a; i <= b; i++) {
      const id = this.ds.pageId(i);
      if (this.fieldsDrawn.get(i) === `${id}:${show}`) continue;
      this.fieldsDrawn.set(i, `${id}:${show}`);
      if (!show) { this.v.clearLayer("fields", i); continue; }
      const fields = await this.ds.fields(i);
      if (this.ds.pageId(i) !== id) continue;
      this.v.drawRects(i, "fields", (fields || []).filter((f) => !f.read_only && f.kind !== 1).map((f) => f.rect),
        { fill: "rgba(31,111,235,0.10)", stroke: "rgba(31,111,235,0.45)", "stroke-width": 0.6 });
    }
  }
}

export function handlePoints(d) {
  const cx = (d[0] + d[2]) / 2;
  const cy = (d[1] + d[3]) / 2;
  return [[d[0], d[1]], [d[2], d[1]], [d[0], d[3]], [d[2], d[3]], [cx, d[1]], [cx, d[3]], [d[0], cy], [d[2], cy]];
}

/** En yakın tutamaç. Dokunma payı nesnenin boyutuyla sınırlanır; küçük nesnenin ortasından tutunca
 * boyutlandırma değil taşıma yapılır. */
export function nearestHandle(d, hit, z) {
  const wpx = (d[2] - d[0]) * z;
  const hpx = (d[3] - d[1]) * z;
  const tolPx = Math.max(10, Math.min(22, Math.min(wpx, hpx) / 3));
  const names = ["tl", "tr", "bl", "br", "t", "b", "l", "r"];
  const pts = handlePoints(d);
  let best = null;
  let bestD = Infinity;
  for (let k = 0; k < pts.length; k++) {
    const dist = Math.hypot(hit.x - pts[k][0], hit.y - pts[k][1]) * z;
    if (dist <= tolPx && dist < bestD) { best = names[k]; bestD = dist; }
  }
  return best;
}

/** Masaüstü resize_rect: ekran yönündeki tutamaç sürüklemesi. */
export function resizeRect(o, handle, dx, dy, keepRatio) {
  const r = [...o];
  if (handle.includes("l")) r[0] += dx;
  if (handle.includes("r")) r[2] += dx;
  if (handle.includes("t")) r[1] += dy;
  if (handle.includes("b")) r[3] += dy;
  if (r[0] > r[2]) [r[0], r[2]] = [r[2], r[0]];
  if (r[1] > r[3]) [r[1], r[3]] = [r[3], r[1]];
  const ow = o[2] - o[0];
  const oh = o[3] - o[1];
  if (keepRatio && handle.length === 2 && ow > 0 && oh > 0) {
    const ratio = ow / oh;
    const w = r[2] - r[0];
    const hh = r[3] - r[1];
    if (w / Math.max(hh, 1e-6) > ratio) {
      const nw = hh * ratio;
      if (handle.includes("l")) r[0] = r[2] - nw; else r[2] = r[0] + nw;
    } else {
      const nh = w / ratio;
      if (handle.includes("t")) r[1] = r[3] - nh; else r[3] = r[1] + nh;
    }
  }
  return r;
}

// ======================================================================== işaretleme (vurgula, altını çiz…)
const MARKUP_HINT = "Metnin üzerinden parmağınızı sürükleyin; kelimeye dokunmak o kelimeyi işaretler.";

class MarkupTool extends Tool {
  constructor(ds, name) {
    super(ds, name);
    this.draws = true;
    this.hint = MARKUP_HINT;
  }
  swatch() { return rgbCss(this.s[this.name]); }
  styleSheet() {
    const pal = this.name === "highlight" ? HIGHLIGHTS : PALETTE;
    sheet((sh) => h("div", {}, field("Renk", swatchRow(this.s[this.name], (c) => { saveTs({ [this.name]: c }); this.ds.updateStyleBtn(); sh.close(); }, { palette: pal }))),
      { title: { highlight: "Vurgu rengi", underline: "Altını çizme rengi", strike: "Üstünü çizme rengi", squiggly: "Dalgalı çizgi rengi" }[this.name] });
  }
  activate() {
    // görünen sayfaların metni önceden alınır; sürükleme hemen başlayınca beklenmesin
    const v = this.v;
    for (const i of [v.curPage, v.curPage + 1]) if (i < v.pages.length) this.ds.chars(i).catch(() => {});
  }
  down(hit) {
    const sel = { i: hit.i, a: null, b: null, x: hit.u[0], y: hit.u[1], last: null };
    this.sel = sel;
    this.pc = null;
    this.pcP = this.ds.chars(hit.i).then((pc) => {
      if (this.sel === sel && pc?.n) {
        this.pc = pc;
        sel.a = hitChar(pc, sel.x, sel.y);
        sel.b = sel.a;
        if (sel.last) this.move(sel.last);
      }
      return pc;
    }).catch(() => null);
  }
  move(hit) {
    const s = this.sel;
    if (!s || !hit || hit.i !== s.i) return;
    s.last = hit;
    if (!this.pc || s.a === null) return;
    const k = hitChar(this.pc, hit.u[0], hit.u[1]);
    if (k === null) return;
    s.b = k;
    this.v.drawRects(s.i, "tool", rangeRects(this.pc, s.a, s.b), { fill: rgbCss(this.s[this.name], 0.4) });
  }
  async up(hit, e, tap) {
    const s = this.sel;
    this.sel = null;
    this.v.clearLayer("tool");
    if (!s) return;
    const pc = await this.pcP;
    if (!pc?.n) {
      toast("Bu sayfada metin yok; taranmışsa önce Metin tanıma (OCR) uygulayın.");
      return;
    }
    let a = s.a ?? hitChar(pc, s.x, s.y);
    let b = s.last ? hitChar(pc, s.last.u[0], s.last.u[1]) : a;
    if (a === null) return;
    if (b === null) b = a;
    if (tap || a === b) {
      const w = wordAt(pc, s.x, s.y);
      if (!w) return;
      [a, b] = w;
    }
    await this.ds.edit("annot_add_markup", { pno: s.i, kind: this.name, a, b, color: this.s[this.name], opacity: 1 });
  }
  cancel() { this.sel = null; super.cancel(); }
}

// ======================================================================== not
class NoteTool extends Tool {
  constructor(ds, name) {
    super(ds, name);
    this.hint = "Notun konacağı yere dokunun.";
  }
  swatch() { return rgbCss(this.s.note_color); }
  styleSheet() {
    sheet((sh) => h("div", {}, field("Not rengi", swatchRow(this.s.note_color, (c) => { saveTs({ note_color: c }); this.ds.updateStyleBtn(); sh.close(); }))), { title: "Not" });
  }
  async tap(hit) {
    if (!hit?.inside) return;
    focusKeyboardProxy();
    const text = await promptBox("", { title: "Not ekle", multiline: true, ok: "Ekle", placeholder: "Not metni" });
    if (!text || !text.trim()) return;
    await this.ds.edit("annot_add_note", { pno: hit.i, point: hit.u, text: text.trim(), color: this.s.note_color });
  }
}

// ======================================================================== kalem
class InkTool extends Tool {
  constructor(ds, name) {
    super(ds, name);
    this.draws = true;
    this.hint = "Parmağınızla çizin. Çizim kısa süre sonra kaydedilir; kaydırmak için iki parmak kullanın.";
    this.page = -1;
    this.strokes = [];
    this.cur = null;
  }
  swatch() { return rgbCss(this.s.ink); }
  styleSheet() {
    const s = this.s;
    sheet(() => h("div", {},
      field("Renk", swatchRow(s.ink, (c) => { saveTs({ ink: c }); this.ds.updateStyleBtn(); })),
      field("Kalınlık", rangeRow(0.5, 12, 0.5, s.ink_width, (v) => `${v} pt`, (v) => saveTs({ ink_width: v }))),
      field("Opaklık", rangeRow(10, 100, 5, Math.round(s.ink_opacity * 100), (v) => `%${v}`, (v) => saveTs({ ink_opacity: v / 100 })))),
    { title: "Kalem" });
  }
  down(hit) {
    if (this.page >= 0 && hit.i !== this.page) this.flush();
    clearTimeout(this.timer);
    this.page = hit.i;
    this.cur = [[hit.x, hit.y]];
    this._draw();
  }
  move(hit) {
    if (!this.cur || hit.i !== this.page) return;
    const last = this.cur[this.cur.length - 1];
    if (Math.abs(hit.x - last[0]) + Math.abs(hit.y - last[1]) > 0.6 / Math.max(0.5, this.v.pz(this.page))) {
      this.cur.push([hit.x, hit.y]);
      this._draw();
    }
  }
  up() {
    if (!this.cur) return;
    if (this.cur.length === 1) this.cur.push([this.cur[0][0] + 0.5, this.cur[0][1] + 0.5]);
    this.strokes.push(this.cur);
    this.cur = null;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 2500);
  }
  cancel() {
    this.cur = null;
    this._draw();
  }
  _draw() {
    this.v.clearLayer("tool");
    if (this.page < 0) return;
    const g = this.v.layer(this.page, "tool");
    const all = [...this.strokes, ...(this.cur ? [this.cur] : [])];
    for (const s of all) {
      g.append(Viewer.svg("polyline", { points: s.map((p) => p.join(",")).join(" "), fill: "none", stroke: rgbCss(this.s.ink, this.s.ink_opacity),
        "stroke-width": this.s.ink_width, "stroke-linecap": "round", "stroke-linejoin": "round" }));
    }
  }
  async flush() {
    clearTimeout(this.timer);
    const page = this.page;
    const strokes = this.strokes;
    this.strokes = [];
    this.page = -1;
    if (page < 0 || !strokes.length) { this._draw(); return; }
    const u = strokes.map((s) => s.map(([x, y]) => this.v.toUnrot(page, x, y)));
    const st = this.s;
    await this.ds.edit("annot_add_ink", { pno: page, strokes: u, color: st.ink, width: st.ink_width, opacity: st.ink_opacity });
    this.v.clearLayer("tool");
  }
  deactivate() { this.flush(); }
}

// ======================================================================== sürükleyerek alan (şekil, karartma, kırpma)
class DragTool extends Tool {
  constructor(ds, name) {
    super(ds, name);
    this.draws = true;
    this.drag = null;
  }
  down(hit) {
    if (!hit.inside) return false;
    this.drag = { i: hit.i, a: [hit.x, hit.y], b: [hit.x, hit.y] };
  }
  move(hit) {
    if (!this.drag || hit.i !== this.drag.i) return;
    this.drag.b = this.constrain(this.drag.a, [hit.x, hit.y]);
    this.preview();
  }
  constrain(a, b) { return b; }
  async up(hit, e, tap) {
    const d = this.drag;
    this.drag = null;
    this.v.clearLayer("tool");
    if (!d) return;
    const w = Math.abs(d.b[0] - d.a[0]);
    const hh = Math.abs(d.b[1] - d.a[1]);
    if (tap || (w < 3 && hh < 3)) return this.tapped?.(d.i, d.a);
    await this.finished(d.i, d.a, d.b, d);
  }
  cancel() { this.drag = null; super.cancel(); }
  dispRect(d = this.drag) {
    const { a, b } = d;
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  }
}

class ShapeTool extends DragTool {
  constructor(ds, name) {
    super(ds, name);
    this.hint = { rect: "Dikdörtgen çizmek için sürükleyin.", ellipse: "Elips çizmek için sürükleyin.", line: "Çizgi çizmek için sürükleyin.",
      arrow: "Ok çizmek için başlangıçtan uca doğru sürükleyin." }[name];
  }
  swatch() { return rgbCss(this.s.stroke); }
  styleSheet() {
    const s = this.s;
    const closed = this.name === "rect" || this.name === "ellipse";
    sheet(() => h("div", {},
      field("Çizgi rengi", swatchRow(s.stroke, (c) => { saveTs({ stroke: c }); this.ds.updateStyleBtn(); })),
      closed ? field("Dolgu", swatchRow(s.fill, (c) => saveTs({ fill: c }), { allowNone: true })) : null,
      field("Kalınlık", rangeRow(0.5, 12, 0.5, s.width, (v) => `${v} pt`, (v) => saveTs({ width: v }))),
      field("Opaklık", rangeRow(10, 100, 5, Math.round(s.opacity * 100), (v) => `%${v}`, (v) => saveTs({ opacity: v / 100 })))),
    { title: { rect: "Dikdörtgen", ellipse: "Elips", line: "Çizgi", arrow: "Ok" }[this.name] });
  }
  preview() {
    const s = this.s;
    const g = this.v.layer(this.drag.i, "tool");
    g.replaceChildren();
    const [x0, y0, x1, y1] = this.dispRect();
    const attrs = { stroke: rgbCss(s.stroke, s.opacity), "stroke-width": s.width, fill: s.fill && (this.name === "rect" || this.name === "ellipse") ? rgbCss(s.fill, s.opacity) : "none" };
    if (this.name === "rect") g.append(Viewer.svg("rect", { x: x0, y: y0, width: x1 - x0, height: y1 - y0, ...attrs }));
    else if (this.name === "ellipse") g.append(Viewer.svg("ellipse", { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, rx: (x1 - x0) / 2, ry: (y1 - y0) / 2, ...attrs }));
    else {
      const { a, b } = this.drag;
      g.append(Viewer.svg("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1], ...attrs, "stroke-linecap": "round" }));
      if (this.name === "arrow") {
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const L = Math.max(6, s.width * 4);
        const p1 = [b[0] - L * Math.cos(ang - 0.45), b[1] - L * Math.sin(ang - 0.45)];
        const p2 = [b[0] - L * Math.cos(ang + 0.45), b[1] - L * Math.sin(ang + 0.45)];
        g.append(Viewer.svg("polygon", { points: `${b.join(",")} ${p1.join(",")} ${p2.join(",")}`, fill: rgbCss(s.stroke, s.opacity) }));
      }
    }
  }
  async finished(i, a, b) {
    const s = this.s;
    let ua;
    let ub;
    if (this.name === "rect" || this.name === "ellipse") {
      const r = this.v.rectToUnrot(i, [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
      ua = [r[0], r[1]];
      ub = [r[2], r[3]];
    } else {
      ua = this.v.toUnrot(i, ...a);
      ub = this.v.toUnrot(i, ...b);
    }
    await this.ds.edit("annot_add_shape", { pno: i, kind: this.name, a: ua, b: ub, stroke: s.stroke, fill: s.fill, width: s.width, opacity: s.opacity });
  }
}

class RedactTool extends DragTool {
  constructor(ds, name) {
    super(ds, name);
    this.hint = "Gizlenecek alanı sürükleyerek işaretleyin. Sonra Araçlar > Karartmaları uygula.";
  }
  swatch() { return rgbCss(this.s.redact_fill); }
  styleSheet() {
    menu([{ title: "Karartma dolgusu" },
      { label: "Siyah", icon: "checkboxBlankCircleOutline", onClick: () => { saveTs({ redact_fill: [0, 0, 0] }); this.ds.updateStyleBtn(); } },
      { label: "Beyaz", icon: "checkboxBlankCircleOutline", onClick: () => { saveTs({ redact_fill: [1, 1, 1] }); this.ds.updateStyleBtn(); } },
      "-", { label: "Metin ara ve karart…", icon: "magnify", onClick: () => this.ds.app.extras.redactSearch(this.ds) },
      { label: "Karartmaları uygula…", icon: "checkCircleOutline", onClick: () => this.ds.app.extras.applyRedactions(this.ds) }]);
  }
  preview() {
    const g = this.v.layer(this.drag.i, "tool");
    g.replaceChildren();
    const [x0, y0, x1, y1] = this.dispRect();
    g.append(Viewer.svg("rect", { x: x0, y: y0, width: x1 - x0, height: y1 - y0, fill: "rgba(0,0,0,0.25)", stroke: "#cf222e", "stroke-width": 1.2 / this.v.pz(this.drag.i) }));
  }
  async finished(i, a, b, d) {
    const r = this.v.rectToUnrot(i, this.dispRect(d));
    if (await this.ds.edit("redact_mark", { pno: i, rect: r, fill: this.s.redact_fill })) {
      toast("Alan karartma için işaretlendi. Kalıcı yapmak için: Araçlar > Karartmaları uygula.", 3500);
    }
  }
}

class CropTool extends DragTool {
  constructor(ds, name) {
    super(ds, name);
    this.hint = "Tutmak istediğiniz alanı sürükleyerek seçin.";
  }
  preview() {
    const p = this.v.pages[this.drag.i];
    const g = this.v.layer(this.drag.i, "tool");
    g.replaceChildren();
    const [x0, y0, x1, y1] = this.dispRect();
    const z = this.v.pz(this.drag.i);
    g.append(Viewer.svg("path", { d: `M0 0H${p.w}V${p.h}H0Z M${x0} ${y0}V${y1}H${x1}V${y0}Z`, fill: "rgba(0,0,0,0.35)", "fill-rule": "evenodd" }));
    g.append(Viewer.svg("rect", { x: x0, y: y0, width: x1 - x0, height: y1 - y0, fill: "none", stroke: ACCENT, "stroke-width": 1.5 / z, "stroke-dasharray": `${5 / z} ${4 / z}` }));
  }
  async finished(i, a, b, d) {
    const rect = this.v.rectToUnrot(i, this.dispRect(d));
    const n = this.v.pages.length;
    const c = n > 1 ? await choiceBox(`Seçilen alan ${n} sayfalık belgede nereye uygulansın?`, ["Yalnızca bu sayfa", "Tüm sayfalar"], { title: "Kırp" }) : 0;
    if (c < 0) return;
    const pages = c === 0 ? [i] : [...Array(n).keys()];
    await this.ds.edit("crop", { pages, rect });
  }
}

// ======================================================================== metni düzenle
class EditTextTool extends Tool {
  constructor(ds, name) {
    super(ds, name);
    this.hint = "Düzenlemek istediğiniz metne dokunun.";
    this.editor = null;
  }
  swatch() { return undefined; }
  activate() {
    this.ds.app.fonts?.ensure();
  }
  async tap(hit) {
    if (this.editor) {
      await this.editor.commit();
      return;
    }
    if (!hit?.inside) return;
    focusKeyboardProxy();       // iOS klavyesi dokunma anında açılmalı
    this.ds.updateHint("Açılıyor…");
    const mode = this.s.edit_mode;
    const unit = await this.ds.call("edit_begin", { pno: hit.i, point: hit.u, mode });
    this.ds.updateHint();
    if (!unit || unit.none) { blurKeyboardProxy(); return; }
    this.editor = new RichEditor(this.ds, hit.i, unit, {
      onDone: () => { this.editor = null; this.ds.updateHint(); },
      mode,
      onMode: (m) => saveTs({ edit_mode: m }),
    });
    this.ds.select.commitEditing = () => this.editor?.commit();
  }
  deactivate() {
    this.editor?.commit();
    this.ds.select.commitEditing = null;
  }
}

// ======================================================================== metin ekle
class AddTextTool extends Tool {
  constructor(ds, name) {
    super(ds, name);
    this.hint = "Metnin başlayacağı yere dokunun.";
    this.editor = null;
  }
  swatch() { return rgbCss(this.s.text_color); }
  activate() { this.ds.app.fonts?.ensure(); }
  styleSheet() { textStyleSheet(this.ds); }
  async tap(hit) {
    if (this.editor) {
      await this.editor.commit();
      return;
    }
    if (!hit?.inside) return;
    focusKeyboardProxy();
    if (!(await this.ds.allowed("modify", "içerik düzenleme"))) { blurKeyboardProxy(); return; }
    this.editor = new PlainEditor(this.ds, hit.i, [hit.x, hit.y], {
      onDone: () => { this.editor = null; },
    });
    this.ds.select.commitEditing = () => this.editor?.commit();
  }
  deactivate() {
    this.editor?.commit();
    this.ds.select.commitEditing = null;
  }
}

export function textStyleSheet(ds, onChange) {
  const s = ts();
  const fams = ds.app.fontFamilies || ["Arial"];
  sheet(() => h("div", {},
    field("Yazı tipi", h("select", { class: "input", onchange: (e) => { saveTs({ text_family: e.target.value }); onChange?.(); } },
      fams.map((f) => h("option", { value: f, selected: f === s.text_family || (s.text_family === "Arial" && f === "Liberation Sans") }, fontLabel(f))))),
    field("Boyut", rangeRow(6, 72, 1, s.text_size, (v) => `${v} pt`, (v) => { saveTs({ text_size: v }); onChange?.(); })),
    field("Renk", swatchRow(s.text_color, (c) => { saveTs({ text_color: c }); ds.updateStyleBtn(); onChange?.(); })),
    checkRow("Kalın", s.text_bold, (v) => { saveTs({ text_bold: v }); onChange?.(); }),
    checkRow("İtalik", s.text_italic, (v) => { saveTs({ text_italic: v }); onChange?.(); })),
  { title: "Metin biçimi" });
}

export const FONT_LABELS = { "Liberation Sans": "Arial benzeri (Liberation Sans)", "Liberation Serif": "Times benzeri (Liberation Serif)",
  "Liberation Mono": "Courier benzeri (Liberation Mono)", Carlito: "Calibri benzeri (Carlito)", Caladea: "Cambria benzeri (Caladea)" };
export const fontLabel = (f) => FONT_LABELS[f] || f;

// ======================================================================== resim ve nesneler
export class ImageTool extends Tool {
  constructor(ds, name, opts = {}) {
    super(ds, name);
    this.hint = "Bir resme dokunarak seçin; sürükleyerek taşıyın, köşelerden boyutlandırın.";
    this.sel = null;          // {i, obj}
    this.objs = new Map();    // sayfa kimliği -> nesneler (eşzamanlı erişim için)
    this.placing = opts.placing || null;   // {data, label, w, h}
    if (this.placing) this.hint = `${this.placing.label}: yerleştirmek için sayfaya dokunun.`;
  }
  swatch() { return undefined; }
  activate() {
    this.addBtn = h("button", { class: "tool", onclick: () => this.pickImage() }, icon("imagePlusOutline"), "Resim ekle");
    this.ds.tray.querySelector('[data-tool="image"]')?.after(this.addBtn);
  }
  deactivate() {
    this.addBtn?.remove();
    this._clearSel();
  }
  async pickImage() {
    const files = await pickFiles({ accept: IMAGE_ACCEPT });
    if (!files.length) return;
    const img = await readImageFile(files[0]).catch((e) => { errorBox(e); return null; });
    if (!img) return;
    this.placing = { data: img.data, label: "Resim", w: img.w, h: img.h };
    this.ds.updateHint("Resim: yerleştirmek için sayfaya dokunun.");
  }
  async _objectsOf(i) {
    const id = this.ds.pageId(i);
    if (this.objs.has(id)) return this.objs.get(id);
    const list = (await this.ds.objects(i)) || [];
    this.objs.set(id, list);
    return list;
  }
  _objAtSync(hit) {
    const list = this.objs.get(this.ds.pageId(hit.i));
    if (!list) return null;
    for (let k = list.length - 1; k >= 0; k--) {
      if (pointInQuad(hit.u, list[k].quad)) return list[k];
    }
    return null;
  }
  async tap(hit) {
    if (this.placing) return this.place(hit);
    if (!hit?.inside) { this._clearSel(); return; }
    await this._objectsOf(hit.i);
    const o = this._objAtSync(hit);
    if (o) this._select(hit.i, o);
    else this._clearSel();
  }
  async place(hit) {
    if (!hit?.inside) return;
    const pl = this.placing;
    this.placing = null;
    const p = this.v.pages[hit.i];
    let tw = Math.min(p.w * 0.35, Math.max(80, (pl.w * 72) / 150));
    if (pl.label === "İmza") tw = Math.min(p.w * 0.3, 160);
    const th = (tw * pl.h) / pl.w;
    const d = [hit.x - tw / 2, hit.y - th / 2, hit.x + tw / 2, hit.y + th / 2];
    const rect = this.v.rectToUnrot(hit.i, d);
    const obj = await this.ds.edit("image_insert", { pno: hit.i, rect, data: pl.data, label: pl.label });
    this.ds.updateHint(this.hint = "Taşımak için sürükleyin, köşelerden boyutlandırın.");
    if (obj && typeof obj === "object") {
      this.objs.clear();
      await this._objectsOf(hit.i);
      this._select(hit.i, obj);
      toast(`${pl.label} eklendi.`);
    }
  }
  _select(i, obj) {
    this.sel = { i, obj };
    this._draw();
    this.showBar();
  }
  _clearSel() {
    this.sel = null;
    this.drag = null;
    this.v.clearLayer("handles");
    this.bar?.remove();
    this.bar = null;
  }
  showBar() {
    this.bar?.remove();
    this.bar = h("div", { class: "actionbar" },
      h("button", { onclick: () => this.saveImage() }, icon("trayArrowDown"), "Kaydet"),
      h("button", { class: "danger", onclick: () => this.deleteSel() }, icon("deleteOutline"), "Sil"),
      h("button", { onclick: () => this._clearSel() }, icon("close"), "Kapat"));
    this.ds.wrap.append(this.bar);
  }
  _draw(dispRect = null) {
    this.v.clearLayer("handles");
    if (!this.sel) return;
    const { i, obj } = this.sel;
    const d = dispRect || this.v.rectToDisplay(i, obj.rect);
    const g = this.v.layer(i, "handles");
    const z = this.v.pz(i);
    g.append(Viewer.svg("rect", { x: d[0], y: d[1], width: d[2] - d[0], height: d[3] - d[1], fill: "rgba(31,111,235,0.06)", stroke: ACCENT, "stroke-width": 1.5 / z }));
    for (const [x, y] of handlePoints(d)) g.append(Viewer.svg("circle", { cx: x, cy: y, r: 7 / z, fill: "#fff", stroke: ACCENT, "stroke-width": 1.5 / z }));
  }
  _handleAt(hit) {
    if (!this.sel || hit.i !== this.sel.i) return null;
    return nearestHandle(this.v.rectToDisplay(hit.i, this.sel.obj.rect), hit, this.v.pz(hit.i));
  }
  grab(hit) {
    if (this.placing || !hit) return false;
    if (this.sel && hit.i === this.sel.i && (this._handleAt(hit) || pointInQuad(hit.u, this.sel.obj.quad))) return true;
    return !!this._objAtSync(hit);
  }
  down(hit) {
    if (!this.sel || hit.i !== this.sel.i || !(this._handleAt(hit) || pointInQuad(hit.u, this.sel.obj.quad))) {
      const o = this._objAtSync(hit);
      if (!o) return false;
      this._select(hit.i, o);
    }
    this.bar?.remove();
    this.drag = { handle: this._handleAt(hit), x0: hit.x, y0: hit.y, d0: this.v.rectToDisplay(this.sel.i, this.sel.obj.rect), moved: false };
  }
  move(hit) {
    const dr = this.drag;
    if (!dr || hit.i !== this.sel.i) return;
    const dx = hit.x - dr.x0;
    const dy = hit.y - dr.y0;
    if (Math.abs(dx) + Math.abs(dy) > 1.5 / this.v.pz(this.sel.i)) dr.moved = true;
    dr.cur = dr.handle ? resizeRect(dr.d0, dr.handle, dx, dy, true) : [dr.d0[0] + dx, dr.d0[1] + dy, dr.d0[2] + dx, dr.d0[3] + dy];
    this._draw(dr.cur);
  }
  async up() {
    const dr = this.drag;
    this.drag = null;
    if (!this.sel) return;
    if (!dr?.moved || !dr.cur) { this._draw(); this.showBar(); return; }
    const { i, obj } = this.sel;
    const target = this.v.rectToUnrot(i, dr.cur);
    if (target[2] - target[0] < 2 || target[3] - target[1] < 2) { this._draw(); this.showBar(); return; }
    const res = await this.ds.edit("object_transform", { pno: i, index: obj.index, name: obj.name, rect: target });
    this.objs.clear();
    if (res && typeof res === "object") {
      await this._objectsOf(i);
      this._select(i, res);
    } else {
      this._clearSel();
    }
  }
  cancel() {
    this.drag = null;
    this._draw();
  }
  async deleteSel() {
    if (!this.sel) return;
    const { i, obj } = this.sel;
    this._clearSel();
    await this.ds.edit("object_delete", { pno: i, index: obj.index, name: obj.name });
    this.objs.clear();
  }
  async saveImage() {
    if (!this.sel) return;
    const { i, obj } = this.sel;
    const r = await this.ds.call("object_image", { pno: i, index: obj.index, name: obj.name });
    if (!r) return;
    const base = safeName(this.ds.rec.name.replace(/\.pdf$/i, ""));
    offerFiles([{ name: `${base}_resim_s${i + 1}.${r.ext}`, data: r.data }], { title: "Resim hazır" });
  }
}

export function pointInQuad(p, q) {
  // q: [ul, ur, lr, ll]
  let inside = false;
  for (let a = 0, b = q.length - 1; a < q.length; b = a++) {
    const [xa, ya] = q[a];
    const [xb, yb] = q[b];
    if ((ya > p[1]) !== (yb > p[1]) && p[0] < ((xb - xa) * (p[1] - ya)) / (yb - ya || 1e-9) + xa) inside = !inside;
  }
  return inside;
}

export const TOOLS = {
  highlight: MarkupTool, underline: MarkupTool, strike: MarkupTool, squiggly: MarkupTool,
  note: NoteTool, ink: InkTool, rect: ShapeTool, ellipse: ShapeTool, line: ShapeTool, arrow: ShapeTool,
  redact: RedactTool, crop: CropTool, edittext: EditTextTool, addtext: AddTextTool, image: ImageTool,
};

void charRect;
