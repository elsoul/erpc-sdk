import { afterEach, vi } from 'vitest'
import { stopEverything } from './support.js'

// Every test file runs against the addon built with `--features test-entry`
// (the local stand-in entry), under the same module path the package loads.
vi.mock('../src/native.js', async () => {
  const { TEST_ADDON_FILE, currentTarget, loadAddon } = await import('../src/loader.js')
  const addon = loadAddon(currentTarget(), TEST_ADDON_FILE)
  return { native: () => addon }
})

afterEach(stopEverything)
