"""The protobuf wire format, as far as Sui needs it: varints, fields, and a bounded reader.

Handwritten and dependency-free. The messages are in `_sui_proto` and `_sui_codec`.
"""

from __future__ import annotations

import struct
from collections.abc import Callable
from typing import TypeVar

from .errors import ErpcConfigError, ErpcInvalidResponseError

SUI_REQUEST_LIMIT = 1_048_576
SUI_RESPONSE_LIMIT = 8 * 1024 * 1024
SUI_TRAILER_LIMIT = 8 * 1024
MAX_U64 = 18_446_744_073_709_551_615
MAX_I64 = 9_223_372_036_854_775_807
MAX_DEPTH = 100
# The messages and ``bytes`` values of one response: an empty one is two bytes on
# the wire and an object in memory.
_MAX_OBJECTS = 1 << 20
T = TypeVar("T")


def _invalid() -> ErpcInvalidResponseError:
    return ErpcInvalidResponseError("Sui protobuf response is invalid")


def encode_varint(value: int) -> bytes:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > MAX_U64:
        raise ErpcConfigError("Sui integer is out of range")
    result = bytearray()
    while True:
        next_byte = value & 0x7F
        value >>= 7
        result.append(next_byte if value == 0 else next_byte | 0x80)
        if value == 0:
            return bytes(result)


def _append_key(output: bytearray, field: int, wire: int) -> None:
    output.extend(encode_varint((field << 3) | wire))


def _append_bytes(output: bytearray, field: int, value: bytes) -> None:
    _append_key(output, field, 2)
    output.extend(encode_varint(len(value)))
    output.extend(value)


def _append_string(output: bytearray, field: int, value: str) -> None:
    encoded: bytes | None = None
    failed = False
    try:
        encoded = value.encode("utf-8")
    except UnicodeError:
        failed = True
    if failed:
        raise ErpcConfigError("Sui string is invalid")
    if encoded is None:
        raise ErpcConfigError("Sui string is invalid")
    _append_bytes(output, field, encoded)


def _append_u64(output: bytearray, field: int, value: int) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > MAX_U64:
        raise ErpcConfigError("Sui integer is out of range")
    _append_key(output, field, 0)
    output.extend(encode_varint(value))


def _frame_request(payload: bytes) -> bytes:
    if len(payload) + 5 > SUI_REQUEST_LIMIT:
        raise ErpcConfigError("Sui request exceeds 1 MiB")
    return b"\x00" + len(payload).to_bytes(4, "big") + payload


class _Budget:
    __slots__ = ("objects",)

    def __init__(self) -> None:
        self.objects = _MAX_OBJECTS


class _Reader:
    """Read one message in place: nested messages share the bytes of the response."""

    __slots__ = ("_bytes", "_offset", "_end", "_depth", "_budget")

    def __init__(self, value: bytes) -> None:
        self._bytes = value
        self._offset = 0
        self._end = len(value)
        self._depth = 0
        self._budget = _Budget()

    @property
    def done(self) -> bool:
        return self._offset == self._end

    def key(self) -> tuple[int, int]:
        key = self.varint()
        field = key >> 3
        wire = key & 7
        if field <= 0 or field > 0x1FFFFFFF or wire in {6, 7}:
            raise _invalid()
        return field, wire

    def varint(self) -> int:
        value = 0
        for index in range(10):
            if self._offset >= self._end:
                raise _invalid()
            byte = self._bytes[self._offset]
            self._offset += 1
            if index == 9 and byte > 1:
                raise _invalid()
            value |= (byte & 0x7F) << (index * 7)
            if byte & 0x80 == 0:
                return value
        raise _invalid()

    def double(self) -> float:
        start = self._offset
        self.skip_bytes(8)
        return float(struct.unpack_from("<d", self._bytes, start)[0])

    def length_delimited(self) -> bytes:
        length = self.varint()
        self.skip_bytes(length)
        return self._bytes[self._offset - length : self._offset]

    def string(self) -> str:
        value = self.length_delimited()
        decoded: str | None = None
        try:
            decoded = value.decode("utf-8", errors="strict")
        except UnicodeDecodeError:
            pass
        if decoded is None:
            raise _invalid()
        return decoded

    def skip_bytes(self, length: int) -> None:
        end = self._offset + length
        if length < 0 or end > self._end:
            raise _invalid()
        self._offset = end

    def skip(self, wire: int, field: int) -> None:
        if wire == 4:
            raise _invalid()
        if wire == 0:
            self.varint()
            return
        if wire == 1:
            self.skip_bytes(8)
            return
        if wire == 2:
            self.skip_bytes(self.varint())
            return
        if wire == 3:
            self._depth += 1
            if self._depth > MAX_DEPTH:
                raise _invalid()
            try:
                while True:
                    child_field, child_wire = self.key()
                    if child_wire == 4:
                        if child_field != field:
                            raise _invalid()
                        return
                    self.skip(child_wire, child_field)
            finally:
                self._depth -= 1
        elif wire == 5:
            self.skip_bytes(4)
        else:
            raise _invalid()

    def count_object(self) -> None:
        self._budget.objects -= 1
        if self._budget.objects < 0:
            raise _invalid()

    def nested(self, decoder: Callable[[_Reader], T]) -> T:
        length = self.varint()
        self.skip_bytes(length)
        self.count_object()
        if self._depth >= MAX_DEPTH:
            raise _invalid()
        child = _Reader(self._bytes)
        child._offset = self._offset - length
        child._end = self._offset
        child._depth = self._depth + 1
        child._budget = self._budget
        value = decoder(child)
        if not child.done:
            raise _invalid()
        return value


def _require_wire(actual: int, expected: int) -> None:
    if actual != expected:
        raise _invalid()


def _signed_i64(value: int) -> int:
    return value - (1 << 64) if value > MAX_I64 else value


def _signed_i32(value: int) -> int:
    lower = value & 0xFFFFFFFF
    return lower - 0x100000000 if lower >= 0x80000000 else lower
