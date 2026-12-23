// The version check of a checkout: the five packages must agree on the version, and carry the
// licences and files a release needs.

import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { rubyLockVersion } from '../../registry/ruby-lockfile.mjs'
import {
  assertRust011ManifestProfile,
  findLocalCargoPackage,
  parseCargoToml,
  rust011ManifestIncludes,
  sameMemberSet,
} from './cargo-manifest.mjs'
import { fail, requireEqual, requireStableVersion, sha256Hex, STABLE_VERSION } from './checks.mjs'
import {
  CRATE_NAME,
  CURRENT_RUST_VERSION,
  RELEASE_SCOPES,
  RELEASE_SET_NON_RUST_LICENSE_PROFILE,
  RUST_011_LICENSE_PROFILE,
} from './constants.mjs'
import {
  RUST_011_CLIENT_MODULES,
  RUST_011_SUI_MEMBERS,
  RUST_SOURCE_LICENSE_HASHES,
  rustArchiveProfile,
} from './rust-archive-profiles.mjs'

const collectRegularSourceFiles = async (root, current = root) => {
  const entries = await readdir(current, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const absolute = join(current, entry.name)
    if (entry.isDirectory()) files.push(...await collectRegularSourceFiles(root, absolute))
    else if (entry.isFile()) files.push(absolute.slice(root.length + 1))
  }
  return files
}

const readRustSourceEvidence = async root => {
  const sourceRoot = resolve(root, 'packages/rust')
  const sourceFiles = {}
  const inventory = await collectRegularSourceFiles(sourceRoot)
  for (const relativePath of inventory) sourceFiles[relativePath] = sha256Hex(await readFile(join(sourceRoot, relativePath)))
  let libSource = ''
  if (sourceFiles['src/lib.rs'] !== undefined) libSource = await readFile(join(sourceRoot, 'src/lib.rs'), 'utf8')
  const currentShape = rustArchiveProfile(CURRENT_RUST_VERSION).requiredSourceFiles.every(relativePath => sourceFiles[relativePath] !== undefined) &&
    RUST_011_CLIENT_MODULES.every(module => new RegExp(`^mod ${module};$`, 'm').test(libSource))
  return { sourceRoot, sourceFiles, libSource, currentShape, inventory }
}

export const readReleaseData = async (root, scope = 'all') => {
  if (!RELEASE_SCOPES.includes(scope)) fail(`Unknown release scope ${scope}`)
  const read = relativePath => readFile(resolve(root, relativePath), 'utf8')
  const data = {}
  if (scope === 'all' || scope === 'rust') {
    const [cargoManifest, cargoLock] = await Promise.all([
      read('packages/rust/Cargo.toml'),
      read('Cargo.lock'),
    ])
    data.cargoToml = await parseCargoToml(cargoManifest, 'packages/rust/Cargo.toml')
    data.cargoManifest = cargoManifest
    data.cargoLock = cargoLock
    data.cargoName = data.cargoToml.package?.name
    data.cargoVersion = data.cargoToml.package?.version
    data.cargoLockToml = await parseCargoToml(cargoLock, 'Cargo.lock')
    data.cargoLockPackage = await findLocalCargoPackage(data.cargoLockToml)
    data.rustSource = await readRustSourceEvidence(root)
  }
  if (scope === 'all' || scope === 'non-rust') {
    const [packageJsonSource, pythonManifest, pythonVersionSource, goManifest,
      rubyManifest, rubyVersionSource, rubyLockSource] = await Promise.all([
      read('packages/typescript/package.json'),
      read('packages/python/pyproject.toml'),
      read('packages/python/src/erpc_sdk/__init__.py'),
      read('packages/go/go.mod'),
      read('packages/ruby/erpc-sdk.gemspec'),
      read('packages/ruby/lib/erpc_sdk/version.rb'),
      read('packages/ruby/Gemfile.lock'),
    ])
    data.packageJson = JSON.parse(packageJsonSource)
    data.pythonManifest = pythonManifest
    data.pythonName = pythonManifest.match(/^name = "([^"]+)"$/m)?.[1]
    data.pythonVersion = pythonManifest.match(/^version = "([^"]+)"$/m)?.[1]
    data.pythonRuntimeVersion = pythonVersionSource.match(
      /^__version__ = "([^"]+)"$/m,
    )?.[1]
    data.goManifest = goManifest
    data.goModule = goManifest.match(/^module (\S+)$/m)?.[1]
    data.rubyManifest = rubyManifest
    data.rubyName = rubyManifest.match(/^\s*spec\.name = "([^"]+)"$/m)?.[1]
    data.rubyVersion = rubyVersionSource.match(/^\s*VERSION = "([^"]+)"$/m)?.[1]
    data.rubyLockVersion = rubyLockVersion(rubyLockSource)
  }
  return data
}

