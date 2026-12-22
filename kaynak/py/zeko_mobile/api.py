"""Telefon arayüzünün çağırdığı motor işlevleri (Pyodide içinde, Web Worker'da çalışır).

Kurallar:
  * Koordinatlar PyMuPDF'in döndürülmemiş sayfa koordinatlarıdır; dikdörtgen [x0, y0, x1, y1],
    nokta [x, y]. Yalnızca render() kırpma alanı ekran (döndürülmüş) koordinatındadır.
  * Renkler 0..1 aralığında [r, g, b].
  * Belgeyi değiştiren işlevler masaüstündeki gibi pd.edit() bloğunda çalışır; hata olursa belge
    değişiklikten önceki haline döner.
  * dispatch() her çağrının sonucuna güncel belge durumunu (sayfa kimlikleri, geri al/yinele) ekler.
"""
from __future__ import annotations

import itertools
import math
import os
import re
import traceback
import unicodedata
from array import array

import pymupdf as fitz

import zeko_mobile  # noqa: F401  (yazı tipi klasörü ayarı)
from zekopdf import paths
from zekopdf.core import annots as annots_core
from zekopdf.core import convert as convert_core
from zekopdf.core import fonts as fonts_core
from zekopdf.core import forms as forms_core
from zekopdf.core import objects as objects_core
from zekopdf.core import pageops
from zekopdf.core import replace as replace_core
from zekopdf.core import stamps
from zekopdf.core import textedit as te
from zekopdf.core import textsel
from zekopdf.core.document import Change, DocumentError, PdfDocument, SecuritySettings, new_page_id
from zekopdf.core.pdfwriter import ContentTextWriter


class UserError(Exception):
    """Kullanıcıya olduğu gibi gösterilecek hata."""


USER_ERRORS = (te.TextEditError, DocumentError, objects_core.ObjectError, UserError)
_API: dict = {}
PROGRESS = None          # JS: progress(yapılan, toplam, mesaj)


def api(fn):
    _API[fn.__name__] = fn
    return fn


def progress(done: int, total: int, msg: str = "") -> None:
    if PROGRESS is not None:
        PROGRESS(done, total, msg)


# --------------------------------------------------------------------------- oturum
class Session:
    def __init__(self, pd: PdfDocument):
        self.pd = pd
        self.cache: dict = {}
        self.geom: dict[int, list] = {}
        self.units: dict[int, tuple] = {}
        self.tx: _Tx | None = None
        self.dirty: set[int] = set()
        self.structure = False
        self.sent_ids: list[int] | None = None
        pd.changed.connect(self._on_changed)

    def _on_changed(self, ch: Change) -> None:
        if ch.structure:
            self.structure = True
        self.dirty |= set(ch.pages)


S: Session | None = None
_tokens = itertools.count(1)


def _pd() -> PdfDocument:
    if S is None:
        raise UserError("Açık belge yok.")
    return S.pd


def _cached(kind: str, pno: int, factory):
    pd = _pd()
    if not 0 <= pno < pd.page_count:
        raise UserError("Sayfa bulunamadı.")
    key = (kind, pd.page_ids[pno])
    v = S.cache.get(key)
    if v is None:
        page = pd.doc[pno]
        v = factory(page)
        S.cache[key] = v
    return v


def _prune() -> None:
    live = set(S.pd.page_ids)
    for k in [k for k in S.cache if k[1] not in live]:
        del S.cache[k]
    for k in [k for k in S.geom if k not in live]:
        del S.geom[k]
    for t in [t for t, u in S.units.items() if u[1] not in live]:
        del S.units[t]


def _geom(pno: int) -> list:
    pid = S.pd.page_ids[pno]
    g = S.geom.get(pid)
    if g is None:
        page = S.pd.doc[pno]
        r = page.rect
        g = [pid, round(r.width, 3), round(r.height, 3), page.rotation % 360,
             *[round(v, 6) for v in page.rotation_matrix], *[round(v, 6) for v in page.derotation_matrix]]
        S.geom[pid] = g
    return g


def _state() -> dict:
    pd = S.pd
    _prune()
    dirty = sorted(p for p in S.dirty if 0 <= p < pd.page_count)
    st = {"modified": pd.modified,
          "can_undo": pd.can_undo(), "can_redo": pd.can_redo(), "undo_label": pd.undo_label(),
          "redo_label": pd.redo_label(), "dirty": dirty, "structure": S.structure,
          "restricted": pd.restricted, "encrypted": pd.encrypted, "security_pending": pd.security is not None}
    if S.sent_ids != pd.page_ids or S.structure:
        st["pages"] = [_geom(i) for i in range(pd.page_count)]
        S.sent_ids = list(pd.page_ids)
    S.dirty = set()
    S.structure = False
    return st


def dispatch(method: str, args: dict) -> dict:
    fn = _API.get(method)
    if fn is None:
        return {"ok": False, "error": f"Bilinmeyen işlem: {method}", "kind": "bug"}
    try:
        result = fn(**(args or {}))
        out = {"ok": True, "result": result}
    except USER_ERRORS as e:
        out = {"ok": False, "error": str(e), "kind": "user"}
    except MemoryError:
        out = {"ok": False, "error": "Telefonun belleği bu işlem için yetmedi. Belgeyi küçültmeyi ya da daha az "
                                     "sayfayla çalışmayı deneyin.", "kind": "user"}
    except Exception as e:  # beklenmeyen: pd.edit belgeyi geri sarmıştır
        out = {"ok": False, "error": f"İşlem tamamlanamadı; belge değiştirilmedi.\n\nAyrıntı: {e}", "kind": "bug",
               "trace": traceback.format_exc()}
    if S is not None and method not in _NO_STATE:
        try:
            out["state"] = _state()
        except Exception:
            pass
    return out


_NO_STATE = {"render", "thumb", "page_text", "links", "fields", "objects", "annots", "range_text", "search_pages",
             "edit_begin", "font_families", "probe", "init", "ocr_page_image", "annot_hit", "annot_get",
             "outline", "doc_info", "annots_all", "working_bytes", "page_words", "close", "job_input", "allowed",
             "text_checks", "parse_ranges", "image_info", "object_image", "to_text", "pages_extract", "pages_split",
             "redact_find", "redact_pages", "ping", "font_families", "set_author"}


