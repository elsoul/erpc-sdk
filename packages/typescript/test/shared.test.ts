import { describe, expect, it } from 'vitest'
import { isHttpsOrLocal } from '../src/config/endpoints'
import {
  base58Decode,
  base58Encode,
  base64Decode,
  base64Encode,
  HEX_BYTES,
  parseEvmAddress,
  parseNonzeroEvmAddress,
  parseUint64,
} from '../src/shared/encoding'
import { isDateTime, isJsonWhitespace, isRecord, objectValue } from '../src/shared/values'
import { controlledSignal } from '../src/transport/signal'

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/** The bridge, the swaps and the catalogs read these values with the same helpers. */
describe('shared encoding', () => {
  it('reads an EVM address in lower case, and refuses what is not one', () => {
    const address = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
    expect(parseEvmAddress(address)).toBe('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48')
    for (const value of [address.slice(0, -1), `${address}0`, `${address}\n`, address.replace('0x', '0X'), 1]) {
      expect(parseEvmAddress(value), String(value)).toBeUndefined()
    }
    const zero = `0x${'0'.repeat(40)}`
    expect(parseEvmAddress(zero)).toBe(zero)
    expect(parseNonzeroEvmAddress(zero)).toBeUndefined()
  })

  it('takes hex only in whole bytes', () => {
    for (const value of ['0x', '0x00', '0xaB12']) expect(HEX_BYTES.test(value), value).toBe(true)
    for (const value of ['', '0x0', '0Xab', 'ab', '0xag', '0xab\n']) expect(HEX_BYTES.test(value), value).toBe(false)
  })

  it('reads a decimal uint64, and refuses a larger or a padded one', () => {
    expect(parseUint64('0')).toBe(0n)
    expect(parseUint64('18446744073709551615')).toBe(2n ** 64n - 1n)
    for (const value of ['18446744073709551616', '01', '-1', '1.0', ' 1', '', 1]) {
      expect(parseUint64(value), String(value)).toBeUndefined()
    }
  })

  it('keeps the leading zero bytes of base58', () => {
    const bytes = Uint8Array.from([0x00, 0x00, 0x28, 0x7f, 0xb4, 0xcd])
    expect(base58Encode(bytes)).toBe('11233QC4')
    expect(base58Decode('11233QC4')).toEqual(bytes)
    expect(base58Decode('1'.repeat(32))).toEqual(new Uint8Array(32))
    for (const value of ['', '0', 'O', 'I', 'l', ' 1']) expect(() => base58Decode(value), value).toThrow()
  })

  it('takes base64 only in the form that it writes', () => {
    expect(base64Encode(new TextEncoder().encode('foob'))).toBe('Zm9vYg==')
    expect(text(base64Decode('Zm9vYg==')!)).toBe('foob')
    expect(base64Decode('')).toEqual(new Uint8Array())
    for (const value of ['Zm9vYh==', 'Zm9vYg', 'Zm9v\nYg==', 'Zm9vYg==Zm9v', '_-==']) {
      expect(base64Decode(value), value).toBeUndefined()
    }
  })
})

describe('shared checks', () => {
  it('tells an object from a list, except in the answers of the Cloud API', () => {
    const [object, list] = [{}, []]
    expect([isRecord(object), isRecord(list)]).toEqual([true, false])
    expect(objectValue(object)).toBe(object)
    expect(objectValue(list)).toBe(list)
    for (const value of [null, undefined, 'text', 1]) {
      expect([isRecord(value), objectValue(value)], String(value)).toEqual([false, null])
    }
  })

  it('takes a text as a date only when it is one', () => {
    for (const value of ['2026-12-23', '2026-12-23T10:00:00Z']) expect(isDateTime(value), value).toBe(true)
    for (const value of ['', 'soon', '2026-13-01', 1_798_000_000_000, null]) {
      expect(isDateTime(value), String(value)).toBe(false)
    }
  })

  it('knows the four spaces of JSON', () => {
    expect([...' \n\r\t'].map(isJsonWhitespace)).toEqual([true, true, true, true])
    expect(['\f', '\v', '\u00a0', '', undefined].map(isJsonWhitespace)).toEqual(Array(5).fill(false))
  })

  it('takes plain HTTP only to this machine', () => {
    for (const url of ['https://node.example', 'http://localhost:8545', 'http://127.0.0.1', 'http://[::1]:8545']) {
      expect(isHttpsOrLocal(new URL(url)), url).toBe(true)
    }
    for (const url of ['http://node.example', 'http://127.0.0.1.node.example', 'http://10.0.0.1', 'ws://localhost']) {
      expect(isHttpsOrLocal(new URL(url)), url).toBe(false)
    }
  })

  it('stops a request at once when the caller has already stopped', () => {
    const controlled = controlledSignal(60_000, AbortSignal.abort())
    expect([controlled.signal.aborted, controlled.timedOut()]).toEqual([true, false])
    controlled.cleanup()
  })
})
