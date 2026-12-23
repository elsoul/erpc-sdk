// Copyright (c) Mysten Labs, Inc.
// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
//
// This file is an adapted and modified handwritten bounded TypeScript
// projection of the Mysten Labs Sui RPC v2 schema. It is limited to the three
// methods with a short result, omits unrelated schema fields, and is pinned to
// commit aa9ba2c13b2a9348059b38110e64af39849a0377.
// Adapted source paths:
//   proto/sui/rpc/v2/ledger_service.proto
//   proto/sui/rpc/v2/state_service.proto
//   proto/sui/rpc/v2/object.proto
//   proto/google/protobuf/timestamp.proto
// The codec mechanics are handwritten and dependency-free; this is not an
// upstream generated file.

// Protocol Buffers - Google's data interchange format
// Copyright 2008 Google Inc.  All rights reserved.
// https://developers.google.com/protocol-buffers/
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are
// met:
//
//     * Redistributions of source code must retain the above copyright
// notice, this list of conditions and the following disclaimer.
//     * Redistributions in binary form must reproduce the above
// copyright notice, this list of conditions and the following disclaimer
// in the documentation and/or other materials provided with the
// distribution.
//     * Neither the name of Google Inc. nor the names of its
// contributors may be used to endorse or promote products derived from
// this software without specific prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
// "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
// LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
// A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
// OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
// SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
// LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
// DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
// THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
// (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
// OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

import { ErpcConfigError, ErpcInvalidResponseError } from '../errors'
import { UINT64_MAX } from '../shared/encoding'

export const SUI_REQUEST_LIMIT = 1_048_576
export const SUI_RESPONSE_LIMIT = 8 * 1024 * 1024
export const SUI_TRAILER_LIMIT = 8 * 1024

const MAX_I64 = (1n << 63n) - 1n
export const MAX_DEPTH = 100
// The messages and `bytes` values of one response: an empty one is two bytes on
// the wire and an object in memory.
const MAX_OBJECTS = 1 << 20

export const invalidSuiResponse = (): ErpcInvalidResponseError => new ErpcInvalidResponseError('Sui protobuf response is invalid')

const encodeVarint = (value: bigint): number[] => {
  if (value < 0n || value > UINT64_MAX) throw new ErpcConfigError('Sui integer is out of range')
  const bytes: number[] = []
  do {
    const next = Number(value & 0x7fn)
    value >>= 7n
    bytes.push(value === 0n ? next : next | 0x80)
  } while (value !== 0n)
  return bytes
}

/** The bytes of one message, refused as soon as they cannot fit in a request. */
export class SuiPayload {
  readonly #chunks: Uint8Array[] = []
  #length = 0

  key(field: number, wire: number): void { this.varint(BigInt(field * 8 + wire)) }

  varint(value: bigint): void { this.#append(Uint8Array.from(encodeVarint(value))) }

  bytes(value: Uint8Array): void {
    this.varint(BigInt(value.byteLength))
    this.#append(value)
  }

  double(value: number): void {
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setFloat64(0, value, true)
    this.#append(bytes)
  }

  finish(): Uint8Array {
    const result = new Uint8Array(this.#length)
    let offset = 0
    for (const chunk of this.#chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }
    return result
  }

  #append(chunk: Uint8Array): void {
    this.#length += chunk.byteLength
    if (this.#length > SUI_REQUEST_LIMIT - 5) throw new ErpcConfigError('Sui request exceeds 1 MiB')
    this.#chunks.push(chunk)
  }
}

const appendString = (output: SuiPayload, field: number, value: string): void => {
  output.key(field, 2)
  output.bytes(new TextEncoder().encode(value))
}

export const frameRequest = (payload: Uint8Array): Uint8Array => {
  const frameLength = payload.byteLength + 5
  if (frameLength > SUI_REQUEST_LIMIT) throw new ErpcConfigError('Sui request exceeds 1 MiB')
  const frame = new Uint8Array(frameLength)
  frame[0] = 0
  new DataView(frame.buffer).setUint32(1, payload.byteLength, false)
  frame.set(payload, 5)
  return frame
}

function validateInput(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string') {
    throw new ErpcConfigError(`Sui ${label} is invalid`)
  }
  if (value.length === 0) throw new ErpcConfigError(`Sui ${label} is invalid`)
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) throw new ErpcConfigError(`Sui ${label} is invalid`)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) {
        throw new ErpcConfigError(`Sui ${label} is invalid`)
      }
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new ErpcConfigError(`Sui ${label} is invalid`)
    }
  }
}

export const encodeGetServiceInfoRequest = (): Uint8Array => frameRequest(new Uint8Array())

export const encodeGetObjectRequest = (objectId: string, version?: bigint): Uint8Array => {
  validateInput(objectId, 'object ID')
  const payload = new SuiPayload()
  appendString(payload, 1, objectId)
  if (version !== undefined) {
    payload.key(2, 0)
    payload.varint(version)
  }
  return frameRequest(payload.finish())
}

