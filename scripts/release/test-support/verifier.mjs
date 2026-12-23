// What the tests of the release verifier share: the checkout, the command, and the licence files of
// a package.

import { execFile } from 'node:child_process'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { RELEASE_SET_NON_RUST_LICENSE_FILES } from '../constants.mjs'

export const root = new URL('../../../', import.meta.url)
export const sha = 'a'.repeat(40)
export const hash = 'b'.repeat(64)
export const RELEASE_USER_AGENT = 'erpc-sdk-release-verification (https://github.com/elsoul/erpc-sdk)'
export const execFileAsync = promisify(execFile)
export const verifierPath = new URL('../../verify-release.mjs', import.meta.url)

export const runVerifierCli = (arguments_, environment = {}) => execFileAsync(
  process.execPath,
  [verifierPath.pathname, ...arguments_],
  { env: { ...process.env, ...environment } },
)

// Every package except the Rust crate must carry these files, byte for byte.
export const copyLicenceFiles = (packageName, directory) => Promise.all(
  RELEASE_SET_NON_RUST_LICENSE_FILES.map(file => cp(join(root.pathname, 'packages', packageName, file), join(directory, file))),
)
