// Sayfa görüntüleyici: dikey kaydırma, iki parmakla yakınlaştırma, çift dokunma, sanal sayfa çizimi,
// yakın planda görünen bölgenin keskin çizimi, sayfa üstü katmanlar (SVG) ve dokunma olayları.
import { engine } from "./engine.js";
import { h } from "./ui.js";

const GAP = 12;
const MARGIN = 12;
const MAX_BASE_PX = 4e6;       // bir sayfanın tam çiziminde en fazla piksel (iPhone tuval belleği)
const KEEP_AROUND = 1;         // görünenin çevresinde çizimi tutulan sayfa sayısı
const SVGNS = "http://www.w3.org/2000/svg";

export class Viewer {
  constructor(wrap, { onTap, onLongPress, onDoubleTap, onPage, onZoom, onVisible } = {}) {
    this.wrap = wrap;
    this.scroll = h("div", { class: "vw-scroll" });
    this.content = h("div", { class: "vw-content" });
    this.scroll.append(this.content);
    this.pill = h("div", { class: "page-pill fade", onclick: () => this.onPillTap?.() });
    wrap.append(this.scroll, this.pill);
    this.pages = [];
    this.zoom = 1;
    this.fit = "width";
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.cb = { onTap, onLongPress, onDoubleTap, onPage, onZoom, onVisible };
    this.tool = null;
    this.queue = new Set();
    this.busy = false;
    this.renderGen = 0;
    this.curPage = 0;
    this.pinch = null;
    this.destroyed = false;
    this._bind();
    this._ro = new ResizeObserver(() => this._resized());
    this._ro.observe(this.scroll);
  }

  // ================================================================ belge
  /** geoms: [[id, w, h, rot, rm(6), drm(6)], ...] */
  setPages(geoms, { keepView = false } = {}) {
    const anchor = keepView ? this.viewAnchor() : null;
    const old = new Map(this.pages.map((p) => [p.id, p]));
    const next = [];
    geoms.forEach((g, i) => {
      const [id, w, hgt, rot] = g;
      let p = old.get(id);
      if (p && p.w === w && p.h === hgt && p.rot === rot) {
        old.delete(id);
      } else {
        p = this._newPage(id, w, hgt, rot);
        // aynı konumdaki eski sayfanın çizimi, yenisi gelene kadar gösterilir (titreme olmasın)
        const prev = this.pages[i];
        if (prev && old.has(prev.id) && prev.w === w && prev.h === hgt && prev.canvas) {
          p.canvas = prev.canvas;
          p.el.prepend(p.canvas);
          prev.canvas = null;
          p.stale = true;
        }
      }
      p.i = i;
      p.g = g;
      p.rm = g.slice(4, 10);
      p.drm = g.slice(10, 16);
      next.push(p);
    });
    for (const p of old.values()) this._dropPage(p);
    this.pages = next;
    for (const p of next) if (!p.el.parentNode) this.content.append(p.el);
    if (!this.zoom || !keepView) this.zoom = this._fitZoom(this.fit);
    else if (this.fit) this.zoom = this._fitZoom(this.fit);
    this.layout();
    if (anchor) this.restoreAnchor(anchor);
    this.invalidateAll(false);
  }

  /** Değişen sayfaları yeniden çizdirir (dirty: içerik değişen sayfa numaraları). */
  refresh(dirty = []) {
    for (const i of dirty) {
      const p = this.pages[i];
      if (p) { p.stale = true; p.scale = 0; }
    }
    this.schedule();
  }

  invalidateAll(clear = false) {
    for (const p of this.pages) {
      p.scale = 0;
      p.stale = true;
      if (clear) this._clearCanvas(p);
    }
    this.renderGen++;
    this.schedule();
  }

  _newPage(id, w, hgt, rot) {
    const ov = document.createElementNS(SVGNS, "svg");
    ov.setAttribute("class", "ov");
    ov.setAttribute("viewBox", `0 0 ${w} ${hgt}`);
    ov.setAttribute("preserveAspectRatio", "none");
    const el = h("div", { class: "pg" }, h("div", { class: "spin" }), ov);
    return { id, w, h: hgt, rot, el, ov, canvas: null, detail: null, scale: 0, stale: true, layers: {}, x: 0, y: 0, k: 1, z: 1 };
  }

