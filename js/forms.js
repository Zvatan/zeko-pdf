// Form alanı doldurma (masaüstü SelectTool._interact_field ile aynı davranış).
import { h, menu, promptBox, sheet, toast } from "./ui.js";

const T = { BUTTON: 1, CHECKBOX: 2, COMBO: 3, LISTBOX: 4, RADIO: 5, SIGNATURE: 6, TEXT: 7 };

export const forms = {
  T,

  /** Dokunma anında klavye gerekip gerekmediği (iOS: odak eşzamanlı verilmeli). */
  needsKeyboard(f) {
    return f && !f.read_only && f.kind === T.TEXT;
  },

  async interact(ds, pno, f) {
    if (f.read_only) {
      toast("Bu form alanı salt okunur.");
      return;
    }
    if (f.kind === T.CHECKBOX) return ds.edit("field_set", { pno, xref: f.xref, value: !f.is_on });
    if (f.kind === T.RADIO) return ds.edit("field_set", { pno, xref: f.xref, value: true });
    if (f.kind === T.COMBO || f.kind === T.LISTBOX) {
      const items = (f.choices || []).map((ch) => {
        const label = Array.isArray(ch) ? ch[1] : String(ch);
        const value = Array.isArray(ch) ? ch[0] : ch;
        return { label, icon: String(f.value) === String(value) ? "checkCircleOutline" : "checkboxBlankCircleOutline", value: { v: value } };
      });
      if (f.kind === T.COMBO && f.editable_combo) items.push("-", { label: "Başka bir değer yaz…", icon: "formTextbox", value: { other: true } });
      const r = await menu(items, { title: f.name || "Seçin" });
      if (!r) return;
      if (r.other) return this.textField(ds, pno, f);
      return ds.edit("field_set", { pno, xref: f.xref, value: r.v });
    }
    if (f.kind === T.TEXT) return this.textField(ds, pno, f);
    if (f.kind === T.SIGNATURE) toast("Dijital imza alanı. Görsel imza eklemek için alttaki İmza sekmesini kullanın.", 3500);
  },

  textField(ds, pno, f) {
    const val = f.value === null || f.value === undefined || f.value === false ? "" : String(f.value);
    let inp;
    const s = sheet((sh) => {
      inp = f.multiline
        ? h("textarea", { class: "input", rows: 5, value: val })
        : h("input", { class: "input", type: f.password ? "password" : "text", value: val, enterkeyhint: "done",
          maxlength: f.maxlen > 0 ? f.maxlen : undefined, autocomplete: "off" });
      if (!f.multiline) inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
      const save = async () => {
        const v = inp.value;
        sh.close();
        if (v !== val) await ds.edit("field_set", { pno, xref: f.xref, value: v });
      };
      sh.setFoot([{ label: "Kaydet", primary: true, onClick: save }]);
      return h("div", {}, inp, f.maxlen > 0 ? h("p", { class: "small" }, `En fazla ${f.maxlen} karakter`) : null);
    }, { title: f.name || "Form alanı" });
    inp.focus({ preventScroll: true });
    if (!f.multiline) inp.select();
    return s.done;
  },
};

void promptBox;
