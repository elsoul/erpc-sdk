// Encodes and decodes Sui RPC v2 messages from the generated field table.

import { ErpcConfigError } from '../errors'
import { SUI_ENUMS, SUI_MESSAGES } from '../generated/sui_rpc_v2'
import { MAX_DEPTH, SuiPayload, SuiReader, invalidSuiResponse } from './sui-proto'

export type SuiFieldType =
  | 'bool' | 'bytes' | 'double' | 'enum' | 'int32' | 'int64' | 'message' | 'string' | 'uint32' | 'uint64'

/** Field number, name, type, the message or enum it refers to, and how it appears. */
export type SuiField = readonly [
  number, string, SuiFieldType, (string | undefined)?, ('repeated' | 'map' | 'implicit' | `oneof ${string}`)?,
]

type MutableValue = Record<string, unknown>
type Value = Readonly<MutableValue>
const WIRE: Readonly<Partial<Record<SuiFieldType, number>>> = { bytes: 2, double: 1, message: 2, string: 2 }
const wireType = (type: SuiFieldType): number => WIRE[type] ?? 0
const INTEGERS = {
  int32: [-(2n ** 31n), 2n ** 31n - 1n],
  int64: [-(2n ** 63n), 2n ** 63n - 1n],
  uint32: [0n, 2n ** 32n - 1n],
  uint64: [0n, 2n ** 64n - 1n],
} as const

const message = (name: string): readonly SuiField[] => SUI_MESSAGES[name as keyof typeof SUI_MESSAGES]
const enumValues = (name: string): Readonly<Record<string, number>> => SUI_ENUMS[name as keyof typeof SUI_ENUMS]
const fail = (path: string, expected: string): never => {
  throw new ErpcConfigError(`Sui ${path} must be ${expected}`)
}

const integer = (value: unknown, type: keyof typeof INTEGERS, path: string): bigint => {
  const wide = type === 'int64' || type === 'uint64'
  if (typeof value !== 'bigint' && !(typeof value === 'number' && Number.isSafeInteger(value))) {
    return fail(path, wide ? 'a bigint or a safe integer' : 'an integer')
  }
  const result = BigInt(value as bigint | number)
  const [low, high] = INTEGERS[type]
  return result < low || result > high ? fail(path, `in the ${type} range`) : BigInt.asUintN(64, result)
}

const text = (value: unknown, path: string): Uint8Array =>
  typeof value !== 'string' || /\p{Surrogate}/u.test(value)
    ? fail(path, 'a well-formed string')
    : new TextEncoder().encode(value)

const writeValue = (output: SuiPayload, field: SuiField, value: unknown, path: string, depth: number): void => {
  const [, , type, ref = ''] = field
  switch (type) {
    case 'message': return output.bytes(encodeMessage(ref, value, path, depth + 1))
    case 'string': return output.bytes(text(value, path))
    case 'bytes': return value instanceof Uint8Array ? output.bytes(value) : fail(path, 'a Uint8Array')
    case 'bool': return typeof value === 'boolean' ? output.varint(value ? 1n : 0n) : fail(path, 'a boolean')
    case 'double': return typeof value === 'number' ? output.double(value) : fail(path, 'a number')
    case 'enum': {
      const known = typeof value === 'string' ? enumValues(ref)[value] : value
      return known === undefined ? fail(path, `a ${ref} name`) : output.varint(integer(known, 'int32', path))
    }
    default: return output.varint(integer(value, type, path))
  }
}