  _dropPage(p) {
    this._clearCanvas(p);
    p.el.remove();
  }

  _clearCanvas(p) {
    for (const k of ["canvas", "detail"]) {
      const c = p[k];
      if (c) {
        c.width = 1;
        c.height = 1;
        c.remove();
        p[k] = null;
      }
    }
    p.scale = 0;
    p.detailKey = null;
  }

  destroy() {
    this.destroyed = true;
    this._ro.disconnect();
    for (const p of this.pages) this._clearCanvas(p);
    this.pages = [];
    this.wrap.replaceChildren();
  }

  // ================================================================ yerleşim
  get vw() { return this.scroll.clientWidth; }
  get vh() { return this.scroll.clientHeight; }

  /** En yaygın sayfa genişliği; bundan geniş sayfalar (ör. yatay sayfa) ekrana sığacak şekilde küçültülür. */
  _refWidth() {
    const cnt = new Map();
    for (const p of this.pages) {
      const k = Math.round(p.w);
      cnt.set(k, (cnt.get(k) || 0) + 1);
    }
    let best = 0;
    let n = -1;
    for (const [w, c] of cnt) if (c > n || (c === n && w > best)) { best = w; n = c; }
    return best || 595;
  }

  _fitZoom(mode) {
    if (!this.pages.length) return 1;
    const refW = this._refWidth();
    const ref = this.pages[Math.min(this.curPage, this.pages.length - 1)] || this.pages[0];
    const zw = (this.vw - 2 * MARGIN) / refW;
    if (mode === "page") return Math.max(0.05, Math.min(zw, (this.vh - 2 * MARGIN) / (ref.h * ref.k)));
    return Math.max(0.05, zw);
  }

  /** Sayfanın ekran ölçeği (CSS pikseli / pt). */
  pz(i) {
    const p = this.pages[i];
    return p ? this.zoom * p.k : this.zoom;
  }

  minZoom() { return Math.min(this._fitZoom("page"), this._fitZoom("width")) * 0.5; }
  maxZoom() { return Math.max(this._fitZoom("width") * 6, 4); }

  layout() {
    const refW = this._refWidth();
    for (const p of this.pages) p.k = p.w > refW * 1.02 ? refW / p.w : 1;
    const maxW = this.pages.reduce((m, p) => Math.max(m, p.w * this.zoom * p.k), 0);
    const cw = Math.max(this.vw, maxW + 2 * MARGIN);
    let y = MARGIN;
    for (const p of this.pages) {
      p.z = this.zoom * p.k;
      p.x = Math.round((cw - p.w * p.z) / 2);
      p.y = Math.round(y);
      p.cw = p.w * p.z;
      p.ch = p.h * p.z;
      Object.assign(p.el.style, { left: `${p.x}px`, top: `${p.y}px`, width: `${p.cw}px`, height: `${p.ch}px` });
      if (p.detail) p.detail.style.display = "none";
      y += p.ch + GAP;
    }
    const chh = Math.max(this.vh, y - GAP + MARGIN);
    this.content.style.width = `${cw}px`;
    this.content.style.height = `${chh}px`;
    this.cw = cw;
    this.chh = chh;
  }

  _resized() {
    if (this.destroyed || !this.pages.length || this.pinch) return;
    const w = this.vw;
    if (w === this._lastW && this.vh === this._lastH) return;
    const anchor = this.viewAnchor();
    this._lastW = w;
    this._lastH = this.vh;
    if (this.fit) this.zoom = this._fitZoom(this.fit);
    this.layout();
    this.restoreAnchor(anchor);
    this.invalidateAll();
  }

  /** Görünümün tepesindeki sayfa ve sayfa içi konum (yeniden yerleşimden sonra geri dönmek için). */
  viewAnchor() {
    const st = this.scroll.scrollTop;
    for (const p of this.pages) {
      if (p.y + p.ch + GAP > st) return { i: p.i, fy: (st - p.y) / (p.ch || 1), sx: this.scroll.scrollLeft / Math.max(1, this.cw) };
    }
    return { i: 0, fy: 0, sx: 0 };
  }

