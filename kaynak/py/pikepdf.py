"""pikepdf'in core/objects.py'nin kullandığı küçük alt kümesi (tarayıcıda QPDF yok).

İçerik akışı komutlara ayrılır; değişmeyen komutlar özgün baytlarıyla geri yazılır, yalnızca yeni
oluşturulan komutlar biçimlendirilir. Desteklenenler: new, Stream, parse_content_stream,
unparse_content_stream, Operator, ContentStreamInstruction, ContentStreamInlineImage."""
from __future__ import annotations

import re

_WS = b"\x00\t\n\x0c\r "
_DELIM = b"()<>[]{}/%"
_NUM = re.compile(rb"[+-]?(?:\d+\.?\d*|\.\d+)\Z")
_REGULAR = re.compile(rb"[^\x00\t\n\x0c\r ()<>\[\]{}/%]+")


class Operator:
    def __init__(self, name):
        self.name = name.decode("latin-1") if isinstance(name, (bytes, bytearray)) else str(name)

    def __str__(self) -> str:
        return self.name

    def __repr__(self) -> str:
        return f"pikepdf.Operator({self.name!r})"

    def __eq__(self, other) -> bool:
        return str(self) == str(other)

    def __hash__(self) -> int:
        return hash(self.name)


class Name(str):
    """'/Im0' biçimindeki PDF adı."""


class _Raw:
    """Yorumlanmadan saklanan işlenen (dize, dizi, sözlük)."""
    __slots__ = ("raw",)

    def __init__(self, raw: bytes):
        self.raw = raw

    def __str__(self) -> str:
        return self.raw.decode("latin-1")


class ContentStreamInstruction:
    def __init__(self, operands, operator, _raw: bytes | None = None):
        self.operands = list(operands)
        self.operator = operator if isinstance(operator, Operator) else Operator(operator)
        self._raw = _raw


class _InlineImageInfo:
    def __init__(self, entries: dict):
        self.entries = entries
        self.width = int(_num(entries.get("W", entries.get("Width", 0))))
        self.height = int(_num(entries.get("H", entries.get("Height", 0))))

    def as_pil_image(self):
        raise NotImplementedError("Satır içi resim bu sürümde dışa aktarılamıyor.")


class ContentStreamInlineImage:
    def __init__(self, raw: bytes, info: _InlineImageInfo):
        self._raw = raw
        self.iimage = info
        self.operator = Operator("INLINE IMAGE")
        self.operands: list = []


class _Pdf:
    pass


def new() -> _Pdf:
    return _Pdf()


class Stream:
    def __init__(self, pdf, data):
        self.data = bytes(data)


def _num(v) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


# --------------------------------------------------------------------------- ayrıştırma
def _skip_ws(data: bytes, i: int) -> int:
    n = len(data)
    while i < n:
        c = data[i]
        if c in _WS:
            i += 1
        elif c == 0x25:  # % yorum
            while i < n and data[i] not in b"\r\n":
                i += 1
        else:
            break
    return i


def _end_of_string(data: bytes, i: int) -> int:
    depth = 0
    n = len(data)
    while i < n:
        c = data[i]
        if c == 0x5C:  # ters eğik çizgi
            i += 2
            continue
        if c == 0x28:
            depth += 1
        elif c == 0x29:
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


def _read_object(data: bytes, i: int):
    """data[i]'deki nesneyi okur: (değer, son_konum, anahtar_kelime_mi)."""
    c = data[i]
    if c == 0x28:  # (
        j = _end_of_string(data, i)
        return _Raw(data[i:j]), j, False
    if c == 0x3C:  # <
        if data[i:i + 2] == b"<<":
            j = i + 2
            while True:
                j = _skip_ws(data, j)
                if j >= len(data):
                    return _Raw(data[i:j]), j, False
                if data[j:j + 2] == b">>":
                    j += 2
                    return _Raw(data[i:j]), j, False
                _, j, _ = _read_object(data, j)
        j = data.find(b">", i)
        j = len(data) if j < 0 else j + 1
        return _Raw(data[i:j]), j, False
    if c == 0x5B:  # [
        j = i + 1
        while True:
            j = _skip_ws(data, j)
            if j >= len(data):
                return _Raw(data[i:j]), j, False
            if data[j] == 0x5D:
                j += 1
                return _Raw(data[i:j]), j, False
            _, j, _ = _read_object(data, j)
    if c == 0x2F:  # /
        m = _REGULAR.match(data, i + 1)
        j = m.end() if m else i + 1
        return Name(data[i:j].decode("latin-1")), j, False
    if c in b")>]}{":
        return _Raw(data[i:i + 1]), i + 1, False
    m = _REGULAR.match(data, i)
    if not m:
        return _Raw(data[i:i + 1]), i + 1, False
    tok = m.group()
    j = m.end()
    if _NUM.match(tok):
        try:
            return (float(tok) if b"." in tok else int(tok)), j, False
        except ValueError:
            return _Raw(tok), j, False
    if tok in (b"true", b"false"):
        return tok == b"true", j, False
    if tok == b"null":
        return None, j, False
    return tok, j, True


