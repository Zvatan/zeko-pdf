"""Telefon sürümü derleme yardımcıları (masaüstü geliştirme ortamındaki Python 3.13 ile çalışır).

Komutlar:
  pyzip <proje> <çıktı.zip>          Python kodunu (masaüstü çekirdeği + uyumluluk katmanı) paketler
  wheel <girdi.whl> <çıktı.whl>       PyMuPDF paketini küçültür ve önceden derler
  fontindex <font_klasörü> <json>     Yazı tipi dizinini üretir (açılışta fontTools taraması yapılmasın)
  icons <logo.png> <klasör>           Ana ekran ikonları ve açılış görselleri
"""
from __future__ import annotations

import importlib.util
import io
import json
import os
import py_compile
import sys
import tempfile
import zipfile

PYC = py_compile.PycInvalidationMode.UNCHECKED_HASH


def _compile(src: str, name: str) -> bytes:
    """Kaynak koddan .pyc baytları (kaynak tarihine bakılmaz; Pyodide açılışta yeniden derlemez)."""
    with tempfile.TemporaryDirectory() as d:
        sp = os.path.join(d, "m.py")
        with open(sp, "w", encoding="utf-8") as f:
            f.write(src)
        out = os.path.join(d, "m.pyc")
        py_compile.compile(sp, cfile=out, dfile=name, doraise=True, invalidation_mode=PYC)
        with open(out, "rb") as f:
            return f.read()


def _add_py(z: zipfile.ZipFile, arc: str, src: str) -> None:
    z.writestr(arc, src)
    tag = sys.implementation.cache_tag
    d, base = os.path.split(arc)
    z.writestr(f"{d}/__pycache__/{base[:-3]}.{tag}.pyc" if d else f"__pycache__/{base[:-3]}.{tag}.pyc",
               _compile(src, arc))


def pyzip(project: str, out: str) -> None:
    mob = os.path.join(project, "mobil", "py")
    files: list[tuple[str, str]] = [
        (os.path.join(project, "zekopdf", "__init__.py"), "zekopdf/__init__.py"),
        (os.path.join(project, "zekopdf", "worker.py"), "zekopdf/worker.py"),
        (os.path.join(mob, "zekopdf_paths.py"), "zekopdf/paths.py"),
        (os.path.join(mob, "pikepdf.py"), "pikepdf.py"),
    ]
    core = os.path.join(project, "zekopdf", "core")
    for f in sorted(os.listdir(core)):
        if f.endswith(".py"):
            files.append((os.path.join(core, f), f"zekopdf/core/{f}"))
    for sub in ("PySide6", "zeko_mobile"):
        for f in sorted(os.listdir(os.path.join(mob, sub))):
            if f.endswith(".py"):
                files.append((os.path.join(mob, sub, f), f"{sub}/{f}"))
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for src, arc in files:
            with open(src, encoding="utf-8") as f:
                _add_py(z, arc, f.read())
    print(f"pyzip: {len(files)} modül -> {out} ({os.path.getsize(out) // 1024} KB)")


def wheel(src: str, out: str) -> None:
    """PyMuPDF tekerleğinden başlık dosyalarını çıkarır, .py dosyalarını önceden derler."""
    zin = zipfile.ZipFile(src)
    record_name = next(n for n in zin.namelist() if n.endswith(".dist-info/RECORD"))
    kept = []
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for info in zin.infolist():
            n = info.filename
            if "/mupdf-devel/" in n or n == record_name or n.startswith("pymupdf/__main__"):
                continue
            data = zin.read(n)
            if n.endswith(".py"):
                _add_py(z, n, data.decode("utf-8"))
                kept.append(n)
            else:
                z.writestr(info, data)
                kept.append(n)
        z.writestr(record_name, "".join(f"{n},,\n" for n in kept) + f"{record_name},,\n")
    print(f"wheel: {os.path.getsize(src) // 1024} KB -> {os.path.getsize(out) // 1024} KB")


