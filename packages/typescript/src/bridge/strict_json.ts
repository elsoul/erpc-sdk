// A JSON reader that keeps the place of each value in the text, and refuses a
// key that appears twice.

import { BridgeError, fail } from './errors'
import { MAX_JSON_DEPTH } from './request'
import type { JsonNode, JsonRecord, ProviderResponse } from './types'

const isJsonWhitespace = (character: string): boolean =>
  character === ' ' || character === '\n' || character === '\r' || character === '\t'

class StrictJsonParser {
  readonly #source: string
  #index = 0

  constructor(source: string) {
    this.#source = source
  }

  parse(): JsonNode {
    this.#skipWhitespace()
    const value = this.#value(0)
    this.#skipWhitespace()
    if (this.#index !== this.#source.length) this.#invalid()
    return value
  }

  #value(depth: number): JsonNode {
    if (depth > MAX_JSON_DEPTH) this.#invalid()
    const start = this.#index
    const character = this.#source[this.#index]
    if (character === '{') return this.#object(start, depth)
    if (character === '[') return this.#array(start, depth)
    if (character === '"') {
      const value = this.#string()
      return { value, start, end: this.#index }
    }
    if (character === 't' && this.#source.startsWith('true', this.#index)) {
      this.#index += 4
      return { value: true, start, end: this.#index }
    }
    if (character === 'f' && this.#source.startsWith('false', this.#index)) {
      this.#index += 5
      return { value: false, start, end: this.#index }
    }
    if (character === 'n' && this.#source.startsWith('null', this.#index)) {
      this.#index += 4
      return { value: null, start, end: this.#index }
    }
    if (character === '-' || (character !== undefined && /[0-9]/u.test(character))) {
      const rawNumber = this.#number()
      const value = Number(rawNumber)
      if (!Number.isFinite(value)) this.#invalid()
      return { value, start, end: this.#index, rawNumber }
    }
    return this.#invalid()
  }

  #object(start: number, depth: number): JsonNode {
    this.#index += 1
    this.#skipWhitespace()
    const object: JsonRecord = Object.create(null) as JsonRecord
    const entries = new Map<string, JsonNode>()
    if (this.#source[this.#index] === '}') {
      this.#index += 1
      return { value: object, start, end: this.#index, objectEntries: entries }
    }
    while (true) {
      if (this.#source[this.#index] !== '"') this.#invalid()
      const key = this.#string()
      if (entries.has(key)) this.#invalid()
      this.#skipWhitespace()
      if (this.#source[this.#index] !== ':') this.#invalid()
      this.#index += 1
      this.#skipWhitespace()
      const child = this.#value(depth + 1)
      Object.defineProperty(object, key, {
        configurable: true,
        enumerable: true,
        value: child.value,
        writable: true,
      })
      entries.set(key, child)
      this.#skipWhitespace()
      const delimiter = this.#source[this.#index]
      if (delimiter === '}') {
        this.#index += 1
        return {
          value: object,
          start,
          end: this.#index,
          objectEntries: entries,
        }
      }
      if (delimiter !== ',') this.#invalid()
      this.#index += 1
      this.#skipWhitespace()
    }
  }

  #array(start: number, depth: number): JsonNode {
    this.#index += 1
    this.#skipWhitespace()
    const items: JsonNode[] = []
    if (this.#source[this.#index] === ']') {
      this.#index += 1
      return { value: items, start, end: this.#index, arrayItems: items }
    }
    while (true) {
      items.push(this.#value(depth + 1))
      this.#skipWhitespace()
      const delimiter = this.#source[this.#index]
      if (delimiter === ']') {
        this.#index += 1
        return { value: items, start, end: this.#index, arrayItems: items }
      }
      if (delimiter !== ',') this.#invalid()
      this.#index += 1
      this.#skipWhitespace()
    }
  }

  #string(): string {
    const start = this.#index
    this.#index += 1
    while (this.#index < this.#source.length) {
      const character = this.#source[this.#index]
      if (character === '"') {
        this.#index += 1
        const raw = this.#source.slice(start, this.#index)
        try {
          return JSON.parse(raw) as string
        } catch {
          this.#invalid()
        }
      }
      if (character === '\\') {
        this.#index += 1
        const escape = this.#source[this.#index]
        if (escape === 'u') {
          const digits = this.#source.slice(this.#index + 1, this.#index + 5)
          if (!/^[0-9a-fA-F]{4}$/u.test(digits)) this.#invalid()
          this.#index += 5
          continue
        }
        if (escape === undefined || !'"\\/bfnrt'.includes(escape)) this.#invalid()
        this.#index += 1
        continue
      }
      if (character === undefined || character.charCodeAt(0) < 0x20) this.#invalid()
      this.#index += 1
    }
    return this.#invalid()
  }

  #number(): string {
    const match = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/uy.exec(
      this.#source.slice(this.#index),
    )
    if (!match) this.#invalid()
    const raw = match?.[0] as string
    this.#index += raw.length
    return raw
  }

  #skipWhitespace(): void {
    while (this.#index < this.#source.length && isJsonWhitespace(this.#source[this.#index] ?? '')) {
      this.#index += 1
    }
  }

  #invalid(): never {
    return fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
  }
}

export const parseProviderResponse = (text: string): ProviderResponse => {
  let root: JsonNode
  try {
    root = new StrictJsonParser(text).parse()
  } catch (error) {
    if (error instanceof BridgeError) throw error
    return fail('BRIDGE_PROVIDER_INVALID_RESPONSE')
  }
  return { text, root: root as JsonNode }
}

export const objectEntry = (node: JsonNode, key: string): JsonNode | undefined =>
  node.objectEntries?.get(key)

export const objectValue = (node: JsonNode, key: string): unknown =>
  objectEntry(node, key)?.value
