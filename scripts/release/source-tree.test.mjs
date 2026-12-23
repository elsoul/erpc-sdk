import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { findLocalCargoPackage } from './cargo-manifest.mjs'
import { CURRENT_RUST_VERSION } from './constants.mjs'
import { readReleaseData, validateReleaseData } from './source-tree.mjs'
import { root } from './test-support/verifier.mjs'

test('current tree passes split cohorts while strict aggregate verification fails', async () => {
  const data = await readReleaseData(root.pathname)
  assert.equal(data.cargoVersion, CURRENT_RUST_VERSION)
  assert.equal(data.cargoLockPackage.version, data.cargoVersion)
  assert.equal(validateReleaseData(data, { scope: 'rust', expectedVersion: CURRENT_RUST_VERSION }).version, CURRENT_RUST_VERSION)
  const nonRustVersions = [data.packageJson.version, data.pythonVersion, data.pythonRuntimeVersion, data.rubyVersion, data.rubyLockVersion]
  if (new Set(nonRustVersions).size === 1) assert.equal(validateReleaseData(data, { scope: 'non-rust' }).version, data.packageJson.version)
  else assert.throws(() => validateReleaseData(data, { scope: 'non-rust' }), /Non-Rust package versions differ/)
  if (new Set(nonRustVersions).size === 1 && nonRustVersions[0] === CURRENT_RUST_VERSION) {
    assert.equal(validateReleaseData(data, { scope: 'all' }).version, CURRENT_RUST_VERSION)
  } else {
    assert.throws(() => validateReleaseData(data, { scope: 'all' }), /Package versions differ/)
  }
  const olderNonRust = {
    ...data,
    packageJson: { ...data.packageJson, version: '0.9.1' },
    pythonVersion: '0.9.1',
    pythonRuntimeVersion: '0.9.1',
    rubyVersion: '0.9.1',
    rubyLockVersion: '0.9.1',
  }
  assert.throws(() => validateReleaseData(olderNonRust, { scope: 'all' }), /Package versions differ/)
})

