#!/usr/bin/env node
// Checks the package as `npm pack` would publish it, and exits 1 with every
// finding when it is not fit to publish:
//
//   - the version is the Rust crate's, and the licence expression is the one
//     the addon's crates need;
//   - the packed files are exactly the allowed set: the built `dist`, the
//     public addons, and the licence and notice files, and no source, test, or
//     test-entry file;
//   - no packed addon contains the local stand-in entry (`--features
//     test-entry`), and the addon of this platform loads, exports the real
//     functions, and agrees with `dist` on the generated data;
//   - the packaged `dist` loads as ESM and as CommonJS and finds that addon;
//   - a TypeScript project compiled with `module: node16` can import the package
//     from a `.cts` (CommonJS) and from a `.mts` (ESM) file;
//   - the README, the notices, and the licence texts cover what the package
//     contains.
//
// Run it after `build` and after `build:addon` (the release addon), from
// anywhere: node packages/typescript-swqos/scripts/verify-package.mjs
//
// The release workflow sets SWQOS_REQUIRE_TARGETS to the comma-separated
// target keys it ships (from release-targets.json): the package must then
// carry exactly those addons, and the addon of this platform is loaded only
// when it is one of them.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const findings = []
const fail = (message) => findings.push(message)
const read = (path) => readFileSync(join(root, path), 'utf8')

const packageJson = JSON.parse(read('package.json'))

// --- identity, version, licence ------------------------------------------------

const LICENCE_EXPRESSION =
  'MIT AND Apache-2.0 AND BSD-3-Clause AND ISC AND Unicode-3.0 AND CDLA-Permissive-2.0'
const LICENCE_IDS = LICENCE_EXPRESSION.split(' AND ')

if (packageJson.name !== '@elsoul/erpc-sdk-swqos' || packageJson.private === true) {
  fail('the package identity is not the publishable @elsoul/erpc-sdk-swqos')
}
if (packageJson.license !== LICENCE_EXPRESSION) {
  fail(`license is "${packageJson.license}", expected "${LICENCE_EXPRESSION}"`)
}
for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
  if (Object.keys(packageJson[field] ?? {}).length > 0) fail(`unexpected runtime field: ${field}`)
}

function cargoVersion(path) {
  const match = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/ms.exec(readFileSync(path, 'utf8'))
  return match?.[1]
}
const rustVersion = cargoVersion(join(root, '..', 'rust', 'Cargo.toml'))
if (rustVersion === undefined) fail('cannot read the version of packages/rust/Cargo.toml')
// X.Y.Z is the Rust crate's version; X.Y.Z-rc.N is a release candidate of it.
if (packageJson.version !== rustVersion && !String(packageJson.version).startsWith(`${rustVersion}-rc.`)) {
  fail(`version ${packageJson.version} is not the Rust crate's ${rustVersion} (or ${rustVersion}-rc.N)`)
}
const addonLicence = /^\[package\][^[]*?^license\s*=\s*"([^"]+)"/ms.exec(read('Cargo.toml'))?.[1]
if (addonLicence !== LICENCE_EXPRESSION) {
  fail(`the addon crate's license is "${addonLicence}", expected "${LICENCE_EXPRESSION}"`)
}
const addonVersion = cargoVersion(join(root, 'Cargo.toml'))
if (addonVersion !== rustVersion) {
  fail(`the addon crate's version ${addonVersion} is not the Rust crate's ${rustVersion}`)
}

// --- the files npm would pack ----------------------------------------------------

const loaderSource = read('src/loader.ts')
const targetsBlock = /SUPPORTED_TARGETS = \[([^\]]*)\]/.exec(loaderSource)?.[1]
const supportedTargets = [...(targetsBlock ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1])
if (supportedTargets.length === 0) fail('cannot read SUPPORTED_TARGETS from src/loader.ts')

