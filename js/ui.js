// Arayüz yapı taşları: öğe oluşturma, ikonlar, bildirim, alt sayfa, menü, onay/uyarı, ilerleme, renk seçici.
import { ICONS } from "./icons.js";

export function h(tag, props = {}, ...kids) {
  const el = tag === "svg" ? document.createElementNS("http://www.w3.org/2000/svg", "svg") : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k in el && typeof v !== "string" && tag !== "svg") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function icon(name, cls = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", `ic ${cls}`.trim());
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", ICONS[name] || ICONS.helpCircleOutline);
  svg.append(p);
  return svg;
}

export function iconBtn(name, label, onclick, cls = "") {
  return h("button", { class: `icon-btn ${cls}`, "aria-label": label, title: label, onclick }, icon(name));
}

export const $ = (sel, root = document) => root.querySelector(sel);

export function humanSize(n) {
  if (!n && n !== 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} MB`;
}

export function fmtDate(ts) {
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `Bugün ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Dün ${time}`;
  return d.toLocaleDateString("tr-TR", { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ bildirim
let toastEl = null;
let toastTimer = 0;
export function toast(msg, ms = 2600) {
  if (!toastEl) {
    toastEl = h("div", { class: "toast", role: "status" });
    document.body.append(toastEl);
  }
  toastEl.textContent = msg;
  toastEl.classList.remove("in");
  void toastEl.offsetWidth;
  toastEl.classList.add("in");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("in"), ms);
}

// ------------------------------------------------------------------ katmanlar (geri tuşu yönetimi için yığın)
const layers = [];
export function topLayer() {
  return layers[layers.length - 1];
}
export function anyLayerOpen() {
  return layers.length > 0;
}

// ------------------------------------------------------------------ alt sayfa
/**
 * Alt sayfa açar. content: Node | (sheet) => Node.  Dönen nesne: { el, body, close(result), done: Promise }
 * opts: { title, full, actions: [{label, primary, danger, onClick}], onClose, noGrip, closeLabel }
 */
export function sheet(content, opts = {}) {
  const scrim = h("div", { class: "scrim" });
  const body = h("div", { class: "sheet-body" });
  const head = h("div", { class: "sheet-head" },
    h("h2", {}, opts.title || ""),
    opts.headRight || null,
    iconBtn("close", opts.closeLabel || "Kapat", () => api.close(undefined), "plain"));
  const el = h("div", { class: `sheet ${opts.full ? "full" : ""}`, role: "dialog", "aria-modal": "true", "aria-label": opts.title || "" },
    opts.noGrip ? null : h("div", { class: "sheet-grip" }), head, body);
  let resolve;
  const done = new Promise((r) => (resolve = r));
  let closed = false;
  const api = {
    el, body, head,
    done,
    close(result) {
      if (closed) return;
      closed = true;
      const i = layers.indexOf(api);
      if (i >= 0) layers.splice(i, 1);
      el.classList.remove("in");
      scrim.classList.remove("in");
      if (document.activeElement && el.contains(document.activeElement)) document.activeElement.blur();
      setTimeout(() => { el.remove(); scrim.remove(); }, 300);
      opts.onClose?.(result);
      resolve(result);
    },
    setFoot(buttons) {
      el.querySelector(".sheet-foot")?.remove();
      if (!buttons?.length) return;
      el.append(h("div", { class: "sheet-foot" }, buttons.map((b) =>
        h("button", { class: `btn ${b.primary ? "primary" : ""} ${b.danger ? "danger" : ""}`, disabled: b.disabled, onclick: () => b.onClick(api) }, b.label))));
    },
  };
  body.append(typeof content === "function" ? content(api) : content);
  if (opts.actions) api.setFoot(opts.actions);
  scrim.addEventListener("click", () => { if (!opts.modal) api.close(undefined); });
  document.body.append(scrim, el);
  layers.push(api);
  // aşağı kaydırarak kapatma (tutamak ve başlık)
  let startY = null;
  let dy = 0;
  const grip = (e) => {
    if (opts.modal) return;
    startY = e.touches[0].clientY;
    dy = 0;
    el.style.transition = "none";
  };
  const move = (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.touches[0].clientY - startY);
    el.style.transform = `translateY(${dy}px)`;
  };
  const end = () => {
    if (startY === null) return;
    startY = null;
    el.style.transition = "";
    el.style.transform = "";
    if (dy > 90) api.close(undefined);
  };
  head.addEventListener("touchstart", grip, { passive: true });
  el.querySelector(".sheet-grip")?.addEventListener("touchstart", grip, { passive: true });
  el.addEventListener("touchmove", move, { passive: true });
  el.addEventListener("touchend", end);
  requestAnimationFrame(() => { scrim.classList.add("in"); el.classList.add("in"); });
  return api;
}

/** Eylem listesi. items: [{label, sub, icon, danger, disabled, value, onClick}] | "-" | {title} */
export function menu(items, opts = {}) {
  return new Promise((resolve) => {
    const s = sheet((sh) => {
      const wrap = h("div");
      let group = null;
      const flush = () => { if (group && group.childElementCount) wrap.append(group); group = null; };
      for (const it of items) {
        if (!it) continue;
        if (it === "-") { flush(); continue; }
        if (it.title) { flush(); wrap.append(h("div", { class: "menu-title" }, it.title)); continue; }
        if (!group) group = h("div", { class: "menu" });
        group.append(h("button", {
          class: `mi ${it.danger ? "danger" : ""}`, disabled: it.disabled,
          onclick: () => { sh.close(it.value ?? it.label); it.onClick?.(); },
        }, it.icon ? icon(it.icon) : null, h("span", { class: "mi-text" }, it.label, it.sub ? h("small", {}, it.sub) : null),
        it.value2 ? h("span", { class: "val" }, it.value2) : null, it.chevron ? icon("chevronRight", "chev") : null));
      }
      flush();
      return wrap;
    }, { title: opts.title || "" });
    s.done.then(resolve);
  });
}

// ------------------------------------------------------------------ uyarı / onay / soru
function dialog({ title = "", message = "", buttons, input = null, vertical = false }) {
  return new Promise((resolve) => {
    const scrim = h("div", { class: "scrim" });
    const wrap = h("div", { class: "dlg-wrap" });
    let inp = null;
    if (input) {
      inp = input.multiline
        ? h("textarea", { class: "input", rows: 4, placeholder: input.placeholder || "" })
        : h("input", { class: "input", type: input.type || "text", placeholder: input.placeholder || "", inputmode: input.inputmode,
          autocomplete: input.type === "password" ? "off" : undefined, enterkeyhint: "done" });
      inp.value = input.value ?? "";
    }
    const box = h("div", { class: `dlg ${vertical ? "vertical" : ""}`, role: "alertdialog" },
      h("div", { class: "dlg-body" }, title ? h("h3", {}, title) : null, message ? h("p", { class: "dlg-msg" }, message) : null, inp),
      h("div", { class: "dlg-btns" }, buttons.map((b) => h("button", {
        class: `${b.strong ? "strong" : ""} ${b.danger ? "danger" : ""}`,
        onclick: () => finish(b.value),
      }, b.label))));
    let api;
    const finish = (value) => {
      const i = layers.indexOf(api);
      if (i >= 0) layers.splice(i, 1);
      box.classList.remove("in");
      scrim.classList.remove("in");
      inp?.blur();
      setTimeout(() => { wrap.remove(); scrim.remove(); }, 200);
      resolve(input ? (value === true ? inp.value : null) : value);
    };
    api = { close: () => finish(input ? false : buttons.find((b) => b.cancel)?.value ?? false) };
    layers.push(api);
    if (inp && !input.multiline) inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); finish(true); } });
    wrap.append(box);
    document.body.append(scrim, wrap);
    scrim.style.zIndex = 199;
    // iOS klavyesi yalnızca dokunma sırasında odaklanınca açılır: odak hemen verilir
    if (inp) inp.focus({ preventScroll: true });
    requestAnimationFrame(() => { scrim.classList.add("in"); box.classList.add("in"); });
  });
}

export function alertBox(message, title = "") {
  return dialog({ title, message, buttons: [{ label: "Tamam", value: true, strong: true }] });
}

export function errorBox(err, title = "Olmadı") {
  const msg = typeof err === "string" ? err : err?.message || String(err);
  return dialog({ title, message: msg, buttons: [{ label: "Tamam", value: true, strong: true }] });
}

export function confirmBox(message, { title = "", ok = "Tamam", cancel = "Vazgeç", danger = false } = {}) {
  return dialog({ title, message, buttons: [{ label: cancel, value: false, cancel: true }, { label: ok, value: true, strong: true, danger }] });
}

export function choiceBox(message, choices, { title = "" } = {}) {
  return dialog({ title, message, vertical: true, buttons: [...choices.map((c, i) => ({ label: c, value: i, strong: i === 0 })), { label: "Vazgeç", value: -1, cancel: true }] });
}

export function promptBox(message, { title = "", value = "", placeholder = "", type = "text", ok = "Tamam", multiline = false, inputmode } = {}) {
  return dialog({ title, message, input: { value, placeholder, type, multiline, inputmode },
    buttons: [{ label: "Vazgeç", value: false, cancel: true }, { label: ok, value: true, strong: true }] });
}

// ------------------------------------------------------------------ ilerleme
/** İlerleme penceresi. cancel: true ise İptal düğmesi gösterilir; p.signal iptali bildirir. */
export function progress(title, { cancel = false, message = "" } = {}) {
  const ctrl = new AbortController();
  const scrim = h("div", { class: "scrim in", style: { zIndex: 199 } });
  const fill = h("i");
  const track = h("div", { class: "progress-track indet" }, fill);
  const msg = h("div", { class: "msg" }, message);
  const card = h("div", { class: "progress-card" }, h("h3", {}, title), msg, track,
    cancel ? h("button", { class: "btn ghost", onclick: () => { ctrl.abort(); cancelBtnText("İptal ediliyor…"); } }, "İptal") : null);
  const wrap = h("div", { class: "dlg-wrap" }, card);
  const cancelBtnText = (t) => { const b = card.querySelector("button"); if (b) { b.textContent = t; b.disabled = true; } };
  document.body.append(scrim, wrap);
  const api = {
    signal: ctrl.signal,
    set(done, total, text) {
      if (text !== undefined && text !== null) msg.textContent = text;
      if (total > 0) {
        track.classList.remove("indet");
        fill.style.width = `${Math.min(100, (100 * done) / total)}%`;
      } else {
        track.classList.add("indet");
      }
    },
    message(text) { msg.textContent = text; },
    close() { scrim.remove(); wrap.remove(); const i = layers.indexOf(api); if (i >= 0) layers.splice(i, 1); },
  };
  layers.push({ close: () => {} });   // geri hareketi ilerleme sırasında yutulur
  const origClose = api.close;
  api.close = () => { layers.pop(); origClose(); };
  return api;
}

// ------------------------------------------------------------------ renk
export const PALETTE = [
  [0, 0, 0], [0.34, 0.38, 0.42], [1, 1, 1], [0.86, 0.15, 0.15], [0.96, 0.45, 0.1], [1, 0.86, 0],
  [0.2, 0.7, 0.3], [0.1, 0.45, 0.95], [0.1, 0.2, 0.75], [0.55, 0.25, 0.85], [0.9, 0.3, 0.6], [0.45, 0.3, 0.2],
];
export const HIGHLIGHTS = [[1, 0.86, 0], [0.55, 0.9, 0.35], [0.4, 0.8, 1], [1, 0.6, 0.8], [1, 0.65, 0.3], [0.75, 0.6, 1]];

export const rgbCss = (c, a = 1) => (c ? `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})` : "transparent");
export const rgbToInt = (c) => (Math.round(c[0] * 255) << 16) | (Math.round(c[1] * 255) << 8) | Math.round(c[2] * 255);
export const intToRgb = (n) => [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
const near = (a, b) => a && b && a.every((v, i) => Math.abs(v - b[i]) < 0.02);

/** Renk seçimi satırı. onPick(renk|null). allowNone: "renk yok" seçeneği. */
export function swatchRow(current, onPick, { palette = PALETTE, allowNone = false, custom = true } = {}) {
  const row = h("div", { class: "swatches" });
  const items = allowNone ? [null, ...palette] : palette;
  for (const c of items) {
    const b = h("button", {
      class: `swatch ${c === null ? "none" : ""} ${(c === null ? current === null : near(c, current)) ? "on" : ""}`,
      style: c ? { background: rgbCss(c) } : {}, "aria-label": c ? "renk" : "renk yok",
      onclick: () => {
        row.querySelectorAll(".swatch").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        onPick(c);
      },
    });
    row.append(b);
  }
  if (!custom) return row;
  // özel renk
  const customInp = h("input", { type: "color", style: { width: "38px", height: "38px", border: "0", padding: "0", background: "transparent" },
    value: current ? "#" + rgbToInt(current).toString(16).padStart(6, "0") : "#000000",
    oninput: (e) => {
      const n = parseInt(e.target.value.slice(1), 16);
      row.querySelectorAll(".swatch").forEach((x) => x.classList.remove("on"));
      onPick(intToRgb(n));
    } });
  row.append(customInp);
  return row;
}

export function segmented(options, value, onChange) {
  const wrap = h("div", { class: "seg" });
  for (const [v, label] of options) {
    const b = h("button", { class: v === value ? "on" : "", onclick: () => {
      wrap.querySelectorAll("button").forEach((x) => x.classList.remove("on"));
      b.classList.add("on");
      onChange(v);
    } }, label);
    wrap.append(b);
  }
  return wrap;
}

export function rangeRow(min, max, step, value, fmt, onInput) {
  const out = h("output", {}, fmt(value));
  const inp = h("input", { type: "range", min, max, step, value, oninput: (e) => { out.textContent = fmt(+e.target.value); onInput(+e.target.value); } });
  return h("div", { class: "range-row" }, inp, out);
}

export function field(label, control) {
  return h("label", { class: "field" }, h("span", {}, label), control);
}

export function checkRow(label, checked, onChange) {
  const inp = h("input", { type: "checkbox", checked, onchange: (e) => onChange(e.target.checked) });
  return h("label", { class: "check" }, inp, h("span", {}, label));
}

// ------------------------------------------------------------------ dosya seçme
/** iOS dosya seçicisini açar. accept: ".pdf,application/pdf" gibi. */
export function pickFiles({ accept = "", multiple = false, capture = null } = {}) {
  return new Promise((resolve) => {
    const inp = h("input", { type: "file", accept, multiple, style: { position: "fixed", left: "-1000px", top: "0", opacity: "0" } });
    if (capture) inp.setAttribute("capture", capture);
    let done = false;
    const finish = (files) => {
      if (done) return;
      done = true;
      inp.remove();
      resolve(files);
    };
    inp.addEventListener("change", () => finish([...(inp.files || [])]));
    inp.addEventListener("cancel", () => finish([]));
    document.body.append(inp);
    inp.click();
  });
}

export const PDF_ACCEPT = ".pdf,application/pdf";
export const IMAGE_ACCEPT = "image/*";
