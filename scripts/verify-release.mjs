// The release verifier. The release workflows run it with one mode, such as
// `--release-set-verify`. Without a mode it checks the versions of this checkout:
//
//   node scripts/verify-release.mjs [vX.Y.Z] [--scope all|rust|non-rust] [--expected-version X.Y.Z]
//
// Its parts are in scripts/release/, and the modes in the four *-commands.mjs files there.

import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { parseReleaseArguments } from './release/arguments.mjs'
import { REPOSITORY_ROOT } from './release/constants.mjs'
import { githubCommands } from './release/github-commands.mjs'
import { preparationCommands } from './release/preparation-commands.mjs'
import { registryCommands } from './release/registry-commands.mjs'
import { rustCommands } from './release/rust-commands.mjs'
import { readReleaseData, validateReleaseData } from './release/source-tree.mjs'

export { EXPECTED_REPOSITORY, EXPECTED_REPOSITORY_ID } from './release/constants.mjs'

const commands = new Map(Object.entries({
  ...preparationCommands,
  ...registryCommands,
  ...githubCommands,
  ...rustCommands,
}))

const run = async arguments_ => {
  const command = commands.get(arguments_[0])
  if (command !== undefined) return command(arguments_)

  const options = parseReleaseArguments(arguments_)
  const data = await readReleaseData(REPOSITORY_ROOT, options.scope)
  const result = validateReleaseData(data, options)
  const label = result.scope === 'rust'
    ? 'Rust crate'
    : result.scope === 'non-rust'
      ? 'Non-Rust packages'
      : 'All package cohorts'
  console.log(`${label} validated at version ${result.version}${options.tag ? ` (${options.tag})` : ''}.`)
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null
if (invokedPath !== null && import.meta.url === invokedPath) {
  run(process.argv.slice(2)).catch(error => {
    process.stderr.write(`verify-release: ${error.message}\n`)
    process.exitCode = 1
  })
}
