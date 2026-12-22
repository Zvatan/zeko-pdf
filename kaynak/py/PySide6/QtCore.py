"""QObject ve Signal'in Qt'siz karşılığı: bağlanan fonksiyonlar emit sırasında doğrudan çağrılır."""
from __future__ import annotations


class _BoundSignal:
    __slots__ = ("_slots",)

    def __init__(self):
        self._slots = []

    def connect(self, fn) -> None:
        self._slots.append(fn)

    def disconnect(self, fn=None) -> None:
        if fn is None:
            self._slots.clear()
        elif fn in self._slots:
            self._slots.remove(fn)

    def emit(self, *args) -> None:
        for fn in list(self._slots):
            fn(*args)


class Signal:
    def __init__(self, *types):
        self._attr = ""

    def __set_name__(self, owner, name):
        self._attr = "_sig_" + name

    def __get__(self, obj, objtype=None):
        if obj is None:
            return self
        bound = obj.__dict__.get(self._attr)
        if bound is None:
            bound = obj.__dict__[self._attr] = _BoundSignal()
        return bound


class QObject:
    def __init__(self, *args, **kwargs):
        pass
