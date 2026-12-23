// Reading a Cargo manifest, and what the manifest of the Rust crate may say about its files,
// licence, dependencies and targets.

import { canonicalJson, fail, requireEqual } from './checks.mjs'
import { commandText } from './child-process.mjs'
import { CRATE_NAME, RUST_011_LICENSE_PROFILE } from './constants.mjs'
import { rustArchiveProfile } from './rust-archive-profiles.mjs'

const cargoTomlParserScript = String.raw`
import json, sys
try:
    import tomllib
except ImportError:
    raise SystemExit('Python 3.11+ with tomllib is required')
try:
    parsed = tomllib.loads(sys.argv[1])
except Exception as error:
    raise SystemExit(f'Cargo TOML is invalid: {error}')
print(json.dumps(parsed, separators=(',', ':')))
`

/** Return the one semantically parsed source-free workspace package entry. */
export async function findLocalCargoPackage(lockSource, packageName = CRATE_NAME, execution = {}) {
  const parsed = typeof lockSource === 'string'
    ? await parseCargoToml(lockSource, 'Cargo.lock', execution)
    : lockSource
  const entries = Array.isArray(parsed?.package)
    ? parsed.package.filter(entry => entry?.name === packageName)
    : []
  const localEntries = entries.filter(entry => !Object.prototype.hasOwnProperty.call(entry, 'source'))
  if (localEntries.length !== 1) {
    fail(
      `Cargo.lock must contain exactly one source-free ${packageName} entry; ` +
        `found ${localEntries.length}`,
    )
  }
  return localEntries[0]
}

export const parseCargoToml = async (source, label, execution = {}) => {
  let raw
  try {
    raw = await commandText('python3', ['-c', cargoTomlParserScript, source], execution)
  } catch (error) {
    const diagnostic = String(error?.stderr ?? error?.message ?? '')
    if (/Python 3\.11\+|tomllib/.test(diagnostic)) fail(`${label} requires Python 3.11+ with tomllib`)
    fail(`${label} TOML is invalid`)
  }
  try {
    return JSON.parse(raw)
  } catch {
    fail(`${label} TOML parser output is malformed`)
  }
}

export const rust011ManifestIncludes = Object.freeze([
  'Cargo.toml',
  'LICENSE',
  'README.md',
  'LICENSES/Apache-2.0.txt',
  'THIRD_PARTY_NOTICES.md',
  'examples/**/*.rs',
  'src/**/*.rs',
  'tests/**/*.rs',
])

export const sameMemberSet = (left, right, label) => {
  const leftSet = new Set(left)
  const rightSet = new Set(right)
  if (leftSet.size !== left.length || rightSet.size !== right.length || leftSet.size !== rightSet.size || [...leftSet].some(member => !rightSet.has(member))) fail(`${label} member set mismatch`)
}

export const normalizedDependencyPolicy = document => {
  const allowed = new Set(['version', 'features', 'default-features', 'optional', 'package', 'registry', 'git', 'path', 'rev', 'branch', 'tag'])
  const normalizeEntry = (name, value, section) => {
    const entry = typeof value === 'string' ? { version: value } : value
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) fail(`Unsupported ${section}.${name} dependency shape`)
    for (const key of Object.keys(entry)) if (!allowed.has(key)) fail(`Unsupported ${section}.${name} dependency policy field ${key}`)
    const normalized = { ...entry, features: entry.features ?? [], 'default-features': entry['default-features'] ?? true, optional: entry.optional ?? false }
    return Object.fromEntries(Object.keys(normalized).sort().map(key => [key, normalized[key]]))
  }
  const normalizeSection = (section, dependencies) => Object.fromEntries(Object.keys(dependencies ?? {}).sort().map(name => [name, normalizeEntry(name, dependencies[name], section)]))
  const policy = {}
  for (const section of ['dependencies', 'dev-dependencies', 'build-dependencies']) policy[section] = normalizeSection(section, document?.[section])
  const targets = document?.target ?? {}
  policy.target = Object.fromEntries(Object.keys(targets).sort().map(targetName => {
    const target = targets[targetName]
    if (target === null || typeof target !== 'object' || Array.isArray(target)) fail(`Unsupported target dependency policy ${targetName}`)
    return [targetName, Object.fromEntries(['dependencies', 'dev-dependencies', 'build-dependencies'].map(section => [section, normalizeSection(`target.${targetName}.${section}`, target[section])]))]
  }))
  return policy
}

const targetTable = (value, label) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(`${label} target is malformed`)
  const allowed = new Set(['name', 'path', 'crate-type', 'proc-macro', 'test', 'doctest', 'bench', 'doc', 'harness'])
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`Unsupported ${label} target field ${key}`)
  return value
}

const targetPath = (target, kind) => target.path ?? `${kind === 'example' ? 'examples' : 'tests'}/${target.name}.rs`

const effectiveLibraryTarget = (document, label) => {
  const packageTable = document?.package ?? {}
  if (packageTable.autolib === false && document.lib === undefined) return undefined
  const target = document.lib === undefined ? {} : targetTable(document.lib, `${label} lib`)
  const crateTypes = target['crate-type'] ?? ['lib']
  if (JSON.stringify(crateTypes) !== JSON.stringify(['lib'])) fail(`${label} has unsupported crate-type policy`)
  if (target['proc-macro'] === true) fail(`${label} has unsupported proc-macro policy`)
  return { name: target.name ?? 'erpc_sdk', path: target.path ?? 'src/lib.rs', crateType: ['lib'], procMacro: false, test: target.test ?? true, doctest: target.doctest ?? true, bench: target.bench ?? true, doc: target.doc ?? true, harness: target.harness ?? true }
}

