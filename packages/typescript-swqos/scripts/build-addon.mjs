#!/usr/bin/env node
// Builds the Rust addon with cargo and places it where the loader looks:
// prebuilds/<platform>-<arch>[-musl]/erpc_sdk_swqos[.test-entry].node
//
//   node scripts/build-addon.mjs                # release build, the real addon
//   node scripts/build-addon.mjs --test-entry   # dev build with the local
//                                               # stand-in entry, for the tests
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const testEntry = process.argv.includes('--test-entry')
const unknown = process.argv.slice(2).filter((argument) => argument !== '--test-entry')
if (unknown.length > 0) {
  console.error(`unknown argument: ${unknown.join(' ')}`)
  process.exit(2)
}

function targetKey() {
  const musl =
    process.platform === 'linux' &&
    process.report?.getReport?.().header?.glibcVersionRuntime === undefined
  return `${process.platform}-${process.arch}${musl ? '-musl' : ''}`
}

const profile = testEntry ? 'debug' : 'release'
const cargoArguments = ['build', '--locked', '--manifest-path', join(root, 'Cargo.toml')]
if (testEntry) cargoArguments.push('--features', 'test-entry')
else cargoArguments.push('--release')
// The per-platform flags the release build uses, from release-targets.json:
// musl needs `-C target-feature=-crt-static` (a static C runtime cannot be a
// cdylib), Windows links its C runtime statically.
const release = JSON.parse(readFileSync(join(root, 'release-targets.json'), 'utf8'))
const rustflags = release.targets.find((target) => target.key === targetKey())?.rustflags ?? ''
const env = { ...process.env }
if (rustflags !== '') env.RUSTFLAGS = [process.env.RUSTFLAGS, rustflags].filter(Boolean).join(' ')
const built = spawnSync('cargo', cargoArguments, { stdio: 'inherit', env })
if (built.status !== 0) process.exit(built.status ?? 1)

const library = {
  darwin: 'liberpc_sdk_swqos_node.dylib',
  win32: 'erpc_sdk_swqos_node.dll',
}[process.platform] ?? 'liberpc_sdk_swqos_node.so'
const destinationDirectory = join(root, 'prebuilds', targetKey())
mkdirSync(destinationDirectory, { recursive: true })
const destination = join(
  destinationDirectory,
  testEntry ? 'erpc_sdk_swqos.test-entry.node' : 'erpc_sdk_swqos.node',
)
copyFileSync(join(root, 'target', profile, library), destination)
console.log(`addon: ${destination}`)