const packed = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8' })
let packedPaths = []
try {
  if (packed.status !== 0) throw new Error(packed.stderr)
  packedPaths = JSON.parse(packed.stdout)[0].files.map((file) => file.path)
} catch (error) {
  fail(`npm pack --dry-run --json failed: ${String(error.message).slice(0, 300)}`)
}

const ALLOWED = [
  /^package\.json$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^THIRD_PARTY_NOTICES\.md$/,
  /^LICENSES\/[A-Za-z0-9.-]+\.txt$/,
  /^dist\/index\.(?:js|cjs|d\.ts|d\.cts)(?:\.map)?$/,
  /^prebuilds\/[a-z0-9-]+\/erpc_sdk_swqos\.node$/,
]
for (const path of packedPaths) {
  if (!ALLOWED.some((pattern) => pattern.test(path))) fail(`unexpected file in the package: ${path}`)
}
const REQUIRED = [
  'package.json',
  'README.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'dist/index.js',
  'dist/index.cjs',
  'dist/index.d.ts',
  'dist/index.d.cts',
  ...LICENCE_IDS.map((id) => `LICENSES/${id}.txt`),
  'LICENSES/ring.txt',
]
for (const path of REQUIRED) {
  if (!packedPaths.includes(path)) fail(`missing from the package: ${path}`)
}

// --- the addons ------------------------------------------------------------------

// Names only the addon built with `--features test-entry` exports.
const TEST_ONLY = ['fakeEntryStart', 'generatedServerName', 'generatedAlpn']
const addons = packedPaths.filter((path) => path.endsWith('.node'))
for (const path of addons) {
  const target = path.split('/')[1]
  if (!supportedTargets.includes(target)) fail(`${path}: not a platform in SUPPORTED_TARGETS`)
  const bytes = readFileSync(join(root, path))
  for (const name of TEST_ONLY) {
    if (bytes.includes(name)) fail(`${path} contains ${name}: it is the test-entry build`)
  }
  if (!bytes.includes('identityFromEnv')) fail(`${path} does not look like the SWQoS addon`)
}

function currentKey() {
  const musl =
    process.platform === 'linux' &&
    process.report?.getReport?.().header?.glibcVersionRuntime === undefined
  return `${process.platform}-${process.arch}${musl ? '-musl' : ''}`
}
const required = (process.env.SWQOS_REQUIRE_TARGETS ?? '').split(',').map((item) => item.trim()).filter(Boolean)
if (required.length > 0) {
  const shipped = addons.map((path) => path.split('/')[1]).sort().join(',')
  if (shipped !== [...required].sort().join(',')) {
    fail(`the package carries addons for ${shipped || 'no platform'}, the release ships ${[...required].sort().join(',')}`)
  }
}
const key = currentKey()
const ownAddon = `prebuilds/${key}/erpc_sdk_swqos.node`
const loadOwn = required.length === 0 || required.includes(key)
let constants
if (!loadOwn) {
  // A release that does not ship this platform: the load checks run on the
  // platforms that are shipped.
} else if (!packedPaths.includes(ownAddon)) {
  fail(`the addon of this platform is not in the package: ${ownAddon}`)
} else {
  const addon = require(join(root, ownAddon))
  for (const name of TEST_ONLY) {
    if (name in addon) fail(`the addon of ${key} exports ${name}: it is the test-entry build`)
  }
  for (const name of ['constants', 'identityFromEnv', 'identityFromSeed', 'checkTransaction']) {
    if (typeof addon[name] !== 'function') fail(`the addon of ${key} does not export ${name}`)
  }
  constants = addon.constants?.()
}

// --- the built dist, as ESM and as CommonJS --------------------------------------

