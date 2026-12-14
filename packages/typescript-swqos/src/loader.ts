import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SwqosConfigError } from './errors.js'
import type { NativeModule } from './native-types.js'

/** `<platform>-<arch>[-musl]` for every platform an addon is built for. */
export const SUPPORTED_TARGETS = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-arm64-musl',
  'linux-x64',
  'linux-x64-musl',
  'win32-x64',
] as const

export const ADDON_FILE = 'erpc_sdk_swqos.node'
/** The addon built with the local stand-in entry, for the package's tests. */
export const TEST_ADDON_FILE = 'erpc_sdk_swqos.test-entry.node'

export interface PlatformTarget {
  readonly platform: string
  readonly arch: string
  readonly musl?: boolean
}

export function targetKey(target: PlatformTarget): string {
  return `${target.platform}-${target.arch}${target.musl === true ? '-musl' : ''}`
}

/** The platform this process runs on. */
export function currentTarget(): PlatformTarget {
  let musl = false
  if (process.platform === 'linux') {
    try {
      const report = process.report as typeof process.report & { excludeNetwork: boolean }
      const previous = report.excludeNetwork
      report.excludeNetwork = true
      try {
        const header = (report.getReport() as { header?: { glibcVersionRuntime?: string } }).header
        musl = header?.glibcVersionRuntime === undefined
      } finally {
        report.excludeNetwork = previous
      }
    } catch {
      musl = false
    }
  }
  return { platform: process.platform, arch: process.arch, musl }
}

function failure(target: PlatformTarget, message: string, nextStep: string): SwqosConfigError {
  const supported = SUPPORTED_TARGETS.join(', ')
  return new SwqosConfigError({
    stage: 'config',
    kind: 'unsupported_platform',
    message: `${message}. ${nextStep} Platforms with an addon: ${supported} (this one: ${targetKey(target)}).`,
    nextStep,
  })
}

/**
 * Loads the addon of `target` from `prebuilds/<target>/`, only that one.
 * Throws a `SwqosConfigError` (`unsupported_platform`) when the platform has no
 * addon or its file is missing or cannot be loaded.
 */
export function loadAddon(
  target: PlatformTarget,
  fileName: string = ADDON_FILE,
): NativeModule {
  const key = targetKey(target)
  if (!(SUPPORTED_TARGETS as readonly string[]).includes(key)) {
    throw failure(
      target,
      `No addon is built for ${key}`,
      'Run on one of the supported platforms.',
    )
  }
  const root = fileURLToPath(new URL('..', import.meta.url))
  const path = join(root, 'prebuilds', key, fileName)
  const require = createRequire(import.meta.url)
  try {
    return require(path) as NativeModule
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code === 'MODULE_NOT_FOUND') {
      throw failure(
        target,
        `The addon for ${key} is not in this install (prebuilds/${key}/${fileName})`,
        'Reinstall the package, or build the addon from a source checkout.',
      )
    }
    throw failure(
      target,
      `The addon for ${key} could not be loaded (${(error as Error).message})`,
      'Reinstall the package and report this if it persists.',
    )
  }
}
