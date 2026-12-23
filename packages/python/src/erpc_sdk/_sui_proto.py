# Copyright (c) Mysten Labs, Inc.
# SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
#
# This file is an adapted and modified handwritten bounded Python projection
# of the Mysten Labs Sui RPC v2 schema. It is limited to the three
# methods with a short result, omits unrelated schema fields, and
# is pinned to commit aa9ba2c13b2a9348059b38110e64af39849a0377.
# Adapted source paths:
#   proto/sui/rpc/v2/ledger_service.proto
#   proto/sui/rpc/v2/state_service.proto
#   proto/sui/rpc/v2/object.proto
#   proto/google/protobuf/timestamp.proto
# The codec mechanics are handwritten and dependency-free; this is not an
# upstream generated file.
#
# Protocol Buffers - Google's data interchange format
# Copyright 2008 Google Inc.  All rights reserved.
# https://developers.google.com/protocol-buffers/
#
# Redistribution and use in source and binary forms, with or without
# modification, are permitted provided that the following conditions are
# met:
#
#     * Redistributions of source code must retain the above copyright
# notice, this list of conditions and the following disclaimer.
#     * Redistributions in binary form must reproduce the above
# copyright notice, this list of conditions and the following disclaimer
# in the documentation and/or other materials provided with the
# distribution.
#     * Neither the name of Google Inc. nor the names of its
# contributors may be used to endorse or promote products derived from
# this software without specific prior written permission.
#
# THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
# "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
# LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
# A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
# OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
# SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
# LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
# DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
# THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
# (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
# OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

"""Handwritten bounded Sui protobuf projection (no protobuf runtime dependency).

Adapted source paths: MystenLabs/sui-apis commit
aa9ba2c13b2a9348059b38110e64af39849a0377, limited to the three methods
with a short result and Timestamp.  The codec mechanics are in `_sui_wire`.
"""

from __future__ import annotations

from dataclasses import dataclass

from ._sui_wire import (
    MAX_U64,
    _append_string,
    _append_u64,
    _frame_request,
    _invalid,
    _Reader,
    _require_wire,
    _signed_i32,
    _signed_i64,
)
from .errors import ErpcConfigError


def _validate_input(value: str, label: str) -> None:
    if (
        not isinstance(value, str)
        or not value
        or any(
            ord(character) < 0x20
            or ord(character) == 0x7F
            or 0xD800 <= ord(character) <= 0xDFFF
            for character in value
        )
    ):
        raise ErpcConfigError(f"Sui {label} is invalid")


def encode_get_service_info_request() -> bytes:
    return _frame_request(b"")


def encode_get_object_request(object_id: str, version: int | None = None) -> bytes:
    _validate_input(object_id, "object ID")
    if version is not None and (
        isinstance(version, bool)
        or not isinstance(version, int)
        or version < 0
        or version > MAX_U64
    ):
        raise ErpcConfigError("Sui object version is invalid")
    payload = bytearray()
    _append_string(payload, 1, object_id)
    if version is not None:
        _append_u64(payload, 2, version)
    return _frame_request(bytes(payload))


def encode_get_balance_request(owner: str, coin_type: str) -> bytes:
    _validate_input(owner, "owner")
    _validate_input(coin_type, "coin type")
    payload = bytearray()
    _append_string(payload, 1, owner)
    _append_string(payload, 2, coin_type)
    return _frame_request(bytes(payload))


@dataclass(frozen=True, slots=True)
class SuiTimestampWire:
    seconds: int
    nanos: int


@dataclass(frozen=True, slots=True)
class _TimestampPartial:
    seconds: int | None = None
    nanos: int | None = None


@dataclass(frozen=True, slots=True)
class SuiServiceInfoWire:
    chain_id: str
    chain: str
    epoch: int
    checkpoint_height: int
    timestamp: SuiTimestampWire
    lowest_available_checkpoint: int
    lowest_available_checkpoint_objects: int
    server: str | None = None


@dataclass(frozen=True, slots=True)
class SuiObjectSummaryWire:
    object_id: str
    version: int
    digest: str


@dataclass(frozen=True, slots=True)
class SuiBalanceWire:
    coin_type: str
    balance: int
    address_balance: int
    coin_balance: int


def _decode_timestamp(reader: _Reader) -> _TimestampPartial:
    seconds: int | None = None
    nanos: int | None = None
    while not reader.done:
        field, wire = reader.key()
        if field == 1:
            _require_wire(wire, 0)
            seconds = _signed_i64(reader.varint())
        elif field == 2:
            _require_wire(wire, 0)
            nanos = _signed_i32(reader.varint())
        else:
            reader.skip(wire, field)
    return _TimestampPartial(seconds, nanos)