# --------------------------------------------------------------------------- birden çok çağrılı işlem
class _Tx:
    """Birden çok çağrıya yayılan tek geri alma adımı (OCR, tümünü değiştir). pd.edit'in iç
    işleyişini taklit eder: içerdeki pd.edit blokları ayrı adım oluşturmaz."""

    def __init__(self, pd: PdfDocument, label: str, perm: int, what: str):
        pd.require(perm, what)
        if pd._editing:
            raise UserError("Başka bir işlem sürüyor.")
        self.pd = pd
        self.label = label
        self.snap = pd._snapshot(label)
        self.pages: set[int] = set()
        pd._editing = True

    def commit(self) -> None:
        pd = self.pd
        pd._editing = False
        if not self.pages:
            return
        pd._push(pd._undo, self.snap)
        pd._redo.clear()
        for p in self.pages:
            if 0 <= p < len(pd.page_ids):
                pd.page_ids[p] = new_page_id()
        pd._set_modified(True)
        pd.history_changed.emit()
        pd.changed.emit(Change(pages=set(self.pages), label=self.label))

    def rollback(self) -> None:
        pd = self.pd
        try:
            pd._load(self.snap)
        finally:
            pd._editing = False
        pd.changed.emit(Change(structure=True, label="rollback"))


def _tx_end(commit: bool) -> None:
    tx = S.tx if S else None
    if tx is None:
        return
    S.tx = None
    if commit:
        tx.commit()
    else:
        tx.rollback()


# --------------------------------------------------------------------------- başlangıç, açma, kaydetme
@api
def init(author: str = "") -> dict:
    annots_core.set_author(author or "Kullanıcı")
    reg = fonts_core.registry()
    reg.ensure_loaded()
    return {"families": reg.families(), "version": fitz.VersionBind}


@api
def set_author(author: str) -> None:
    annots_core.set_author(author or "Kullanıcı")


@api
def font_families() -> list:
    return fonts_core.registry().families()


def _doc_flags(pd: PdfDocument) -> dict:
    doc = pd.doc
    try:
        textless = convert_core.is_textless(doc)
    except Exception:
        textless = False
    return {"encrypted": pd.encrypted, "restricted": pd.restricted, "signed": pd.signed, "repaired": pd.repaired,
            "xfa": forms_core.has_xfa(doc), "has_fields": forms_core.has_fields(doc), "textless": textless,
            "has_toc": bool(doc.get_toc(simple=True))}


def _open_pdf_bytes(data: bytes, password: str | None):
    try:
        doc = fitz.open(stream=bytes(data), filetype="pdf")
    except Exception as e:
        raise DocumentError(f"PDF açılamadı. Dosya bozuk ya da PDF değil.\n\nAyrıntı: {e}") from e
    level = 0
    if doc.needs_pass:
        if not password:
            return None, 0
        level = doc.authenticate(password)
        if not level:
            return None, -1
    return doc, level


@api
def open_pdf(data, name: str, password: str | None = None, modified: bool = False) -> dict:
    """PDF'i açar. Parola gerekiyorsa {"needs_password": True, "wrong": bool} döner."""
    global S
    doc, level = _open_pdf_bytes(data, password)
    if doc is None:
        return {"needs_password": True, "wrong": level == -1}
    pd = PdfDocument(doc, None, password=password if level else None, display_name=name,
                     repaired=bool(getattr(doc, "is_repaired", False)))
    pd.owner_unlocked = level >= 4
    pd.modified = bool(modified)
    close()
    S = Session(pd)
    return {"name": name, "page_count": pd.page_count, **_doc_flags(pd)}


@api
def open_converted(items: list, name: str, fit: str = "original", margin: float = 0.0) -> dict:
    """Resim (ya da PDF dışı belge) dosyalarından yeni PDF oluşturup açar.
    items: [{"data": bytes, "name": "foto.jpg"}]"""
    global S
    tmp = paths.temp_dir()
    files = []
    for k, it in enumerate(items):
        ext = os.path.splitext(it.get("name") or "")[1].lower() or ".jpg"
        p = os.path.join(tmp, f"in_{k}{ext}")
        with open(p, "wb") as f:
            f.write(bytes(it["data"]))
        files.append(p)
    try:
        data = convert_core.images_to_pdf(files, fit=fit, margin=float(margin))
    finally:
        for p in files:
            _rm(p)
    pd = PdfDocument.new_from_bytes(data, name)
    close()
    S = Session(pd)
    return {"name": name, "page_count": pd.page_count, **_doc_flags(pd)}


def _rm(p: str) -> None:
    try:
        os.remove(p)
    except OSError:
        pass


@api
def close() -> None:
    global S
    if S is not None:
        try:
            if S.tx is not None:
                _tx_end(False)
            S.pd.close()
        except Exception:
            pass
    S = None


@api
def probe(data, password: str | None = None) -> dict:
    """Bir PDF'in parola isteyip istemediğini ve sayfa sayısını döndürür (birleştirme, ekleme)."""
    doc, level = _open_pdf_bytes(data, password)
    if doc is None:
        return {"needs_password": True, "wrong": level == -1}
    n = doc.page_count
    doc.close()
    return {"page_count": n}


@api
def state() -> dict:
    """Tam durum (sayfa geometrisi dahil); yeni açılan ekran ilk durumu bununla alır."""
    if S is not None:
        S.sent_ids = None
    return {}


@api
def doc_info() -> dict:
    pd = _pd()
    meta = dict(pd.doc.metadata or {})
    p0 = pd.doc[0].rect if pd.page_count else fitz.Rect()
    return {"meta": {k: (v or "") for k, v in meta.items()}, "page_count": pd.page_count,
            "size_mm": [round(p0.width * 25.4 / 72), round(p0.height * 25.4 / 72)], **_doc_flags(pd),
            "owner_unlocked": pd.owner_unlocked, "permissions": pd.permissions}


@api
def set_metadata(meta: dict) -> None:
    pd = _pd()
    cur = dict(pd.doc.metadata or {})
    if all(cur.get(k, "") == v for k, v in meta.items()):
        return
    cur.update(meta)
    with pd.edit("Belge özellikleri") as doc:
        doc.set_metadata({k: v for k, v in cur.items() if k in (
            "title", "author", "subject", "keywords", "creator", "producer", "creationDate", "modDate")})


@api
def working_bytes() -> bytes:
    """Otomatik kayıt için hızlı anlık kopya (şifreli belge şifreli kalır)."""
    return _pd().to_bytes()


