import { currentTarget, loadAddon } from './loader.js'
import type { NativeModule } from './native-types.js'

let loaded: NativeModule | undefined

/**
 * The addon of this platform, loaded on the first call. Importing the package
 * does not load it, so the types and constants work where no addon exists; the
 * calls that need it throw a `SwqosConfigError` (`unsupported_platform`).
 */
export function native(): NativeModule {
  loaded ??= loadAddon(currentTarget())
  return loaded
}