test('Rust verification binds the unique source-free local lock entry and MSRV', async () => {
  const data = await readReleaseData(root.pathname)
  const currentRustVersions = new Set([CURRENT_RUST_VERSION])
  assert.ok(currentRustVersions.has(data.cargoVersion))
  assert.equal((await findLocalCargoPackage(data.cargoLock)).version, data.cargoVersion)
  for (const version of currentRustVersions) {
    const manifest = version === CURRENT_RUST_VERSION
      ? data.cargoManifest
      : data.cargoManifest.replace('license = "MIT AND Apache-2.0"', 'license = "MIT"')
    const transitionFixture = {
      ...data,
      cargoManifest: manifest.replace(/version = "[^"]+"/, `version = "${version}"`),
      cargoVersion: version,
      cargoLockPackage: { ...data.cargoLockPackage, version },
    }
    assert.equal(validateReleaseData(transitionFixture, { scope: 'rust', expectedVersion: version }).version, version)
    assert.throws(() => validateReleaseData({ ...transitionFixture, cargoLockPackage: { ...transitionFixture.cargoLockPackage, version: '0.9.0' } }, { scope: 'rust', expectedVersion: version }), /Cargo\.lock local erpc-sdk version/)
    assert.throws(() => validateReleaseData({
      ...transitionFixture,
      cargoManifest: transitionFixture.cargoManifest.replace('rust-version = "1.85"', 'rust-version = "1.86"'),
      cargoToml: { ...transitionFixture.cargoToml, package: { ...transitionFixture.cargoToml.package, 'rust-version': '1.86' } },
    }, { scope: 'rust', expectedVersion: version }), /Rust source Cargo\.toml MSRV mismatch|Unexpected Rust MSRV/)
    await assert.rejects(() => findLocalCargoPackage(`[[package]]\nname = "erpc-sdk"\nversion = "${version}"\n\n[[package]]\nname = "erpc-sdk"\nversion = "${version}"\n`), /exactly one source-free erpc-sdk/)
  }
  const unsupportedTransition = '9.9.9'
  assert.equal(currentRustVersions.has(unsupportedTransition), false)
  await assert.rejects(
    () => findLocalCargoPackage('[[package]]\nname = "erpc-sdk"\nversion = "0.10.0"\n\n[[package]]\nname = "erpc-sdk"\nversion = "0.10.0"\n'),
    /exactly one source-free erpc-sdk/,
  )
  const historicalLicenseData = {
    ...data,
    cargoManifest: data.cargoManifest.replace(/version = "[^"]+"/, 'version = "0.10.0"').replace('license = "MIT AND Apache-2.0"', 'license = "MIT"'),
    cargoVersion: '0.10.0',
    cargoLockPackage: { ...data.cargoLockPackage, version: '0.10.0' },
    rustSource: { ...data.rustSource, currentShape: false },
    cargoToml: { ...data.cargoToml, package: { ...data.cargoToml.package, version: '0.10.0', license: 'MIT' } },
  }
  assert.throws(() => validateReleaseData(historicalLicenseData, { scope: 'rust', expectedVersion: '0.10.0' }), /Rust source Cargo\.toml package version mismatch|Current Rust source must be 0.11.0/)
  assert.throws(() => validateReleaseData({
    ...historicalLicenseData,
    cargoManifest: historicalLicenseData.cargoManifest.replace('rust-version = "1.85"', 'rust-version = "1.86"'),
    cargoToml: { ...historicalLicenseData.cargoToml, package: { ...historicalLicenseData.cargoToml.package, 'rust-version': '1.86' } },
    }, { scope: 'rust' }), /Rust source Cargo\.toml (?:package version|MSRV) mismatch|Unexpected Rust MSRV/)
  assert.throws(
    () => validateReleaseData({ ...historicalLicenseData, cargoLockPackage: { version: '0.9.0' } }, { scope: 'rust' }),
    /Cargo\.lock local erpc-sdk version|Rust source Cargo\.toml package version/,
  )
})

test('current Rust reader uses parsed manifest and lock identities and rejects mixed-source mutations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-rust-reader-semantics-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'packages'), { recursive: true })
  await cp(new URL('../../packages/rust/', import.meta.url), join(directory, 'packages/rust'), { recursive: true })
  await cp(new URL('../../Cargo.lock', import.meta.url), join(directory, 'Cargo.lock'))
  const manifestPath = join(directory, 'packages/rust/Cargo.toml')
  const lockPath = join(directory, 'Cargo.lock')
  const originalManifest = await readFile(manifestPath, 'utf8')
  const originalLock = await readFile(lockPath, 'utf8')
  const validate = async (manifest, lock = originalLock, expected = CURRENT_RUST_VERSION) => {
    await writeFile(manifestPath, manifest)
    await writeFile(lockPath, lock)
    const data = await readReleaseData(directory, 'rust')
    return () => validateReleaseData(data, { scope: 'rust', expectedVersion: expected })
  }
  for (const name of ['prost', 'prost-types']) {
    const currentPin = `${name} = { version = "=0.14.6"`
    assert.ok(originalManifest.includes(currentPin))
    assert.throws(await validate(originalManifest.replace(currentPin, `${name} = { version = "=0.14.4"`)), /version is not exact/)
  }
  const decoyVersion = originalManifest.replace('description = "Async multi-network Rust SDK for ERPC"', `description = """\nversion = "${CURRENT_RUST_VERSION}"\n"""`).replace(`version = "${CURRENT_RUST_VERSION}"\nedition`, 'version = "9.9.9"\nedition')
  assert.throws(await validate(decoyVersion), new RegExp(`Rust source Cargo\\.toml package version mismatch|Current Rust source must be ${CURRENT_RUST_VERSION}`))
  const mixedManifest = originalManifest.replace(`version = "${CURRENT_RUST_VERSION}"`, 'version = "0.10.0"').replace('license = "MIT AND Apache-2.0"', 'license = "MIT"')
  const mixedLock = originalLock.replace(`name = "erpc-sdk"\nversion = "${CURRENT_RUST_VERSION}"`, 'name = "erpc-sdk"\nversion = "0.10.0"')
  assert.throws(await validate(mixedManifest, mixedLock, '0.10.0'), new RegExp(`Rust source Cargo\\.toml package version mismatch|Current Rust source must be ${CURRENT_RUST_VERSION}`))
  const fakeLock = originalLock.replace(`name = "erpc-sdk"\nversion = "${CURRENT_RUST_VERSION}"`, 'name = "erpc-sdk"\nversion = "0.10.0"').replace('name = "erpc-sdk"\nversion = "0.10.0"', `name = "other"\nextra = """\nname = "erpc-sdk"\nversion = "${CURRENT_RUST_VERSION}"\n"""\nversion = "0.10.0"`)
  await assert.rejects(() => validate(originalManifest, fakeLock), /Cargo\.lock must contain exactly one source-free erpc-sdk/)
  await writeFile(manifestPath, originalManifest)
  await writeFile(lockPath, originalLock)
  await rm(join(directory, 'packages/rust/src/config.rs'))
  const missingSupport = await readReleaseData(directory, 'rust')
  assert.throws(() => validateReleaseData(missingSupport, { scope: 'rust', expectedVersion: CURRENT_RUST_VERSION }), /Rust 0\.11 source is missing src\/config\.rs/)
  await writeFile(manifestPath, originalManifest.replace(`version = "${CURRENT_RUST_VERSION}"`, `version = "${CURRENT_RUST_VERSION}"\nversion = "0.0.0"`))
  await assert.rejects(() => readReleaseData(directory, 'rust'), /TOML/)
})

