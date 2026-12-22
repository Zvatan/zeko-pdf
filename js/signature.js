// İmzalar: oluşturma (çiz / yaz / resimden), telefonda saklama, sayfaya yerleştirme.
// Masaüstü ui/dialogs.py SignatureDialog ile aynı: kenarlar kırpılır, resimde beyaz zemin temizlenir.
// Bu imza görsel imzadır; nitelikli elektronik (sertifikalı) e-imza değildir.
import * as store from "./store.js";
import { h, icon, sheet, segmented, toast, confirmBox, errorBox, pickFiles, IMAGE_ACCEPT, swatchRow } from "./ui.js";
import { readImageFile } from "./images.js";

const INK = { siyah: [0.05, 0.05, 0.08], lacivert: [0.05, 0.16, 0.54], mavi: [0.1, 0.35, 0.85] };

export const signatures = {
  async fillTray(ds) {
    const tray = ds.tray;
    tray.replaceChildren();
    const list = await store.listSignatures();
    tray.append(h("button", { class: "tool", onclick: () => this.create(ds) }, icon("penPlus"), "Yeni imza"));
    for (const s of list) {
      const url = URL.createObjectURL(s.png);
      const b = h("button", { class: "tool", style: { minWidth: "84px" }, dataset: { tool: `sig:${s.id}` },
        onclick: () => this.choose(ds, s) },
      h("img", { src: url, alt: "imza", style: { maxWidth: "76px", maxHeight: "30px", background: "#fff", borderRadius: "6px", padding: "2px" } }), "İmza");
      tray.append(b);
    }
    tray.append(h("span", { class: "sep" }),
      h("button", { class: "tool", onclick: () => this.pickImage(ds) }, icon("imagePlusOutline"), "Resim/Kaşe"),
      list.length ? h("button", { class: "tool", onclick: () => this.manage(ds) }, icon("playlistEdit"), "Düzenle") : null);
    ds.updateHint(list.length ? "Bir imza seçin, sonra yerleştirmek istediğiniz yere dokunun." : "Önce “Yeni imza” ile imzanızı oluşturun.");
  },

  async choose(ds, s) {
    const data = new Uint8Array(await s.png.arrayBuffer());
    ds.setTool("image", { placing: { data, label: "İmza", w: s.w, h: s.h } });
    for (const b of ds.tray.querySelectorAll(".tool")) b.classList.toggle("on", b.dataset.tool === `sig:${s.id}`);
    ds.updateHint("İmza: yerleştirmek için sayfaya dokunun. Sonra sürükleyerek taşıyabilir, köşelerden boyutlandırabilirsiniz.");
  },

  async pickImage(ds) {
    const files = await pickFiles({ accept: IMAGE_ACCEPT });
    if (!files.length) return;
    const img = await readImageFile(files[0]).catch((e) => { errorBox(e); return null; });
    if (!img) return;
    ds.setTool("image", { placing: { data: img.data, label: "Resim", w: img.w, h: img.h } });
    ds.updateHint("Resim: yerleştirmek için sayfaya dokunun.");
  },

  async manage(ds) {
    const list = await store.listSignatures();
    const s = sheet((sh) => {
      const grid = h("div", { class: "sig-list" });
      const render = (items) => {
        grid.replaceChildren(...items.map((it) => h("div", { class: "sig-item" },
          h("img", { src: URL.createObjectURL(it.png), alt: "imza" }),
          h("button", { class: "del", "aria-label": "Sil", onclick: async () => {
            if (!(await confirmBox("Bu kayıtlı imza silinsin mi? Belgelere eklenmiş imzalar etkilenmez.", { ok: "Sil", danger: true }))) return;
            await store.deleteSignature(it.id);
            const rest = await store.listSignatures();
            render(rest);
            this.fillTray(ds);
            if (!rest.length) sh.close();
          } }, icon("deleteOutline", "s")))));
      };
      render(list);
      return h("div", {}, h("p", {}, "Kayıtlı imzalar yalnızca bu telefonda saklanır."), grid);
    }, { title: "Kayıtlı imzalar" });
    return s.done;
  },

  /** Yeni imza oluşturur; kaydedilirse seçili hale getirir. */
  create(ds) {
    let mode = "draw";
    let color = INK.lacivert;
    let pad = null;
    let typed = null;
    let imgPng = null;
    const content = h("div");
    const show = () => {
      content.replaceChildren();
      if (mode === "draw") {
        pad = new DrawPad(color);
        content.append(pad.el, h("div", { style: { display: "flex", gap: "8px", marginTop: "10px", alignItems: "center" } },
          inkRow(color, (c) => { color = c; pad.setColor(c); }), h("span", { class: "grow" }),
          h("button", { class: "btn", onclick: () => pad.clear() }, icon("eraser"), "Temizle")));
        requestAnimationFrame(() => pad.fit());
      } else if (mode === "type") {
        const preview = h("div", { class: "typed-sig" }, "");
        const inp = h("input", { class: "input", placeholder: "Adınız Soyadınız", autocomplete: "name", enterkeyhint: "done",
          oninput: () => { typed = inp.value; preview.textContent = inp.value; preview.style.color = css(color); } });
        inp.value = typed || "";
        preview.textContent = typed || "";
        preview.style.color = css(color);
        content.append(h("label", { class: "field" }, h("span", {}, "Adınız"), inp), preview,
          h("div", { style: { marginTop: "10px" } }, inkRow(color, (c) => { color = c; preview.style.color = css(c); })));
        document.fonts?.load('40px "Zeko Imza"').catch(() => {});
      } else {
        const box = h("div", { class: "sig-item", style: { height: "140px" } }, imgPng ? h("img", { src: URL.createObjectURL(new Blob([imgPng])) }) : h("span", { class: "muted small" }, "Henüz resim seçilmedi"));
        content.append(box, h("p", { class: "small" }, "Beyaz kağıda atılmış imzanın ya da kaşenin fotoğrafını seçin; beyaz zemin otomatik temizlenir."),
          h("button", { class: "btn block", onclick: async () => {
            const files = await pickFiles({ accept: IMAGE_ACCEPT });
            if (!files.length) return;
            try {
              const img = await readImageFile(files[0], { maxSide: 1600, keepPng: true });
              imgPng = await removeWhiteAndCrop(img.data, img.type);
              if (!imgPng) throw new Error("Resimde imza bulunamadı.");
              show();
            } catch (e) {
              errorBox(e);
            }
          } }, icon("imageOutline"), "Resim seç"));
      }
    };
    const s = sheet((sh) => {
      sh.setFoot([{ label: "Kaydet", primary: true, onClick: async () => {
        let png = null;
        if (mode === "draw") png = await pad?.png();
        else if (mode === "type") png = typed?.trim() ? await typedPng(typed.trim(), color) : null;
        else png = imgPng;
        if (!png) return errorBox("Önce bir imza oluşturun.");
        const dims = await pngSize(png);
        const rec = { id: store.uid(), created: Date.now(), png: new Blob([png], { type: "image/png" }), w: dims.w, h: dims.h };
        try {
          await store.putSignature(rec);
        } catch (e) {
          return errorBox(`İmza kaydedilemedi: ${e.message || e}`);
        }
        sh.close();
        await this.fillTray(ds);
        this.choose(ds, rec);
        toast("İmza kaydedildi. Yerleştirmek için sayfaya dokunun.");
      } }]);
      return h("div", {},
        segmented([["draw", "Çiz"], ["type", "Yaz"], ["image", "Resimden"]], mode, (m) => { mode = m; show(); }),
        h("div", { style: { height: "12px" } }), content,
        h("p", { class: "small" }, "Bu imza görsel imzadır (elle atılmış imza gibi); nitelikli elektronik e-imza değildir."));
    }, { title: "Yeni imza", full: false });
    show();
    return s.done;
  },
};

