#!/usr/bin/env node
// Release checks of the @elsoul/erpc-sdk-swqos npm package (the Node-API addon
// package), used by .github/workflows/release-typescript-swqos.yml.
//
// The package ships one prebuilt addon per platform. Rust binaries do not come
// out bit-identical from run to run, so the publish run never rebuilds: it
// downloads the tarball the validation run packed and load-tested, checks its
// SHA-256 against the digest the approver read, and publishes those bytes.
//
// Every check is a pure exported function so the tests can feed it hostile
// input; the CLI modes at the bottom only read files and the environment.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'

import { EXPECTED_REPOSITORY, EXPECTED_REPOSITORY_ID } from './verify-release.mjs'

export const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
export const PACKAGE_NAME = '@elsoul/erpc-sdk-swqos'
export const PACKAGE_DIRECTORY = 'packages/typescript-swqos'
export const WORKFLOW_PATH = '.github/workflows/release-typescript-swqos.yml'
export const ADDON_FILE = 'erpc_sdk_swqos.node'
export const TEST_ADDON_FILE = 'erpc_sdk_swqos.test-entry.node'
/** Names only the test build of the addon carries (cargo feature `test-entry`). */
export const TEST_ENTRY_MARKERS = ['fakeEntryStart', 'fake_entry_start']
export const NPM_REGISTRY = 'https://registry.npmjs.org'
export const SLSA_PROVENANCE = 'https://slsa.dev/provenance/v1'

const SHA = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.(0|[1-9]\d*))?$/
const RUN_ID = /^[1-9]\d{0,19}$/

function fail(message) {
  throw new Error(message)
}