def fontindex(font_dir: str, out: str) -> None:
    sys.path.insert(0, os.environ["ZEKO_PROJECT"])
    from zekopdf.core import fonts

    idx = {}
    for f in sorted(os.listdir(font_dir)):
        if f.lower().endswith((".ttf", ".otf", ".ttc")):
            faces = fonts._scan_file(os.path.join(font_dir, f))
            for fc in faces:
                fc.pop("path", None)
            idx[f] = faces
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(idx, fh, ensure_ascii=False)
    print(f"fontindex: {len(idx)} dosya")


def icons(logo: str, out_dir: str) -> None:
    from PIL import Image

    os.makedirs(out_dir, exist_ok=True)
    src = Image.open(logo).convert("RGBA")
    # kenardaki yarı saydam lekeler hariç logonun opak sınırları
    bbox = src.getchannel("A").point(lambda v: 255 if v > 128 else 0).getbbox()
    if bbox:
        src = src.crop(bbox)

    def square(size: int, pad: float, bg) -> Image.Image:
        im = Image.new("RGBA", (size, size), bg)
        inner = int(size * (1 - 2 * pad))
        lg = src.copy()
        lg.thumbnail((inner, inner), Image.LANCZOS)
        im.alpha_composite(lg, ((size - lg.width) // 2, (size - lg.height) // 2))
        return im

    def full_bleed(size: int) -> Image.Image:
        """Kenarlara kadar kırmızı ikon (iOS köşeleri kendisi yuvarlar). Zemin logonun çapraz eğimiyle aynı."""
        a, b = (233, 12, 16), (129, 1, 12)
        im = Image.new("RGBA", (size, size))
        px = im.load()
        for y in range(size):
            for x in range(size):
                t = (x + y) / (2 * (size - 1))
                px[x, y] = tuple(int(a[k] + (b[k] - a[k]) * t) for k in range(3)) + (255,)
        big = int(size * 1.08)
        lg = src.resize((big, big), Image.LANCZOS)
        off = (size - big) // 2
        im.alpha_composite(lg, (off, off)) if off >= 0 else im.paste(lg, (off, off), lg)
        return im

    full_bleed(180).convert("RGB").save(os.path.join(out_dir, "apple-touch-icon.png"))
    square(192, 0.04, (0, 0, 0, 0)).save(os.path.join(out_dir, "icon-192.png"))
    square(512, 0.04, (0, 0, 0, 0)).save(os.path.join(out_dir, "icon-512.png"))
    full_bleed(512).save(os.path.join(out_dir, "icon-maskable-512.png"))
    square(64, 0.04, (0, 0, 0, 0)).save(os.path.join(out_dir, "favicon.png"))
    square(256, 0.0, (0, 0, 0, 0)).save(os.path.join(out_dir, "logo.png"))
    # açılış görselleri (iPhone 13 ve sonrası, dikey): (css genişlik, css yükseklik, ölçek)
    devices = [(375, 812, 3), (390, 844, 3), (393, 852, 3), (402, 874, 3), (414, 896, 3), (420, 912, 3),
               (428, 926, 3), (430, 932, 3), (440, 956, 3)]
    for w, h, sc in devices:
        for theme, bg in (("light", (255, 255, 255)), ("dark", (16, 17, 20))):
            im = Image.new("RGB", (w * sc, h * sc), bg)
            lg = src.copy()
            lg.thumbnail((int(w * sc * 0.26), int(w * sc * 0.26)), Image.LANCZOS)
            im.paste(lg, ((im.width - lg.width) // 2, int(im.height * 0.42) - lg.height // 2), lg)
            im.save(os.path.join(out_dir, f"splash-{w}x{h}-{theme}.png"), optimize=True)
    print("icons: tamam")


if __name__ == "__main__":
    cmd, *args = sys.argv[1:]
    {"pyzip": pyzip, "wheel": wheel, "fontindex": fontindex, "icons": icons}[cmd](*args)