const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;

function inkRow(current, onPick) {
  return swatchRow(current, onPick, { palette: Object.values(INK), custom: false });
}

class DrawPad {
  constructor(color) {
    this.color = color;
    this.strokes = [];
    this.canvas = h("canvas");
    this.el = h("div", { class: "sig-pad-wrap", style: { height: "210px" } }, this.canvas, h("div", { class: "base" }),
      h("div", { class: "ph-text" }, "Parmağınızla imzanızı çizin"));
    this.ctx = this.canvas.getContext("2d");
    let cur = null;
    const pt = (e) => {
      const r = this.canvas.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    this.canvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      cur = [pt(e)];
      this.strokes.push(cur);
      this.el.querySelector(".ph-text")?.remove();
      this.draw();
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!cur) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs) cur.push(pt(ev));
      this.draw();
    });
    const end = () => { cur = null; };
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
  }
  fit() {
    const r = this.el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }
  setColor(c) {
    this.color = c;
    this.draw();
  }
  clear() {
    this.strokes = [];
    this.draw();
  }
  width() { return Math.max(1.8, Math.min(3.2, (this.w || 300) / 160)); }
  paint(ctx, scale = 1) {
    ctx.strokeStyle = css(this.color);
    ctx.fillStyle = css(this.color);
    ctx.lineWidth = this.width() * scale;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const s of this.strokes) {
      const p = s.map(([x, y]) => [x * scale, y * scale]);
      ctx.beginPath();
      if (p.length === 1) {
        ctx.arc(p[0][0], p[0][1], ctx.lineWidth / 2, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length - 1; i++) {
        const mx = (p[i][0] + p[i + 1][0]) / 2;
        const my = (p[i][1] + p[i + 1][1]) / 2;
        ctx.quadraticCurveTo(p[i][0], p[i][1], mx, my);
      }
      ctx.lineTo(p[p.length - 1][0], p[p.length - 1][1]);
      ctx.stroke();
    }
  }
  draw() {
    const c = this.ctx;
    c.clearRect(0, 0, this.w || 0, this.h || 0);
    this.paint(c);
  }
  async png() {
    if (!this.strokes.length) return null;
    const scale = 3;
    const c = document.createElement("canvas");
    c.width = Math.round(this.w * scale);
    c.height = Math.round(this.h * scale);
    this.paint(c.getContext("2d"), scale);
    return cropCanvas(c, 6 * scale);
  }
}

