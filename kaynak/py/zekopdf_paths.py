"""Tarayıcı sürümünde zekopdf/paths.py'nin yerine geçer (derlemede o ada kopyalanır).

Pyodide'nin bellek içi dosya sistemindeki klasörler kullanılır:
  /tmp/zeko        geçici dosyalar ve önbellek
  /fonts           paketle gelen yazı tipleri (core/fonts.py bunları tarar)
  /tessdata/<kalite>  OCR dil dosyaları (ilk kullanımda indirilir)"""
from __future__ import annotations

import os
import sys

from . import APP_ID  # noqa: F401  (masaüstü modülüyle aynı arayüz)

ROOT = "/tmp/zeko"
FONTS_DIR = "/fonts"
TESSDATA_ROOT = "/tessdata"


def is_frozen() -> bool:
    return False


def _ensure(path: str) -> str:
    os.makedirs(path, exist_ok=True)
    return path


def app_data_dir() -> str:
    return _ensure(os.path.join(ROOT, "data"))


def cache_dir() -> str:
    return _ensure(os.path.join(ROOT, "cache"))


def temp_dir() -> str:
    return _ensure(os.path.join(ROOT, "tmp"))


def signatures_dir() -> str:
    return _ensure(os.path.join(app_data_dir(), "imzalar"))


def log_path() -> str:
    return os.path.join(app_data_dir(), "zekopdf.log")


def resource_dir() -> str:
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "resources")


def resource(*parts: str) -> str:
    return os.path.join(resource_dir(), *parts)


def tessdata_dir(quality: str = "best") -> str | None:
    d = os.path.join(TESSDATA_ROOT, quality)
    return d if os.path.isfile(os.path.join(d, "tur.traineddata")) else None


def font_dirs() -> list[str]:
    return [FONTS_DIR] if os.path.isdir(FONTS_DIR) else []


if "pyodide" not in sys.modules and not sys.platform.startswith("emscripten"):
    # Masaüstünde yanlışlıkla içe aktarılırsa geçici klasörü sistem geçicisine al
    import tempfile

    ROOT = os.path.join(tempfile.gettempdir(), "zeko-mobile")