export const encodeGetBalanceRequest = (owner: string, coinType: string): Uint8Array => {
  validateInput(owner, 'owner')
  validateInput(coinType, 'coin type')
  const payload = new SuiPayload()
  appendString(payload, 1, owner)
  appendString(payload, 2, coinType)
  return frameRequest(payload.finish())
}

/** Reads one message in place: nested messages share the bytes of the response. */
export class SuiReader {
  readonly #bytes: Uint8Array
  readonly #end: number
  readonly #budget: { objects: number }
  #offset: number
  #depth: number

  constructor(bytes: Uint8Array, parent?: { readonly budget: { objects: number }; readonly depth: number; readonly end: number; readonly start: number }) {
    this.#bytes = bytes
    this.#end = parent?.end ?? bytes.byteLength
    this.#budget = parent?.budget ?? { objects: MAX_OBJECTS }
    this.#offset = parent?.start ?? 0
    this.#depth = parent?.depth ?? 0
  }

  get done(): boolean { return this.#offset === this.#end }

  key(): { readonly field: number; readonly wire: number } {
    const key = this.varint()
    const field = Number(key >> 3n)
    const wire = Number(key & 7n)
    if (field <= 0 || field > 0x1fffffff || wire === 6 || wire === 7) throw invalidSuiResponse()
    return { field, wire }
  }

  varint(): bigint {
    let value = 0n
    for (let index = 0; index < 10; index += 1) {
      if (this.#offset >= this.#end) throw invalidSuiResponse()
      const byte = this.#bytes[this.#offset++]!
      if (index === 9 && byte > 1) throw invalidSuiResponse()
      value |= BigInt(byte & 0x7f) << BigInt(index * 7)
      if ((byte & 0x80) === 0) return value
    }
    throw invalidSuiResponse()
  }

  double(): number {
    const start = this.#offset
    this.skipBytes(8)
    return new DataView(this.#bytes.buffer, this.#bytes.byteOffset + start, 8).getFloat64(0, true)
  }

  #skipLengthDelimited(): number {
    const length = this.varint()
    if (length > BigInt(this.#end - this.#offset)) throw invalidSuiResponse()
    const start = this.#offset
    this.#offset += Number(length)
    return start
  }

  #countObject(): void {
    this.#budget.objects -= 1
    if (this.#budget.objects < 0) throw invalidSuiResponse()
  }

  lengthDelimited(): Uint8Array {
    this.#countObject()
    const start = this.#skipLengthDelimited()
    return this.#bytes.slice(start, this.#offset)
  }

  string(): string {
    try {
      const start = this.#skipLengthDelimited()
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(this.#bytes.subarray(start, this.#offset))
    } catch { throw invalidSuiResponse() }
  }

  skip(wire: number, field: number): void {
    if (wire === 4) throw invalidSuiResponse()
    if (wire === 0) { this.varint(); return }
    if (wire === 1) { this.skipBytes(8); return }
    if (wire === 2) { this.#skipLengthDelimited(); return }
    if (wire === 3) {
      this.#depth += 1
      if (this.#depth > MAX_DEPTH) throw invalidSuiResponse()
      try {
        while (true) {
          const key = this.key()
          if (key.wire === 4) {
            if (key.field !== field) throw invalidSuiResponse()
            return
          }
          this.skip(key.wire, key.field)
        }
      } finally { this.#depth -= 1 }
    }
    if (wire === 5) { this.skipBytes(4); return }
    throw invalidSuiResponse()
  }

  nested<T>(decode: (reader: SuiReader) => T): T {
    const depth = this.#depth + 1
    this.#countObject()
    if (depth > MAX_DEPTH) throw invalidSuiResponse()
    const start = this.#skipLengthDelimited()
    const child = new SuiReader(this.#bytes, { budget: this.#budget, depth, end: this.#offset, start })
    const result = decode(child)
    if (!child.done) throw invalidSuiResponse()
    return result
  }

  skipBytes(length: number): void {
    if (length < 0 || this.#offset + length > this.#end) throw invalidSuiResponse()
    this.#offset += length
  }
}

const requireWire = (actual: number, expected: number): void => { if (actual !== expected) throw invalidSuiResponse() }

const signedI64 = (value: bigint): bigint => value > MAX_I64 ? value - (1n << 64n) : value
const signedI32 = (value: bigint): number => {
  const lower = Number(value & 0xffffffffn)
  return lower >= 0x80000000 ? lower - 0x100000000 : lower
}

export interface SuiTimestampWire { seconds: bigint; nanos: number }
export interface SuiServiceInfoWire { chainId: string; chain: string; epoch: bigint; checkpointHeight: bigint; timestamp: SuiTimestampWire; lowestAvailableCheckpoint: bigint; lowestAvailableCheckpointObjects: bigint; server?: string }
export interface SuiObjectSummaryWire { objectId: string; version: bigint; digest: string }
export interface SuiBalanceWire { coinType: string; balance: bigint; addressBalance: bigint; coinBalance: bigint }

const decodeTimestamp = (reader: SuiReader): Partial<SuiTimestampWire> => {
  const result: Partial<SuiTimestampWire> = {}
  while (!reader.done) {
    const { field, wire } = reader.key()
    if (field === 1) { requireWire(wire, 0); result.seconds = signedI64(reader.varint()) }
    else if (field === 2) { requireWire(wire, 0); result.nanos = signedI32(reader.varint()) }
    else reader.skip(wire, field)
  }
  return result
}

const decodeServiceInfo = (reader: SuiReader): SuiServiceInfoWire => {
  const result: Partial<SuiServiceInfoWire> = {}
  while (!reader.done) {
    const { field, wire } = reader.key()
    if (field === 1) { requireWire(wire, 2); result.chainId = reader.string() }
    else if (field === 2) { requireWire(wire, 2); result.chain = reader.string() }
    else if (field === 3) { requireWire(wire, 0); result.epoch = reader.varint() }
    else if (field === 4) { requireWire(wire, 0); result.checkpointHeight = reader.varint() }
    else if (field === 5) {
      requireWire(wire, 2)
      const next = reader.nested(decodeTimestamp)
      const current: Partial<SuiTimestampWire> = result.timestamp ?? {}
      result.timestamp = { ...current, ...next, seconds: next.seconds ?? current.seconds ?? 0n, nanos: next.nanos ?? current.nanos ?? 0 }
    }
    else if (field === 6) { requireWire(wire, 0); result.lowestAvailableCheckpoint = reader.varint() }
    else if (field === 7) { requireWire(wire, 0); result.lowestAvailableCheckpointObjects = reader.varint() }
    else if (field === 8) { requireWire(wire, 2); result.server = reader.string() }
    else reader.skip(wire, field)
  }
  if (result.chainId === undefined || result.chain === undefined || result.epoch === undefined || result.checkpointHeight === undefined || result.timestamp === undefined || result.lowestAvailableCheckpoint === undefined || result.lowestAvailableCheckpointObjects === undefined) throw invalidSuiResponse()
  if (result.timestamp.nanos < 0 || result.timestamp.nanos >= 1_000_000_000) throw invalidSuiResponse()
  return result as SuiServiceInfoWire
}

const decodeObject = (reader: SuiReader): Partial<SuiObjectSummaryWire> => {
  const result: Partial<SuiObjectSummaryWire> = {}
  while (!reader.done) {
    const { field, wire } = reader.key()
    if (field === 2) { requireWire(wire, 2); result.objectId = reader.string() }
    else if (field === 3) { requireWire(wire, 0); result.version = reader.varint() }
    else if (field === 4) { requireWire(wire, 2); result.digest = reader.string() }
    else reader.skip(wire, field)
  }
  return result
}

const decodeObjectEnvelope = (reader: SuiReader): SuiObjectSummaryWire => {
  let object: Partial<SuiObjectSummaryWire> = {}
  while (!reader.done) {
    const { field, wire } = reader.key()
    if (field === 1) {
      requireWire(wire, 2)
      const next = reader.nested(decodeObject)
      object = { ...object, ...next }
    } else reader.skip(wire, field)
  }
  if (object.objectId === undefined || object.version === undefined || object.digest === undefined) throw invalidSuiResponse()
  return object as SuiObjectSummaryWire
}

const decodeBalance = (reader: SuiReader): Partial<SuiBalanceWire> => {
  const result: Partial<SuiBalanceWire> = {}
  while (!reader.done) {
    const { field, wire } = reader.key()
    if (field === 1) { requireWire(wire, 2); result.coinType = reader.string() }
    else if (field === 3) { requireWire(wire, 0); result.balance = reader.varint() }
    else if (field === 4) { requireWire(wire, 0); result.addressBalance = reader.varint() }
    else if (field === 5) { requireWire(wire, 0); result.coinBalance = reader.varint() }
    else reader.skip(wire, field)
  }
  return result
}

const decodeBalanceEnvelope = (reader: SuiReader): SuiBalanceWire => {
  let balance: Partial<SuiBalanceWire> = {}
  while (!reader.done) {
    const { field, wire } = reader.key()
    if (field === 1) {
      requireWire(wire, 2)
      const next = reader.nested(decodeBalance)
      balance = { ...balance, ...next }
    } else reader.skip(wire, field)
  }
  const { coinType, balance: total, addressBalance = 0n, coinBalance = 0n } = balance
  if (coinType === undefined || total === undefined) throw invalidSuiResponse()
  // Sui leaves out a part that is zero. The sum still has to match the total.
  if (addressBalance + coinBalance !== total) throw invalidSuiResponse()
  return { coinType, balance: total, addressBalance, coinBalance }
}

export const decodeServiceInfoResponse = (payload: Uint8Array): SuiServiceInfoWire => decodeServiceInfo(new SuiReader(payload))
export const decodeObjectResponse = (payload: Uint8Array): SuiObjectSummaryWire => decodeObjectEnvelope(new SuiReader(payload))
export const decodeBalanceResponse = (payload: Uint8Array): SuiBalanceWire => decodeBalanceEnvelope(new SuiReader(payload))