const validateRust011Source = source => {
  if (source === null || typeof source !== 'object' || typeof source.sourceRoot !== 'string') {
    fail('Rust 0.11 source evidence is missing')
  }
  const profile = rustArchiveProfile(CURRENT_RUST_VERSION)
  for (const relativePath of profile.requiredSourceFiles) {
    if (source.sourceFiles?.[relativePath] === undefined) fail(`Rust 0.11 source is missing ${relativePath}`)
  }
  for (const [relativePath, expectedHash] of Object.entries(RUST_SOURCE_LICENSE_HASHES)) {
    requireEqual(source.sourceFiles?.[relativePath], expectedHash, `Rust 0.11 source hash mismatch for ${relativePath}`)
  }
  for (const module of RUST_011_CLIENT_MODULES) {
    const relativePath = `src/${module}.rs`
    if (source.sourceFiles?.[relativePath] === undefined) fail(`Rust 0.11 source is missing ${relativePath}`)
    if (!new RegExp(`^\\s*mod\\s+${module}\\s*;\\s*(?:\\/\\/.*)?$`, 'm').test(source.libSource ?? '')) fail(`Rust 0.11 lib.rs is missing ${module}`)
  }
  for (const relativePath of RUST_011_SUI_MEMBERS) {
    if (source.sourceFiles?.[relativePath] === undefined) fail(`Rust 0.11 source is missing ${relativePath}`)
  }
  for (const relativePath of [...profile.examples, ...profile.tests]) {
    if (source.sourceFiles?.[relativePath] === undefined) fail(`Rust 0.11 source is missing ${relativePath}`)
  }
  return source
}

const validateRust = (data, expectedVersion) => {
  const manifest = data.cargoToml
  if (manifest === null || typeof manifest !== 'object' || manifest.package === undefined) fail('Rust Cargo.toml semantic package table is missing')
  assertRust011ManifestProfile(manifest, 'Rust source Cargo.toml', CURRENT_RUST_VERSION)
  const packageTable = manifest.package
  requireEqual(packageTable.name, CRATE_NAME, 'Unexpected Rust crate package name')
  requireEqual(packageTable.version, data.cargoVersion, 'Parsed Rust package version mirror mismatch')
  requireEqual(data.cargoName, packageTable.name, 'Parsed Rust package name mirror mismatch')
  if (!STABLE_VERSION.test(packageTable.version ?? '')) fail('Unexpected Rust crate version')
  requireEqual(packageTable.version, CURRENT_RUST_VERSION, `Current Rust source must be ${CURRENT_RUST_VERSION}`)
  requireEqual(data.cargoLockPackage?.name, CRATE_NAME, 'Cargo.lock local erpc-sdk package name mismatch')
  requireEqual(data.cargoLockPackage?.version, packageTable.version, 'Cargo.lock local erpc-sdk version must match Cargo.toml')
  if (expectedVersion !== undefined) requireEqual(packageTable.version, expectedVersion, `Rust crate version ${packageTable.version} must match expected version ${expectedVersion}`)
  requireEqual(packageTable.repository, 'https://github.com/elsoul/erpc-sdk', 'Unexpected Rust crate repository')
  requireEqual(packageTable['rust-version'], '1.85', 'Unexpected Rust MSRV')
  requireEqual(packageTable.edition, '2024', 'Unexpected Rust edition')
  requireEqual(JSON.stringify(packageTable.publish), JSON.stringify(['crates-io']), 'The Rust crate must be restricted to crates.io')
  requireEqual(packageTable.license, RUST_011_LICENSE_PROFILE, 'Unexpected Rust crate license')
  sameMemberSet(packageTable.include ?? [], rust011ManifestIncludes, 'Rust 0.11 package include')
  validateRust011Source(data.rustSource)
}

