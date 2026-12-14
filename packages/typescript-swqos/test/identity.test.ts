import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { SwqosConfigError, SwqosIdentity } from '../src/index.js'
import { base58, makeKey } from './support.js'

function configError(run: () => unknown): SwqosConfigError {
  try {
    run()
  } catch (error) {
    if (error instanceof SwqosConfigError) return error
    throw error
  }
  throw new Error('did not throw')
}

describe('SwqosIdentity', () => {
  it('accepts the five forms and refuses a keypair whose public half does not match', () => {
    const key = makeKey()
    const directory = mkdtempSync(join(tmpdir(), 'swqos-identity-'))
    const variable = `SWQOS_TEST_IDENTITY_${process.pid}`
    try {
      const file = join(directory, 'identity.json')
      writeFileSync(file, key.json)
      process.env[variable] = key.json
      const forms = {
        fromEnv: SwqosIdentity.fromEnv(variable),
        fromFile: SwqosIdentity.fromFile(file),
        fromJson: SwqosIdentity.fromJson(key.json),
        fromKeypairBytes: SwqosIdentity.fromKeypairBytes(key.keypair),
        fromSeed: SwqosIdentity.fromSeed(key.seed),
      }
      for (const [form, identity] of Object.entries(forms)) {
        expect(identity.publicKey, form).toBe(key.address)
      }

      const other = makeKey()
      const mismatched = Buffer.concat([key.seed, other.publicKey])
      const error = configError(() => SwqosIdentity.fromKeypairBytes(mismatched))
      expect(error.kind).toBe('identity_mismatch')
      expect(error.stage).toBe('config')
      expect(error.nextStep.length).toBeGreaterThan(0)
    } finally {
      delete process.env[variable]
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('fromFile expands a leading ~/ to the home directory', () => {
    const key = makeKey()
    const home = mkdtempSync(join(tmpdir(), 'swqos-home-'))
    const previous = process.env.HOME
    try {
      writeFileSync(join(home, 'identity.json'), key.json)
      process.env.HOME = home
      expect(SwqosIdentity.fromFile('~/identity.json').publicKey).toBe(key.address)
    } finally {
      if (previous === undefined) delete process.env.HOME
      else process.env.HOME = previous
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('names the TypeScript spelling, not the Rust one, in a configuration error', () => {
    const unset = `SWQOS_TEST_UNSET_NAMES_${process.pid}_${Date.now()}`
    const error = configError(() => SwqosIdentity.fromEnv(unset))
    expect(error.kind).toBe('identity_env_missing')
    expect(error.message).toContain('SwqosIdentity.fromEnv')
    expect(error.nextStep).toContain('`identity:`')
    for (const text of [error.message, error.nextStep]) {
      expect(text).not.toMatch(/from_env|from_file|identity\(/)
    }
  })

  it('shows no secret, path or variable name in its output or in an error', () => {
    const key = makeKey()
    const other = makeKey()
    const directory = mkdtempSync(join(tmpdir(), 'swqos-secret-'))
    const unsetVariable = `SWQOS_TEST_UNSET_${process.pid}_${Date.now()}`
    const mismatchVariable = `SWQOS_TEST_MISMATCH_${process.pid}_${Date.now()}`
    const mismatchedJson = `[${[...Buffer.concat([key.seed, other.publicKey])].join(',')}]`
    const files = {
      missing: join(directory, 'absent-identity.json'),
      malformed: join(directory, 'malformed-identity.json'),
      mismatched: join(directory, 'mismatched-identity.json'),
    }
    try {
      writeFileSync(files.malformed, key.json.replace(/,[^,]*\]$/, ']'))
      writeFileSync(files.mismatched, mismatchedJson)
      process.env[mismatchVariable] = mismatchedJson
      const secrets = [
        key.json,
        key.seed.toString('hex'),
        key.seed.toString('base64'),
        key.seed.toString('base64url'),
        [...key.seed].join(','),
        key.seed.toString('latin1'),
      ]
      const names = [
        directory,
        ...Object.values(files),
        'absent-identity',
        'malformed-identity',
        'mismatched-identity',
        unsetVariable,
        mismatchVariable,
      ]
      const identity = SwqosIdentity.fromSeed(key.seed)
      const errors = [
        configError(() => SwqosIdentity.fromEnv(unsetVariable)),
        configError(() => SwqosIdentity.fromEnv(mismatchVariable)),
        configError(() => SwqosIdentity.fromFile(files.missing)),
        configError(() => SwqosIdentity.fromFile(files.malformed)),
        configError(() => SwqosIdentity.fromFile(files.mismatched)),
        configError(() => SwqosIdentity.fromJson(key.json.slice(0, -2))),
        configError(() => SwqosIdentity.fromSeed(key.seed.subarray(0, 31))),
      ]
      expect(errors.map((error) => error.kind)).toEqual([
        'identity_env_missing',
        'identity_mismatch',
        'identity_file',
        'identity_format',
        'identity_mismatch',
        'identity_format',
        'identity_format',
      ])
      const shown = [
        inspect(identity, { depth: 6, showHidden: true }),
        JSON.stringify(identity),
        String(identity),
        `${identity}`,
        ...errors.flatMap((error) => [
          error.message,
          error.nextStep,
          error.stack ?? '',
          inspect(error, { depth: 6, showHidden: true }),
          JSON.stringify(error),
        ]),
      ].join('\n')
      for (const secret of secrets) expect(shown).not.toContain(secret)
      for (const name of names) expect(shown).not.toContain(name)
      expect(shown).toContain(key.address)
    } finally {
      delete process.env[mismatchVariable]
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('refuses a value that is not a string without showing the value in an error', () => {
    const key = makeKey()
    const spellings = (bytes: Buffer): string[] => [
      [...bytes].join(','),
      bytes.toString('hex'),
      bytes.toString('base64'),
      bytes.toString('base64url'),
      base58(bytes),
      bytes.toString('latin1'),
    ]
    const secrets = [key.json, ...spellings(key.seed), ...spellings(key.keypair)]
    // `JSON.parse` returns `any`, so passing its result type-checks: the mistake
    // this test stands for.
    const parsed: string = JSON.parse(key.json)
    const bytes = key.keypair as unknown as string
    const entries = {
      fromJson: (value: string) => SwqosIdentity.fromJson(value),
      fromEnv: (value: string) => SwqosIdentity.fromEnv(value),
      fromFile: (value: string) => SwqosIdentity.fromFile(value),
    }
    for (const [form, call] of Object.entries(entries)) {
      for (const [given, value] of [
        ['parsed array', parsed],
        ['bytes', bytes],
      ] as const) {
        const label = `${form}(${given})`
        const error = configError(() => call(value))
        expect(error.stage, label).toBe('config')
        expect(error.kind, label).toBe('invalid_option')
        expect(error.nextStep.length, label).toBeGreaterThan(0)
        const shown = [
          error.message,
          error.nextStep,
          error.stack ?? '',
          inspect(error, { depth: 6, showHidden: true }),
          JSON.stringify(error),
        ].join('\n')
        for (const secret of secrets) expect(shown, label).not.toContain(secret)
      }
    }
  })
})