const EXPORTS = [
  'Swqos',
  'SwqosIdentity',
  'SwqosSendReceipt',
  'swqosConfirm',
  'checkTransaction',
  'SwqosError',
  'SwqosConfigError',
  'SwqosCheckError',
  'SwqosConnectError',
  'SwqosSendError',
  'SwqosConfirmError',
  'SWQOS_REGIONS',
  'SWQOS_DATA_AS_OF',
  'SWQOS_TIP_RECIPIENTS',
  'tipRecipient',
  'SWQOS_MIN_TIP_LAMPORTS',
  'SWQOS_TIP_DATA_AS_OF',
  'certificatePublicKey',
  'clientCertificateDer',
  'SWQOS_PROVIDERS',
  'SWQOS_DEFAULT_PROVIDER',
  'SWQOS_REGION_CODES',
  'SWQOS_CONNECTIONS_PER_MINUTE',
  'SWQOS_MAX_CONCURRENT_STREAMS',
  'SWQOS_MAX_STREAM_BYTES',
]
async function checkDist(format, module) {
  for (const name of EXPORTS) {
    if (module[name] === undefined) fail(`dist (${format}) does not export ${name}`)
  }
  if (module.SwqosIdentity === undefined || !loadOwn || packedPaths.includes(ownAddon) === false) return
  try {
    const seed = Buffer.alloc(32, 7)
    const identity = module.SwqosIdentity.fromSeed(seed)
    if (typeof identity.publicKey !== 'string' || identity.publicKey.length < 32) {
      fail(`dist (${format}) made no public key from a seed`)
    }
  } catch (error) {
    fail(`dist (${format}) could not use the addon of ${key}: ${error.message}`)
  }
  if (constants !== undefined) {
    const names = constants.regions.map((region) => region.name).join(',')
    if (names !== module.SWQOS_REGIONS.join(',') || constants.dataAsOf !== module.SWQOS_DATA_AS_OF) {
      fail(`dist (${format}) and the addon disagree on the regions or SWQOS_DATA_AS_OF`)
    }
  }
}
if (existsSync(join(root, 'dist/index.js')) && existsSync(join(root, 'dist/index.cjs'))) {
  await checkDist('esm', await import(pathToFileURL(join(root, 'dist/index.js')).href))
  await checkDist('cjs', require(join(root, 'dist/index.cjs')))
} else {
  fail('dist is not built: run the build first')
}

// --- TypeScript consumers ----------------------------------------------------------