const effectiveAuxiliaryTargets = (document, kind, files, root, label) => {
  const packageTable = document?.package ?? {}
  const autoKey = kind === 'example' ? 'autoexamples' : 'autotests'
  const explicit = Array.isArray(document?.[kind]) ? document[kind] : []
  const targets = new Map()
  for (const raw of explicit) {
    const target = targetTable(raw, `${label} ${kind}`)
    const name = target.name ?? target.path?.split('/').pop()?.replace(/\.rs$/, '')
    if (typeof name !== 'string' || name.length === 0) fail(`${label} ${kind} target name is missing`)
    const path = targetPath({ ...target, name }, kind)
    if (!files.includes(`${root}/${path}`)) fail(`${label} ${kind} target is missing ${path}`)
    if (target['crate-type'] !== undefined && JSON.stringify(target['crate-type']) !== JSON.stringify(['bin'])) fail(`${label} ${kind} has unsupported crate-type policy`)
    if (target['proc-macro'] === true) fail(`${label} ${kind} has unsupported proc-macro policy`)
    targets.set(path, { name, path, test: target.test ?? (kind === 'test'), doctest: target.doctest ?? false, bench: target.bench ?? false, doc: target.doc ?? false, harness: target.harness ?? true })
  }
  if (packageTable[autoKey] !== false) {
    const prefix = kind === 'example' ? `${root}/examples/` : `${root}/tests/`
    // Cargo Book, "Target auto-discovery": `<dir>/<name>.rs` and
    // `<dir>/<name>/main.rs` are targets; any other file below is a module.
    for (const file of files.filter(member => member.startsWith(prefix) && member.endsWith('.rs'))) {
      const path = file.slice(root.length + 1)
      const parts = file.slice(prefix.length).split('/')
      let name
      if (parts.length === 1) name = parts[0].replace(/\.rs$/, '')
      else if (parts.length === 2 && parts[1] === 'main.rs') name = parts[0]
      else continue
      if (!targets.has(path)) targets.set(path, { name, path, test: kind === 'test', doctest: false, bench: false, doc: false, harness: true })
    }
  }
  return [...targets.values()].sort((a, b) => a.path.localeCompare(b.path))
}

export const assertRust011TargetPolicy = (original, normalized, files, root) => {
  for (const [label, document] of [['original', original], ['normalized', normalized]]) {
    const packageTable = document?.package ?? {}
    if (document?.bin?.length > 0 || document?.bench?.length > 0) fail(`${label} contains unsupported binary/benchmark targets`)
    if (packageTable.build !== undefined && packageTable.build !== false) fail(`${label} contains unsupported build-script policy`)
    if (packageTable.autolib === false && document.lib === undefined) fail(`${label} disables inferred library target`)
    if (packageTable.autotests === false && (!Array.isArray(document.test) || document.test.length === 0)) fail(`${label} disables inferred test targets`)
    if (packageTable.autoexamples === false && (!Array.isArray(document.example) || document.example.length === 0)) fail(`${label} disables inferred example targets`)
  }
  const originalLib = effectiveLibraryTarget(original, 'Rust original')
  const normalizedLib = effectiveLibraryTarget(normalized, 'Rust normalized')
  requireEqual(canonicalJson(originalLib), canonicalJson(normalizedLib), 'Rust original/normalized library target mismatch')
  for (const kind of ['example', 'test']) {
    requireEqual(canonicalJson(effectiveAuxiliaryTargets(original, kind, files, root, 'Rust original')), canonicalJson(effectiveAuxiliaryTargets(normalized, kind, files, root, 'Rust normalized')), `Rust original/normalized ${kind} target mismatch`)
  }
}

// crates.io 0.11.0 and 0.12.0 were built with Prost 0.14.4; each version's
// profile fixes the exact pin its manifest must carry.
export const assertRust011ManifestProfile = (document, label, expectedVersion) => {
  const expectedProst = rustArchiveProfile(expectedVersion).prost
  const packageTable = document?.package
  if (packageTable === null || typeof packageTable !== 'object') fail(`${label} semantic package table is missing`)
  requireEqual(packageTable.name, CRATE_NAME, `${label} package name mismatch`)
  requireEqual(packageTable.version, expectedVersion, `${label} package version mismatch`)
  requireEqual(packageTable.license, RUST_011_LICENSE_PROFILE, `${label} license mismatch`)
  requireEqual(packageTable.repository, 'https://github.com/elsoul/erpc-sdk', `${label} repository mismatch`)
  requireEqual(packageTable.edition, '2024', `${label} edition mismatch`)
  requireEqual(packageTable['rust-version'], '1.85', `${label} MSRV mismatch`)
  requireEqual(JSON.stringify(packageTable.publish), JSON.stringify(['crates-io']), `${label} publish target mismatch`)
  sameMemberSet(packageTable.include ?? [], rust011ManifestIncludes, `${label} include`)
  const prost = document.dependencies?.prost
  const prostTypes = document.dependencies?.['prost-types']
  requireEqual(prost?.version, expectedProst, `${label} Prost version is not exact`)
  requireEqual(prost?.['default-features'], false, `${label} Prost default-features is not exact`)
  requireEqual(JSON.stringify(prost?.features), JSON.stringify(['derive', 'std']), `${label} Prost features are not exact`)
  requireEqual(prostTypes?.version, expectedProst, `${label} prost-types version is not exact`)
  requireEqual(prostTypes?.['default-features'], false, `${label} prost-types default-features is not exact`)
  requireEqual(JSON.stringify(prostTypes?.features), JSON.stringify(['std']), `${label} prost-types features are not exact`)
  return packageTable
}