export const encodeMessage = (name: string, value: unknown, path = name, depth = 0): Uint8Array => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(path, 'an object')
  if (depth > MAX_DEPTH) return fail(path, `nested at most ${MAX_DEPTH} deep`)
  const fields = message(name)
  const unknown = Object.keys(value).find((key) => !fields.some((field) => field[1] === key))
  if (unknown !== undefined) return fail(path, `without the unknown field ${JSON.stringify(unknown)}`)
  const output = new SuiPayload()
  const chosen = new Map<string, string>()
  for (const field of fields) {
    const [number, key, type, , kind] = field
    const item = (value as Value)[key]
    if (item === undefined) continue
    const at = `${path}.${key}`
    if (kind?.startsWith('oneof ')) {
      const other = chosen.get(kind)
      if (other !== undefined) return fail(path, `given only one of ${other} and ${key}`)
      chosen.set(kind, key)
    }
    if (kind === 'map') {
      if (typeof item !== 'object' || item === null) return fail(at, 'an object')
      for (const [entry, content] of Object.entries(item)) {
        const pair = new SuiPayload()
        pair.key(1, 2)
        pair.bytes(text(entry, `${at} key`))
        pair.key(2, wireType(type))
        writeValue(pair, field, content, `${at}.${entry}`, depth + 1)
        output.key(number, 2)
        output.bytes(pair.finish())
      }
    } else if (kind === 'repeated') {
      if (!Array.isArray(item)) return fail(at, 'an array')
      if (wireType(type) === 2) {
        item.forEach((content, index) => {
          output.key(number, 2)
          writeValue(output, field, content, `${at}[${index}]`, depth)
        })
      } else if (item.length > 0) {
        const packed = new SuiPayload()
        item.forEach((content, index) => { writeValue(packed, field, content, `${at}[${index}]`, depth) })
        output.key(number, 2)
        output.bytes(packed.finish())
      }
    } else {
      output.key(number, wireType(type))
      writeValue(output, field, item, at, depth)
    }
  }
  return output.finish()
}

const readValue = (reader: SuiReader, field: SuiField, current?: unknown): unknown => {
  const [, , type, ref = ''] = field
  switch (type) {
    case 'message': return reader.nested((child) => decodeFields(child, ref, current as MutableValue | undefined))
    case 'string': return reader.string()
    case 'bytes': return reader.lengthDelimited()
    case 'bool': return reader.varint() !== 0n
    case 'double': return reader.double()
    case 'uint64': return reader.varint()
    case 'int64': return BigInt.asIntN(64, reader.varint())
    case 'uint32': return Number(BigInt.asUintN(32, reader.varint()))
    default: {
      const number = Number(BigInt.asIntN(32, reader.varint()))
      return type === 'int32'
        ? number
        : Object.entries(enumValues(ref)).find(([, value]) => value === number)?.[0] ?? number
    }
  }
}

const defaultValue = (type: SuiFieldType): unknown =>
  type === 'message' ? {} : type === 'string' ? '' : type === 'bool' ? false : type === 'uint64' || type === 'int64' ? 0n : 0

// A message sent in several parts is merged into `result`, as protobuf requires.
const decodeFields = (reader: SuiReader, name: string, result: MutableValue = {}): MutableValue => {
  const fields = message(name)
  for (const [, key, type, , kind] of fields) if (kind === 'implicit') result[key] ??= defaultValue(type)
  while (!reader.done) {
    const { field: number, wire } = reader.key()
    const field = fields.find((candidate) => candidate[0] === number)
    if (field === undefined) {
      reader.skip(wire, number)
      continue
    }
    const [, key, type, , kind] = field
    const expected = wireType(type)
    if (kind === 'map') {
      if (wire !== 2) throw invalidSuiResponse()
      const [entry, content] = reader.nested((child) => {
        let pair: [string, unknown] = ['', defaultValue(type)]
        while (!child.done) {
          const next = child.key()
          if (next.field === 1 && next.wire === 2) pair = [child.string(), pair[1]]
          else if (next.field === 2 && next.wire === expected) pair = [pair[0], readValue(child, field, pair[1])]
          else if (next.field <= 2) throw invalidSuiResponse()
          else child.skip(next.wire, next.field)
        }
        return pair
      })
      const map = (result[key] ??= Object.create(null)) as Record<string, unknown>
      map[entry] = content
    } else if (kind === 'repeated') {
      const list = (result[key] ??= []) as unknown[]
      if (wire === expected) list.push(readValue(reader, field))
      else if (wire === 2) {
        reader.nested((child) => { while (!child.done) list.push(readValue(child, field)) })
      } else throw invalidSuiResponse()
    } else {
      if (wire !== expected) throw invalidSuiResponse()
      if (kind?.startsWith('oneof ')) {
        for (const other of fields) if (other[4] === kind && other[1] !== key) delete result[other[1]]
      }
      result[key] = readValue(reader, field, result[key])
    }
  }
  return result
}

export const decodeMessage = (name: string, payload: Uint8Array): Value =>
  decodeFields(new SuiReader(payload), name)