  restoreAnchor(a) {
    const p = this.pages[Math.min(a.i, this.pages.length - 1)];
    if (!p) return;
    this.scroll.scrollTop = p.y + a.fy * p.ch;
    this.scroll.scrollLeft = a.sx * this.cw;
  }

  setZoom(z, focal = null, fit = null) {
    z = Math.max(this.minZoom(), Math.min(this.maxZoom(), z));
    const r = this.scroll.getBoundingClientRect();
    const fx = focal ? focal[0] - r.left : this.vw / 2;
    const fy = focal ? focal[1] - r.top : this.vh / 2;
    const pt = this._contentToPagePoint(this.scroll.scrollLeft + fx, this.scroll.scrollTop + fy);
    this.zoom = z;
    this.fit = fit;
    this.layout();
    if (pt) {
      const p = this.pages[pt.i];
      this.scroll.scrollLeft = p.x + pt.u * p.z - fx;
      this.scroll.scrollTop = p.y + pt.v * p.z - fy;
    }
    this.invalidateAll();
    this.cb.onZoom?.(this.zoom);
  }

  fitTo(mode) {
    this.fit = mode;
    this.setZoom(this._fitZoom(mode), null, mode);
  }

  _contentToPagePoint(cx, cy) {
    let best = null;
    for (const p of this.pages) {
      if (cy < p.y - GAP) break;
      best = p;
    }
    if (!best) best = this.pages[0];
    if (!best) return null;
    return { i: best.i, u: (cx - best.x) / best.z, v: Math.max(0, (cy - best.y) / best.z) };
  }

  // ================================================================ gezinme
  pageAt(clientY) {
    const r = this.scroll.getBoundingClientRect();
    const cy = this.scroll.scrollTop + clientY - r.top;
    for (const p of this.pages) if (cy < p.y + p.ch + GAP / 2) return p.i;
    return this.pages.length - 1;
  }

  currentPage() {
    const st = this.scroll.scrollTop + this.vh * 0.35;
    let cur = 0;
    for (const p of this.pages) {
      if (p.y <= st) cur = p.i;
      else break;
    }
    return cur;
  }

  goToPage(i, ux = null, uy = null, smooth = false) {
    const p = this.pages[Math.max(0, Math.min(i, this.pages.length - 1))];
    if (!p) return;
    let top = p.y - MARGIN;
    if (uy !== null) {
      const [, dy] = this.toDisplay(p.i, ux ?? 0, uy);
      top = p.y + dy * p.z - this.vh * 0.25;
    }
    this.scroll.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
    this.schedule();
  }

  /** Döndürülmemiş sayfa dikdörtgenini görünür yapar. */
  ensureVisible(i, rect) {
    const p = this.pages[i];
    if (!p) return;
    const d = this.rectToDisplay(i, rect);
    const top = p.y + d[1] * p.z;
    const bot = p.y + d[3] * p.z;
    const left = p.x + d[0] * p.z;
    const right = p.x + d[2] * p.z;
    const s = this.scroll;
    if (top < s.scrollTop + 60 || bot > s.scrollTop + this.vh - 80) s.scrollTop = Math.max(0, top - this.vh * 0.35);
    if (left < s.scrollLeft || right > s.scrollLeft + this.vw) s.scrollLeft = Math.max(0, left - 20);
    this.schedule();
  }

  // ================================================================ koordinatlar
  /** döndürülmemiş -> ekran (sayfa noktası) */
  toDisplay(i, x, y) {
    const m = this.pages[i].rm;
    return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
  }

  /** ekran (sayfa noktası) -> döndürülmemiş */
  toUnrot(i, x, y) {
    const m = this.pages[i].drm;
    return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
  }

  rectToDisplay(i, r) {
    const a = this.toDisplay(i, r[0], r[1]);
    const b = this.toDisplay(i, r[2], r[3]);
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  }

  rectToUnrot(i, r) {
    const a = this.toUnrot(i, r[0], r[1]);
    const b = this.toUnrot(i, r[2], r[3]);
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
  }