function requireEqual(actual, expected, message) {
  if (actual !== expected) fail(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function integrity(bytes) {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`
}

export function tarballName(version) {
  return `elsoul-erpc-sdk-swqos-${version}.tgz`
}

export function canonicalTarballUrl(version) {
  return `${NPM_REGISTRY}/${PACKAGE_NAME}/-/erpc-sdk-swqos-${version}.tgz`
}

// ---------------------------------------------------------------- targets

const TARGET_FIELDS = ['key', 'rustTarget', 'build', 'buildRunner', 'loadRunner', 'loadIn', 'format', 'machine', 'rustflags']

/** Validates release-targets.json and returns its targets in file order. */
export function readTargets(data) {
  if (data?.schemaVersion !== 1) fail('release-targets.json schemaVersion must be 1')
  if (!Array.isArray(data.targets) || data.targets.length === 0) fail('release-targets.json has no targets')
  if (!Array.isArray(data.nodeVersions) || data.nodeVersions.length === 0) fail('release-targets.json has no nodeVersions')
  const keys = new Set()
  for (const target of data.targets) {
    for (const field of TARGET_FIELDS) {
      if (typeof target[field] !== 'string') fail(`target ${target.key ?? '?'} lacks ${field}`)
    }
    if (keys.has(target.key)) fail(`duplicate target ${target.key}`)
    keys.add(target.key)
    if (!['cargo', 'zigbuild'].includes(target.build)) fail(`target ${target.key} has unknown build ${target.build}`)
    if (target.build === 'zigbuild' && typeof target.zigTarget !== 'string') fail(`target ${target.key} lacks zigTarget`)
    if (!['host', 'alpine'].includes(target.loadIn)) fail(`target ${target.key} has unknown loadIn ${target.loadIn}`)
    if (!['elf', 'macho', 'pe'].includes(target.format)) fail(`target ${target.key} has unknown format ${target.format}`)
    if (!['x86_64', 'aarch64'].includes(target.machine)) fail(`target ${target.key} has unknown machine ${target.machine}`)
    if (target.loadIn === 'alpine') {
      for (const node of data.nodeVersions) {
        if (!/^node:\d+-alpine@sha256:[0-9a-f]{64}$/.test(data.alpineImages?.[node] ?? '')) {
          fail(`no digest-pinned alpine image for Node.js ${node}`)
        }
      }
    }
  }
  return data.targets
}

/** The `SUPPORTED_TARGETS` array literal of src/loader.ts. */
export function loaderTargets(source) {
  const match = source.match(/export const SUPPORTED_TARGETS = \[([\s\S]*?)\] as const/)
  if (!match) fail('src/loader.ts has no SUPPORTED_TARGETS array')
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1])
}

/**
 * The targets a run builds: `all`, or a comma-separated subset of the keys
 * (to ship before every platform is ready).
 */
export function selectTargets(targets, input) {
  const value = String(input ?? '').trim()
  if (value === 'all') return targets
  const requested = value.split(',').map((item) => item.trim()).filter(Boolean)
  if (requested.length === 0) fail('targets must be "all" or a comma-separated list of target keys')
  const known = new Map(targets.map((target) => [target.key, target]))
  const seen = new Set()
  for (const key of requested) {
    if (!known.has(key)) fail(`unknown target ${key}; known: ${[...known.keys()].join(', ')}`)
    if (seen.has(key)) fail(`duplicate target ${key}`)
    seen.add(key)
  }
  return targets.filter((target) => seen.has(target.key))
}

export function buildMatrix(selected) {
  return { include: selected.map((target) => ({ ...target, zigTarget: target.zigTarget ?? '' })) }
}

export function loadMatrix(selected, data) {
  const include = []
  for (const target of selected) {
    for (const node of data.nodeVersions) {
      include.push({
        key: target.key,
        loadRunner: target.loadRunner,
        loadIn: target.loadIn,
        node,
        image: target.loadIn === 'alpine' ? data.alpineImages[node] : '',
      })
    }
  }
  return { include }
}

// ---------------------------------------------------------------- dispatch guard

/**
 * The event, source and input binding every job of the workflow re-checks:
 * public repository, manual dispatch from main, the expected commit is the
 * dispatched commit and the checkout, and the publish inputs are all or none.
 */
export function validateSwqosWorkflowContext(context) {
  requireEqual(context.repository, EXPECTED_REPOSITORY, 'Unexpected repository')
  requireEqual(String(context.repositoryId), EXPECTED_REPOSITORY_ID, 'Unexpected repository ID')
  requireEqual(context.eventName, 'workflow_dispatch', 'The npm addon release must be manually dispatched')
  requireEqual(context.eventRef, 'refs/heads/main', 'The npm addon release must run from main')
  for (const [name, value] of [['Expected commit', context.expectedCommit], ['Event commit', context.eventSha], ['Checkout HEAD', context.checkoutHead]]) {
    if (!SHA.test(String(value ?? ''))) fail(`${name} must be a 40-character lowercase commit SHA`)
  }
  requireEqual(context.expectedCommit, context.eventSha, 'Expected commit must match the dispatched commit')
  requireEqual(context.expectedCommit, context.checkoutHead, 'Checkout HEAD must match the expected commit')
  const version = String(context.expectedVersion ?? '')
  const parsed = version.match(VERSION)
  if (!parsed) fail('Expected version must be X.Y.Z or X.Y.Z-rc.N')
  const prerelease = parsed[4] !== undefined
  const distTag = String(context.distTag ?? '')
  if (!['latest', 'next'].includes(distTag)) fail('dist_tag must be latest or next')
  if (prerelease && distTag !== 'next') fail('An -rc.N version is published only under the next dist-tag')
  if (!prerelease && distTag !== 'latest') fail('A stable version is published only under the latest dist-tag')
  const publish = context.publish === true || context.publish === 'true'
    ? true
    : context.publish === false || context.publish === 'false'
      ? false
      : fail('publish must be a boolean')
  const runId = String(context.validationRunId ?? '')
  const approved = String(context.approvedSha256 ?? '')
  if (publish) {
    if (!RUN_ID.test(runId)) fail('Publishing requires the validation run ID')
    if (!SHA256.test(approved)) fail('Publishing requires the approved 64-hex tarball SHA-256')
  } else if (runId !== '' || approved !== '') {
    fail('A validation run takes no validation_run_id or approved_sha256')
  }
  return { expectedCommit: context.expectedCommit, version, distTag, prerelease, publish, validationRunId: runId, approvedSha256: approved }
}

/** The package, addon crate and Rust SDK versions must all name the release. */
export function validateVersionSources({ expectedVersion, packageJson, addonCargoToml, rustCargoToml }) {
  const base = expectedVersion.replace(/-rc\.\d+$/, '')
  requireEqual(packageJson.name, PACKAGE_NAME, 'package.json name')
  requireEqual(packageJson.version, expectedVersion, 'package.json version')
  requireEqual(cargoVersion(addonCargoToml), base, 'Addon crate version')
  requireEqual(cargoVersion(rustCargoToml), base, 'Rust SDK crate version the addon wraps')
  if (packageJson.private === true) fail('package.json must not be private')
  for (const field of ['scripts', 'dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
    if (field !== 'scripts' && packageJson[field] && Object.keys(packageJson[field]).length > 0) {
      fail(`package.json ${field} must be empty: the package ships its addon inside`)
    }
  }
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
    if (packageJson.scripts?.[hook]) fail(`package.json must not run an install hook (${hook})`)
  }
  return { base }
}

function cargoVersion(toml) {
  const section = toml.split(/^\[/m).find((part) => part.startsWith('package]'))
  const match = section?.match(/^version = "([^"]+)"$/m)
  if (!match) fail('Cargo.toml has no [package] version')
  return match[1]
}

// ---------------------------------------------------------------- binaries

const MACHINES = {
  elf: { x86_64: 0x3e, aarch64: 0xb7 },
  macho: { x86_64: 0x01000007, aarch64: 0x0100000c },
  pe: { x86_64: 0x8664, aarch64: 0xaa64 },
}

/**
 * Checks a built addon: the file format and machine of its target, the libc
 * flavour on Linux, and none of the test entry's names.
 */
export function inspectAddon(bytes, target) {
  const buffer = Buffer.from(bytes)
  if (buffer.length < 4096) fail(`${target.key}: addon is only ${buffer.length} bytes`)
  const expected = MACHINES[target.format]?.[target.machine]
  if (expected === undefined) fail(`${target.key}: unknown format or machine`)
  let machine
  if (target.format === 'elf') {
    if (buffer.readUInt32BE(0) !== 0x7f454c46) fail(`${target.key}: not an ELF file`)
    if (buffer[4] !== 2 || buffer[5] !== 1) fail(`${target.key}: not a 64-bit little-endian ELF`)
    if (buffer.readUInt16LE(16) !== 3) fail(`${target.key}: ELF is not a shared object`)
    machine = buffer.readUInt16LE(18)
    const glibc = buffer.includes('GLIBC_')
    if (target.key.endsWith('-musl') && glibc) fail(`${target.key}: musl addon references glibc symbol versions`)
    if (!target.key.endsWith('-musl') && !glibc) fail(`${target.key}: glibc addon carries no glibc symbol versions`)
  } else if (target.format === 'macho') {
    if (buffer.readUInt32LE(0) !== 0xfeedfacf) fail(`${target.key}: not a 64-bit Mach-O file`)
    machine = buffer.readUInt32LE(4)
    if (buffer.readUInt32LE(12) !== 6 && buffer.readUInt32LE(12) !== 8) fail(`${target.key}: Mach-O is not a dylib or bundle`)
  } else {
    if (buffer.readUInt16BE(0) !== 0x4d5a) fail(`${target.key}: not a PE file`)
    const header = buffer.readUInt32LE(0x3c)
    if (header + 6 > buffer.length || buffer.readUInt32BE(header) !== 0x50450000) fail(`${target.key}: PE signature missing`)
    machine = buffer.readUInt16LE(header + 4)
  }
  if (machine !== expected) fail(`${target.key}: machine 0x${machine.toString(16)} is not ${target.machine}`)
  for (const marker of TEST_ENTRY_MARKERS) {
    if (buffer.includes(marker)) fail(`${target.key}: addon contains the test entry (${marker})`)
  }
  return { key: target.key, bytes: buffer.length, sha256: sha256(buffer) }
}

// ---------------------------------------------------------------- tarball

/** Lists the regular files of a .tgz (ustar, with pax and GNU long names). */
export function readTarball(gzipped) {
  const tar = gunzipSync(gzipped)
  const files = new Map()
  let offset = 0
  let longName
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0[\s\S]*$/, '')
    const size = Number.parseInt(field(124, 12).trim() || '0', 8)
    const type = field(156, 1) || '0'
    const prefix = field(345, 155)
    let name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
    longName = undefined
    const body = tar.subarray(offset + 512, offset + 512 + size)
    if (type === 'x') {
      const path = body.toString('utf8').match(/^\d+ path=(.*)$/m)
      if (path) longName = path[1]
    } else if (type === 'L') {
      longName = body.toString('utf8').replace(/\0[\s\S]*$/, '')
    } else if (type === '0') {
      if (files.has(name)) fail(`tarball lists ${name} twice`)
      files.set(name, Buffer.from(body))
    } else if (type !== '5' && type !== 'g') {
      fail(`tarball entry ${name} has unsupported type ${type}`)
    }
    offset += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

/**
 * Checks the packed tarball: the exact name and version, exactly the selected
 * platforms' addons (each passing `inspectAddon`), no test addon, no install
 * hook, and only the dist/ and prebuilds/ trees plus npm's fixed files.
 */
export function inspectTarball(gzipped, { version, targets }) {
  const files = readTarball(gzipped)
  const manifestBytes = files.get('package/package.json')
  if (!manifestBytes) fail('tarball has no package/package.json')
  const manifest = JSON.parse(manifestBytes.toString('utf8'))
  requireEqual(manifest.name, PACKAGE_NAME, 'tarball package name')
  requireEqual(manifest.version, version, 'tarball package version')
  for (const hook of ['preinstall', 'install', 'postinstall']) {
    if (manifest.scripts?.[hook]) fail(`tarball package.json runs an install hook (${hook})`)
  }
  const expected = new Set(targets.map((target) => `package/prebuilds/${target.key}/${ADDON_FILE}`))
  const addons = []
  for (const [name, bytes] of files) {
    if (!name.startsWith('package/')) fail(`tarball entry ${name} is outside package/`)
    const relative = name.slice('package/'.length)
    if (relative.startsWith('prebuilds/')) {
      if (!expected.has(name)) fail(`tarball has an unexpected prebuild ${relative}`)
      const target = targets.find((item) => name === `package/prebuilds/${item.key}/${ADDON_FILE}`)
      addons.push(inspectAddon(bytes, target))
      expected.delete(name)
    } else if (!relative.startsWith('dist/') && !/^(package\.json|README\.md|LICENSE|THIRD_PARTY_NOTICES\.md|LICENSES\/[A-Za-z0-9.-]+\.txt)$/.test(relative)) {
      fail(`tarball has an unexpected file ${relative}`)
    }
    if (relative.endsWith(TEST_ADDON_FILE)) fail(`tarball carries the test addon ${relative}`)
  }
  if (expected.size > 0) fail(`tarball lacks ${[...expected].map((name) => name.slice('package/'.length)).join(', ')}`)
  if (![...files.keys()].some((name) => name.startsWith('package/dist/'))) fail('tarball has no dist/')
  return { files: [...files.keys()].sort(), addons: addons.sort((a, b) => a.key.localeCompare(b.key)) }
}

// ---------------------------------------------------------------- evidence

/** What the validation run records for the approver and the publish run. */
export function buildEvidence({ version, distTag, sourceCommit, runId, runAttempt, tarball, targets, inspection, loadChecks }) {
  return {
    schemaVersion: 1,
    package: PACKAGE_NAME,
    version,
    distTag,
    repository: EXPECTED_REPOSITORY,
    repositoryId: EXPECTED_REPOSITORY_ID,
    workflow: WORKFLOW_PATH,
    sourceCommit,
    runId: String(runId),
    runAttempt: String(runAttempt),
    tarball: tarballName(version),
    sha256: sha256(tarball),
    integrity: integrity(tarball),
    targets: targets.map((target) => target.key),
    addons: inspection.addons,
    loadChecks,
  }
}

/** The publish run accepts only evidence that names this release and these bytes. */
export function validateEvidence(evidence, { version, distTag, sourceCommit, runId, runAttempt, approvedSha256, tarball }) {
  requireEqual(evidence?.schemaVersion, 1, 'evidence schemaVersion')
  requireEqual(evidence.package, PACKAGE_NAME, 'evidence package')
  requireEqual(evidence.version, version, 'evidence version')
  requireEqual(evidence.distTag, distTag, 'evidence dist-tag')
  requireEqual(evidence.repositoryId, EXPECTED_REPOSITORY_ID, 'evidence repository ID')
  requireEqual(evidence.workflow, WORKFLOW_PATH, 'evidence workflow')
  requireEqual(evidence.sourceCommit, sourceCommit, 'evidence source commit')
  requireEqual(evidence.runId, String(runId), 'evidence run ID')
  requireEqual(evidence.runAttempt, String(runAttempt), 'evidence run attempt')
  requireEqual(evidence.sha256, approvedSha256, 'evidence SHA-256 against the approved digest')
  requireEqual(sha256(tarball), approvedSha256, 'downloaded tarball SHA-256 against the approved digest')
  requireEqual(evidence.integrity, integrity(tarball), 'evidence integrity')
  const checked = new Set((evidence.loadChecks ?? []).filter((item) => item.result === 'passed').map((item) => `${item.key}@${item.node}`))
  for (const key of evidence.targets ?? []) {
    for (const node of evidence.nodeVersions ?? ['20', '24']) {
      if (!checked.has(`${key}@${node}`)) fail(`evidence has no passed load check for ${key} on Node.js ${node}`)
    }
  }
  return evidence
}

/** The validation run the publish run takes its tarball from. */
export function validateValidationRun(run, { runId, sourceCommit }) {
  requireEqual(String(run?.id), String(runId), 'validation run ID')
  requireEqual(run.repository?.full_name, EXPECTED_REPOSITORY, 'validation run repository')
  requireEqual(String(run.repository?.id), EXPECTED_REPOSITORY_ID, 'validation run repository ID')
  requireEqual(run.path, WORKFLOW_PATH, 'validation run workflow')
  requireEqual(run.event, 'workflow_dispatch', 'validation run event')
  requireEqual(run.head_branch, 'main', 'validation run branch')
  requireEqual(run.head_sha, sourceCommit, 'validation run commit')
  requireEqual(run.status, 'completed', 'validation run status')
  requireEqual(run.conclusion, 'success', 'validation run conclusion')
  if (!Number.isInteger(run.run_attempt) || run.run_attempt < 1) fail('validation run attempt is missing')
  return { runAttempt: String(run.run_attempt), artifact: `erpc-sdk-swqos-npm-validated-${run.id}-${run.run_attempt}` }
}

// ---------------------------------------------------------------- registry

/**
 * The exact-version registry document before publishing: `absent` (404),
 * `match` (already these bytes) or a failure for anything else.
 */
export function classifyNpmVersion({ status, body, version, expectedIntegrity }) {
  const code = Number(status)
  if (code === 404) return 'absent'
  if (code !== 200) fail(`npm registry answered HTTP ${status}`)
  const document = JSON.parse(body)
  requireEqual(document.name, PACKAGE_NAME, 'registry package name')
  requireEqual(document.version, version, 'registry version')
  if (document.dist?.integrity !== expectedIntegrity) {
    fail(`npm already has ${PACKAGE_NAME}@${version} with other bytes; a version is never reused`)
  }
  return 'match'
}

/**
 * After publishing: the registry document, the anonymously downloaded bytes
 * and the dist-tags all name the approved tarball, and a `next` publish left
 * `latest` where it was.
 */
export function validateReadback({ document, tarball, distTags, expected }) {
  requireEqual(document?.name, PACKAGE_NAME, 'published name')
  requireEqual(document.version, expected.version, 'published version')
  requireEqual(document.dist?.tarball, canonicalTarballUrl(expected.version), 'published tarball URL')
  requireEqual(sha256(tarball), expected.sha256, 'downloaded tarball SHA-256')
  requireEqual(document.dist?.integrity, integrity(tarball), 'published integrity against the downloaded bytes')
  requireEqual(distTags?.[expected.distTag], expected.version, `dist-tag ${expected.distTag}`)
  if (expected.distTag === 'next' && expected.latestBefore !== undefined) {
    requireEqual(distTags.latest, expected.latestBefore, 'latest after a next publish')
  }
  if (document.dist?.attestations?.provenance?.predicateType !== SLSA_PROVENANCE) {
    fail('published version has no SLSA provenance attestation')
  }
  return { sha256: expected.sha256, integrity: document.dist.integrity, distTags }
}

/**
 * The SLSA provenance `npm audit signatures --include-attestations` verified
 * must name these bytes, this repository, this workflow on main and the
 * expected commit.
 */
export function validateProvenance(audit, { version, tarball, sourceCommit }) {
  if (!Array.isArray(audit?.invalid) || audit.invalid.length !== 0) fail('npm audit signatures reported invalid signatures')
  if (!Array.isArray(audit.missing) || audit.missing.length !== 0) fail('npm audit signatures reported missing signatures')
  const target = audit.verified?.find((item) => item.name === PACKAGE_NAME && item.version === version)
  const bundle = target?.attestationBundles?.find((item) => item.predicateType === SLSA_PROVENANCE)
  if (!bundle?.bundle?.dsseEnvelope?.payload) fail('npm audit signatures did not verify the SLSA provenance of this version')
  const statement = JSON.parse(Buffer.from(bundle.bundle.dsseEnvelope.payload, 'base64').toString('utf8'))
  const subject = statement.subject?.find((item) => item.name === `pkg:npm/%40elsoul/erpc-sdk-swqos@${version}`)
  requireEqual(subject?.digest?.sha512, createHash('sha512').update(tarball).digest('hex'), 'provenance subject digest')
  const build = statement.predicate?.buildDefinition
  const workflow = build?.externalParameters?.workflow
  requireEqual(workflow?.repository, `https://github.com/${EXPECTED_REPOSITORY}`, 'provenance repository')
  requireEqual(workflow?.path, WORKFLOW_PATH, 'provenance workflow')
  requireEqual(workflow?.ref, 'refs/heads/main', 'provenance ref')
  requireEqual(String(build?.internalParameters?.github?.repository_id), EXPECTED_REPOSITORY_ID, 'provenance repository ID')
  requireEqual(build?.internalParameters?.github?.event_name, 'workflow_dispatch', 'provenance event')
  if (!build?.resolvedDependencies?.some((item) => item.digest?.gitCommit === sourceCommit)) fail('provenance does not name the expected commit')
  return statement
}

// ---------------------------------------------------------------- CLI

function env(name) {
  const value = process.env[name]
  if (value === undefined || value === '') fail(`${name} is not set`)
  return value
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function targetData() {
  return readJson(join(REPOSITORY_ROOT, PACKAGE_DIRECTORY, 'release-targets.json'))
}

function guardContext() {
  return validateSwqosWorkflowContext({
    repository: env('REPOSITORY'),
    repositoryId: env('REPOSITORY_ID'),
    eventName: env('EVENT_NAME'),
    eventRef: env('EVENT_REF'),
    eventSha: env('EVENT_SHA'),
    expectedCommit: env('EXPECTED_COMMIT'),
    checkoutHead: env('CHECKOUT_HEAD'),
    expectedVersion: env('EXPECTED_VERSION'),
    distTag: env('DIST_TAG'),
    publish: env('PUBLISH'),
    validationRunId: process.env.VALIDATION_RUN_ID ?? '',
    approvedSha256: process.env.APPROVED_SHA256 ?? '',
  })
}

function selected() {
  const data = targetData()
  return { data, targets: selectTargets(readTargets(data), env('TARGETS')) }
}

const MODES = {
  // Every job: the dispatch, source and input binding, and the version files.
  '--guard'() {
    const context = guardContext()
    validateVersionSources({
      expectedVersion: context.version,
      packageJson: readJson(join(REPOSITORY_ROOT, PACKAGE_DIRECTORY, 'package.json')),
      addonCargoToml: readFileSync(join(REPOSITORY_ROOT, PACKAGE_DIRECTORY, 'Cargo.toml'), 'utf8'),
      rustCargoToml: readFileSync(join(REPOSITORY_ROOT, 'packages/rust/Cargo.toml'), 'utf8'),
    })
    const { data, targets } = selected()
    const loader = loaderTargets(readFileSync(join(REPOSITORY_ROOT, PACKAGE_DIRECTORY, 'src/loader.ts'), 'utf8'))
    requireEqual(JSON.stringify([...loader].sort()), JSON.stringify(readTargets(data).map((t) => t.key).sort()), 'release-targets.json keys against SUPPORTED_TARGETS')
    if (process.env.GITHUB_OUTPUT) {
      writeFileSync(process.env.GITHUB_OUTPUT, [
        `build_matrix=${JSON.stringify(buildMatrix(targets))}`,
        `load_matrix=${JSON.stringify(loadMatrix(targets, data))}`,
        `targets=${targets.map((t) => t.key).join(',')}`,
        '',
      ].join('\n'), { flag: 'a' })
    }
    console.log(`npm addon release guard passed: ${PACKAGE_NAME}@${context.version} (${context.distTag}), targets ${targets.map((t) => t.key).join(',')}, publish=${context.publish}`)
  },
  // Build job: one addon file.
  '--inspect-addon'() {
    const { targets } = selected()
    const target = targets.find((item) => item.key === env('TARGET_KEY')) ?? fail(`target ${env('TARGET_KEY')} is not selected`)
    console.log(JSON.stringify(inspectAddon(readFileSync(env('ADDON_FILE')), target)))
  },
  // Pack job and the publish job: the tarball.
  '--inspect-tarball'() {
    const { targets } = selected()
    const result = inspectTarball(readFileSync(env('TARBALL')), { version: env('EXPECTED_VERSION'), targets })
    console.log(JSON.stringify({ sha256: sha256(readFileSync(env('TARBALL'))), addons: result.addons }))
  },
  // Evidence job: after every load check passed.
  '--evidence'() {
    const { data, targets } = selected()
    const tarball = readFileSync(env('TARBALL'))
    const inspection = inspectTarball(tarball, { version: env('EXPECTED_VERSION'), targets })
    const loadChecks = loadMatrix(targets, data).include.map((item) => ({ key: item.key, node: item.node, runner: item.loadRunner, loadIn: item.loadIn, result: 'passed' }))
    const evidence = {
      ...buildEvidence({
        version: env('EXPECTED_VERSION'),
        distTag: env('DIST_TAG'),
        sourceCommit: env('EXPECTED_COMMIT'),
        runId: env('RUN_ID'),
        runAttempt: env('RUN_ATTEMPT'),
        tarball,
        targets,
        inspection,
        loadChecks,
      }),
      nodeVersions: data.nodeVersions,
    }
    writeFileSync(env('EVIDENCE_FILE'), `${JSON.stringify(evidence, null, 2)}\n`)
    console.log(evidence.sha256)
  },
  // Publish job: the validation run, before any download.
  '--validation-run'() {
    const result = validateValidationRun(readJson(env('RUN_FILE')), { runId: env('VALIDATION_RUN_ID'), sourceCommit: env('EXPECTED_COMMIT') })
    if (process.env.GITHUB_OUTPUT) {
      writeFileSync(process.env.GITHUB_OUTPUT, `run_attempt=${result.runAttempt}\nartifact=${result.artifact}\n`, { flag: 'a' })
    }
    console.log(result.artifact)
  },
  // Publish job: the downloaded evidence and tarball, before authentication.
  '--verify-download'() {
    const { targets } = selected()
    const tarball = readFileSync(env('TARBALL'))
    const evidence = validateEvidence(readJson(env('EVIDENCE_FILE')), {
      version: env('EXPECTED_VERSION'),
      distTag: env('DIST_TAG'),
      sourceCommit: env('EXPECTED_COMMIT'),
      runId: env('VALIDATION_RUN_ID'),
      runAttempt: env('VALIDATION_RUN_ATTEMPT'),
      approvedSha256: env('APPROVED_SHA256'),
      tarball,
    })
    requireEqual(evidence.targets.join(','), targets.map((t) => t.key).join(','), 'evidence targets against the dispatched targets')
    inspectTarball(tarball, { version: env('EXPECTED_VERSION'), targets })
    if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, `integrity=${evidence.integrity}\n`, { flag: 'a' })
    console.log(`verified ${evidence.tarball} ${evidence.sha256}`)
  },
  '--registry-state'() {
    console.log(classifyNpmVersion({
      status: env('REGISTRY_STATUS'),
      body: readFileSync(env('REGISTRY_RESPONSE_FILE'), 'utf8'),
      version: env('EXPECTED_VERSION'),
      expectedIntegrity: env('EXPECTED_INTEGRITY'),
    }))
  },
  '--readback'() {
    const tarball = readFileSync(env('TARBALL'))
    const latestBefore = process.env.LATEST_BEFORE || undefined
    const result = validateReadback({
      document: readJson(env('REGISTRY_RESPONSE_FILE')),
      tarball,
      distTags: readJson(env('DIST_TAGS_FILE')),
      expected: { version: env('EXPECTED_VERSION'), sha256: env('APPROVED_SHA256'), distTag: env('DIST_TAG'), latestBefore },
    })
    validateProvenance(readJson(env('AUDIT_FILE')), { version: env('EXPECTED_VERSION'), tarball, sourceCommit: env('EXPECTED_COMMIT') })
    console.log(JSON.stringify({ ...result, version: env('EXPECTED_VERSION'), sourceCommit: env('EXPECTED_COMMIT'), provenance: 'verified' }))
  },
}

async function main(argv) {
  const mode = MODES[argv[0]]
  if (!mode || argv.length !== 1) {
    console.error(`usage: node scripts/release-typescript-swqos.mjs ${Object.keys(MODES).join('|')}`)
    process.exit(2)
  }
  try {
    await mode()
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main(process.argv.slice(2))
