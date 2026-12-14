import { describe, expect, it, vi } from 'vitest'
import { SwqosConfigError } from '../src/index.js'
import { SUPPORTED_TARGETS, loadAddon } from '../src/loader.js'

/** The package as it loads on a platform that has no addon. */
async function onUnsupportedPlatform(): Promise<typeof import('../src/index.js')> {
  vi.resetModules()
  vi.doUnmock('../src/native.js')
  vi.doMock('../src/loader.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/loader.js')>()),
    currentTarget: () => ({ platform: 'freebsd', arch: 'x64' }),
  }))
  return import('../src/index.js')
}

function thrown(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('did not throw')
}

async function rejection(run: () => unknown): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  throw new Error('did not throw')
}

describe('the addon loader', () => {
  it('imports and reads the constants without an addon, then names the platform at the first call that needs one', async () => {
    const sdk = await onUnsupportedPlatform()
    expect(sdk.SWQOS_REGIONS.length).toBeGreaterThan(0)
    expect(sdk.SWQOS_CONNECTIONS_PER_MINUTE).toBeGreaterThan(0)

    const calls = [
      () => sdk.checkTransaction(new Uint8Array(1)),
      () => sdk.clientCertificateDer(new Uint8Array(32)),
      () => sdk.certificatePublicKey(new Uint8Array(1)),
      () => sdk.SwqosIdentity.fromSeed(new Uint8Array(32)),
      () => sdk.SwqosIdentity.fromEnv('X'),
      () => sdk.Swqos.connect({ identity: undefined as never }),
    ]
    for (const call of calls) {
      const error = (await rejection(call)) as SwqosConfigError
      expect(error).toBeInstanceOf(sdk.SwqosConfigError)
      expect(error.kind).toBe('unsupported_platform')
      expect(error.message).toContain('freebsd-x64')
      for (const target of SUPPORTED_TARGETS) expect(error.message).toContain(target)
    }
  })

  it('reports the same kind when the file of a supported platform is not there', () => {
    const error = thrown(() =>
      loadAddon({ platform: 'darwin', arch: 'arm64' }, 'there-is-no-such-addon.node'),
    )
    expect(error).toBeInstanceOf(SwqosConfigError)
    expect((error as SwqosConfigError).kind).toBe('unsupported_platform')
    expect((error as SwqosConfigError).message).toContain('darwin-arm64')
  })
})