  /** Ekran noktasındaki sayfa: {i, x, y (ekran pt), u: [döndürülmemiş x, y], inside} */
  hit(clientX, clientY, clampToPage = false) {
    const r = this.scroll.getBoundingClientRect();
    const cx = this.scroll.scrollLeft + clientX - r.left;
    const cy = this.scroll.scrollTop + clientY - r.top;
    let p = null;
    for (const q of this.pages) {
      if (cy < q.y + q.ch + GAP / 2) { p = q; break; }
    }
    if (!p) p = this.pages[this.pages.length - 1];
    if (!p) return null;
    let x = (cx - p.x) / p.z;
    let y = (cy - p.y) / p.z;
    const inside = x >= 0 && y >= 0 && x <= p.w && y <= p.h;
    if (clampToPage) {
      x = Math.max(0, Math.min(p.w, x));
      y = Math.max(0, Math.min(p.h, y));
    }
    return { i: p.i, x, y, u: this.toUnrot(p.i, x, y), inside };
  }

  /** Sayfa noktasının (ekran pt) istemci koordinatı */
  clientOf(i, x, y) {
    const p = this.pages[i];
    const r = this.scroll.getBoundingClientRect();
    return [r.left + p.x + x * p.z - this.scroll.scrollLeft, r.top + p.y + y * p.z - this.scroll.scrollTop];
  }

  // ================================================================ katmanlar
  /** Sayfa katmanı (SVG <g>); ekran pt koordinatında çizilir. */
  layer(i, name) {
    const p = this.pages[i];
    if (!p) return null;
    let g = p.layers[name];
    if (!g || !g.isConnected) {
      g = document.createElementNS(SVGNS, "g");
      g.dataset.layer = name;
      const order = ["fields", "search", "hover", "sel", "edit", "tool", "handles"];
      const idx = order.indexOf(name);
      const after = [...p.ov.children].find((c) => order.indexOf(c.dataset.layer) > idx);
      p.ov.insertBefore(g, after || null);
      p.layers[name] = g;
    }
    return g;
  }

  clearLayer(name, i = null) {
    for (const p of i === null ? this.pages : [this.pages[i]].filter(Boolean)) {
      const g = p.layers[name];
      if (g) g.replaceChildren();
    }
  }

  static svg(tag, attrs) {
    const el = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
    return el;
  }

  /** Döndürülmemiş dikdörtgenleri katmana çizer. */
  drawRects(i, name, rects, attrs) {
    const g = this.layer(i, name);
    if (!g) return;
    g.replaceChildren();
    for (const r of rects) {
      const d = this.rectToDisplay(i, r);
      g.append(Viewer.svg("rect", { x: d[0], y: d[1], width: d[2] - d[0], height: d[3] - d[1], ...attrs }));
    }
  }

  // ================================================================ çizim
  schedule() {
    if (this._schedQueued || this.destroyed) return;
    this._schedQueued = true;
    requestAnimationFrame(() => {
      this._schedQueued = false;
      this._plan();
    });
  }

  _visibleRange() {
    const top = this.scroll.scrollTop;
    const bot = top + this.vh;
    let first = -1;
    let last = -1;
    for (const p of this.pages) {
      if (p.y + p.ch >= top && p.y <= bot) {
        if (first < 0) first = p.i;
        last = p.i;
      } else if (p.y > bot) break;
    }
    return [Math.max(0, first), Math.max(0, last)];
  }

  _baseScale(p) {
    let s = p.z * this.dpr;
    const px = p.w * p.h * s * s;
    if (px > MAX_BASE_PX) s *= Math.sqrt(MAX_BASE_PX / px);
    return s;
  }