@api
def save_bytes() -> bytes:
    """Masaüstündeki Kaydet ile aynı çıktı: yazı tipi alt kümesi, sıkıştırma, güvenlik ayarları."""
    pd = _pd()
    enc = fitz.PDF_ENCRYPT_KEEP if pd.encrypted else fitz.PDF_ENCRYPT_NONE
    work = fitz.open("pdf", pd.doc.tobytes(garbage=0, encryption=enc))
    if work.needs_pass and pd.password is not None:
        work.authenticate(pd.password)
    try:
        work.subset_fonts()
    except Exception:
        pass
    opts = dict(garbage=3, deflate=True, deflate_images=False, deflate_fonts=True)
    sec = pd.security
    if sec is not None and not sec.remove and (sec.user_pw or sec.owner_pw):
        opts.update(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw=sec.user_pw,
                    owner_pw=sec.owner_pw or sec.user_pw, permissions=sec.permissions)
    elif sec is not None and sec.remove:
        opts.update(encryption=fitz.PDF_ENCRYPT_NONE)
    elif pd.encrypted:
        opts.update(encryption=fitz.PDF_ENCRYPT_KEEP)
    else:
        opts.update(encryption=fitz.PDF_ENCRYPT_NONE)
    try:
        data = work.tobytes(**opts)
    except Exception as e:
        raise DocumentError(f"Kaydedilemedi:\n{e}") from e
    finally:
        work.close()
    if sec is not None:
        pd.encrypted = not sec.remove and bool(sec.user_pw or sec.owner_pw)
        if pd.encrypted:
            pd.password = sec.owner_pw or sec.user_pw
            pd.owner_unlocked = True
        pd.security = None
        doc = fitz.open("pdf", data)
        if doc.needs_pass and pd.password:
            doc.authenticate(pd.password)
        pd.doc = doc
        S.cache.clear()
        S.geom.clear()
        pd.changed.emit(Change(structure=True, label="security"))
    pd._set_modified(False)
    return data


@api
def job_input() -> dict:
    """Uzun iş için belgenin anlık kopyası ve parolası (masaüstünde işçiye verilen geçici dosya gibi)."""
    pd = _pd()
    return {"data": pd.to_bytes(), "password": pd.password}


@api
def replace_bytes(data, label: str) -> None:
    """Uzun işin sonucunu belgeye uygular (geri alınabilir)."""
    _pd().replace_with_bytes(bytes(data), label)
    S.cache.clear()


@api
def mark_saved() -> None:
    _pd()._set_modified(False)


@api
def set_security(remove: bool = False, user_pw: str = "", owner_pw: str = "", perms: dict | None = None) -> None:
    pd = _pd()
    if pd.encrypted and not pd.owner_unlocked and pd.restricted:
        raise UserError("Güvenlik ayarlarını değiştirmek için önce sahip parolasıyla kilidi açın.")
    if remove:
        pd.security = SecuritySettings(remove=True)
    else:
        if not user_pw and not owner_pw:
            raise UserError("En az bir parola girin.")
        if owner_pw and owner_pw == user_pw:
            raise UserError("İzin parolası, açma parolasından farklı olmalı; aksi halde kısıtlamalar işe yaramaz.")
        p = 0
        perms = perms or {}
        if perms.get("print"):
            p |= fitz.PDF_PERM_PRINT | fitz.PDF_PERM_PRINT_HQ
        if perms.get("copy"):
            p |= fitz.PDF_PERM_COPY | fitz.PDF_PERM_ACCESSIBILITY
        if perms.get("edit"):
            p |= fitz.PDF_PERM_MODIFY
        if perms.get("annot"):
            p |= fitz.PDF_PERM_ANNOTATE | fitz.PDF_PERM_FORM
        if perms.get("assemble"):
            p |= fitz.PDF_PERM_ASSEMBLE
        if not owner_pw:
            p = -1
        pd.security = SecuritySettings(user_pw=user_pw, owner_pw=owner_pw, permissions=p)
    pd.mark_modified()


@api
def unlock(password: str) -> dict:
    pd = _pd()
    ok = pd.unlock_owner(password)
    if ok:
        S.cache.clear()
        S.geom.clear()
    return {"ok": ok}


@api
def allowed(perm: str) -> bool:
    flag = {"print": fitz.PDF_PERM_PRINT, "copy": fitz.PDF_PERM_COPY, "modify": fitz.PDF_PERM_MODIFY,
            "annotate": fitz.PDF_PERM_ANNOTATE, "assemble": fitz.PDF_PERM_ASSEMBLE, "form": fitz.PDF_PERM_FORM}[perm]
    return _pd().allowed(flag)


@api
def undo() -> None:
    _pd().undo()
    S.cache.clear()


@api
def redo() -> None:
    _pd().redo()
    S.cache.clear()


# --------------------------------------------------------------------------- görüntü
def _pixmap_result(pix: fitz.Pixmap) -> dict:
    if pix.alpha == 0:
        pix = fitz.Pixmap(pix, 1)
    return {"w": pix.width, "h": pix.height, "data": pix.samples}


@api
def render(pno: int, pid: int, scale: float, clip=None, annots: bool = True) -> dict:
    pd = _pd()
    if not 0 <= pno < pd.page_count or pd.page_ids[pno] != pid:
        return {"stale": True}
    page = pd.doc[pno]
    kw = {"clip": fitz.Rect(clip)} if clip else {}
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False, annots=annots, **kw)
    return _pixmap_result(pix)


@api
def thumb(pno: int, size: int = 240, fmt: str = "rgba") -> dict:
    pd = _pd()
    page = pd.doc[pno]
    r = page.rect
    scale = size / max(r.width, r.height, 1)
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    if fmt == "jpg":
        return {"w": pix.width, "h": pix.height, "data": pix.tobytes("jpg", jpg_quality=80)}
    return _pixmap_result(pix)


@api
def links(pno: int) -> list:
    def make(page):
        out = []
        try:
            for lk in page.get_links():
                kind = lk.get("kind")
                r = lk.get("from")
                if r is None:
                    continue
                item = {"rect": [r.x0, r.y0, r.x1, r.y1]}
                if kind in (fitz.LINK_GOTO, fitz.LINK_NAMED) and lk.get("page", -1) >= 0:
                    item["page"] = lk["page"]
                    to = lk.get("to")
                    item["y"] = to.y if to is not None and kind == fitz.LINK_GOTO else None
                elif kind == fitz.LINK_URI:
                    item["uri"] = lk.get("uri", "")
                else:
                    continue
                out.append(item)
        except Exception:
            return []
        return out
    return _cached("links", pno, make)


@api
def outline() -> list:
    out = []
    for lvl, title, page, *_ in _pd().doc.get_toc(simple=False):
        out.append([lvl, title, page - 1])
    return out


# --------------------------------------------------------------------------- metin seçme ve arama
def _chars(pno: int) -> textsel.PageChars:
    return _cached("chars", pno, textsel.PageChars)


@api
def page_text(pno: int) -> dict:
    pc = _chars(pno)
    rects = array("f")
    lines = array("i")
    for c in pc.chars:
        rects.extend((c.rect.x0, c.rect.y0, c.rect.x1, c.rect.y1))
        lines.append(c.line)
    lr = array("f")
    for r in pc.line_rects:
        lr.extend((r.x0, r.y0, r.x1, r.y1))
    return {"chars": [c.c for c in pc.chars], "rects": rects.tobytes(), "lines": lines.tobytes(),
            "line_rects": lr.tobytes()}


