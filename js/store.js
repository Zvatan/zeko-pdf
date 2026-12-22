// Telefonda kalıcı saklama (IndexedDB): son belgeler, belge içerikleri, imzalar, ayarlar.
// Belgeler yalnızca bu cihazda tutulur; hiçbir yere gönderilmez.

const DB_NAME = "zeko-pdf";
const DB_VERSION = 1;
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        reject(e);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("docs")) db.createObjectStore("docs", { keyPath: "id" });
        if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
        if (!db.objectStoreNames.contains("signatures")) db.createObjectStore("signatures", { keyPath: "id" });
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error("Depolama kullanılamıyor."));
    }).catch((e) => {
      dbp = null;
      throw e;
    });
  }
  return dbp;
}

function tx(stores, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let out;
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Kaydedilemedi (depolama dolu olabilir)."));
    out = fn(...stores.map((s) => t.objectStore(s)));
  }));
}

function req2p(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// ---------------------------------------------------------------- belgeler
export async function listDocs() {
  try {
    const db = await open();
    const all = await req2p(db.transaction("docs").objectStore("docs").getAll());
    return all.sort((a, b) => (b.opened || 0) - (a.opened || 0));
  } catch {
    return [];
  }
}

export async function getDoc(id) {
  const db = await open();
  return req2p(db.transaction("docs").objectStore("docs").get(id));
}

export async function getBytes(id) {
  const db = await open();
  const b = await req2p(db.transaction("blobs").objectStore("blobs").get(id));
  if (!b) return null;
  return b instanceof Blob ? new Uint8Array(await b.arrayBuffer()) : new Uint8Array(b);
}

// iOS/WebKit'in bazı sürümleri IndexedDB'de Blob saklarken sorun çıkarır; veri ArrayBuffer olarak saklanır.
const buf = (bytes) => (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer);

export async function blobToBuffer(b) {
  return b instanceof Blob ? b.arrayBuffer() : b;
}

/** Kayıttaki küçük resim (ArrayBuffer ya da Blob) için nesne adresi. */
export function thumbUrl(rec) {
  if (!rec?.thumb) return null;
  const b = rec.thumb instanceof Blob ? rec.thumb : new Blob([rec.thumb], { type: "image/jpeg" });
  return URL.createObjectURL(b);
}

/** Belge kaydını ve (verildiyse) içeriğini yazar. */
export async function putDoc(rec, bytes) {
  const copy = { ...rec };
  if (copy.thumb instanceof Blob) copy.thumb = await copy.thumb.arrayBuffer();
  try {
    await tx(["docs", "blobs"], "readwrite", (docs, blobs) => {
      docs.put(copy);
      if (bytes) blobs.put(buf(bytes), rec.id);
    });
  } catch (e) {
    console.warn("putDoc", e);
    throw e;
  }
}

export async function updateDoc(id, patch) {
  const rec = await getDoc(id);
  if (!rec) return null;
  Object.assign(rec, patch);
  if (rec.thumb instanceof Blob) rec.thumb = await rec.thumb.arrayBuffer();
  await tx(["docs"], "readwrite", (docs) => docs.put(rec));
  return rec;
}

export async function deleteDoc(id) {
  await tx(["docs", "blobs"], "readwrite", (docs, blobs) => {
    docs.delete(id);
    blobs.delete(id);
  });
}

export async function deleteAllDocs() {
  await tx(["docs", "blobs"], "readwrite", (docs, blobs) => {
    docs.clear();
    blobs.clear();
  });
}

// ---------------------------------------------------------------- imzalar
export async function listSignatures() {
  try {
    const db = await open();
    const all = await req2p(db.transaction("signatures").objectStore("signatures").getAll());
    for (const r of all) if (!(r.png instanceof Blob)) r.png = new Blob([r.png], { type: "image/png" });
    return all.sort((a, b) => b.created - a.created);
  } catch {
    return [];
  }
}

export async function putSignature(rec) {
  const copy = { ...rec };
  if (copy.png instanceof Blob) copy.png = await copy.png.arrayBuffer();
  await tx(["signatures"], "readwrite", (s) => s.put(copy));
}

export async function deleteSignature(id) {
  await tx(["signatures"], "readwrite", (s) => s.delete(id));
}

// ---------------------------------------------------------------- ayarlar
const DEFAULTS = {
  author: "",
  zoom: "width",          // açılışta: "width" genişliğe sığdır | "page" sayfaya sığdır
  showFields: true,       // form alanlarını vurgula
  theme: "auto",
  tool: {},               // araç ayarları (renk, kalınlık…)
};
let settings = null;

export async function loadSettings() {
  settings = { ...DEFAULTS };
  try {
    const db = await open();
    const v = await req2p(db.transaction("kv").objectStore("kv").get("settings"));
    if (v) settings = { ...DEFAULTS, ...v };
  } catch {
    // depolama yoksa varsayılanlar
  }
  return settings;
}

export function getSettings() {
  return settings || { ...DEFAULTS };
}

export async function saveSettings(patch) {
  settings = { ...getSettings(), ...patch };
  try {
    await tx(["kv"], "readwrite", (kv) => kv.put(settings, "settings"));
  } catch {
    // yazılamazsa oturum boyunca bellekte kalır
  }
  return settings;
}

// ---------------------------------------------------------------- kota
export async function storageInfo() {
  try {
    const e = await navigator.storage?.estimate?.();
    return { used: e?.usage || 0, quota: e?.quota || 0, persisted: (await navigator.storage?.persisted?.()) || false };
  } catch {
    return { used: 0, quota: 0, persisted: false };
  }
}

export async function askPersist() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // önemli değil
  }
}