  _plan() {
    if (this.destroyed || !this.pages.length || this.pinch) return;
    const [first, last] = this._visibleRange();
    const cur = this.currentPage();
    if (cur !== this.curPage) {
      this.curPage = cur;
      this.cb.onPage?.(cur);
    }
    this._showPill();
    this.cb.onVisible?.(first, last);
    const lo = Math.max(0, first - KEEP_AROUND);
    const hi = Math.min(this.pages.length - 1, last + KEEP_AROUND);
    for (const p of this.pages) {
      if ((p.i < lo || p.i > hi) && p.canvas) this._clearCanvas(p);
    }
    const want = [];
    for (let i = first; i <= last; i++) want.push(i);
    for (let k = 1; k <= 1; k++) {
      if (last + k < this.pages.length) want.push(last + k);
      if (first - k >= 0) want.push(first - k);
    }
    this.queue = new Set();
    for (const i of want) {
      const p = this.pages[i];
      const s = this._baseScale(p);
      if (p.stale || !p.canvas || Math.abs(p.scale - s) / s > 0.01) this.queue.add(`b:${i}`);
    }
    // yakın plan: tam çizim sınırlanmışsa görünen bölgeyi keskin çiz
    for (let i = first; i <= last; i++) {
      const p = this.pages[i];
      const full = p.z * this.dpr;
      if (this._baseScale(p) < full * 0.98) {
        const clip = this._visibleClip(p);
        if (clip) {
          const key = `${p.id}:${full.toFixed(4)}:${clip.map((v) => Math.round(v)).join(",")}`;
          if (p.detailKey !== key || p.stale) this.queue.add(`d:${i}`);
          else if (p.detail) p.detail.style.display = "";
        }
      } else if (p.detail) {
        p.detail.remove();
        p.detail = null;
        p.detailKey = null;
      }
    }
    this._pump();
  }

  _visibleClip(p) {
    const s = this.scroll;
    const x0 = Math.max(0, (s.scrollLeft - p.x) / p.z);
    const y0 = Math.max(0, (s.scrollTop - p.y) / p.z);
    const x1 = Math.min(p.w, (s.scrollLeft + this.vw - p.x) / p.z);
    const y1 = Math.min(p.h, (s.scrollTop + this.vh - p.y) / p.z);
    if (x1 <= x0 || y1 <= y0) return null;
    // biraz taşan alan: küçük kaydırmalarda yeniden çizim gerekmesin
    const mx = (x1 - x0) * 0.15;
    const my = (y1 - y0) * 0.15;
    return [Math.max(0, x0 - mx), Math.max(0, y0 - my), Math.min(p.w, x1 + mx), Math.min(p.h, y1 + my)];
  }

  async _pump() {
    if (this.busy || this.destroyed) return;
    const next = this.queue.values().next();
    if (next.done) return;
    const key = next.value;
    this.queue.delete(key);
    const [kind, si] = key.split(":");
    const p = this.pages[+si];
    if (!p) return this._pump();
    this.busy = true;
    const gen = this.renderGen;
    try {
      if (kind === "b") {
        const s = this._baseScale(p);
        const res = await engine.call("render", { pno: p.i, pid: p.id, scale: s });
        if (!res.stale && !this.destroyed && this.pages[p.i] === p && Math.abs(this._baseScale(p) - s) / s < 0.01) {
          this._paint(p, res, false);
          p.scale = s;
          p.stale = false;
        }
      } else {
        const full = p.z * this.dpr;
        const clip = this._visibleClip(p);
        if (clip) {
          const res = await engine.call("render", { pno: p.i, pid: p.id, scale: full, clip });
          if (!res.stale && !this.destroyed && this.pages[p.i] === p && Math.abs(p.z * this.dpr - full) < 1e-6) {
            this._paint(p, res, true, clip);
            p.detailKey = `${p.id}:${full.toFixed(4)}:${clip.map((v) => Math.round(v)).join(",")}`;
          }
        }
      }
    } catch (e) {
      if (!e.cancelled) console.warn("render", e);
    } finally {
      this.busy = false;
    }
    if (gen !== this.renderGen) this._plan();
    else this._pump();
  }

  _paint(p, res, detail, clip = null) {
    let c = detail ? p.detail : p.canvas;
    if (!c) {
      c = h("canvas", { class: detail ? "detail" : "" });
      if (detail) {
        p.detail = c;
        p.el.insertBefore(c, p.ov);
      } else {
        p.canvas = c;
        p.el.prepend(c);
      }
    }
    if (c.width !== res.w || c.height !== res.h) {
      c.width = res.w;
      c.height = res.h;
    }
    const data = new Uint8ClampedArray(res.data.buffer, res.data.byteOffset, res.data.byteLength);
    c.getContext("2d").putImageData(new ImageData(data, res.w, res.h), 0, 0);
    if (detail) {
      Object.assign(c.style, { left: `${clip[0] * p.z}px`, top: `${clip[1] * p.z}px`,
        width: `${(clip[2] - clip[0]) * p.z}px`, height: `${(clip[3] - clip[1]) * p.z}px`, display: "" });
    }
    p.el.querySelector(".spin")?.remove();
  }

