// Arama ve bul-değiştir çubuğu (masaüstü SearchBar ile aynı davranış: büyük/küçük harf ve ı/i/İ/I farkı
// gözetilmez; Aa harfe duyarlı, "Kelime" yalnızca tam sözcük; tümünü değiştir tek geri alma adımıdır).
import { engine } from "./engine.js";
import { h, icon, iconBtn, toast, progress, alertBox, errorBox } from "./ui.js";

const BATCH = 8;

export class SearchBar {
  constructor(ds) {
    this.ds = ds;
    this.hits = [];          // [{i, rects}]
    this.pos = -1;
    this.query = null;
    this.case = false;
    this.whole = false;
    this.gen = 0;
    this.input = h("input", { class: "input", type: "search", placeholder: "Belgede ara", enterkeyhint: "search", autocomplete: "off",
      style: { minHeight: "38px", padding: "6px 10px" } });
    this.input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); this.query === this._key() ? this.step(1) : this.run(); } });
    this.count = h("span", { class: "small muted", style: { minWidth: "52px", textAlign: "center" } }, "");
    this.btnCase = h("button", { class: "icon-btn plain", "aria-label": "Büyük/küçük harfe duyarlı", onclick: () => { this.case = !this.case; this.btnCase.classList.toggle("on", this.case); this._styleToggle(this.btnCase, this.case); this.run(); } }, icon("formatLetterCase"));
    this.btnWord = h("button", { class: "icon-btn plain", "aria-label": "Yalnızca tam sözcük", onclick: () => { this.whole = !this.whole; this._styleToggle(this.btnWord, this.whole); this.run(); } }, icon("formatLetterMatches"));
    this.bar = h("div", { class: "bar", style: { gap: "4px", padding: "4px calc(6px + var(--sar)) 4px calc(6px + var(--sal))" } },
      h("div", { class: "grow" }, this.input), this.count,
      iconBtn("chevronUp", "Önceki", () => this.step(-1)), iconBtn("chevronDown", "Sonraki", () => this.step(1)),
      iconBtn("close", "Kapat", () => this.close(), "plain"));
    this.repl = h("input", { class: "input", placeholder: "Yeni metin", autocomplete: "off", enterkeyhint: "done", style: { minHeight: "38px", padding: "6px 10px" } });
    this.repl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); this.replaceOne(); } });
    this.replBar = h("div", { class: "bar hidden", style: { gap: "6px", padding: "4px calc(8px + var(--sar)) 6px calc(8px + var(--sal))" } },
      this.btnCase, this.btnWord, h("div", { class: "grow" }, this.repl),
      h("button", { class: "btn", style: { minHeight: "38px", padding: "0 12px" }, onclick: () => this.replaceOne() }, "Değiştir"),
      h("button", { class: "btn primary", style: { minHeight: "38px", padding: "0 12px" }, onclick: () => this.replaceAll() }, "Tümü"));
    this.optBar = h("div", { class: "bar", style: { gap: "4px", minHeight: "40px", justifyContent: "center" } },
      h("button", { class: "btn ghost", style: { minHeight: "36px" }, onclick: () => this.showReplace(true) }, icon("findReplace", "s"), "Değiştir…"));
    this.el = h("div", { style: { position: "relative", zIndex: 21 } }, this.bar, this.replBar);
    this._unsub = engine.on("state", (s) => {
      if (this.isOpen && this.query && (s.dirty?.length || s.pages)) this.run(this.anchor());
    });
  }

  _styleToggle(btn, on) {
    btn.style.color = on ? "var(--accent)" : "";
    btn.style.background = on ? "var(--accent-soft)" : "";
  }

  _key() {
    return `${this.input.value.trim()}|${this.case}|${this.whole}`;
  }

  open(replace = false) {
    const ds = this.ds;
    if (!this.isOpen) {
      ds.topbar.classList.add("hidden");
      ds.el.insertBefore(this.el, ds.banners);
      this.isOpen = true;
    }
    this.showReplace(replace);
    this.input.focus();
    this.input.select();
  }

  showReplace(on) {
    this.replBar.classList.toggle("hidden", !on);
    if (on) this.repl.focus();
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.gen++;
    this.el.remove();
    this.ds.topbar.classList.remove("hidden");
    this.ds.viewer.clearLayer("search");
    this.input.blur();
    this.repl.blur();
    this.hits = [];
    this.query = null;
  }

  anchor() {
    const cur = this.hits[this.pos];
    return cur ? { i: cur.i, y: cur.rects[0][1] } : null;
  }

  async run(anchor = null) {
    const needle = this.input.value.trim();
    const gen = ++this.gen;
    this.query = this._key();
    this.hits = [];
    this.pos = -1;
    this.ds.viewer.clearLayer("search");
    if (!needle) { this.count.textContent = ""; return; }
    this.count.textContent = "…";
    const n = this.ds.pages.length;
    const start = anchor?.i ?? this.ds.viewer.curPage;
    for (let s = 0; s < n; s += BATCH) {
      let res;
      try {
        res = await engine.call("search_pages", { needle, start: s, count: BATCH, case: this.case, whole: this.whole });
      } catch (e) {
        this.count.textContent = "";
        return errorBox(e);
      }
      if (gen !== this.gen) return;
      for (const [i, list] of res) for (const rects of list) this.hits.push({ i, rects });
      this._draw();
      if (this.pos < 0 && this.hits.length) {
        // ilk sonuç: bulunduğumuz sayfadan (ya da değiştirilen yerden) sonraki ilk eşleşme
        const k = this.hits.findIndex((x) => x.i > start || (x.i === start && (!anchor || x.rects[0][1] >= anchor.y - 1)));
        if (k >= 0) { this.pos = k; this._show(); }
      }
      this._count();
    }
    if (this.pos < 0 && this.hits.length) { this.pos = 0; this._show(); }
    this._count();
    if (!this.hits.length) toast(`“${needle}” bulunamadı.`);
  }

  _count() {
    this.count.textContent = !this.hits.length ? (this.query ? "Yok" : "") : this.pos >= 0 ? `${this.pos + 1}/${this.hits.length}` : `${this.hits.length}`;
  }

  _draw() {
    const byPage = new Map();
    this.hits.forEach((x, k) => {
      if (!byPage.has(x.i)) byPage.set(x.i, []);
      byPage.get(x.i).push([x, k]);
    });
    this.ds.viewer.clearLayer("search");
    for (const [i, list] of byPage) {
      const g = this.ds.viewer.layer(i, "search");
      if (!g) continue;
      for (const [x, k] of list) {
        for (const r of x.rects) {
          const d = this.ds.viewer.rectToDisplay(i, r);
          const el = document.createElementNS("http://www.w3.org/2000/svg", "rect");
          el.setAttribute("x", d[0] - 0.5);
          el.setAttribute("y", d[1] - 0.5);
          el.setAttribute("width", d[2] - d[0] + 1);
          el.setAttribute("height", d[3] - d[1] + 1);
          el.setAttribute("fill", k === this.pos ? "rgba(255,140,0,0.55)" : "rgba(255,213,0,0.45)");
          g.append(el);
        }
      }
    }
  }

  _show() {
    const x = this.hits[this.pos];
    if (!x) return;
    this._draw();
    const r = x.rects.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
    this.ds.viewer.ensureVisible(x.i, r);
  }

  step(d) {
    if (this.query !== this._key()) return this.run();
    if (!this.hits.length) return;
    this.pos = (this.pos + d + this.hits.length) % this.hits.length;
    this._show();
    this._count();
  }

  async replaceOne() {
    const needle = this.input.value.trim();
    if (!needle) return this.input.focus();
    if (this.query !== this._key()) return this.run();
    const x = this.hits[this.pos];
    if (!x) return;
    if (x.rects.length > 1) {
      toast("Bu sonuç birden çok satıra yayıldığı için değiştirilemiyor; sonrakine geçildi.");
      return this.step(1);
    }
    await this.ds.app.fonts?.ensure();
    const ok = await this.ds.edit("replace_one", { pno: x.i, rect: x.rects[0], needle, repl: this.repl.value, case: this.case, whole: this.whole });
    if (ok) toast("Değiştirildi.", 1400);
  }

  async replaceAll() {
    const needle = this.input.value.trim();
    if (!needle) return this.input.focus();
    await this.ds.app.fonts?.ensure();
    const n = this.ds.pages.length;
    const p = progress("Tümünü değiştir", { cancel: true, message: "Değiştiriliyor…" });
    let total = { found: 0, done: 0, failed: 0 };
    let outcome = "done";
    try {
      await engine.call("replace_all_begin");
      for (let s = 0; s < n; s += 4) {
        if (p.signal.aborted) { outcome = "cancel"; break; }
        p.set(s, n, `Sayfa ${s + 1}–${Math.min(n, s + 4)} / ${n}`);
        const r = await engine.call("replace_all_pages", { start: s, count: 4, needle, repl: this.repl.value, case: this.case, whole: this.whole });
        total = { found: total.found + r.found, done: r.done, failed: r.failed };
      }
      if (outcome === "done" && total.found && !total.done) {
        outcome = "error";
        await engine.call("tx_end", { commit: false });
        p.close();
        return errorBox("Bulunan sonuçlar değiştirilemedi: yazı düzenlenemeyen türde.");
      }
      await engine.call("tx_end", { commit: outcome === "done" });
    } catch (e) {
      await engine.call("tx_end", { commit: false }).catch(() => {});
      p.close();
      return errorBox(e);
    }
    p.close();
    if (outcome === "cancel") return toast("İptal edildi; belge değiştirilmedi.");
    if (!total.found) return alertBox(`“${needle}” belgede bulunamadı.`);
    let msg = `${total.done} sonuç değiştirildi.`;
    if (total.failed) msg += `\n${total.failed} sonuç değiştirilemedi (birden çok satıra yayılıyor ya da yazı düzenlenemeyen türde).`;
    await alertBox(msg, "Tümünü değiştir");
  }
}
