#!/usr/bin/env node
// Load check of an installed @elsoul/erpc-sdk-swqos tarball, run by
// .github/workflows/release-typescript-swqos.yml on every platform and Node.js
// version the package ships for. Plain Node.js, no dependencies, so it also
// runs inside an Alpine container.
//
//   node scripts/release-typescript-swqos-smoke.mjs <install-dir> <vectors.json> <expected-target-key>
//
// It loads the package from <install-dir>/node_modules through both its ESM
// and CommonJS entries, runs `checkTransaction` on the first accepted shared
// vector, and checks the platform's addon is the published build (no test
// entry).
import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const PACKAGE_NAME = '@elsoul/erpc-sdk-swqos'

function fail(message) {
  console.error(`smoke: ${message}`)
  process.exit(1)
}

const [installDirectory, vectorsFile, expectedKey] = process.argv.slice(2)
if (!installDirectory || !vectorsFile || !expectedKey) {
  fail('usage: release-typescript-swqos-smoke.mjs <install-dir> <vectors.json> <expected-target-key>')
}

function platformKey() {
  let musl = false
  if (process.platform === 'linux') {
    musl = process.report?.getReport?.().header?.glibcVersionRuntime === undefined
  }
  return `${process.platform}-${process.arch}${musl ? '-musl' : ''}`
}

const key = platformKey()
if (key !== expectedKey) fail(`this runner is ${key}, the job expects ${expectedKey}`)

const packageRoot = realpathSync(join(installDirectory, 'node_modules', '@elsoul', 'erpc-sdk-swqos'))
if (!packageRoot.startsWith(realpathSync(installDirectory) + sep)) fail('the package resolved outside the install directory')
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
if (manifest.name !== PACKAGE_NAME) fail(`installed ${manifest.name}`)

// A condition is either a path or an object whose `default` is the path (the
// package lists `types` next to it).
const conditionPath = (condition) => (typeof condition === 'string' ? condition : condition?.default)
const entry = manifest.exports?.['.']
const importPath = conditionPath(entry?.import)
const requirePath = conditionPath(entry?.require)
if (typeof importPath !== 'string' || typeof requirePath !== 'string') fail('package exports lack import or require')
const esm = await import(pathToFileURL(join(packageRoot, importPath)).href)
const cjs = createRequire(join(packageRoot, 'package.json'))(join(packageRoot, requirePath))

const vectors = JSON.parse(readFileSync(vectorsFile, 'utf8')).vectors
const vector = vectors.find((item) => item.expected?.ok !== undefined) ?? fail('no accepted vector in the shared vectors')
const expected = vector.expected.ok
for (const [label, api] of [['esm', esm], ['cjs', cjs]]) {
  if (typeof api.checkTransaction !== 'function') fail(`${label}: checkTransaction is not exported`)
  const checked = api.checkTransaction(Uint8Array.from(Buffer.from(vector.hex, 'hex')))
  const observed = {
    format: checked.format,
    size: checked.size,
    signatureCount: checked.signatureCount,
    firstSignature: checked.signature,
    recentBlockhash: checked.recentBlockhash,
    usesDurableNonce: checked.usesDurableNonce,
  }
  for (const [field, value] of Object.entries(expected)) {
    if (observed[field] !== value) fail(`${label}: ${vector.name} ${field} is ${JSON.stringify(observed[field])}, expected ${JSON.stringify(value)}`)
  }
}

const addonPath = join(packageRoot, 'prebuilds', key, 'erpc_sdk_swqos.node')
const addon = createRequire(import.meta.url)(addonPath)
if ('fakeEntryStart' in addon) fail(`${addonPath} is the test build (exports fakeEntryStart)`)
if (readFileSync(addonPath).includes('fakeEntryStart')) fail(`${addonPath} contains the test entry`)

console.log(JSON.stringify({ key, node: process.version, vector: vector.name, esm: 'passed', cjs: 'passed', testEntry: 'absent' }))
