// Sayfa yöneticisi: küçük resimler, sürükleyerek sıralama, çoklu seçim, döndür/sil/çoğalt/ayır/böl/ekle.
import { engine } from "./engine.js";
import { h, icon, iconBtn, menu, sheet, field, segmented, toast, confirmBox, errorBox, progress, pickFiles, PDF_ACCEPT, IMAGE_ACCEPT, promptBox } from "./ui.js";
import { offerFiles, safeName } from "./share.js";
import { parseRanges, rangesToPages } from "./extras.js";
import { askPasswordIfNeeded } from "./convert.js";
import { readImageFile, isImageFile, isPdfFile } from "./images.js";

const THUMB = 360;

export const pages = {
  open(ds) {
    new PageManager(ds);
  },
};

class PageManager {
  constructor(ds) {
    this.ds = ds;
    this.sel = new Set();
    this.selecting = false;
    this.thumbs = new Map();       // sayfa kimliği -> canvas
    this.items = [];
    this.title = h("div", { class: "title" });
    this.selBtn = h("button", { class: "icon-btn", onclick: () => this.toggleSelect() }, "Seç");
    this.top = h("div", { class: "bar" }, h("button", { class: "icon-btn", onclick: () => this.close() }, "Bitti"), this.title, this.selBtn);
    this.grid = h("div", { class: "pm-grid" });
    this.bottom = h("div", { class: "bar bottom", style: { justifyContent: "space-around" } });
    this.el = h("div", { class: "screen rise", style: { zIndex: 40 } }, this.top, this.grid, this.bottom);
    ds.el.append(this.el);
    this.io = new IntersectionObserver((ents) => {
      for (const e of ents) if (e.isIntersecting) this.loadThumb(+e.target.dataset.i);
    }, { root: this.grid, rootMargin: "300px" });
    this.unsub = engine.on("state", (s) => { if (s.pages || s.dirty?.length) this.render(s.dirty || []); });
    this.render();
    this.grid.addEventListener("contextmenu", (e) => e.preventDefault());
    this._back = { close: () => this.close() };
    this.ds.app.pushLayer?.(this._back);
  }

  close() {
    this.io.disconnect();
    this.unsub();
    this.el.remove();
    for (const c of this.thumbs.values()) { c.width = c.height = 1; }
    this.ds.app.popLayer?.(this._back);
  }

  toggleSelect(on = !this.selecting) {
    this.selecting = on;
    if (!on) this.sel.clear();
    this.selBtn.textContent = on ? "Vazgeç" : "Seç";
    this.render();
  }

  render(dirty = []) {
    const ds = this.ds;
    const n = ds.pages.length;
    for (const i of dirty) this.thumbs.delete(ds.pageId(i));
    for (const k of [...this.sel]) if (k >= n) this.sel.delete(k);
    this.title.replaceChildren(this.selecting ? `${this.sel.size} sayfa seçili` : `Sayfalar (${n})`);
    this.io.disconnect();
    const live = new Set(ds.pages.map((g) => g[0]));
    for (const id of [...this.thumbs.keys()]) if (!live.has(id)) this.thumbs.delete(id);
    this.grid.replaceChildren(...ds.pages.map((g, i) => {
      const [id, w, hh] = g;
      const holder = h("div", { class: "pm-thumb" });
      const c = this.thumbs.get(id);
      if (c) holder.append(c);
      else holder.append(h("div", { class: "ph", style: { aspectRatio: `${w} / ${hh}`, width: w > hh ? "100%" : "auto", height: w > hh ? "auto" : "100%" } }));
      const item = h("div", { class: `pm-item ${this.sel.has(i) ? "sel" : ""}`, dataset: { i } }, holder, h("span", {}, String(i + 1)),
        h("i", { class: "tick" }, icon("check", "s")));
      this._bindItem(item, i);
      this.io.observe(item);
      return item;
    }));
    this.renderBottom();
  }