  _showPill() {
    const n = this.pages.length;
    this.pill.textContent = `${this.curPage + 1} / ${n}`;
    this.pill.classList.remove("fade");
    clearTimeout(this._pillT);
    this._pillT = setTimeout(() => this.pill.classList.add("fade"), 1400);
  }

  // ================================================================ dokunma
  setTool(tool) {
    this.tool = tool;
    this.scroll.classList.toggle("drawing", !!tool?.draws);
  }

  _bind() {
    const s = this.scroll;
    s.addEventListener("scroll", () => this.schedule(), { passive: true });
    // Safari'nin sayfa yakınlaştırması kapatılır; yakınlaştırma bizde
    for (const ev of ["gesturestart", "gesturechange", "gestureend"]) s.addEventListener(ev, (e) => e.preventDefault());
    s.addEventListener("touchstart", (e) => this._touchStart(e), { passive: false });
    s.addEventListener("touchmove", (e) => this._touchMove(e), { passive: false });
    s.addEventListener("touchend", (e) => this._touchEnd(e), { passive: false });
    s.addEventListener("touchcancel", (e) => this._touchEnd(e), { passive: false });
    s.addEventListener("pointerdown", (e) => this._pDown(e));
    s.addEventListener("pointermove", (e) => this._pMove(e));
    s.addEventListener("pointerup", (e) => this._pUp(e));
    s.addEventListener("pointercancel", (e) => this._pCancel(e));
    s.addEventListener("contextmenu", (e) => e.preventDefault());
    s.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.01), [e.clientX, e.clientY]);
    }, { passive: false });
  }

  // --- iki parmak: yakınlaştırma + kaydırma (her kipte)
  _touchStart(e) {
    if (e.touches.length === 1 && !this.tool?.draws && this.tool?.grab) {
      const t = e.touches[0];
      const hit = this.hit(t.clientX, t.clientY);
      this._grab = !!(hit && this.tool.grab(hit));
      if (this._grab && e.cancelable) e.preventDefault();
    }
    if (e.touches.length === 2) {
      if (e.cancelable) e.preventDefault();
      this._cancelPointer();
      const [a, b] = e.touches;
      const r = this.scroll.getBoundingClientRect();
      const fx = (a.clientX + b.clientX) / 2 - r.left;
      const fy = (a.clientY + b.clientY) / 2 - r.top;
      const pt = this._contentToPagePoint(this.scroll.scrollLeft + fx, this.scroll.scrollTop + fy);
      this.pinch = { d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, z0: this.zoom, pt, fx, fy, s: 1,
        sx0: this.scroll.scrollLeft, sy0: this.scroll.scrollTop, cx: this.scroll.scrollLeft + fx, cy: this.scroll.scrollTop + fy };
    }
  }

  _touchMove(e) {
    const pz = this.pinch;
    if (!pz || e.touches.length < 2) return;
    if (e.cancelable) e.preventDefault();
    const [a, b] = e.touches;
    const r = this.scroll.getBoundingClientRect();
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
    const zt = Math.max(this.minZoom(), Math.min(this.maxZoom(), pz.z0 * (d / pz.d0)));
    pz.s = zt / pz.z0;
    pz.fx = (a.clientX + b.clientX) / 2 - r.left;
    pz.fy = (a.clientY + b.clientY) / 2 - r.top;
    // içerik noktası (cx, cy) parmakların ortasında kalsın; tarayıcı aynı anda kaydırırsa hesaba katılır
    const tx = pz.fx + this.scroll.scrollLeft - pz.cx * pz.s;
    const ty = pz.fy + this.scroll.scrollTop - pz.cy * pz.s;
    this.content.style.transform = `translate(${tx}px, ${ty}px) scale(${pz.s})`;
  }

  _touchEnd(e) {
    const pz = this.pinch;
    if (!pz || e.touches.length >= 2) return;
    this.pinch = null;
    this.content.style.transform = "";
    const z = pz.z0 * pz.s;
    if (Math.abs(pz.s - 1) < 0.01) {
      // yalnızca iki parmakla kaydırma: başlangıçtaki içerik noktası parmakların ortasında kalır
      this.scroll.scrollLeft = pz.cx - pz.fx;
      this.scroll.scrollTop = pz.cy - pz.fy;
      this.schedule();
      return;
    }
    this.zoom = z;
    this.fit = null;
    this.layout();
    if (pz.pt) {
      const p = this.pages[pz.pt.i];
      this.scroll.scrollLeft = p.x + pz.pt.u * p.z - pz.fx;
      this.scroll.scrollTop = p.y + pz.pt.v * p.z - pz.fy;
    }
    this.invalidateAll();
    this.cb.onZoom?.(this.zoom);
    this._swallowTap = true;
  }

  // --- tek parmak: dokunma, uzun basma, araçlar
  _cancelPointer() {
    clearTimeout(this._lpTimer);
    if (this.ptr?.toolActive) this.tool?.cancel?.();
    this.ptr = null;
  }

  _pDown(e) {
    if (this.pinch) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (this.ptr) {
      // ikinci parmak: araç işlemi iptal, yakınlaştırmaya geçilir
      this._cancelPointer();
      return;
    }
    const hit = this.hit(e.clientX, e.clientY);
    this.ptr = { id: e.pointerId, x0: e.clientX, y0: e.clientY, t0: performance.now(), moved: false, hit, toolActive: false };
    const grab = this._grab || (e.pointerType === "mouse" && !this.tool?.draws && this.tool?.grab?.(hit));
    this._grab = false;
    if (hit && this.tool && (this.tool.draws || grab)) {
      try { this.scroll.setPointerCapture(e.pointerId); } catch {}
      this.ptr.toolActive = this.tool.down?.(hit, e) !== false;
    }
    if (!this.ptr.toolActive) {
      this._lpTimer = setTimeout(() => {
        if (this.ptr && !this.ptr.moved && !this.pinch) {
          this.ptr.long = true;
          this.cb.onLongPress?.(this.ptr.hit, e);
        }
      }, 480);
    }
  }

  _pMove(e) {
    const ptr = this.ptr;
    if (!ptr || ptr.id !== e.pointerId || this.pinch) return;
    if (Math.hypot(e.clientX - ptr.x0, e.clientY - ptr.y0) > 8) {
      ptr.moved = true;
      clearTimeout(this._lpTimer);
    }
    if (ptr.toolActive) {
      const hit = this.hit(e.clientX, e.clientY, true);
      this.tool.move?.(hit, e);
    } else if (ptr.long) {
      this.tool?.longMove?.(this.hit(e.clientX, e.clientY, true), e);
    }
  }

  _pUp(e) {
    const ptr = this.ptr;
    if (!ptr || ptr.id !== e.pointerId) return;
    clearTimeout(this._lpTimer);
    this.ptr = null;
    if (this._swallowTap) {
      this._swallowTap = false;
      return;
    }
    if (ptr.toolActive) {
      this.tool.up?.(this.hit(e.clientX, e.clientY, true), e, !ptr.moved);
      return;
    }
    if (ptr.long) {
      this.tool?.longUp?.(this.hit(e.clientX, e.clientY, true), e);
      return;
    }
    if (!ptr.moved && performance.now() - ptr.t0 < 450) {
      const now = performance.now();
      const last = this._lastTap;
      if (last && now - last.t < 300 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
        this._lastTap = null;
        clearTimeout(this._tapTimer);
        if (!(this.cb.onDoubleTap?.(ptr.hit, e))) this._doubleTapZoom(e.clientX, e.clientY);
        return;
      }
      this._lastTap = { t: now, x: e.clientX, y: e.clientY };
      // tek dokunma hemen işlenir (çift dokunma yalnızca yakınlaştırır)
      this.cb.onTap?.(ptr.hit, e);
    }
  }

  _pCancel(e) {
    if (this.ptr?.id === e.pointerId) {
      clearTimeout(this._lpTimer);
      if (this.ptr.toolActive) this.tool?.cancel?.();
      this.ptr = null;
    }
  }

  _doubleTapZoom(x, y) {
    const fitW = this._fitZoom("width");
    if (this.zoom > fitW * 1.3) this.setZoom(fitW, [x, y], "width");
    else this.setZoom(fitW * 2.5, [x, y], null);
  }
}