const validateNonRust = (data, expectedVersion) => {
  const packageVersion = data.packageJson.version
  requireEqual(
    data.packageJson.name,
    '@elsoul/erpc-sdk',
    'Unexpected npm package name',
  )
  requireEqual(data.pythonName, 'erpc-sdk', 'Unexpected PyPI package name')
  requireEqual(
    data.goModule,
    'github.com/elsoul/erpc-sdk/packages/go',
    'Unexpected Go module path',
  )
  requireEqual(data.rubyName, 'erpc-sdk', 'Unexpected RubyGems package name')
  requireEqual(data.packageJson.license, RELEASE_SET_NON_RUST_LICENSE_PROFILE, 'Unexpected npm package license')
  if (!STABLE_VERSION.test(packageVersion ?? '')) {
    fail('Unexpected npm package version')
  }
  if (expectedVersion !== undefined) {
    requireEqual(
      packageVersion,
      expectedVersion,
      `Non-Rust package version ${packageVersion} must match expected version ${expectedVersion}`,
    )
  }
  if (
    data.pythonVersion !== packageVersion ||
    data.pythonRuntimeVersion !== packageVersion ||
    data.rubyVersion !== packageVersion ||
    data.rubyLockVersion !== packageVersion
  ) {
    fail(
      `Non-Rust package versions differ: npm=${packageVersion}, ` +
        `PyPI=${data.pythonVersion}, Python runtime=${data.pythonRuntimeVersion}, ` +
        `RubyGems=${data.rubyVersion}, Ruby Gemfile.lock=${data.rubyLockVersion}`,
    )
  }
  if (data.packageJson.publishConfig?.access !== 'public') {
    fail('The npm package must publish with public access')
  }
  if (
    data.packageJson.publishConfig?.registry !== 'https://registry.npmjs.org/'
  ) {
    fail('Unexpected npm registry')
  }
  if (
    data.packageJson.repository?.url !==
    'git+https://github.com/elsoul/erpc-sdk.git'
  ) {
    fail('The repository URL must match the public GitHub repository')
  }
  if (data.packageJson.repository?.directory !== 'packages/typescript') {
    fail('Unexpected npm package repository directory')
  }
  if (!/^requires-python = ">=3\.11"$/m.test(data.pythonManifest)) {
    fail('Unexpected minimum Python version')
  }
  if (!/^license = "MIT AND Apache-2\.0 AND BSD-3-Clause"$/m.test(data.pythonManifest) && !/^license = \{ file = "LICENSE" \}$/m.test(data.pythonManifest)) {
    fail('Unexpected Python package license')
  }
  if (
    !/^Repository = "https:\/\/github\.com\/elsoul\/erpc-sdk"$/m.test(
      data.pythonManifest,
    )
  ) {
    fail('Unexpected Python package repository')
  }
  if (!/^go 1\.26\.0$/m.test(data.goManifest)) {
    fail('Unexpected minimum Go version')
  }
  if (!/^\s*spec\.required_ruby_version = ">= 3\.1"$/m.test(data.rubyManifest)) {
    fail('Unexpected minimum Ruby version')
  }
  if (!/^\s*spec\.licenses = \["MIT", "Apache-2\.0", "BSD-3-Clause"\]$/m.test(data.rubyManifest) && !/^\s*spec\.license = "MIT"$/m.test(data.rubyManifest)) {
    fail('Unexpected Ruby gem license')
  }
  if (
    !/^\s*"source_code_uri" => "https:\/\/github\.com\/elsoul\/erpc-sdk",$/m.test(
      data.rubyManifest,
    )
  ) {
    fail('Unexpected Ruby gem repository')
  }
  if (!/^\s*"rubygems_mfa_required" => "true"$/m.test(data.rubyManifest)) {
    fail('The Ruby gem must require MFA')
  }
}

/** Validate one of the three supported release cohorts. */
export function validateReleaseData(data, options = {}) {
  const { expectedVersion, scope = 'all', tag } = options
  if (!RELEASE_SCOPES.includes(scope)) fail(`Unknown release scope ${scope}`)
  if (expectedVersion !== undefined) {
    requireStableVersion(expectedVersion, 'Expected version')
  }
  if (tag !== undefined && scope !== 'all') {
    fail('An aggregate release tag cannot be combined with a split scope')
  }

  if (scope === 'rust') {
    validateRust(data, expectedVersion)
    return { scope, version: data.cargoVersion }
  }

  validateNonRust(data, expectedVersion)
  if (scope === 'non-rust') {
    return { scope, version: data.packageJson.version }
  }

  validateRust(data)
  const versions = [
    data.packageJson.version,
    data.cargoVersion,
    data.pythonVersion,
    data.pythonRuntimeVersion,
    data.rubyVersion,
    data.rubyLockVersion,
  ]
  if (new Set(versions).size !== 1) {
    fail(
      `Package versions differ: npm=${data.packageJson.version}, ` +
        `crates.io=${data.cargoVersion}, PyPI=${data.pythonVersion}, ` +
        `Python runtime=${data.pythonRuntimeVersion}, RubyGems=${data.rubyVersion}, ` +
        `Ruby Gemfile.lock=${data.rubyLockVersion}`,
    )
  }
  if (expectedVersion !== undefined) {
    requireEqual(
      data.packageJson.version,
      expectedVersion,
      `Aggregate package version ${data.packageJson.version} must match expected version ${expectedVersion}`,
    )
  }
  if (tag !== undefined) {
    requireEqual(
      tag,
      `v${data.packageJson.version}`,
      `Release tag ${tag} must match package version v${data.packageJson.version}`,
    )
  }
  return { scope, version: data.packageJson.version }
}
