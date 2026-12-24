"""What the errors of every stage share."""

from __future__ import annotations

from enum import StrEnum

from ...errors import _reduce_error

# The most characters of entry-supplied text an error carries.
_PEER_TEXT_MAX_CHARS = 256


def peer_text(text: str) -> str:
    """Entry-supplied text as an error carries it.

    Every character outside printable ASCII (U+0020 to U+007E) is escaped and
    the text is cut to at most 256 characters, then `...`.
    """
    out: list[str] = []
    count = 0
    for character in text:
        if " " <= character <= "~":
            piece = character
        elif character in _SIMPLE_ESCAPES:
            piece = _SIMPLE_ESCAPES[character]
        else:
            piece = "\\u{" + format(ord(character), "x") + "}"
        if count + len(piece) > _PEER_TEXT_MAX_CHARS:
            out.append("...")
            break
        out.append(piece)
        count += len(piece)
    return "".join(out)


_SIMPLE_ESCAPES = {"\t": "\\t", "\r": "\\r", "\n": "\\n"}


def _show(value: object) -> str:
    return f"{value:g}s" if isinstance(value, float) else str(value)


def _require(kind: StrEnum, needed: tuple[str, ...], fields: dict[str, object]) -> None:
    missing = [name for name in needed if fields.get(name) is None]
    if missing:
        raise ValueError(f"{kind.value} needs {', '.join(missing)}")


class SwqosError(Exception):
    """Any SWQoS Premium error, by stage."""

    kind: StrEnum

    def __init__(self) -> None:
        super().__init__(f"{self._describe()}. {self.next_step()}{self._entry_detail()}")

    __reduce__ = _reduce_error

    def _describe(self) -> str:
        raise NotImplementedError

    def _entry_detail(self) -> str:
        """What the entry said, when the message does not already carry it."""
        return ""

    def next_step(self) -> str:
        """One sentence on what to do next."""
        raise NotImplementedError
