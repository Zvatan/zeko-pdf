"""Zeko PDF telefon sürümünün motor tarafı (Pyodide içinde çalışır).

Masaüstü çekirdeği (zekopdf.core) olduğu gibi kullanılır; burada yalnızca tarayıcıya özgü
ayarlar yapılır ve arayüzün çağırdığı işlevler (api.py) tanımlanır."""
from __future__ import annotations

import json
import os

from zekopdf import paths
from zekopdf.core import fonts as _fonts

# Sistem yazı tipi klasörleri yerine paketle gelen yazı tipleri taranır.
_fonts._font_dirs = paths.font_dirs

# Derlemede üretilen yazı tipi dizini (fontTools ile tarama her açılışta yapılmasın)
_INDEX_FILE = os.path.join(paths.FONTS_DIR, "index.json")
_scan_orig = _fonts._scan_file


def _scan_indexed(path: str) -> list[dict]:
    faces = _INDEX.get(os.path.basename(path))
    if faces is None:
        return _scan_orig(path)
    return [dict(f, path=path) for f in faces]


try:
    with open(_INDEX_FILE, encoding="utf-8") as _f:
        _INDEX = json.load(_f)
    _fonts._scan_file = _scan_indexed
except (OSError, ValueError):
    _INDEX = {}