// `module: node16` types a `.cts` file by the `require` condition of `exports`
// and a `.mts` file by the `import` condition, so each needs its own `types`
// (`index.d.cts` and `index.d.ts`); one `types` for both fails the `.cts` with
// TS1479. A program may have both files, so a class of one is also that of the other.
if (existsSync(join(root, 'dist/index.d.ts')) && existsSync(join(root, 'dist/index.d.cts'))) {
  const project = mkdtempSync(join(tmpdir(), 'swqos-types-'))
  try {
    mkdirSync(join(project, 'node_modules', '@elsoul'), { recursive: true })
    symlinkSync(root, join(project, 'node_modules', '@elsoul', 'erpc-sdk-swqos'), 'dir')
    const source =
      "import { SwqosIdentity, type SwqosRegion } from '@elsoul/erpc-sdk-swqos'\n" +
      "export const region: SwqosRegion = 'frankfurt'\n" +
      'export const fromSeed: typeof SwqosIdentity.fromSeed = SwqosIdentity.fromSeed\n'
    writeFileSync(
      join(project, 'commonjs.cts'),
      `${source}import type { Swqos } from '@elsoul/erpc-sdk-swqos'\nexport declare const client: Swqos\n`,
    )
    writeFileSync(join(project, 'module.mts'), source)
    writeFileSync(
      join(project, 'both.mts'),
      "import type { Swqos } from '@elsoul/erpc-sdk-swqos'\n" +
        "import { client } from './commonjs.cjs'\n" +
        'export const own: Swqos = client\n',
    )
    const compiled = spawnSync(
      process.execPath,
      [
        require.resolve('typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--target', 'es2022',
        '--module', 'node16',
        '--moduleResolution', 'node16',
        '--skipLibCheck',
        '--types', 'node',
        '--typeRoots', join(root, 'node_modules', '@types'),
        'commonjs.cts',
        'module.mts',
        'both.mts',
      ],
      { cwd: project, encoding: 'utf8' },
    )
    if (compiled.status !== 0) {
      fail(
        'a TypeScript project with module node16 cannot import the package from .cts and .mts: ' +
          `${(compiled.stdout + compiled.stderr).trim().slice(0, 400)}`,
      )
    }
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
}

// --- documents -------------------------------------------------------------------

const readme = read('README.md')
if (!readme.includes(`version \`${packageJson.version}\``)) {
  fail(`README.md does not state version \`${packageJson.version}\``)
}
for (const target of supportedTargets) {
  if (!readme.includes(`| \`${target}\` |`)) fail(`README.md platform table lacks ${target}`)
}
const tableTargets = [...readme.matchAll(/^\| [^|]+ \| [^|]+ \| `([^`]+)` \|$/gm)].map((m) => m[1])
for (const target of tableTargets) {
  if (!supportedTargets.includes(target)) fail(`README.md lists ${target}, not in SUPPORTED_TARGETS`)
}

// The regions come from the generated data, the options from `SwqosConnectOptions`.
const generatedSource = read('src/generated/swqos.ts')
const regionsBlock = /SWQOS_REGIONS = (?:Object\.freeze\()?\[([^\]]*)\]/.exec(generatedSource)?.[1]
const regionNames = [...(regionsBlock ?? '').matchAll(/"([^"]+)"/g)].map((match) => match[1])
const optionsBlock = /interface SwqosConnectOptions \{([\s\S]*?)\n\}/.exec(read('src/swqos.ts'))?.[1]
const optionNames = [...(optionsBlock ?? '').matchAll(/^ {2}(\w+)\??:/gm)].map((match) => match[1])
if (regionNames.length === 0) fail('cannot read SWQOS_REGIONS from src/generated/swqos.ts')
if (optionNames.length === 0) fail('cannot read SwqosConnectOptions from src/swqos.ts')
for (const region of regionNames) {
  if (!readme.includes(`\`${region}\``)) fail(`README.md does not list the region ${region}`)
}
for (const option of optionNames) {
  if (!readme.includes(`| \`${option}\` |`)) fail(`README.md does not list the connect option ${option}`)
}

const notices = read('THIRD_PARTY_NOTICES.md')
for (const id of LICENCE_IDS) {
  if (!notices.includes(`](LICENSES/${id}.txt)`)) {
    fail(`THIRD_PARTY_NOTICES.md does not point to LICENSES/${id}.txt`)
  }
  if (!existsSync(join(root, 'LICENSES', `${id}.txt`))) fail(`LICENSES/${id}.txt is missing`)
}
for (const marker of ['889c59a6add6f8f9ee10aa604d8efd93cd788353', 'aa9ba2c13b2a9348059b38110e64af39849a0377']) {
  if (!notices.includes(marker)) fail(`THIRD_PARTY_NOTICES.md lacks the attribution of ${marker}`)
}
const sha256 = (path) => createHash('sha256').update(readFileSync(join(root, path))).digest('hex')
if (
  existsSync(join(root, 'LICENSES/Apache-2.0.txt')) &&
  sha256('LICENSES/Apache-2.0.txt') !==
    'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4'
) {
  fail('LICENSES/Apache-2.0.txt is not the Apache License 2.0 text of the Rust crate')
}
if (!read('LICENSE').startsWith('MIT License')) fail('LICENSE is not the MIT licence')

if (findings.length > 0) {
  console.error(`Package verification failed (${findings.length}):`)
  for (const finding of findings) console.error(`  - ${finding}`)
  process.exit(1)
}
console.log(
  `Package verified: ${packageJson.name}@${packageJson.version}, ${packedPaths.length} files, ` +
    `addons: ${addons.map((path) => path.split('/')[1]).join(', ')}.`,
)