@api
def range_text(pno: int, a: int, b: int) -> str:
    pd = _pd()
    if not pd.allowed(fitz.PDF_PERM_COPY):
        raise UserError("Bu belgede metin kopyalama kısıtlanmış.")
    return _chars(pno).range_text(a, b)


@api
def search_pages(needle: str, start: int, count: int, case: bool = False, whole: bool = False) -> list:
    """[start, start+count) sayfalarında arar: [[sayfa, [[satır dikdörtgenleri], ...]], ...]"""
    pd = _pd()
    out = []
    for p in range(start, min(pd.page_count, start + count)):
        hits = _chars(p).search(needle, case, whole)
        if hits:
            out.append([p, [[[r.x0, r.y0, r.x1, r.y1] for r in h] for h in hits]])
    return out


# --------------------------------------------------------------------------- yorumlar
_KINDS = {"highlight": fitz.PDF_ANNOT_HIGHLIGHT, "underline": fitz.PDF_ANNOT_UNDERLINE,
          "strike": fitz.PDF_ANNOT_STRIKE_OUT, "squiggly": fitz.PDF_ANNOT_SQUIGGLY}


def _rgb(c):
    return tuple(float(v) for v in c) if c is not None else None


@api
def annot_add_markup(pno: int, kind: str, a: int, b: int, color, opacity: float = 1.0) -> int:
    quads = _chars(pno).range_quads(a, b)
    if not quads:
        raise UserError("İşaretlenecek metin seçilmedi.")
    return annots_core.add_markup(_pd(), pno, _KINDS[kind], quads, annots_core.AnnotStyle(stroke=_rgb(color),
                                                                                         opacity=float(opacity)))


@api
def annot_add_note(pno: int, point, text: str, color=(1.0, 0.82, 0.2)) -> int:
    return annots_core.add_note(_pd(), pno, fitz.Point(point), text.strip(), _rgb(color))


@api
def annot_add_shape(pno: int, kind: str, a, b, stroke, fill=None, width: float = 1.5, opacity: float = 1.0) -> int:
    st = annots_core.AnnotStyle(stroke=_rgb(stroke), fill=_rgb(fill) if kind in ("rect", "ellipse") else None,
                                width=float(width), opacity=float(opacity))
    return annots_core.add_shape(_pd(), pno, kind, fitz.Point(a), fitz.Point(b), st)


@api
def annot_add_ink(pno: int, strokes: list, color, width: float = 2.0, opacity: float = 1.0) -> int:
    pts = [[fitz.Point(p) for p in s] for s in strokes if len(s) >= 2]
    if not pts:
        raise UserError("Çizim çok kısa.")
    st = annots_core.AnnotStyle(stroke=_rgb(color), width=float(width), opacity=float(opacity))
    return annots_core.add_ink(_pd(), pno, pts, st)


def _annot_dict(page: fitz.Page, a: fitz.Annot) -> dict:
    t = a.type[0]
    r = a.rect
    c = a.colors or {}
    info = a.info or {}
    b = a.border or {}
    out = {"xref": a.xref, "type": t, "name": annots_core.TYPE_NAMES.get(t, a.type[1]),
           "rect": [r.x0, r.y0, r.x1, r.y1], "movable": annots_core.movable(t), "resizable": annots_core.resizable(t),
           "stroke": list(c.get("stroke") or []) or None, "fill": list(c.get("fill") or []) or None,
           "width": b["width"] if isinstance(b.get("width"), (int, float)) and b["width"] >= 0 else 1,
           "opacity": a.opacity if a.opacity is not None and a.opacity >= 0 else 1.0,
           "content": info.get("content", ""), "author": info.get("title", ""),
           "modified": info.get("modDate", "")}
    if t in (fitz.PDF_ANNOT_LINE, fitz.PDF_ANNOT_INK, fitz.PDF_ANNOT_POLY_LINE, fitz.PDF_ANNOT_POLYGON):
        v = a.vertices or []
        out["vertices"] = [[list(p) for p in s] for s in v] if v and isinstance(v[0], list) else [[list(p) for p in v]]
    return out


@api
def annots(pno: int) -> list:
    def make(page):
        return [_annot_dict(page, a) for a in annots_core.annots_on(page)]
    return _cached("annots", pno, make)


@api
def annot_hit(pno: int, point, tol: float = 4.0):
    pd = _pd()
    page = pd.doc[pno]
    return annots_core.hit(page, fitz.Point(point), tol)


@api
def annot_get(pno: int, xref: int):
    page = _pd().doc[pno]
    a = annots_core.load(page, xref)
    return _annot_dict(page, a) if a is not None else None


@api
def annots_all() -> list:
    out = []
    for i in annots_core.list_all(_pd().doc):
        out.append({"page": i.page, "xref": i.xref, "type": i.type, "name": i.type_name,
                    "rect": [i.rect.x0, i.rect.y0, i.rect.x1, i.rect.y1], "author": i.author,
                    "content": i.content, "modified": i.modified})
    return out


@api
def annot_transform(pno: int, xref: int, rect) -> int:
    return annots_core.transform(_pd(), pno, xref, fitz.Rect(rect))


@api
def annot_delete(pno: int, xrefs: list) -> None:
    annots_core.delete(_pd(), pno, [int(x) for x in xrefs])


@api
def annot_set_props(pno: int, xref: int, stroke=None, fill=None, width=None, opacity=None, content=None,
                    clear_fill: bool = False) -> None:
    # annots_core.set_props'un aynısı; ek açıklama kullanılırken sayfa nesnesi canlı tutulur
    pd = _pd()
    with pd.edit("Yorum özellikleri", pages=[pno], perm=annots_core.PERM, what="yorum düzenleme") as doc:
        page = doc[pno]
        a = annots_core.load(page, xref)
        if a is None:
            return
        kw = {}
        if stroke is not None:
            kw["stroke"] = _rgb(stroke)
        if fill is not None or clear_fill:
            kw["fill"] = _rgb(fill) if not clear_fill else []
        if kw:
            a.set_colors(**kw)
        if width is not None:
            try:
                a.set_border(width=float(width))
            except Exception:
                pass
        if opacity is not None:
            a.set_opacity(float(opacity))
        if content is not None:
            a.set_info(content=content)
        a.update()