async function typedPng(text, color) {
  try { await document.fonts?.load('110px "Zeko Imza"'); } catch {}
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d");
  ctx.font = '110px "Zeko Imza", cursive';
  const w = Math.ceil(ctx.measureText(text).width) + 60;
  c.width = w;
  c.height = 190;
  ctx.font = '110px "Zeko Imza", cursive';
  ctx.fillStyle = css(color);
  ctx.textBaseline = "middle";
  ctx.fillText(text, 30, 95);
  return cropCanvas(c, 6);
}

async function cropCanvas(c, pad) {
  const ctx = c.getContext("2d");
  const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement("canvas");
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext("2d").drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  const blob = await new Promise((r) => out.toBlob(r, "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Masaüstü remove_white_background: açık renkler saydamlaşır, koyu çizgiler kalır. */
async function removeWhiteAndCrop(bytes, type) {
  const img = await createImageBitmap(new Blob([bytes], { type }));
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  const a = d.data;
  for (let k = 0; k < a.length; k += 4) {
    const lum = 0.299 * a[k] + 0.587 * a[k + 1] + 0.114 * a[k + 2];
    let alpha = lum <= 170 ? 255 : Math.max(0, Math.min(255, ((215 - lum) / 45) * 255));
    a[k + 3] = Math.min(a[k + 3], alpha);
  }
  ctx.putImageData(d, 0, 0);
  return cropCanvas(c, 4);
}

async function pngSize(png) {
  const bmp = await createImageBitmap(new Blob([png], { type: "image/png" }));
  return { w: bmp.width, h: bmp.height };
}