def _inline_length(entries: dict) -> int | None:
    """Süzgeçsiz satır içi resmin bayt uzunluğu (hesaplanabiliyorsa)."""
    if "F" in entries or "Filter" in entries:
        return None
    w = int(_num(entries.get("W", entries.get("Width", 0))))
    h = int(_num(entries.get("H", entries.get("Height", 0))))
    if w <= 0 or h <= 0:
        return None
    mask = entries.get("IM", entries.get("ImageMask"))
    if mask is True:
        comps, bpc = 1, 1
    else:
        bpc = int(_num(entries.get("BPC", entries.get("BitsPerComponent", 8)))) or 8
        cs = entries.get("CS", entries.get("ColorSpace"))
        s = str(cs) if cs is not None else "/G"
        if s in ("/G", "/DeviceGray", "/CalGray"):
            comps = 1
        elif s in ("/RGB", "/DeviceRGB", "/CalRGB"):
            comps = 3
        elif s in ("/CMYK", "/DeviceCMYK"):
            comps = 4
        elif s.startswith("[") and ("/I" in s or "/Indexed" in s):
            comps = 1
        else:
            return None
    return ((w * comps * bpc + 7) // 8) * h


def _plausible_after(data: bytes, i: int) -> bool:
    chunk = data[i:i + 48]
    if not chunk:
        return True
    printable = sum(1 for b in chunk if 32 <= b < 127 or b in _WS)
    return printable >= 0.9 * len(chunk)


def _find_ei(data: bytes, start: int, length: int | None) -> int:
    n = len(data)
    if length is not None:
        k = start + length
        while k < n and data[k] in _WS:
            k += 1
        if data[k:k + 2] == b"EI" and (k + 2 >= n or data[k + 2] in _WS or data[k + 2] in _DELIM):
            return k
    j = start
    while True:
        k = data.find(b"EI", j)
        if k < 0:
            return -1
        if k > start and data[k - 1] in _WS and (k + 2 >= n or data[k + 2] in _WS) and _plausible_after(data, k + 2):
            return k
        j = k + 1


def parse_content_stream(stream) -> list:
    data = stream.data if isinstance(stream, Stream) else bytes(stream)
    n = len(data)
    out: list = []
    operands: list = []
    start = None
    i = 0
    while True:
        i = _skip_ws(data, i)
        if i >= n:
            break
        tok_start = i
        val, i, is_kw = _read_object(data, i)
        if start is None:
            start = tok_start
        if not is_kw:
            operands.append(val)
            continue
        if val == b"BI":
            entries: dict = {}
            key = None
            while True:
                i = _skip_ws(data, i)
                if i >= n:
                    break
                v, i, kw = _read_object(data, i)
                if kw and v == b"ID":
                    break
                if key is None:
                    key = str(v).lstrip("/")
                else:
                    entries[key] = v
                    key = None
            data_start = i + 1 if i < n and data[i] in _WS else i
            ei = _find_ei(data, data_start, _inline_length(entries))
            end = n if ei < 0 else ei + 2
            out.append(ContentStreamInlineImage(data[start:end], _InlineImageInfo(entries)))
            i = end
        else:
            out.append(ContentStreamInstruction(operands, Operator(val), data[start:i]))
        operands = []
        start = None
    return out


# --------------------------------------------------------------------------- yazma
def _fmt(v) -> bytes:
    if isinstance(v, bool):
        return b"true" if v else b"false"
    if v is None:
        return b"null"
    if isinstance(v, int):
        return str(v).encode()
    if isinstance(v, float):
        s = f"{v:.6f}".rstrip("0").rstrip(".")
        return (s if s not in ("", "-", "-0") else "0").encode()
    if isinstance(v, _Raw):
        return v.raw
    if isinstance(v, (bytes, bytearray)):
        return bytes(v)
    return str(v).encode("latin-1")


def unparse_content_stream(instrs) -> bytes:
    parts = []
    for ins in instrs:
        raw = getattr(ins, "_raw", None)
        if raw is not None:
            parts.append(raw)
        else:
            parts.append(b" ".join([_fmt(o) for o in ins.operands] + [str(ins.operator).encode("latin-1")]))
    return b"\n".join(parts) + b"\n"