test('Rust source verification accepts the resolved Prost notice and rejects the published 0.14.4 notice', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-rust-source-notice-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'packages'), { recursive: true })
  await cp(new URL('../../packages/rust/', import.meta.url), join(directory, 'packages/rust'), { recursive: true })
  await cp(new URL('../../Cargo.lock', import.meta.url), join(directory, 'Cargo.lock'))
  const validate = data => validateReleaseData(data, { scope: 'rust', expectedVersion: CURRENT_RUST_VERSION })
  assert.equal(validate(await readReleaseData(directory, 'rust')).version, CURRENT_RUST_VERSION)
  await cp(new URL('../tests/fixtures/erpc-sdk-0.12.0.THIRD_PARTY_NOTICES.md', import.meta.url), join(directory, 'packages/rust/THIRD_PARTY_NOTICES.md'))
  const published = await readReleaseData(directory, 'rust')
  assert.throws(() => validate(published), /Rust 0\.11 source hash mismatch for THIRD_PARTY_NOTICES\.md/)
})

test('Rust source verification binds the cert.rs hash and the swqos files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-rust-source-swqos-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'packages'), { recursive: true })
  await cp(new URL('../../packages/rust/', import.meta.url), join(directory, 'packages/rust'), { recursive: true })
  await cp(new URL('../../Cargo.lock', import.meta.url), join(directory, 'Cargo.lock'))
  const validate = data => validateReleaseData(data, { scope: 'rust', expectedVersion: CURRENT_RUST_VERSION })
  const certPath = join(directory, 'packages/rust/src/swqos/cert.rs')
  const cert = await readFile(certPath, 'utf8')
  const untouched = await readReleaseData(directory, 'rust')
  assert.equal(validate(untouched).version, CURRENT_RUST_VERSION)
  await writeFile(certPath, `${cert}// changed\n`)
  const tampered = await readReleaseData(directory, 'rust')
  assert.throws(() => validate(tampered), /Rust 0\.11 source hash mismatch for src\/swqos\/cert\.rs/)
  await writeFile(certPath, cert)
  await rm(join(directory, 'packages/rust/src/swqos/client.rs'))
  const missing = await readReleaseData(directory, 'rust')
  assert.throws(() => validate(missing), /Rust 0\.11 source is missing src\/swqos\/client\.rs/)
})
