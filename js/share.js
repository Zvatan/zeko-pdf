// Dışa aktarma: iOS paylaşım sayfası (Dosyalara Kaydet, Mail, WhatsApp, Yazdır…). Paylaşım bir
// dokunuşun hemen ardından açılabildiği için dosya hazırlandıktan sonra ayrıca "Paylaş" düğmesi gösterilir.
import { h, humanSize, icon, sheet, toast } from "./ui.js";

const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};

export function mimeOf(name) {
  return MIME[(name.split(".").pop() || "").toLowerCase()] || "application/octet-stream";
}

export function safeName(name) {
  return (name || "belge").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() || "belge";
}

/** Dosyaları paylaşır. Paylaşım açılamazsa indirir. Dönüş: "shared" | "cancel" | "downloaded" | "expired" */
export async function shareFiles(files, { title } = {}) {
  const list = files.map((f) => (f instanceof File ? f : new File([f.data], f.name, { type: f.type || mimeOf(f.name) })));
  if (navigator.canShare && navigator.canShare({ files: list })) {
    try {
      await navigator.share({ files: list, title: title || list[0].name });
      return "shared";
    } catch (e) {
      if (e.name === "AbortError") return "cancel";
      if (e.name === "NotAllowedError") return "expired";
      console.warn("share", e);
    }
  }
  for (const f of list) download(f);
  return "downloaded";
}

export function download(file) {
  const url = URL.createObjectURL(file);
  const a = h("a", { href: url, download: file.name, style: { display: "none" } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Hazır dosya(lar) için paylaşım penceresi: ad, boyut ve "Paylaş / Kaydet" düğmesi. */
export function offerFiles(files, { title = "Dosya hazır", note = "" } = {}) {
  const total = files.reduce((s, f) => s + (f.data?.byteLength ?? f.data?.size ?? 0), 0);
  return sheet((sh) => {
    const list = h("div", { class: "menu" }, files.slice(0, 6).map((f) =>
      h("div", { class: "mi" }, icon(iconFor(f.name)), h("span", { class: "mi-text" }, f.name,
        h("small", {}, humanSize(f.data?.byteLength ?? f.data?.size ?? 0))))));
    if (files.length > 6) list.append(h("div", { class: "mi" }, h("span", { class: "mi-text muted" }, `ve ${files.length - 6} dosya daha`)));
    const body = h("div", {}, note ? h("p", {}, note) : null, list,
      h("p", { class: "small" }, "Açılan pencerede “Dosyalara Kaydet”, Mail, WhatsApp ya da Yazdır'ı seçebilirsiniz."));
    sh.setFoot([{ label: files.length > 1 ? `Paylaş (${files.length} dosya · ${humanSize(total)})` : "Paylaş / Kaydet", primary: true,
      onClick: async () => {
        const r = await shareFiles(files, { title });
        if (r === "shared" || r === "downloaded") {
          sh.close("done");
          if (r === "downloaded") toast("Dosya indirildi.");
        }
      } }]);
    return body;
  }, { title });
}

function iconFor(name) {
  const ext = name.split(".").pop().toLowerCase();
  return { pdf: "filePdfBox", docx: "fileWordOutline", xlsx: "fileExcelOutline", png: "fileImageOutline", jpg: "fileImageOutline",
    txt: "fileDocumentOutline" }[ext] || "fileDocumentOutline";
}