# --------------------------------------------------------------------------- formlar
def _field_dict(f: forms_core.FieldInfo) -> dict:
    v = f.value
    if not isinstance(v, (str, int, float, bool)) and v is not None:
        v = list(v) if isinstance(v, (list, tuple)) else str(v)
    return {"xref": f.xref, "kind": f.kind, "name": f.name, "rect": [f.rect.x0, f.rect.y0, f.rect.x1, f.rect.y1],
            "value": v, "choices": [c if isinstance(c, str) else (list(c) if isinstance(c, (list, tuple)) else str(c))
                                    for c in f.choices],
            "read_only": f.read_only, "multiline": f.multiline, "editable_combo": f.editable_combo,
            "is_on": f.is_on, "maxlen": f.maxlen, "password": bool(f.flags & forms_core._PASSWORD)}


@api
def fields(pno: int) -> list:
    return _cached("fields", pno, lambda page: [_field_dict(f) for f in forms_core.fields_on(page)])


def _auto_font_size(w, text: str) -> float:
    """Otomatik boyutlu alan için yazı boyutu (alanın yüksekliğine ve metnin genişliğine göre)."""
    r = w.rect
    if int(w.field_flags or 0) & forms_core._MULTILINE:
        return 11.0
    size = min(r.height * 0.62, 14.0)
    try:
        width = fitz.Font("helv").text_length(text, fontsize=1)
        if width > 0:
            size = min(size, (r.width - 4) / width)
    except Exception:
        pass
    return round(max(4.0, size), 1)


_TM = re.compile(r"([-\d.]+) 0 0 ([-\d.]+) ([-\d.]+) ([-\d.]+) Tm")
_FLIP = re.compile(r"1 0 0 -1 -?0 ([\d.]+) cm")
_CLIP = re.compile(r"q\n([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) re\nW n")


def _fix_fallback_ap(doc, w) -> None:
    """PyMuPDF 1.28.2'de yedek yazı tipiyle (Latin-1 dışı metin) üretilen tek satırlık alan görünümünde metin
    alanın altına kayıyor. Görünüm akışında yalnızca taban çizgisi ortalanır ve kırpma alanı alana eşitlenir."""
    if int(w.field_flags or 0) & forms_core._MULTILINE:
        return
    ap = doc.xref_get_key(w.xref, "AP/N")
    if ap[0] != "xref":
        return
    x = int(ap[1].split()[0])
    src = doc.xref_stream(x).decode("latin-1")
    tms = _TM.findall(src)
    flip = _FLIP.search(src)
    if len(tms) != 1 or not flip:
        return
    hgt = float(flip.group(1))
    size = float(w.text_fontsize or 11)
    base = max(1.0, (hgt - 0.7 * size) / 2)          # taban çizgisi (alttan)
    a, d, tx, ty = tms[0]
    out = src.replace(f"{a} 0 0 {d} {tx} {ty} Tm", f"{a} 0 0 {d} {tx} {hgt - base:.2f} Tm", 1)
    out = _CLIP.sub(lambda m: f"q\n{m.group(1)} 1 {m.group(3)} {max(1.0, hgt - 2):.2f} re\nW n", out, count=1)
    if out != src:
        doc.update_stream(x, out.encode("latin-1"))


@api
def field_set(pno: int, xref: int, value) -> None:
    pd = _pd()
    if isinstance(value, str) and any(ord(c) > 0xFF for c in value):
        # PyMuPDF 1.28.2 (tarayıcı derlemesi) otomatik boyutlu alanda Latin-1 dışı metni (ğ, ş, İ…) 0 punto
        # yazıyor ve metin görünmüyor (masaüstündeki 1.28.6'da düzeltilmiş). Bu durumda boyut açıkça verilir.
        with pd.edit("Form doldurma", pages=[pno], perm=forms_core.PERM, what="form doldurma") as doc:
            page = doc[pno]
            w = forms_core._widget(page, xref)
            if w is None:
                raise UserError("Form alanı bulunamadı.")
            if w.field_type in (forms_core.TEXT, forms_core.COMBO, forms_core.LISTBOX) and not (w.text_fontsize or 0):
                w.text_fontsize = _auto_font_size(w, value)
            w.field_value = value
            w.update()
            _fix_fallback_ap(doc, w)
    else:
        forms_core.set_value(pd, pno, xref, value)
    # aynı adlı alanlar başka sayfalarda da olabilir: tüm form sayfaları yeniden çizilsin
    for p in range(pd.page_count):
        if p != pno and pd.doc[p].first_widget is not None:
            pd.page_ids[p] = new_page_id()


@api
def form_reset() -> None:
    pd = _pd()
    if not pd.doc.is_form_pdf:
        raise UserError("Bu belgede form alanı yok.")
    forms_core.reset_all(pd)


@api
def form_flatten() -> None:
    forms_core.flatten(_pd(), True)


# --------------------------------------------------------------------------- resimler ve nesneler
def _obj_dict(k: int, o: objects_core.PageObject) -> dict:
    r = o.rect
    return {"i": k, "kind": o.kind, "index": o.index, "name": o.name, "label": o.label,
            "rect": [r.x0, r.y0, r.x1, r.y1], "quad": [[p.x, p.y] for p in (o.quad.ul, o.quad.ur, o.quad.lr, o.quad.ll)],
            "px": list(o.pixel_size)}


def _objects(pno: int) -> list:
    return _cached("objects", pno, objects_core.list_objects)


@api
def objects(pno: int) -> list:
    return [_obj_dict(k, o) for k, o in enumerate(_objects(pno))]


def _find_obj(pno: int, index: int, name: str) -> objects_core.PageObject:
    for o in _objects(pno):
        if o.index == index and o.name == name:
            return o
    raise objects_core.ObjectError("Sayfa içeriği değişmiş; nesneyi yeniden seçin.")


@api
def object_transform(pno: int, index: int, name: str, rect) -> dict | None:
    pd = _pd()
    obj = _find_obj(pno, index, name)
    target = fitz.Rect(rect)
    with pd.edit("Nesne taşıma", pages=[pno]) as doc:
        objects_core.transform_object(doc, pno, obj, target)
    return _reselect(pno, target)


def _reselect(pno: int, rect: fitz.Rect) -> dict | None:
    best, bestd = None, None
    for k, o in enumerate(_objects(pno)):
        r = o.rect
        d = abs(r.x0 - rect.x0) + abs(r.y0 - rect.y0) + abs(r.x1 - rect.x1) + abs(r.y1 - rect.y1)
        if bestd is None or d < bestd:
            best, bestd = _obj_dict(k, o), d
    return best


@api
def object_delete(pno: int, index: int, name: str) -> None:
    pd = _pd()
    obj = _find_obj(pno, index, name)
    with pd.edit("Nesne silme", pages=[pno]) as doc:
        objects_core.delete_object(doc, pno, obj)


