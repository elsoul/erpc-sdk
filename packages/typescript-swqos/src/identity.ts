import { homedir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { SwqosConfigError, errorFromFailure } from './errors.js'
import { native } from './native.js'
import type { NativeIdentity, NativeIdentityOutcome } from './native-types.js'

/** The handle Rust holds for each identity; the secret never reaches JavaScript. */
const handles = new WeakMap<SwqosIdentity, NativeIdentity>()

/** The Rust-side identity behind `identity`. Not part of the public API. */
export function nativeIdentity(identity: unknown): NativeIdentity | undefined {
  return identity instanceof SwqosIdentity ? handles.get(identity) : undefined
}

/**
 * `value` itself when it is a string. Anything else is refused with a fixed
 * sentence before it reaches the addon, whose own error for a value of the wrong
 * type quotes that value, and a keypair passed by mistake would end up in it.
 */
function textOf(value: unknown, method: string, argument: string, nextStep: string): string {
  if (typeof value === 'string') return value
  throw new SwqosConfigError({
    stage: 'config',
    kind: 'invalid_option',
    message: `the \`${argument}\` passed to SwqosIdentity.${method} must be a string. ${nextStep}`,
    nextStep,
  })
}

function bytesOf(value: unknown, what: string): Buffer {
  if (!(value instanceof Uint8Array)) throw new TypeError(`${what} must be a Uint8Array`)
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
}

/**
 * The Ed25519 key that authenticates QUIC connections to SWQoS Premium. It is a
 * connection credential only: it never signs a transaction.
 *
 * Reading from the environment or a file happens in Rust, so the key does not
 * pass through JavaScript. Printing, `String(...)` and `JSON.stringify(...)`
 * give the public key only, and errors never carry the key, a file path or a
 * variable name.
 */
export class SwqosIdentity {
  /** Use `fromEnv`, `fromFile`, `fromJson`, `fromKeypairBytes` or `fromSeed`. */
  private constructor(native: NativeIdentity) {
    handles.set(this, native)
  }

  private static wrap(outcome: NativeIdentityOutcome): SwqosIdentity {
    if (!outcome.ok) throw errorFromFailure(outcome)
    return new SwqosIdentity(outcome.identity)
  }

  /** Reads a Solana keypair JSON array from the environment variable `name`. */
  static fromEnv(name: string): SwqosIdentity {
    const variable = textOf(
      name,
      'fromEnv',
      'name',
      'Pass the name of the environment variable as a string.',
    )
    return SwqosIdentity.wrap(native().identityFromEnv(variable))
  }

  /** Reads a Solana keypair JSON file. A leading `~/` is the home directory. */
  static fromFile(path: string): SwqosIdentity {
    const file = textOf(path, 'fromFile', 'path', 'Pass the path of the keypair file as a string.')
    const expanded = file.startsWith('~/') ? join(homedir(), file.slice(2)) : file
    return SwqosIdentity.wrap(native().identityFromFile(expanded))
  }

  /** Parses a Solana keypair JSON array of 64 numbers. */
  static fromJson(json: string): SwqosIdentity {
    const text = textOf(
      json,
      'fromJson',
      'json',
      'Pass the keypair JSON text as a string, or the 64 bytes to `SwqosIdentity.fromKeypairBytes`.',
    )
    return SwqosIdentity.wrap(native().identityFromJson(text))
  }

  /** The 64-byte Solana keypair layout: the seed, then the public key. */
  static fromKeypairBytes(bytes: Uint8Array): SwqosIdentity {
    return SwqosIdentity.wrap(native().identityFromKeypairBytes(bytesOf(bytes, 'the keypair bytes')))
  }

  /** A 32-byte Ed25519 seed. */
  static fromSeed(seed: Uint8Array): SwqosIdentity {
    return SwqosIdentity.wrap(native().identityFromSeed(bytesOf(seed, 'the seed')))
  }

  /** The public key in base58. */
  get publicKey(): string {
    const handle = handles.get(this)
    if (handle === undefined) throw new TypeError('not a SwqosIdentity')
    return handle.publicKey
  }

  toJSON(): { publicKey: string } {
    return { publicKey: this.publicKey }
  }

  toString(): string {
    return this.publicKey
  }

  [inspect.custom](): string {
    return `SwqosIdentity { publicKey: '${this.publicKey}' }`
  }
}
