"""Encodes and decodes Sui RPC v2 messages from the generated field table."""

from __future__ import annotations

import re
import struct
from functools import cache, partial
from typing import NoReturn, cast

from ._sui_proto import (
    MAX_DEPTH,
    MAX_U64,
    SUI_REQUEST_LIMIT,
    _append_bytes,
    _append_key,
    _invalid,
    _Reader,
    _signed_i32,
    _signed_i64,
    encode_varint,
)
from .errors import ErpcConfigError
from .sui_rpc_v2 import _ENUMS, _MESSAGES

# Number, type, the message or enum the field refers to, and how it appears.
_Field = tuple[int, str, str, str]

_SURROGATE = re.compile("[\ud800-\udfff]")
_WIRE_TYPES = {"bytes": 2, "double": 1, "message": 2, "string": 2}
_INTEGERS = {
    "int32": (-(1 << 31), (1 << 31) - 1),
    "int64": (-(1 << 63), (1 << 63) - 1),
    "uint32": (0, (1 << 32) - 1),
    "uint64": (0, MAX_U64),
}


def _wire_type(kind: str) -> int:
    return _WIRE_TYPES.get(kind, 0)


def _fail(path: str, expected: str) -> NoReturn:
    raise ErpcConfigError(f"Sui {path} must be {expected}")


def _integer(value: object, kind: str, path: str) -> bytes:
    if isinstance(value, bool) or not isinstance(value, int):
        _fail(path, "an integer")
    low, high = _INTEGERS[kind]
    if not low <= value <= high:
        _fail(path, f"in the {kind} range")
    return encode_varint(value & MAX_U64)


def _string(value: object, path: str) -> bytes:
    if not isinstance(value, str) or _SURROGATE.search(value):
        _fail(path, "a well-formed string")
    return value.encode()


def _double(value: object, path: str) -> bytes:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            return struct.pack("<d", value)
        except (OverflowError, struct.error):
            pass
    _fail(path, "a number")


def _content(field: _Field, value: object, path: str, depth: int) -> bytes:
    """The bytes of one value, without the length of a length-delimited one."""
    _, kind, ref, _ = field
    if kind == "message":
        return _encode(ref, value, path, depth + 1)
    if kind == "string":
        return _string(value, path)
    if kind == "bytes":
        return value if isinstance(value, bytes) else _fail(path, "bytes")
    if kind == "bool":
        return encode_varint(int(value)) if isinstance(value, bool) else _fail(path, "a boolean")
    if kind == "double":
        return _double(value, path)
    if kind == "enum" and isinstance(value, str):
        if value not in _ENUMS[ref]:
            _fail(path, f"a {ref} name")
        value = _ENUMS[ref][value]
    return _integer(value, "int32" if kind == "enum" else kind, path)


def _append(output: bytearray, number: int, wire: int, content: bytes) -> None:
    if len(output) + len(content) > SUI_REQUEST_LIMIT:
        raise ErpcConfigError("Sui request exceeds 1 MiB")
    if wire == 2:
        _append_bytes(output, number, content)
    else:
        _append_key(output, number, wire)
        output.extend(content)


def _encode(name: str, value: object, path: str, depth: int) -> bytes:
    if not isinstance(value, dict):
        _fail(path, "a dictionary")
    if depth > MAX_DEPTH:
        _fail(path, f"nested at most {MAX_DEPTH} deep")
    fields = _MESSAGES[name]
    for key in value:
        if key not in fields:
            _fail(path, f"without the unknown field {key!r}")
    output = bytearray()
    chosen: dict[str, str] = {}
    for key, field in fields.items():
        if key not in value:
            continue
        number, kind, _, form = field
        wire = _wire_type(kind)
        item = value[key]
        at = f"{path}.{key}"
        if form.startswith("oneof ") and chosen.setdefault(form, key) != key:
            _fail(path, f"given only one of {chosen[form]} and {key}")
        if form == "map":
            if not isinstance(item, dict):
                _fail(at, "a dictionary")
            for entry, content in item.items():
                pair = bytearray()
                _append(pair, 1, 2, _string(entry, f"{at} key"))
                _append(pair, 2, wire, _content(field, content, f"{at}.{entry}", depth + 1))
                _append(output, number, 2, bytes(pair))
        elif form == "repeated":
            if not isinstance(item, list):
                _fail(at, "a list")
            contents = (
                _content(field, content, f"{at}[{index}]", depth)
                for index, content in enumerate(item)
            )
            if wire == 2:
                for content in contents:
                    _append(output, number, wire, content)
            elif item:
                _append(output, number, 2, b"".join(contents))
        else:
            _append(output, number, wire, _content(field, item, at, depth))
    return bytes(output)