  async loadThumb(i) {
    const id = this.ds.pageId(i);
    if (id === undefined || this.thumbs.has(id)) return;
    this.thumbs.set(id, null);
    try {
      const t = await engine.call("thumb", { pno: i, size: Math.round(THUMB * Math.min(2, window.devicePixelRatio || 1)) });
      if (this.ds.pageId(i) !== id) { this.thumbs.delete(id); return; }
      const c = h("canvas");
      c.width = t.w;
      c.height = t.h;
      c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(t.data.buffer, t.data.byteOffset, t.data.byteLength), t.w, t.h), 0, 0);
      c.style.aspectRatio = `${t.w} / ${t.h}`;
      c.style.width = t.w >= t.h ? "100%" : "auto";
      c.style.height = t.w >= t.h ? "auto" : "100%";
      this.thumbs.set(id, c);
      const holder = this.grid.querySelector(`.pm-item[data-i="${i}"] .pm-thumb`);
      if (holder) holder.replaceChildren(c);
    } catch {
      this.thumbs.delete(id);
    }
  }

  renderBottom() {
    const b = (ic, label, fn, danger = false, disabled = false) => h("button", { class: "tool", style: danger ? { color: "var(--danger)" } : {}, disabled, onclick: fn }, icon(ic), label);
    const none = this.sel.size === 0;
    if (this.selecting) {
      this.bottom.replaceChildren(
        b("rotateLeft", "Sola", () => this.rotate(-90), false, none), b("rotateRight", "Sağa", () => this.rotate(90), false, none),
        b("contentDuplicate", "Çoğalt", () => this.duplicate(), false, none), b("exportVariant", "Ayrı PDF", () => this.extract(), false, none),
        b("fileImageOutline", "Resim", () => this.ds.app.convert.toImages(this.ds, [...this.sel].sort((x, y) => x - y)), false, none),
        b("deleteOutline", "Sil", () => this.remove(), true, none));
    } else {
      this.bottom.replaceChildren(
        b("filePlusOutline", "Ekle", () => this.addMenu()), b("callSplit", "Böl", () => this.split()),
        b("rotateRight", "Tümünü döndür", () => this.rotateAll()), b("checkboxMarkedCircleOutline", "Seç", () => this.toggleSelect(true)));
    }
  }

  // ------------------------------------------------------------ dokunma: seç, aç, uzun basıp sürükle
  _bindItem(item, i) {
    let timer = 0;
    let start = null;
    let dragging = false;
    item.addEventListener("pointerdown", (e) => {
      start = { x: e.clientX, y: e.clientY, id: e.pointerId };
      dragging = false;
      timer = setTimeout(() => {
        dragging = true;
        navigator.vibrate?.(10);
        this.startDrag(item, i, start);
      }, 380);
    });
    item.addEventListener("pointermove", (e) => {
      if (!start || dragging) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) { clearTimeout(timer); start = null; }
    });
    const end = () => { clearTimeout(timer); };
    item.addEventListener("pointercancel", () => { end(); start = null; });
    item.addEventListener("pointerup", () => {
      end();
      if (start && !dragging) this.tapItem(i);
      start = null;
    });
  }

  tapItem(i) {
    if (this.selecting) {
      if (this.sel.has(i)) this.sel.delete(i); else this.sel.add(i);
      this.render();
      return;
    }
    this.close();
    this.ds.viewer.goToPage(i);
  }

  startDrag(item, i, start) {
    const moving = this.selecting && this.sel.has(i) ? [...this.sel].sort((a, b) => a - b) : [i];
    const rect = item.getBoundingClientRect();
    const ghost = item.cloneNode(true);
    ghost.classList.add("pm-ghost");
    Object.assign(ghost.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px` });
    document.body.append(ghost);
    for (const k of moving) this.grid.querySelector(`.pm-item[data-i="${k}"]`)?.classList.add("dragging");
    const marker = h("div", { class: "pm-drop" });
    let target = null;
    const offX = start.x - rect.left;
    const offY = start.y - rect.top;
    const move = (e) => {
      e.preventDefault();
      ghost.style.left = `${e.clientX - offX}px`;
      ghost.style.top = `${e.clientY - offY}px`;
      // hedef: parmağın altındaki öğenin önü ya da arkası
      const items = [...this.grid.querySelectorAll(".pm-item")];
      let best = null;
      let bestD = Infinity;
      for (const it of items) {
        const r = it.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const d = Math.hypot(e.clientX - cx, e.clientY - cy);
        if (d < bestD) { bestD = d; best = { it, before: e.clientX < cx, r }; }
      }
      if (best) {
        const k = +best.it.dataset.i;
        target = best.before ? k : k + 1;
        marker.style.left = best.before ? "-9px" : "";
        marker.style.right = best.before ? "" : "-9px";
        best.it.append(marker);
      }
      // kenara yaklaşınca kaydır
      const gr = this.grid.getBoundingClientRect();
      if (e.clientY < gr.top + 50) this.grid.scrollTop -= 12;
      else if (e.clientY > gr.bottom - 50) this.grid.scrollTop += 12;
    };
    const up = async () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("touchmove", block);
      ghost.remove();
      marker.remove();
      for (const el of this.grid.querySelectorAll(".dragging")) el.classList.remove("dragging");
      if (target === null) return;
      const noop = moving.length === 1 && (target === moving[0] || target === moving[0] + 1);
      if (noop) return;
      const res = await this.ds.edit("pages_move", { pages: moving, before: target });
      if (Array.isArray(res) && this.selecting) { this.sel = new Set(res); this.render(); }
    };
    const block = (e) => e.preventDefault();
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("touchmove", block, { passive: false });
  }

  selected() {
    return [...this.sel].sort((a, b) => a - b);
  }

  // ------------------------------------------------------------ işlemler
  async rotate(delta) {
    const p = this.selected();
    if (p.length) await this.ds.edit("pages_rotate", { pages: p, delta });
  }

  async rotateAll() {
    const c = await menu([{ label: "Tüm sayfaları sağa döndür", icon: "rotateRight", value: 90 }, { label: "Tüm sayfaları sola döndür", icon: "rotateLeft", value: -90 }]);
    if (c) await this.ds.edit("pages_rotate", { pages: [...Array(this.ds.pages.length).keys()], delta: c });
  }

  async duplicate() {
    const p = this.selected();
    if (p.length && (await this.ds.edit("pages_duplicate", { pages: p }))) {
      this.toggleSelect(false);
      toast(`${p.length} sayfa çoğaltıldı.`);
    }
  }

  async remove() {
    const p = this.selected();
    if (!p.length) return;
    if (p.length >= this.ds.pages.length) return errorBox("Belgedeki tüm sayfalar silinemez; en az bir sayfa kalmalı.");
    if (!(await confirmBox(`${p.length} sayfa silinsin mi? (Geri al ile dönebilirsiniz.)`, { ok: "Sil", danger: true }))) return;
    if (await this.ds.edit("pages_delete", { pages: p })) this.toggleSelect(false);
  }

  async extract() {
    const p = this.selected();
    if (!p.length) return;
    const data = await this.ds.call("pages_extract", { pages: p });
    if (!data) return;
    const base = safeName(this.ds.rec.name.replace(/\.pdf$/i, ""));
    const label = p.length === 1 ? `s${p[0] + 1}` : `s${p[0] + 1}-${p[p.length - 1] + 1}`;
    offerFiles([{ name: `${base}_${label}.pdf`, data }], { title: "Ayrı PDF hazır" });
  }

  async addMenu() {
    const n = this.ds.pages.length;
    const after = this.sel.size ? Math.max(...this.sel) + 1 : n;
    const where = this.sel.size ? `${after}. sayfadan sonra` : "Sona";
    const c = await menu([
      { title: where },
      { label: "Boş sayfa", icon: "fileDocumentOutline", value: "blank" },
      { label: "PDF'ten sayfa", icon: "filePdfBox", value: "pdf" },
      { label: "Fotoğraf / resim", icon: "imageMultipleOutline", value: "image" },
      { label: "Belge tara", sub: "Kamerayla ya da fotoğraftan; köşeler düzeltilir", icon: "documentScan", value: "scan" },
    ]);
    if (!c) return;
    if (c === "scan") return this.ds.app.scanner.insert(this.ds.app, this.ds, after, () => this.toggleSelect(false));
    if (c === "blank") {
      if (await this.ds.edit("pages_insert_blank", { at: after })) toast("Boş sayfa eklendi.");
      return;
    }
    const files = await pickFiles({ accept: c === "pdf" ? PDF_ACCEPT : IMAGE_ACCEPT, multiple: c === "image" });
    if (!files.length) return;
    let at = after;
    for (const f of files) {
      let data;
      let name = f.name;
      let password = null;
      let ranges = null;
      if (isImageFile(f)) {
        const im = await readImageFile(f).catch((e) => { errorBox(e); return null; });
        if (!im) continue;
        data = im.data;
        name = im.name;
      } else if (isPdfFile(f)) {
        data = new Uint8Array(await f.arrayBuffer());
        password = await askPasswordIfNeeded(data, f.name);
        if (password === false) continue;
        const info = await engine.call("probe", { data, password: password || null });
        if (info.page_count > 1) {
          const t = await promptBox(`“${f.name}” ${info.page_count} sayfa. Hangi sayfalar eklensin? (boş bırakırsanız tümü)`, { title: "Sayfa ekle", placeholder: `ör. 1-3, 5` });
          if (t === null) continue;
          if (t.trim()) {
            try { ranges = parseRanges(t, info.page_count); } catch (e) { await errorBox(e.message); continue; }
          }
        }
      } else continue;
      const added = await this.ds.edit("pages_insert_file", { data, name, at, ranges, password: password || null });
      if (typeof added === "number") at += added;
    }
    this.toggleSelect(false);
  }

  async split() {
    const n = this.ds.pages.length;
    if (n < 2) return errorBox("Tek sayfalık belge bölünemez.");
    let mode = "every";
    let every = 1;
    let text = "";
    const go = await new Promise((resolve) => {
      sheet((sh) => {
        const ev = h("input", { class: "input", type: "number", inputmode: "numeric", value: 1, min: 1, oninput: (e) => (every = Math.max(1, parseInt(e.target.value || "1", 10))) });
        const rg = h("input", { class: "input hidden", placeholder: `ör. 1-3, 4-7, 8-${n}`, oninput: (e) => (text = e.target.value) });
        sh.setFoot([{ label: "Böl", primary: true, onClick: () => sh.close(true) }]);
        return h("div", {}, field("Nasıl bölünsün?", segmented([["every", "Her N sayfada bir"], ["ranges", "Aralıklara göre"]], mode, (m) => {
          mode = m;
          ev.classList.toggle("hidden", m !== "every");
          rg.classList.toggle("hidden", m !== "ranges");
        })), ev, rg, h("p", { class: "small" }, "Her parça ayrı bir PDF olur; hepsini birlikte paylaşabilir ya da Dosyalar'a kaydedebilirsiniz."));
      }, { title: "Belgeyi böl" }).done.then(resolve);
    });
    if (!go) return;
    let groups;
    try {
      if (mode === "every") {
        groups = [];
        for (let k = 0; k < n; k += every) groups.push([...Array(Math.min(every, n - k)).keys()].map((x) => x + k));
      } else {
        groups = parseRanges(text, n).map(([a, b]) => rangesToPages([[a, b]]));
      }
    } catch (e) {
      return errorBox(e.message);
    }
    if (groups.length > 60 && !(await confirmBox(`${groups.length} dosya oluşacak. Devam edilsin mi?`))) return;
    const p = progress("Dosyalar hazırlanıyor");
    const base = safeName(this.ds.rec.name.replace(/\.pdf$/i, ""));
    const files = await this.ds.call("pages_split", { groups, base }, { onProgress: (x) => p.set(x.done, x.total, x.msg) });
    p.close();
    if (files) offerFiles(files, { title: `${files.length} dosya hazır` });
  }
}

void iconBtn;
