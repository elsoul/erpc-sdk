"""A strict JSON reader that remembers where every value stands in the text."""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from typing import NoReturn

from ._errors import BridgeErrorCode, _fail
from ._request import MAX_JSON_DEPTH

_NUMBER_RE = re.compile(
    r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?"
)


@dataclass(frozen=True, slots=True)
class _JsonNode:
    value: object
    start: int
    end: int
    object_entries: dict[str, _JsonNode] | None = None
    array_items: list[_JsonNode] | None = None
    raw_number: str | None = None


class _StrictJsonParser:
    def __init__(self, source: str) -> None:
        self._source = source
        self._index = 0

    def parse(self) -> _JsonNode:
        self._skip_whitespace()
        result = self._value(0)
        self._skip_whitespace()
        if self._index != len(self._source):
            self._invalid()
        return result

    def _value(self, depth: int) -> _JsonNode:
        if depth > MAX_JSON_DEPTH:
            self._invalid()
        start = self._index
        character = self._source[self._index : self._index + 1]
        if character == "{":
            return self._object(start, depth)
        if character == "[":
            return self._array(start, depth)
        if character == '"':
            return _JsonNode(self._string(), start, self._index)
        if self._source.startswith("true", self._index):
            self._index += 4
            return _JsonNode(True, start, self._index)
        if self._source.startswith("false", self._index):
            self._index += 5
            return _JsonNode(False, start, self._index)
        if self._source.startswith("null", self._index):
            self._index += 4
            return _JsonNode(None, start, self._index)
        match = _NUMBER_RE.match(self._source, self._index)
        if match is not None:
            raw = match.group(0)
            self._index = match.end()
            conversion_failed = False
            try:
                if "." in raw or "e" in raw.lower():
                    number: object = float(raw)
                else:
                    # Check the conversion against JavaScript Number's finite
                    # range even though Python integers have arbitrary size.
                    if not math.isfinite(float(raw)):
                        self._invalid()
                    number = int(raw, 10)
            except (OverflowError, ValueError):
                conversion_failed = True
                number = 0
            if conversion_failed:
                self._invalid()
            if isinstance(number, float) and not math.isfinite(number):
                self._invalid()
            return _JsonNode(number, start, self._index, raw_number=raw)
        self._invalid()

    def _object(self, start: int, depth: int) -> _JsonNode:
        self._index += 1
        self._skip_whitespace()
        values: dict[str, object] = {}
        entries: dict[str, _JsonNode] = {}
        if self._source[self._index : self._index + 1] == "}":
            self._index += 1
            return _JsonNode(values, start, self._index, object_entries=entries)
        while True:
            if self._source[self._index : self._index + 1] != '"':
                self._invalid()
            key = self._string()
            if key in entries:
                self._invalid()
            self._skip_whitespace()
            if self._source[self._index : self._index + 1] != ":":
                self._invalid()
            self._index += 1
            self._skip_whitespace()
            child = self._value(depth + 1)
            values[key] = child.value
            entries[key] = child
            self._skip_whitespace()
            delimiter = self._source[self._index : self._index + 1]
            if delimiter == "}":
                self._index += 1
                return _JsonNode(values, start, self._index, object_entries=entries)
            if delimiter != ",":
                self._invalid()
            self._index += 1
            self._skip_whitespace()

    def _array(self, start: int, depth: int) -> _JsonNode:
        self._index += 1
        self._skip_whitespace()
        values: list[object] = []
        entries: list[_JsonNode] = []
        if self._source[self._index : self._index + 1] == "]":
            self._index += 1
            return _JsonNode(values, start, self._index, array_items=entries)
        while True:
            child = self._value(depth + 1)
            values.append(child.value)
            entries.append(child)
            self._skip_whitespace()
            delimiter = self._source[self._index : self._index + 1]
            if delimiter == "]":
                self._index += 1
                return _JsonNode(values, start, self._index, array_items=entries)
            if delimiter != ",":
                self._invalid()
            self._index += 1
            self._skip_whitespace()

    def _string(self) -> str:
        start = self._index
        self._index += 1
        while self._index < len(self._source):
            character = self._source[self._index]
            if character == '"':
                self._index += 1
                raw = self._source[start : self._index]
                parse_failed = False
                try:
                    parsed = json.loads(raw)
                except (TypeError, ValueError):
                    parse_failed = True
                    parsed = None
                if parse_failed:
                    self._invalid()
                if not isinstance(parsed, str):
                    self._invalid()
                return parsed
            if character == "\\":
                self._index += 1
                if self._index >= len(self._source):
                    self._invalid()
                escape = self._source[self._index]
                if escape == "u":
                    digits = self._source[self._index + 1 : self._index + 5]
                    if re.fullmatch(r"[0-9a-fA-F]{4}", digits) is None:
                        self._invalid()
                    self._index += 5
                    continue
                if escape not in '"\\/bfnrt':
                    self._invalid()
                self._index += 1
                continue
            if ord(character) < 0x20:
                self._invalid()
            self._index += 1
        self._invalid()

    def _skip_whitespace(self) -> None:
        while self._index < len(self._source) and self._source[self._index] in " \n\r\t":
            self._index += 1

    def _invalid(self) -> NoReturn:
        _fail(BridgeErrorCode.PROVIDER_INVALID_RESPONSE)


def _parse_provider_response(text: str) -> _JsonNode:
    return _StrictJsonParser(text).parse()


def _object_entry(node: _JsonNode, key: str) -> _JsonNode | None:
    return node.object_entries.get(key) if node.object_entries is not None else None


def _object_value(node: _JsonNode, key: str) -> object:
    child = _object_entry(node, key)
    return child.value if child is not None else _MISSING


_MISSING = object()
