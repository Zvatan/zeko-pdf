// Resim dosyası okuma: yönü (EXIF) düzeltilir, çok büyük fotoğraflar belge kalitesinde küçültülür,
// HEIC/WebP gibi biçimler PDF motorunun okuyabildiği JPEG/PNG'ye çevrilir.
const MAX_SIDE = 3508;   // A4 için 300 dpi

export async function readImageFile(file, { maxSide = MAX_SIDE, keepPng = true } = {}) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    try {
      await img.decode();
    } catch {
      throw new Error(`“${file.name}” okunamadı. Desteklenen resim biçimleri: JPG, PNG, HEIC, WebP, GIF.`);
    }
    let w = img.naturalWidth;
    let hgt = img.naturalHeight;
    if (!w || !hgt) throw new Error(`“${file.name}” okunamadı.`);
    const scale = Math.min(1, maxSide / Math.max(w, hgt));
    w = Math.max(1, Math.round(w * scale));
    hgt = Math.max(1, Math.round(hgt * scale));
    const png = keepPng && /png|gif/i.test(file.type);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = hgt;
    const ctx = c.getContext("2d");
    if (!png) {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, hgt);
    }
    ctx.drawImage(img, 0, 0, w, hgt);
    const type = png ? "image/png" : "image/jpeg";
    const blob = await new Promise((r) => c.toBlob(r, type, 0.9));
    c.width = c.height = 1;
    if (!blob) throw new Error("Resim dönüştürülemedi.");
    const base = file.name.replace(/\.[^.]+$/, "") || "resim";
    return { data: new Uint8Array(await blob.arrayBuffer()), w, h: hgt, name: `${base}.${png ? "png" : "jpg"}`, type };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function isImageFile(file) {
  return /^image\//.test(file.type) || /\.(jpe?g|png|heic|heif|webp|gif|bmp|tiff?)$/i.test(file.name);
}

export function isPdfFile(file) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}