@api
def object_image(pno: int, index: int, name: str) -> dict:
    pd = _pd()
    obj = _find_obj(pno, index, name)
    page = pd.doc[pno]
    if obj.kind == "inline":
        pix = page.get_pixmap(clip=obj.rect * page.rotation_matrix, dpi=200)
        return {"data": pix.tobytes("png"), "ext": "png"}
    data, ext = objects_core.image_bytes(pd.doc, page, obj)
    return {"data": data, "ext": ext}


@api
def image_info(data) -> dict:
    w, h = objects_core.image_size(bytes(data))
    return {"w": w, "h": h}


@api
def image_insert(pno: int, rect, data, label: str = "Resim") -> dict | None:
    pd = _pd()
    r = fitz.Rect(rect)
    with pd.edit(f"{label} ekleme", pages=[pno]) as doc:
        objects_core.insert_image(doc, pno, r, bytes(data), keep_ratio=True)
    objs = _objects(pno)
    return _obj_dict(len(objs) - 1, objs[-1]) if objs else None


# --------------------------------------------------------------------------- metin düzenleme
def _page_struct(pno: int) -> te.PageText:
    return _cached("ptext", pno, te.PageText)


def _click_index(lines: list, offsets: list[int], pt: fitz.Point) -> int:
    """Masaüstü EditTextTool._click_index ile aynı."""
    best_k, best_d = 0, None
    for k, ln in enumerate(lines):
        r = ln.bbox
        dy = 0.0 if r.y0 <= pt.y <= r.y1 else min(abs(pt.y - r.y0), abs(pt.y - r.y1))
        if best_d is None or dy < best_d:
            best_k, best_d = k, dy
    ln = lines[best_k]
    chars = list(ln.chars)
    if len(lines) > 1:
        while chars and chars[0].c.isspace():
            chars.pop(0)
    while chars and chars[-1].c.isspace():
        chars.pop()
    d = ln.dir
    u = pt.x * d[0] + pt.y * d[1]
    idx = len(chars)
    for i, c in enumerate(chars):
        cu = (c.bbox.x0 + c.bbox.x1) / 2 * d[0] + (c.bbox.y0 + c.bbox.y1) / 2 * d[1]
        if u < cu:
            idx = i
            break
    return (offsets[best_k] if best_k < len(offsets) else 0) + idx


def _style_dict(st: te.TStyle) -> dict:
    b, i = te.base_bold_italic(st)
    return {"family": te.base_family(st), "size": st.size, "color": st.color, "bold": b, "italic": i,
            "font": fonts_core.strip_subset(st.font), "scanned": st.render_mode == 3}


@api
def edit_begin(pno: int, point, mode: str = "paragraph") -> dict:
    pd = _pd()
    if not pd.allowed(fitz.PDF_PERM_MODIFY):
        raise UserError("Bu belgede içerik düzenleme kısıtlanmış. Menüdeki 'Kısıtlamaları kaldır' ile sahip "
                        "parolasını girerek kilidi açabilirsiniz.")
    pt = _page_struct(pno)
    p = fitz.Point(point)
    ln = pt.line_at(p)
    if ln is None:
        if _chars(pno).empty:
            raise UserError("Bu sayfada metin yok; taranmış bir sayfa olabilir. Önce 'Dönüştür > Metin tanıma (OCR)' "
                            "uygulayın, sonra satırları düzenleyebilirsiniz. Yeni metin için 'Metin ekle'yi kullanın.")
        return {"none": True}
    if mode == "paragraph" and ln.horizontal and not te.is_scanned_line(pt, ln):
        lines = pt.paragraph_of(ln)
    else:
        lines = [ln]
    lines = sorted(lines, key=lambda x: (x.baseline_point.y, x.bbox.x0))
    text, sis, offsets = te.unit_text(lines)
    if not text.strip():
        return {"none": True}
    box = fitz.Rect(lines[0].bbox)
    for x in lines[1:]:
        box |= x.bbox
    token = next(_tokens)
    S.units[token] = (pno, pd.page_ids[pno], lines, pt)
    used = sorted(set(sis))
    main = pt.main_style([c for x in lines for c in x.chars])
    return {"token": token, "text": text, "sis": sis, "styles": {str(si): _style_dict(pt.styles[si]) for si in used},
            "main": _style_dict(main), "box": [box.x0, box.y0, box.x1, box.y1],
            "lines": [[x.bbox.x0, x.bbox.y0, x.bbox.x1, x.bbox.y1] for x in lines], "wrap": len(lines) > 1,
            "cursor": _click_index(lines, offsets, p), "scanned": te.is_scanned_line(pt, lines[0])}


def _charfmt(f: dict) -> te.CharFmt:
    def opt(k, conv):
        v = f.get(k)
        return None if v is None else conv(v)
    return te.CharFmt(int(f["si"]), opt("family", str), opt("size", float), opt("color", int), opt("bold", bool),
                      opt("italic", bool))


@api
def edit_commit(token: int, runs: list) -> dict:
    pd = _pd()
    unit = S.units.pop(token, None)
    if unit is None:
        raise UserError("Düzenleme süresi doldu; metne yeniden dokunun.")
    pno, pid, lines, pt = unit
    if pno >= pd.page_count or pd.page_ids[pno] != pid:
        raise UserError("Sayfa bu arada değişti; metne yeniden dokunun.")
    rr = [(str(t), _charfmt(f)) for t, f in runs]
    if te.runs_unchanged(lines, rr):
        return {"changed": False}
    with pd.edit("Metin düzenleme", pages=[pno]) as doc:
        te.edit_rich(doc, pno, pt, lines, rr)
    return {"changed": True}


@api
def edit_cancel(token: int) -> None:
    if S is not None:
        S.units.pop(token, None)


@api
def text_insert(pno: int, point, text: str, family: str = "Arial", size: float = 12.0, color=(0, 0, 0),
                bold: bool = False, italic: bool = False) -> None:
    if not text.strip():
        return
    reg = fonts_core.registry()
    face = reg.face_for(family, bold, italic) or reg.default_face("sans", bold, italic)
    if face is None:
        raise UserError("Uygun yazı tipi bulunamadı.")
    pd = _pd()
    with pd.edit("Metin ekleme", pages=[pno]) as doc:
        te.insert_text(doc, pno, fitz.Point(point), text, face, float(size), _rgb(color))


# --------------------------------------------------------------------------- bul ve değiştir
@api
def replace_one(pno: int, rect, needle: str, repl: str, case: bool = False, whole: bool = False) -> None:
    pd = _pd()
    rx = textsel.search_pattern(needle, case, whole)
    if rx is None:
        return
    r = fitz.Rect(rect)
    with pd.edit("Değiştir", pages=[pno]) as doc:
        h = replace_core.hit_at(doc[pno], pno, rx, case, r)
        if h is None:
            raise te.TextEditError("Bu sonuç değiştirilemiyor.")
        replace_core.replace_hits(doc, pno, [h], repl, strict=True)