def _decode_service_info(reader: _Reader) -> SuiServiceInfoWire:
    chain_id: str | None = None
    chain: str | None = None
    epoch: int | None = None
    checkpoint_height: int | None = None
    timestamp: SuiTimestampWire | None = None
    lowest_available_checkpoint: int | None = None
    lowest_available_checkpoint_objects: int | None = None
    server: str | None = None
    while not reader.done:
        field, wire = reader.key()
        if field == 1:
            _require_wire(wire, 2)
            chain_id = reader.string()
        elif field == 2:
            _require_wire(wire, 2)
            chain = reader.string()
        elif field == 3:
            _require_wire(wire, 0)
            epoch = reader.varint()
        elif field == 4:
            _require_wire(wire, 0)
            checkpoint_height = reader.varint()
        elif field == 5:
            _require_wire(wire, 2)
            next_timestamp = reader.nested(_decode_timestamp)
            previous = timestamp or SuiTimestampWire(0, 0)
            timestamp = SuiTimestampWire(
                next_timestamp.seconds if next_timestamp.seconds is not None else previous.seconds,
                next_timestamp.nanos if next_timestamp.nanos is not None else previous.nanos,
            )
        elif field == 6:
            _require_wire(wire, 0)
            lowest_available_checkpoint = reader.varint()
        elif field == 7:
            _require_wire(wire, 0)
            lowest_available_checkpoint_objects = reader.varint()
        elif field == 8:
            _require_wire(wire, 2)
            server = reader.string()
        else:
            reader.skip(wire, field)
    if (
        chain_id is None
        or chain is None
        or epoch is None
        or checkpoint_height is None
        or timestamp is None
        or lowest_available_checkpoint is None
        or lowest_available_checkpoint_objects is None
    ):
        raise _invalid()
    if timestamp.nanos < 0 or timestamp.nanos >= 1_000_000_000:
        raise _invalid()
    return SuiServiceInfoWire(
        chain_id,
        chain,
        epoch,
        checkpoint_height,
        timestamp,
        lowest_available_checkpoint,
        lowest_available_checkpoint_objects,
        server,
    )


def _decode_object(reader: _Reader) -> dict[str, object]:
    result: dict[str, object] = {}
    while not reader.done:
        field, wire = reader.key()
        if field == 2:
            _require_wire(wire, 2)
            result["object_id"] = reader.string()
        elif field == 3:
            _require_wire(wire, 0)
            result["version"] = reader.varint()
        elif field == 4:
            _require_wire(wire, 2)
            result["digest"] = reader.string()
        else:
            reader.skip(wire, field)
    return result


def _decode_object_envelope(reader: _Reader) -> SuiObjectSummaryWire:
    result: dict[str, object] = {}
    while not reader.done:
        field, wire = reader.key()
        if field == 1:
            _require_wire(wire, 2)
            result.update(reader.nested(_decode_object))
        else:
            reader.skip(wire, field)
    object_id = result.get("object_id")
    version = result.get("version")
    digest = result.get("digest")
    if (
        not isinstance(object_id, str)
        or not isinstance(version, int)
        or not isinstance(digest, str)
    ):
        raise _invalid()
    return SuiObjectSummaryWire(object_id, version, digest)


def _decode_balance(reader: _Reader) -> dict[str, object]:
    result: dict[str, object] = {}
    while not reader.done:
        field, wire = reader.key()
        if field == 1:
            _require_wire(wire, 2)
            result["coin_type"] = reader.string()
        elif field == 3:
            _require_wire(wire, 0)
            result["balance"] = reader.varint()
        elif field == 4:
            _require_wire(wire, 0)
            result["address_balance"] = reader.varint()
        elif field == 5:
            _require_wire(wire, 0)
            result["coin_balance"] = reader.varint()
        else:
            reader.skip(wire, field)
    return result


def _decode_balance_envelope(reader: _Reader) -> SuiBalanceWire:
    result: dict[str, object] = {}
    while not reader.done:
        field, wire = reader.key()
        if field == 1:
            _require_wire(wire, 2)
            result.update(reader.nested(_decode_balance))
        else:
            reader.skip(wire, field)
    coin_type = result.get("coin_type")
    balance = result.get("balance")
    # Sui leaves out a part that is zero. The sum still has to match the total.
    address_balance = result.get("address_balance", 0)
    coin_balance = result.get("coin_balance", 0)
    if not all(
        isinstance(value, (str, int))
        for value in (coin_type, balance, address_balance, coin_balance)
    ):
        raise _invalid()
    if (
        not isinstance(coin_type, str)
        or not isinstance(balance, int)
        or not isinstance(address_balance, int)
        or not isinstance(coin_balance, int)
    ):
        raise _invalid()
    if address_balance + coin_balance != balance:
        raise _invalid()
    return SuiBalanceWire(coin_type, balance, address_balance, coin_balance)


def decode_service_info_response(payload: bytes) -> SuiServiceInfoWire:
    return _decode_service_info(_Reader(payload))


def decode_object_response(payload: bytes) -> SuiObjectSummaryWire:
    return _decode_object_envelope(_Reader(payload))


def decode_balance_response(payload: bytes) -> SuiBalanceWire:
    return _decode_balance_envelope(_Reader(payload))


__all__ = [
    "SuiBalanceWire",
    "SuiObjectSummaryWire",
    "SuiServiceInfoWire",
    "SuiTimestampWire",
    "decode_balance_response",
    "decode_object_response",
    "decode_service_info_response",
    "encode_get_balance_request",
    "encode_get_object_request",
    "encode_get_service_info_request",
]
