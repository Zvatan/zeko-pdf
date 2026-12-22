"""Uzun işler: ayrı bir Web Worker'da (ayrı Pyodide) çalışır; iptal edilince işçi kapatılır.

Masaüstünde worker.py'nin ayrı süreçte yaptığı işlerin aynısı: girdi bellek içi dosya sistemine
yazılır, masaüstü görev işlevi çalıştırılır, çıktı bayt olarak döndürülür."""
from __future__ import annotations

import os
import traceback

import pymupdf as fitz

import zeko_mobile  # noqa: F401  (yazı tipi klasörü ayarı)
from zekopdf import paths
from zekopdf import worker as worker_core

PROGRESS = None


def _progress_line(kind: str, payload: str) -> None:
    if kind == "PROGRESS" and PROGRESS is not None:
        parts = payload.split(" ", 2)
        try:
            PROGRESS(int(parts[0]), int(parts[1]), parts[2] if len(parts) > 2 else "")
        except (ValueError, IndexError):
            pass


worker_core._emit = _progress_line


def _write(name: str, data) -> str:
    p = os.path.join(paths.temp_dir(), name)
    with open(p, "wb") as f:
        f.write(bytes(data))
    return p


def _read(p: str) -> bytes:
    with open(p, "rb") as f:
        return f.read()


def _cleanup(*ps: str) -> None:
    for p in ps:
        try:
            os.remove(p)
        except OSError:
            pass


def compress(data, password=None, preset: str = "orta") -> dict:
    src = _write("in.pdf", data)
    out = os.path.join(paths.temp_dir(), "out.pdf")
    try:
        r = worker_core.task_compress({"input": src, "output": out, "password": password, "preset": preset})
        return {"before": r["before"], "after": r["after"], "data": _read(out)}
    finally:
        _cleanup(src, out)


def pdf2xlsx(data, password=None) -> dict:
    src = _write("in.pdf", data)
    out = os.path.join(paths.temp_dir(), "out.xlsx")
    try:
        r = worker_core.task_pdf2xlsx({"input": src, "output": out, "password": password})
        return {**r, "data": _read(out)}
    finally:
        _cleanup(src, out)


def pdf2docx(data, password=None) -> dict:
    src = _write("in.pdf", data)
    out = os.path.join(paths.temp_dir(), "out.docx")
    try:
        worker_core.task_pdf2docx({"input": src, "output": out, "password": password})
        return {"data": _read(out)}
    finally:
        _cleanup(src, out)


def pdf2images(data, password=None, pages=None, dpi: int = 150, fmt: str = "jpg", quality: int = 90,
               base: str = "sayfa") -> dict:
    src = _write("in.pdf", data)
    out_dir = os.path.join(paths.temp_dir(), "images")
    try:
        r = worker_core.task_pdf2images({"input": src, "password": password, "pages": pages, "dpi": dpi, "fmt": fmt,
                                         "quality": quality, "out_dir": out_dir, "base": base})
        files = []
        for p in r["files"]:
            files.append({"name": os.path.basename(p), "data": _read(p)})
            _cleanup(p)
        return {"files": files}
    finally:
        _cleanup(src)


def compare(old: dict, new: dict) -> dict:
    """old/new: {"data", "password", "name"}. Sonuç + renkli Excel dosyası."""
    from zekopdf.core import compare as compare_core
    from zekopdf.core import convert as convert_core

    docs = []
    for item in (old, new):
        doc = fitz.open(stream=bytes(item["data"]), filetype="pdf")
        if doc.needs_pass and not doc.authenticate(item.get("password") or ""):
            raise RuntimeError(f"'{item.get('name', 'PDF')}' parola korumalı.")
        if convert_core.is_textless(doc):
            raise RuntimeError(f"'{item.get('name', 'PDF')}' belgesinde okunabilir metin yok: taranmış bir belge ya da "
                               "yazılar çizim olarak kaydedilmiş. Önce bu belgeyi açıp 'Dönüştür > Metin tanıma (OCR)' "
                               "uygulayın, sonra yeniden karşılaştırın.")
        docs.append(doc)

    def prog(done, total):
        if PROGRESS is not None:
            PROGRESS(done, total, "Karşılaştırılıyor")

    try:
        res = compare_core.compare(docs[0], docs[1], prog)
    except compare_core.NoText:
        raise RuntimeError("Belgelerde karşılaştırılacak metin bulunamadı.")
    out = os.path.join(paths.temp_dir(), "compare.xlsx")
    compare_core.write_xlsx(out, res)
    xlsx = _read(out)
    _cleanup(out)
    return {"mode": res.mode, "header": res.header, "old_rows": res.old_rows, "new_rows": res.new_rows,
            "counts": res.counts(),
            "diffs": [{"kind": d.kind, "old": d.old, "new": d.new, "old_page": d.old_page, "new_page": d.new_page,
                       "cols": list(d.cols)} for d in res.diffs],
            "xlsx": xlsx}


JOBS = {"compress": compress, "pdf2xlsx": pdf2xlsx, "pdf2docx": pdf2docx, "pdf2images": pdf2images,
        "compare": compare}


def run(job: str, args: dict) -> dict:
    fn = JOBS.get(job)
    if fn is None:
        return {"ok": False, "error": f"Bilinmeyen iş: {job}"}
    try:
        return {"ok": True, "result": fn(**(args or {}))}
    except MemoryError:
        return {"ok": False, "error": "Telefonun belleği bu işlem için yetmedi."}
    except Exception as e:
        return {"ok": False, "error": str(e) or e.__class__.__name__, "trace": traceback.format_exc()}