@api
def replace_all_begin() -> None:
    pd = _pd()
    if S.tx is not None:
        _tx_end(False)
    S.tx = _Tx(pd, "Tümünü değiştir", fitz.PDF_PERM_MODIFY, "düzenleme")
    S.tx.stats = [0, 0]


@api
def replace_all_pages(start: int, count: int, needle: str, repl: str, case: bool = False, whole: bool = False) -> dict:
    tx = S.tx
    if tx is None:
        raise UserError("İşlem başlatılmadı.")
    pd = _pd()
    rx = textsel.search_pattern(needle, case, whole)
    found = 0
    for p in range(start, min(pd.page_count, start + count)):
        hits = replace_core.find_hits(pd.doc[p], p, rx, case)
        if not hits:
            continue
        found += len(hits)
        d, f = replace_core.replace_hits(pd.doc, p, hits, repl)
        if d:
            tx.pages.add(p)
        tx.stats[0] += d
        tx.stats[1] += f
    return {"found": found, "done": tx.stats[0], "failed": tx.stats[1]}


@api
def tx_end(commit: bool) -> dict:
    tx = S.tx if S else None
    stats = getattr(tx, "stats", None) if tx else None
    _tx_end(bool(commit))
    return {"stats": stats}


# --------------------------------------------------------------------------- sayfalar
@api
def pages_rotate(pages: list, delta: int) -> None:
    pageops.rotate_pages(_pd(), [int(p) for p in pages], int(delta))


@api
def pages_delete(pages: list) -> None:
    pd = _pd()
    if len(set(pages)) >= pd.page_count:
        raise UserError("Belgedeki tüm sayfalar silinemez; en az bir sayfa kalmalı.")
    pageops.delete_pages(pd, [int(p) for p in pages])


@api
def pages_move(pages: list, before: int) -> list:
    return pageops.move_pages(_pd(), [int(p) for p in pages], int(before))


@api
def pages_reorder(order: list) -> None:
    pageops.reorder_pages(_pd(), [int(p) for p in order])


@api
def pages_insert_blank(at: int, width: float = 0, height: float = 0) -> None:
    pd = _pd()
    if not width or not height:
        ref = pd.doc[max(0, min(at, pd.page_count) - 1)].rect if pd.page_count else fitz.Rect(0, 0, 595.28, 841.89)
        width, height = ref.width, ref.height
    pageops.insert_blank(pd, int(at), float(width), float(height))


@api
def pages_duplicate(pages: list) -> None:
    pageops.duplicate_pages(_pd(), [int(p) for p in pages])


def _source_doc(data, name: str, password: str | None) -> fitz.Document:
    ext = os.path.splitext(name or "")[1].lower()
    if ext and ext != ".pdf":
        p = os.path.join(paths.temp_dir(), "src" + ext)
        with open(p, "wb") as f:
            f.write(bytes(data))
        try:
            src = fitz.open(p)
            pdf = src.convert_to_pdf()
            src.close()
        except Exception as e:
            raise DocumentError(f"'{name}' açılamadı: {e}") from e
        finally:
            _rm(p)
        return fitz.open("pdf", pdf)
    doc, level = _open_pdf_bytes(data, password)
    if doc is None:
        raise DocumentError(f"'{name}' parola korumalı.")
    return doc


@api
def pages_insert_file(data, name: str, at: int, ranges=None, password: str | None = None) -> int:
    pd = _pd()
    src = _source_doc(data, name, password)
    added = 0
    pos = int(at)
    for a, b in (ranges or [[0, src.page_count - 1]]):
        n = pageops.insert_document(pd, src, pos, int(a), int(b))
        pos += n
        added += n
    return added


@api
def pages_extract(pages: list) -> bytes:
    return pageops.extract_pages(_pd(), [int(p) for p in pages])


@api
def pages_split(groups: list, base: str) -> list:
    pd = _pd()
    out = []
    width = len(str(len(groups)))
    for k, pages in enumerate(groups, 1):
        if not pages:
            continue
        a, b = pages[0] + 1, pages[-1] + 1
        suffix = f"s{a}" if a == b else f"s{a}-{b}"
        out.append({"name": f"{base}_{k:0{width}d}_{suffix}.pdf", "data": pageops.extract_pages(pd, [int(p) for p in pages])})
        progress(k, len(groups), "Dosyalar hazırlanıyor")
    return out


@api
def parse_ranges(text: str, page_count: int | None = None) -> list:
    n = page_count if page_count is not None else _pd().page_count
    try:
        return [list(r) for r in pageops.parse_ranges(text, n)]
    except ValueError as e:
        raise UserError(str(e)) from e


@api
def merge(items: list, name: str = "Birleştirilmiş.pdf") -> dict:
    """items: [{"data", "name", "password"}] — sırayla birleştirip yeni belge olarak açar."""
    global S
    tmp = paths.temp_dir()
    files, passwords = [], {}
    for k, it in enumerate(items):
        ext = os.path.splitext(it.get("name") or "")[1].lower() or ".pdf"
        p = os.path.join(tmp, f"merge_{k}{ext}")
        with open(p, "wb") as f:
            f.write(bytes(it["data"]))
        files.append(p)
        if it.get("password"):
            passwords[p] = it["password"]
        progress(k, len(items), "Dosyalar okunuyor")
    try:
        data = pageops.merge_files(files, passwords)
    finally:
        for p in files:
            _rm(p)
    pd = PdfDocument.new_from_bytes(data, name)
    close()
    S = Session(pd)
    return {"name": name, "page_count": pd.page_count, **_doc_flags(pd)}


@api
def crop(pages: list, rect) -> None:
    pageops.crop_pages(_pd(), [int(p) for p in pages], fitz.Rect(rect))


@api
def crop_reset(pages: list | None = None) -> None:
    pd = _pd()
    pageops.reset_crop(pd, [int(p) for p in pages] if pages else list(range(pd.page_count)))


@api
def page_numbers(pages: list, template: str, position: str, family: str | None = None, size: float = 10,
                 color=(0, 0, 0), margin: float = 28, start: int = 1) -> None:
    face = fonts_core.registry().face_for(family) if family else None
    stamps.add_page_numbers(_pd(), [int(p) for p in pages], template, position, face, float(size), _rgb(color),
                            float(margin), int(start))


@api
def watermark(pages: list, text: str, family: str | None = None, size: float = 60, color=(0.8, 0.1, 0.1),
              opacity: float = 0.25, angle: float = 45, under: bool = False, bold: bool = False) -> None:
    reg = fonts_core.registry()
    face = reg.face_for(family, bold=bold) if family else None
    stamps.add_watermark(_pd(), [int(p) for p in pages], text, face, float(size), _rgb(color), float(opacity),
                         float(angle), bool(under))