def encode_message(name: str, value: object) -> bytes:
    """Check one message and return its bytes; a mistake names the path of its field."""
    return _encode(name, value, name, 0)


@cache
def _fields_by_number(name: str) -> dict[int, tuple[str, _Field]]:
    return {field[0]: (key, field) for key, field in _MESSAGES[name].items()}


@cache
def _enum_names(name: str) -> dict[int, str]:
    return {number: value for value, number in _ENUMS[name].items()}


def _default(kind: str) -> object:
    defaults: dict[str, object] = {"message": {}, "string": "", "bytes": b"", "bool": False}
    return defaults.get(kind, 0)


def _read_value(reader: _Reader, field: _Field, current: object = None) -> object:
    """Read one value; a message is read into ``current``, the part already received."""
    _, kind, ref, _ = field
    if kind == "message":
        result = {} if current is None else cast(dict[str, object], current)
        return reader.nested(partial(_decode, ref, result))
    if kind == "string":
        return reader.string()
    if kind == "bytes":
        reader.count_object()
        return reader.length_delimited()
    if kind == "double":
        return reader.double()
    value = reader.varint()
    if kind == "bool":
        return value != 0
    if kind == "uint64":
        return value
    if kind == "int64":
        return _signed_i64(value)
    if kind == "uint32":
        return value & 0xFFFFFFFF
    number = _signed_i32(value)
    return _enum_names(ref).get(number, number) if kind == "enum" else number


def _read_pair(field: _Field, reader: _Reader) -> tuple[str, object]:
    kind = field[1]
    key = ""
    value = _default(kind)
    while not reader.done:
        number, wire = reader.key()
        if number == 1 and wire == 2:
            key = reader.string()
        elif number == 2 and wire == _wire_type(kind):
            value = _read_value(reader, field, value)
        elif number <= 2:
            raise _invalid()
        else:
            reader.skip(wire, number)
    return key, value


def _read_packed(field: _Field, reader: _Reader) -> list[object]:
    values: list[object] = []
    while not reader.done:
        values.append(_read_value(reader, field))
    return values


def _decode(name: str, result: dict[str, object], reader: _Reader) -> dict[str, object]:
    fields = _fields_by_number(name)
    for key, field in fields.values():
        if field[3] == "implicit":
            result.setdefault(key, _default(field[1]))
    while not reader.done:
        number, wire = reader.key()
        if number not in fields:
            reader.skip(wire, number)
            continue
        key, field = fields[number]
        _, kind, _, form = field
        expected = _wire_type(kind)
        if form == "repeated":
            values = cast(list[object], result.setdefault(key, []))
            if wire == expected:
                values.append(_read_value(reader, field))
            elif wire == 2:
                values.extend(reader.nested(partial(_read_packed, field)))
            else:
                raise _invalid()
        elif wire != (2 if form == "map" else expected):
            raise _invalid()
        elif form == "map":
            entries = cast(dict[str, object], result.setdefault(key, {}))
            entry, value = reader.nested(partial(_read_pair, field))
            entries[entry] = value
        else:
            if form.startswith("oneof "):
                for other, member in fields.values():
                    if member[3] == form and other != key:
                        result.pop(other, None)
            result[key] = _read_value(reader, field, result.get(key))
    return result


def decode_message(name: str, payload: bytes) -> dict[str, object]:
    """Read one message; unknown fields are skipped."""
    return _decode(name, {}, _Reader(payload))