# --------------------------------------------------------------------------- karartma
@api
def redact_mark(pno: int, rect, fill=(0.0, 0.0, 0.0)) -> None:
    pd = _pd()
    r = fitz.Rect(rect).normalize()
    with pd.edit("Karartma işaretleme", pages=[pno]) as doc:
        page = doc[pno]
        annot = page.add_redact_annot(r, fill=_rgb(fill), cross_out=True)
        annot.set_info(title=annots_core.author())
        annot.update()


@api
def redact_find(text: str) -> dict:
    pd = _pd()
    found = {}
    for i in range(pd.page_count):
        hits = _chars(i).search(text.strip())
        if hits:
            found[i] = len(hits)
        if i % 10 == 9:
            progress(i + 1, pd.page_count, "Aranıyor")
    return {"pages": len(found), "total": sum(found.values())}


@api
def redact_mark_text(text: str, fill=(0.0, 0.0, 0.0)) -> int:
    pd = _pd()
    found = {}
    for i in range(pd.page_count):
        hits = _chars(i).search(text.strip())
        if hits:
            found[i] = hits
    total = 0
    with pd.edit("Karartma işaretleme", pages=list(found)) as doc:
        for i, hits in found.items():
            page = doc[i]
            for rects in hits:
                for r in rects:
                    a = page.add_redact_annot(r, fill=_rgb(fill))
                    a.set_info(title=annots_core.author())
                    a.update()
                    total += 1
    return total


@api
def redact_pages() -> list:
    pd = _pd()
    return [i for i in range(pd.page_count) if any(a.type[0] == fitz.PDF_ANNOT_REDACT for a in pd.doc[i].annots())]


@api
def redact_apply() -> int:
    pd = _pd()
    pages = redact_pages()
    if not pages:
        raise UserError("Uygulanacak karartma işareti yok. Önce 'Karartma' aracıyla alan işaretleyin.")
    with pd.edit("Karartmaları uygulama", pages=pages) as doc:
        for i in pages:
            doc[i].apply_redactions(images=fitz.PDF_REDACT_IMAGE_PIXELS, graphics=1, text=fitz.PDF_REDACT_TEXT_REMOVE)
    return len(pages)


# --------------------------------------------------------------------------- dönüştürme (süreç içi)
@api
def to_text() -> str:
    pd = _pd()
    if not pd.allowed(fitz.PDF_PERM_COPY):
        raise UserError("Bu belgede metin kopyalama kısıtlanmış.")
    return convert_core.pdf_to_text(pd.doc)


@api
def text_checks() -> dict:
    doc = _pd().doc
    return {"has_text": convert_core.has_text(doc), "has_visible_text": convert_core.has_visible_text(doc),
            "textless": convert_core.is_textless(doc)}


# --------------------------------------------------------------------------- OCR (tanıma JS tarafında)
@api
def ocr_begin() -> None:
    pd = _pd()
    if S.tx is not None:
        _tx_end(False)
    S.tx = _Tx(pd, "Metin tanıma (OCR)", fitz.PDF_PERM_MODIFY, "değişiklik")
    S.tx.stats = [0, 0]


@api
def ocr_page_image(pno: int, dpi: int = 300, skip_text: bool = True) -> dict:
    pd = _pd()
    page = pd.doc[pno]
    if skip_text and len(page.get_text("text").strip()) >= 25:
        return {"skip": True}
    # çok büyük sayfalarda bellek için çözünürlük sınırlanır (~ 24 MP)
    r = page.rect
    z = dpi / 72
    if r.width * r.height * z * z > 24e6:
        z = math.sqrt(24e6 / (r.width * r.height))
    pix = page.get_pixmap(matrix=fitz.Matrix(z, z), alpha=False)
    if pix.n != 3:
        pix = fitz.Pixmap(fitz.csRGB, pix)
    return {"png": pix.tobytes("png"), "scale": z}


@api
def ocr_apply_page(pno: int, scale: float, lines: list) -> int:
    """Tesseract sonucundan görünmez metin katmanı yazar.

    lines: [{"bbox": [x0,y0,x1,y1], "baseline": [x0,y0,x1,y1] | None,
             "words": [{"text": str, "bbox": [x0,y0,x1,y1]}]}] (resim pikselleri)"""
    tx = S.tx
    if tx is None:
        raise UserError("İşlem başlatılmadı.")
    pd = _pd()
    page = pd.doc[pno]
    reg = fonts_core.registry()
    face = reg.default_face("sans")
    if face is None:
        raise UserError("Yazı tipi bulunamadı.")
    font = reg.fitz_font(face)
    derot = page.derotation_matrix
    d = te.text_direction_for_page(page)
    w = ContentTextWriter(page)
    n = 0
    for ln in lines:
        words = [x for x in ln.get("words", []) if (x.get("text") or "").strip()]
        if not words:
            continue
        lb = ln["bbox"]
        height = (lb[3] - lb[1]) / scale
        size = max(3.0, min(height / 1.15, 200.0))
        bl = ln.get("baseline")
        for k, wd in enumerate(words):
            text = unicodedata.normalize("NFC", wd["text"].strip())
            text = fonts_core.normalize_for_writing(text)
            if not text:
                continue
            missing = [c for c in text if not font.has_glyph(ord(c))]
            if missing:
                text = "".join("?" if c in missing else c for c in text)
            x0, y0, x1, y1 = [v / scale for v in wd["bbox"]]
            if bl:
                bx0, by0, bx1, by1 = [v / scale for v in bl]
                t = 0.0 if abs(bx1 - bx0) < 1e-6 else (x0 - bx0) / (bx1 - bx0)
                base_y = by0 + t * (by1 - by0)
            else:
                base_y = y1 - 0.2 * size
            if k + 1 < len(words):
                nxt = words[k + 1]["bbox"][0] / scale
                text_w = text + " "
                target = max(nxt - x0, x1 - x0)
            else:
                text_w = text
                target = x1 - x0
            nat = font.text_length(text_w, fontsize=size)
            hs = max(0.2, min(target / nat, 5.0)) if nat > 0 else 1.0
            pos = fitz.Point(x0, base_y) * derot
            w.add(pos, text_w, font, size, (0, 0, 0), direction=d, hscale=hs, render_mode=3)
            n += 1
    if n:
        w.commit()
        tx.pages.add(pno)
        tx.stats[0] += 1
    return n


# --------------------------------------------------------------------------- yardımcılar
@api
def page_words(pno: int) -> list:
    """Sayfadaki kelimeler (karşılaştırma ve tanılama için)."""
    return [list(w[:5]) for w in _pd().doc[pno].get_text("words")]


@api
def ping() -> str:
    return "ok"
