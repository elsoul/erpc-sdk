import './recovery-0120-controller.test.mjs'
import './recovery-0120-evidence.test.mjs'
import './recovery-0120-github.test.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { recovery0120 } from './recovery-0120-context.mjs'
import {
  FOUNDATION_GO_TAG,
  FOUNDATION_RELEASE_TITLE,
  FOUNDATION_RUST_SHA256,
  FOUNDATION_RUST_SOURCE,
  FOUNDATION_TAG,
  FOUNDATION_VERSION,
  CURRENT_RUST_VERSION,
  PUBLICATION_RECOVERY_MODE,
  PUBLICATION_RECOVERY_SOURCE_M,
  PUBLICATION_FINISH_C1_SOURCE,
  PUBLICATION_RECOVERY_PLAN_SHA256,
  PUBLICATION_RECOVERY_PREPARED_RUN_ID,
  PUBLICATION_RECOVERY_PREPARED_RUN_ATTEMPT,
  PUBLICATION_RECOVERY_BUNDLE_ARTIFACT_ID,
  PUBLICATION_RECOVERY_BINDING_ARTIFACT_ID,
  PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID,
  PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ATTEMPT,
  PUBLICATION_RECOVERY_NPM_SHA256,
  PUBLICATION_RECOVERY_RUBYGEMS_SHA256,
  PUBLICATION_RECOVERY_PYPI_WHEEL_SHA256,
  PUBLICATION_RECOVERY_PYPI_SDIST_SHA256,
  PUBLICATION_RECOVERY_ALLOWED_DELTA,
  RUST_011_CLIENT_MODULES,
  RUST_011_LICENSE_HASHES,
  RUST_011_REUSE_SHA256,
  RUST_011_REUSE_SIZE,
  RUST_011_REUSE_SOURCE,
  RUST_011_REQUIRED_EXAMPLES,
  RUST_011_REQUIRED_TESTS,
  RUST_011_SUI_MEMBERS,
  RUST_ARCHIVE_PROFILES,
  RUST_SOURCE_LICENSE_HASHES,
  RELEASE_SET_ARTIFACT_KINDS,
  RELEASE_SET_KIND,
  RELEASE_SET_PUBLIC_ASSET_ROLES,
  RELEASE_SET_NON_RUST_LICENSE_PROFILE,
  RELEASE_SET_NON_RUST_PROFILE,
  RELEASE_SET_SCHEMA_VERSION,
  buildReleaseSetPlan,
  classifyReleaseSetPreflight,
  buildFoundationPlan,
  buildGoInventory,
  classifyRegistryResponse,
  classifyFoundationRegistryResponse,
  canonicalJson,
  describeFoundationArtifacts,
  findLocalCargoPackage,
  parseReleaseArguments,
  prepareReleaseSetBundle,
  readReleaseData,
  sha256Hex,
  validateReleaseData,
  validateFoundationWorkflowContext,
  validateFoundationPreparationMetadata,
  validateFoundationPlan,
  validateFoundationArtifactDescriptor,
  validateFoundationPyPIResponse,
  ingestReleaseSetBundle,
  inspectReleaseSetArtifactBytes,
  inspectReleaseSetRubyGemBytes,
  inspectReleaseSetRustArchiveBytes,
  inspectRust011Archive,
  observeNpmRelease,
  observePyPIRelease,
  observeRubyGemsRelease,
  observeGoModule,
  observeGitHubRelease,
  observeRustArtifact,
  parseReleaseSetChecksums,
  releaseSetPlanDigest,
  sha256File,
  validateReleaseSetContext,
  validateReleaseSetCIEvidence,
  validateReleaseSetTemplateIdentity,
  validateReleaseSetPlan,
  validateReleaseSetPreparationBinding,
  validateReleaseSetPreparationMetadata,
  buildPublicationRecoveryContext,
  buildPublicationFinishContext,
  validatePublicationRecoveryRuntimeContext,
  validatePublicationRecoveryContext,
  validatePublicationRecoveryStagingCheckpoint,
  validatePublicationRecoveryOriginalPublication,
  classifyPublicationRecoveryPreflight,
  validatePublicationRecoveryReceipt,
  validatePublicationRecoveryTagTargets,
  selectFoundationCIRun,
  validateFoundationCIProof,
  validateWorkflowContext,
  verifyArchiveContents,
  verifyFoundationBundle,
  verifyFoundationProofSet,
  verifyReleaseSetArtifactZip,
  verifyReleaseSetPreparation,
} from './verify-release.mjs'

const root = new URL('../', import.meta.url)
const sha = 'a'.repeat(40)
const hash = 'b'.repeat(64)
const RELEASE_USER_AGENT = 'erpc-sdk-release-verification (https://github.com/elsoul/erpc-sdk)'
const execFileAsync = promisify(execFile)
const verifierPath = new URL('./verify-release.mjs', import.meta.url)

const runVerifierCli = (arguments_, environment = {}) => execFileAsync(
  process.execPath,
  [verifierPath.pathname, ...arguments_],
  { env: { ...process.env, ...environment } },
)

const dedent = source => {
  const lines = source.split(/\r?\n/)
  const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.match(/^\s*/)[0].length))
  return lines.map(line => line.slice(indent)).join('\n')
}

const extractWorkflowRunBlock = (workflow, stepName) => {
  const step = workflow.slice(workflow.indexOf(`- name: ${stepName}`))
  const runStart = step.indexOf('run: |')
  const afterRun = step.slice(runStart + 'run: |'.length + 1)
  return dedent(afterRun.slice(0, afterRun.indexOf('\n      - name:')))
}

const extractWorkflowFragment = (workflow, stepName, startMarker, endMarker) => {
  const block = extractWorkflowRunBlock(workflow, stepName)
  const start = block.indexOf(startMarker)
  assert.notEqual(start, -1, `missing workflow fragment start ${startMarker}`)
  const end = endMarker === undefined ? block.length : block.indexOf(endMarker, start)
  assert.notEqual(end, -1, `missing workflow fragment end ${endMarker}`)
  return block.slice(start, end)
}

const extractWorkflowHeredoc = (workflow, marker, terminator) => {
  const start = workflow.indexOf(marker)
  assert.notEqual(start, -1, `missing workflow heredoc ${marker}`)
  const bodyStart = workflow.indexOf('\n', start) + 1
  const endMatch = workflow.slice(bodyStart).match(new RegExp(`\\n\\s*${terminator}\\s*(?:\\n|$)`))
  assert.notEqual(endMatch, null, `unterminated workflow heredoc ${marker}`)
  return dedent(workflow.slice(bodyStart, bodyStart + endMatch.index))
}

const extractWorkflowCurlInvocations = workflow => {
  const lines = workflow.split(/\r?\n/)
  const invocations = []
  for (let index = 0; index < lines.length; index += 1) {
    const firstLine = lines[index].trim()
    if (
      !firstLine.startsWith('HTTP_STATUS="$(curl ') &&
      !firstLine.startsWith('curl ')
    ) {
      continue
    }
    const command = [firstLine]
    while (command.at(-1).endsWith('\\')) {
      index += 1
      assert.notEqual(lines[index], undefined, 'truncated workflow curl invocation')
      command.push(lines[index].trim())
    }
    invocations.push(command.join('\n'))
  }
  return invocations
}

const validContext = () => ({
  repository: 'elsoul/erpc-sdk',
  repositoryId: '1429568627',
  eventName: 'workflow_dispatch',
  eventRef: 'refs/heads/main',
  eventSha: sha,
  expectedCommit: sha,
  checkoutHead: sha,
  expectedVersion: '0.10.0',
  publish: false,
  approvedSha256: '',
})

const validArchive = () => ({
  fileList: [
    'erpc-sdk-0.10.0/',
    'erpc-sdk-0.10.0/.cargo_vcs_info.json',
    'erpc-sdk-0.10.0/Cargo.toml',
    'erpc-sdk-0.10.0/LICENSE',
    'erpc-sdk-0.10.0/README.md',
    'erpc-sdk-0.10.0/src/bitcoin.rs',
    'erpc-sdk-0.10.0/tests/bitcoin.rs',
  ].join('\n'),
  manifest: '[package]\nname = "erpc-sdk"\nversion = "0.10.0"\n',
  vcsInfo: JSON.stringify({
    git: { sha1: sha, dirty: false },
    path_in_vcs: 'packages/rust',
  }),
  expectedVersion: '0.10.0',
  expectedCommit: sha,
})

test('release argument parser supports all explicit cohorts and preserves tags', () => {
  assert.deepEqual(parseReleaseArguments([]), {
    expectedVersion: undefined,
    scope: 'all',
    tag: undefined,
  })
  assert.deepEqual(parseReleaseArguments([`v${FOUNDATION_VERSION}`]), {
    expectedVersion: undefined,
    scope: 'all',
    tag: `v${FOUNDATION_VERSION}`,
  })
  assert.deepEqual(parseReleaseArguments(['--scope', 'rust', '--expected-version', '0.10.0']), {
    expectedVersion: '0.10.0',
    scope: 'rust',
    tag: undefined,
  })
  assert.deepEqual(parseReleaseArguments(['non-rust']), {
    expectedVersion: undefined,
    scope: 'non-rust',
    tag: undefined,
  })
  assert.deepEqual(parseReleaseArguments(['rust', '0.10.0']), {
    expectedVersion: '0.10.0',
    scope: 'rust',
    tag: undefined,
  })
  assert.deepEqual(parseReleaseArguments([`--scope=all`, `--expected-version=${FOUNDATION_VERSION}`]), {
    expectedVersion: FOUNDATION_VERSION,
    scope: 'all',
    tag: undefined,
  })
})

test('release argument parser rejects unknown, duplicate, and conflicting inputs', () => {
  for (const arguments_ of [
    ['--unknown'],
    ['--scope', 'wat'],
    ['--scope', 'rust', '--scope', 'rust'],
    ['--expected-version', '0.10.0', '--expected-version', '0.10.0'],
    ['--scope', 'rust', 'v0.10.0'],
    ['rust', 'non-rust'],
    ['--expected-version', '0.10.0-beta.1'],
    ['v0.10.0-beta.1'],
  ]) {
    assert.throws(() => parseReleaseArguments(arguments_))
  }
})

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
  const projectedFoundation = {
    ...data,
    packageJson: { ...data.packageJson, version: FOUNDATION_VERSION },
    pythonVersion: FOUNDATION_VERSION,
    pythonRuntimeVersion: FOUNDATION_VERSION,
    rubyVersion: FOUNDATION_VERSION,
    rubyLockVersion: FOUNDATION_VERSION,
  }
  assert.throws(() => validateReleaseData(projectedFoundation, { scope: 'all' }), /Package versions differ/)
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
  await cp(new URL('../packages/rust/', import.meta.url), join(directory, 'packages/rust'), { recursive: true })
  await cp(new URL('../Cargo.lock', import.meta.url), join(directory, 'Cargo.lock'))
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
  await cp(new URL('../packages/rust/', import.meta.url), join(directory, 'packages/rust'), { recursive: true })
  await cp(new URL('../Cargo.lock', import.meta.url), join(directory, 'Cargo.lock'))
  const validate = data => validateReleaseData(data, { scope: 'rust', expectedVersion: CURRENT_RUST_VERSION })
  assert.equal(validate(await readReleaseData(directory, 'rust')).version, CURRENT_RUST_VERSION)
  await cp(new URL('./tests/fixtures/erpc-sdk-0.12.0.THIRD_PARTY_NOTICES.md', import.meta.url), join(directory, 'packages/rust/THIRD_PARTY_NOTICES.md'))
  const published = await readReleaseData(directory, 'rust')
  assert.throws(() => validate(published), /Rust 0\.11 source hash mismatch for THIRD_PARTY_NOTICES\.md/)
})

test('workflow guard rejects hostile repository, event, ref, source, version, and hash fixtures', () => {
  validateWorkflowContext(validContext())
  for (const field of ['repository', 'repositoryId', 'eventName', 'eventRef', 'eventSha', 'expectedCommit', 'checkoutHead']) {
    const fixture = validContext()
    fixture[field] = field === 'repositoryId' ? '1' : field === 'eventName' ? 'push' : field === 'eventRef' ? 'refs/heads/codex/bad' : 'c'.repeat(40)
    assert.throws(() => validateWorkflowContext(fixture), new RegExp(field === 'repository' ? 'Unexpected repository' : field === 'repositoryId' ? 'Unexpected repository ID' : field === 'eventName' ? 'manually dispatched' : field === 'eventRef' ? 'main' : 'commit'))
  }
  for (const expectedVersion of ['0.10', '0.10.0-beta.1', '']) {
    assert.throws(() => validateWorkflowContext({ ...validContext(), expectedVersion }))
  }
  assert.throws(() => validateWorkflowContext({ ...validContext(), publish: true }), /approved crate hash/)
  assert.throws(() => validateWorkflowContext({ ...validContext(), approvedSha256: 'bad' }), /64-character/)
  assert.throws(() => validateWorkflowContext({ ...validContext(), publish: 'yes' }), /boolean/)
})

test('foundation workflow guard binds an exact main dispatch and fixed 0.9.1 cohort', () => {
  validateFoundationWorkflowContext({
    repository: 'elsoul/erpc-sdk',
    repositoryId: '1429568627',
    eventName: 'workflow_dispatch',
    eventRef: 'refs/heads/main',
    eventSha: sha,
    expectedCommit: sha,
    checkoutHead: sha,
    checkoutStatus: '',
    expectedVersion: FOUNDATION_VERSION,
    mode: 'prepare',
    workflowRef: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main',
    workflowSha: sha,
  })
  for (const mutation of [
    { eventName: 'push' },
    { eventRef: 'refs/heads/feature' },
    { expectedVersion: '0.9.0' },
    { mode: 'other' },
  ]) {
    assert.throws(() => validateFoundationWorkflowContext({
      repository: 'elsoul/erpc-sdk',
      repositoryId: '1429568627',
      eventName: 'workflow_dispatch',
      eventRef: 'refs/heads/main',
      eventSha: sha,
      expectedCommit: sha,
      checkoutHead: sha,
      checkoutStatus: '',
      expectedVersion: FOUNDATION_VERSION,
      mode: 'prepare',
      workflowRef: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main',
      workflowSha: sha,
      ...mutation,
    }))
  }
})

const publicationRecoveryRuntimeFixture = () => {
  const control = 'c'.repeat(40)
  return {
    mode: PUBLICATION_RECOVERY_MODE,
    repository: 'elsoul/erpc-sdk',
    repositoryId: '1429568627',
    eventName: 'workflow_dispatch',
    eventRef: 'refs/heads/main',
    eventSha: control,
    expectedControlCommit: control,
    checkoutHead: control,
    checkoutStatus: '',
    workflowRef: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main',
    workflowSha: control,
    mainSha: control,
    sourceM: PUBLICATION_RECOVERY_SOURCE_M,
    sourceMAncestor: true,
    deltaPaths: [...PUBLICATION_RECOVERY_ALLOWED_DELTA],
  }
}

const publicationRecoveryContextFixture = () => buildPublicationRecoveryContext({
  runtime: publicationRecoveryRuntimeFixture(),
  preparation: {
    sourceCommit: PUBLICATION_RECOVERY_SOURCE_M,
    runId: PUBLICATION_RECOVERY_PREPARED_RUN_ID,
    runAttempt: PUBLICATION_RECOVERY_PREPARED_RUN_ATTEMPT,
    artifactId: PUBLICATION_RECOVERY_BUNDLE_ARTIFACT_ID,
    bindingArtifactId: PUBLICATION_RECOVERY_BINDING_ARTIFACT_ID,
    planSha256: PUBLICATION_RECOVERY_PLAN_SHA256,
  },
  originalPublication: {
    runId: PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID,
    runAttempt: PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ATTEMPT,
    sourceCommit: PUBLICATION_RECOVERY_SOURCE_M,
    workflowPath: '.github/workflows/release.yml',
    status: 'completed',
    conclusion: 'failure',
    jobOutcomes: [
      { id: 120939149010, run_id: Number(PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID), run_attempt: 1, status: 'completed', conclusion: 'failure', steps: [{ name: 'Publish exact npm archive once when absent', conclusion: 'success' }, { name: 'Observe npm public bytes, provenance, and consumers', conclusion: 'failure' }] },
      { id: 120939149000, run_id: Number(PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID), run_attempt: 1, status: 'completed', conclusion: 'failure', steps: [{ name: 'Publish exact missing PyPI files with the pinned trusted publisher', conclusion: 'skipped' }, { name: 'Observe PyPI files, attestations, and consumers', conclusion: 'failure' }] },
      { id: 120939148972, run_id: Number(PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID), run_attempt: 1, status: 'completed', conclusion: 'success', steps: [{ name: 'Publish the exact reviewed gem once', conclusion: 'success' }] },
    ],
    outcomes: { npmPublished: true, rubygemsPublished: true, pypiUploadAttempted: false, pypiBeforeUploadFailure: true, npmObserverFailure: true, npmJobConclusion: 'failure', npmUploadStepConclusion: 'success', npmObserverStepConclusion: 'failure', rubygemsJobConclusion: 'success', rubygemsUploadStepConclusion: 'success', pypiJobConclusion: 'failure', pypiUploadStepConclusion: 'skipped', pypiObserverStepConclusion: 'failure' },
  },
  recoveryRun: { runId: '90001', runAttempt: '1' },
  ciProof: { sourceCommit: 'c'.repeat(40), conclusion: 'success' },
  sourceCiProof: { sourceCommit: PUBLICATION_RECOVERY_SOURCE_M, conclusion: 'success' },
})

test('publication recovery authenticates C separately from frozen M and rejects hostile identity/delta fixtures', () => {
  const runtime = publicationRecoveryRuntimeFixture()
  assert.deepEqual(validatePublicationRecoveryRuntimeContext(runtime).sourceM, PUBLICATION_RECOVERY_SOURCE_M)
  for (const mutation of [
    { expectedControlCommit: 'd'.repeat(40) },
    { eventSha: 'd'.repeat(40) },
    { workflowSha: 'd'.repeat(40) },
    { mainSha: 'd'.repeat(40) },
    { sourceM: 'e'.repeat(40) },
    { sourceMAncestor: false },
    { deltaPaths: ['packages/typescript/src/index.ts'] },
    { checkoutStatus: ' M scripts/verify-release.mjs' },
  ]) assert.throws(() => validatePublicationRecoveryRuntimeContext({ ...runtime, ...mutation }))
  const context = publicationRecoveryContextFixture()
  assert.equal(validatePublicationRecoveryContext(context, { requireCiProof: true }).contextSha256, context.contextSha256)
  assert.throws(() => validatePublicationRecoveryContext({ ...context, contextSha256: '0'.repeat(64) }), /context hash mismatch/)
})

test('the authenticated C1 descriptor binds directly to the finish-context schema', () => {
  const baseContext = publicationRecoveryContextFixture()
  const c1Publisher = { sourceCommit: PUBLICATION_FINISH_C1_SOURCE, runId: '40125323722', runAttempt: '1', jobId: '120965821282', ciRunId: '40124707275', ciRunAttempt: '1', ciJobId: '120964818966', pypiArtifactId: '12572796598', contextArtifactId: '12572746281' }
  const finished = buildPublicationFinishContext({ baseContext, runtime: publicationRecoveryRuntimeFixture(), recoveryRun: { runId: '90002', runAttempt: '1' }, ciProof: baseContext.ciProof, sourceCiProof: baseContext.sourceCiProof, c1Publisher })
  assert.equal(validatePublicationRecoveryContext(finished, { requireCiProof: true }).c1Publisher.jobId, '120965821282')
  assert.throws(() => validatePublicationRecoveryContext({ ...finished, c1Publisher: { ...finished.c1Publisher, pypiJobId: finished.c1Publisher.jobId } }, { requireCiProof: true }), /unknown field|C1 publisher descriptor/)
})

test('finish PyPI receipts reject a current-C2 publisher substitution', () => {
  const baseContext = publicationRecoveryContextFixture()
  const c1Publisher = { sourceCommit: PUBLICATION_FINISH_C1_SOURCE, runId: '40125323722', runAttempt: '1', jobId: '120965821282', ciRunId: '40124707275', ciRunAttempt: '1', ciJobId: '120964818966', pypiArtifactId: '12572796598', contextArtifactId: '12572746281' }
  const context = buildPublicationFinishContext({ baseContext, runtime: publicationRecoveryRuntimeFixture(), recoveryRun: { runId: '90003', runAttempt: '1' }, ciProof: baseContext.ciProof, sourceCiProof: baseContext.sourceCiProof, c1Publisher })
  const publisher = { sourceCommit: PUBLICATION_FINISH_C1_SOURCE, publisherRunId: c1Publisher.runId, publisherAttempt: c1Publisher.runAttempt, invocation: 'https://github.com/elsoul/erpc-sdk/actions/runs/40125323722/attempts/1' }
  const receipt = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', planSha256: PUBLICATION_RECOVERY_PLAN_SHA256, preparation: context.preparation, observer: { sourceCommit: context.controlCommit }, recoveryContextSha256: context.contextSha256, auth: { requested: false, uploadAttempted: false }, publishers: { 'erpc_sdk-0.11.0-py3-none-any.whl': publisher } }
  assert.equal(validatePublicationRecoveryReceipt(receipt, { kind: 'pypi', context, pypiPublisherSources: { 'erpc_sdk-0.11.0-py3-none-any.whl': PUBLICATION_FINISH_C1_SOURCE } }), receipt)
  assert.throws(() => validatePublicationRecoveryReceipt({ ...receipt, publishers: { 'erpc_sdk-0.11.0-py3-none-any.whl': { ...publisher, sourceCommit: context.controlCommit, publisherRunId: context.recoveryRun.runId, publisherAttempt: context.recoveryRun.runAttempt, invocation: `https://github.com/elsoul/erpc-sdk/actions/runs/${context.recoveryRun.runId}/attempts/${context.recoveryRun.runAttempt}` } } }, { kind: 'pypi', context, pypiPublisherSources: { 'erpc_sdk-0.11.0-py3-none-any.whl': context.controlCommit } }), /C1|outside M\/C1|publisher run|publisher source/)
})

test('recovery YAML control guard executes the actual C/M boundary with no remote effects', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Guard C, main, M ancestry, and the four-file delta')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-v2-control-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, '.github/workflows'), { recursive: true }); await mkdir(join(directory, 'scripts'), { recursive: true }); await mkdir(join(directory, 'docs'), { recursive: true })
  for (const file of ['.github/workflows/release.yml', 'scripts/verify-release.mjs', 'scripts/verify-release.test.mjs', 'docs/RELEASING.md']) await writeFile(join(directory, file), 'M\n')
  await execFileAsync('git', ['init', '-q'], { cwd: directory }); await execFileAsync('git', ['config', 'user.email', 'fixture@example.invalid'], { cwd: directory }); await execFileAsync('git', ['config', 'user.name', 'fixture'], { cwd: directory }); await execFileAsync('git', ['add', '.'], { cwd: directory }); await execFileAsync('git', ['commit', '-qm', 'M'], { cwd: directory })
  const sourceM = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: directory })).stdout.trim()
  await writeFile(join(directory, '.github/workflows/release.yml'), 'C\n'); await writeFile(join(directory, 'scripts/verify-release.mjs'), 'C\n'); await writeFile(join(directory, 'scripts/verify-release.test.mjs'), 'C\n'); await writeFile(join(directory, 'docs/RELEASING.md'), 'C\n'); await execFileAsync('git', ['add', '.'], { cwd: directory }); await execFileAsync('git', ['commit', '-qm', 'C'], { cwd: directory })
  const control = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: directory })).stdout.trim(); const binDirectory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-v2-bin-')); const gh = join(binDirectory, 'gh')
  await writeFile(gh, '#!/bin/sh\nif [ "$1" = api ]; then printf "%s\\n" "$CONTROL_COMMIT"; else printf \'{"object":{"sha":"%s"}}\\n\' "$CONTROL_COMMIT"; fi\n'); await chmod(gh, 0o755)
  t.after(() => Promise.all([rm(gh, { force: true }), rm(binDirectory, { recursive: true, force: true })])); const runtime = join(directory, 'runtime.json'); await execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], { cwd: directory, env: { ...process.env, PATH: `${binDirectory}:${process.env.PATH ?? ''}`, CONTROL_COMMIT: control, EVENT_SHA: control, WORKFLOW_SHA: control, WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', SOURCE_M: sourceM, RECOVERY_MODE: 'recover-0.11.0', FOUNDATION_MODE: 'publish', RELEASE_SET_MODE: 'disabled', EXPECTED_VERSION: '0.11.0', EXPECTED_REPOSITORY: 'elsoul/erpc-sdk', EXPECTED_REPOSITORY_ID: '1429568627', RUNNER_TEMP: directory } })
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'recovery-runtime.json'), 'utf8')), { mode: 'recover-0.11.0', repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', eventName: 'workflow_dispatch', eventRef: 'refs/heads/main', eventSha: control, expectedControlCommit: control, checkoutHead: control, checkoutStatus: '', workflowRef: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', workflowSha: control, mainSha: control, sourceM, sourceMAncestor: true, deltaPaths: ['.github/workflows/release.yml', 'docs/RELEASING.md', 'scripts/verify-release.mjs', 'scripts/verify-release.test.mjs'] })
})

test('publication recovery retains terminal original job outcomes and rejects altered publication history', () => {
  const run = { id: Number(PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID), run_attempt: 1, repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, path: '.github/workflows/release.yml', head_branch: 'main', head_sha: PUBLICATION_RECOVERY_SOURCE_M, event: 'workflow_dispatch', status: 'completed', conclusion: 'failure' }
  const jobs = [
    { id: 120939149010, run_id: Number(PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID), run_attempt: 1, name: 'Publish or reuse schema2 npm artifact', status: 'completed', conclusion: 'failure', steps: [{ name: 'Publish exact npm archive once when absent', conclusion: 'success' }, { name: 'Observe npm public bytes, provenance, and consumers', conclusion: 'failure' }] },
    { id: 120939148972, run_id: Number(PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID), run_attempt: 1, name: 'Publish or reuse schema2 RubyGems artifact', status: 'completed', conclusion: 'success', steps: [{ name: 'Publish the exact reviewed gem once', conclusion: 'success' }] },
    { id: 120939149000, run_id: Number(PUBLICATION_RECOVERY_ORIGINAL_PUBLICATION_RUN_ID), run_attempt: 1, name: 'Publish or reuse schema2 PyPI artifacts', status: 'completed', conclusion: 'failure', steps: [{ name: 'Publish exact missing PyPI files with the pinned trusted publisher', conclusion: 'skipped' }, { name: 'Observe PyPI files, attestations, and consumers', conclusion: 'failure' }] },
  ]
  const outcomes = { npmPublished: true, rubygemsPublished: true, pypiUploadAttempted: false, pypiBeforeUploadFailure: true, npmObserverFailure: true, npmJobConclusion: 'failure', npmUploadStepConclusion: 'success', npmObserverStepConclusion: 'failure', rubygemsJobConclusion: 'success', rubygemsUploadStepConclusion: 'success', pypiJobConclusion: 'failure', pypiUploadStepConclusion: 'skipped', pypiObserverStepConclusion: 'failure' }
  assert.equal(validatePublicationRecoveryOriginalPublication({ run, jobs, outcomes }).jobs, 3)
  assert.throws(() => validatePublicationRecoveryOriginalPublication({ run: { ...run, head_sha: 'd'.repeat(40) }, jobs, outcomes }), /source mismatch/)
  assert.throws(() => validatePublicationRecoveryOriginalPublication({ run, jobs, outcomes: { ...outcomes, pypiUploadAttempted: true } }), /unexpectedly uploaded/)
})

test('publication recovery preflight rejects false absence/conflicts and permits only verified missing PyPI bytes', () => {
  const readOnly = { state: 'observed', auth: { requested: false, uploadAttempted: false }, publisher: { sourceCommit: PUBLICATION_RECOVERY_SOURCE_M }, observedSha256: PUBLICATION_RECOVERY_NPM_SHA256, preparation: { sourceCommit: PUBLICATION_RECOVERY_SOURCE_M } }
  const ruby = { ...readOnly, observedSha256: PUBLICATION_RECOVERY_RUBYGEMS_SHA256 }
  const rust = { ...readOnly, observedSha256: RUST_011_REUSE_SHA256, publisher: { sourceCommit: RUST_011_REUSE_SOURCE }, mode: 'reuse', version: '0.11.0', archive: { sourceCommit: RUST_011_REUSE_SOURCE }, preparation: { sourceCommit: PUBLICATION_RECOVERY_SOURCE_M } }
  const absent = classifyPublicationRecoveryPreflight({ npm: readOnly, rubygems: ruby, rust, pypi: { state: 'absent', absenceGate: true, missing: ['erpc_sdk-0.11.0-py3-none-any.whl', 'erpc_sdk-0.11.0.tar.gz'], existing: [] } })
  assert.deepEqual(absent.missing, ['erpc_sdk-0.11.0-py3-none-any.whl', 'erpc_sdk-0.11.0.tar.gz'])
  assert.throws(() => classifyPublicationRecoveryPreflight({ npm: readOnly, rubygems: ruby, rust, pypi: { state: 'absent', absenceGate: false, missing: ['erpc_sdk-0.11.0-py3-none-any.whl', 'erpc_sdk-0.11.0.tar.gz'], existing: [] } }), /absence gate/)
  assert.throws(() => classifyPublicationRecoveryPreflight({ npm: { ...readOnly, observedSha256: '0'.repeat(64) }, rubygems: ruby, rust, pypi: { state: 'absent', absenceGate: true, missing: ['erpc_sdk-0.11.0-py3-none-any.whl', 'erpc_sdk-0.11.0.tar.gz'], existing: [] } }), /public bytes mismatch/)
  assert.throws(() => classifyPublicationRecoveryPreflight({ npm: readOnly, rubygems: ruby, rust, pypi: { state: 'partial', absenceGate: false, missing: [], existing: [] } }), /no missing file/)
  const partial = classifyPublicationRecoveryPreflight({ npm: readOnly, rubygems: ruby, rust, pypi: { state: 'partial', missing: ['erpc_sdk-0.11.0.tar.gz'], existing: [{ filename: 'erpc_sdk-0.11.0-py3-none-any.whl', sha256: PUBLICATION_RECOVERY_PYPI_WHEEL_SHA256, yanked: false, attestationVerified: true, publisherSourceCommit: PUBLICATION_RECOVERY_SOURCE_M }], absenceGate: false } })
  assert.deepEqual(partial.missing, ['erpc_sdk-0.11.0.tar.gz'])
  assert.equal(PUBLICATION_RECOVERY_PYPI_SDIST_SHA256.length, 64)
})

test('publication recovery receipts bind observer C while retaining original npm provenance M', () => {
  const context = publicationRecoveryContextFixture()
  const receipt = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', planSha256: PUBLICATION_RECOVERY_PLAN_SHA256, preparation: context.preparation, observer: { sourceCommit: context.controlCommit }, recoveryContextSha256: context.contextSha256, auth: { requested: false, uploadAttempted: false }, descriptor: { observedSha256: PUBLICATION_RECOVERY_NPM_SHA256 }, publisher: { sourceCommit: PUBLICATION_RECOVERY_SOURCE_M }, provenance: { certificateClaims: { '1.3.6.1.4.1.57264.1.13': PUBLICATION_RECOVERY_SOURCE_M } } }
  assert.equal(validatePublicationRecoveryReceipt(receipt, { kind: 'npm', context, expectedSha256: PUBLICATION_RECOVERY_NPM_SHA256 }), receipt)
  assert.throws(() => validatePublicationRecoveryReceipt({ ...receipt, publisher: { sourceCommit: context.controlCommit } }, { kind: 'npm', context, expectedSha256: PUBLICATION_RECOVERY_NPM_SHA256 }), /provenance must remain M|provenance source mismatch/)
  assert.throws(() => validatePublicationRecoveryReceipt({ ...receipt, observer: { sourceCommit: PUBLICATION_RECOVERY_SOURCE_M } }, { kind: 'npm', context, expectedSha256: PUBLICATION_RECOVERY_NPM_SHA256 }), /observer source/)
})

test('publication recovery tag targets reject C and preserve exact M refs', () => {
  const plan = { sourceCommit: PUBLICATION_RECOVERY_SOURCE_M, tags: { commit: PUBLICATION_RECOVERY_SOURCE_M, release: 'non-rust-v0.11.0', go: 'packages/go/v0.11.0' } }
  assert.deepEqual(validatePublicationRecoveryTagTargets({ plan, releaseTag: 'non-rust-v0.11.0', goTag: 'packages/go/v0.11.0', releaseCommit: PUBLICATION_RECOVERY_SOURCE_M, goCommit: PUBLICATION_RECOVERY_SOURCE_M }).commit, PUBLICATION_RECOVERY_SOURCE_M)
  assert.throws(() => validatePublicationRecoveryTagTargets({ plan, releaseTag: 'non-rust-v0.11.0', goTag: 'packages/go/v0.11.0', releaseCommit: 'c'.repeat(40), goCommit: PUBLICATION_RECOVERY_SOURCE_M }), /release tag target/)
})

test('publication recovery extracted effect boundaries include every pre-tag proof and preserve Release body bytes', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const pretag = extractWorkflowRunBlock(workflow, 'Authenticate package receipt artifacts before any tag write')
  assert.match(pretag, /PUBLICATION_RECOVERY_RECEIPT_FILENAMES='npm-proof\.json,pypi-proof\.json,rubygems-proof\.json,rust-proof\.json'/)
  assert.match(pretag, /const names = \{ npm: 'npm-proof\.json', pypi: 'pypi-proof\.json', rubygems: 'rubygems-proof\.json', rust: 'rust-proof\.json' \}/)
  const snapshot = extractWorkflowRunBlock(workflow, 'Authenticate receipt artifacts and snapshot with strict lineage verifier')
  assert.match(snapshot, /writeFileSync\(process\.argv\[3\]/)
  assert.match(snapshot, /writeFileSync\(process\.argv\[4\]/)
  const reconcile = extractWorkflowRunBlock(workflow, 'Reconcile numeric Release and exact thirteen approved assets')
  assert.match(reconcile, /DRAFT_ID/)
  assert.match(reconcile, /gh api --paginate --slurp[^\n]+releases\?per_page=100/)
  assert.match(reconcile, /gh api "\/repos\/\$EXPECTED_REPOSITORY\/releases\/\$DRAFT_ID"/)
  assert.doesNotMatch(reconcile, /gh api --method POST "\/repos\/\$EXPECTED_REPOSITORY\/releases"/)
  const github = extractWorkflowRunBlock(workflow, 'Download checkpoint and verify preserved public proof read-only')
  assert.match(github, /PUBLICATION_RECOVERY_GITHUB_WORK_DIR=/)
})

test('recovery PyPI existing-attestation regex accepts the canonical invocation and rejects a tampered host', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const canonical = 'https://github.com/elsoul/erpc-sdk/actions/runs/90001/attempts/1'
  const tampered = 'https://evil.example/elsoul/erpc-sdk/actions/runs/90001/attempts/1'
  for (const name of ['Fetch PyPI metadata before entering the protected environment', 'Preflight PyPI and stage only exact missing original bytes']) {
    const block = extractWorkflowRunBlock(workflow, name)
    const literal = block.match(/re\.fullmatch\((r'[^']+'),/)?.[1]
    assert.ok(literal, `missing Python invocation regex in ${name}`)
    await execFileAsync('python3', ['-c', `import re\npattern = ${literal}\nassert re.fullmatch(pattern, ${JSON.stringify(canonical)}) is not None\nassert re.fullmatch(pattern, ${JSON.stringify(tampered)}) is None\n`])
  }
})

test('recovery PyPI publisher adapter projects verified existing records to the strict observer schema', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Observe PyPI bytes, attestations, and fresh consumers')
  const code = extractWorkflowHeredoc(workflow, 'node --input-type=module - "$PUBLISHER_FILE" "$RUNNER_TEMP/recovery-pypi-publisher-sources.json" <<\'NODE\'', 'NODE')
  assert.match(block, /projectPublisher = publisher =>/)
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-pypi-publisher-adapter-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const script = join(directory, 'adapter.mjs'); const publisherFile = join(directory, 'publishers.json'); const sourceFile = join(directory, 'sources.json'); const contextFile = join(directory, 'context.json'); const planFile = join(directory, 'plan.json'); const preflightFile = join(directory, 'recovery-pypi-input.json')
  await writeFile(script, `${code}\n`)
  await writeFile(contextFile, JSON.stringify({ controlCommit: 'c'.repeat(40) }))
  const plan = { artifacts: [{ kind: 'pypi-wheel', filename: 'erpc_sdk-0.11.0-py3-none-any.whl' }, { kind: 'pypi-sdist', filename: 'erpc_sdk-0.11.0.tar.gz' }] }
  await writeFile(planFile, JSON.stringify(plan))
  await writeFile(preflightFile, JSON.stringify({ pypi: { existing: [{ filename: 'erpc_sdk-0.11.0-py3-none-any.whl', publisher: { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit: '00343b27668122cffd6d5b2b7517eda96f109d5f', workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'pypi', publisherRunId: '40116597887', publisherAttempt: '1', invocation: 'https://github.com/elsoul/erpc-sdk/actions/runs/40116597887/attempts/1' } }] } }))
  await execFileAsync(process.execPath, [script, publisherFile, sourceFile], { env: { ...process.env, CONTEXT: contextFile, PLAN: planFile, RUNNER_TEMP: directory, OUT: directory, GITHUB_RUN_ID: '90001', GITHUB_RUN_ATTEMPT: '1' } })
  const publishers = JSON.parse(await readFile(publisherFile, 'utf8')); const existing = publishers['erpc_sdk-0.11.0-py3-none-any.whl']
  assert.equal(existing.sourceCommit, '00343b27668122cffd6d5b2b7517eda96f109d5f')
  assert.equal(existing.publisherRunId, '40116597887'); assert.equal(existing.publisherAttempt, '1'); assert.equal(Object.hasOwn(existing, 'invocation'), false)
})

test('recovery Release assets validate every existing byte before any upload', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Reconcile numeric Release and exact thirteen approved assets')
  const existingCheck = block.indexOf('recovery-existing-$file')
  const upload = block.indexOf('encoded=')
  assert.ok(existingCheck >= 0 && upload > existingCheck)
  assert.match(block, /existing_count=.*recovery-assets-before\.json/)
  assert.match(block, /if \[ -z "\$existing_id" \]; then[\s\S]*--data-binary "@\$ASSETS\/\$file"/)
})

test('finish recovery is C1-bound, package read-only, and numeric-draft-only', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  assert.match(workflow, /finish-0\.11\.0/)
  assert.match(workflow, /PUBLICATION_FINISH_C1_SOURCE: bb0785ec3bbc4c66569a6955a3ffb5566eee5fd4/)
  assert.match(workflow, /PUBLICATION_FINISH_C1_PYPI_JOB_ID: '120965821282'/)
  assert.match(workflow, /PUBLICATION_FINISH_DRAFT_RELEASE_ID: '422947688'/)
  const pypiJobStart = workflow.indexOf('  publication-recovery-pypi:')
  const pypiJobEnd = workflow.indexOf('\n  publication-recovery-finalize:', pypiJobStart)
  const pypiJob = workflow.slice(pypiJobStart, pypiJobEnd)
  assert.doesNotMatch(pypiJob, /id-token:\s*write/)
  assert.doesNotMatch(pypiJob, /pypa\/gh-action-pypi-publish/)
  const reconcile = extractWorkflowRunBlock(workflow, 'Reconcile numeric Release and exact thirteen approved assets')
  assert.match(reconcile, /DRAFT_ID/)
  assert.match(reconcile, /gh api --paginate --slurp[^\n]+releases\?per_page=100/)
  assert.match(reconcile, /gh api "\/repos\/\$EXPECTED_REPOSITORY\/releases\/\$DRAFT_ID"/)
  assert.doesNotMatch(reconcile, /gh api --method POST "\/repos\/\$EXPECTED_REPOSITORY\/releases"/)
})

test('C2 staging and verify-only routes preserve the operator publication boundary', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  assert.match(workflow, /- verify-0\.11\.0/)
  assert.match(workflow, /staged_checkpoint_artifact_id:/)
  assert.match(workflow, /state: 'awaiting-operator-publication'/)
  assert.match(workflow, /publication-recovery-staged-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.match(workflow, /PUBLICATION_RECOVERY_SNAPSHOT_MODE=preserved-manifest/)
  const reconcile = extractWorkflowRunBlock(workflow, 'Reconcile numeric Release and exact thirteen approved assets')
  assert.doesNotMatch(reconcile, /gh api --method PATCH/)
  assert.doesNotMatch(reconcile, /gh api --method POST/)
  assert.match(reconcile, /VERIFY_ONLY/)
  const staged = extractWorkflowRunBlock(workflow, 'Build immutable staged checkpoint awaiting operator publication')
  assert.match(staged, /validatePublicationRecoveryStagingCheckpoint/)
  assert.match(staged, /recovery-staging-checkpoint\.json/)
  assert.match(staged, /writeFileSync\(process\.env\.OUT \+ '\/staged-release\.json'/)
  assert.match(staged, /writeFileSync\(process\.env\.OUT \+ '\/staged-assets\.json'/)
  assert.doesNotMatch(staged, /writeFileSync\(OUT \+/)
  const verify = extractWorkflowRunBlock(workflow, 'Download checkpoint and verify preserved public proof read-only')
  assert.match(verify, /preserved-manifest/)
  assert.match(verify, /recovery-staged-checkpoint.zip/)
  assert.match(verify, /verifyReleaseSetArtifactZip/)
  assert.match(verify, /recovery-staged-members\.json/)
  assert.match(verify, /stageJobsMatching/)
  assert.match(verify, /asset\.id.*approved\.id/)
  assert.match(verify, /asset\.sizeInBytes.*approved\.sizeInBytes/)
  assert.match(workflow, /publication-recovery-verify:[\s\S]*contents: read/)
  const finalUpload = workflow.slice(workflow.indexOf('- name: Upload read-only final verification evidence'))
  assert.match(finalUpload, /recovery-github-proof\.json/)
})

test('preparation metadata requires a successful exact workflow run and both owned artifacts', () => {
  const runId = '12345'
  const runAttempt = '2'
  const artifactId = '45678'
  const bindingArtifactId = '45679'
  const run = {
    id: Number(runId),
    run_attempt: Number(runAttempt),
    status: 'completed',
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_sha: sha,
    path: '.github/workflows/release.yml',
    name: 'Release SDK foundation',
    workflow_id: 99,
    repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 },
  }
  const artifact = {
    id: Number(artifactId),
    name: `sdk-foundation-bundle-${sha}`,
    expired: false,
    size_in_bytes: 100,
    archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/45678/zip',
    workflow_run: { id: Number(runId), repository_id: 1429568627, head_repository_id: 1429568627, head_sha: sha, head_branch: 'main' },
  }
  const bindingArtifact = {
    ...artifact,
    id: Number(bindingArtifactId),
    name: `sdk-foundation-binding-${runId}-${runAttempt}`,
  }
  assert.deepEqual(validateFoundationPreparationMetadata({ run, artifact, bindingArtifact, expected: { runId, runAttempt, artifactId, bindingArtifactId, sourceCommit: sha } }).runId, Number(runId))
  for (const mutation of [
    { run: { ...run, conclusion: 'failure' } },
    { run: { ...run, path: '.github/workflows/other.yml' } },
    { run: { ...run, head_sha: 'c'.repeat(40) } },
    { artifact: { ...artifact, workflow_run: { ...artifact.workflow_run, id: 999 } } },
    { artifact: { ...artifact, workflow_run: { ...artifact.workflow_run, head_repository_id: 999 } } },
    { bindingArtifact: { ...bindingArtifact, expired: true } },
  ]) {
    assert.throws(() => validateFoundationPreparationMetadata({ run: mutation.run ?? run, artifact: mutation.artifact ?? artifact, bindingArtifact: mutation.bindingArtifact ?? bindingArtifact, expected: { runId, runAttempt, artifactId, bindingArtifactId, sourceCommit: sha } }))
  }
})

test('bounded CI proof selects the newest exact-source attempt and rejects stale or incomplete evidence', () => {
  const workflow = { id: 77, path: '.github/workflows/ci.yml', url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/workflows/77' }
  const runs = {
    total_count: 2,
    workflow_runs: [
      { id: 100, run_attempt: 1, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-10-22T00:00:00Z' },
      { id: 101, run_attempt: 1, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: 'in_progress', conclusion: null, created_at: '2026-10-22T00:01:00Z' },
    ],
  }
  const selection = selectFoundationCIRun({ workflow, runs, expected: { sourceCommit: sha } })
  assert.equal(selection.id, 101)
  assert.throws(() => validateFoundationCIProof({ workflow, runs, selection, recheck: runs.workflow_runs[1], jobs: { total_count: 1, jobs: [{ id: 1, name: 'required-ci', status: 'completed', conclusion: 'success', run_id: 101, run_attempt: 1, head_sha: sha, repository_id: 1429568627 }] }, expected: { sourceCommit: sha } }), /not completed|did not succeed/)
  const successfulRuns = { ...runs, workflow_runs: runs.workflow_runs.map(run => run.id === 101 ? { ...run, status: 'completed', conclusion: 'success' } : run) }
  assert.throws(() => validateFoundationCIProof({ workflow, runs: successfulRuns, selection, recheck: successfulRuns.workflow_runs[1], jobs: { total_count: 2, jobs: [{ id: 1, name: 'required-ci', status: 'completed', conclusion: 'success' }, { id: 2, name: 'required-ci', status: 'completed', conclusion: 'success' }] }, expected: { sourceCommit: sha } }), /exactly one required-ci/)
  assert.throws(() => selectFoundationCIRun({ workflow, runs: { total_count: 1, workflow_runs: [{ ...successfulRuns.workflow_runs[1], event: 'pull_request' }] }, expected: { sourceCommit: sha } }), /ineligible|No eligible/)
})

test('schema2 preparation maps actual CI selection and proof into runtime plan identity', () => {
  const workflow = { id: 77, path: '.github/workflows/ci.yml', url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/workflows/77' }
  const run = { id: 101, run_attempt: 2, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-10-22T00:01:00Z' }
  const evidence = {
    workflow,
    runs: { total_count: 1, workflow_runs: [run] },
    selection: { id: 101, runAttempt: 2, workflowId: 77, sourceCommit: sha, event: 'push', headBranch: 'main' },
    recheck: { id: 101, run_attempt: 2, head_sha: sha, head_branch: 'main', status: 'completed', conclusion: 'success' },
    jobs: { total_count: 1, jobs: [{ id: 202, name: 'required-ci', status: 'completed', conclusion: 'success', run_id: 101, run_attempt: 2, head_sha: sha, repository_id: 1429568627 }] },
  }
  const proof = validateReleaseSetCIEvidence(evidence, sha)
  assert.deepEqual(proof, { workflowPath: '.github/workflows/ci.yml', sourceCommit: sha, runId: '101', runAttempt: '2', jobId: '202', requiredJob: 'required-ci', event: 'push', headBranch: 'main', status: 'completed', conclusion: 'success' })
  assert.throws(() => validateReleaseSetCIEvidence(evidence, 'c'.repeat(40)), /No eligible|source mismatch/)
})

test('registry classification distinguishes absent, match, conflict, yanked, malformed, and HTTP failure', () => {
  const response = JSON.stringify({
    version: { crate: 'erpc-sdk', num: '0.10.0', checksum: hash, yanked: false },
  })
  assert.deepEqual(classifyRegistryResponse({ status: 404, body: '', expectedVersion: '0.10.0', expectedChecksum: hash }), { state: 'absent' })
  assert.deepEqual(classifyRegistryResponse({ status: 200, body: response, expectedVersion: '0.10.0', expectedChecksum: hash }), { state: 'match', checksum: hash })
  assert.equal(classifyRegistryResponse({ status: 200, body: response.replace(hash, 'c'.repeat(64)), expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'conflict')
  assert.equal(classifyRegistryResponse({ status: 200, body: response.replace('false', 'true'), expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'yanked')
  assert.equal(classifyRegistryResponse({ status: 200, body: '{', expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'malformed')
  assert.equal(classifyRegistryResponse({ status: 200, body: JSON.stringify({ version: { crate: 'other', num: '0.10.0', checksum: hash, yanked: false } }), expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'malformed')
  assert.equal(classifyRegistryResponse({ status: 500, body: '', expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'http-error')
  assert.equal(classifyRegistryResponse({ status: 0, body: '', expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'http-error')
})

const foundationArtifacts = [
  { kind: 'npm', filename: 'elsoul-erpc-sdk-0.9.1.tgz', name: '@elsoul/erpc-sdk', version: FOUNDATION_VERSION, sha256: '1'.repeat(64), files: ['package/package.json', 'package/LICENSE', 'package/dist/index.js'] },
  { kind: 'pypi-wheel', filename: 'erpc_sdk-0.9.1-py3-none-any.whl', name: 'erpc-sdk', version: FOUNDATION_VERSION, sha256: '2'.repeat(64), files: ['erpc_sdk/__init__.py', 'erpc_sdk-0.9.1.dist-info/METADATA', 'erpc_sdk-0.9.1.dist-info/LICENSE'] },
  { kind: 'pypi-sdist', filename: 'erpc_sdk-0.9.1.tar.gz', name: 'erpc-sdk', version: FOUNDATION_VERSION, sha256: '3'.repeat(64), files: ['erpc_sdk-0.9.1/PKG-INFO', 'erpc_sdk-0.9.1/LICENSE'] },
  { kind: 'rubygems', filename: 'erpc-sdk-0.9.1.gem', name: 'erpc-sdk', version: FOUNDATION_VERSION, sha256: '4'.repeat(64), files: ['metadata.gz', 'data.tar.gz', 'checksums.yaml.gz', 'LICENSE'] },
]

const foundationGoInventory = {
  files: [
    { path: 'LICENSE', sha256: '5'.repeat(64) },
    { path: 'go.mod', sha256: '6'.repeat(64) },
    { path: 'rpc.go', sha256: '7'.repeat(64) },
  ],
  inventorySha256: '',
}
foundationGoInventory.inventorySha256 = sha256Hex(canonicalJson(foundationGoInventory.files))

const foundationRustReceipt = {
  identity: 'erpc-sdk',
  version: '0.10.0',
  sourceCommit: FOUNDATION_RUST_SOURCE,
  sha256: FOUNDATION_RUST_SHA256,
  yanked: false,
  downloadUrl: 'https://crates.io/api/v1/crates/erpc-sdk/0.10.0/download',
}

test('foundation plan is content-addressed and states the mixed release boundary', () => {
  const plan = buildFoundationPlan({
    sourceSha: sha,
    artifacts: foundationArtifacts,
    goInventory: foundationGoInventory,
    rustReceipt: foundationRustReceipt,
    registryPreflight: {
      npm: { state: 'absent', status: 404 },
      pypi: { state: 'absent', status: 404 },
      rubygems: { state: 'absent', status: 404 },
      rust: { state: 'match', status: 200 },
    },
  })
  assert.equal(plan.tags.release, FOUNDATION_TAG)
  assert.equal(plan.tags.go, FOUNDATION_GO_TAG)
  assert.equal(plan.githubRelease.title, FOUNDATION_RELEASE_TITLE)
  assert.equal(plan.githubRelease.bodySha256, sha256Hex(plan.githubRelease.body))
  assert.match(plan.githubRelease.body, /Bitcoin Core HTTP JSON-RPC exists only in Rust 0\.10\.0/)
  assert.doesNotMatch(plan.githubRelease.body, /all-language BTC|five-language BTC/i)
  assert.deepEqual(validateFoundationPlan(plan).artifacts, foundationArtifacts)
  assert.throws(() => validateFoundationPlan({ ...plan, tags: { ...plan.tags, release: 'v0.9.1' } }), /release tag/)
  assert.throws(() => validateFoundationArtifactDescriptor({ ...foundationArtifacts[0], filename: 'elsoul-erpc-sdk-0.9.1.tgz$(touch pwned)' }), /basename is not canonical/)
})

test('checkpoint A ingests genuine future archives, binds context/API metadata, and rejects plan-only evidence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-a-'))
  const bundle = join(directory, 'bundle')
  const sourceCommit = 'c'.repeat(40)
  const version = '0.11.0'
  await mkdir(bundle)
  t.after(() => rm(directory, { recursive: true, force: true }))

  const npmRoot = join(directory, 'npm-root')
  await mkdir(join(npmRoot, 'package', 'dist'), { recursive: true })
  await writeFile(join(npmRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version, license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
  await cp(new URL('../packages/typescript/LICENSE', import.meta.url), join(npmRoot, 'package', 'LICENSE'))
  await mkdir(join(npmRoot, 'package', 'LICENSES'), { recursive: true })
  await cp(new URL('../packages/typescript/LICENSES/Apache-2.0.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'))
  await cp(new URL('../packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../packages/typescript/THIRD_PARTY_NOTICES.md', import.meta.url), join(npmRoot, 'package', 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(npmRoot, 'package', 'README.md'), '# SDK\n')
  await writeFile(join(npmRoot, 'package', 'dist', 'index.js'), 'module.exports = {}\n')
  const npmFile = join(bundle, `elsoul-erpc-sdk-${version}.tgz`)
  await execFileAsync('tar', ['-czf', npmFile, '-C', npmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })

  const wheelFile = join(bundle, `erpc_sdk-${version}-py3-none-any.whl`)
  await execFileAsync('python3', ['-c', 'import sys,zipfile; wheel,license,apache,bsd,notice=sys.argv[1:]; z=zipfile.ZipFile(wheel,"w"); z.writestr("erpc_sdk/__init__.py", "__version__ = \\\"0.11.0\\\"\\n"); metadata="Metadata-Version: 2.4\\nName: erpc-sdk\\nVersion: 0.11.0\\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\\n" + "License-File: LICENSE\\nLicense-File: LICENSES/Apache-2.0.txt\\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\\nLicense-File: THIRD_PARTY_NOTICES.md\\n"; z.writestr("erpc_sdk-0.11.0.dist-info/METADATA", metadata); z.write(license, "erpc_sdk-0.11.0.dist-info/LICENSE"); z.write(apache, "erpc_sdk-0.11.0.dist-info/LICENSES/Apache-2.0.txt"); z.write(bsd, "erpc_sdk-0.11.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt"); z.write(notice, "erpc_sdk-0.11.0.dist-info/THIRD_PARTY_NOTICES.md"); z.close()', wheelFile, join(root.pathname, 'packages/python/LICENSE'), join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'), join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'), join(root.pathname, 'packages/python/THIRD_PARTY_NOTICES.md')])

  const sdistRoot = join(directory, 'sdist-root', `erpc_sdk-${version}`)
  await mkdir(sdistRoot, { recursive: true })
  await writeFile(join(sdistRoot, 'PKG-INFO'), `Metadata-Version: 2.4\nName: erpc-sdk\nVersion: ${version}\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\nLicense-File: LICENSE\nLicense-File: LICENSES/Apache-2.0.txt\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\nLicense-File: THIRD_PARTY_NOTICES.md\n`)
  await cp(new URL('../packages/python/LICENSE', import.meta.url), join(sdistRoot, 'LICENSE'))
  await mkdir(join(sdistRoot, 'LICENSES'), { recursive: true })
  await cp(join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'), join(sdistRoot, 'LICENSES', 'Apache-2.0.txt'))
  await cp(join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'), join(sdistRoot, 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../packages/python/THIRD_PARTY_NOTICES.md', import.meta.url), join(sdistRoot, 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(sdistRoot, 'erpc_sdk.py'), '__version__ = "0.11.0"\n')
  const sdistFile = join(bundle, `erpc_sdk-${version}.tar.gz`)
  await execFileAsync('tar', ['-czf', sdistFile, '-C', join(directory, 'sdist-root'), `erpc_sdk-${version}`], { env: { ...process.env, COPYFILE_DISABLE: '1' } })

  const gemRoot = join(directory, 'gem-root')
  await mkdir(join(gemRoot, 'lib', 'erpc_sdk'), { recursive: true })
  await writeFile(join(gemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "0.11.0"; end\n')
  await cp(new URL('../packages/ruby/LICENSE', import.meta.url), join(gemRoot, 'LICENSE'))
  await mkdir(join(gemRoot, 'LICENSES'), { recursive: true })
  await cp(join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'), join(gemRoot, 'LICENSES', 'Apache-2.0.txt'))
  await cp(join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'), join(gemRoot, 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../packages/ruby/THIRD_PARTY_NOTICES.md', import.meta.url), join(gemRoot, 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(gemRoot, 'README.md'), '# SDK\n')
  await writeFile(join(gemRoot, 'erpc-sdk.gemspec'), `Gem::Specification.new do |spec|
  spec.name = 'erpc-sdk'
  spec.version = '0.11.0'
  spec.summary = 'checkpoint A fixture'
  spec.authors = ['fixture']
  spec.files = Dir['lib/**/*.rb'].sort + %w[LICENSE README.md THIRD_PARTY_NOTICES.md LICENSES/Apache-2.0.txt LICENSES/BSD-3-Clause-Google-Protobuf.txt]
  spec.require_paths = ['lib']
  spec.licenses = ['MIT', 'Apache-2.0', 'BSD-3-Clause']
end
`)
  await execFileAsync('gem', ['build', 'erpc-sdk.gemspec'], { cwd: gemRoot })
  const gemFile = join(bundle, `erpc-sdk-${version}.gem`)
  await cp(join(gemRoot, `erpc-sdk-${version}.gem`), gemFile)

  const crateRoot = join(directory, `erpc-sdk-${version}`)
  await mkdir(crateRoot, { recursive: true })
  await writeFile(join(crateRoot, 'Cargo.toml'), `[package]\nname = "erpc-sdk"\nversion = "${version}"\n`)
  await writeFile(join(crateRoot, 'LICENSE'), 'MIT\n')
  await writeFile(join(crateRoot, 'README.md'), '# SDK\n')
  await writeFile(join(crateRoot, '.cargo_vcs_info.json'), JSON.stringify({ git: { sha1: sourceCommit, dirty: false }, path_in_vcs: 'packages/rust' }))
  const crateFile = join(bundle, `erpc-sdk-${version}.crate`)
  await execFileAsync('tar', ['-czf', crateFile, '-C', directory, `erpc-sdk-${version}`], { env: { ...process.env, COPYFILE_DISABLE: '1' } })

  const digest = async file => sha256Hex(await readFile(file))
  const artifacts = [
    { kind: 'npm', filename: `elsoul-erpc-sdk-${version}.tgz`, name: '@elsoul/erpc-sdk', version, sha256: await digest(npmFile), files: ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/LICENSES', 'package/LICENSES/Apache-2.0.txt', 'package/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'package/THIRD_PARTY_NOTICES.md', 'package/dist/index.js', 'package/package.json'] },
    { kind: 'pypi-wheel', filename: `erpc_sdk-${version}-py3-none-any.whl`, name: 'erpc-sdk', version, sha256: await digest(wheelFile), files: ['erpc_sdk-0.11.0.dist-info/LICENSE', 'erpc_sdk-0.11.0.dist-info/LICENSES/Apache-2.0.txt', 'erpc_sdk-0.11.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'erpc_sdk-0.11.0.dist-info/THIRD_PARTY_NOTICES.md', 'erpc_sdk-0.11.0.dist-info/METADATA', 'erpc_sdk/__init__.py'] },
    { kind: 'pypi-sdist', filename: `erpc_sdk-${version}.tar.gz`, name: 'erpc-sdk', version, sha256: await digest(sdistFile), files: [`erpc_sdk-${version}`, `erpc_sdk-${version}/LICENSE`, `erpc_sdk-${version}/LICENSES`, `erpc_sdk-${version}/LICENSES/Apache-2.0.txt`, `erpc_sdk-${version}/LICENSES/BSD-3-Clause-Google-Protobuf.txt`, `erpc_sdk-${version}/THIRD_PARTY_NOTICES.md`, `erpc_sdk-${version}/PKG-INFO`, `erpc_sdk-${version}/erpc_sdk.py`] },
    { kind: 'rubygems', filename: `erpc-sdk-${version}.gem`, name: 'erpc-sdk', version, sha256: await digest(gemFile), files: ['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'LICENSES/Apache-2.0.txt', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'lib/erpc_sdk.rb'] },
  ]
  const rustSha = await digest(crateFile)
  const inventoryFiles = [
    { path: 'LICENSE', sha256: '5'.repeat(64) },
    { path: 'LICENSES/Apache-2.0.txt', sha256: '7'.repeat(64) },
    { path: 'LICENSES/BSD-3-Clause-Google-Protobuf.txt', sha256: '8'.repeat(64) },
    { path: 'THIRD_PARTY_NOTICES.md', sha256: '9'.repeat(64) },
    { path: 'go.mod', sha256: '6'.repeat(64) },
  ]
  const inventory = { files: inventoryFiles, inventorySha256: sha256Hex(canonicalJson(inventoryFiles)) }
  const publicAssets = [
    ...RELEASE_SET_ARTIFACT_KINDS.map(role => ({ role, filename: artifacts.find(artifact => artifact.kind === role).filename })),
    ...RELEASE_SET_PUBLIC_ASSET_ROLES.filter(role => !RELEASE_SET_ARTIFACT_KINDS.includes(role)).map(role => ({ role, filename: ({ 'rust-proof': 'rust-proof.json' })[role] ?? ({ 'go-proof': 'go-proof.json', 'npm-proof': 'npm-proof.json', 'pypi-proof': 'pypi-proof.json', 'rubygems-proof': 'rubygems-proof.json', 'tag-proof': 'tag-proof.json', 'release-set-proof-manifest': 'release-set-proof-manifest.json', 'release-body': 'release-body.md', 'go-inventory': 'go-inventory.json' })[role] })),
    { role: 'rust-crate', filename: `erpc-sdk-${version}.crate` },
  ]
  const plan = buildReleaseSetPlan({
    repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', workflowPath: '.github/workflows/release.yml', ciWorkflowPath: '.github/workflows/ci.yml',
    sourceCommit, controlCommit: sourceCommit, workflowRevision: sourceCommit,
    event: { name: 'workflow_dispatch', ref: 'refs/heads/main', sha: sourceCommit }, checkoutHead: sourceCommit, checkoutStatus: '',
    versions: { nonRustVersion: version, rustVersion: version }, artifacts,
    go: { module: 'github.com/elsoul/erpc-sdk/packages/go', version: 'v0.11.0', tag: 'packages/go/v0.11.0', sourceCommit, inventory },
    rust: { mode: 'publish', version, sourceCommit, sha256: rustSha, archive: { filename: `erpc-sdk-${version}.crate`, sha256: rustSha }, prepared: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', sourceCommit, archiveSha256: rustSha, licenseProfile: 'MIT AND Apache-2.0' } },
    ciProof: { workflowPath: '.github/workflows/ci.yml', sourceCommit, runId: '61', runAttempt: '1', jobId: '62', requiredJob: 'required-ci', event: 'push', headBranch: 'main', status: 'completed', conclusion: 'success' },
    tags: { release: 'non-rust-v0.11.0', go: 'packages/go/v0.11.0', commit: sourceCommit },
    githubRelease: { title: 'SDK release set: non-Rust 0.11.0 / Rust 0.11.0', tag: 'non-rust-v0.11.0', body: '# Future release\n', bodySha256: sha256Hex('# Future release\n') },
    approval: { environments: { npm: 'npm', pypi: 'pypi', rubygems: 'rubygems', cratesIo: 'crates-io' }, effects: ['publish npm', 'publish PyPI', 'publish RubyGems', 'create tags', 'create GitHub Release'], publicAssets, bundleFiles: [...artifacts.map(artifact => artifact.filename), `erpc-sdk-${version}.crate`, 'release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'] },
    licenseProfile: { nonRust: RELEASE_SET_NON_RUST_LICENSE_PROFILE, rust: 'MIT AND Apache-2.0' }, toolchain: { node: '24', python: '3.12', go: '1.26', ruby: '3.1', rust: '1.85.0' },
  })
  assert.throws(
    () => validateReleaseSetPlan({ ...plan, toolchain: { ...plan.toolchain, go: '1.22' } }),
    /go toolchain mismatch/,
  )
  const wheelArtifact = artifacts.find(artifact => artifact.kind === 'pypi-wheel')
  const sdistArtifact = artifacts.find(artifact => artifact.kind === 'pypi-sdist')
  const rubyArtifact = artifacts.find(artifact => artifact.kind === 'rubygems')
  const npmBody = JSON.stringify({ name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } })
  const npmFullBody = JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { [version]: JSON.parse(npmBody) } })
  const npmMatchResponse = { status: 200, body: npmBody, fullStatus: 200, fullBody: npmFullBody, fullRecheckStatus: 200, fullRecheckBody: npmFullBody }
  const npmAbsentResponse = { status: 404, body: '', fullStatus: 404, fullBody: '', fullRecheckStatus: 404, fullRecheckBody: '', absenceGate: true }
  const npmFreshFullBody = JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { '0.9.1': { name: '@elsoul/erpc-sdk', version: '0.9.1' } } })
  const npmFreshVersionAbsentResponse = { status: 404, body: '', fullStatus: 200, fullBody: npmFreshFullBody, fullRecheckStatus: 200, fullRecheckBody: npmFreshFullBody, absenceGate: true }
  const pypiBody = JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: [
    { filename: wheelArtifact.filename, url: `https://files.pythonhosted.org/packages/fixture/${wheelArtifact.filename}`, packagetype: 'bdist_wheel', yanked: false, digests: { sha256: wheelArtifact.sha256 } },
    { filename: sdistArtifact.filename, url: `https://files.pythonhosted.org/packages/fixture/${sdistArtifact.filename}`, packagetype: 'sdist', yanked: false, digests: { sha256: sdistArtifact.sha256 } },
  ] })
  const rubyBody = JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: rubyArtifact.sha256, yanked: false })
  const preflight = classifyReleaseSetPreflight({ plan, responses: { npm: npmMatchResponse, pypi: { status: 200, body: pypiBody }, rubygems: { status: 200, body: rubyBody } } })
  assert.deepEqual(Object.fromEntries(Object.entries(preflight.registries).map(([registry, value]) => [registry, value.state])), { npm: 'match', pypi: 'match', rubygems: 'match' })
  const absent = classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } })
  assert.deepEqual(Object.fromEntries(Object.entries(absent.registries).map(([registry, value]) => [registry, value.state])), { npm: 'absent', pypi: 'absent', rubygems: 'absent' })
  const freshVersionAbsent = classifyReleaseSetPreflight({ plan, responses: { npm: npmFreshVersionAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } })
  assert.equal(freshVersionAbsent.registries.npm.state, 'absent')
  const partialPyPI = classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 200, body: JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: JSON.parse(pypiBody).urls.slice(0, 1) }) }, rubygems: { status: 404, body: '', absenceGate: true } } })
  assert.equal(partialPyPI.registries.pypi.state, 'partial')
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: { ...npmMatchResponse, body: npmBody.replace(/sha512-[^"]+/, 'sha512-QQ==') }, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } }), /preflight stopped/)
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '' }, rubygems: { status: 404, body: '', absenceGate: true } } }), /absence-gate/)
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 200, body: JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: rubyArtifact.sha256, yanked: true }) } } }), /preflight stopped/)
  const rubyOptional = classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 200, body: JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: rubyArtifact.sha256 }) } } })
  assert.equal(rubyOptional.registries.rubygems.state, 'match')
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: npmMatchResponse, pypi: { status: 200, body: JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: [] }) }, rubygems: { status: 404, body: '', absenceGate: true } } }), /incomplete/)
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: { status: 503, body: '', fullStatus: 503, fullBody: '' }, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } }), /unknown/)
  const historicalReuse = structuredClone(plan)
  historicalReuse.versions.rustVersion = '0.10.0'
  historicalReuse.rust = { mode: 'reuse', version: '0.10.0', sourceCommit: FOUNDATION_RUST_SOURCE, sha256: FOUNDATION_RUST_SHA256, reuse: { registry: 'crates.io', downloadUrl: 'https://crates.io/api/v1/crates/erpc-sdk/0.10.0/download', sourceCommit: FOUNDATION_RUST_SOURCE, sha256: FOUNDATION_RUST_SHA256, yanked: false } }
  historicalReuse.githubRelease.title = 'SDK release set: non-Rust 0.11.0 / Rust 0.10.0'
  historicalReuse.githubRelease.bodySha256 = sha256Hex(historicalReuse.githubRelease.body)
  historicalReuse.licenseProfile.rust = 'MIT'
  historicalReuse.approval.publicAssets = historicalReuse.approval.publicAssets.filter(asset => asset.role !== 'rust-crate')
  historicalReuse.approval.bundleFiles = historicalReuse.approval.bundleFiles.filter(file => file !== 'erpc-sdk-0.11.0.crate')
  assert.equal(validateReleaseSetPlan(historicalReuse).rust.reuse.sourceCommit, FOUNDATION_RUST_SOURCE)
  assert.throws(() => validateReleaseSetPlan({ ...historicalReuse, rust: { ...historicalReuse.rust, sourceCommit: 'not-a-source-sha' } }), /source commit/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, approval: { ...plan.approval, environments: {} } }), /environment/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, approval: { ...plan.approval, environments: { npm: 'unprotected-new', pypi: 'wrong', rubygems: 'wrong', cratesIo: 'wrong' } } }), /environment mismatch/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, rust: { ...plan.rust, reuse: { registry: 'crates.io' } } }), /cannot include a reuse/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, rust: { ...plan.rust, prepared: { ...plan.rust.prepared, licenseProfile: 'different arbitrary license' } } }), /approved named profile/)
  await writeFile(join(bundle, 'release-set-plan.json'), `${canonicalJson(plan)}\n`)
  await writeFile(join(bundle, 'release-set-plan.sha256'), `${releaseSetPlanDigest(plan)}\n`)
  await writeFile(join(bundle, 'release-body.md'), plan.githubRelease.body)
  await writeFile(join(bundle, 'go-inventory.json'), `${canonicalJson(plan.go.inventory)}\n`)
  const checksumFiles = [...plan.approval.bundleFiles].filter(file => file !== 'checksums.txt')
  await writeFile(join(bundle, 'checksums.txt'), `${(await Promise.all(checksumFiles.map(async file => `${await digest(join(bundle, file))}  ./${file}`))).join('\n')}\n`)
  assert.deepEqual((await ingestReleaseSetBundle({ plan, artifactDirectory: bundle })).prepared.map(item => item.filename).sort(), plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file)).sort())
  const releaseWorkflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const preflightBlock = extractWorkflowRunBlock(releaseWorkflow, 'Preflight all release-set registries before protected publisher fanout')
  const preflightFixtureDir = join(directory, 'cp2-preflight-fixtures')
  await mkdir(preflightFixtureDir)
  const preflightBodies = {
    npm: JSON.stringify({ name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } }),
    'npm-full': JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { [version]: { name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } } } }),
    'npm-full-old': JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { '0.9.1': { name: '@elsoul/erpc-sdk', version: '0.9.1' } } }),
    'npm-full-target': JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { [version]: { name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } } } }),
    'npm-full-foreign': JSON.stringify({ name: 'foreign-sdk', versions: { '0.9.1': { name: 'foreign-sdk', version: '0.9.1' } } }),
    pypi: JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: artifacts.filter(artifact => artifact.kind.startsWith('pypi')).map(artifact => ({ filename: artifact.filename, url: `https://files.pythonhosted.org/packages/fixture/${artifact.filename}`, packagetype: artifact.kind === 'pypi-wheel' ? 'bdist_wheel' : 'sdist', yanked: false, digests: { sha256: artifact.sha256 } })) }),
    rubygems: JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: artifacts.find(artifact => artifact.kind === 'rubygems').sha256, yanked: false }),
  }
  for (const [name, body] of Object.entries(preflightBodies)) await writeFile(join(preflightFixtureDir, `${name}.json`), body)
  const preflightCalls = join(preflightFixtureDir, 'calls.log')
  const preflightCurl = join(preflightFixtureDir, 'curl')
  await writeFile(preflightCurl, String.raw`#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
const output = args[args.indexOf('--output') + 1]
const url = args.at(-1)
const name = url.includes('registry.npmjs.org') ? (url.endsWith('/0.11.0') ? 'npm' : 'npm-full') : url.includes('pypi.org') ? 'pypi' : 'rubygems'
const mode = process.env.FAKE_CURL_MODE
const status = mode === 'absent' ? '404' : mode === 'new-version' ? (name === 'npm' ? '404' : name === 'npm-full' ? '200' : '404') : mode === 'target-appears' ? (name === 'npm' ? '404' : name === 'npm-full' ? '200' : '404') : '200'
const fixture = mode === 'new-version' && name === 'npm-full' ? 'npm-full-old' : name
const countFile = join(process.env.FAKE_CURL_FIXTURE_DIR, name + '.count'); let count = 0; try { count = Number(readFileSync(countFile, 'utf8')) } catch {} count += 1; writeFileSync(countFile, String(count))
const selectedFixture = (mode === 'target-appears' || mode === 'foreign-recheck' || mode === 'malformed-recheck') && name === 'npm-full' ? (count >= 2 ? (mode === 'target-appears' ? 'npm-full-target' : mode === 'foreign-recheck' ? 'npm-full-foreign' : null) : 'npm-full-old') : fixture
const body = mode === 'conflict' && name === 'npm' ? '{}' : mode === 'malformed-recheck' && name === 'npm-full' && count >= 2 ? Buffer.from('{malformed') : readFileSync(join(process.env.FAKE_CURL_FIXTURE_DIR, selectedFixture + '.json'))
writeFileSync(output, body)
appendFileSync(process.env.FAKE_CURL_CALLS, name + '\n')
process.stdout.write(status)
`)
  await chmod(preflightCurl, 0o755)
  const runPreflight = async (name, mode, succeeds) => {
    const output = join(preflightFixtureDir, `${name}.json`)
    await rm(join(preflightFixtureDir, 'npm-full.count'), { force: true })
    await rm(join(preflightFixtureDir, 'npm.count'), { force: true })
    const environment = { ...process.env, PATH: `${preflightFixtureDir}:${process.env.PATH ?? ''}`, RUNNER_TEMP: preflightFixtureDir, PLAN_FILE: join(bundle, 'release-set-plan.json'), PREFLIGHT_INPUT_FILE: join(preflightFixtureDir, `${name}-input.json`), PREFLIGHT_OUTPUT_FILE: output, RELEASE_USER_AGENT, FAKE_CURL_MODE: mode, FAKE_CURL_FIXTURE_DIR: preflightFixtureDir, FAKE_CURL_CALLS: preflightCalls }
    const result = execFileAsync('bash', ['-c', `set -euo pipefail\n${preflightBlock}`], { cwd: root.pathname, env: environment })
    if (succeeds) await result
    else await assert.rejects(result)
    return output
  }
  const preflightMatch = JSON.parse(await readFile(await runPreflight('match', 'match', true), 'utf8'))
  assert.deepEqual(Object.fromEntries(Object.entries(preflightMatch.registries).map(([registry, value]) => [registry, value.state])), { npm: 'match', pypi: 'match', rubygems: 'match' })
  const preflightAbsent = JSON.parse(await readFile(await runPreflight('absent', 'absent', true), 'utf8'))
  assert.deepEqual(Object.fromEntries(Object.entries(preflightAbsent.registries).map(([registry, value]) => [registry, value.state])), { npm: 'absent', pypi: 'absent', rubygems: 'absent' })
  const preflightNewVersion = JSON.parse(await readFile(await runPreflight('new-version', 'new-version', true), 'utf8'))
  assert.equal(preflightNewVersion.registries.npm.state, 'absent')
  await runPreflight('target-appears', 'target-appears', false)
  await runPreflight('foreign-recheck', 'foreign-recheck', false)
  await runPreflight('malformed-recheck', 'malformed-recheck', false)
  await runPreflight('conflict', 'conflict', false)
  assert.equal((await readFile(preflightCalls, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 56)
  const npmPreflightBlock = extractWorkflowRunBlock(releaseWorkflow, 'Recheck exact npm target and local upload bytes')
  const originalNpmBytes = await readFile(npmFile)
  await writeFile(npmFile, Buffer.concat([originalNpmBytes, Buffer.from('tampered-local-package-byte')]))
  const npmEffectFile = join(preflightFixtureDir, 'npm-effect.log')
  const npmDouble = join(preflightFixtureDir, 'npm')
  await writeFile(npmDouble, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$NPM_EFFECT_FILE"\n`)
  await chmod(npmDouble, 0o755)
  const tamperEnv = { ...process.env, PATH: `${preflightFixtureDir}:${process.env.PATH ?? ''}`, RUNNER_TEMP: preflightFixtureDir, PLAN_FILE: join(bundle, 'release-set-plan.json'), BUNDLE_DIR: bundle, RELEASE_USER_AGENT: RELEASE_USER_AGENT, FAKE_CURL_MODE: 'absent', FAKE_CURL_FIXTURE_DIR: preflightFixtureDir, FAKE_CURL_CALLS: preflightCalls, NPM_EFFECT_FILE: npmEffectFile, GITHUB_OUTPUT: join(preflightFixtureDir, 'npm-output') }
  await assert.rejects(execFileAsync('bash', ['-c', `set +e\n${npmPreflightBlock}\nstatus=$?\nif [ "$status" -eq 0 ]; then npm publish "$BUNDLE_DIR/elsoul-erpc-sdk-${version}.tgz"; fi\nexit "$status"`], { cwd: root.pathname, env: tamperEnv }))
  await assert.rejects(() => readFile(npmEffectFile, 'utf8'), { code: 'ENOENT' })
  await writeFile(npmFile, originalNpmBytes)
  const plain = join(directory, 'plain.tgz')
  await writeFile(plain, 'This is not an archive\n')
  const plainDigest = await digest(plain)
  await assert.rejects(() => inspectReleaseSetArtifactBytes({ ...artifacts[0], filename: 'plain.tgz', sha256: plainDigest }, plain, sourceCommit), /Archive|failed|malformed/i)
  assert.throws(() => parseReleaseSetChecksums(`${'a'.repeat(64)}  ./same\n${'b'.repeat(64)}  same\n`), /duplicates/)

  const validContext = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', eventName: 'workflow_dispatch', eventRef: 'refs/heads/main', eventSha: sourceCommit, expectedCommit: sourceCommit, checkoutHead: sourceCommit, checkoutStatus: '', workflowRef: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', workflowSha: sourceCommit }
  assert.equal(validateReleaseSetContext(validContext, plan).sourceCommit, sourceCommit)
  assert.throws(() => validateReleaseSetContext({ ...validContext, eventSha: 'd'.repeat(40) }, plan), /event SHA mismatch/)
  const binding = { schemaVersion: 2, kind: 'erpc-sdk-release-set-preparation-binding', repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', workflowPath: '.github/workflows/release.yml', sourceCommit, versions: { nonRustVersion: version, rustVersion: version }, runId: '51', runAttempt: '1', artifactId: '52', planSha256: releaseSetPlanDigest(plan) }
  validateReleaseSetPreparationBinding(binding, { plan, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53' } })
  assert.throws(() => validateReleaseSetPreparationBinding({ ...binding, bindingArtifactId: '53' }, { plan, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53' } }), /unknown field/)
  assert.throws(() => validateReleaseSetPreparationBinding({ ...binding, versions: { nonRustVersion: '9.9.9', rustVersion: version } }, { plan }), /version mismatch/)
  const run = { id: 51, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', head_branch: 'main', head_sha: sourceCommit, path: '.github/workflows/release.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 } }
  const metadata = { id: 52, name: `release-set-bundle-${sourceCommit}`, expired: false, size_in_bytes: 10, digest: `sha256:${'0'.repeat(64)}`, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/52/zip', workflow_run: { id: 51, repository_id: 1429568627, head_repository_id: 1429568627, head_sha: sourceCommit, head_branch: 'main', run_attempt: 1, path: '.github/workflows/release.yml' } }
  const bindingMetadata = { ...metadata, id: 53, name: 'release-set-binding-51-1', archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/53/zip' }
  validateReleaseSetPreparationMetadata({ plan, run, artifact: metadata, bindingArtifact: bindingMetadata, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', sourceCommit, bundleName: `release-set-bundle-${sourceCommit}`, bindingName: 'release-set-binding-51-1' } })
  assert.throws(() => validateReleaseSetPreparationMetadata({ plan, run: { ...run, head_sha: 'd'.repeat(40) }, artifact: metadata, bindingArtifact: bindingMetadata, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', sourceCommit } }), /source mismatch/)
  const planFile = join(directory, 'plan.json')
  const bindingFile = join(directory, 'binding.json')
  const bindingDirectory = join(directory, 'binding-directory')
  await mkdir(bindingDirectory)
  await writeFile(join(bindingDirectory, 'release-set-binding.json'), JSON.stringify(binding))
  await writeFile(planFile, `${canonicalJson(plan)}\n`)
  await writeFile(bindingFile, JSON.stringify(binding))
  const prepareEvidenceFile = join(directory, 'prepare-evidence.json')
  const prepareEnv = { RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_ARTIFACT_DIR: bundle, RELEASE_SET_GO_ROOT: join(directory, 'go-fixture'), RELEASE_SET_PREPARED_EVIDENCE_FILE: prepareEvidenceFile, REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: sourceCommit, EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit }
  await mkdir(prepareEnv.RELEASE_SET_GO_ROOT, { recursive: true })
  const goLicenseTexts = { license: await readFile(join(root.pathname, 'packages/go/LICENSE')), apache: await readFile(join(root.pathname, 'packages/go/LICENSES/Apache-2.0.txt')), bsd: await readFile(join(root.pathname, 'packages/go/LICENSES/BSD-3-Clause-Google-Protobuf.txt')), notice: await readFile(join(root.pathname, 'packages/go/THIRD_PARTY_NOTICES.md')), goMod: await readFile(join(root.pathname, 'packages/go/go.mod')) }
  for (const file of ['go.mod', 'LICENSE', 'LICENSES/Apache-2.0.txt', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'THIRD_PARTY_NOTICES.md']) {
    const target = join(prepareEnv.RELEASE_SET_GO_ROOT, file); await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, file === 'go.mod' ? goLicenseTexts.goMod : file.includes('LICENSES/Apache') ? goLicenseTexts.apache : file.includes('BSD') ? goLicenseTexts.bsd : file.includes('THIRD') ? goLicenseTexts.notice : goLicenseTexts.license)
  }
  await runVerifierCli(['--release-set-prepare'], prepareEnv)
  assert.equal(JSON.parse(await readFile(prepareEvidenceFile, 'utf8')).prepared, true)

  const templateBundle = join(directory, 'template-bundle')
  await mkdir(templateBundle)
  for (const filename of plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file))) await cp(join(bundle, filename), join(templateBundle, filename))
  const template = structuredClone(plan)
  template.artifacts = template.artifacts.map(artifact => ({ ...artifact, sha256: 'a'.repeat(64), files: ['unmeasured-placeholder'] }))
  template.go.inventory = { files: [{ path: 'LICENSE', sha256: 'a'.repeat(64) }, { path: 'go.mod', sha256: 'b'.repeat(64) }], inventorySha256: 'c'.repeat(64) }
  const templateFile = join(directory, 'plan-template.json')
  await writeFile(templateFile, `${JSON.stringify(template)}\n`)
  const ciRun = { id: 701, run_attempt: 2, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sourceCommit, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-10-22T00:02:00Z' }
  const ciEvidence = { workflow: { id: 77, path: '.github/workflows/ci.yml', url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/workflows/77' }, runs: { total_count: 1, workflow_runs: [ciRun] }, selection: { id: 701, runAttempt: 2, workflowId: 77, sourceCommit, event: 'push', headBranch: 'main' }, recheck: { id: 701, run_attempt: 2, head_sha: sourceCommit, head_branch: 'main', status: 'completed', conclusion: 'success' }, jobs: { total_count: 1, jobs: [{ id: 702, name: 'required-ci', status: 'completed', conclusion: 'success', run_id: 701, run_attempt: 2, head_sha: sourceCommit, repository_id: 1429568627 }] } }
  const ciEvidenceFile = join(directory, 'ci-evidence.json')
  await writeFile(ciEvidenceFile, `${JSON.stringify(ciEvidence)}\n`)
  const templatePlanFile = join(templateBundle, 'release-set-plan.json')
  const templateEvidenceFile = join(directory, 'template-prepared.json')
  const templateEnv = { ...prepareEnv, RELEASE_SET_PLAN_FILE: templatePlanFile, RELEASE_SET_PLAN_TEMPLATE_FILE: templateFile, RELEASE_SET_ARTIFACT_DIR: templateBundle, RELEASE_SET_CI_EVIDENCE_FILE: ciEvidenceFile, RELEASE_SET_PLAN_SHA256: undefined, RELEASE_SET_PREPARED_EVIDENCE_FILE: templateEvidenceFile }
  delete templateEnv.RELEASE_SET_PLAN_SHA256
  await runVerifierCli(['--release-set-prepare'], templateEnv)
  const measuredTemplatePlan = JSON.parse(await readFile(templatePlanFile, 'utf8'))
  assert.equal(JSON.parse(await readFile(templateEvidenceFile, 'utf8')).prepared, true)
  assert.equal(measuredTemplatePlan.ciProof.runId, '701')

  const secondVersion = '0.12.0'
  const secondBundle = join(directory, 'template-bundle-0.12')
  await mkdir(secondBundle)
  const secondNames = {
    npm: `elsoul-erpc-sdk-${secondVersion}.tgz`,
    'pypi-wheel': `erpc_sdk-${secondVersion}-py3-none-any.whl`,
    'pypi-sdist': `erpc_sdk-${secondVersion}.tar.gz`,
    rubygems: `erpc-sdk-${secondVersion}.gem`,
  }
  const secondNpmRoot = join(directory, 'npm-root-0.12')
  await cp(npmRoot, secondNpmRoot, { recursive: true })
  await writeFile(join(secondNpmRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version: secondVersion, license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
  await execFileAsync('tar', ['-czf', join(secondBundle, secondNames.npm), '-C', secondNpmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  await execFileAsync('python3', ['-c', 'import sys,zipfile; wheel,version,license,apache,bsd,notice=sys.argv[1:]; root=f"erpc_sdk-{version}.dist-info"; z=zipfile.ZipFile(wheel,"w"); z.writestr("erpc_sdk/__init__.py", f"__version__ = \\"{version}\\"\\n"); z.writestr(f"{root}/METADATA", f"Metadata-Version: 2.4\\nName: erpc-sdk\\nVersion: {version}\\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\\nLicense-File: LICENSE\\nLicense-File: LICENSES/Apache-2.0.txt\\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\\nLicense-File: THIRD_PARTY_NOTICES.md\\n"); z.write(license, f"{root}/LICENSE"); z.write(apache, f"{root}/LICENSES/Apache-2.0.txt"); z.write(bsd, f"{root}/LICENSES/BSD-3-Clause-Google-Protobuf.txt"); z.write(notice, f"{root}/THIRD_PARTY_NOTICES.md"); z.close()', join(secondBundle, secondNames['pypi-wheel']), secondVersion, join(root.pathname, 'packages/python/LICENSE'), join(root.pathname, 'packages/python/LICENSES/Apache-2.0.txt'), join(root.pathname, 'packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt'), join(root.pathname, 'packages/python/THIRD_PARTY_NOTICES.md')])
  const secondSdistRoot = join(directory, 'sdist-root-0.12', `erpc_sdk-${secondVersion}`)
  await mkdir(secondSdistRoot, { recursive: true })
  await writeFile(join(secondSdistRoot, 'PKG-INFO'), `Metadata-Version: 2.4\nName: erpc-sdk\nVersion: ${secondVersion}\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\nLicense-File: LICENSE\nLicense-File: LICENSES/Apache-2.0.txt\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\nLicense-File: THIRD_PARTY_NOTICES.md\n`)
  await cp(new URL('../packages/python/LICENSE', import.meta.url), join(secondSdistRoot, 'LICENSE'))
  await mkdir(join(secondSdistRoot, 'LICENSES'), { recursive: true })
  await cp(new URL('../packages/python/LICENSES/Apache-2.0.txt', import.meta.url), join(secondSdistRoot, 'LICENSES/Apache-2.0.txt'))
  await cp(new URL('../packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(secondSdistRoot, 'LICENSES/BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../packages/python/THIRD_PARTY_NOTICES.md', import.meta.url), join(secondSdistRoot, 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(secondSdistRoot, 'erpc_sdk.py'), `__version__ = "${secondVersion}"\n`)
  await execFileAsync('tar', ['-czf', join(secondBundle, secondNames['pypi-sdist']), '-C', join(directory, 'sdist-root-0.12'), `erpc_sdk-${secondVersion}`], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const secondGemRoot = join(directory, 'gem-root-0.12')
  await cp(gemRoot, secondGemRoot, { recursive: true })
  await rm(join(secondGemRoot, `erpc-sdk-${version}.gem`), { force: true })
  await writeFile(join(secondGemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "0.12.0"; end\n')
  const secondGemspec = (await readFile(join(secondGemRoot, 'erpc-sdk.gemspec'), 'utf8')).replaceAll(version, secondVersion)
  await writeFile(join(secondGemRoot, 'erpc-sdk.gemspec'), secondGemspec)
  await execFileAsync('gem', ['build', 'erpc-sdk.gemspec'], { cwd: secondGemRoot })
  await cp(join(secondGemRoot, secondNames.rubygems), join(secondBundle, secondNames.rubygems))
  const template2 = structuredClone(template)
  template2.versions = { nonRustVersion: secondVersion, rustVersion: '0.11.0' }
  template2.artifacts = RELEASE_SET_ARTIFACT_KINDS.map(kind => ({ ...template.artifacts.find(artifact => artifact.kind === kind), kind, filename: secondNames[kind], version: secondVersion, name: kind === 'npm' ? '@elsoul/erpc-sdk' : 'erpc-sdk', sha256: 'a'.repeat(64), files: ['unmeasured-placeholder'] }))
  template2.go = { ...template.go, version: `v${secondVersion}`, tag: `packages/go/v${secondVersion}`, sourceCommit, inventory: template.go.inventory }
  template2.rust = { mode: 'reuse', version: '0.11.0', sourceCommit: RUST_011_REUSE_SOURCE, sha256: RUST_011_REUSE_SHA256, reuse: { registry: 'crates.io', downloadUrl: `https://crates.io/api/v1/crates/erpc-sdk/0.11.0/download`, sourceCommit: RUST_011_REUSE_SOURCE, sha256: RUST_011_REUSE_SHA256, sizeInBytes: RUST_011_REUSE_SIZE, yanked: false } }
  template2.licenseProfile = { nonRust: RELEASE_SET_NON_RUST_LICENSE_PROFILE, rust: 'MIT AND Apache-2.0' }
  template2.tags = { release: `non-rust-v${secondVersion}`, go: `packages/go/v${secondVersion}`, commit: sourceCommit }
  template2.githubRelease = { title: `SDK release set: non-Rust ${secondVersion} / Rust 0.11.0`, tag: `non-rust-v${secondVersion}`, body: template.githubRelease.body, bodySha256: template.githubRelease.bodySha256, latest: true }
  template2.approval.publicAssets = template.approval.publicAssets.filter(asset => asset.role !== 'rust-crate').map(asset => RELEASE_SET_ARTIFACT_KINDS.includes(asset.role) ? { ...asset, filename: secondNames[asset.role] } : asset)
  template2.approval.bundleFiles = [...RELEASE_SET_ARTIFACT_KINDS.map(kind => secondNames[kind]), 'release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt']
  const template2File = join(directory, 'plan-template-0.12.json')
  await writeFile(template2File, `${JSON.stringify(template2)}\n`)
  const template2PlanFile = join(secondBundle, 'release-set-plan.json')
  const template2EvidenceFile = join(directory, 'template-0.12-prepared.json')
  const template2Env = { ...prepareEnv, RELEASE_SET_PLAN_FILE: template2PlanFile, RELEASE_SET_PLAN_TEMPLATE_FILE: template2File, RELEASE_SET_ARTIFACT_DIR: secondBundle, RELEASE_SET_CI_EVIDENCE_FILE: ciEvidenceFile, RELEASE_SET_PREPARED_EVIDENCE_FILE: template2EvidenceFile }
  delete template2Env.RELEASE_SET_PLAN_SHA256
  await runVerifierCli(['--release-set-prepare'], template2Env)
  const measuredTemplate2Plan = JSON.parse(await readFile(template2PlanFile, 'utf8'))
  assert.equal(measuredTemplate2Plan.versions.nonRustVersion, secondVersion)
  assert.equal(measuredTemplate2Plan.rust.reuse.sourceCommit, RUST_011_REUSE_SOURCE)
  const wrongDigestBundle = join(directory, 'wrong-digest-template-bundle')
  await mkdir(wrongDigestBundle)
  for (const filename of plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file))) await cp(join(bundle, filename), join(wrongDigestBundle, filename))
  const wrongTemplateFile = join(directory, 'wrong-digest-template.json')
  await writeFile(wrongTemplateFile, `${JSON.stringify(template)}\n`)
  await assert.rejects(runVerifierCli(['--release-set-prepare'], { ...templateEnv, RELEASE_SET_PLAN_FILE: join(wrongDigestBundle, 'release-set-plan.json'), RELEASE_SET_PLAN_TEMPLATE_FILE: wrongTemplateFile, RELEASE_SET_ARTIFACT_DIR: wrongDigestBundle, RELEASE_SET_PLAN_SHA256: '0'.repeat(64) }), /reviewed plan digest mismatch/)
  assert.deepEqual((await readdir(wrongDigestBundle)).sort(), plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file)).sort())
  await assert.rejects(runVerifierCli(['--release-set-prepare'], { ...prepareEnv, RELEASE_SET_PLAN_SHA256: '0'.repeat(64) }), /reviewed plan digest mismatch/)
  await runVerifierCli(['--release-set-ingest'], { RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile, RELEASE_SET_ARTIFACT_DIR: bundle, RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53' })
  const bundleZip = join(directory, 'bundle.zip')
  const bindingZip = join(directory, 'binding.zip')
  await execFileAsync('zip', ['-q', bundleZip, ...plan.approval.bundleFiles], { cwd: bundle })
  await execFileAsync('zip', ['-q', bindingZip, 'release-set-binding.json'], { cwd: bindingDirectory })
  const bundleZipBytes = await readFile(bundleZip)
  const bindingZipBytes = await readFile(bindingZip)
  const strictMetadata = { ...metadata, size_in_bytes: bundleZipBytes.length, digest: `sha256:${sha256Hex(bundleZipBytes)}` }
  const strictBindingMetadata = { ...bindingMetadata, size_in_bytes: bindingZipBytes.length, digest: `sha256:${sha256Hex(bindingZipBytes)}` }
  const runFile = join(directory, 'run.json')
  const artifactMetadataFile = join(directory, 'artifact-metadata.json')
  const bindingMetadataFile = join(directory, 'binding-metadata.json')
  await writeFile(runFile, JSON.stringify(run))
  await writeFile(artifactMetadataFile, JSON.stringify(strictMetadata))
  await writeFile(bindingMetadataFile, JSON.stringify(strictBindingMetadata))
  await runVerifierCli(['--release-set-verify'], {
    RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile,
    RELEASE_SET_ARTIFACT_DIR: bundle, RELEASE_SET_BINDING_DIR: bindingDirectory, RELEASE_SET_BUNDLE_ZIP_FILE: bundleZip, RELEASE_SET_BINDING_ZIP_FILE: bindingZip,
    RELEASE_SET_RUN_FILE: runFile, RELEASE_SET_ARTIFACT_METADATA_FILE: artifactMetadataFile, RELEASE_SET_BINDING_METADATA_FILE: bindingMetadataFile,
    RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53',
    REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: sourceCommit,
    EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit,
  })
  const strictEnv = {
    RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile,
    RELEASE_SET_ARTIFACT_DIR: bundle, RELEASE_SET_BINDING_DIR: bindingDirectory, RELEASE_SET_BUNDLE_ZIP_FILE: bundleZip, RELEASE_SET_BINDING_ZIP_FILE: bindingZip,
    RELEASE_SET_RUN_FILE: runFile, RELEASE_SET_ARTIFACT_METADATA_FILE: artifactMetadataFile, RELEASE_SET_BINDING_METADATA_FILE: bindingMetadataFile,
    RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53',
    REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: sourceCommit,
    EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit,
  }
  const {
    RELEASE_SET_RUN_FILE: _baselineRunFile,
    RELEASE_SET_ARTIFACT_METADATA_FILE: _baselineArtifactMetadataFile,
    RELEASE_SET_BINDING_METADATA_FILE: _baselineBindingMetadataFile,
    RELEASE_SET_BINDING_FILE: _baselineBindingFile,
    RELEASE_SET_BINDING_DIR: _baselineBindingDirectory,
    RELEASE_SET_BUNDLE_ZIP_FILE: _baselineBundleZipFile,
    RELEASE_SET_BINDING_ZIP_FILE: _baselineBindingZipFile,
    RELEASE_SET_PREPARED_RUN_ID: _baselinePreparedRunId,
    RELEASE_SET_PREPARED_RUN_ATTEMPT: _baselinePreparedRunAttempt,
    RELEASE_SET_PREPARED_ARTIFACT_ID: _baselinePreparedArtifactId,
    RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: _baselinePreparedBindingArtifactId,
    ...producerEnvBase
  } = strictEnv
  const producerPairs = [
    { runId: '74101', runAttempt: '1', artifactId: '74153', bindingArtifactId: '74171' },
    { runId: '89201', runAttempt: '1', artifactId: '89273', bindingArtifactId: '89291' },
  ]
  const makeUploadService = allocation => {
    let bundleUpload
    let bindingUpload
    const upload = async (kind, bytes) => {
      if (kind === 'bundle' && bundleUpload !== undefined) throw new Error('fixture bundle upload called more than once')
      if (kind === 'binding' && bindingUpload !== undefined) throw new Error('fixture binding upload called more than once')
      if (kind === 'binding' && bundleUpload === undefined) throw new Error('fixture binding upload requires bundle upload')
      const capturedBytes = Buffer.from(bytes)
      const captured = {
        kind,
        id: kind === 'bundle' ? allocation.artifactId : allocation.bindingArtifactId,
        bytes: capturedBytes,
        sizeInBytes: capturedBytes.length,
        sha256: sha256Hex(capturedBytes),
      }
      captured.archiveDownloadUrl = `https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/${captured.id}/zip`
      if (kind === 'bundle') bundleUpload = captured
      else bindingUpload = captured
      return captured
    }
    return {
      upload,
      get bindingArtifactId() {
        if (bindingUpload === undefined) throw new Error('fixture binding artifact ID unavailable before upload')
        return bindingUpload.id
      },
    }
  }
  const producerApiRecord = (upload, name, producerRun) => ({
    id: Number(upload.id),
    name,
    expired: false,
    size_in_bytes: upload.sizeInBytes,
    digest: `sha256:${upload.sha256}`,
    archive_download_url: upload.archiveDownloadUrl,
    workflow_run: {
      id: producerRun.id,
      repository_id: 1429568627,
      head_repository_id: 1429568627,
      head_sha: sourceCommit,
      head_branch: 'main',
      run_attempt: producerRun.run_attempt,
      path: '.github/workflows/release.yml',
    },
  })
  const bindingBodyFields = ({ runId, runAttempt, artifactId }) => ({
    schemaVersion: binding.schemaVersion,
    kind: binding.kind,
    repository: binding.repository,
    repositoryId: binding.repositoryId,
    workflowPath: binding.workflowPath,
    sourceCommit: binding.sourceCommit,
    versions: binding.versions,
    runId,
    runAttempt,
    artifactId,
    planSha256: binding.planSha256,
  })
  for (const [producerIndex, allocation] of producerPairs.entries()) {
    const service = makeUploadService(allocation)
    const producerRun = {
      id: Number(allocation.runId),
      run_attempt: Number(allocation.runAttempt),
      status: 'completed',
      conclusion: 'success',
      event: 'workflow_dispatch',
      head_branch: 'main',
      head_sha: sourceCommit,
      path: '.github/workflows/release.yml',
      repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 },
    }
    const producerRunFile = join(directory, `producer-${allocation.artifactId}-run.json`)
    await writeFile(producerRunFile, JSON.stringify(producerRun))
    const frozenBundle = await service.upload('bundle', bundleZipBytes)
    assert.equal(frozenBundle.id, allocation.artifactId)
    assert.equal(frozenBundle.sizeInBytes, bundleZipBytes.length)
    assert.equal(frozenBundle.sha256, sha256Hex(bundleZipBytes))
    const producerBindingBody = bindingBodyFields({ runId: allocation.runId, runAttempt: allocation.runAttempt, artifactId: frozenBundle.id })
    assert.equal(Object.hasOwn(producerBindingBody, 'bindingArtifactId'), false)
    const producerBindingDirectory = join(directory, `producer-${allocation.artifactId}-binding-directory`)
    await mkdir(producerBindingDirectory)
    const producerBindingFile = join(directory, `producer-${allocation.artifactId}-binding.json`)
    const producerBindingJson = JSON.stringify(producerBindingBody)
    const producerBindingBodyDigest = sha256Hex(Buffer.from(producerBindingJson))
    await writeFile(producerBindingFile, producerBindingJson)
    await writeFile(join(producerBindingDirectory, 'release-set-binding.json'), producerBindingJson)
    const producerBindingZip = join(directory, `producer-${allocation.artifactId}-binding.zip`)
    await execFileAsync('zip', ['-q', producerBindingZip, 'release-set-binding.json'], { cwd: producerBindingDirectory })
    const frozenBindingBytes = await readFile(producerBindingZip)
    const frozenBindingDigest = sha256Hex(frozenBindingBytes)
    assert.throws(() => service.bindingArtifactId, /unavailable before upload/)
    const allocatedBinding = await service.upload('binding', frozenBindingBytes)
    assert.equal(service.bindingArtifactId, allocatedBinding.id)
    assert.equal(allocatedBinding.id, allocation.bindingArtifactId)
    assert.equal(allocatedBinding.sizeInBytes, frozenBindingBytes.length)
    assert.equal(allocatedBinding.sha256, frozenBindingDigest)
    assert.equal(sha256Hex(await readFile(producerBindingFile)), producerBindingBodyDigest)
    assert.equal(sha256Hex(await readFile(producerBindingZip)), frozenBindingDigest)
    assert.equal(sha256Hex(await readFile(bundleZip)), frozenBundle.sha256)
    const bundleName = `release-set-bundle-${sourceCommit}`
    const bindingName = `release-set-binding-${allocation.runId}-${allocation.runAttempt}`
    const producerArtifact = producerApiRecord(frozenBundle, bundleName, producerRun)
    const producerBindingArtifact = producerApiRecord(allocatedBinding, bindingName, producerRun)
    const producerArtifactMetadataFile = join(directory, `producer-${allocation.artifactId}-artifact-metadata.json`)
    const producerBindingMetadataFile = join(directory, `producer-${allocation.artifactId}-binding-metadata.json`)
    await writeFile(producerArtifactMetadataFile, JSON.stringify(producerArtifact))
    await writeFile(producerBindingMetadataFile, JSON.stringify(producerBindingArtifact))
    const producerExpected = {
      runId: allocation.runId,
      runAttempt: allocation.runAttempt,
      artifactId: frozenBundle.id,
      bindingArtifactId: allocatedBinding.id,
      sourceCommit,
      bundleName,
      bindingName,
    }
    const producerEnv = {
      ...producerEnvBase,
      RELEASE_SET_RUN_FILE: producerRunFile,
      RELEASE_SET_ARTIFACT_DIR: bundle,
      RELEASE_SET_BINDING_FILE: producerBindingFile,
      RELEASE_SET_BINDING_DIR: producerBindingDirectory,
      RELEASE_SET_BUNDLE_ZIP_FILE: bundleZip,
      RELEASE_SET_BINDING_ZIP_FILE: producerBindingZip,
      RELEASE_SET_ARTIFACT_METADATA_FILE: producerArtifactMetadataFile,
      RELEASE_SET_BINDING_METADATA_FILE: producerBindingMetadataFile,
      RELEASE_SET_PREPARED_RUN_ID: producerExpected.runId,
      RELEASE_SET_PREPARED_RUN_ATTEMPT: producerExpected.runAttempt,
      RELEASE_SET_PREPARED_ARTIFACT_ID: producerExpected.artifactId,
      RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: producerExpected.bindingArtifactId,
    }
    if (producerIndex === 1) {
      const staleExpectedEnv = {
        ...producerEnv,
        RELEASE_SET_PREPARED_ARTIFACT_ID: producerPairs[0].artifactId,
        RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: producerPairs[0].bindingArtifactId,
      }
      await assert.rejects(runVerifierCli(['--release-set-verify'], staleExpectedEnv), /ID mismatch/)
      t.diagnostic(`stale expected pair ${producerPairs[0].artifactId}/${producerPairs[0].bindingArtifactId} rejected against allocated ${frozenBundle.id}/${allocatedBinding.id}`)
    }
    const helperResult = await verifyReleaseSetPreparation({
      plan,
      context: validContext,
      run: producerRun,
      artifact: producerArtifact,
      bindingArtifact: producerBindingArtifact,
      binding: producerBindingBody,
      bundleZip,
      bindingZip: producerBindingZip,
      artifactDirectory: bundle,
      bindingDirectory: producerBindingDirectory,
      expected: producerExpected,
    })
    assert.equal(helperResult.bundleZip.id, Number(frozenBundle.id))
    assert.equal(helperResult.bindingZip.id, Number(allocatedBinding.id))
    await runVerifierCli(['--release-set-verify'], producerEnv)
    t.diagnostic(`producer allocation pair ${producerIndex + 1}: bundle=${frozenBundle.id}, binding=${allocatedBinding.id}`)
  }
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '54' }), /ID mismatch/)
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '9007199254740993' }), /safe positive numeric ID/)
  const differentBindingDirectory = join(directory, 'different-binding')
  await mkdir(differentBindingDirectory)
  const differentBinding = { ...binding, bindingArtifactId: '54' }
  const differentBindingFile = join(directory, 'different-binding.json')
  await writeFile(differentBindingFile, JSON.stringify(differentBinding))
  await writeFile(join(differentBindingDirectory, 'release-set-binding.json'), JSON.stringify(differentBinding))
  const differentBindingMetadataFile = join(directory, 'different-binding-metadata.json')
  await writeFile(differentBindingMetadataFile, JSON.stringify({ ...strictBindingMetadata, id: 54, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/54/zip' }))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_FILE: differentBindingFile, RELEASE_SET_BINDING_DIR: differentBindingDirectory, RELEASE_SET_BINDING_METADATA_FILE: differentBindingMetadataFile, RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '54' }), /unknown field|ZIP member bytes differ|binding ZIP\/consumed binding mismatch/)
  await writeFile(join(bindingDirectory, 'unrelated.json'), 'unrelated')
  await assert.rejects(runVerifierCli(['--release-set-verify'], strictEnv), /ZIP members do not equal consumed files|exactly release-set-binding/)
  await rm(join(bindingDirectory, 'unrelated.json'))
  await writeFile(join(bindingDirectory, 'release-set-binding.json'), JSON.stringify(binding))
  const symlinkZip = join(directory, 'symlink-binding.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"release-set-binding.json"); z.writestr("release-set-binding.json",open(sys.argv[2],"rb").read()); z.close()', symlinkZip, bindingFile])
  const symlinkBytes = await readFile(symlinkZip)
  const symlinkMetadataFile = join(directory, 'symlink-binding-metadata.json')
  await writeFile(symlinkMetadataFile, JSON.stringify({ ...strictBindingMetadata, size_in_bytes: symlinkBytes.length, digest: `sha256:${sha256Hex(symlinkBytes)}` }))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_ZIP_FILE: symlinkZip, RELEASE_SET_BINDING_METADATA_FILE: symlinkMetadataFile }), /non-regular|symlink/)
  await assert.rejects(runVerifierCli(['--release-set-verify'], {
    RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile, RELEASE_SET_ARTIFACT_DIR: bundle,
    RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53',
    REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: sourceCommit,
    EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit,
  }), /Missing RELEASE_SET_RUN_FILE/)
  await assert.rejects(runVerifierCli(['--release-set-verify'], {
    RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile, RELEASE_SET_ARTIFACT_DIR: bundle,
    RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53',
    REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: 'd'.repeat(40), EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit,
  }), /event SHA mismatch|Missing RELEASE_SET_RUN_FILE/)
  const recomputedBindingMetadata = async zipFile => {
    const bytes = await readFile(zipFile)
    return { ...strictBindingMetadata, size_in_bytes: bytes.length, digest: `sha256:${sha256Hex(bytes)}` }
  }
  const b1DifferentBindingDirectory = join(directory, 'b1-different-binding-directory')
  await mkdir(b1DifferentBindingDirectory)
  await writeFile(join(b1DifferentBindingDirectory, 'release-set-binding.json'), JSON.stringify({ ...binding, sourceCommit: 'd'.repeat(40) }))
  const b1DifferentBindingZip = join(directory, 'b1-different-binding.zip')
  await execFileAsync('zip', ['-q', b1DifferentBindingZip, 'release-set-binding.json'], { cwd: b1DifferentBindingDirectory })
  const b1DifferentBindingMetadataFile = join(directory, 'b1-different-binding-metadata.json')
  await writeFile(b1DifferentBindingMetadataFile, JSON.stringify(await recomputedBindingMetadata(b1DifferentBindingZip)))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_DIR: b1DifferentBindingDirectory, RELEASE_SET_BINDING_ZIP_FILE: b1DifferentBindingZip, RELEASE_SET_BINDING_METADATA_FILE: b1DifferentBindingMetadataFile }), /binding ZIP\/consumed binding mismatch/)

  const b1UnrelatedBindingDirectory = join(directory, 'b1-unrelated-binding-directory')
  await mkdir(b1UnrelatedBindingDirectory)
  await writeFile(join(b1UnrelatedBindingDirectory, 'unrelated.json'), '{"unrelated":true}\n')
  const b1UnrelatedBindingZip = join(directory, 'b1-unrelated-binding.zip')
  await execFileAsync('zip', ['-q', b1UnrelatedBindingZip, 'unrelated.json'], { cwd: b1UnrelatedBindingDirectory })
  const b1UnrelatedBindingMetadataFile = join(directory, 'b1-unrelated-binding-metadata.json')
  await writeFile(b1UnrelatedBindingMetadataFile, JSON.stringify(await recomputedBindingMetadata(b1UnrelatedBindingZip)))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_DIR: b1UnrelatedBindingDirectory, RELEASE_SET_BINDING_ZIP_FILE: b1UnrelatedBindingZip, RELEASE_SET_BINDING_METADATA_FILE: b1UnrelatedBindingMetadataFile }), /exactly release-set-binding/)

  const typedSymlinkZip = join(directory, 'b1-typed-symlink-binding.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"release-set-binding.json"); z.writestr("release-set-binding.json",open(sys.argv[2],"rb").read()); z.close()', typedSymlinkZip, bindingFile])
  const typedSymlinkMetadataFile = join(directory, 'b1-typed-symlink-binding-metadata.json')
  await writeFile(typedSymlinkMetadataFile, JSON.stringify(await recomputedBindingMetadata(typedSymlinkZip)))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_ZIP_FILE: typedSymlinkZip, RELEASE_SET_BINDING_METADATA_FILE: typedSymlinkMetadataFile }), /non-regular|symlink/)
  const npmPublisherFile = join(directory, 'npm-publisher.json')
  await writeFile(npmPublisherFile, JSON.stringify({ repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'npm', publisherRunId: '39871872971', publisherAttempt: '1' }))
  const npmOutput = join(directory, 'npm-receipt.json')
  await writeFile(npmOutput, `${JSON.stringify({ schemaVersion: 1, kind: 'npm-public-observation', state: 'observed' })}\n`)
  const npmWork = join(directory, 'npm-work')
  await mkdir(npmWork)
  const npmCliEnvironment = { ...strictEnv, RELEASE_SET_NPM_PUBLISHER_FILE: npmPublisherFile, RELEASE_SET_NPM_OUTPUT_FILE: npmOutput, RELEASE_SET_NPM_WORK_DIR: npmWork, RELEASE_SET_NPM_OBSERVER_RUN_ID: '9001', RELEASE_SET_NPM_OBSERVER_ATTEMPT: '1', RELEASE_SET_NPM_OBSERVER_WORKFLOW: '.github/workflows/release.yml', RELEASE_SET_NPM_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_NPM_NODE: process.execPath, RELEASE_SET_NPM_CLI: process.execPath, RELEASE_SET_NPM_PYTHON: process.execPath }
  delete npmCliEnvironment.RELEASE_SET_RUN_FILE
  await assert.rejects(runVerifierCli(['--release-set-npm-observe'], npmCliEnvironment), /Missing RELEASE_SET_RUN_FILE/)
  await assert.rejects(() => readFile(npmOutput, 'utf8'), { code: 'ENOENT' })
  await assert.rejects(runVerifierCli(['--release-set-observe'], { RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_PROOF_FILE: join(directory, 'missing-proof.json') }), /unavailable until checkpoint B/)
  const rustCliFixture = join(directory, 'rust-cli-public-fixture.mjs')
  await writeFile(rustCliFixture, `import { readFileSync } from 'node:fs'
let clock = 0
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true })
globalThis.fetch = async url => {
  const value = String(url)
  if (process.env.RUST_FIXTURE_MODE === 'absent') { clock = 600001; return new Response('{}', { status: 404 }) }
  if (value === 'https://crates.io/api/v1/crates/erpc-sdk/0.11.0') return new Response(JSON.stringify({ version: { crate: 'erpc-sdk', num: '0.11.0', checksum: process.env.RUST_FIXTURE_SHA, yanked: false } }), { status: 200 })
  if (value === 'https://crates.io/api/v1/crates/erpc-sdk/0.11.0/download') return new Response(null, { status: 302, headers: { location: 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-0.11.0.crate' } })
  if (value === 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-0.11.0.crate') return new Response(readFileSync(process.env.RUST_FIXTURE_CRATE), { status: 200 })
  throw new Error('unexpected Rust fixture URL ' + value)
}
`)
  const rustBaseEnvironment = { ...strictEnv, NODE_OPTIONS: `--import=${rustCliFixture}`, RELEASE_SET_RUST_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_RUST_OBSERVER_RUN_ID: '89201', RELEASE_SET_RUST_OBSERVER_ATTEMPT: '1', RELEASE_SET_RUST_OBSERVER_WORKFLOW: '.github/workflows/release.yml', RUST_FIXTURE_SHA: plan.rust.sha256, RUST_FIXTURE_CRATE: join(bundle, `erpc-sdk-${version}.crate`) }
  const rustCompleteWork = join(directory, 'rust-complete-work')
  const rustCompleteOutput = join(directory, 'rust-complete.json')
  await mkdir(rustCompleteWork)
  const rustCompleteResult = await runVerifierCli(['--release-set-rust-observe'], { ...rustBaseEnvironment, RELEASE_SET_RUST_WORK_DIR: rustCompleteWork, RELEASE_SET_RUST_OUTPUT_FILE: rustCompleteOutput })
  assert.match(rustCompleteResult.stdout, /^rust-public-observation=/m)
  assert.equal(JSON.parse(await readFile(rustCompleteOutput, 'utf8')).complete, true)
  const rustAbsentWork = join(directory, 'rust-absent-work')
  const rustAbsentOutput = join(directory, 'rust-absent.json')
  await mkdir(rustAbsentWork)
  await writeFile(rustAbsentOutput, JSON.stringify({ schemaVersion: 1, kind: 'rust-artifact-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-rust-observe'], { ...rustBaseEnvironment, RUST_FIXTURE_MODE: 'absent', RELEASE_SET_RUST_WORK_DIR: rustAbsentWork, RELEASE_SET_RUST_OUTPUT_FILE: rustAbsentOutput }), /rust-public-observation-incomplete/)
  await assert.rejects(() => readFile(rustAbsentOutput, 'utf8'), { code: 'ENOENT' })
  const wheelDescriptor = plan.artifacts.find(artifact => artifact.kind === 'pypi-wheel')
  const sdistDescriptor = plan.artifacts.find(artifact => artifact.kind === 'pypi-sdist')
  const pypiWheelPath = join(bundle, wheelDescriptor.filename)
  const pypiSdistPath = join(bundle, sdistDescriptor.filename)
  const pypiCliFixture = join(directory, 'pypi-cli-public-fixture.mjs')
  // Reading PYPI_FIXTURE_METADATA moves the clock past the five-minute wait for the second file.
  // PYPI_FIXTURE_FIRST_METADATA, when set, is the answer of the first read. The wait between two reads takes no time.
  await writeFile(pypiCliFixture, `import { readFileSync } from 'node:fs'
let clock = 0
let first = process.env.PYPI_FIXTURE_FIRST_METADATA
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (callback, delay, ...rest) => realSetTimeout(callback, delay === 30_000 ? 0 : delay, ...rest)
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true })
globalThis.fetch = async url => {
  const value = String(url)
  if (value.endsWith('/json') && first) { const file = first; first = undefined; return new Response(readFileSync(file), { status: 200 }) }
  if (value.endsWith('/json')) { clock = 300_001; return new Response(readFileSync(process.env.PYPI_FIXTURE_METADATA), { status: 200 }) }
  if (value.endsWith('.whl')) return new Response(readFileSync(process.env.PYPI_FIXTURE_WHEEL), { status: 200 })
  if (value.endsWith('.tar.gz')) return new Response(readFileSync(process.env.PYPI_FIXTURE_SDIST), { status: 200 })
  if (value.endsWith('/provenance')) return new Response('{}', { status: 200 })
  throw new Error('unexpected PyPI fixture URL ' + value)
}
`)
  const pypiFixturePython = join(directory, 'pypi-cli-python-fixture')
  const pypiRealPython = (await execFileAsync('which', ['python3'])).stdout.trim()
  await writeFile(pypiFixturePython, `#!/bin/sh
set -eu
if [ "$1" = '-m' ] && [ "$2" = 'pypi_attestations' ]; then exit 0; fi
if [ "$1" = '-m' ] && [ "$2" = 'pip' ]; then exit 0; fi
if [ "$1" = '-c' ] && printf '%s' "$2" | grep -q 'import sys,importlib.metadata,cryptography'; then printf '3.12.11\\n0.0.30\\n50.0.2\\n'; exit 0; fi
if [ "$1" = '-c' ] && printf '%s' "$2" | grep -q 'from pypi_attestations'; then
  filename="$4"; digest="$5"; source='${sourceCommit}'
  printf '{"claims":{"1.3.6.1.4.1.57264.1.8":"https://token.actions.githubusercontent.com","1.3.6.1.4.1.57264.1.9":"https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main","1.3.6.1.4.1.57264.1.10":"%s","1.3.6.1.4.1.57264.1.12":"https://github.com/elsoul/erpc-sdk","1.3.6.1.4.1.57264.1.13":"%s","1.3.6.1.4.1.57264.1.14":"refs/heads/main","1.3.6.1.4.1.57264.1.15":"1429568627","1.3.6.1.4.1.57264.1.18":"https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main","1.3.6.1.4.1.57264.1.19":"%s","1.3.6.1.4.1.57264.1.20":"workflow_dispatch","1.3.6.1.4.1.57264.1.21":"https://github.com/elsoul/erpc-sdk/actions/runs/39871872971/attempts/1","1.3.6.1.4.1.57264.1.23":"pypi","1.3.6.1.4.1.57264.1.24":"repo:elsoul@42315168/erpc-sdk@1429568627:environment:pypi"},"publisher":{"kind":"GitHub","repository":"elsoul/erpc-sdk","workflow":"release.yml","environment":"pypi"},"subject":{"name":"%s","digest":{"sha256":"%s"}}}' "$source" "$source" "$source" "$filename" "$digest"
  exit 0
fi
if [ "$1" = '-m' ] && [ "$2" = 'venv' ]; then mkdir -p "$3/bin"; cp "$0" "$3/bin/python"; chmod +x "$3/bin/python"; exit 0; fi
if [ "$1" = '-m' ] && [ "$2" = 'build' ] && [ "$3" = '--version' ]; then printf 'build 1.6.0\\n'; exit 0; fi
if [ "$1" = '-m' ] && [ "$2" = 'build' ]; then outdir="$5"; mkdir -p "$outdir"; cp '${pypiWheelPath}' "$outdir/$(basename '${pypiWheelPath}')"; exit 0; fi
if [ "$1" = '-c' ] && printf '%s' "$2" | grep -q 'import erpc_sdk'; then venv=$(dirname "$(dirname "$0")"); origin="$venv/lib/python3.12/site-packages/erpc_sdk/__init__.py"; mkdir -p "$(dirname "$origin")"; printf '__version__ = "0.11.0"\\n' > "$origin"; printf '{"origin":"%s","version":"0.11.0"}\\n' "$origin"; exit 0; fi
exec ${JSON.stringify(pypiRealPython)} "$@"
`)
  await chmod(pypiFixturePython, 0o755)
  const pypiMetadataFile = join(directory, 'pypi-cli-metadata.json')
  const pypiPublisherFile = join(directory, 'pypi-cli-publishers.json')
  const publisherContext = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'pypi', publisherRunId: '39871872971', publisherAttempt: '1' }
  await writeFile(pypiPublisherFile, JSON.stringify({ [wheelDescriptor.filename]: publisherContext, [sdistDescriptor.filename]: publisherContext }))
  const pypiMetadata = includeSdist => ({ info: { name: 'erpc-sdk', version }, urls: [wheelDescriptor, ...(includeSdist ? [sdistDescriptor] : [])].map(descriptor => ({ filename: descriptor.filename, url: `https://files.pythonhosted.org/packages/fixture/${descriptor.filename}`, packagetype: descriptor.kind === 'pypi-wheel' ? 'bdist_wheel' : 'sdist', yanked: false, digests: { sha256: descriptor.sha256 } })) })
  const pypiBaseEnvironment = { ...strictEnv, NODE_OPTIONS: `--import=${pypiCliFixture}`, RELEASE_SET_PYPI_PUBLISHERS_FILE: pypiPublisherFile, RELEASE_SET_PYPI_PYTHON: pypiFixturePython, RELEASE_SET_PYPI_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_PYPI_OBSERVER_RUN_ID: '89201', RELEASE_SET_PYPI_OBSERVER_ATTEMPT: '1', RELEASE_SET_PYPI_OBSERVER_WORKFLOW: '.github/workflows/release.yml', PYPI_FIXTURE_METADATA: pypiMetadataFile, PYPI_FIXTURE_WHEEL: pypiWheelPath, PYPI_FIXTURE_SDIST: pypiSdistPath, PYPI_REAL_PYTHON: pypiRealPython }
  const pypiCompleteWork = join(directory, 'pypi-complete-work')
  const pypiCompleteOutput = join(directory, 'pypi-complete.json')
  await mkdir(pypiCompleteWork)
  await writeFile(pypiMetadataFile, JSON.stringify(pypiMetadata(true)))
  const pypiFirstMetadataFile = join(directory, 'pypi-cli-first-metadata.json')
  await writeFile(pypiFirstMetadataFile, JSON.stringify(pypiMetadata(false)))
  const pypiCompleteResult = await runVerifierCli(['--release-set-pypi-observe'], { ...pypiBaseEnvironment, PYPI_FIXTURE_FIRST_METADATA: pypiFirstMetadataFile, RELEASE_SET_PYPI_WORK_DIR: pypiCompleteWork, RELEASE_SET_PYPI_OUTPUT_FILE: pypiCompleteOutput })
  assert.match(pypiCompleteResult.stdout, /^pypi-public-observation=/m)
  assert.equal(JSON.parse(await readFile(pypiCompleteOutput, 'utf8')).complete, true)
  const pypiPartialWork = join(directory, 'pypi-partial-work')
  const pypiPartialOutput = join(directory, 'pypi-partial.json')
  await mkdir(pypiPartialWork)
  await writeFile(pypiPartialOutput, JSON.stringify({ schemaVersion: 1, kind: 'pypi-public-observation', state: 'observed', complete: true }))
  await writeFile(pypiMetadataFile, JSON.stringify(pypiMetadata(false)))
  await assert.rejects(runVerifierCli(['--release-set-pypi-observe'], { ...pypiBaseEnvironment, RELEASE_SET_PYPI_WORK_DIR: pypiPartialWork, RELEASE_SET_PYPI_OUTPUT_FILE: pypiPartialOutput }), /pypi-public-observation-incomplete/)
  await assert.rejects(() => readFile(pypiPartialOutput, 'utf8'), { code: 'ENOENT' })
  const pypiPartialPreflightWork = join(directory, 'pypi-partial-preflight-work')
  const pypiPartialPreflightOutput = join(directory, 'pypi-partial-preflight.json')
  await mkdir(pypiPartialPreflightWork)
  const pypiPartialPreflightResult = await runVerifierCli(['--release-set-pypi-observe'], { ...pypiBaseEnvironment, RELEASE_SET_PYPI_PREFLIGHT_ONLY: 'true', RELEASE_SET_PYPI_WORK_DIR: pypiPartialPreflightWork, RELEASE_SET_PYPI_OUTPUT_FILE: pypiPartialPreflightOutput })
  assert.match(pypiPartialPreflightResult.stdout, /^pypi-public-observation-partial=/m)
  assert.equal(JSON.parse(await readFile(pypiPartialPreflightOutput, 'utf8')).state, 'partial')
  const goCliGit = join(directory, 'go-cli-git-fixture')
  await writeFile(goCliGit, `#!/usr/bin/env node\nconsole.log('${sourceCommit}\\trefs/tags/packages/go/v0.11.0')\n`)
  await chmod(goCliGit, 0o755)
  const goCliPython = join(directory, 'go-cli-python-fixture')
  await writeFile(goCliPython, '#!/usr/bin/env node\nconsole.log("Python 3.12.11")\n')
  await chmod(goCliPython, 0o755)
  const goCliWork = join(directory, 'go-cli-work'); const goCliOutput = join(directory, 'go-cli-output.json')
  await mkdir(goCliWork)
  await writeFile(goCliOutput, JSON.stringify({ schemaVersion: 1, kind: 'go-public-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-go-observe'], { ...strictEnv, RELEASE_SET_GO_WORK_DIR: goCliWork, RELEASE_SET_GO_OUTPUT_FILE: goCliOutput, RELEASE_SET_GO_GIT: goCliGit, RELEASE_SET_GO_GO: '/usr/bin/false', RELEASE_SET_GO_PYTHON: goCliPython, RELEASE_SET_GO_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_GO_OBSERVER_RUN_ID: '89201', RELEASE_SET_GO_OBSERVER_ATTEMPT: '1', RELEASE_SET_GO_OBSERVER_WORKFLOW: '.github/workflows/release.yml', GO_CLI_SOURCE: sourceCommit }), /go-observe-proxy-version-failed/)
  await assert.rejects(() => readFile(goCliOutput, 'utf8'), { code: 'ENOENT' })
  const githubBarrierWork = join(directory, 'github-barrier-work'); const githubBarrierOutput = join(directory, 'github-barrier.json'); await mkdir(githubBarrierWork); await writeFile(githubBarrierOutput, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-github-observe'], { ...strictEnv, RELEASE_SET_RUN_FILE: undefined, RELEASE_SET_GITHUB_WORK_DIR: githubBarrierWork, RELEASE_SET_GITHUB_OUTPUT_FILE: githubBarrierOutput, RELEASE_SET_GITHUB_DESCRIPTOR_FILE: join(directory, 'missing-github-descriptor.json'), RELEASE_SET_GITHUB_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_GITHUB_OBSERVER_RUN_ID: '89201', RELEASE_SET_GITHUB_OBSERVER_ATTEMPT: '1', RELEASE_SET_GITHUB_OBSERVER_WORKFLOW: '.github/workflows/release.yml' }), /Missing RELEASE_SET_RUN_FILE/)
  await assert.rejects(() => readFile(githubBarrierOutput, 'utf8'), { code: 'ENOENT' })
  const githubCliBody = plan.githubRelease.body; const githubCliAssets = { 'go-proof.json': 'cli go proof', 'release-body.md': githubCliBody }
  const githubCliDescriptor = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', releaseTag: 'non-rust-v0.11.0', title: 'SDK release set: non-Rust 0.11.0 / Rust 0.11.0', bodySha256: sha256Hex(githubCliBody), sourceCommit, releaseId: '777', requirePublic: true, prerelease: false, assets: Object.entries(githubCliAssets).map(([filename, content], index) => ({ role: index === 0 ? 'go-proof' : 'release-body', filename, sha256: sha256Hex(content), sizeInBytes: Buffer.byteLength(content) })) }
  const githubCliDescriptorFile = join(directory, 'github-cli-descriptor.json'); await writeFile(githubCliDescriptorFile, JSON.stringify(githubCliDescriptor))
  const githubCliFixture = join(directory, 'github-cli-fetch-fixture.mjs')
  await writeFile(githubCliFixture, `const body = ${JSON.stringify(githubCliBody)}; const assets = ${JSON.stringify(githubCliAssets)}; const source = ${JSON.stringify(sourceCommit)}; const release = { id: 777, tag_name: 'non-rust-v0.11.0', name: 'SDK release set: non-Rust 0.11.0 / Rust 0.11.0', body, draft: false, prerelease: false, target_commitish: source }; const records = [{ id: 7001, name: 'go-proof.json', digest: 'sha256:${sha256Hex(githubCliAssets['go-proof.json'])}' }, { id: 7002, name: 'release-body.md', digest: 'sha256:${sha256Hex(githubCliAssets['release-body.md'])}' }]; globalThis.fetch = async (url, options = {}) => { if (options.method && options.method !== 'GET') throw new Error('non-GET'); const value = String(url); if (value.includes('/releases?')) return new Response(JSON.stringify([release]), { status: 200 }); if (value.endsWith('/releases/777')) return new Response(JSON.stringify(release), { status: 200 }); if (value.endsWith('/releases/777/assets?per_page=100')) return new Response(JSON.stringify(records), { status: 200 }); if (value.endsWith('/releases/assets/7001')) return new Response(Buffer.from(assets['go-proof.json']), { status: 200 }); if (value.endsWith('/releases/assets/7002')) return new Response(Buffer.from(assets['release-body.md']), { status: 200 }); return new Response('missing', { status: 404 }); };\n`)
  const githubCliWork = join(directory, 'github-cli-work'); const githubCliOutput = join(directory, 'github-cli-output.json'); await mkdir(githubCliWork); await writeFile(githubCliOutput, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-github-observe'], { ...strictEnv, NODE_OPTIONS: `--import=${githubCliFixture}`, RELEASE_SET_GITHUB_WORK_DIR: githubCliWork, RELEASE_SET_GITHUB_OUTPUT_FILE: githubCliOutput, RELEASE_SET_GITHUB_DESCRIPTOR_FILE: githubCliDescriptorFile, RELEASE_SET_GITHUB_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_GITHUB_OBSERVER_RUN_ID: '89201', RELEASE_SET_GITHUB_OBSERVER_ATTEMPT: '1', RELEASE_SET_GITHUB_OBSERVER_WORKFLOW: '.github/workflows/release.yml' }), /asset inventory/)
  await assert.rejects(() => readFile(githubCliOutput, 'utf8'), { code: 'ENOENT' })
  const goCliPlan = structuredClone(plan)
  const goCliFiles = { LICENSE: 'MIT\n', 'LICENSES/Apache-2.0.txt': 'Apache\n', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt': 'BSD\n', 'THIRD_PARTY_NOTICES.md': 'notice\n', 'go.mod': `module ${goCliPlan.go.module}\n\ngo 1.26.0\n`, 'rpc.go': 'package erpc\n' }
  const goCliInventoryFiles = Object.entries(goCliFiles).map(([path, contents]) => ({ path, sha256: sha256Hex(contents) }))
  goCliPlan.go.inventory = { files: goCliInventoryFiles, inventorySha256: sha256Hex(canonicalJson(goCliInventoryFiles)) }
  const goCliPlanDirectory = join(directory, 'go-cli-plan-bundle')
  await cp(bundle, goCliPlanDirectory, { recursive: true })
  await writeFile(join(goCliPlanDirectory, 'release-set-plan.json'), `${canonicalJson(goCliPlan)}\n`)
  const goCliPlanSha = releaseSetPlanDigest(goCliPlan)
  await writeFile(join(goCliPlanDirectory, 'release-set-plan.sha256'), `${goCliPlanSha}\n`)
  await writeFile(join(goCliPlanDirectory, 'go-inventory.json'), `${canonicalJson(goCliPlan.go.inventory)}\n`)
  const goCliChecksumFiles = goCliPlan.approval.bundleFiles.filter(file => file !== 'checksums.txt')
  await writeFile(join(goCliPlanDirectory, 'checksums.txt'), `${(await Promise.all(goCliChecksumFiles.map(async file => `${sha256Hex(await readFile(join(goCliPlanDirectory, file)))}  ./${file}`))).join('\n')}\n`)
  const goCliBinding = { ...binding, planSha256: goCliPlanSha }
  const goCliBindingFile = join(directory, 'go-cli-binding.json'); const goCliBindingDirectory = join(directory, 'go-cli-binding-directory')
  await mkdir(goCliBindingDirectory)
  await writeFile(goCliBindingFile, JSON.stringify(goCliBinding)); await writeFile(join(goCliBindingDirectory, 'release-set-binding.json'), JSON.stringify(goCliBinding))
  const goCliBundleZip = join(directory, 'go-cli-bundle.zip'); const goCliBindingZip = join(directory, 'go-cli-binding.zip')
  await execFileAsync('zip', ['-q', goCliBundleZip, ...goCliPlan.approval.bundleFiles], { cwd: goCliPlanDirectory })
  await execFileAsync('zip', ['-q', goCliBindingZip, 'release-set-binding.json'], { cwd: goCliBindingDirectory })
  const goCliBundleBytes = await readFile(goCliBundleZip); const goCliBindingBytes = await readFile(goCliBindingZip)
  const goCliArtifactMetadataFile = join(directory, 'go-cli-artifact-metadata.json'); const goCliBindingMetadataFile = join(directory, 'go-cli-binding-metadata.json')
  await writeFile(goCliArtifactMetadataFile, JSON.stringify({ ...strictMetadata, size_in_bytes: goCliBundleBytes.length, digest: `sha256:${sha256Hex(goCliBundleBytes)}` }))
  await writeFile(goCliBindingMetadataFile, JSON.stringify({ ...strictBindingMetadata, size_in_bytes: goCliBindingBytes.length, digest: `sha256:${sha256Hex(goCliBindingBytes)}` }))
  const goCliModuleRoot = join(directory, 'go-cli-module'); const goCliModulePrefix = `${goCliPlan.go.module}@${goCliPlan.go.version}`
  await mkdir(join(goCliModuleRoot, goCliModulePrefix), { recursive: true })
  await mkdir(join(goCliModuleRoot, goCliModulePrefix, 'LICENSES'), { recursive: true })
  for (const [file, contents] of Object.entries(goCliFiles)) await writeFile(join(goCliModuleRoot, goCliModulePrefix, file), contents)
  const goCliModuleZip = join(directory, 'go-cli-module.zip')
  await execFileAsync('zip', ['-q', '-r', goCliModuleZip, goCliModulePrefix], { cwd: goCliModuleRoot })
  const goCliGo = join(directory, 'go-cli-go-fixture')
  await writeFile(goCliGo, `#!/usr/bin/env node\nimport { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'\nimport { join } from 'node:path'\nconst args = process.argv.slice(2)\nif (args[0] === 'version') { console.log('go version go1.26.11 linux/arm64'); process.exit(0) }\nif (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {\n  const cache = process.env.GOMODCACHE; const download = join(cache, 'download'); mkdirSync(download, { recursive: true }); const info = join(download, 'module.info'); const goMod = join(download, 'module.mod'); const zip = join(download, 'module.zip'); const dir = join(cache, 'module-dir'); mkdirSync(dir, { recursive: true }); writeFileSync(info, JSON.stringify({ Version: '${goCliPlan.go.version}' })); writeFileSync(goMod, ${JSON.stringify(goCliFiles['go.mod'])}); copyFileSync(${JSON.stringify(goCliModuleZip)}, zip); console.log(JSON.stringify({ Path: '${goCliPlan.go.module}', Version: '${goCliPlan.go.version}', Info: info, GoMod: goMod, Zip: zip, Dir: dir, Sum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', GoModSum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', Origin: { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: '${sourceCommit}', Ref: 'refs/tags/${goCliPlan.go.tag}', Subdir: 'packages/go' } })); process.exit(0)\n}\nif (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) process.exit(0)\nif (args[0] === 'run') process.exit(0)\nprocess.exit(99)\n`)
  await chmod(goCliGo, 0o755)
  const goCliPythonPath = (await execFileAsync('which', ['python3.12'])).stdout.trim()
  const goCliGitPositive = join(directory, 'go-cli-git-positive')
  await writeFile(goCliGitPositive, `#!/usr/bin/env node\nconsole.log('${sourceCommit}\\trefs/tags/${goCliPlan.go.tag}')\n`); await chmod(goCliGitPositive, 0o755)
  const goCliBaseEnvironment = { ...strictEnv, RELEASE_SET_PLAN_FILE: join(goCliPlanDirectory, 'release-set-plan.json'), RELEASE_SET_PLAN_SHA256: goCliPlanSha, RELEASE_SET_BINDING_FILE: goCliBindingFile, RELEASE_SET_ARTIFACT_DIR: goCliPlanDirectory, RELEASE_SET_BINDING_DIR: goCliBindingDirectory, RELEASE_SET_BUNDLE_ZIP_FILE: goCliBundleZip, RELEASE_SET_BINDING_ZIP_FILE: goCliBindingZip, RELEASE_SET_ARTIFACT_METADATA_FILE: goCliArtifactMetadataFile, RELEASE_SET_BINDING_METADATA_FILE: goCliBindingMetadataFile, RELEASE_SET_GO_GIT: goCliGitPositive, RELEASE_SET_GO_GO: goCliGo, RELEASE_SET_GO_PYTHON: goCliPythonPath, RELEASE_SET_GO_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_GO_OBSERVER_RUN_ID: '89201', RELEASE_SET_GO_OBSERVER_ATTEMPT: '1', RELEASE_SET_GO_OBSERVER_WORKFLOW: '.github/workflows/release.yml' }
  const goCliPositiveWork = join(directory, 'go-cli-positive-work'); const goCliPositiveOutput = join(directory, 'go-cli-positive.json'); await mkdir(goCliPositiveWork)
  const goCliPositiveResult = await runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, RELEASE_SET_GO_WORK_DIR: goCliPositiveWork, RELEASE_SET_GO_OUTPUT_FILE: goCliPositiveOutput })
  assert.match(goCliPositiveResult.stdout, /^go-public-observation=/m)
  const goCliPositiveReceipt = JSON.parse(await readFile(goCliPositiveOutput, 'utf8')); assert.equal(goCliPositiveReceipt.complete, true); assert.equal(goCliPositiveReceipt.proxy.consumerExitCode, 0); assert.equal(goCliPositiveReceipt.direct.consumerExitCode, 0)
  const deadlinePreload = join(directory, 'go-cli-deadline-preload.mjs')
  await writeFile(deadlinePreload, `import fsp from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module'; let clock = 0; Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true }); const originalRename = fsp.rename; fsp.rename = async (...args) => { const result = await originalRename(...args); if (args[1] === process.env.RELEASE_SET_GO_OUTPUT_FILE) clock = 600001; return result }; syncBuiltinESMExports();\n`)
  const goCliExpiredWork = join(directory, 'go-cli-expired-work'); const goCliExpiredOutput = join(directory, 'go-cli-expired.json'); await mkdir(goCliExpiredWork); await writeFile(goCliExpiredOutput, JSON.stringify({ schemaVersion: 1, kind: 'go-public-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, NODE_OPTIONS: `--import=${deadlinePreload}`, RELEASE_SET_GO_WORK_DIR: goCliExpiredWork, RELEASE_SET_GO_OUTPUT_FILE: goCliExpiredOutput }), /npm-observe-deadline-exceeded/)
  await assert.rejects(() => readFile(goCliExpiredOutput, 'utf8'), { code: 'ENOENT' })
  const makeClassifierGo = async (name, firstError) => {
    const stateFile = join(directory, `${name}-go-state`); const tool = join(directory, `${name}-go`)
    const source = `#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args[0] === 'version') { console.log('go version go1.26.11 linux/arm64'); process.exit(0) }
if (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {
  const state = ${JSON.stringify(stateFile)}; const count = existsSync(state) ? Number(readFileSync(state, 'utf8')) + 1 : 1; writeFileSync(state, String(count))
  if (count === 1) { console.log(JSON.stringify({ Path: ${JSON.stringify(goCliPlan.go.module)}, Version: ${JSON.stringify(goCliPlan.go.version)}, Error: ${JSON.stringify(firstError)} })); process.exit(1) }
  const cache = process.env.GOMODCACHE; const download = join(cache, 'download'); mkdirSync(download, { recursive: true }); const info = join(download, 'module.info'); const goMod = join(download, 'module.mod'); const zip = join(download, 'module.zip'); const dir = join(cache, 'module-dir'); mkdirSync(dir, { recursive: true }); writeFileSync(info, JSON.stringify({ Version: ${JSON.stringify(goCliPlan.go.version)} })); writeFileSync(goMod, ${JSON.stringify(goCliFiles['go.mod'])}); copyFileSync(${JSON.stringify(goCliModuleZip)}, zip); console.log(JSON.stringify({ Path: ${JSON.stringify(goCliPlan.go.module)}, Version: ${JSON.stringify(goCliPlan.go.version)}, Info: info, GoMod: goMod, Zip: zip, Dir: dir, Sum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', GoModSum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', Origin: { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: ${JSON.stringify(sourceCommit)}, Ref: ${JSON.stringify(`refs/tags/${goCliPlan.go.tag}`)}, Subdir: 'packages/go' } })); process.exit(0)
}
if (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) process.exit(0)
if (args[0] === 'run') process.exit(0)
process.exit(99)
`
    await writeFile(tool, source); await chmod(tool, 0o755); return { stateFile, tool }
  }
  const canonicalInfoUrl = `https://proxy.golang.org/${goCliPlan.go.module}/@v/${goCliPlan.go.version}.info`
  const structured404 = `${goCliPlan.go.module}@${goCliPlan.go.version}: reading ${canonicalInfoUrl}: 404 Not Found\n\tserver response: not found: ${goCliPlan.go.module}@${goCliPlan.go.version}: invalid version: unknown revision ${goCliPlan.go.tag}`
  const canonical403Body404 = `${goCliPlan.go.module}@${goCliPlan.go.version}: reading ${canonicalInfoUrl}: 403 Forbidden\n\tserver response: diagnostic reference ${canonicalInfoUrl}: 404 Not Found`
  const foreignQuery404 = `${goCliPlan.go.module}@${goCliPlan.go.version}: reading ${canonicalInfoUrl}?diagnostic=404: 404 Not Found`
  const classifierPreload = join(directory, 'go-cli-classifier-preload.mjs')
  await writeFile(classifierPreload, `const originalSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay >= 60000 ? delay : 0, ...args);\n`)
  const classifierPositive = await makeClassifierGo('canonical-404-positive', structured404)
  const classifierPositiveWork = join(directory, 'canonical-404-positive-work'); const classifierPositiveOutput = join(directory, 'canonical-404-positive.json'); await mkdir(classifierPositiveWork)
  const classifierPositiveResult = await runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, NODE_OPTIONS: `--import=${classifierPreload}`, RELEASE_SET_GO_GO: classifierPositive.tool, RELEASE_SET_GO_WORK_DIR: classifierPositiveWork, RELEASE_SET_GO_OUTPUT_FILE: classifierPositiveOutput })
  assert.match(classifierPositiveResult.stdout, /^go-public-observation=/m); assert.equal(Number(await readFile(classifierPositive.stateFile, 'utf8')), 3); assert.equal(JSON.parse(await readFile(classifierPositiveOutput, 'utf8')).complete, true)
  for (const [name, error] of [['canonical-403-body-404', canonical403Body404], ['foreign-query-404', foreignQuery404]]) {
    const fixture = await makeClassifierGo(name, error); const work = join(directory, `${name}-work`); const output = join(directory, `${name}.json`); await mkdir(work); await writeFile(output, JSON.stringify({ schemaVersion: 1, kind: 'go-public-observation', state: 'observed', complete: true }))
    await assert.rejects(runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, RELEASE_SET_GO_GO: fixture.tool, RELEASE_SET_GO_WORK_DIR: work, RELEASE_SET_GO_OUTPUT_FILE: output }), /go-observe-proxy-download-failed/)
    assert.equal(Number(await readFile(fixture.stateFile, 'utf8')), 1); await assert.rejects(() => readFile(output, 'utf8'), { code: 'ENOENT' })
  }
})

test('checkpoint A rejects malformed Rust roots/TOML/VCS and malformed Ruby containers/spec payloads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-a-archives-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rustScript = `import io, json, sys, tarfile
out, mode = sys.argv[1:]
root = 'erpc-sdk-0.11.0'
manifest = '[package]\\nname = "erpc-sdk"\\nversion = "0.11.0"\\n' if mode != 'no-package' else '[dependencies.not_the_sdk]\\nname = "erpc-sdk"\\nversion = "0.11.0"\\n'
vcs = {'git': {'sha1': '${'c'.repeat(40)}', 'dirty': False}, 'path_in_vcs': 'packages/rust'}
if mode == 'dirty-string': vcs['git']['dirty'] = 'true'
with tarfile.open(out, 'w:gz') as archive:
    def add(name, data):
        info = tarfile.TarInfo(name); info.size = len(data); archive.addfile(info, io.BytesIO(data))
    add(root + '/Cargo.toml', manifest.encode())
    add(root + '/LICENSE', b'MIT\\n')
    add(root + '/README.md', b'# SDK\\n')
    add(root + '/.cargo_vcs_info.json', json.dumps(vcs).encode())
    if mode == 'duplicate': add(root + '/README.md', b'duplicate\\n')
    if mode == 'extra-root': add('other-root/extra.txt', b'extra\\n')
    if mode == 'symlink':
        info = tarfile.TarInfo(root + '/link'); info.type = tarfile.SYMTYPE; info.linkname = 'README.md'; archive.addfile(info)
`
  const makeRust = async mode => {
    const file = join(directory, `rust-${mode}.crate`)
    await execFileAsync('python3', ['-c', rustScript, file, mode])
    return file
  }
  const dirtyRust = await makeRust('dirty-string')
  const noPackageRust = await makeRust('no-package')
  const extraRootRust = await makeRust('extra-root')
  const duplicateRust = await makeRust('duplicate')
  const symlinkRust = await makeRust('symlink')
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: dirtyRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /VCS provenance/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: noPackageRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /package table|identity|Cargo\.toml/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: extraRootRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /exactly one/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: duplicateRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /duplicate member/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: symlinkRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /non-regular/)

  const gemRoot = join(directory, 'gem-root')
  await mkdir(join(gemRoot, 'lib'), { recursive: true })
  await writeFile(join(gemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "0.11.0"; end\n')
  await writeFile(join(gemRoot, 'LICENSE'), 'MIT\n')
  await writeFile(join(gemRoot, 'README.md'), '# SDK\n')
  await writeFile(join(gemRoot, 'erpc-sdk.gemspec'), `Gem::Specification.new do |spec|
  spec.name = 'erpc-sdk'
  spec.version = '0.11.0'
  spec.summary = 'checkpoint A fixture'
  spec.authors = ['fixture']
  spec.files = Dir['lib/**/*.rb'].sort + %w[LICENSE README.md]
  spec.require_paths = ['lib']
  spec.license = 'MIT'
end
`)
  await execFileAsync('gem', ['build', 'erpc-sdk.gemspec'], { cwd: gemRoot })
  const gem = join(directory, 'erpc-sdk-0.11.0.gem')
  await cp(join(gemRoot, 'erpc-sdk-0.11.0.gem'), gem)
  assert.deepEqual((await inspectReleaseSetRubyGemBytes({ filePath: gem, name: 'erpc-sdk', version: '0.11.0' })).sort(), ['LICENSE', 'README.md', 'lib/erpc_sdk.rb'].sort())
  const mutateGemScript = `import io, sys, tarfile, gzip
source, output, mode = sys.argv[1:]
with tarfile.open(source, 'r:') as outer:
    records = [(info, outer.extractfile(info).read() if info.isfile() else None) for info in outer.getmembers()]
if mode == 'extra-outer':
    info = tarfile.TarInfo('unexpected.bin'); info.size = 5; records.append((info, b'extra'))
else:
    data = next(data for info, data in records if info.name == 'data.tar.gz')
    with tarfile.open(fileobj=io.BytesIO(gzip.decompress(data)), mode='r:') as data_tar:
        members = [(info, data_tar.extractfile(info).read() if info.isfile() else None) for info in data_tar.getmembers()]
    info = tarfile.TarInfo('extra.rb'); info.size = 8; members.append((info, b'extra.rb'))
    data_buffer = io.BytesIO()
    with tarfile.open(fileobj=data_buffer, mode='w:') as data_tar:
        for info, body in members:
            info = tarfile.TarInfo(info.name); info.size = len(body or b''); data_tar.addfile(info, io.BytesIO(body) if body is not None else None)
    records = [(info, gzip.compress(data_buffer.getvalue()) if info.name == 'data.tar.gz' else body) for info, body in records]
with tarfile.open(output, 'w:') as outer:
    for info, body in records:
        info = tarfile.TarInfo(info.name); info.size = len(body or b''); outer.addfile(info, io.BytesIO(body) if body is not None else None)
`
  for (const mode of ['extra-outer', 'spec-payload']) {
    const mutated = join(directory, `gem-${mode}.gem`)
    await execFileAsync('python3', ['-c', mutateGemScript, gem, mutated, mode])
    await assert.rejects(() => inspectReleaseSetRubyGemBytes({ filePath: mutated, name: 'erpc-sdk', version: '0.11.0' }), /outer member|specification\/data|mismatch/)
  }
})

test('B1 npm observer executes actual HTTP/process/crypto-policy/consumer paths without trusted receipt inputs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-npm-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pythonPath = (await execFileAsync('which', ['python3'])).stdout.trim()
  const packageRoot = join(directory, 'package-root')
  await mkdir(join(packageRoot, 'package', 'dist'), { recursive: true })
  await writeFile(join(packageRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version: '0.9.1', exports: { '.': { require: './dist/index.cjs', import: './dist/index.mjs' } } }))
  await writeFile(join(packageRoot, 'package', 'LICENSE'), 'MIT\n')
  await writeFile(join(packageRoot, 'package', 'README.md'), '# historical fixture\n')
  await writeFile(join(packageRoot, 'package', 'dist', 'index.cjs'), 'module.exports = { ok: true }\n')
  await writeFile(join(packageRoot, 'package', 'dist', 'index.mjs'), 'export const ok = true\n')
  const archive = join(directory, 'elsoul-erpc-sdk-0.9.1.tgz')
  await execFileAsync('tar', ['-czf', archive, '-C', packageRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const archiveBytes = await readFile(archive)
  const archiveSha256 = sha256Hex(archiveBytes)
  const archiveSha512 = (await import('node:crypto')).createHash('sha512').update(archiveBytes).digest('hex')
  const integrity = `sha512-${(await import('node:crypto')).createHash('sha512').update(archiveBytes).digest('base64')}`
  const descriptor = { kind: 'npm', filename: 'elsoul-erpc-sdk-0.9.1.tgz', name: '@elsoul/erpc-sdk', version: '0.9.1', profile: 'legacy', sha256: archiveSha256, files: ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/dist/index.cjs', 'package/dist/index.mjs', 'package/package.json'] }
  const metadata = { name: descriptor.name, version: descriptor.version, dist: { tarball: 'https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-0.9.1.tgz', integrity } }
  const sourceCommit = '4'.repeat(40)
  const publisher = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'npm', publisherRunId: '39871872971', publisherAttempt: '1' }
  const invocation = 'https://github.com/elsoul/erpc-sdk/actions/runs/39871872971/attempts/1'
  const claims = {
    '1.3.6.1.4.1.57264.1.8': 'https://token.actions.githubusercontent.com',
    '1.3.6.1.4.1.57264.1.9': 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main',
    '1.3.6.1.4.1.57264.1.10': sourceCommit,
    '1.3.6.1.4.1.57264.1.12': 'https://github.com/elsoul/erpc-sdk',
    '1.3.6.1.4.1.57264.1.13': sourceCommit,
    '1.3.6.1.4.1.57264.1.14': 'refs/heads/main',
    '1.3.6.1.4.1.57264.1.15': '1429568627',
    '1.3.6.1.4.1.57264.1.18': 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main',
    '1.3.6.1.4.1.57264.1.19': sourceCommit,
    '1.3.6.1.4.1.57264.1.20': 'workflow_dispatch',
    '1.3.6.1.4.1.57264.1.21': invocation,
    '1.3.6.1.4.1.57264.1.23': 'npm',
    '1.3.6.1.4.1.57264.1.24': 'repo:elsoul@42315168/erpc-sdk@1429568627:environment:npm',
  }
  const provenance = { predicateType: 'https://slsa.dev/provenance/v1', subject: [{ name: 'pkg:npm/%40elsoul/erpc-sdk@0.9.1', digest: { sha512: archiveSha512 } }], predicate: { buildDefinition: { externalParameters: { workflow: { repository: 'https://github.com/elsoul/erpc-sdk', path: '.github/workflows/release.yml', ref: 'refs/heads/main' } }, internalParameters: { github: { repository_id: '1429568627', event_name: 'workflow_dispatch' } }, resolvedDependencies: [{ digest: { gitCommit: sourceCommit } }] }, runDetails: { metadata: { invocationId: invocation } } } }
  const audit = { invalid: [], missing: [], verified: [{ name: descriptor.name, version: descriptor.version, registry: 'https://registry.npmjs.org/', attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { verificationMaterial: { certificate: { rawBytes: Buffer.from('certificate-fixture').toString('base64') } }, dsseEnvelope: { payload: Buffer.from(JSON.stringify(provenance)).toString('base64') } } }] }] }
  const calls = []
  const server = createServer((request_, response) => {
    const path = decodeURIComponent(new URL(request_.url, 'http://loopback').pathname)
    response.setHeader('content-type', 'application/json')
    if (path === '/@elsoul/erpc-sdk/0.9.1') {
      response.statusCode = 200
      response.end(JSON.stringify(metadata))
    } else if (path === '/@elsoul/erpc-sdk') {
      response.statusCode = 200
      response.end(JSON.stringify({ name: descriptor.name, versions: { '0.9.1': metadata } }))
    } else if (path === '/@elsoul/erpc-sdk/-/erpc-sdk-0.9.1.tgz') {
      response.statusCode = 200
      response.setHeader('content-type', 'application/gzip')
      response.end(archiveBytes)
    } else {
      response.statusCode = 404
      response.end(JSON.stringify({ error: 'not-found' }))
    }
  })
  await new Promise((resolve_, reject_) => {
    server.once('error', reject_)
    server.listen(0, '127.0.0.1', resolve_)
  })
  t.after(() => new Promise(resolve_ => server.close(resolve_)))
  const port = server.address().port
  const request = async url => {
    calls.push(['request', url])
    const logical = new URL(url)
    if (logical.origin !== 'https://registry.npmjs.org') throw new Error('unexpected registry route')
    const response = await fetch(`http://127.0.0.1:${port}${logical.pathname}`)
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: Buffer.from(await response.arrayBuffer()) }
  }
  let brokenEsm = false
  const run = async (command, args, options = {}) => {
    calls.push(['run', command, args, options.cwd, options.env])
    if (args.includes('--version')) return { exitCode: 0, stdout: args.length === 1 ? 'v24.1.0\n' : '11.19.1\n', stderr: '' }
    if (command.includes('python') && args[0] === '-c' && args.at(-1)?.endsWith('.json')) return { exitCode: 0, stdout: `${JSON.stringify(claims)}\n`, stderr: '' }
    if (command.includes('python') && args[0] === '-c') return { exitCode: 0, stdout: '3.12.11\n50.0.2\n', stderr: '' }
    if (args.includes('install')) {
      const prefix = args[args.indexOf('--prefix') + 1]
      const packageDirectory = join(prefix, 'node_modules', '@elsoul', 'erpc-sdk')
      await rm(packageDirectory, { recursive: true, force: true })
      await mkdir(join(prefix, 'node_modules', '@elsoul'), { recursive: true })
      await cp(join(packageRoot, 'package'), packageDirectory, { recursive: true })
      if (brokenEsm && args.some(value => String(value).endsWith('.tgz'))) await writeFile(join(packageDirectory, 'dist', 'index.mjs'), 'throw new Error("fixture-esm-broken")\n')
      if (args.includes(`@elsoul/erpc-sdk@${descriptor.version}`)) await writeFile(join(prefix, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/@elsoul/erpc-sdk': { version: descriptor.version, resolved: metadata.dist.tarball, integrity: metadata.dist.integrity } } }))
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (args.includes('audit') && args.includes('signatures')) return { exitCode: 0, stdout: JSON.stringify(audit), stderr: '' }
    if (args.includes('--input-type=module') || args.some(value => String(value).includes('require.resolve'))) {
      try {
        const result = await execFileAsync(process.execPath, args, { cwd: options.cwd, env: options.env })
        return { exitCode: 0, stdout: result.stdout, stderr: result.stderr }
      } catch (error) {
        return { exitCode: Number.isInteger(error.code) ? error.code : 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
      }
    }
    return { exitCode: 0, stdout: '', stderr: '' }
  }
  const outputFile = join(directory, 'npm-observation.json')
  await mkdir(join(directory, 'work'))
  const dummyEnvironment = { npm_config_userconfig: '/tmp/dummy-user', npm_config_globalconfig: '/tmp/dummy-global', npm_config_cache: '/tmp/dummy-cache', npm_config_prefix: '/tmp/dummy-prefix', 'npm_config_@elsoul:registry': 'https://dummy.invalid', GH_TOKEN: 'DUMMY-GH', GITHUB_TOKEN: 'DUMMY-GITHUB', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'DUMMY-OIDC' }
  const previousEnvironment = Object.fromEntries(Object.keys(dummyEnvironment).map(name => [name, process.env[name]]))
  Object.assign(process.env, dummyEnvironment)
  let receipt
  try {
    receipt = await observeNpmRelease({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, 'work'), outputFile, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: pythonPath } }, { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} })
  } finally {
    for (const [name, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  assert.equal(receipt.state, 'observed')
  assert.equal(receipt.descriptor.observedSha256, archiveSha256)
  assert.equal(receipt.auth.uploadAttempted, false)
  const auditCall = calls.find(call => call[0] === 'run' && call[2].includes('audit') && call[2].includes('signatures'))
  assert.ok(auditCall)
  assert.equal(auditCall[4].NPM_CONFIG_REGISTRY, 'https://registry.npmjs.org')
  assert.equal(auditCall[4].npm_config_registry, 'https://registry.npmjs.org')
  for (const name of Object.keys(dummyEnvironment)) assert.equal(auditCall[4][name], undefined)
  assert.ok(calls.some(call => call[0] === 'run' && call[2].some(value => String(value).includes('require.resolve'))))
  assert.equal(JSON.parse(await readFile(outputFile, 'utf8')).descriptor.observedSRI, integrity)
  brokenEsm = true
  const brokenOutput = join(directory, 'broken-esm.json')
  await mkdir(join(directory, 'broken-work'))
  await assert.rejects(() => observeNpmRelease({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, 'broken-work'), outputFile: brokenOutput, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: pythonPath } }, { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /smoke-import-failed/)
  await assert.rejects(() => readFile(brokenOutput, 'utf8'), { code: 'ENOENT' })
  brokenEsm = false
  const missingClaimsOutput = join(directory, 'missing-claims.json')
  const missingClaimsWork = join(directory, 'missing-claims-work')
  await mkdir(missingClaimsWork)
  await assert.rejects(() => observeNpmRelease({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: missingClaimsWork, outputFile: missingClaimsOutput, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: pythonPath } }, { request, run: async (command, args, options) => { const result = await run(command, args, options); if (command.includes('python') && args[0] === '-c' && args.at(-1)?.endsWith('.json')) { const missing = JSON.parse(result.stdout); delete missing['1.3.6.1.4.1.57264.1.9']; return { ...result, stdout: JSON.stringify(missing) } } return result }, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /workflow-legacy-claim-failed/)
  await assert.rejects(() => readFile(missingClaimsOutput, 'utf8'), { code: 'ENOENT' })
  let lateClock = 0
  const lateOutput = join(directory, 'late.json')
  const lateWork = join(directory, 'late-work')
  await mkdir(lateWork)
  await assert.rejects(() => observeNpmRelease({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: lateWork, outputFile: lateOutput, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: pythonPath } }, { request, run: async (command, args, options) => { const result = await run(command, args, options); if (args.includes('audit')) lateClock = 600001; return result }, now: () => lateClock, sleep: async () => {} }), /deadline-exceeded/)
  await assert.rejects(() => readFile(lateOutput, 'utf8'), { code: 'ENOENT' })
  await mkdir(join(directory, 'failed-work'))
  const failedOutput = join(directory, 'failed.json')
  await writeFile(failedOutput, `${JSON.stringify({ schemaVersion: 1, kind: 'npm-public-observation', state: 'observed' })}\n`)
  await assert.rejects(() => observeNpmRelease({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, 'failed-work'), outputFile: failedOutput, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: join(directory, 'python') } }, { request: async url => url.endsWith('.tgz') ? { status: 200, headers: {}, body: Buffer.from('changed') } : request(url), run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /archive SHA-256 mismatch/)
  await assert.rejects(() => readFile(failedOutput, 'utf8'), { code: 'ENOENT' })
  const invalidOutput = join(directory, 'invalid.json')
  await writeFile(invalidOutput, `${JSON.stringify({ schemaVersion: 1, kind: 'npm-public-observation', state: 'observed' })}\n`)
  await mkdir(join(directory, 'invalid-work'))
  await assert.rejects(() => observeNpmRelease({ descriptor: { ...descriptor, filename: 'invalid-name.tgz' }, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, 'invalid-work'), outputFile: invalidOutput, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: pythonPath } }, { request: async () => { throw new Error('unexpected request') }, run }), /archive filename mismatch/)
  await assert.rejects(() => readFile(invalidOutput, 'utf8'), { code: 'ENOENT' })
  const unrelatedRoot = join(directory, 'unrelated-root')
  await mkdir(unrelatedRoot)
  const unrelatedOutput = join(unrelatedRoot, 'unrelated.json')
  await writeFile(unrelatedOutput, 'UNRELATED-FILE\n')
  await assert.rejects(() => observeNpmRelease({ descriptor: { ...descriptor, filename: 'invalid-name.tgz' }, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, 'invalid-work'), outputFile: unrelatedOutput, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: pythonPath } }, { request: async () => { throw new Error('unexpected request') }, run }), /share the external work root/)
  assert.equal(await readFile(unrelatedOutput, 'utf8'), 'UNRELATED-FILE\n')
  const foreignRoot = join(directory, 'foreign-root')
  const escapedParent = join(directory, 'escaped-parent')
  await mkdir(foreignRoot)
  await symlink(foreignRoot, escapedParent, 'dir')
  const escapedOutput = join(escapedParent, 'escaped.json')
  await assert.rejects(() => observeNpmRelease({ descriptor: { ...descriptor, filename: 'invalid-name.tgz' }, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, 'invalid-work'), outputFile: escapedOutput, toolPaths: { node: join(directory, 'node'), npmCli: join(directory, 'npm-cli.js'), python: pythonPath } }, { request: async () => { throw new Error('unexpected request') }, run }), /share the external work root/)
  await assert.rejects(() => readFile(join(foreignRoot, 'escaped.json'), 'utf8'), { code: 'ENOENT' })
})

test('B1 synthetic npm archive inspection covers two future versions from actual bytes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-future-npm-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const version of ['0.11.0', '1.2.3']) {
    const packageRoot = join(directory, `root-${version}`)
    await mkdir(join(packageRoot, 'package', 'dist'), { recursive: true })
    await writeFile(join(packageRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version, main: 'dist/index.js', license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
    await cp(new URL('../packages/typescript/LICENSE', import.meta.url), join(packageRoot, 'package', 'LICENSE'))
    await mkdir(join(packageRoot, 'package', 'LICENSES'), { recursive: true })
    await cp(new URL('../packages/typescript/LICENSES/Apache-2.0.txt', import.meta.url), join(packageRoot, 'package', 'LICENSES', 'Apache-2.0.txt'))
    await cp(new URL('../packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(packageRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
    await cp(new URL('../packages/typescript/THIRD_PARTY_NOTICES.md', import.meta.url), join(packageRoot, 'package', 'THIRD_PARTY_NOTICES.md'))
    await writeFile(join(packageRoot, 'package', 'README.md'), `# ${version}\n`)
    await writeFile(join(packageRoot, 'package', 'dist', 'index.js'), 'module.exports = {}\n')
    const archive = join(directory, `elsoul-erpc-sdk-${version}.tgz`)
    await execFileAsync('tar', ['-czf', archive, '-C', packageRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
    const files = ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/LICENSES', 'package/LICENSES/Apache-2.0.txt', 'package/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'package/THIRD_PARTY_NOTICES.md', 'package/dist/index.js', 'package/package.json']
    const descriptor = { kind: 'npm', filename: `elsoul-erpc-sdk-${version}.tgz`, name: '@elsoul/erpc-sdk', version, sha256: sha256Hex(await readFile(archive)), files }
    const inspected = await inspectReleaseSetArtifactBytes(descriptor, archive, 'a'.repeat(40))
    assert.equal(inspected.sha256, descriptor.sha256)
    assert.deepEqual(inspected.members.slice().sort(), files.slice().sort())
  }
})

test('future profile binds exact source bytes, Python metadata paths, and explicit Go mode', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-profile-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const npmRoot = join(directory, 'npm-root')
  await mkdir(join(npmRoot, 'package', 'dist'), { recursive: true })
  await writeFile(join(npmRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version: '0.12.0', license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
  await cp(new URL('../packages/typescript/LICENSE', import.meta.url), join(npmRoot, 'package', 'LICENSE'))
  await mkdir(join(npmRoot, 'package', 'LICENSES'), { recursive: true })
  await cp(new URL('../packages/typescript/LICENSES/Apache-2.0.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'))
  await cp(new URL('../packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../packages/typescript/THIRD_PARTY_NOTICES.md', import.meta.url), join(npmRoot, 'package', 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(npmRoot, 'package', 'README.md'), '# SDK\n')
  await writeFile(join(npmRoot, 'package', 'dist', 'index.js'), 'module.exports = {}\n')
  const npmFile = join(directory, 'elsoul-erpc-sdk-0.12.0.tgz')
  const npmFiles = ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/LICENSES', 'package/LICENSES/Apache-2.0.txt', 'package/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'package/THIRD_PARTY_NOTICES.md', 'package/dist/index.js', 'package/package.json']
  await execFileAsync('tar', ['-czf', npmFile, '-C', npmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const npmDescriptor = { kind: 'npm', filename: 'elsoul-erpc-sdk-0.12.0.tgz', name: '@elsoul/erpc-sdk', version: '0.12.0', profile: RELEASE_SET_NON_RUST_PROFILE, sha256: await sha256File(npmFile), files: npmFiles }
  assert.equal((await inspectReleaseSetArtifactBytes(npmDescriptor, npmFile, sha)).sourceCommit, sha)
  await writeFile(join(npmRoot, 'package', 'LICENSE'), 'MIT License\n')
  await writeFile(join(npmRoot, 'package', 'THIRD_PARTY_NOTICES.md'), 'aa9ba2c13b2a9348059b38110e64af39849a0377\nproto/sui/rpc/v2/ledger_service.proto\n')
  await execFileAsync('tar', ['-czf', npmFile, '-C', npmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const weakNpmDescriptor = { ...npmDescriptor, sha256: await sha256File(npmFile) }
  await assert.rejects(() => inspectReleaseSetArtifactBytes(weakNpmDescriptor, npmFile, sha), /original MIT|provenance notice/)

  const wheel = join(directory, 'erpc_sdk-0.12.0-py3-none-any.whl')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; wheel,license,apache,bsd,notice=sys.argv[1:]; z=zipfile.ZipFile(wheel,"w"); z.writestr("erpc_sdk/__init__.py", "__version__ = \\"0.12.0\\"\\n"); z.writestr("erpc_sdk-0.12.0.dist-info/METADATA", "Metadata-Version: 2.4\\nName: erpc-sdk\\nVersion: 0.12.0\\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\\nLicense-File: nonexistent-1\\nLicense-File: nonexistent-2\\nLicense-File: nonexistent-3\\nLicense-File: nonexistent-4\\n"); z.write(license, "erpc_sdk-0.12.0.dist-info/LICENSE"); z.write(apache, "erpc_sdk-0.12.0.dist-info/LICENSES/Apache-2.0.txt"); z.write(bsd, "erpc_sdk-0.12.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt"); z.write(notice, "erpc_sdk-0.12.0.dist-info/THIRD_PARTY_NOTICES.md"); z.close()', wheel, join(root.pathname, 'packages/python/LICENSE'), join(root.pathname, 'packages/python/LICENSES/Apache-2.0.txt'), join(root.pathname, 'packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt'), join(root.pathname, 'packages/python/THIRD_PARTY_NOTICES.md')])
  const wheelFiles = ['erpc_sdk/__init__.py', 'erpc_sdk-0.12.0.dist-info/METADATA', 'erpc_sdk-0.12.0.dist-info/LICENSE', 'erpc_sdk-0.12.0.dist-info/LICENSES/Apache-2.0.txt', 'erpc_sdk-0.12.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'erpc_sdk-0.12.0.dist-info/THIRD_PARTY_NOTICES.md']
  const weakWheelDescriptor = { kind: 'pypi-wheel', filename: 'erpc_sdk-0.12.0-py3-none-any.whl', name: 'erpc-sdk', version: '0.12.0', profile: RELEASE_SET_NON_RUST_PROFILE, sha256: await sha256File(wheel), files: wheelFiles }
  await assert.rejects(() => inspectReleaseSetArtifactBytes(weakWheelDescriptor, wheel, sha), /License-File/)

  const goRoot = join(directory, 'go-future')
  await cp(new URL('../packages/go', import.meta.url), goRoot, { recursive: true })
  assert.equal((await buildGoInventory(goRoot, { profile: 'future' })).files.some(file => file.path === 'LICENSES/Apache-2.0.txt'), true)
  await writeFile(join(goRoot, 'LICENSE'), '')
  await writeFile(join(goRoot, 'THIRD_PARTY_NOTICES.md'), 'aa9ba2c13b2a9348059b38110e64af39849a0377\nproto/sui/rpc/v2/ledger_service.proto\nproto/google/protobuf/timestamp.proto\n')
  await assert.rejects(() => buildGoInventory(goRoot, { profile: 'future' }), /not bound to the current source/)
  const historicalGo = join(directory, 'go-historical')
  await mkdir(historicalGo)
  await writeFile(join(historicalGo, 'LICENSE'), 'MIT\n')
  await writeFile(join(historicalGo, 'go.mod'), 'module github.com/elsoul/erpc-sdk/packages/go\n\ngo 1.22\n')
  assert.equal((await buildGoInventory(historicalGo)).files.length, 2)
})

test('B1 carries A3 recomputed ZIP/API binding, member-set, and symlink regressions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-a3-zip-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const consumed = join(directory, 'consumed')
  await mkdir(consumed)
  const binding = Buffer.from('{"kind":"erpc-sdk-release-set-preparation-binding","sourceCommit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}\n')
  await writeFile(join(consumed, 'release-set-binding.json'), binding)
  const makeZip = async (name, script) => {
    const zip = join(directory, name)
    await execFileAsync('python3', ['-c', script, zip, join(consumed, 'release-set-binding.json')])
    return zip
  }
  const validZip = await makeZip('valid.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.write(sys.argv[2],"release-set-binding.json"); z.close()')
  const metadataFor = async zip => ({ id: 53, name: 'release-set-binding-51-1', expired: false, size_in_bytes: (await stat(zip)).size, digest: `sha256:${await sha256File(zip)}`, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/53/zip' })
  const expected = { zipFile: validZip, metadata: await metadataFor(validZip), expectedId: '53', consumedDirectory: consumed, expectedName: 'release-set-binding-51-1' }
  assert.equal((await verifyReleaseSetArtifactZip(expected)).members[0], 'release-set-binding.json')

  const nestedConsumed = join(directory, 'nested-consumed')
  await mkdir(join(nestedConsumed, 'recovery-bundle'), { recursive: true })
  await writeFile(join(nestedConsumed, 'recovery-bundle', 'release-set-plan.json'), Buffer.from('{"source":"M"}\n'))
  const nestedZip = join(directory, 'nested.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.write(sys.argv[2],"recovery-bundle/release-set-plan.json"); z.close()', nestedZip, join(nestedConsumed, 'recovery-bundle', 'release-set-plan.json')])
  const nestedMetadata = { id: 53, name: 'release-set-binding-51-1', expired: false, size_in_bytes: (await stat(nestedZip)).size, digest: `sha256:${await sha256File(nestedZip)}`, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/53/zip' }
  assert.deepEqual((await verifyReleaseSetArtifactZip({ zipFile: nestedZip, metadata: nestedMetadata, expectedId: '53', consumedDirectory: nestedConsumed, expectedName: 'release-set-binding-51-1' })).members, ['recovery-bundle/release-set-plan.json'])

  const changedZip = await makeZip('changed.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("release-set-binding.json",b"{\\"kind\\":\\"different\\"}\\n"); z.close()')
  const changedMetadata = await metadataFor(changedZip)
  await assert.rejects(() => verifyReleaseSetArtifactZip({ ...expected, zipFile: changedZip, metadata: changedMetadata }), /member bytes differ/)

  const unrelatedZip = await makeZip('unrelated.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("unrelated.json",b"{}\\n"); z.close()')
  const unrelatedMetadata = await metadataFor(unrelatedZip)
  await assert.rejects(() => verifyReleaseSetArtifactZip({ ...expected, zipFile: unrelatedZip, metadata: unrelatedMetadata }), /members do not equal consumed files/)

  const symlinkZip = await makeZip('symlink.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("release-set-binding.json"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"release-set-binding.json"); z.close()')
  const symlinkMetadata = await metadataFor(symlinkZip)
  await assert.rejects(() => verifyReleaseSetArtifactZip({ ...expected, zipFile: symlinkZip, metadata: symlinkMetadata }), /non-regular|symlink/)
})

test('B1 default subprocess timeout kills a child that ignores SIGTERM', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-timeout-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pythonPath = (await execFileAsync('which', ['python3'])).stdout.trim()
  const packageRoot = join(directory, 'package-root')
  await mkdir(join(packageRoot, 'package', 'dist'), { recursive: true })
  await writeFile(join(packageRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version: '1.2.3', main: 'dist/index.js' }))
  await writeFile(join(packageRoot, 'package', 'LICENSE'), 'MIT\n')
  await writeFile(join(packageRoot, 'package', 'README.md'), '# timeout\n')
  await writeFile(join(packageRoot, 'package', 'dist', 'index.js'), 'module.exports = {}\n')
  const archive = join(directory, 'elsoul-erpc-sdk-1.2.3.tgz')
  await execFileAsync('tar', ['-czf', archive, '-C', packageRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const bytes = await readFile(archive)
  const sha256 = sha256Hex(bytes)
  const integrity = `sha512-${(await import('node:crypto')).createHash('sha512').update(bytes).digest('base64')}`
  const descriptor = { kind: 'npm', filename: 'elsoul-erpc-sdk-1.2.3.tgz', name: '@elsoul/erpc-sdk', version: '1.2.3', profile: 'legacy', sha256, files: ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/dist/index.js', 'package/package.json'] }
  const metadata = { name: descriptor.name, version: descriptor.version, dist: { tarball: 'https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-1.2.3.tgz', integrity } }
  const sourceCommit = '4'.repeat(40)
  const root = join(directory, 'work')
  await mkdir(root)
  const workDir = join(root, 'observer-work')
  await mkdir(workDir)
  const outputFile = join(root, 'receipt.json')
  const pidFile = join(root, 'child.pid')
  const termFile = join(root, 'term.received')
  const trap = join(root, 'trap-node')
  await writeFile(trap, `#!${process.execPath}\nconst fs=require('node:fs'); fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.on('SIGTERM', () => fs.writeFileSync(${JSON.stringify(termFile)}, 'received')); setInterval(() => {}, 1000)\n`)
  await chmod(trap, 0o755)
  const input = { descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publisher: { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'npm', publisherRunId: '39871872971', publisherAttempt: '1' }, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir, outputFile, toolPaths: { node: trap, npmCli: join(root, 'npm-cli.js'), python: pythonPath } }
  const request = async url => url.endsWith('.tgz') ? { status: 200, headers: {}, body: bytes } : url.endsWith('/1.2.3') ? { status: 200, headers: {}, body: Buffer.from(JSON.stringify(metadata)) } : { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ name: descriptor.name, versions: { '1.2.3': metadata } })) }
  let clockCalls = 0
  await assert.rejects(() => observeNpmRelease(input, { request, now: () => clockCalls++ === 0 ? 0 : 599500 }), /node-version-failed/)
  assert.equal((await readFile(termFile, 'utf8')), 'received')
  const pid = Number(await readFile(pidFile, 'utf8'))
  assert.throws(() => process.kill(pid, 0))
  await assert.rejects(() => readFile(outputFile, 'utf8'), { code: 'ENOENT' })
})

test('B1 canonical output boundary preserves a sentinel behind a symlinked repository ancestor', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-path-boundary-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const fakeRepo = join(fixture, 'synthetic-repository')
  await mkdir(join(fakeRepo, 'scripts'), { recursive: true })
  await mkdir(join(fakeRepo, 'registry'), { recursive: true })
  await mkdir(join(fakeRepo, 'work'), { recursive: true })
  await cp(new URL('../scripts/verify-release.mjs', import.meta.url), join(fakeRepo, 'scripts', 'verify-release.mjs'))
  await cp(new URL('../scripts/recovery-0120-context.mjs', import.meta.url), join(fakeRepo, 'scripts', 'recovery-0120-context.mjs'))
  await cp(new URL('../registry/ruby-lockfile.mjs', import.meta.url), join(fakeRepo, 'registry', 'ruby-lockfile.mjs'))
  const alias = join(fixture, 'external-alias')
  await symlink(fakeRepo, alias, 'dir')
  const sentinel = join(fakeRepo, 'protected-sentinel.txt')
  await writeFile(sentinel, 'KEEP-UNRELATED-FILE')
  const verifier = await import(pathToFileURL(join(fakeRepo, 'scripts', 'verify-release.mjs')).href)
  await assert.rejects(() => verifier.observeNpmRelease({ workDir: join(alias, 'work'), outputFile: join(alias, 'protected-sentinel.txt'), descriptor: {} }), /outside the repository/)
  assert.equal(await readFile(sentinel, 'utf8'), 'KEEP-UNRELATED-FILE')
})

test('B2 PyPI observer executes wheel/sdist byte, attestation, partial, and consumer paths', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b2-pypi-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pythonPath = (await execFileAsync('which', ['python3'])).stdout.trim()
  const wheel = join(directory, 'erpc_sdk-1.2.3-py3-none-any.whl'); const sdist = join(directory, 'erpc_sdk-1.2.3.tar.gz')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("erpc_sdk/__init__.py","__version__ = \'1.2.3\'\\n"); z.writestr("erpc_sdk-1.2.3.dist-info/METADATA","Name: erpc-sdk\\nVersion: 1.2.3\\n"); z.writestr("erpc_sdk-1.2.3.dist-info/LICENSE","MIT\\n"); z.close()', wheel])
  const sdistRoot = join(directory, 'sdist-root', 'erpc_sdk-1.2.3'); await mkdir(sdistRoot, { recursive: true })
  await writeFile(join(sdistRoot, 'PKG-INFO'), 'Name: erpc-sdk\nVersion: 1.2.3\n'); await writeFile(join(sdistRoot, 'LICENSE'), 'MIT\n'); await writeFile(join(sdistRoot, 'erpc_sdk.py'), '__version__ = "1.2.3"\n')
  await execFileAsync('tar', ['-czf', sdist, '-C', join(directory, 'sdist-root'), 'erpc_sdk-1.2.3'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const wheelBytes = await readFile(wheel); const sdistBytes = await readFile(sdist); const wheelSha = sha256Hex(wheelBytes); const sdistSha = sha256Hex(sdistBytes)
  const wheelDescriptor = { kind: 'pypi-wheel', filename: 'erpc_sdk-1.2.3-py3-none-any.whl', name: 'erpc-sdk', version: '1.2.3', profile: 'legacy', sha256: wheelSha, files: ['erpc_sdk/__init__.py', 'erpc_sdk-1.2.3.dist-info/LICENSE', 'erpc_sdk-1.2.3.dist-info/METADATA'] }
  const sdistDescriptor = { kind: 'pypi-sdist', filename: 'erpc_sdk-1.2.3.tar.gz', name: 'erpc-sdk', version: '1.2.3', profile: 'legacy', sha256: sdistSha, files: ['erpc_sdk-1.2.3', 'erpc_sdk-1.2.3/LICENSE', 'erpc_sdk-1.2.3/PKG-INFO', 'erpc_sdk-1.2.3/erpc_sdk.py'] }
  const base = 'https://files.pythonhosted.org/packages/test/'; const metadata = { info: { name: 'erpc-sdk', version: '1.2.3' }, urls: [{ filename: wheelDescriptor.filename, url: `${base}${wheelDescriptor.filename}`, packagetype: 'bdist_wheel', yanked: false, digests: { sha256: wheelSha } }, { filename: sdistDescriptor.filename, url: `${base}${sdistDescriptor.filename}`, packagetype: 'sdist', yanked: false, digests: { sha256: sdistSha } }] }
  const sourceCommit = '4'.repeat(40); const invocation = 'https://github.com/elsoul/erpc-sdk/actions/runs/39871872971/attempts/1'; const claims = { claims: Object.fromEntries([[8, 'https://token.actions.githubusercontent.com'], [9, 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main'], [10, sourceCommit], [12, 'https://github.com/elsoul/erpc-sdk'], [13, sourceCommit], [14, 'refs/heads/main'], [15, '1429568627'], [18, 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main'], [19, sourceCommit], [20, 'workflow_dispatch'], [21, invocation]].map(([key, value]) => [`1.3.6.1.4.1.57264.1.${key}`, value])), publisher: { kind: 'GitHub', repository: 'elsoul/erpc-sdk', workflow: 'release.yml', environment: 'pypi' } }
  let partialMode = false; let sdistOnly = false; let retryDownload = false; const retryStatuses = []; const request = async url => {
    if (url.endsWith('/json')) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(partialMode ? { ...metadata, urls: [sdistOnly ? metadata.urls[1] : metadata.urls[0]] } : metadata)) }
    if (url.endsWith('.whl')) { const status = retryDownload ? 404 : 200; if (retryDownload) retryDownload = false; retryStatuses.push(status); return { status, headers: {}, body: status === 200 ? wheelBytes : Buffer.from('{}') } }
    if (url.endsWith('.tar.gz')) return { status: 200, headers: {}, body: sdistBytes }
    return { status: 200, headers: {}, body: Buffer.from('{}') }
  }
  const run = async (command, args, options = {}) => {
    if (args[0] === '--version') return { exitCode: 0, stdout: 'Python 3.12.11\n', stderr: '' }
    if (args[0] === '-m' && args[1] === 'pypi_attestations') return { exitCode: 0, stdout: '', stderr: '' }
    if (args[0] === '-c' && args[1]?.includes('import sys,importlib.metadata')) return { exitCode: 0, stdout: '3.12.11\n0.0.30\n50.0.2\n', stderr: '' }
    if (args[0] === '-c' && args[1]?.includes('Provenance')) { const filename = args.at(-2).includes('whl') ? wheelDescriptor.filename : sdistDescriptor.filename; return { exitCode: 0, stdout: JSON.stringify({ ...claims, subject: { name: filename, digest: { sha256: filename.endsWith('.whl') ? wheelSha : sdistSha } } }), stderr: '' } }
    if (args[0] === '-m' && args[1] === 'venv') { await mkdir(join(args[2], 'bin'), { recursive: true }); await mkdir(join(args[2], 'lib', 'python3.12', 'site-packages', 'erpc_sdk'), { recursive: true }); await writeFile(join(args[2], 'lib', 'python3.12', 'site-packages', 'erpc_sdk', '__init__.py'), '__version__ = "1.2.3"\n'); return { exitCode: 0, stdout: '', stderr: '' } }
    if (args[0] === '-m' && args[1] === 'build' && args.includes('--version')) return { exitCode: 0, stdout: 'build 1.6.0\n', stderr: '' }
    if (args[0] === '-m' && args[1] === 'build') { const outdir = args[args.indexOf('--outdir') + 1]; await cp(wheel, join(outdir, wheelDescriptor.filename)); return { exitCode: 0, stdout: '', stderr: '' } }
    if (args[0] === '-c' && args[1]?.includes('import erpc_sdk')) return { exitCode: 0, stdout: JSON.stringify({ origin: join(command, '..', '..', 'lib', 'python3.12', 'site-packages', 'erpc_sdk', '__init__.py'), version: '1.2.3' }) + '\n', stderr: '' }
    return { exitCode: 0, stdout: '', stderr: '' }
  }
  const publisher = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'pypi', publisherRunId: '39871872971', publisherAttempt: '1' }
  const makeInput = (name, descriptors = { 'pypi-wheel': wheelDescriptor, 'pypi-sdist': sdistDescriptor }) => ({ descriptors, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publishers: { [wheelDescriptor.filename]: publisher, [sdistDescriptor.filename]: publisher }, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, `${name}-work`), outputFile: join(directory, `${name}.json`), toolPaths: { python: pythonPath } })
  await mkdir(join(directory, 'complete-work')); const receipt = await observePyPIRelease(makeInput('complete'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }); assert.equal(receipt.state, 'observed'); assert.equal(receipt.files.length, 2)
  partialMode = true; await mkdir(join(directory, 'partial-work')); const partial = await observePyPIRelease(makeInput('partial'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }); assert.equal(partial.state, 'partial'); await assert.rejects(() => readFile(join(directory, 'partial.json'), 'utf8'), { code: 'ENOENT' })
  const approvedWheelSha = metadata.urls[0].digests.sha256
  metadata.urls[0].digests.sha256 = 'f'.repeat(64)
  await mkdir(join(directory, 'conflict-work'))
  await assert.rejects(() => observePyPIRelease(makeInput('conflict'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /metadata digest conflicts/)
  metadata.urls[0].digests.sha256 = approvedWheelSha
  sdistOnly = true; await mkdir(join(directory, 'sdist-only-work')); const sdistPartial = await observePyPIRelease(makeInput('sdist-only'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }); assert.equal(sdistPartial.state, 'partial'); assert.equal(sdistPartial.consumers.sdist.exitCode, 0)
  sdistOnly = false; partialMode = false; await mkdir(join(directory, 'missing-publisher-work')); await assert.rejects(() => observePyPIRelease({ ...makeInput('missing-publisher'), publishers: { [sdistDescriptor.filename]: publisher } }, { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /publisher-context-missing/)
  retryDownload = true; retryStatuses.length = 0; let retrySleeps = 0; await mkdir(join(directory, 'retry-work')); const retryReceipt = await observePyPIRelease(makeInput('retry'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => { retrySleeps += 1 } }); assert.equal(retryReceipt.state, 'observed'); assert.deepEqual(retryStatuses, [404, 200]); assert.equal(retrySleeps >= 1, true)
  partialMode = true; let fileSleeps = 0; await mkdir(join(directory, 'second-file-work')); const waited = await observePyPIRelease({ ...makeInput('second-file'), waitForAllFiles: true }, { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => { fileSleeps += 1; partialMode = fileSleeps < 2 } }); assert.equal(waited.state, 'observed'); assert.equal(fileSleeps, 2)
  partialMode = true; let clock = 0; await mkdir(join(directory, 'no-second-file-work')); const gaveUp = await observePyPIRelease({ ...makeInput('no-second-file'), waitForAllFiles: true }, { request, run, now: () => clock, sleep: async milliseconds => { clock += milliseconds } }); assert.equal(gaveUp.state, 'partial'); assert.equal(clock, 300_000); partialMode = false
  claims.claims['1.3.6.1.4.1.57264.1.23'] = 'npm'; await mkdir(join(directory, 'wrong-environment-work')); await assert.rejects(() => observePyPIRelease(makeInput('wrong-environment'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /environment claim/)
})

test('B3 RubyGems observer binds exact bytes and isolated Ruby 3.1/3.4 consumers', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b3-rubygems-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const ruby34 = (await execFileAsync('which', ['ruby'])).stdout.trim()
  const version = '1.2.3'
  const gemRoot = join(directory, 'gem-root')
  await mkdir(join(gemRoot, 'lib'), { recursive: true })
  await writeFile(join(gemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "1.2.3"; end\n')
  await writeFile(join(gemRoot, 'LICENSE'), 'MIT\n')
  await writeFile(join(gemRoot, 'README.md'), '# SDK\n')
  await writeFile(join(gemRoot, 'erpc-sdk.gemspec'), `Gem::Specification.new do |spec|
  spec.name = 'erpc-sdk'
  spec.version = '1.2.3'
  spec.summary = 'B3 fixture'
  spec.authors = ['fixture']
  spec.files = %w[LICENSE README.md lib/erpc_sdk.rb]
  spec.require_paths = ['lib']
  spec.add_runtime_dependency 'base64', '0.2.0'
  spec.add_runtime_dependency 'digest-keccak', '0.0.7'
  spec.license = 'MIT'
end
`)
  await execFileAsync(ruby34, ['-S', 'gem', 'build', 'erpc-sdk.gemspec'], { cwd: gemRoot })
  const gemFile = join(directory, `erpc-sdk-${version}.gem`)
  await cp(join(gemRoot, `erpc-sdk-${version}.gem`), gemFile)
  const gemBytes = await readFile(gemFile)
  const gemSha = sha256Hex(gemBytes)
  const archiveFiles = (await inspectReleaseSetRubyGemBytes({ filePath: gemFile, name: 'erpc-sdk', version })).sort()
  const descriptor = { kind: 'rubygems', filename: `erpc-sdk-${version}.gem`, name: 'erpc-sdk', version, profile: 'legacy', sha256: gemSha, files: archiveFiles }
  const sourceCommit = '4'.repeat(40)
  const metadataUrl = `https://rubygems.org/api/v2/rubygems/erpc-sdk/versions/${version}.json`
  const downloadUrl = `https://rubygems.org/downloads/erpc-sdk-${version}.gem`
  const metadata = { name: 'erpc-sdk', version, platform: 'ruby', sha: gemSha, yanked: false }
  const preparation = { sourceCommit, runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'a'.repeat(64) }
  const observer = { runId: '89273', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit }
  const ruby31Path = join(directory, 'ruby31-runtime')
  const baseInput = name => ({ descriptor, planSha256: preparation.planSha256, preparation, observer, workDir: join(directory, `${name}-work`), outputFile: join(directory, `${name}.json`), toolPaths: { ruby31: ruby31Path, ruby34 } })
  let metadataRequests = 0
  let downloadRequests = 0
  let sleepCount = 0
  const requests = []
  const request = async (url, options) => {
    requests.push({ url, options })
    assert.equal(options.headers['user-agent'], RELEASE_USER_AGENT)
    if (url === metadataUrl) {
      metadataRequests += 1
      return { status: metadataRequests === 1 ? 404 : 200, headers: {}, body: Buffer.from(JSON.stringify(metadata)) }
    }
    if (url === downloadUrl) {
      downloadRequests += 1
      return { status: 200, headers: {}, body: gemBytes }
    }
    throw new Error(`unexpected URL ${url}`)
  }
  const runCalls = []
  const run = async (command, args, options = {}) => {
    runCalls.push({ command, args, options })
    if (args[0] === '-e') return { exitCode: 0, stdout: command === ruby31Path ? '3.1.6' : '3.4.7', stderr: '' }
    if (args[0] === '-S' && args[1] === 'gem') {
      const gemHome = args[args.indexOf('--install-dir') + 1]
      await Promise.all([
        mkdir(join(gemHome, 'gems', `erpc-sdk-${version}`), { recursive: true }),
        mkdir(join(gemHome, 'gems', 'base64-0.2.0'), { recursive: true }),
        mkdir(join(gemHome, 'gems', 'digest-keccak-0.0.7'), { recursive: true }),
        mkdir(join(gemHome, 'extensions', 'digest-keccak-0.0.7', 'digest'), { recursive: true }),
      ])
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    if (args[0].endsWith('/consumer.rb')) {
      const gemHome = args[1]
      const origins = {
        sdk: join(gemHome, 'gems', `erpc-sdk-${version}`),
        base64: join(gemHome, 'gems', 'base64-0.2.0'),
        digestKeccak: join(gemHome, 'gems', 'digest-keccak-0.0.7'),
      }
      const roots = { ...origins, digestKeccakExtension: join(gemHome, 'extensions', 'digest-keccak-0.0.7') }
      const entrypoints = {
        sdk: join(origins.sdk, 'lib', 'erpc_sdk.rb'),
        base64: join(origins.base64, 'lib', 'base64.rb'),
        digestKeccak: join(origins.digestKeccak, 'lib', 'digest', 'keccak.bundle'),
      }
      const nativeExtension = join(roots.digestKeccakExtension, 'digest', 'keccak.bundle')
      await Promise.all([
        ...Object.values(origins).map(path => mkdir(join(path, 'lib', 'digest'), { recursive: true })),
        mkdir(roots.digestKeccakExtension, { recursive: true }),
        mkdir(join(roots.digestKeccakExtension, 'digest'), { recursive: true }),
      ])
      await Promise.all([
        writeFile(entrypoints.sdk, ''),
        writeFile(entrypoints.base64, ''),
        writeFile(entrypoints.digestKeccak, 'native fixture'),
        writeFile(nativeExtension, 'native fixture'),
      ])
      const nativeSha256 = sha256Hex(Buffer.from('native fixture'))
      return { exitCode: 0, stdout: `${JSON.stringify({ ruby: command === ruby31Path ? '3.1.6' : '3.4.7', sdk: origins.sdk, sdkVersion: version, base64: origins.base64, base64Version: '0.2.0', digestKeccak: origins.digestKeccak, digestKeccakVersion: '0.0.7', roots, entrypoints: { sdk: [entrypoints.sdk], base64: [entrypoints.base64], digestKeccak: [entrypoints.digestKeccak], digestKeccakNative: [entrypoints.digestKeccak] }, nativeExtensionFiles: [{ path: nativeExtension, sha256: nativeSha256 }] })}\n`, stderr: '' }
    }
    throw new Error(`unexpected Ruby command ${command} ${args.join(' ')}`)
  }
  await mkdir(join(directory, 'complete-work'))
  const receipt = await observeRubyGemsRelease({ ...baseInput('complete'), workDir: join(directory, 'complete-work'), outputFile: join(directory, 'complete.json') }, { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => { sleepCount += 1 } })
  assert.equal(receipt.state, 'observed')
  assert.equal(receipt.download.sha256, gemSha)
  assert.deepEqual(Object.keys(receipt.consumers).sort(), ['ruby31', 'ruby34'])
  assert.equal(receipt.consumers.ruby31.ruby, '3.1.6')
  assert.equal(receipt.consumers.ruby34.ruby, '3.4.7')
  assert.equal(receipt.consumers.ruby31.base64Version, '0.2.0')
  assert.equal(receipt.consumers.ruby34.digestKeccakVersion, '0.0.7')
  assert.equal(metadataRequests, 2)
  assert.equal(downloadRequests, 1)
  assert.equal(sleepCount, 1)
  const installCalls = runCalls.filter(call => call.args[0] === '-S' && call.args[1] === 'gem')
  assert.equal(installCalls.length, 2)
  for (const call of installCalls) {
    assert.equal(call.args.includes('--clear-sources'), true)
    assert.equal(call.args.includes('--norc'), true)
    assert.equal(call.args.includes('--ignore-dependencies'), false)
    assert.equal(call.args.includes('--local'), false)
    assert.equal(call.args.includes('--force'), false)
    assert.equal(call.args[call.args.indexOf('--source') + 1], 'https://rubygems.org/')
    assert.equal(call.options.env.GEM_HOST_API_KEY, undefined)
    assert.equal(call.options.env.BUNDLE_GEM__PUSH_KEY, undefined)
    assert.equal(call.options.env.RUBYGEMS_API_KEY, undefined)
    assert.equal(call.options.env.RUBYOPT, '')
    assert.equal(call.options.env.RUBYLIB, '')
  }
  const systemGemrc = join(directory, 'system-gemrc-fixture')
  const emptyGemrc = join(directory, 'empty-gemrc-fixture')
  const parserArgs = join(directory, 'parser-args.json')
  await writeFile(systemGemrc, '---\ninstall: --ignore-dependencies\n:ssl_verify_mode: 0\n')
  await writeFile(emptyGemrc, '')
  await writeFile(parserArgs, JSON.stringify(['install']))
  const configProbe = String.raw`
require 'json'
require 'rubygems/config_file'
system_fixture, empty_gemrc, args_file = ARGV
ENV['GEMRC'] = empty_gemrc
Gem::ConfigFile.send(:remove_const, :SYSTEM_WIDE_CONFIG_FILE)
Gem::ConfigFile.const_set(:SYSTEM_WIDE_CONFIG_FILE, system_fixture)
args = JSON.parse(File.read(args_file))
with_system = Gem::ConfigFile.new(args)
without_system = Gem::ConfigFile.new(args + ['--norc'])
puts JSON.generate({ install: with_system['install'], ssl: with_system[:ssl_verify_mode], norc_install: without_system['install'], norc_ssl: without_system[:ssl_verify_mode] })
`
  const configResult = JSON.parse((await execFileAsync(ruby34, ['-e', configProbe, systemGemrc, emptyGemrc, parserArgs])).stdout)
  assert.equal(configResult.install, '--ignore-dependencies')
  assert.equal(configResult.ssl, 0)
  assert.equal(configResult.norc_install, null)
  assert.equal(configResult.norc_ssl, null)

  const realConsumerScript = runCalls.find(call => call.command === ruby34 && call.args[0].endsWith('/consumer.rb'))?.args[0]
  assert.ok(realConsumerScript)
  const dependencyCaches = JSON.parse((await execFileAsync(ruby34, ['-e', "require 'json'; require 'rubygems'; versions = { 'base64' => '0.2.0', 'digest-keccak' => '0.0.7' }; puts JSON.generate(versions.map { |name, version| Gem::Specification.find_by_name(name, version).cache_file })"])).stdout)
  const makeRealConsumerFixture = async (name, { foreignBase64 = false, includeNativeExtension = true } = {}) => {
    const root = join(directory, name)
    const gemHome = join(root, 'gem-home')
    const foreignRoot = join(root, 'foreign')
    const consumerDir = join(root, 'consumer')
    const gemCache = join(root, 'gem-cache')
    const bundleConfig = join(root, 'bundle-config')
    const gemrc = join(root, 'empty-gemrc')
    const env = { PATH: process.env.PATH ?? '', TMPDIR: root, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', GEM_HOME: gemHome, GEM_PATH: gemHome, GEM_SPEC_CACHE: gemCache, GEMRC: gemrc, BUNDLE_USER_CONFIG: bundleConfig, BUNDLE_USER_CACHE: gemCache, BUNDLE_DISABLE_SHARED_GEMS: '1', BUNDLE_GEMFILE: '', BUNDLE_PATH: '', BUNDLE_WITH: '', BUNDLE_WITHOUT: '', RUBYOPT: '', RUBYLIB: '', RUBYGEMS_GEMDEPS: '' }
    await Promise.all([mkdir(gemHome, { recursive: true }), mkdir(foreignRoot, { recursive: true }), mkdir(consumerDir, { recursive: true }), mkdir(gemCache, { recursive: true }), mkdir(bundleConfig, { recursive: true })])
    await writeFile(gemrc, '')
    let gemPath = gemFile
    if (foreignBase64) {
      const fixtureRoot = join(root, 'gem-root')
      await mkdir(join(fixtureRoot, 'lib'), { recursive: true })
      await writeFile(join(foreignRoot, 'base64.rb'), 'require "base64"\n')
      await writeFile(join(fixtureRoot, 'lib', 'erpc_sdk.rb'), `module ERPC; VERSION = '${version}'; end\ngem 'base64', '0.2.0'\n$LOAD_PATH.unshift(${JSON.stringify(foreignRoot)})\nrequire 'base64'\n`)
      await writeFile(join(fixtureRoot, 'LICENSE'), 'MIT\n')
      await writeFile(join(fixtureRoot, 'README.md'), '# SDK\n')
      await writeFile(join(fixtureRoot, 'erpc-sdk.gemspec'), `Gem::Specification.new do |spec|
  spec.name = 'erpc-sdk'
  spec.version = '${version}'
  spec.summary = 'B3 entrypoint negative fixture'
  spec.authors = ['fixture']
  spec.files = %w[LICENSE README.md lib/erpc_sdk.rb]
  spec.require_paths = ['lib']
  spec.add_runtime_dependency 'base64', '0.2.0'
  spec.add_runtime_dependency 'digest-keccak', '0.0.7'
end
`)
      await execFileAsync(ruby34, ['-S', 'gem', 'build', 'erpc-sdk.gemspec'], { cwd: fixtureRoot, env, timeout: 30000 })
      gemPath = join(fixtureRoot, `erpc-sdk-${version}.gem`)
    }
    const install = async path => execFileAsync(ruby34, ['-S', 'gem', 'install', '--norc', path, '--install-dir', gemHome, '--no-document'], { cwd: consumerDir, env, timeout: 120000 })
    await install(dependencyCaches[0])
    await install(dependencyCaches[1])
    await execFileAsync(ruby34, ['-S', 'gem', 'install', '--norc', gemPath, '--install-dir', gemHome, '--clear-sources', '--source', 'https://rubygems.org/', '--no-document'], { cwd: consumerDir, env, timeout: 120000 })
    if (!includeNativeExtension) {
      const extensionRoot = (await execFileAsync(ruby34, ['-e', "puts Gem::Specification.find_by_name('digest-keccak', '0.0.7').extension_dir"], { cwd: consumerDir, env })).stdout.trim()
      const nativeFiles = (await execFileAsync('find', [extensionRoot, '-type', 'f', '-name', 'keccak.*'], { cwd: consumerDir })).stdout.trim().split(/\r?\n/).filter(Boolean)
      await Promise.all(nativeFiles.map(path => rm(path, { force: true })))
    }
    return { root, gemHome, consumerDir, env }
  }
  const foreignFixture = await makeRealConsumerFixture('foreign-entrypoint', { foreignBase64: true })
  await assert.rejects(execFileAsync(ruby34, [realConsumerScript, foreignFixture.gemHome, version, '3.4'], { cwd: foreignFixture.consumerDir, env: foreignFixture.env }), /base64 entrypoint/)
  const nativeFixture = await makeRealConsumerFixture('missing-native-entrypoint', { includeNativeExtension: false })
  await assert.rejects(execFileAsync(ruby34, [realConsumerScript, nativeFixture.gemHome, version, '3.4'], { cwd: nativeFixture.consumerDir, env: nativeFixture.env }), /native extension evidence/)

  const runObserver = async (name, input, requestAdapter = request, runAdapter = run) => {
    await mkdir(input.workDir)
    return observeRubyGemsRelease(input, { request: requestAdapter, run: runAdapter, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} })
  }
  const wrongHash = 'f'.repeat(64)
  const wrongHashInput = { ...baseInput('wrong-hash'), descriptor: { ...descriptor, sha256: wrongHash } }
  const wrongHashRequest = async url => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(url === metadataUrl ? { ...metadata, sha: wrongHash } : gemBytes)) })
  await assert.rejects(() => runObserver('wrong-hash', wrongHashInput, wrongHashRequest), /downloaded digest/)
  await assert.rejects(() => readFile(wrongHashInput.outputFile), { code: 'ENOENT' })
  const yankedInput = baseInput('yanked')
  const yankedRequest = async url => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(url === metadataUrl ? { ...metadata, yanked: true } : gemBytes)) })
  await assert.rejects(() => runObserver('yanked', yankedInput, yankedRequest), /metadata-yanked-conflict/)
  const corruptBytes = Buffer.from('not-a-gem')
  const corruptSha = sha256Hex(corruptBytes)
  const corruptInput = { ...baseInput('corrupt'), descriptor: { ...descriptor, sha256: corruptSha } }
  const corruptRequest = async url => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(url === metadataUrl ? { ...metadata, sha: corruptSha } : corruptBytes)) })
  await assert.rejects(() => runObserver('corrupt', corruptInput, corruptRequest), /Archive|malformed|gem/i)
  const wrongRuntimeInput = baseInput('wrong-runtime')
  const wrongRuntimeRun = async (command, args, options) => {
    if (args[0] === '-e' && command === ruby31Path) return { exitCode: 0, stdout: '3.2.0', stderr: '' }
    return run(command, args, options)
  }
  await assert.rejects(() => runObserver('wrong-runtime', wrongRuntimeInput, request, wrongRuntimeRun), /interpreter-mismatch/)
  await assert.rejects(() => readFile(wrongRuntimeInput.outputFile), { code: 'ENOENT' })
})

test('B4 crates.io observer verifies redirects, bytes, and historical Rust source', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b4-rust-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sourceCommit = '5'.repeat(40)
  const rustScript = `import io, json, sys, tarfile
out, version, commit, mode = sys.argv[1:]
root = 'erpc-sdk-' + version
vcs = {'git': {'sha1': commit, 'dirty': False}, 'path_in_vcs': 'packages/rust'}
if mode == 'dirty': vcs['git']['dirty'] = True
with tarfile.open(out, 'w:gz') as archive:
    def add(name, data):
        info = tarfile.TarInfo(name); info.size = len(data); archive.addfile(info, io.BytesIO(data))
    add(root + '/Cargo.toml', ('[package]\\nname = "erpc-sdk"\\nversion = "' + version + '"\\n').encode())
    add(root + '/LICENSE', b'MIT\\n')
    add(root + '/README.md', b'# SDK\\n')
    add(root + '/src/bitcoin.rs', b'pub fn bitcoin() {}\\n')
    add(root + '/tests/bitcoin.rs', b'#[test] fn bitcoin() {}\\n')
    add(root + '/.cargo_vcs_info.json', json.dumps(vcs).encode())
`
  const makeCrate = async (version, mode = 'valid') => {
    const file = join(directory, `erpc-sdk-${version}-${mode}.crate`)
    await execFileAsync('python3', ['-c', rustScript, file, version, sourceCommit, mode])
    return { file, bytes: await readFile(file), sha256: await sha256File(file) }
  }
  const makeInput = (name, descriptor, outputName = name) => ({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit: '6'.repeat(40), runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'a'.repeat(64) }, observer: { runId: '89273', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: '6'.repeat(40) }, workDir: join(directory, `${name}-work`), outputFile: join(directory, `${outputName}.json`) })
  const valid = {}
  for (const version of ['1.2.3', '1.2.4']) {
    valid[version] = await makeCrate(version)
    valid[version].descriptor = { mode: 'publish', version, sourceCommit, sha256: valid[version].sha256, archive: { filename: `erpc-sdk-${version}.crate`, sha256: valid[version].sha256 } }
  }
  const requests = []
  let retryMetadata = false
  let retrySleeps = 0
  const request = async (url, options) => {
    requests.push({ url, headers: options.headers })
    assert.equal(options.headers['user-agent'], RELEASE_USER_AGENT)
    const version = url.match(/erpc-sdk\/(1\.2\.[34])/)?.[1] ?? url.match(/erpc-sdk-(1\.2\.[34])\.crate/)?.[1]
    const item = valid[version]
    if (url.endsWith(`/api/v1/crates/erpc-sdk/${version}`)) {
      if (retryMetadata) { retryMetadata = false; return { status: 404, headers: {}, body: Buffer.from('{}') } }
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: version, checksum: item.sha256, yanked: false } })) }
    }
    if (url === `https://crates.io/api/v1/crates/erpc-sdk/${version}/download`) return { status: 302, headers: { location: `https://static.crates.io/crates/erpc-sdk/erpc-sdk-${version}.crate` }, body: Buffer.alloc(0) }
    if (url === `https://static.crates.io/crates/erpc-sdk/erpc-sdk-${version}.crate`) return { status: 200, headers: {}, body: item.bytes }
    throw new Error(`unexpected URL ${url}`)
  }
  for (const version of ['1.2.3', '1.2.4']) {
    const input = makeInput(`positive-${version}`, valid[version].descriptor)
    await mkdir(input.workDir)
    const receipt = await observeRustArtifact(input, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} })
    assert.equal(receipt.state, 'observed')
    assert.equal(receipt.complete, true)
    assert.equal(receipt.download.redirects.length, 1)
    assert.equal(receipt.download.url, `https://static.crates.io/crates/erpc-sdk/erpc-sdk-${version}.crate`)
    assert.equal(receipt.archive.sourceCommit, sourceCommit)
  }
  retryMetadata = true
  const retryInput = makeInput('metadata-retry', valid['1.2.3'].descriptor)
  await mkdir(retryInput.workDir)
  await observeRustArtifact(retryInput, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => { retrySleeps += 1 } })
  assert.equal(retrySleeps, 1)
  const conflictInput = makeInput('metadata-conflict', { ...valid['1.2.3'].descriptor, sha256: 'f'.repeat(64), archive: { filename: 'erpc-sdk-1.2.3.crate', sha256: 'f'.repeat(64) } })
  await mkdir(conflictInput.workDir)
  await assert.rejects(() => observeRustArtifact(conflictInput, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /metadata-conflict/)
  await assert.rejects(() => readFile(conflictInput.outputFile), { code: 'ENOENT' })
  const yankedInput = makeInput('yanked', valid['1.2.3'].descriptor)
  await mkdir(yankedInput.workDir)
  await assert.rejects(() => observeRustArtifact(yankedInput, { request: async (url, options) => url.includes('/1.2.3') && url.includes('/api/') ? { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: '1.2.3', checksum: valid['1.2.3'].sha256, yanked: true } })) } : request(url, options), now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /metadata-yanked/)
  const corrupt = await makeCrate('1.2.5')
  const corruptDescriptor = { mode: 'publish', version: '1.2.5', sourceCommit, sha256: corrupt.sha256, archive: { filename: 'erpc-sdk-1.2.5.crate', sha256: corrupt.sha256 } }
  const corruptInput = makeInput('corrupt', corruptDescriptor)
  await mkdir(corruptInput.workDir)
  const corruptRequest = async url => {
    if (url.endsWith('/1.2.5')) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: '1.2.5', checksum: corrupt.sha256, yanked: false } })) }
    if (url.includes('/download')) return { status: 302, headers: { location: 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-1.2.5.crate' }, body: Buffer.alloc(0) }
    return { status: 200, headers: {}, body: Buffer.from('corrupt') }
  }
  await assert.rejects(() => observeRustArtifact(corruptInput, { request: corruptRequest, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /digest|Archive|malformed/)
  const redirectInput = makeInput('unsafe-redirect', valid['1.2.3'].descriptor)
  await mkdir(redirectInput.workDir)
  await assert.rejects(() => observeRustArtifact(redirectInput, { request: async (url, options) => url.includes('/download') ? { status: 302, headers: { location: 'https://evil.invalid/erpc-sdk.crate' }, body: Buffer.alloc(0) } : request(url, options), now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /redirect-unsafe/)
  const dirty = await makeCrate('1.2.6', 'dirty')
  const dirtyDescriptor = { mode: 'publish', version: '1.2.6', sourceCommit, sha256: dirty.sha256, archive: { filename: 'erpc-sdk-1.2.6.crate', sha256: dirty.sha256 } }
  const dirtyInput = makeInput('dirty-vcs', dirtyDescriptor)
  await mkdir(dirtyInput.workDir)
  await assert.rejects(() => observeRustArtifact({ ...dirtyInput, descriptor: dirtyDescriptor }, { request: async url => url.endsWith('/1.2.6') ? { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: '1.2.6', checksum: dirty.sha256, yanked: false } })) } : url.includes('/download') ? { status: 302, headers: { location: 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-1.2.6.crate' }, body: Buffer.alloc(0) } : { status: 200, headers: {}, body: dirty.bytes }, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /VCS provenance/)
  const incompleteInput = makeInput('incomplete-404', valid['1.2.3'].descriptor)
  await mkdir(incompleteInput.workDir)
  let incompleteCalls = 0
  const incomplete = await observeRustArtifact(incompleteInput, { request: async () => ({ status: 404, headers: {}, body: Buffer.from('{}') }), now: () => incompleteCalls++ < 2 ? 0 : 600001, sleep: async () => {} })
  assert.equal(incomplete.state, 'incomplete')
  assert.equal(incomplete.complete, false)
  await assert.rejects(() => readFile(incompleteInput.outputFile), { code: 'ENOENT' })
  const publishedFlagInput = makeInput('published-flag', { ...valid['1.2.3'].descriptor, published: true })
  await mkdir(publishedFlagInput.workDir)
  await assert.rejects(() => observeRustArtifact(publishedFlagInput, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /unknown field/)
})

test('B5 Go observer binds proxy/direct receipts, ZIP inventory, and command sequence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b5-go-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const module = 'github.com/elsoul/erpc-sdk/packages/go'; const sourceCommit = '7'.repeat(40); const sum = `h1:${Buffer.from('a'.repeat(32)).toString('base64')}`
  const makeFixture = async (version, name) => {
    const root = join(directory, name); const prefix = `${module}@${version}`; const moduleRoot = join(root, prefix)
    await mkdir(moduleRoot, { recursive: true })
    const files = { 'go.mod': `module ${module}\n\ngo 1.26.0\n`, 'LICENSE': 'MIT\n', 'LICENSES/Apache-2.0.txt': 'Apache\n', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt': 'BSD\n', 'THIRD_PARTY_NOTICES.md': 'notice\n', 'rpc.go': 'package erpc\n' }
    await mkdir(join(moduleRoot, 'LICENSES'), { recursive: true })
    for (const [file, contents] of Object.entries(files)) await writeFile(join(moduleRoot, file), contents)
    const inventoryFiles = Object.entries(files).map(([path, contents]) => ({ path, sha256: sha256Hex(contents) })); const inventory = { files: inventoryFiles, inventorySha256: sha256Hex(canonicalJson(inventoryFiles)) }
    const zipPath = join(root, `${name}.zip`); await execFileAsync('zip', ['-q', '-r', zipPath, prefix], { cwd: root })
    const infoPath = join(root, 'module.info'); const goModPath = join(root, 'module.mod'); const dirPath = join(root, 'module-dir'); await writeFile(infoPath, JSON.stringify({ Version: version, Time: '2026-10-23T00:00:00Z' })); await writeFile(goModPath, files['go.mod']); await mkdir(dirPath)
    return { root, zipPath, infoPath, goModPath, dirPath, inventory, zipSha256: await sha256File(zipPath) }
  }
  const goTool = join(directory, 'go-fixture'); const gitTool = join(directory, 'git-fixture'); const commands = []
  const runObserverCase = async options => {
    const { version, name, caseSourceCommit = sourceCommit, shouldComplete = true, rejection } = options
    const planSha256 = Object.hasOwn(options, 'planSha256') ? options.planSha256 : 'a'.repeat(64)
    const proxyOriginRef = Object.hasOwn(options, 'proxyOriginRef') ? options.proxyOriginRef : `refs/tags/packages/go/${version}`
    const directOriginRef = Object.hasOwn(options, 'directOriginRef') ? options.directOriginRef : proxyOriginRef
    const fixture = await makeFixture(version, name); const origin = { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: caseSourceCommit, Subdir: 'packages/go' }
    const run = async (command, args, options = {}) => {
      commands.push({ command, args, options })
      if (args[0] === '--version') return { exitCode: 0, stdout: 'Python 3.12.11\n', stderr: '' }
      if (args[0] === 'version') return { exitCode: 0, stdout: 'go version go1.26.11 linux/arm64\n', stderr: '' }
      if (args.includes('ls-remote')) return { exitCode: 0, stdout: `${caseSourceCommit}\trefs/tags/packages/go/${version}\n`, stderr: '' }
      if (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {
        const cacheRoot = options.env.GOMODCACHE; const receiptRoot = join(cacheRoot, 'download'); await mkdir(receiptRoot, { recursive: true }); const cacheName = version.replaceAll('.', '-'); const zip = join(receiptRoot, `${cacheName}.zip`); const info = join(receiptRoot, `${cacheName}.info`); const goMod = join(receiptRoot, `${cacheName}.mod`); const dir = join(cacheRoot, 'pkg', cacheName); await cp(fixture.zipPath, zip); await cp(fixture.infoPath, info); await cp(fixture.goModPath, goMod); await mkdir(dir, { recursive: true }); return { exitCode: 0, stdout: JSON.stringify({ Path: module, Version: version, Info: info, GoMod: goMod, Zip: zip, Dir: dir, Sum: sum, GoModSum: sum, Origin: { ...origin, Ref: options.env.GOPROXY === 'direct' ? directOriginRef : proxyOriginRef }, Reuse: false }), stderr: '' }
      }
      if (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) return { exitCode: 0, stdout: '', stderr: '' }
      if (args[0] === 'run') return { exitCode: 0, stdout: '', stderr: '' }
      throw new Error(`unexpected Go fixture command ${command} ${args.join(' ')}`)
    }
    const input = { descriptor: { module, version, tag: `packages/go/${version}`, sourceCommit: caseSourceCommit, inventory: fixture.inventory }, planSha256, preparation: { sourceCommit: '8'.repeat(40), runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: planSha256 ?? 'a'.repeat(64) }, observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: '8'.repeat(40) }, workDir: join(directory, `work-${name}`), outputFile: join(directory, `receipt-${name}.json`), toolPaths: { go: goTool, git: gitTool, python3: '/usr/bin/python3' } }
    await mkdir(input.workDir)
    if (shouldComplete) {
      const receipt = await observeGoModule(input, { run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} })
      assert.equal(receipt.state, 'observed'); assert.equal(receipt.complete, true); assert.equal(receipt.proxy.sum, sum); assert.equal(receipt.direct.goModSum, sum); assert.match(receipt.proxy.runtimeVersion, /^go version go1\.26\./); assert.match(receipt.direct.runtimeVersion, /^go version go1\.26\./); assert.equal(receipt.proxy.consumerExitCode, 0); assert.equal(receipt.direct.consumerExitCode, 0); assert.deepEqual(receipt.proxy.inventory, receipt.direct.inventory); assert.ok(receipt.proxy.zipSha256)
      const persisted = JSON.parse(await readFile(input.outputFile, 'utf8'))
      assert.equal(persisted.proxy.consumerExitCode, 0); assert.equal(persisted.direct.consumerExitCode, 0)
      return { input, receipt, persisted }
    }
    await assert.rejects(() => observeGoModule(input, { run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), rejection)
    await assert.rejects(() => readFile(input.outputFile), { code: 'ENOENT' })
  }
  for (const version of ['v1.2.3', 'v1.2.4']) {
    const result = await runObserverCase({ version, name: version.replaceAll('.', '-') })
    const runtimeCommands = commands.filter(command => command.args[0] === 'version')
    assert.equal(runtimeCommands.length, (version === 'v1.2.3' ? 2 : 4))
    assert.ok(runtimeCommands.every(command => command.options.env.GOTOOLCHAIN === 'local'))
    assert.equal(result.receipt.proxy.origin.Ref, `refs/tags/packages/go/${version}`)
    assert.equal(result.receipt.direct.origin.Ref, `refs/tags/packages/go/${version}`)
  }
  assert.equal(commands.filter(command => command.args[0] === 'mod' && command.args[1] === 'tidy').length, 4)

  const recoveryVersion = 'v0.12.0'
  const recoveryProxyRef = 'refs/tags/non-rust-v0.12.0'
  const recoveryDirectRef = 'refs/tags/packages/go/v0.12.0'
  const recoveryAlias = await runObserverCase({ version: recoveryVersion, name: 'recovery-proxy-alias', caseSourceCommit: recovery0120.sourceM, planSha256: recovery0120.planSha256, proxyOriginRef: recoveryProxyRef, directOriginRef: recoveryDirectRef })
  assert.equal(recoveryAlias.receipt.proxy.origin.Ref, recoveryProxyRef)
  assert.equal(recoveryAlias.receipt.direct.origin.Ref, recoveryDirectRef)
  assert.equal(recoveryAlias.persisted.proxy.origin.Ref, recoveryProxyRef)
  assert.equal(recoveryAlias.persisted.direct.origin.Ref, recoveryDirectRef)
  await runObserverCase({ version: recoveryVersion, name: 'recovery-canonical', caseSourceCommit: recovery0120.sourceM, planSha256: recovery0120.planSha256, proxyOriginRef: recoveryDirectRef, directOriginRef: recoveryDirectRef })
  const recoveryCaseDefaults = { version: recoveryVersion, caseSourceCommit: recovery0120.sourceM, planSha256: recovery0120.planSha256, directOriginRef: recoveryDirectRef }
  for (const options of [
    { name: 'recovery-unrelated-ref', proxyOriginRef: 'refs/tags/non-rust-v0.11.0', rejection: /Go proxy origin ref mismatch/ },
    { name: 'recovery-direct-alias', proxyOriginRef: recoveryDirectRef, directOriginRef: recoveryProxyRef, rejection: /Go direct origin ref mismatch/ },
    { name: 'recovery-other-version', version: 'v0.11.0', proxyOriginRef: recoveryProxyRef, directOriginRef: 'refs/tags/packages/go/v0.11.0', rejection: /Go proxy origin ref mismatch/ },
  ]) await runObserverCase({ ...recoveryCaseDefaults, ...options, shouldComplete: false })

  const releaseCommitVersion = 'v1.2.6'
  const releaseCommitDirectRef = `refs/tags/packages/go/${releaseCommitVersion}`
  for (const [name, proxyOriginRef] of [['release-tag-proxy-ref', `refs/tags/non-rust-${releaseCommitVersion}`], ['main-proxy-ref', 'refs/heads/main']]) {
    const result = await runObserverCase({ version: releaseCommitVersion, name, proxyOriginRef, directOriginRef: releaseCommitDirectRef })
    assert.equal(result.receipt.proxy.origin.Ref, proxyOriginRef)
    assert.equal(result.receipt.direct.origin.Ref, releaseCommitDirectRef)
    assert.equal(result.persisted.proxy.origin.Ref, proxyOriginRef)
    assert.equal(result.persisted.direct.origin.Ref, releaseCommitDirectRef)
  }
  await runObserverCase({ version: releaseCommitVersion, name: 'unrelated-branch-proxy-ref', proxyOriginRef: 'refs/heads/other', directOriginRef: releaseCommitDirectRef, shouldComplete: false, rejection: /Go proxy origin ref mismatch/ })
  const missingProxyRef = await runObserverCase({ version: releaseCommitVersion, name: 'missing-proxy-ref', proxyOriginRef: undefined, directOriginRef: releaseCommitDirectRef })
  assert.equal(Object.hasOwn(missingProxyRef.receipt.proxy.origin, 'Ref'), false)
  assert.equal(Object.hasOwn(missingProxyRef.persisted.proxy.origin, 'Ref'), false)
  assert.equal(missingProxyRef.receipt.direct.origin.Ref, releaseCommitDirectRef)
  assert.equal(missingProxyRef.persisted.direct.origin.Ref, releaseCommitDirectRef)
  await runObserverCase({ version: releaseCommitVersion, name: 'null-proxy-ref', proxyOriginRef: null, directOriginRef: releaseCommitDirectRef, shouldComplete: false, rejection: /Go proxy origin ref mismatch/ })
  await runObserverCase({ version: releaseCommitVersion, name: 'missing-direct-ref', proxyOriginRef: releaseCommitDirectRef, directOriginRef: undefined, shouldComplete: false, rejection: /Go direct origin ref mismatch/ })

  const negativeFixture = await makeFixture('v1.2.5', 'negative-base')
  const negativeOrigin = { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: sourceCommit, Ref: 'refs/tags/packages/go/v1.2.5', Subdir: 'packages/go' }
  const makeNegativeInput = (name, inventory = negativeFixture.inventory) => ({
    descriptor: { module, version: 'v1.2.5', tag: 'packages/go/v1.2.5', sourceCommit, inventory },
    planSha256: 'a'.repeat(64),
    preparation: { sourceCommit: '8'.repeat(40), runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'a'.repeat(64) },
    observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: '8'.repeat(40) },
    workDir: join(directory, `negative-work-${name}`),
    outputFile: join(directory, `negative-receipt-${name}.json`),
    toolPaths: { go: goTool, git: gitTool, python3: '/usr/bin/python3' },
  })
  const runNegative = async (name, { origin = negativeOrigin, reuse, moveTag = false, missingTagOnce = false, proxy404Once = false, terminalError, thrown404 = false, foreign404 = false, foreignQuery404 = false, body404 = false, requireLocalToolchain = false, requireNewerGo = false, consumerExitCode = 0, zipPath = negativeFixture.zipPath, paths = {}, expireOnRename = false, shouldComplete = false, expectedDownloads } = {}, inventory = negativeFixture.inventory) => {
    const input = makeNegativeInput(name, inventory)
    await mkdir(input.workDir)
    let tagReads = 0; let downloads = 0; let clock = 0
    const run = async (command, args, options = {}) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: 'Python 3.12.11\n', stderr: '' }
      if (args[0] === 'version') return { exitCode: 0, stdout: 'go version go1.26.11 linux/arm64\n', stderr: '' }
      if (args.includes('ls-remote')) {
        tagReads += 1
        if (missingTagOnce && tagReads === 1) return { exitCode: 0, stdout: '', stderr: '' }
        const commit = moveTag && tagReads > 1 ? '8'.repeat(40) : sourceCommit
        return { exitCode: 0, stdout: `${commit}\trefs/tags/packages/go/v1.2.5\n`, stderr: '' }
      }
      if (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {
        downloads += 1
        if (thrown404) throw new Error('TLS handshake trace id: 404')
        if (proxy404Once && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info: 404 Not Found` }), stderr: 'UNTRUSTED_NATIVE_BODY_DO_NOT_ECHO' }
        if (terminalError && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info: ${terminalError}` }), stderr: 'diagnostic id: 404' }
        if (foreign404 && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: 'example.invalid/foreign', Version: 'v1.2.5', Error: 'reading https://proxy.golang.org/example.invalid/foreign/@v/v1.2.5.info: 404 Not Found' }), stderr: '' }
        if (foreignQuery404 && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info?query=404: 404 Not Found` }), stderr: '' }
        if (body404 && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info: 403 Forbidden\n\tserver response: diagnostic reference https://proxy.golang.org/${module}/@v/v1.2.5.info: 404 Not Found` }), stderr: '' }
        const cacheRoot = options.env.GOMODCACHE; const receiptRoot = join(cacheRoot, 'download'); await mkdir(receiptRoot, { recursive: true });
        const pathsForReceipt = { info: join(receiptRoot, 'module.info'), goMod: join(receiptRoot, 'module.mod'), zip: join(receiptRoot, 'module.zip'), dir: join(cacheRoot, 'module-dir') }
        await cp(negativeFixture.infoPath, pathsForReceipt.info); await cp(negativeFixture.goModPath, pathsForReceipt.goMod); await cp(zipPath, pathsForReceipt.zip); await mkdir(pathsForReceipt.dir, { recursive: true })
        if (requireNewerGo) await writeFile(join(options.cwd, 'go.mod'), `module example.invalid/newer\n\ngo 1.27\n`)
        return { exitCode: 0, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Info: paths.info ?? pathsForReceipt.info, GoMod: paths.goMod ?? pathsForReceipt.goMod, Zip: paths.zip ?? pathsForReceipt.zip, Dir: paths.dir ?? pathsForReceipt.dir, Sum: sum, GoModSum: sum, Origin: origin, ...(reuse === undefined ? {} : { Reuse: reuse }) }), stderr: '' }
      }
      if (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) {
        if (requireLocalToolchain && options.env.GOTOOLCHAIN !== 'local') return { exitCode: 1, stdout: '', stderr: 'automatic toolchain selection sentinel' }
        if (requireNewerGo && args[1] === 'tidy') return options.env.GOTOOLCHAIN === 'local' ? { exitCode: 1, stdout: '', stderr: 'go.mod requires go >= 1.27.0 (running go1.26.11; GOTOOLCHAIN=local)' } : { exitCode: 0, stdout: '', stderr: '' }
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'run') return { exitCode: consumerExitCode, stdout: '', stderr: consumerExitCode === 0 ? '' : 'consumer failed' }
      throw new Error(`unexpected Go negative fixture command ${command} ${args.join(' ')}`)
    }
    const adapters = { run, now: () => clock, sleep: async () => {} }
    if (expireOnRename) adapters.rename = async (from, to) => { await rename(from, to); clock = 600001 }
    if (shouldComplete) {
      const receipt = await observeGoModule(input, adapters)
      assert.equal(receipt.state, 'observed'); assert.equal(receipt.complete, true); assert.equal(receipt.proxy.consumerExitCode, 0); assert.equal(receipt.direct.consumerExitCode, 0)
      if (expectedDownloads !== undefined) assert.equal(downloads, expectedDownloads)
      return receipt
    }
    await assert.rejects(() => observeGoModule(input, adapters))
    await assert.rejects(() => readFile(input.outputFile), { code: 'ENOENT' })
    if (expectedDownloads !== undefined) assert.equal(downloads, expectedDownloads)
  }
  await runNegative('wrong-origin', { origin: { ...negativeOrigin, Hash: '8'.repeat(40) } })
  const wrongInventoryFiles = negativeFixture.inventory.files.map(file => file.path === 'rpc.go' ? { ...file, sha256: '9'.repeat(64) } : file)
  await runNegative('wrong-inventory', {}, { files: wrongInventoryFiles, inventorySha256: sha256Hex(canonicalJson(wrongInventoryFiles)) })
  await runNegative('reused-cache', { reuse: true })
  await runNegative('moved-tag', { moveTag: true })
  await runNegative('consumer-failure', { consumerExitCode: 1 })
  await runNegative('missing-tag-then-visible', { missingTagOnce: true, shouldComplete: true })
  await runNegative('proxy-404-then-visible', { proxy404Once: true, expectedDownloads: 3, shouldComplete: true })
  await runNegative('terminal-403-incidental-404', { terminalError: '403 Forbidden', expectedDownloads: 1 })
  await runNegative('thrown-tls-incidental-404', { thrown404: true, expectedDownloads: 1 })
  await runNegative('foreign-module-404', { foreign404: true, expectedDownloads: 1 })
  await runNegative('foreign-query-404', { foreignQuery404: true, expectedDownloads: 1 })
  await runNegative('body-404', { body404: true, expectedDownloads: 1 })
  await runNegative('newer-go-rejected-locally', { requireNewerGo: true })
  await runNegative('toolchain-policy-observed', { requireLocalToolchain: true, shouldComplete: true })
  await runNegative('final-rename-deadline', { expireOnRename: true })
  const escapedPath = join(directory, 'escaped-module.info'); await writeFile(escapedPath, '{}')
  await runNegative('escaped-receipt-path', { paths: { info: escapedPath } })
  const symlinkZip = join(directory, 'go-symlink.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1], "w"); i=zipfile.ZipInfo("github.com/elsoul/erpc-sdk/packages/go@v1.2.5/link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i, "rpc.go"); z.close()', symlinkZip])
  await runNegative('symlink-member', { zipPath: symlinkZip })
})

test('B6 GitHub observer reads paginated releases/assets and rejects races, unsafe IDs, redirects, and incomplete sets', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b6-github-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sourceCommit = '8'.repeat(40); const releaseTag = 'non-rust-v0.11.0'; const body = '# Approved release\n'
  const bytes = { 'go-inventory.json': Buffer.from('go inventory bytes'), 'release-body.md': Buffer.from(body) }
  const assets = [
    { role: 'go-inventory', filename: 'go-inventory.json', sha256: sha256Hex(bytes['go-inventory.json']), sizeInBytes: bytes['go-inventory.json'].length },
    { role: 'release-body', filename: 'release-body.md', sha256: sha256Hex(bytes['release-body.md']), sizeInBytes: bytes['release-body.md'].length },
  ]
  const descriptor = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', releaseTag, title: 'SDK release set: non-Rust 0.11.0 / Rust 0.10.0', bodySha256: sha256Hex(body), sourceCommit, releaseId: '777', requirePublic: true, prerelease: false, assets }
  const snapshotRoot = join(directory, 'snapshot-root'); await mkdir(snapshotRoot); await writeFile(join(snapshotRoot, 'proof.txt'), 'snapshot proof bytes')
  const snapshotArchive = join(directory, 'snapshot.zip'); await execFileAsync('zip', ['-q', snapshotArchive, 'proof.txt'], { cwd: snapshotRoot })
  const snapshotManifestBytes = Buffer.from(JSON.stringify({ sourceCommit, receipts: { 'proof.txt': sha256Hex('snapshot proof bytes') } }))
  const snapshot = { manifestUrl: 'https://api.github.com/repos/elsoul/erpc-sdk/snapshot-manifest.json', manifestSha256: sha256Hex(snapshotManifestBytes), archiveUrl: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/990/zip', archiveId: '990', archiveSha256: sha256Hex(await readFile(snapshotArchive)), members: [{ path: 'proof.txt', sha256: sha256Hex('snapshot proof bytes') }] }
  let mode = 'positive'; let tagReads = 0; let assetListCalls = 0; const methods = []; const cdnHeaders = []; const downloadCounts = new Map(); const release = { id: 777, tag_name: releaseTag, name: descriptor.title, body, draft: false, prerelease: false, target_commitish: sourceCommit }
  const server = createServer((request, response) => {
    const authenticated = Boolean(request.headers.authorization)
    const anonymous = !authenticated
    methods.push({ method: request.method, url: request.url, authorizationPresent: authenticated, cookiePresent: Boolean(request.headers.cookie) })
    const url = new URL(request.url, 'http://127.0.0.1')
    const json = payload => { const bodyBytes = Buffer.from(JSON.stringify(payload)); response.writeHead(200, { 'content-type': 'application/vnd.github+json' }); response.end(bodyBytes) }
    if (mode === 'auth-only' && anonymous) { response.writeHead(404); response.end('private'); return }
    const visibleRelease = anonymous && mode === 'public-wrong-title' ? { ...release, name: 'wrong public title' } : anonymous && mode === 'public-wrong-source' ? { ...release, target_commitish: '9'.repeat(40) } : anonymous && mode === 'public-wrong-body' ? { ...release, body: '# Wrong public body\n' } : anonymous && mode === 'public-wrong-id' ? { ...release, id: 888 } : anonymous && mode === 'public-wrong-tag' ? { ...release, tag_name: 'wrong-public-tag' } : release
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases' && url.searchParams.get('page') !== '2') { if (mode === 'absent') { json([]); return }; response.writeHead(200, { 'content-type': 'application/vnd.github+json', link: `<${mode === 'foreign-link' ? 'https://foreign.invalid' : 'https://api.github.com'}/repos/elsoul/erpc-sdk/releases?per_page=100&page=2>; rel="next"` }); response.end(JSON.stringify([{ id: 700, tag_name: 'other-tag', name: 'other', body: '', draft: true, prerelease: false, target_commitish: sourceCommit }])); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases' && url.searchParams.get('page') === '2') { const listed = mode === 'string-release-id' ? { ...visibleRelease, id: '777' } : mode === 'query-release-id' ? { ...visibleRelease, id: '777?unexpected=1' } : visibleRelease; json(mode === 'duplicate-release' ? [listed, listed] : [listed]); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777') { const value = mode === 'draft' ? { ...visibleRelease, draft: true } : mode === 'missing-state' ? { ...visibleRelease, draft: undefined, prerelease: undefined } : visibleRelease; json(value); return }
    if (url.pathname.includes('/git/ref/tags/')) { tagReads += 1; json({ ref: anonymous && mode === 'public-wrong-tag' ? 'refs/tags/wrong-public-tag' : `refs/tags/${releaseTag}`, object: { type: mode === 'tag-tree' ? 'tree' : 'commit', sha: mode === 'tag-moved' && tagReads > 1 ? '9'.repeat(40) : anonymous && mode === 'public-wrong-source' ? '9'.repeat(40) : sourceCommit } }); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/snapshot-manifest.json') { json({ sourceCommit, receipts: { 'proof.txt': sha256Hex('snapshot proof bytes') } }); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/actions/artifacts/990/zip') { readFile(snapshotArchive).then(bytes => { response.writeHead(200, { 'content-type': 'application/vnd.github+json' }); response.end(bytes) }); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777/assets') {
      assetListCalls += 1
      const records = assets.map((asset, index) => ({ id: 7001 + index, name: asset.filename, digest: `sha256:${asset.sha256}`, size: asset.sizeInBytes }))
      if (mode === 'missing-asset') records.pop()
      if (mode === 'string-id') records[0].id = '777'
      if (mode === 'unsafe-id') records[0].id = '9007199254740993'
      if (mode === 'query-id') records[0].id = '777?unexpected=1'
      if (mode === 'extra-name') records.push({ id: 7999, name: 'BAD\nUNTRUSTED_UPSTREAM_SECRET' })
      if (mode === 'final-digest' && assetListCalls > 1) records[0].digest = `sha256:${'f'.repeat(64)}`
      if (mode === 'final-size' && assetListCalls > 1) records[0].size += 1
      json(records); return
    }
    const assetMatch = url.pathname.match(/^\/repos\/elsoul\/erpc-sdk\/releases\/assets\/(\d+)$/)
    if (assetMatch) {
      const id = Number(assetMatch[1]); const asset = assets[id - 7001]; const count = (downloadCounts.get(id) ?? 0) + 1; downloadCounts.set(id, count)
      if (mode === 'unsafe-redirect' && count === 1) { response.writeHead(302, { location: 'https://evil.invalid/asset' }); response.end(); return }
      if ((mode === 'official-cdn-redirect' || mode === 'sibling-cdn-redirect') && count === 1) { const host = mode === 'official-cdn-redirect' ? 'release-assets.githubusercontent.com' : 'evil.release-assets.githubusercontent.com'; response.writeHead(302, { location: `https://${host}${url.pathname}` }); response.end(); return }
      const output = mode === 'changed-final' && count > 1 || anonymous && mode === 'public-changed-bytes' ? Buffer.concat([bytes[asset.filename], Buffer.from('changed')]) : bytes[asset.filename]
      response.writeHead(200, { 'content-type': 'application/octet-stream' }); response.end(output); return
    }
    response.writeHead(404); response.end('missing')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const port = server.address().port
  const request = async (url, options) => { const parsed = new URL(url); const headers = { ...options.headers }; if (parsed.hostname === 'api.github.com') headers.authorization = 'Bearer fixture-auth'; else delete headers.authorization; if (parsed.hostname === 'release-assets.githubusercontent.com') cdnHeaders.push({ host: parsed.hostname, authorizationPresent: headers.authorization !== undefined }); const local = await fetch(`http://127.0.0.1:${port}${parsed.pathname}${parsed.search}`, { method: options.method, headers, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const anonymousRequest = async (url, options) => { const local = await fetch(`http://127.0.0.1:${port}${new URL(url).pathname}${new URL(url).search}`, { method: options.method, headers: options.headers, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const observe = input => observeGitHubRelease(input, { request, anonymousRequest })
  const makeInput = name => ({ descriptor, snapshot, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'a'.repeat(64) }, observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit }, workDir: join(directory, `${name}-work`), outputFile: join(directory, `${name}.json`) })
  const noPriorDescriptor = { ...descriptor }; delete noPriorDescriptor.releaseId
  const dynamicNoPriorDescriptor = { ...noPriorDescriptor, assets: noPriorDescriptor.assets.map((asset, index) => index === 0 ? { ...asset, role: 'go-proof' } : asset) }
  const runCase = async (name, expectedFailure = false) => { downloadCounts.clear(); assetListCalls = 0; tagReads = 0; const input = makeInput(name); await mkdir(input.workDir); await writeFile(input.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const result = observe(input); if (expectedFailure) await assert.rejects(result); else return result }
  const positive = await runCase('positive'); assert.equal(positive.state, 'matching-public'); assert.equal(positive.complete, true); assert.equal(positive.assets.length, 2); assert.equal(positive.publicRead.complete, true); assert.equal(positive.publicRead.anonymous, true); assert.equal(JSON.parse(await readFile(join(directory, 'positive.json'), 'utf8')).complete, true)
  assert.ok(methods.every(item => item.method === 'GET')); assert.ok(methods.some(item => item.authorizationPresent)); assert.ok(methods.some(item => !item.authorizationPresent)); assert.ok(methods.filter(item => !item.authorizationPresent).every(item => !item.cookiePresent)); assert.ok(methods.filter(item => !item.authorizationPresent).every(item => !item.url.includes('token=')))
  mode = 'auth-only'; const authOnly = await runCase('auth-only'); assert.equal(authOnly.state, 'matching-public'); assert.equal(authOnly.complete, false); assert.equal(authOnly.publicRead.complete, false); assert.equal(authOnly.publicRead.reason, 'public-release-list-unavailable'); await assert.rejects(() => readFile(join(directory, 'auth-only.json'), 'utf8'), { code: 'ENOENT' }); mode = 'positive'
  cdnHeaders.length = 0; mode = 'official-cdn-redirect'; const officialCdn = await runCase('official-cdn-redirect'); assert.equal(officialCdn.complete, true); assert.ok(cdnHeaders.some(item => item.host === 'release-assets.githubusercontent.com' && item.authorizationPresent === false)); mode = 'sibling-cdn-redirect'; await runCase('sibling-cdn-redirect', true); mode = 'positive'
  const suppliedFlagInput = makeInput('supplied-public-flag'); suppliedFlagInput.publicRead = { releaseUrl: 'https://api.github.com/repos/elsoul/erpc-sdk/releases/777?token=untrusted', assets: [] }; await mkdir(suppliedFlagInput.workDir); await writeFile(suppliedFlagInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const suppliedFlag = await observeGitHubRelease(suppliedFlagInput, { request }); assert.equal(suppliedFlag.complete, false); assert.equal(suppliedFlag.publicRead.complete, false); assert.equal(suppliedFlag.publicRead.reason, 'anonymous-read-unavailable'); await assert.rejects(() => readFile(suppliedFlagInput.outputFile, 'utf8'), { code: 'ENOENT' })
  const suppliedUrlInput = makeInput('supplied-public-url'); suppliedUrlInput.publicRead = { releaseUrl: 'https://evil.invalid/private?token=untrusted', assets: [{ filename: 'go-proof.json', url: 'https://evil.invalid/asset?token=untrusted' }] }; await mkdir(suppliedUrlInput.workDir); await writeFile(suppliedUrlInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const suppliedUrl = await observe(suppliedUrlInput); assert.equal(suppliedUrl.complete, true); assert.equal(suppliedUrl.publicRead.complete, true); assert.equal(methods.some(item => item.url.includes('evil.invalid') || item.url.includes('token=')), false); assert.equal(JSON.parse(await readFile(suppliedUrlInput.outputFile, 'utf8')).complete, true)
  const reusedCapabilityInput = makeInput('reused-auth-capability'); reusedCapabilityInput.publicRead = { releaseUrl: 'https://api.github.com/repos/elsoul/erpc-sdk/releases/777', assets: [] }; await mkdir(reusedCapabilityInput.workDir); await writeFile(reusedCapabilityInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const reusedCapability = await observeGitHubRelease(reusedCapabilityInput, { request, anonymousRequest: request }); assert.equal(reusedCapability.complete, false); assert.equal(reusedCapability.publicRead.complete, false); assert.equal(reusedCapability.publicRead.reason, 'anonymous-read-unavailable'); await assert.rejects(() => readFile(reusedCapabilityInput.outputFile, 'utf8'), { code: 'ENOENT' })
  for (const publicMode of ['public-wrong-title', 'public-wrong-source', 'public-wrong-body', 'public-wrong-id', 'public-wrong-tag']) {
    mode = publicMode
    if (publicMode === 'public-wrong-id' || publicMode === 'public-wrong-tag') {
      const result = await runCase(publicMode); assert.equal(result.complete, false); assert.equal(result.publicRead.complete, false); await assert.rejects(() => readFile(join(directory, `${publicMode}.json`), 'utf8'), { code: 'ENOENT' })
    } else await assert.rejects(() => runCase(publicMode), error => { assert.doesNotMatch(error.message, /token|Bearer|UNTRUSTED/); return true })
  }
  mode = 'public-changed-bytes'; await assert.rejects(() => runCase('public-changed-bytes'), /public asset .* bytes mismatch/); mode = 'positive'
  mode = 'absent'; const absentInput = makeInput('expected-prior-disappeared'); await mkdir(absentInput.workDir); await writeFile(absentInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const absentRequestsBefore = methods.length; const absent = await observe(absentInput); assert.equal(absent.state, 'conflict'); assert.equal(absent.complete, false); assert.equal(methods.slice(absentRequestsBefore).some(item => item.url.endsWith('/releases/777')), false); await assert.rejects(() => readFile(absentInput.outputFile, 'utf8'), { code: 'ENOENT' }); mode = 'positive'
  const pendingInput = { ...makeInput('dynamic-pending'), requireSnapshot: true }; await mkdir(pendingInput.workDir); await writeFile(pendingInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const pending = await observe(pendingInput);
  assert.equal(pending.state, 'incomplete'); assert.equal(pending.complete, false); await assert.rejects(() => readFile(pendingInput.outputFile, 'utf8'), { code: 'ENOENT' })
  for (const flag of [undefined, false]) {
    const dynamicInput = { ...makeInput(`dynamic-flag-${flag ?? 'omitted'}`), descriptor: { ...descriptor, assets: descriptor.assets.map((asset, index) => index === 0 ? { ...asset, role: 'go-proof' } : asset) } }
    if (flag !== undefined) dynamicInput.requireSnapshot = flag
    await mkdir(dynamicInput.workDir); await writeFile(dynamicInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const dynamicResult = await observe(dynamicInput);
    assert.equal(dynamicResult.state, 'incomplete'); assert.equal(dynamicResult.complete, false); await assert.rejects(() => readFile(dynamicInput.outputFile, 'utf8'), { code: 'ENOENT' })
  }
  const discoveryInput = { ...makeInput('no-prior-discovery'), descriptor: dynamicNoPriorDescriptor }; await mkdir(discoveryInput.workDir); await writeFile(discoveryInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const discovery = await observe(discoveryInput); assert.equal(discovery.state, 'incomplete'); assert.equal(discovery.complete, false); await assert.rejects(() => readFile(discoveryInput.outputFile, 'utf8'), { code: 'ENOENT' })
  mode = 'absent'; const noPriorAbsentInput = { ...makeInput('no-prior-absence'), descriptor: noPriorDescriptor }; await mkdir(noPriorAbsentInput.workDir); await writeFile(noPriorAbsentInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const noPriorAbsent = await observe(noPriorAbsentInput); assert.equal(noPriorAbsent.state, 'absent'); assert.equal(noPriorAbsent.complete, false); await assert.rejects(() => readFile(noPriorAbsentInput.outputFile, 'utf8'), { code: 'ENOENT' }); mode = 'positive'
  mode = 'draft'; const draft = await runCase('draft'); assert.equal(draft.state, 'matching-draft'); assert.equal(draft.complete, false)
  mode = 'missing-asset'; const partial = await runCase('missing-asset'); assert.equal(partial.state, 'matching-public'); assert.equal(partial.complete, false); assert.deepEqual(partial.missingAssets, ['release-body.md']); assert.equal(partial.publicRead.complete, false); assert.deepEqual(partial.publicRead.missingAssets, ['release-body.md'])
  mode = 'changed-final'; await runCase('changed-final', true)
  mode = 'duplicate-release'; await runCase('duplicate-release', true)
  mode = 'unsafe-id'; await runCase('unsafe-id', true)
  mode = 'unsafe-redirect'; await runCase('unsafe-redirect', true)
  mode = 'missing-state'; await runCase('missing-state', true)
  mode = 'tag-moved'; await runCase('tag-moved', true)
  mode = 'tag-tree'; await runCase('tag-tree', true)
  mode = 'foreign-link'; await runCase('foreign-link', true)
  for (const idMode of ['string-release-id', 'query-release-id']) { mode = idMode; const before = methods.length; const malformedInput = { ...makeInput(idMode), descriptor: noPriorDescriptor }; await mkdir(malformedInput.workDir); await writeFile(malformedInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); await assert.rejects(() => observe(malformedInput), /github-observe-release-ID-invalid/); assert.equal(methods.slice(before).some(item => item.url.endsWith('/releases/777')), false); await assert.rejects(() => readFile(malformedInput.outputFile, 'utf8'), { code: 'ENOENT' }) }
  mode = 'final-digest'; await runCase('final-digest', true)
  mode = 'final-size'; await runCase('final-size', true)
  mode = 'extra-name'; const redactionInput = makeInput('extra-name'); await mkdir(redactionInput.workDir); await writeFile(redactionInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); await assert.rejects(() => observe(redactionInput), error => { assert.doesNotMatch(error.message, /BAD|UNTRUSTED_UPSTREAM_SECRET|\n/); return true }); await assert.rejects(() => readFile(redactionInput.outputFile, 'utf8'), { code: 'ENOENT' })
})

test('B6b anonymous public evidence requires the full approved asset inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b6b-inventory-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sourceCommit = '7'.repeat(40); const releaseTag = 'non-rust-v0.11.0'; const body = '# Full approved release\n'
  const filenames = Array.from({ length: 14 }, (_, index) => `approved-asset-${String(index + 1).padStart(2, '0')}.bin`)
  const roles = ['go-proof', 'release-body', 'npm-proof', 'pypi-proof', 'rubygems-proof', 'rust-proof', 'tag-proof', 'release-set-proof-manifest', 'go-inventory', 'npm-artifact', 'pypi-wheel', 'pypi-sdist', 'rubygems-gem', 'rust-crate']
  const bytes = Object.fromEntries(filenames.map((filename, index) => [filename, Buffer.from(index === 1 ? body : `approved bytes ${index + 1}\n`)]))
  const assets = filenames.map((filename, index) => ({ role: roles[index], filename, sha256: sha256Hex(bytes[filename]), sizeInBytes: bytes[filename].length }))
  const descriptor = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', releaseTag, title: 'SDK release set: non-Rust 0.11.0 / Rust 0.10.0', bodySha256: sha256Hex(body), sourceCommit, releaseId: '777', requirePublic: true, prerelease: false, assets }
  const release = { id: 777, tag_name: releaseTag, name: descriptor.title, body, draft: false, prerelease: false, target_commitish: sourceCommit }
  const records = assets.map((asset, index) => ({ id: 8101 + index, name: asset.filename, digest: `sha256:${asset.sha256}`, size: asset.sizeInBytes }))
  let mode = 'full'; const requests = []; const downloadCounts = new Map()
  const server = createServer((request, response) => {
    const authenticated = Boolean(request.headers.authorization)
    requests.push({ method: request.method, url: request.url, authenticated, cookie: Boolean(request.headers.cookie) })
    const url = new URL(request.url, 'http://127.0.0.1')
    const json = payload => { response.writeHead(200, { 'content-type': 'application/vnd.github+json' }); response.end(JSON.stringify(payload)) }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases') return json([release])
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777') return json(release)
    if (url.pathname.includes('/git/ref/tags/')) return json({ ref: `refs/tags/${releaseTag}`, object: { type: 'commit', sha: sourceCommit } })
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777/assets') {
      const visible = mode === 'empty' ? [] : mode === 'partial' ? records.slice(0, -1) : records
      return json(visible)
    }
    const assetMatch = url.pathname.match(/^\/repos\/elsoul\/erpc-sdk\/releases\/assets\/(\d+)$/)
    if (assetMatch) {
      const id = Number(assetMatch[1]); const asset = assets[id - 8101]; const count = (downloadCounts.get(id) ?? 0) + 1; downloadCounts.set(id, count)
      if (!asset) { response.writeHead(404); response.end('missing'); return }
      response.writeHead(200, { 'content-type': 'application/octet-stream' }); response.end(bytes[asset.filename]); return
    }
    response.writeHead(404); response.end('missing')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const port = server.address().port
  const request = async (url, options) => { const local = await fetch(`http://127.0.0.1:${port}${new URL(url).pathname}${new URL(url).search}`, { method: options.method, headers: { ...options.headers, authorization: 'Bearer fixture-auth', cookie: 'fixture-cookie' }, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const anonymousRequest = async (url, options) => { const local = await fetch(`http://127.0.0.1:${port}${new URL(url).pathname}${new URL(url).search}`, { method: options.method, headers: options.headers, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const runCase = async name => {
    requests.length = 0; downloadCounts.clear(); const workDir = join(directory, `${name}-work`); const outputFile = join(directory, `${name}.json`); await mkdir(workDir); await writeFile(outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true }))
    const result = await observeGitHubRelease({ descriptor, planSha256: 'b'.repeat(64), preparation: { sourceCommit, runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'b'.repeat(64) }, observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit }, workDir, outputFile }, { request, anonymousRequest })
    await assert.rejects(() => readFile(outputFile, 'utf8'), { code: 'ENOENT' })
    return { result, trace: [...requests] }
  }
  const full = await runCase('full'); assert.equal(full.result.complete, false); assert.equal(full.result.publicRead.complete, true); assert.equal(full.result.publicRead.assets.length, 14); assert.ok(full.trace.some(item => item.authenticated)); assert.ok(full.trace.some(item => !item.authenticated)); assert.ok(full.trace.every(item => item.method === 'GET')); assert.ok(full.trace.filter(item => !item.authenticated).every(item => !item.cookie))
  mode = 'partial'; const partial = await runCase('partial'); assert.equal(partial.result.complete, false); assert.equal(partial.result.publicRead.complete, false); assert.deepEqual(partial.result.publicRead.missingAssets, [filenames.at(-1)]); assert.deepEqual(partial.result.publicRead.observedMissingAssets, [filenames.at(-1)]); assert.deepEqual(partial.result.publicRead.publicMissingAssets, [filenames.at(-1)])
  mode = 'empty'; const empty = await runCase('empty'); assert.equal(empty.result.complete, false); assert.equal(empty.result.publicRead.complete, false); assert.deepEqual(empty.result.publicRead.missingAssets, filenames); assert.deepEqual(empty.result.publicRead.observedMissingAssets, filenames); assert.deepEqual(empty.result.publicRead.publicMissingAssets, filenames)
})

test('foundation proof aggregate binds observed receipts, auth paths, and attestation claims', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-proof-set-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const plan = buildFoundationPlan({
    sourceSha: sha,
    artifacts: foundationArtifacts,
    goInventory: foundationGoInventory,
    rustReceipt: foundationRustReceipt,
    registryPreflight: { npm: { state: 'absent', status: 404 }, pypi: { state: 'absent', status: 404 }, rubygems: { state: 'absent', status: 404 }, rust: { state: 'match', status: 200 } },
  })
  const common = { schemaVersion: 1, repository: 'elsoul/erpc-sdk', sourceCommit: sha, planSha256: sha256Hex(canonicalJson(plan)), version: FOUNDATION_VERSION, preparedRunId: '12345', preparedRunAttempt: '1', preparedArtifactId: '45678', observerRunId: '54321', observerAttempt: '1', observedAt: '2026-10-22T00:00:00.000Z' }
  const provenance = { predicateType: 'https://slsa.dev/provenance/v1', predicate: { buildDefinition: { externalParameters: { workflow: { repository: 'https://github.com/elsoul/erpc-sdk', path: '.github/workflows/release.yml', ref: 'refs/heads/main' } }, internalParameters: { github: { repository_id: '1429568627', event_name: 'workflow_dispatch' } }, resolvedDependencies: [{ digest: { gitCommit: sha } }] } } }
  const pypiStatement = { predicateType: 'https://docs.pypi.org/attestations/publish/v1', subject: [{ name: foundationArtifacts[1].filename, digest: { sha256: foundationArtifacts[1].sha256 } }] }
  const pypiClaims = { '1.3.6.1.4.1.57264.1.8': 'https://token.actions.githubusercontent.com', '1.3.6.1.4.1.57264.1.9': 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', '1.3.6.1.4.1.57264.1.12': 'https://github.com/elsoul/erpc-sdk', '1.3.6.1.4.1.57264.1.13': sha, '1.3.6.1.4.1.57264.1.14': 'refs/heads/main', '1.3.6.1.4.1.57264.1.15': '1429568627', '1.3.6.1.4.1.57264.1.18': 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', '1.3.6.1.4.1.57264.1.19': sha, '1.3.6.1.4.1.57264.1.20': 'workflow_dispatch' }
  const sum = `h1:${Buffer.from('a'.repeat(32)).toString('base64')}`
  const receipts = {
    'npm-proof.json': { ...common, registry: 'npmjs.org', identity: '@elsoul/erpc-sdk', state: 'published', tarball: 'https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-0.9.1.tgz', integrity: 'sha512-test', expectedSha256: foundationArtifacts[0].sha256, observedSha256: foundationArtifacts[0].sha256, provenance, certificateClaims: { '1.3.6.1.4.1.57264.1.8': 'https://token.actions.githubusercontent.com', '1.3.6.1.4.1.57264.1.9': 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', '1.3.6.1.4.1.57264.1.13': sha, '1.3.6.1.4.1.57264.1.14': 'refs/heads/main', '1.3.6.1.4.1.57264.1.19': sha, '1.3.6.1.4.1.57264.1.15': '1429568627', '1.3.6.1.4.1.57264.1.18': 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', '1.3.6.1.4.1.57264.1.20': 'workflow_dispatch' }, auth: { requested: true, uploadAttempted: true, uploadOutcome: 'success', publicProvenanceObserved: true } },
    'pypi-proof.json': { ...common, registry: 'pypi.org', identity: 'erpc-sdk', state: 'published', files: [
      { filename: foundationArtifacts[1].filename, url: 'https://files.pythonhosted.org/wheel', sha256: foundationArtifacts[1].sha256, yanked: false, attestations: [pypiStatement], certificateClaims: pypiClaims },
      { filename: foundationArtifacts[2].filename, url: 'https://files.pythonhosted.org/sdist', sha256: foundationArtifacts[2].sha256, yanked: false, attestations: [pypiStatement], certificateClaims: pypiClaims },
    ], auth: { requested: true, uploadAttempted: true, uploadOutcome: 'success', attestationsVerified: true } },
    'rubygems-proof.json': { ...common, registry: 'rubygems.org', identity: 'erpc-sdk', state: 'published', sha256: foundationArtifacts[3].sha256, auth: { requested: true, uploadAttempted: true, credentialObserved: true }, credentialCleanup: { envCleared: true, filesCleared: true }, consumer: { installed: true } },
    'rust-proof.json': { ...common, registry: 'crates.io', identity: 'erpc-sdk', version: '0.10.0', sourceCommit: FOUNDATION_RUST_SOURCE, foundationSourceCommit: sha, sha256: FOUNDATION_RUST_SHA256, registryStatus: 200, yanked: false, downloadStatus: 200, auth: { requested: false, uploadAttempted: false } },
    'tag-proof.json': { ...common, registry: 'github.com', tags: { release: { ref: 'refs/tags/non-rust-v0.9.1', sha }, go: { ref: 'refs/tags/packages/go/v0.9.1', sha } }, auth: { requested: true, writeObserved: true } },
    'go-proof.json': { ...common, registry: 'proxy.golang.org', version: 'v0.9.1', module: 'github.com/elsoul/erpc-sdk/packages/go', sum, goModSum: sum, originHash: sha, originSubdir: 'packages/go', directOriginHash: sha, directOriginSubdir: 'packages/go', zipSha256: hash, auth: { requested: false, uploadAttempted: false } },
  }
  for (const [file, receipt] of Object.entries(receipts)) await writeFile(join(directory, file), JSON.stringify(receipt))
  const manifestFile = join(directory, 'foundation-proof-manifest.json')
  const manifest = await verifyFoundationProofSet({ plan, proofDirectory: directory, manifestFile, expected: { runId: '12345', runAttempt: '1', artifactId: '45678' } })
  assert.equal(manifest.state, 'complete')
  const boundManifest = await verifyFoundationProofSet({ plan, proofDirectory: directory, manifestFile, expected: { runId: '12345', runAttempt: '1', artifactId: '45678', receiptArtifactId: '56789' } })
  assert.equal(boundManifest.proofReceiptsArtifactId, '56789')
  const planFile = `${directory}-foundation-plan.json`
  t.after(() => rm(planFile, { force: true }))
  await writeFile(planFile, `${canonicalJson(plan)}\n`)
  const cliEnvironment = { FOUNDATION_PLAN_FILE: planFile, FOUNDATION_PROOF_DIR: directory, FOUNDATION_PROOF_MANIFEST_FILE: manifestFile, FOUNDATION_PREPARED_RUN_ID: '12345', FOUNDATION_PREPARED_RUN_ATTEMPT: '1', FOUNDATION_PREPARED_ARTIFACT_ID: '45678', FOUNDATION_PROOF_RECEIPTS_ARTIFACT_ID: '56789' }
  await runVerifierCli(['--foundation-proof-verify'], cliEnvironment)
  assert.equal(JSON.parse(await readFile(manifestFile, 'utf8')).proofReceiptsArtifactId, '56789')
  await assert.rejects(runVerifierCli(['--foundation-proof-verify'], { ...cliEnvironment, FOUNDATION_PROOF_RECEIPTS_ARTIFACT_ID: '99999' }), /receipts artifact binding mismatch/)
  await runVerifierCli(['--foundation-proof-verify'], { ...cliEnvironment, FOUNDATION_PROOF_RECEIPTS_ARTIFACT_ID: undefined })
  assert.equal(JSON.parse(await readFile(manifestFile, 'utf8')).proofReceiptsArtifactId, '56789')
  const tampered = { ...receipts['tag-proof.json'], tags: { ...receipts['tag-proof.json'].tags, go: { ref: 'refs/tags/packages/go/v0.9.1', sha: 'c'.repeat(40) } } }
  await writeFile(join(directory, 'tag-proof.json'), JSON.stringify(tampered))
  await assert.rejects(() => verifyFoundationProofSet({ plan, proofDirectory: directory, manifestFile, expected: { runId: '12345', runAttempt: '1', artifactId: '45678' } }))
})

test('foundation registry states keep HTTP failures distinct from absence and support PyPI subsets', () => {
  assert.equal(classifyFoundationRegistryResponse({ registry: 'npm', status: 403, body: '', expectedVersion: FOUNDATION_VERSION }).state, 'http-error')
  assert.equal(classifyFoundationRegistryResponse({ registry: 'npm', status: 404, body: '', expectedVersion: FOUNDATION_VERSION }).state, 'absent')
  const npm = JSON.stringify({ name: '@elsoul/erpc-sdk', version: FOUNDATION_VERSION, dist: { integrity: 'sha512-test', tarball: 'https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-0.9.1.tgz' } })
  assert.equal(classifyFoundationRegistryResponse({ registry: 'npm', status: 200, body: npm, expectedVersion: FOUNDATION_VERSION }).state, 'match')
  assert.equal(classifyFoundationRegistryResponse({ registry: 'npm', status: 200, body: JSON.stringify({ versions: { '0.9.1': JSON.parse(npm) } }), expectedVersion: FOUNDATION_VERSION }).state, 'malformed')
  const pypi = JSON.stringify({ info: { name: 'erpc-sdk', version: FOUNDATION_VERSION }, urls: [{ filename: 'erpc_sdk-0.9.1-py3-none-any.whl', packagetype: 'bdist_wheel', digests: { sha256: '2'.repeat(64) }, yanked: false, url: 'https://files.pythonhosted.org/wheel' }] })
  assert.equal(classifyFoundationRegistryResponse({ registry: 'pypi', status: 200, body: pypi, expectedVersion: FOUNDATION_VERSION, expectedArtifacts: ['erpc_sdk-0.9.1-py3-none-any.whl', 'erpc_sdk-0.9.1.tar.gz'] }).state, 'partial')
  const ruby = JSON.stringify({ name: 'erpc-sdk', version: FOUNDATION_VERSION, sha: '4'.repeat(64), platform: 'ruby' })
  assert.equal(classifyFoundationRegistryResponse({ registry: 'rubygems', status: 200, body: ruby, expectedVersion: FOUNDATION_VERSION, expectedSha256: '9'.repeat(64) }).state, 'conflict')
  assert.equal(classifyFoundationRegistryResponse({ registry: 'rubygems', status: 200, body: ruby.replace('"ruby"', '"x86_64-linux"'), expectedVersion: FOUNDATION_VERSION, expectedSha256: '4'.repeat(64) }).state, 'malformed')
  assert.deepEqual(validateFoundationPyPIResponse({ body: JSON.stringify({ info: { name: 'erpc-sdk', version: FOUNDATION_VERSION }, urls: [
    { filename: 'erpc_sdk-0.9.1-py3-none-any.whl', packagetype: 'bdist_wheel', yanked: false, url: 'https://files.pythonhosted.org/wheel', digests: { sha256: '2'.repeat(64) }, attestations: [{ url: 'https://pypi.org/attestation/wheel' }] },
    { filename: 'erpc_sdk-0.9.1.tar.gz', packagetype: 'sdist', yanked: false, url: 'https://files.pythonhosted.org/sdist', digests: { sha256: '3'.repeat(64) }, attestations: [{ url: 'https://pypi.org/attestation/sdist' }] },
  ] }), expectedVersion: FOUNDATION_VERSION, expectedFiles: ['erpc_sdk-0.9.1-py3-none-any.whl', 'erpc_sdk-0.9.1.tar.gz'], expectedSha256: { 'erpc_sdk-0.9.1-py3-none-any.whl': '2'.repeat(64), 'erpc_sdk-0.9.1.tar.gz': '3'.repeat(64) } }), [
    { filename: 'erpc_sdk-0.9.1-py3-none-any.whl', url: 'https://files.pythonhosted.org/wheel', sha256: '2'.repeat(64) },
    { filename: 'erpc_sdk-0.9.1.tar.gz', url: 'https://files.pythonhosted.org/sdist', sha256: '3'.repeat(64) },
  ])
  assert.throws(() => validateFoundationPyPIResponse({ body: JSON.stringify({ info: { name: 'WRONG', version: FOUNDATION_VERSION }, urls: [] }), expectedVersion: FOUNDATION_VERSION, expectedFiles: [], expectedSha256: {} }), /identity\/version/)
  assert.throws(() => validateFoundationPyPIResponse({ body: JSON.stringify({ info: { name: 'erpc-sdk', version: FOUNDATION_VERSION }, urls: [{ filename: 'extra.whl' }] }), expectedVersion: FOUNDATION_VERSION, expectedFiles: [], expectedSha256: {} }), /missing or unexpected/)
  assert.throws(() => validateFoundationPyPIResponse({ body: JSON.stringify({ info: { name: 'erpc-sdk', version: FOUNDATION_VERSION }, urls: [
    { filename: 'erpc_sdk-0.9.1-py3-none-any.whl', packagetype: 'sdist', yanked: false, url: 'https://files.pythonhosted.org/wheel', digests: { sha256: '2'.repeat(64) } },
  ] }), expectedVersion: FOUNDATION_VERSION, expectedFiles: ['erpc_sdk-0.9.1-py3-none-any.whl'], expectedSha256: { 'erpc_sdk-0.9.1-py3-none-any.whl': '2'.repeat(64) } }), /file proof mismatch/)
})

test('foundation bundle verifier binds every sidecar and rejects tampering or extras', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-foundation-bundle-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const artifacts = foundationArtifacts.map(artifact => ({
    ...artifact,
    sha256: sha256Hex(`${artifact.kind}-approved`),
  }))
  for (const artifact of artifacts) await writeFile(join(directory, artifact.filename), `${artifact.kind}-approved`)
  const preflight = { npm: { state: 'absent', status: 404 }, pypi: { state: 'absent', status: 404 }, rubygems: { state: 'absent', status: 404 }, rust: { state: 'match', status: 200 } }
  const plan = buildFoundationPlan({ sourceSha: sha, artifacts, goInventory: foundationGoInventory, rustReceipt: foundationRustReceipt, registryPreflight: preflight })
  await writeFile(join(directory, 'artifact-metadata.json'), `${canonicalJson(plan.artifacts)}\n`)
  await writeFile(join(directory, 'go-inventory.json'), `${canonicalJson(plan.goInventory)}\n`)
  await writeFile(join(directory, 'rust-receipt.json'), `${canonicalJson(plan.rustReceipt)}\n`)
  await writeFile(join(directory, 'preflight.json'), `${canonicalJson(plan.registryPreflight)}\n`)
  await writeFile(join(directory, 'foundation-plan.json'), `${canonicalJson(plan)}\n`)
  await writeFile(join(directory, 'foundation-plan.sha256'), `${sha256Hex(canonicalJson(plan))}\n`)
  await writeFile(join(directory, 'release-body.md'), plan.githubRelease.body)
  const checksums = []
  for (const file of plan.bundleFiles.filter(file => file !== 'checksums.txt')) {
    checksums.push(`${await sha256Hex(await readFile(join(directory, file)))}  ${file}`)
  }
  await writeFile(join(directory, 'checksums.txt'), `${checksums.join('\n')}\n`)
  assert.equal((await verifyFoundationBundle({ plan, artifactDirectory: directory })).files.length, 4)

  await writeFile(join(directory, 'release-body.md'), 'tampered release body')
  await assert.rejects(() => verifyFoundationBundle({ plan, artifactDirectory: directory }), /release body sidecar/)
  await writeFile(join(directory, 'release-body.md'), plan.githubRelease.body)
  await writeFile(join(directory, 'go-inventory.json'), '{}')
  await assert.rejects(() => verifyFoundationBundle({ plan, artifactDirectory: directory }), /Go inventory sidecar/)
  await writeFile(join(directory, 'go-inventory.json'), `${canonicalJson(plan.goInventory)}\n`)
  await writeFile(join(directory, 'rust-receipt.json'), '{}')
  await assert.rejects(() => verifyFoundationBundle({ plan, artifactDirectory: directory }), /Rust receipt sidecar/)
  await writeFile(join(directory, 'rust-receipt.json'), `${canonicalJson(plan.rustReceipt)}\n`)
  await rm(join(directory, 'release-body.md'))
  await assert.rejects(() => verifyFoundationBundle({ plan, artifactDirectory: directory }))
  await writeFile(join(directory, 'release-body.md'), plan.githubRelease.body)
  await writeFile(join(directory, 'unexpected.txt'), 'unexpected')
  await assert.rejects(() => verifyFoundationBundle({ plan, artifactDirectory: directory }), /Unexpected foundation bundle member/)
})

test('archive proof requires one expected root, provenance, and BTC source/tests', () => {
  assert.deepEqual(verifyArchiveContents(validArchive()), {
    root: 'erpc-sdk-0.10.0',
    commit: sha,
    pathInVcs: 'packages/rust',
  })
  for (const mutate of [
    archive => ({ ...archive, fileList: archive.fileList.replace('src/bitcoin.rs', 'src/other.rs') }),
    archive => ({ ...archive, fileList: `${archive.fileList}\nother-root/file` }),
    archive => ({ ...archive, expectedCommit: 'c'.repeat(40) }),
    archive => ({ ...archive, manifest: archive.manifest.replace('0.10.0', '0.9.0') }),
    archive => ({ ...archive, vcsInfo: archive.vcsInfo.replace('false', 'true') }),
    archive => ({ ...archive, vcsInfo: archive.vcsInfo.replace('packages/rust', 'packages/python') }),
  ]) {
    assert.throws(() => verifyArchiveContents(mutate(validArchive())))
  }
})

test('clean Cargo metadata may omit dirty while true or malformed values fail', () => {
  const cleanCargoMetadata = JSON.stringify({
    git: { sha1: sha },
    path_in_vcs: 'packages/rust',
  })
  assert.deepEqual(
    verifyArchiveContents({ ...validArchive(), vcsInfo: cleanCargoMetadata }),
    {
      root: 'erpc-sdk-0.10.0',
      commit: sha,
      pathInVcs: 'packages/rust',
    },
  )
  for (const dirty of [true, null, 'false', 0]) {
    const vcsInfo = JSON.stringify({
      git: { sha1: sha, dirty },
      path_in_vcs: 'packages/rust',
    })
    assert.throws(() => verifyArchiveContents({ ...validArchive(), vcsInfo }))
  }
})

const SWQOS_ONLY_MEMBERS = Object.freeze(['src/swqos', 'src/generated/swqos.rs', 'examples/swqos_quickstart.rs', 'tests/swqos.rs', 'tests/support/swqos_entry.rs'])
const AUTO_DISCOVERY_OFF = 'autolib = false\nautobins = false\nautoexamples = false\nautotests = false\nautobenches = false'

// Cargo's own rule (Cargo Book, "Target auto-discovery"): a direct `*.rs` file
// or a `<name>/main.rs` is a target; `<dir>/<other>.rs` is not.
const cargoDiscoveredTargets = async (crateRoot, directory) => {
  const found = []
  for (const entry of await readdir(join(crateRoot, directory), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.rs')) found.push({ name: entry.name.slice(0, -'.rs'.length), path: `${directory}/${entry.name}` })
    if (entry.isDirectory()) {
      try { await stat(join(crateRoot, directory, entry.name, 'main.rs')); found.push({ name: entry.name, path: `${directory}/${entry.name}/main.rs` }) } catch {}
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path))
}

// version '0.12.0' builds the published archive (Prost 0.14.4, no swqos);
// CURRENT_RUST_VERSION builds this tree's crate (Prost 0.14.6, swqos).
const makeRust011ArchiveFixture = async (t, options = {}) => {
  const version = options.version ?? '0.12.0'
  const published = version !== CURRENT_RUST_VERSION
  const prostPin = published ? '=0.14.4' : '=0.14.6'
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-rust-011-archive-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rootName = `erpc-sdk-${version}`
  const crateRoot = join(directory, rootName)
  await cp(new URL('../packages/rust/', import.meta.url), crateRoot, { recursive: true })
  await cp(new URL('../Cargo.lock', import.meta.url), join(crateRoot, 'Cargo.lock'))
  const sourceCommit = 'c'.repeat(40)
  let sourceManifest
  if (published) {
    // Exercise the released archive, even when today's development crate has new dependencies.
    sourceManifest = await readFile(new URL('./tests/fixtures/erpc-sdk-0.12.0.Cargo.toml.orig', import.meta.url), 'utf8')
    await cp(new URL('./tests/fixtures/erpc-sdk-0.12.0.THIRD_PARTY_NOTICES.md', import.meta.url), join(crateRoot, 'THIRD_PARTY_NOTICES.md'))
    for (const member of SWQOS_ONLY_MEMBERS) await rm(join(crateRoot, member), { recursive: true, force: true })
    // The published profiles still list src/price.rs; this tree no longer has it.
    await writeFile(join(crateRoot, 'src/price.rs'), '// placeholder for the published price module\n')
    const lock = await readFile(join(crateRoot, 'Cargo.lock'), 'utf8')
    await writeFile(join(crateRoot, 'Cargo.lock'), lock.replace(`name = "erpc-sdk"\nversion = "${CURRENT_RUST_VERSION}"`, `name = "erpc-sdk"\nversion = "${version}"`))
  } else {
    sourceManifest = await readFile(join(crateRoot, 'Cargo.toml'), 'utf8')
  }
  await writeFile(join(crateRoot, 'Cargo.toml.orig'), sourceManifest)
  await writeFile(join(crateRoot, '.cargo_vcs_info.json'), `${JSON.stringify({ git: options.omitDirty ? { sha1: sourceCommit } : { sha1: sourceCommit, dirty: false }, path_in_vcs: 'packages/rust' })}\n`)
  const targetTables = [
    '[lib]\nname = "erpc_sdk"\npath = "src/lib.rs"\n',
    ...(await cargoDiscoveredTargets(crateRoot, 'examples')).map(target => `[[example]]\nname = "${target.name}"\npath = "${target.path}"\n`),
    ...(await cargoDiscoveredTargets(crateRoot, 'tests')).map(target => `[[test]]\nname = "${target.name}"\npath = "${target.path}"\n`),
    ...(options.extraTestTables ?? []),
  ].join('\n')
  const autoOffSource = sourceManifest.replace('publish = ["crates-io"]', `publish = ["crates-io"]\n${AUTO_DISCOVERY_OFF}`)
  const normalized = autoOffSource
    .replace(/^prost = \{[^\n]+\}\n/m, '')
    .replace(/^prost-types = \{[^\n]+\}\n/m, '')
    .concat(`\n[dependencies.prost]\nversion = "${prostPin}"\nfeatures = ["derive", "std"]\ndefault-features = false\n\n[dependencies.prost-types]\nversion = "${prostPin}"\nfeatures = ["std"]\ndefault-features = false\n\n`, targetTables)
  let normalizedAllStrings = normalized
  if (options.normalizeAllStrings) {
    const dependencyEmitter = String.raw`import json, sys, tomllib
document = tomllib.loads(sys.argv[1])
def value(value):
    if isinstance(value, bool): return 'true' if value else 'false'
    if isinstance(value, list): return json.dumps(value, separators=(',', ':'))
    return json.dumps(value)
for section in ('dependencies', 'dev-dependencies', 'build-dependencies'):
    for name, entry in sorted(document.get(section, {}).items()):
        print(f'[{section}.{name}]')
        if isinstance(entry, str): entry = {'version': entry}
        for key, item in entry.items(): print(f'{key} = {value(item)}')
        print()`
    const emitted = (await execFileAsync('python3', ['-c', dependencyEmitter, sourceManifest])).stdout
    const dependencyStart = sourceManifest.indexOf('\n[dependencies]\n')
    const lintStart = sourceManifest.indexOf('\n[lints.rust]\n')
    normalizedAllStrings = `${autoOffSource.slice(0, autoOffSource.indexOf('\n[dependencies]\n'))}\n${emitted}\n${sourceManifest.slice(lintStart + 1)}\n${targetTables}`
  }
  await writeFile(join(crateRoot, 'Cargo.toml'), normalizedAllStrings)
  const archive = join(directory, `${rootName}.crate`)
  const writeArchive = async (includeRoot = options.includeRoot === true) => {
    const script = String.raw`from pathlib import Path
import sys, tarfile
archive, directory, root_name, include_root = sys.argv[1:]
directory_path = Path(directory)
root_path = directory_path / root_name
with tarfile.open(archive, 'w:gz', format=tarfile.USTAR_FORMAT) as output:
    if include_root == '1':
        info = tarfile.TarInfo(root_name)
        info.type = tarfile.DIRTYPE
        output.addfile(info)
    for path in sorted(root_path.rglob('*')):
        relative = path.relative_to(directory_path).as_posix()
        info = output.gettarinfo(str(path), arcname=relative)
        if info.isreg():
            with path.open('rb') as contents:
                output.addfile(info, contents)
        else:
            output.addfile(info)`
    await execFileAsync('python3', ['-c', script, archive, directory, rootName, includeRoot ? '1' : '0'])
  }
  await writeArchive()
  const archiveList = (await execFileAsync('tar', ['-tzf', archive])).stdout
  const packageList = (await execFileAsync('find', [crateRoot, '-type', 'f'])).stdout
    .split(/\r?\n/).filter(Boolean).map(path => path.slice(crateRoot.length + 1)).join('\n') + '\n'
  const archiveSha256 = await sha256File(archive)
  const manifest = await readFile(join(crateRoot, 'Cargo.toml'), 'utf8')
  const vcsInfo = await readFile(join(crateRoot, '.cargo_vcs_info.json'), 'utf8')
  return { directory, version, rootName, crateRoot, archive, archiveList, packageList, archiveSha256, manifest, vcsInfo, sourceCommit, writeArchive }
}

test('Rust 0.11 archive control reads genuine bytes and records full licence/module evidence', async t => {
  const fixture = await makeRust011ArchiveFixture(t)
  const evidence = await inspectRust011Archive({
    filePath: fixture.archive,
    packageList: fixture.packageList,
    archiveList: fixture.archiveList,
    suppliedManifest: fixture.manifest,
    suppliedVcsInfo: fixture.vcsInfo,
    expectedVersion: '0.12.0',
    expectedCommit: fixture.sourceCommit,
    expectedArchiveSha256: fixture.archiveSha256,
  })
  assert.equal(evidence.sha256, fixture.archiveSha256)
  assert.equal(evidence.licenseProfile, 'MIT AND Apache-2.0')
  assert.deepEqual(evidence.licenseHashes, RUST_011_LICENSE_HASHES)
  assert.deepEqual(evidence.clientModules, RUST_011_CLIENT_MODULES.map(module => `src/${module}.rs`))
  assert.deepEqual(evidence.suiMembers, [...RUST_011_SUI_MEMBERS])
  assert.deepEqual(evidence.examples, [...RUST_011_REQUIRED_EXAMPLES])
  assert.deepEqual(evidence.tests, [...RUST_011_REQUIRED_TESTS])
  for (const member of [`${fixture.rootName}/LICENSES/Apache-2.0.txt`, `${fixture.rootName}/THIRD_PARTY_NOTICES.md`, `${fixture.rootName}/src/sui_proto.rs`]) assert.ok(evidence.members.includes(member))
})

test('Rust 0.11 archive control accepts Cargo-shaped no-directory, lock, normalized-table, and omitted-dirty conventions', async t => {
  for (const options of [{}, { omitDirty: true }, { normalizeAllStrings: true }]) {
    const fixture = await makeRust011ArchiveFixture(t, options)
    await inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit })
  }
})

test('released Rust archive profiles reject later development Prost pins', async t => {
  const fixture = await makeRust011ArchiveFixture(t)
  for (const member of ['Cargo.toml', 'Cargo.toml.orig']) {
    const path = join(fixture.crateRoot, member)
    const historical = await readFile(path, 'utf8')
    assert.ok(historical.includes('=0.14.4'))
    await writeFile(path, historical.replaceAll('=0.14.4', '=0.14.6'))
    await fixture.writeArchive()
    await assert.rejects(() => inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit }), /Prost version is not exact/)
    await writeFile(path, historical)
  }
})

test('Rust 0.11 archive target policy accepts inferred defaults and rejects unsupported target kinds', async t => {
  for (const mutate of [
    async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[lib]\npath = "src/lib.rs"\n\n[[test]]\nname = "base"\n`)
    },
  ]) {
    const fixture = await makeRust011ArchiveFixture(t)
    await mutate(fixture)
    await fixture.writeArchive()
    await inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit })
  }
  const cases = [
    ['normalized proc-macro', async fixture => { const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('path = "src/lib.rs"', 'path = "src/lib.rs"\nproc-macro = true')) }],
    ['normalized crate-type', async fixture => { const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('path = "src/lib.rs"', 'path = "src/lib.rs"\ncrate-type = ["cdylib"]')) }],
    ['original autolib disabled', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('publish = ["crates-io"]', 'autolib = false\npublish = ["crates-io"]')) }],
    ['original autotests disabled', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('publish = ["crates-io"]', 'autotests = false\npublish = ["crates-io"]')) }],
    ['original build script', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('publish = ["crates-io"]', 'build = "build.rs"\npublish = ["crates-io"]')) }],
    ['original binary target', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[[bin]]\nname = "extra_binary"\npath = "examples/basic.rs"\n`) }],
  ]
  for (const [label, mutate] of cases) {
    const fixture = await makeRust011ArchiveFixture(t)
    await mutate(fixture)
    await fixture.writeArchive()
    await assert.rejects(() => inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit }), /unsupported|disables|binary|build-script/)
  }
})

test('Rust 0.11 archive control rejects changed licence bytes, links, missing Sui projection, and dirty VCS', async t => {
  const cases = [
    ['wrong licence bytes', async fixture => { await writeFile(join(fixture.crateRoot, 'LICENSE'), 'MIT\nchanged\n') }],
    ['link member', async fixture => { await symlink('lib.rs', join(fixture.crateRoot, 'src', 'link.rs')) }],
    ['missing Sui projection', async fixture => { await rm(join(fixture.crateRoot, 'src', 'sui_proto.rs')) }],
    ['missing library entrypoint', async fixture => { await rm(join(fixture.crateRoot, 'src', 'lib.rs')) }],
    ['missing support source', async fixture => { await rm(join(fixture.crateRoot, 'src', 'config.rs')) }],
    ['dirty VCS', async fixture => { await writeFile(join(fixture.crateRoot, '.cargo_vcs_info.json'), `${JSON.stringify({ git: { sha1: fixture.sourceCommit, dirty: true }, path_in_vcs: 'packages/rust' })}\n`) }],
    ['duplicate TOML license', async fixture => {
      const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('license = "MIT AND Apache-2.0"', 'license = "MIT AND Apache-2.0"\nlicense = "MIT OR Apache-2.0"'))
    }],
    ['license string spoof', async fixture => {
      const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('license = "MIT AND Apache-2.0"', 'license = "MIT OR Apache-2.0"').replace('description = "Async multi-network Rust SDK for ERPC"', 'description = """\nlicense = "MIT AND Apache-2.0"\n"""'))
    }],
    ['wrong original manifest', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('license = "MIT AND Apache-2.0"', 'license = "MIT OR Apache-2.0"'))
    }],
    ['lock version string spoof', async fixture => {
      const lock = await readFile(join(fixture.crateRoot, 'Cargo.lock'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.lock'), lock.replace('name = "erpc-sdk"\nversion = "0.12.0"', 'name = "erpc-sdk"\nextra = """\nversion = "0.12.0"\n"""\nversion = "0.10.0"'))
    }],
    ['original git source selector', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('prost = { version = "=0.14.4", default-features = false, features = ["derive", "std"] }', '').replace('prost-types = { version = "=0.14.4", default-features = false, features = ["std"] }', '') + '\n[dependencies.prost]\nversion = "=0.14.4"\ndefault-features = false\nfeatures = ["derive", "std"]\ngit = "https://example.invalid/prost.git"\n\n[dependencies.prost-types]\nversion = "=0.14.4"\ndefault-features = false\nfeatures = ["std"]\n')
    }],
    ['original target dependency', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[target.'cfg(windows)'.dependencies]\nserde = "0.9"\n`)
    }],
    ['original library target conflict', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[lib]\nname = "other_library"\npath = "src/config.rs"\n`)
    }],
  ]
  for (const [label, mutate] of cases) {
    const fixture = await makeRust011ArchiveFixture(t)
    await mutate(fixture)
    await fixture.writeArchive()
    await assert.rejects(() => inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit }), new RegExp(label === 'wrong licence bytes' ? 'hash mismatch' : label === 'link member' ? 'non-regular' : label === 'dirty VCS' ? 'dirty value' : label === 'duplicate TOML license' ? 'TOML' : label === 'license string spoof' ? 'license mismatch' : label === 'wrong original manifest' ? 'Cargo\.toml\.orig license mismatch|original/normalized|original manifest' : label === 'lock version string spoof' ? 'lock version' : label.includes('source selector') ? 'dependency policy' : label.includes('target dependency') ? 'dependency policy' : label.includes('library target') ? 'library target' : 'missing'))
  }
})

const currentArchiveEvidence = async (fixture, expectedVersion = CURRENT_RUST_VERSION) => inspectRust011Archive({ filePath: fixture.archive, expectedVersion, expectedCommit: fixture.sourceCommit })
const readTreeFile = path => readFile(new URL(`../${path}`, import.meta.url))

test('the published 0.13.0 to 0.14.0 rows bind the notice their crates carry, and this source binds its own', async () => {
  const published = sha256Hex(await readTreeFile('scripts/tests/fixtures/erpc-sdk-0.14.0.THIRD_PARTY_NOTICES.md'))
  for (const version of ['0.13.0', '0.13.1', '0.13.2', '0.14.0']) {
    assert.equal(RUST_ARCHIVE_PROFILES[version].licenseHashes['THIRD_PARTY_NOTICES.md'], published, version)
  }
  for (const [path, hash] of Object.entries(RUST_SOURCE_LICENSE_HASHES)) {
    assert.equal(hash, sha256Hex(await readTreeFile(`packages/rust/${path}`)), path)
  }
})

test('a current-profile archive passes and records its licence hashes', async t => {
  const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
  const evidence = await currentArchiveEvidence(fixture)
  assert.equal(evidence.version, CURRENT_RUST_VERSION)
  assert.deepEqual(evidence.licenseHashes, RUST_ARCHIVE_PROFILES[CURRENT_RUST_VERSION].licenseHashes)
  assert.equal(evidence.licenseHashes['src/swqos/cert.rs'], sha256Hex(await readTreeFile('packages/rust/src/swqos/cert.rs')))
  for (const member of ['src/swqos/client.rs', 'src/generated/swqos.rs', 'examples/swqos_quickstart.rs', 'tests/swqos.rs', 'tests/support/swqos_entry.rs']) assert.ok(evidence.members.includes(`${fixture.rootName}/${member}`), member)
})

test('a helper file under tests/support is not a Cargo test target, but tests/<dir>/main.rs is', async t => {
  const withExtra = async (version, files, extraTestTables) => {
    const fixture = await makeRust011ArchiveFixture(t, { version, extraTestTables })
    for (const [path, body] of Object.entries(files)) {
      await mkdir(join(fixture.crateRoot, path, '..'), { recursive: true })
      await writeFile(join(fixture.crateRoot, path), body)
    }
    await fixture.writeArchive()
    return fixture
  }
  const helper = await withExtra('0.12.0', { 'tests/support/extra.rs': '// helper\n' })
  await currentArchiveEvidence(helper, '0.12.0')
  const multiFile = await withExtra('0.12.0', { 'tests/extra_dir/main.rs': 'fn main() {}\n' }, ['[[test]]\nname = "extra_dir"\npath = "tests/extra_dir/main.rs"\n'])
  await currentArchiveEvidence(multiFile, '0.12.0')
  const unlisted = await withExtra('0.12.0', { 'tests/extra_dir/main.rs': 'fn main() {}\n' })
  await assert.rejects(() => currentArchiveEvidence(unlisted, '0.12.0'), /Rust original\/normalized test target mismatch/)
})

test('the published 0.12.0 profile still requires raw archive bytes after the current version moves on', () => {
  assert.notEqual(CURRENT_RUST_VERSION, '0.12.0')
  assert.throws(() => verifyArchiveContents({
    fileList: 'erpc-sdk-0.12.0/Cargo.toml',
    manifest: '[package]\nname = "erpc-sdk"\nversion = "0.12.0"\n',
    vcsInfo: JSON.stringify({ git: { sha1: 'c'.repeat(40) }, path_in_vcs: 'packages/rust' }),
    expectedVersion: '0.12.0',
    expectedCommit: 'c'.repeat(40),
  }), /requires raw archive bytes/)
})

test('a published-profile archive rejects the current manifest and notice', async t => {
  for (const [label, member, mutate, expected] of [
    ['current Prost pin', 'Cargo.toml', text => text.replaceAll('=0.14.4', '=0.14.6'), /Prost version is not exact/],
    ['current notice', 'THIRD_PARTY_NOTICES.md', () => readTreeFile('packages/rust/THIRD_PARTY_NOTICES.md'), /hash mismatch for THIRD_PARTY_NOTICES\.md/],
  ]) {
    const fixture = await makeRust011ArchiveFixture(t)
    const path = join(fixture.crateRoot, member)
    await writeFile(path, await mutate(await readFile(path, 'utf8')))
    await fixture.writeArchive()
    await assert.rejects(() => currentArchiveEvidence(fixture, '0.12.0'), expected, label)
  }
})

test('a current-profile archive rejects an older manifest and any other notice', async t => {
  for (const [label, member, mutate, expected] of [
    ['published Prost pin', 'Cargo.toml', text => text.replaceAll('=0.14.6', '=0.14.4'), /Prost version is not exact/],
    ['0.12.0 notice', 'THIRD_PARTY_NOTICES.md', () => readTreeFile('scripts/tests/fixtures/erpc-sdk-0.12.0.THIRD_PARTY_NOTICES.md'), /hash mismatch for THIRD_PARTY_NOTICES\.md/],
    ['0.14.0 notice', 'THIRD_PARTY_NOTICES.md', () => readTreeFile('scripts/tests/fixtures/erpc-sdk-0.14.0.THIRD_PARTY_NOTICES.md'), /hash mismatch for THIRD_PARTY_NOTICES\.md/],
  ]) {
    const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
    const path = join(fixture.crateRoot, member)
    await writeFile(path, await mutate(await readFile(path, 'utf8')))
    await fixture.writeArchive()
    await assert.rejects(() => currentArchiveEvidence(fixture), expected, label)
  }
})

test('a current-profile archive without a swqos member is rejected as missing', async t => {
  const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
  await rm(join(fixture.crateRoot, 'src', 'swqos', 'client.rs'))
  await fixture.writeArchive()
  await assert.rejects(() => currentArchiveEvidence(fixture), new RegExp(`archive is missing erpc-sdk-${CURRENT_RUST_VERSION}/src/swqos/client\\.rs`))
})

test('a current-profile archive without the tip recipients module is rejected as missing', async t => {
  const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
  await rm(join(fixture.crateRoot, 'src', 'swqos', 'tip.rs'))
  await fixture.writeArchive()
  await assert.rejects(() => currentArchiveEvidence(fixture), new RegExp(`archive is missing erpc-sdk-${CURRENT_RUST_VERSION}/src/swqos/tip\\.rs`))
})

test('Rust source verification binds the cert.rs hash and the swqos files', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-rust-source-swqos-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'packages'), { recursive: true })
  await cp(new URL('../packages/rust/', import.meta.url), join(directory, 'packages/rust'), { recursive: true })
  await cp(new URL('../Cargo.lock', import.meta.url), join(directory, 'Cargo.lock'))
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

test('the exported archive operation requires raw bytes for the current profile', () => {
  assert.throws(() => verifyArchiveContents({
    fileList: `erpc-sdk-${CURRENT_RUST_VERSION}/Cargo.toml`,
    manifest: '[package]\nname = "erpc-sdk"\nversion = "0.11.0"\n',
    vcsInfo: JSON.stringify({ git: { sha1: 'c'.repeat(40) }, path_in_vcs: 'packages/rust' }),
    expectedVersion: CURRENT_RUST_VERSION,
    expectedCommit: 'c'.repeat(40),
  }), /raw archive bytes/)
})

test('workflow archive selection executes the exact CLI guard with real files', async t => {
  const archiveDirectory = await mkdtemp(join(tmpdir(), 'erpc-sdk-archive-selection-'))
  t.after(() => rm(archiveDirectory, { recursive: true, force: true }))
  const selectFromWorkflow = () => execFileAsync(
    process.execPath,
    [verifierPath.pathname, '--select-archive'],
    {
      env: {
        ...process.env,
        ARCHIVE_DIR: archiveDirectory,
        EXPECTED_VERSION: '0.10.0',
      },
    },
  )

  await writeFile(join(archiveDirectory, 'erpc-sdk-0.10.0.crate'), 'crate')
  const valid = await selectFromWorkflow()
  assert.equal(valid.stdout.trim(), join(archiveDirectory, 'erpc-sdk-0.10.0.crate'))

  await rm(join(archiveDirectory, 'erpc-sdk-0.10.0.crate'))
  await writeFile(join(archiveDirectory, 'erpc-sdk-0.9.0.crate'), 'wrong version')
  await assert.rejects(selectFromWorkflow, /found 0/)

  await writeFile(join(archiveDirectory, 'erpc_sdk-0.10.0.crate'), 'crate')
  await writeFile(join(archiveDirectory, 'erpc-sdk-0.10.0.crate'), 'crate')
  await assert.rejects(selectFromWorkflow, /found 2/)
})

test('every internal verifier mode rejects extra, duplicate, and conflicting CLI arguments', async () => {
  const workflowEnvironment = {
    REPOSITORY: 'elsoul/erpc-sdk',
    REPOSITORY_ID: '1429568627',
    EVENT_NAME: 'workflow_dispatch',
    EVENT_REF: 'refs/heads/main',
    EVENT_SHA: sha,
    EXPECTED_COMMIT: sha,
    CHECKOUT_HEAD: sha,
    EXPECTED_VERSION: '0.10.0',
    PUBLISH: 'false',
    APPROVED_SHA256: '',
  }
  const registryEnvironment = {
    REGISTRY_STATUS: '200',
    REGISTRY_RESPONSE_FILE: '/dev/null',
    EXPECTED_VERSION: '0.10.0',
    APPROVED_SHA256: hash,
  }
  const archiveEnvironment = {
    ARCHIVE_LIST_FILE: '/dev/null',
    MANIFEST_FILE: '/dev/null',
    VCS_INFO_FILE: '/dev/null',
    EXPECTED_VERSION: '0.10.0',
    EXPECTED_COMMIT: sha,
  }
  const selectEnvironment = {
    ARCHIVE_DIR: '/tmp/erpc-sdk-no-such-archive-directory',
    EXPECTED_VERSION: '0.10.0',
  }
  const npmModeEnvironment = { RELEASE_SET_NPM_OUTPUT_FILE: '/tmp/erpc-sdk-npm-mode-test.json', RELEASE_SET_NPM_WORK_DIR: '/tmp/erpc-sdk-npm-mode-test-work' }
  await mkdir(npmModeEnvironment.RELEASE_SET_NPM_WORK_DIR, { recursive: true })
  const pypiModeEnvironment = { RELEASE_SET_PYPI_OUTPUT_FILE: '/tmp/erpc-sdk-pypi-mode-test.json', RELEASE_SET_PYPI_WORK_DIR: '/tmp/erpc-sdk-pypi-mode-test-work' }
  await mkdir(pypiModeEnvironment.RELEASE_SET_PYPI_WORK_DIR, { recursive: true })
  const rubyGemsModeEnvironment = { RELEASE_SET_RUBYGEMS_OUTPUT_FILE: '/tmp/erpc-sdk-rubygems-mode-test.json', RELEASE_SET_RUBYGEMS_WORK_DIR: '/tmp/erpc-sdk-rubygems-mode-test-work' }
  await mkdir(rubyGemsModeEnvironment.RELEASE_SET_RUBYGEMS_WORK_DIR, { recursive: true })
  const rustModeEnvironment = { RELEASE_SET_RUST_OUTPUT_FILE: '/tmp/erpc-sdk-rust-mode-test.json', RELEASE_SET_RUST_WORK_DIR: '/tmp/erpc-sdk-rust-mode-test-work' }
  await mkdir(rustModeEnvironment.RELEASE_SET_RUST_WORK_DIR, { recursive: true })
  const goModeEnvironment = { RELEASE_SET_GO_OUTPUT_FILE: '/tmp/erpc-sdk-go-mode-test.json', RELEASE_SET_GO_WORK_DIR: '/tmp/erpc-sdk-go-mode-test-work' }
  await mkdir(goModeEnvironment.RELEASE_SET_GO_WORK_DIR, { recursive: true })
  const githubModeEnvironment = { RELEASE_SET_GITHUB_OUTPUT_FILE: '/tmp/erpc-sdk-github-mode-test.json', RELEASE_SET_GITHUB_WORK_DIR: '/tmp/erpc-sdk-github-mode-test-work' }
  await mkdir(githubModeEnvironment.RELEASE_SET_GITHUB_WORK_DIR, { recursive: true })
  const cases = [
    [['--workflow-guard', '--unknown'], workflowEnvironment],
    [['--workflow-guard', '--scope', 'all'], workflowEnvironment],
    [['--workflow-guard', '--workflow-guard'], workflowEnvironment],
    [['--registry-check', '--unknown'], registryEnvironment],
    [['--registry-check', '--registry-check'], registryEnvironment],
    [['--archive-check', '--scope', 'rust'], archiveEnvironment],
    [['--archive-check', '--archive-check'], archiveEnvironment],
    [['--select-archive', '--scope', 'rust'], selectEnvironment],
    [['--select-archive', '--select-archive'], selectEnvironment],
    [['--foundation-describe-artifacts', '--unknown'], {}],
    [['--foundation-go-inventory', '--foundation-go-inventory'], {}],
    [['--foundation-plan', '--scope', 'all'], {}],
    [['--foundation-ci-select', '--unknown'], {}],
    [['--foundation-ci-proof', '--unknown'], {}],
    [['--foundation-preparation', '--unknown'], {}],
    [['--foundation-verify', '--foundation-verify'], {}],
    [['--foundation-proof-verify', '--unknown'], {}],
    [['--foundation-registry', '--unknown'], {}],
    [['--foundation-pypi-proof', '--unknown'], {}],
    [['--release-set-ci-select', '--unknown'], {}],
    [['--release-set-ci-proof', '--unknown'], {}],
    [['--release-set-preflight', '--unknown'], {}],
    [['--release-set-prepare-guard', '--unknown'], {}],
    [['--release-set-npm-observe', '--unknown'], npmModeEnvironment],
    [['--release-set-npm-observe', '--release-set-npm-observe'], npmModeEnvironment],
    [['--release-set-pypi-observe', '--unknown'], pypiModeEnvironment],
    [['--release-set-pypi-observe', '--release-set-pypi-observe'], pypiModeEnvironment],
    [['--release-set-rubygems-observe', '--unknown'], rubyGemsModeEnvironment],
    [['--release-set-rubygems-observe', '--release-set-rubygems-observe'], rubyGemsModeEnvironment],
    [['--release-set-rust-observe', '--unknown'], rustModeEnvironment],
    [['--release-set-rust-observe', '--release-set-rust-observe'], rustModeEnvironment],
    [['--release-set-go-observe', '--unknown'], goModeEnvironment],
    [['--release-set-go-observe', '--release-set-go-observe'], goModeEnvironment],
    [['--release-set-github-observe', '--unknown'], githubModeEnvironment],
    [['--release-set-github-observe', '--release-set-github-observe'], githubModeEnvironment],
  ]
  for (const [arguments_, environment] of cases) {
    await assert.rejects(
      runVerifierCli(arguments_, environment),
      /accepts exactly one mode argument/,
    )
  }
})

test('extracted workflow Python/npm/tag blocks execute their corrected guards offline', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const pythonBuildBlock = extractWorkflowRunBlock(workflow, 'Validate and build exact Python distributions')
  assert.doesNotMatch(pythonBuildBlock, /--no-deps/)
  assert.match(pythonBuildBlock, /pip install --disable-pip-version-check "\$WHEEL_FILE"/)
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-workflow-blocks-'))
  t.after(() => rm(directory, { recursive: true, force: true }))

  const bundle = join(directory, 'bundle')
  const stage = join(directory, 'stage')
  await import('node:fs/promises').then(({ mkdir }) => Promise.all([mkdir(bundle), mkdir(stage)]))
  const wheel = 'erpc_sdk-0.9.1-py3-none-any.whl'
  const sdist = 'erpc_sdk-0.9.1.tar.gz'
  const wheelBytes = 'wheel-approved'
  const sdistBytes = 'sdist-approved'
  await writeFile(join(bundle, wheel), wheelBytes)
  await writeFile(join(bundle, sdist), sdistBytes)
  await writeFile(join(bundle, 'foundation-plan.json'), JSON.stringify({ artifacts: [
    { kind: 'pypi-wheel', filename: wheel, sha256: sha256Hex(wheelBytes) },
    { kind: 'pypi-sdist', filename: sdist, sha256: sha256Hex(sdistBytes) },
  ] }))
  const pypiResponse = join(directory, 'pypi.json')
  await writeFile(pypiResponse, JSON.stringify({ urls: [{ filename: wheel, packagetype: 'bdist_wheel', yanked: false, digests: { sha256: sha256Hex(wheelBytes) } }] }))
  const output = join(directory, 'github-output')
  await writeFile(output, '')
  const pypiCode = extractWorkflowHeredoc(workflow, 'python - "$STATUS" "$RESPONSE_FILE" "$BUNDLE_DIR" "$STAGE_DIR" "$EXPECTED_ARTIFACTS" "$STATE" <<\'PY\'', 'PY')
  const pypiCodePath = join(directory, 'pypi-stage.py')
  await writeFile(pypiCodePath, pypiCode)
  await execFileAsync('python3', [pypiCodePath, '200', pypiResponse, bundle, stage, JSON.stringify([wheel, sdist]), 'partial'], { env: { ...process.env, GITHUB_OUTPUT: output } })
  assert.equal((await readFile(join(stage, sdist), 'utf8')), sdistBytes)
  await assert.rejects(() => readFile(join(stage, wheel), 'utf8'))
  assert.match(await readFile(output, 'utf8'), /missing=true/)

  const npmArchive = join(directory, 'npm.tgz')
  const npmBytes = Buffer.from('npm-approved')
  await writeFile(npmArchive, npmBytes)
  const npmResponse = join(directory, 'npm.json')
  const npmIntegrity = `sha512-${(await import('node:crypto')).createHash('sha512').update(npmBytes).digest('base64')}`
  await writeFile(npmResponse, JSON.stringify({ name: '@elsoul/erpc-sdk', version: '0.9.1', dist: { integrity: npmIntegrity, tarball: 'https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-0.9.1.tgz' } }))
  const npmCodePath = join(directory, 'npm-check.mjs')
  const npmCode = extractWorkflowHeredoc(workflow, 'node --input-type=module - "$RESPONSE_FILE" "$RUNNER_TEMP/npm-published.tgz" "$EXPECTED_VERSION" <<\'NODE\'', 'NODE')
  await writeFile(npmCodePath, npmCode)
  await execFileAsync(process.execPath, [npmCodePath, npmResponse, npmArchive, '0.9.1'])

  const npmUrlCode = extractWorkflowHeredoc(workflow, 'NPM_TARBALL_URL="$(node --input-type=module - "$RESPONSE_FILE" "$EXPECTED_VERSION" <<\'NODE\'', 'NODE')
  const npmUrlCodePath = join(directory, 'npm-url-check.mjs')
  await writeFile(npmUrlCodePath, npmUrlCode)
  const npmUrlResult = await execFileAsync(process.execPath, [npmUrlCodePath, npmResponse, '0.9.1'])
  assert.equal(npmUrlResult.stdout, 'https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-0.9.1.tgz')

  const npmPublishStub = join(directory, 'npm')
  const npmPublishLog = join(directory, 'npm-publish-argv.json')
  const forbiddenCommandFile = join(directory, 'command-substitution-ran')
  await writeFile(npmPublishStub, `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync(process.env.NPM_PUBLISH_LOG, JSON.stringify(process.argv.slice(2)))
`)
  await chmod(npmPublishStub, 0o755)
  const npmPublishBlock = extractWorkflowRunBlock(workflow, 'Publish exact npm tarball with OIDC')
  await execFileAsync('bash', ['-c', `set -euo pipefail\n${npmPublishBlock}`], {
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      NPM_CONFIG_USERCONFIG: join(directory, 'empty-npmrc'),
      NPM_FILE: `$(touch ${forbiddenCommandFile})`,
      NPM_PUBLISH_LOG: npmPublishLog,
      RUNNER_TEMP: directory,
    },
  })
  assert.equal(JSON.parse(await readFile(npmPublishLog, 'utf8'))[2], `--registry=https://registry.npmjs.org/`)
  await assert.rejects(() => readFile(forbiddenCommandFile), { code: 'ENOENT' })

  const ghPath = join(directory, 'gh')
  const ghLog = join(directory, 'gh-argv.jsonl')
  await writeFile(ghLog, '')
  await writeFile(ghPath, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(args) + '\\n')
if (args.includes('--method') && args[args.indexOf('--method') + 1] === 'POST') { process.stdout.write(JSON.stringify({ ref: 'refs/tags/example', object: { sha: process.env.EXPECTED_COMMIT } })); process.exit(0) }
if (args.includes('--jq')) { process.stdout.write(process.env.EXPECTED_COMMIT); process.exit(0) }
process.stderr.write('HTTP 404')
process.exit(1)
`)
  await chmod(ghPath, 0o755)
  const curlPath = join(directory, 'curl')
  const curlCount = join(directory, 'curl-count')
  await writeFile(curlCount, '0')
  await writeFile(curlPath, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const count = Number(fs.readFileSync(process.env.CURL_COUNT, 'utf8')) + 1
fs.writeFileSync(process.env.CURL_COUNT, String(count))
const outputIndex = args.indexOf('--output')
const status = count <= 2 ? 404 : 200
if (outputIndex >= 0) fs.writeFileSync(args[outputIndex + 1], status === 200 ? JSON.stringify({ object: { sha: process.env.EXPECTED_COMMIT } }) : '')
const writeOutIndex = args.indexOf('--write-out')
if (writeOutIndex >= 0) process.stdout.write(String(status))
`)
  await chmod(curlPath, 0o755)
  const tagBlock = extractWorkflowRunBlock(workflow, 'Create or verify only the two approved refs')
  await execFileAsync('bash', ['-c', `set -euo pipefail\n${tagBlock}`], { env: { ...process.env, PATH: `${directory}:${process.env.PATH ?? ''}`, RELEASE_USER_AGENT, GH_LOG: ghLog, CURL_COUNT: curlCount, EXPECTED_COMMIT: sha, REPOSITORY: 'elsoul/erpc-sdk', RUNNER_TEMP: directory, GH_TOKEN: 'offline-test-token' } })
  const ghCalls = (await readFile(ghLog, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.ok(ghCalls.some(arguments_ => arguments_.includes('--method') && arguments_.includes('POST')))
  assert.doesNotMatch(tagBlock, /git push/)

  const conflictDirectory = join(directory, 'tag-conflict')
  await import('node:fs/promises').then(({ mkdir }) => mkdir(conflictDirectory))
  const conflictCurl = join(conflictDirectory, 'curl')
  const conflictLog = join(conflictDirectory, 'curl-count')
  const conflictGhLog = join(conflictDirectory, 'gh-log')
  await writeFile(conflictLog, '0')
  await writeFile(conflictGhLog, '')
  await writeFile(conflictCurl, `#!/usr/bin/env node
const fs = require('node:fs')
const count = Number(fs.readFileSync(process.env.CURL_COUNT, 'utf8')) + 1
fs.writeFileSync(process.env.CURL_COUNT, String(count))
const args = process.argv.slice(2)
const outputIndex = args.indexOf('--output')
const status = count === 1 ? 404 : 200
if (outputIndex >= 0) fs.writeFileSync(args[outputIndex + 1], status === 200 ? JSON.stringify({ object: { sha: 'c'.repeat(40) } }) : '')
const writeOutIndex = args.indexOf('--write-out')
if (writeOutIndex >= 0) process.stdout.write(String(status))
`)
  await chmod(conflictCurl, 0o755)
  const conflictGh = join(conflictDirectory, 'gh')
  await writeFile(conflictGh, `#!/usr/bin/env node
const fs = require('node:fs')
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(process.argv.slice(2)) + '\\n')
process.exit(99)
`)
  await chmod(conflictGh, 0o755)
  await assert.rejects(
    execFileAsync('bash', ['-c', `set -euo pipefail\n${tagBlock}`], {
      env: {
        ...process.env,
        PATH: `${conflictDirectory}:${process.env.PATH ?? ''}`,
        RELEASE_USER_AGENT,
        GH_LOG: conflictGhLog,
        CURL_COUNT: conflictLog,
        EXPECTED_COMMIT: sha,
        REPOSITORY: 'elsoul/erpc-sdk',
        RUNNER_TEMP: conflictDirectory,
        GH_TOKEN: 'offline-test-token',
      },
    }),
  )
  assert.equal((await readFile(conflictGhLog, 'utf8')).trim(), '')

  const releaseBlock = extractWorkflowRunBlock(workflow, 'Reconcile existing Release or create a draft')
  const releasePlan = join(directory, 'release-plan.json')
  const releaseBody = join(directory, 'release-body.md')
  await writeFile(releasePlan, JSON.stringify({ githubRelease: { body: 'APPROVED\n', bodySha256: sha256Hex('APPROVED\n') } }))
  await writeFile(releaseBody, 'UNAPPROVED\n')
  const forbiddenWrite = join(directory, 'forbidden-write')
  await writeFile(forbiddenWrite, '#!/bin/sh\nexit 99\n')
  await chmod(forbiddenWrite, 0o755)
  await assert.rejects(
    execFileAsync('bash', ['-c', `set -euo pipefail\n${releaseBlock}`], {
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH ?? ''}`,
        RELEASE_USER_AGENT,
        GH_TOKEN: 'offline-test-token',
        REPOSITORY: 'elsoul/erpc-sdk',
        TAG: 'non-rust-v0.9.1',
        EXPECTED_COMMIT: sha,
        RELEASE_TITLE: FOUNDATION_RELEASE_TITLE,
        BODY_FILE: releaseBody,
        PLAN_FILE: releasePlan,
        RUNNER_TEMP: directory,
      },
    }),
    /Release body is not the approved plan body/,
  )
  const releaseNetworkBin = join(directory, 'release-network-bin')
  await import('node:fs/promises').then(({ mkdir }) => mkdir(releaseNetworkBin))
  await writeFile(join(releaseNetworkBin, 'curl'), `#!/bin/sh
out=''
for arg in "$@"; do
  if [ "$previous" = --output ]; then out="$arg"; fi
  previous="$arg"
done
printf '%s\n' '{"message":"backend says 404 in a HTTP 500 response"}' > "$out"
printf '%s' 500
`)
  await writeFile(join(releaseNetworkBin, 'gh'), '#!/bin/sh\nexit 99\n')
  await chmod(join(releaseNetworkBin, 'curl'), 0o755)
  await chmod(join(releaseNetworkBin, 'gh'), 0o755)
  await writeFile(releaseBody, 'APPROVED\n')
  await assert.rejects(
    execFileAsync('bash', ['-c', `set -euo pipefail\n${releaseBlock}`], {
      env: {
        ...process.env,
        PATH: `${releaseNetworkBin}:${process.env.PATH ?? ''}`,
        RELEASE_USER_AGENT,
        GH_TOKEN: 'offline-test-token',
        REPOSITORY: 'elsoul/erpc-sdk',
        TAG: 'non-rust-v0.9.1',
        EXPECTED_COMMIT: sha,
        RELEASE_TITLE: FOUNDATION_RELEASE_TITLE,
        BODY_FILE: releaseBody,
        PLAN_FILE: releasePlan,
        RUNNER_TEMP: directory,
      },
    }),
    /HTTP 500/,
  )

  const assetBlock = extractWorkflowRunBlock(workflow, 'Reconcile Release assets without overwrite')
  assert.match(assetBlock, /proofReceiptsArtifactId/)
  assert.match(assetBlock, /actions\/artifacts\/\$snapshot_receipts_artifact\/zip/)
  assert.match(assetBlock, /preflight_dir/)
  assert.ok(assetBlock.indexOf('preflight_dir=') < assetBlock.indexOf('missing=()'))
  const assetDirectory = join(directory, 'assets')
  const assetDownloadDirectory = join(directory, 'asset-downloads')
  const assetBin = join(directory, 'asset-bin')
  await import('node:fs/promises').then(({ mkdir }) => Promise.all([mkdir(assetDirectory), mkdir(assetDownloadDirectory), mkdir(assetBin)]))
  await writeFile(join(assetDirectory, 'approved.txt'), 'approved bytes')
  const assetGh = join(assetBin, 'gh')
  const assetLog = join(directory, 'gh-assets-log')
  await writeFile(assetLog, '')
  await writeFile(assetGh, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.ASSET_GH_LOG, JSON.stringify(args) + '\\n')
if (args[0] === 'api' && args.includes('--jq')) { process.stdout.write('1'); process.exit(0) }
if (args[0] === 'api') { process.stdout.write(process.env.GH_ASSETS_JSON); process.exit(0) }
if (args[0] === 'release' && args[1] === 'download') {
  const dir = args[args.indexOf('--dir') + 1]
  const name = args[args.indexOf('--pattern') + 1]
  fs.writeFileSync(dir + '/' + name, 'approved bytes')
  process.exit(0)
}
if (args[0] === 'release' && args[1] === 'upload') process.exit(0)
process.exit(99)
`)
  await chmod(assetGh, 0o755)
  const runAssetBlock = (assetsJson) => execFileAsync('bash', ['-c', `set -euo pipefail\n${assetBlock}`], {
    env: { ...process.env, PATH: `${assetBin}:${process.env.PATH ?? ''}`, GH_ASSETS_JSON: assetsJson, ASSET_GH_LOG: assetLog, GH_LOG: assetLog, GH_TOKEN: 'offline-test-token', REPOSITORY: 'elsoul/erpc-sdk', TAG: 'non-rust-v0.9.1', ASSET_DIR: assetDirectory, RUNNER_TEMP: assetDownloadDirectory },
  })
  await runAssetBlock(JSON.stringify([{ name: 'approved.txt' }]))
  const assetCalls = (await readFile(assetLog, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.equal(assetCalls.filter(arguments_ => arguments_[0] === 'release' && arguments_[1] === 'download').length, 2)
  await assert.rejects(runAssetBlock(JSON.stringify([{ name: 'approved.txt' }, { name: 'unexpected.txt' }])), /unexpected existing Release asset/)
  await writeFile(join(assetDirectory, 'missing.txt'), 'missing bytes')
  await writeFile(join(assetDirectory, 'approved.txt'), 'conflicting local bytes')
  await writeFile(assetLog, '')
  await assert.rejects(runAssetBlock(JSON.stringify([{ name: 'approved.txt' }])))
  const conflictCalls = (await readFile(assetLog, 'utf8')).trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  assert.equal(conflictCalls.filter(arguments_ => arguments_[0] === 'release' && arguments_[1] === 'upload').length, 0)
})

test('a publish run that finds its npm version already public reads the original publisher from the audit', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-npm-reuse-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const [auditFile, output, planFile] = ['audit.json', 'publisher.json', 'plan.json'].map(name => join(directory, name))
  await writeFile(planFile, JSON.stringify({ sourceCommit: sha, versions: { nonRustVersion: '1.2.3' } }))
  const payload = Buffer.from(JSON.stringify({ predicate: { runDetails: { metadata: { invocationId: 'https://github.com/elsoul/erpc-sdk/actions/runs/51/attempts/2' } }, buildDefinition: { resolvedDependencies: [{ digest: { gitCommit: sha } }] } } })).toString('base64')
  for (const marker of ['- "$BARRIER_DIR/npm-audit.json" "$BARRIER_DIR/npm-publisher.json" "$PLAN_FILE" <<\'NODE\'', '- "$RUNNER_TEMP/npm-publisher-audit.json" "$PUBLISHER_FILE" "$PLAN_FILE" <<\'NODE\'']) {
    const codeFile = join(directory, 'code.mjs')
    await writeFile(codeFile, extractWorkflowHeredoc(workflow, marker, 'NODE'))
    const publisherFor = async registry => {
      await writeFile(auditFile, JSON.stringify({ invalid: [], missing: [], verified: [{ name: '@elsoul/erpc-sdk', version: '1.2.3', registry, attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payload } } }] }] }))
      await execFileAsync(process.execPath, [codeFile, auditFile, output, planFile])
      return JSON.parse(await readFile(output, 'utf8'))
    }
    // npm prints the registry with a trailing slash.
    const publisher = await publisherFor('https://registry.npmjs.org/')
    assert.deepEqual([publisher.publisherRunId, publisher.publisherAttempt, publisher.sourceCommit], ['51', '2', sha])
    await assert.rejects(publisherFor('https://registry.npmjs.org.evil/'), /attestation is not unique/)
  }
})

test('actual npm Fulcio claim decoder accepts legacy raw issuer OIDs and rejects issuer/source mismatches', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const pythonCode = extractWorkflowHeredoc(workflow, 'python - "$RUNNER_TEMP/npm-audit.json" "$RUNNER_TEMP/npm-certificate-claims.json" <<\'PY\'', 'PY')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-npm-cert-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pythonPath = join(directory, 'claims.py')
  await writeFile(pythonPath, pythonCode)
  let python = 'python3'
  try {
    await execFileAsync(python, ['-c', 'import cryptography'])
  } catch {
    const venv = join(directory, 'venv')
    await execFileAsync('python3', ['-m', 'venv', venv])
    python = join(venv, 'bin', 'python')
    await execFileAsync(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'pypi-attestations==0.0.30'])
  }
  const makeCertificate = async (issuer, source) => {
    const config = join(directory, `cert-${issuer.includes('evil') ? 'wrong-issuer' : source === sha ? 'valid' : 'wrong-source'}.cnf`)
    const key = `${config}.key`
    const cert = `${config}.der`
    const rawIssuer = Buffer.from(issuer).toString('hex')
    await writeFile(config, `[req]\nprompt = no\ndistinguished_name = dn\nx509_extensions = claims\n[dn]\nCN = Fulcio fixture\n[claims]\n1.3.6.1.4.1.57264.1.1 = DER:${rawIssuer}\n1.3.6.1.4.1.57264.1.9 = ASN1:UTF8String:https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main\n1.3.6.1.4.1.57264.1.10 = ASN1:UTF8String:${source}\n1.3.6.1.4.1.57264.1.12 = ASN1:UTF8String:https://github.com/elsoul/erpc-sdk\n1.3.6.1.4.1.57264.1.13 = ASN1:UTF8String:${source}\n1.3.6.1.4.1.57264.1.14 = ASN1:UTF8String:refs/heads/main\n1.3.6.1.4.1.57264.1.15 = ASN1:UTF8String:1429568627\n1.3.6.1.4.1.57264.1.18 = ASN1:UTF8String:https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main\n1.3.6.1.4.1.57264.1.19 = ASN1:UTF8String:${source}\n1.3.6.1.4.1.57264.1.20 = ASN1:UTF8String:workflow_dispatch\n`)
    await execFileAsync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-outform', 'DER', '-days', '1', '-config', config], { maxBuffer: 1024 * 1024 })
    return (await readFile(cert)).toString('base64')
  }
  const auditFile = join(directory, 'npm-audit.json')
  const claimsFile = join(directory, 'claims.json')
  const run = async (certificate, registry = 'https://registry.npmjs.org/') => {
    await writeFile(auditFile, JSON.stringify({ invalid: [], missing: [], verified: [{ name: '@elsoul/erpc-sdk', version: FOUNDATION_VERSION, registry, attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { verificationMaterial: { certificate: { rawBytes: certificate } } } }] }] }))
    return execFileAsync(python, [pythonPath, auditFile, claimsFile], { env: { ...process.env, EXPECTED_VERSION: FOUNDATION_VERSION, FOUNDATION_SOURCE_SHA: sha, EXPECTED_REPOSITORY_ID: '1429568627' } })
  }
  const validCertificate = await makeCertificate('https://token.actions.githubusercontent.com', sha)
  await run(validCertificate)
  await assert.rejects(run(validCertificate, 'https://registry.npmjs.org.evil/'))
  await assert.rejects(run(await makeCertificate('https://evil.invalid', sha)))
  await assert.rejects(run(await makeCertificate('https://token.actions.githubusercontent.com', 'c'.repeat(40))))
})

test('actual bounded CI proof step parses and fails closed on stale, pending, duplicate, and truncated evidence', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Verify bounded CI proof for this immutable release')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-ci-proof-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const blockFile = join(directory, 'ci-proof.sh')
  await writeFile(blockFile, block)
  await execFileAsync('bash', ['-n', blockFile])
  const gh = join(directory, 'gh')
  await writeFile(gh, `#!/usr/bin/env node
const args = process.argv.slice(2)
const endpoint = args[1] || ''
const sha = process.env.FOUNDATION_SOURCE_SHA
const workflow = { id: 77, path: '.github/workflows/ci.yml', url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/workflows/77' }
const oldRun = { id: 100, run_attempt: 1, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-10-22T00:00:00Z' }
const latestRun = { id: 101, run_attempt: 1, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: process.env.CI_CASE === 'pending' ? 'in_progress' : 'completed', conclusion: process.env.CI_CASE === 'pending' ? null : 'success', created_at: '2026-10-22T00:01:00Z' }
if (endpoint.endsWith('/actions/workflows/ci.yml')) process.stdout.write(JSON.stringify(workflow))
else if (endpoint.includes('/actions/workflows/77/runs')) process.stdout.write(JSON.stringify(process.env.CI_CASE === 'truncated' ? { total_count: 101, workflow_runs: [latestRun] } : process.env.CI_CASE === 'short' ? { total_count: 2, workflow_runs: [latestRun] } : process.env.CI_CASE === 'duplicate-run' ? { total_count: 2, workflow_runs: [latestRun, { ...latestRun, status: 'completed', conclusion: 'failure' }] } : { total_count: 2, workflow_runs: [oldRun, latestRun] }))
else if (endpoint.includes('/attempts/1/jobs')) {
  const job = { id: 200, name: 'required-ci', status: 'completed', conclusion: process.env.CI_CASE === 'job-failure' ? 'failure' : 'success', run_id: 101, run_attempt: 1, head_sha: sha, repository_id: 1429568627 }
  process.stdout.write(JSON.stringify({ total_count: process.env.CI_CASE === 'duplicate' ? 2 : 1, jobs: process.env.CI_CASE === 'duplicate' ? [job, { ...job, id: 201 }] : [job] }))
} else if (endpoint.endsWith('/actions/runs/101')) process.stdout.write(JSON.stringify(latestRun))
else process.exit(97)
`)
  await chmod(gh, 0o755)
  const runCase = (caseName = 'success') => execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], {
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      GH_TOKEN: 'offline-token',
      EXPECTED_REPOSITORY: 'elsoul/erpc-sdk',
      FOUNDATION_SOURCE_SHA: sha,
      CI_WORKFLOW_FILE: join(directory, 'workflow.json'),
      CI_RUNS_FILE: join(directory, 'runs.json'),
      CI_SELECTION_FILE: join(directory, 'selection.json'),
      CI_RECHECK_FILE: join(directory, 'recheck.json'),
      CI_JOBS_FILE: join(directory, 'jobs.json'),
      CI_EVIDENCE_FILE: join(directory, 'evidence.json'),
      CI_CASE: caseName,
    },
  })
  await runCase()
  assert.equal(JSON.parse(await readFile(join(directory, 'evidence.json'), 'utf8')).requiredJobName, 'required-ci')
  for (const caseName of ['pending', 'duplicate', 'job-failure', 'truncated', 'short', 'duplicate-run']) await assert.rejects(runCase(caseName))
})

test('actual Go proof block rejects wrong module, origin, subdirectory, sums, and zip members', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Verify Go proxy, checksum, origin, and exact module members')
  assert.match(block, /GOMODCACHE=\"\$RUNNER_TEMP\/go-mod-cache\"/)
  assert.match(block, /GOPROXY=direct GOSUMDB=\"\$GOSUMDB\"/)
  assert.doesNotMatch(block, /GOSUMDB=off/)
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-go-proof-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const bundle = join(directory, 'sdk-foundation-bundle')
  await mkdir(bundle)
  const module = 'github.com/elsoul/erpc-sdk/packages/go'
  const version = 'v0.9.1'
  const commit = sha
  const sourceFiles = {
    'go.mod': `module ${module}\n\ngo 1.22\n`,
    'LICENSE': 'MIT\n',
    'rpc.go': 'package erpc\n',
  }
  const inventoryFiles = Object.entries(sourceFiles).map(([path, contents]) => ({ path, sha256: sha256Hex(contents) }))
  const inventory = { files: inventoryFiles, inventorySha256: sha256Hex(canonicalJson(inventoryFiles)) }
  await writeFile(join(bundle, 'go-inventory.json'), JSON.stringify(inventory))
  const zipPath = join(directory, 'module.zip')
  const zipScript = `import sys, zipfile\nzip_path, prefix = sys.argv[1:]\nfiles = {'go.mod': ${JSON.stringify(sourceFiles['go.mod'])}, 'LICENSE': ${JSON.stringify(sourceFiles.LICENSE)}, 'rpc.go': ${JSON.stringify(sourceFiles['rpc.go'])}}\nwith zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as archive:\n    for name, contents in files.items(): archive.writestr(prefix + name, contents)`
  await execFileAsync('python3', ['-c', zipScript, zipPath, `${module}@${version}/`])
  const infoPath = join(directory, 'module.info')
  const goModPath = join(directory, 'module.mod')
  const moduleDirectory = join(directory, 'module-dir')
  await mkdir(moduleDirectory)
  await writeFile(infoPath, '{}')
  await writeFile(goModPath, sourceFiles['go.mod'])
  const goSum = `h1-${Buffer.from('a'.repeat(32)).toString('base64')}`.replace('-', ':')
  const result = {
    Path: module,
    Version: version,
    Info: infoPath,
    GoMod: goModPath,
    Zip: zipPath,
    Dir: moduleDirectory,
    Sum: goSum,
    GoModSum: goSum,
    Origin: { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: commit, Ref: 'refs/tags/packages/go/v0.9.1', Subdir: 'packages/go' },
    Reuse: false,
  }
  const goStub = join(directory, 'go')
  await writeFile(goStub, `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'mod' && args[1] === 'download') process.stdout.write(process.env.GO_RESULT)
else if (args[0] === 'run') process.exit(0)
else process.exit(98)
`)
  await chmod(goStub, 0o755)
  const gitStub = join(directory, 'git')
  await writeFile(gitStub, `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'fetch') process.exit(0)
if (args[0] === 'rev-parse' && args[1] === 'FETCH_HEAD') process.stdout.write(process.env.EXPECTED_COMMIT + '\\n')
else process.exit(98)
`)
  await chmod(gitStub, 0o755)
  const pythonStub = join(directory, 'python')
  await writeFile(pythonStub, '#!/bin/sh\nexec python3 "$@"\n')
  await chmod(pythonStub, 0o755)
  const runBlock = (receipt = result) => execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], {
    cwd: directory,
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      RUNNER_TEMP: directory,
      GOPROXY: 'https://proxy.golang.org',
      GOSUMDB: 'sum.golang.org',
      MODULE: module,
      VERSION: version,
      EXPECTED_COMMIT: commit,
      EXPECTED_REPOSITORY: 'elsoul/erpc-sdk',
      FOUNDATION_SOURCE_SHA: commit,
      FOUNDATION_PLAN_SHA256: 'd'.repeat(64),
      FOUNDATION_PREPARED_RUN_ID: '12345',
      FOUNDATION_PREPARED_RUN_ATTEMPT: '2',
      FOUNDATION_PREPARED_ARTIFACT_ID: '45678',
      GITHUB_RUN_ID: '54321',
      GITHUB_RUN_ATTEMPT: '1',
      GO_RESULT: JSON.stringify(receipt),
    },
  })
  await runBlock()
  assert.equal(JSON.parse(await readFile(join(directory, 'go-proof.json'), 'utf8')).originSubdir, 'packages/go')
  for (const receipt of [
    { ...result, Path: 'github.com/example-owner/other/packages/go' },
    { ...result, Version: 'v0.9.0' },
    { ...result, Origin: { ...result.Origin, URL: 'https://example.invalid/other' } },
    { ...result, Origin: { ...result.Origin, Subdir: 'packages/python' } },
    { ...result, Sum: 'h1:not-a-valid-go-checksum' },
  ]) {
    await assert.rejects(runBlock(receipt))
  }
})

test('actual Ruby artifact inspection requires Gem::Package metadata, matching data files, and LICENSE', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-gem-artifact-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const npmRoot = join(directory, 'npm-root')
  const sdistRoot = join(directory, 'sdist-root')
  const gemRoot = join(directory, 'gem-root')
  await mkdir(join(npmRoot, 'package', 'dist'), { recursive: true })
  await mkdir(join(sdistRoot, 'erpc_sdk-0.9.1'), { recursive: true })
  await mkdir(join(gemRoot, 'lib', 'erpc_sdk'), { recursive: true })
  await writeFile(join(npmRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version: FOUNDATION_VERSION }))
  await writeFile(join(npmRoot, 'package', 'LICENSE'), 'MIT\n')
  await writeFile(join(npmRoot, 'package', 'README.md'), '# SDK\n')
  await writeFile(join(npmRoot, 'package', 'dist', 'index.js'), 'export {}\n')
  await writeFile(join(sdistRoot, 'erpc_sdk-0.9.1', 'PKG-INFO'), 'Name: erpc-sdk\nVersion: 0.9.1\n')
  await writeFile(join(sdistRoot, 'erpc_sdk-0.9.1', 'LICENSE'), 'MIT\n')
  await writeFile(join(sdistRoot, 'erpc_sdk-0.9.1', 'erpc_sdk.py'), '__version__ = "0.9.1"\n')
  await writeFile(join(gemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "0.9.1"; end\n')
  await writeFile(join(gemRoot, 'LICENSE'), 'MIT\n')
  await writeFile(join(gemRoot, 'README.md'), '# SDK\n')
  await writeFile(join(gemRoot, 'erpc-sdk.gemspec'), `Gem::Specification.new do |spec|
  spec.name = 'erpc-sdk'
  spec.version = '0.9.1'
  spec.summary = 'test fixture'
  spec.authors = ['fixture']
  spec.files = Dir['lib/**/*.rb'].sort + %w[LICENSE README.md]
  spec.require_paths = ['lib']
  spec.license = 'MIT'
end
`)
  await execFileAsync('tar', ['-czf', join(directory, 'elsoul-erpc-sdk-0.9.1.tgz'), '-C', npmRoot, 'package'])
  await execFileAsync('tar', ['-czf', join(directory, 'erpc_sdk-0.9.1.tar.gz'), '-C', sdistRoot, 'erpc_sdk-0.9.1'])
  const wheelScript = `import sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as archive:\n    archive.writestr('erpc_sdk/__init__.py', '')\n    archive.writestr('erpc_sdk-0.9.1.dist-info/METADATA', 'Name: erpc-sdk\\nVersion: 0.9.1\\n')\n    archive.writestr('erpc_sdk-0.9.1.dist-info/LICENSE', 'MIT\\n')`
  await execFileAsync('python3', ['-c', wheelScript, join(directory, 'erpc_sdk-0.9.1-py3-none-any.whl')])
  await execFileAsync('gem', ['build', 'erpc-sdk.gemspec'], { cwd: gemRoot })
  await cp(join(gemRoot, 'erpc-sdk-0.9.1.gem'), join(directory, 'erpc-sdk-0.9.1.gem'))
  const descriptors = await describeFoundationArtifacts(directory)
  const gemDescriptor = descriptors.find(descriptor => descriptor.kind === 'rubygems')
  assert.equal(gemDescriptor.name, 'erpc-sdk')
  assert.ok(gemDescriptor.files.includes('LICENSE'))

  await symlink('LICENSE', join(npmRoot, 'package', 'link'))
  await rm(join(directory, 'elsoul-erpc-sdk-0.9.1.tgz'))
  await execFileAsync('tar', ['-czf', join(directory, 'elsoul-erpc-sdk-0.9.1.tgz'), '-C', npmRoot, 'package'])
  await assert.rejects(() => describeFoundationArtifacts(directory), /non-regular member/)
  await rm(join(npmRoot, 'package', 'link'))
  await rm(join(directory, 'elsoul-erpc-sdk-0.9.1.tgz'))
  await execFileAsync('tar', ['-czf', join(directory, 'elsoul-erpc-sdk-0.9.1.tgz'), '-C', npmRoot, 'package'])

  const fakeRoot = join(directory, 'fake-gem-root')
  await mkdir(fakeRoot)
  await writeFile(join(fakeRoot, 'LICENSE'), 'MIT\n')
  await rm(join(directory, 'erpc-sdk-0.9.1.gem'))
  await execFileAsync('tar', ['-czf', join(directory, 'erpc-sdk-0.9.1.gem'), '-C', fakeRoot, 'LICENSE'])
  await assert.rejects(() => describeFoundationArtifacts(directory))
})

test('actual foundation Rust reuse block rejects metadata 404 before any reuse proof', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Verify Rust registry/download receipt without OIDC')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-rust-reuse-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const curlStub = join(directory, 'curl')
  await writeFile(curlStub, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const outputIndex = args.indexOf('--output')
const status = Number(process.env.CURL_STATUS)
if (outputIndex >= 0) fs.writeFileSync(args[outputIndex + 1], args.includes('--write-out') ? (process.env.CURL_BODY || '') : 'crate bytes')
if (args.includes('--write-out')) process.stdout.write(String(status))
if (args.includes('--fail') && status >= 400) process.exit(22)
`)
  await chmod(curlStub, 0o755)
  const shaStub = join(directory, 'sha256sum')
  await writeFile(shaStub, `#!/bin/sh
printf '%s  %s\\n' "$EXPECTED_SHA256" "$2"
`)
  await chmod(shaStub, 0o755)
  const registryBody = JSON.stringify({ version: { crate: 'erpc-sdk', num: '0.10.0', checksum: FOUNDATION_RUST_SHA256, yanked: false } })
  const runBlock = (status, body = registryBody) => execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], {
    cwd: new URL('../', import.meta.url).pathname,
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      RELEASE_USER_AGENT,
      EXPECTED_SHA256: FOUNDATION_RUST_SHA256,
      CURL_STATUS: String(status),
      CURL_BODY: body,
      RUNNER_TEMP: directory,
    },
  })
  await assert.rejects(runBlock(404), /Rust reuse registry check stopped in absent state/)
  assert.doesNotMatch(block, /verified:true/)
})

test('actual workflow crates.io curl invocations require the fixed UA and preserve 403/404 states', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release-rust.yml', import.meta.url), 'utf8')
  const invocations = extractWorkflowCurlInvocations(workflow)
  assert.equal(invocations.length, 3)
  const fixtureDirectory = await mkdtemp(join(tmpdir(), 'erpc-sdk-curl-ua-'))
  t.after(() => rm(fixtureDirectory, { recursive: true, force: true }))
  const capturePath = join(fixtureDirectory, 'curl-argv.jsonl')
  const curlPath = join(fixtureDirectory, 'curl')
  const responsePath = join(fixtureDirectory, 'response.json')
  const downloadPath = join(fixtureDirectory, 'download.crate')
  await writeFile(capturePath, '')
  await writeFile(
    curlPath,
    `#!/usr/bin/env node
const { appendFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
appendFileSync(process.env.CURL_CAPTURE, JSON.stringify(args) + '\\n')
const userAgentIndex = args.indexOf('--user-agent')
if (userAgentIndex < 0 || args[userAgentIndex + 1] !== ${JSON.stringify(RELEASE_USER_AGENT)}) {
  process.exit(97)
}
const outputIndex = args.indexOf('--output')
if (outputIndex >= 0) writeFileSync(args[outputIndex + 1], process.env.CURL_BODY ?? '')
const status = Number(process.env.CURL_STATUS ?? '200')
const writeOutIndex = args.indexOf('--write-out')
if (writeOutIndex >= 0 && args[writeOutIndex + 1] === '%{http_code}') {
  process.stdout.write(String(status))
}
if (args.includes('--fail') && status >= 400) process.exit(22)
`,
  )
  await chmod(curlPath, 0o755)
  const responseBody = JSON.stringify({
    version: { crate: 'erpc-sdk', num: '0.10.0', checksum: hash, yanked: false },
  })
  const runCurl = (invocation, status) => execFileAsync(
    'bash',
    [
      '-c',
      `set -euo pipefail\n${invocation}${invocation.startsWith('HTTP_STATUS=') ? '\nprintf \'%s\\n\' "$HTTP_STATUS"' : ''}`,
    ],
    {
      env: {
        ...process.env,
        PATH: `${fixtureDirectory}:${process.env.PATH ?? ''}`,
        CURL_CAPTURE: capturePath,
        CURL_BODY: responseBody,
        CURL_STATUS: String(status),
        EXPECTED_VERSION: '0.10.0',
        RESPONSE_FILE: responsePath,
        DOWNLOAD_PATH: downloadPath,
      },
    },
  )

  const forbidden = await runCurl(invocations[0], 403)
  assert.equal(forbidden.stdout.trim(), '403')
  assert.equal(
    classifyRegistryResponse({
      status: Number(forbidden.stdout.trim()),
      body: '',
      expectedVersion: '0.10.0',
      expectedChecksum: hash,
    }).state,
    'http-error',
  )
  const absent = await runCurl(invocations[0], 404)
  assert.equal(absent.stdout.trim(), '404')
  assert.equal(
    classifyRegistryResponse({
      status: Number(absent.stdout.trim()),
      body: '',
      expectedVersion: '0.10.0',
      expectedChecksum: hash,
    }).state,
    'absent',
  )
  await runCurl(invocations[1], 200)
  await runCurl(invocations[2], 200)
  const capturedArguments = (await readFile(capturePath, 'utf8'))
    .trim()
    .split(/\r?\n/)
    .map(line => JSON.parse(line))
  assert.equal(capturedArguments.length, 4)
  for (const arguments_ of capturedArguments) {
    const userAgentIndex = arguments_.indexOf('--user-agent')
    assert.equal(arguments_[userAgentIndex + 1], RELEASE_USER_AGENT)
  }
  assert.ok(capturedArguments.at(-1).some(argument => argument.endsWith('/download')))
})

test('release-rust workflow is manual, exact-source, OIDC-only, and dry-run isolated', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release-rust.yml', import.meta.url), 'utf8')
  assert.match(workflow, /workflow_dispatch:/)
  assert.doesNotMatch(workflow, /^\s+(schedule|push|pull_request|pull_request_target|workflow_call):/m)
  assert.match(workflow, /cancel-in-progress:\s*false/)
  assert.match(workflow, /contents:\s*read/)
  assert.match(workflow, /id-token:\s*write/)
  assert.match(workflow, /persist-credentials:\s*false/)
  assert.match(workflow, /node scripts\/verify-release\.mjs --workflow-guard/)
  assert.equal((workflow.match(/node scripts\/verify-release\.mjs --select-archive/g) ?? []).length, 2)
  assert.match(workflow, /node scripts\/verify-release\.mjs --scope rust --expected-version/)
  assert.match(workflow, /rust-lang\/crates-io-auth-action@c6f97d42243bad5fab37ca0427f495c86d5b1a18/)
  assert.match(workflow, /cargo \+1\.85\.0 publish --locked --package erpc-sdk --registry crates-io/)
  assert.doesNotMatch(workflow, /cargo\s+(?:login|publish[^\n]*(?:--workspace|--allow-dirty|--no-verify))/)
  assert.doesNotMatch(workflow, /(?:npm publish|gem push|twine upload|git tag|gh release)/)
  assert.match(workflow, /if:\s*\$\{\{ inputs\.publish == true \}\}/)
  assert.match(workflow, /if:\s*steps\.preflight\.outputs\.state == 'absent'/)
  assert.match(workflow, /https:\/\/crates\.io\/api\/v1\/crates\/erpc-sdk\//)
  assert.match(workflow, /archive_sha256/)
  assert.match(workflow, /contents,\n|results:/)
  assert.doesNotMatch(workflow, /^\s+cache:\s*false$/m)
  assert.equal((workflow.match(/actions\/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1 # v6/g) ?? []).length, 2)
  const validationStart = workflow.indexOf('  validation:')
  const publishStart = workflow.indexOf('\n  publish:')
  const validationBlock = workflow.slice(validationStart, publishStart)
  const publishBlock = workflow.slice(publishStart)
  assert.match(validationBlock, /ruby\/setup-ruby@95ef2b042f9d7a56d8268cba8559e2842e2ad01b # v1/)
  assert.match(validationBlock, /ruby-version:\s*'3\.4'/)
  assert.match(validationBlock, /gem install --no-document base64 -v 0\.2\.0/)
  assert.match(validationBlock, /gem install --no-document digest-keccak -v 0\.0\.7/)
  assert.match(validationBlock, /Gem::Specification\.find_by_name\("base64", "0\.2\.0"\)/)
  assert.match(validationBlock, /Gem::Specification\.find_by_name\("digest-keccak", "0\.0\.7"\)/)
  assert.ok(validationBlock.indexOf('Install and verify pinned Ruby verifier dependencies') < validationBlock.indexOf('Run release verifier behavior tests'))
  assert.match(publishBlock, /Verify the pinned Python parser runtime/)
  assert.match(publishBlock, /import sys, tomllib/)
  assert.doesNotMatch(publishBlock, /pypi-attestations|cryptography|pip install/)
})

test('CI invokes split release cohorts and runs release behavior tests', async () => {
  const ci = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
  assert.match(ci, /node scripts\/verify-release\.mjs --scope rust/)
  assert.match(ci, /node scripts\/verify-release\.mjs --scope non-rust/)
  assert.match(ci, /node --test scripts\/verify-release\.test\.mjs/)
  assert.match(ci, /actions\/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1 # v6/)
  assert.match(ci, /python-version: '3\.12'/)
  assert.match(ci, /pypi-attestations==0\.0\.30/)
  assert.match(ci, /cryptography==46\.0\.3/)
  assert.match(ci, /ruby\/setup-ruby@95ef2b042f9d7a56d8268cba8559e2842e2ad01b # v1/)
  assert.match(ci, /ruby-version: '3\.4'/)
  assert.match(ci, /base64 -v 0\.2\.0/)
  assert.match(ci, /digest-keccak -v 0\.0\.7/)
  const pythonSetupStart = ci.indexOf('actions/setup-python@ece7cb06caefa5fff74198d8649806c4678c61a1')
  const pythonSetup = ci.slice(pythonSetupStart, ci.indexOf('\n      - name:', pythonSetupStart))
  assert.doesNotMatch(pythonSetup, /^\s+cache:\s*false$/m)
  const rustWorkflow = await readFile(new URL('../.github/workflows/release-rust.yml', import.meta.url), 'utf8')
  const rubyVerifierLine = rustWorkflow.split(/\r?\n/).find(line => line.includes('ruby -e') && line.includes('Gem::Specification.find_by_name("base64", "0.2.0")'))?.trim()
  assert.ok(rubyVerifierLine)
  assert.ok(ci.includes(rubyVerifierLine))
})

test('schema2 release-set workflow is manual, pinned, and keeps legacy foundation modes', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  assert.match(workflow, /release_set_mode/)
  assert.match(workflow, /release_set_plan_json/)
  assert.match(workflow, /release_set_plan_template_json/)
  assert.match(workflow, /- finalize/)
  assert.match(workflow, /--release-set-prepare/)
  assert.match(workflow, /--release-set-ci-select/)
  assert.match(workflow, /--release-set-ci-proof/)
  assert.match(workflow, /--release-set-prepare-guard/)
  assert.match(workflow, /bundle install --jobs 4 --retry 3 && bundle exec rake/)
  assert.match(workflow, /RELEASE_SET_PLAN_SHA256: \$\{\{ inputs\.release_set_plan_sha256 \}\}/)
  const prepareStart = workflow.indexOf('  release-set-prepare:')
  const materializeStart = workflow.indexOf('- name: Materialize schema2 JSON inputs before guards', prepareStart)
  const buildStart = workflow.indexOf('- name: Build measured package archives', prepareStart)
  const guardStart = workflow.indexOf('--release-set-prepare-guard', prepareStart)
  assert.ok(prepareStart >= 0 && materializeStart > prepareStart && guardStart > materializeStart && buildStart > guardStart)
  const materializeBlock = extractWorkflowRunBlock(workflow, 'Materialize schema2 JSON inputs before guards')
  assert.match(materializeBlock, /JSON\.parse\(raw\)/)
  assert.match(materializeBlock, /RELEASE_SET_PLAN_TEMPLATE_FILE/)
  assert.match(materializeBlock, /RELEASE_SET_PLAN_FILE/)
  assert.doesNotMatch(materializeBlock, /\$\{\{\s*inputs\.release_set_plan_(?:template_)?file\s*\}\}/)
  assert.match(workflow, /plan_sha256=%s\\n.*RELEASE_SET_PLAN_DIGEST_OUTPUT.*GITHUB_OUTPUT/s)
  assert.match(workflow, /release-set-proof-receipts-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  for (const match of workflow.matchAll(/uses:\s+[^@\s]+@([^\s]+)/g)) assert.match(match[1], /^[0-9a-f]{40}$/)
})

test('schema2 CP2 publish consumes the authenticated bundle and observes every protected registry', async () => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const publishStart = workflow.indexOf('  release-set-publish:')
  const observeStart = workflow.indexOf('  release-set-observe:', publishStart)
  const publishBlock = workflow.slice(publishStart, observeStart)
  assert.match(publishBlock, /RELEASE_SET_PLAN_FILE: \$\{\{ runner\.temp \}\}\/release-set-bundle\/release-set-plan\.json/)
  assert.match(publishBlock, /--release-set-verify/)
  assert.match(publishBlock, /--release-set-preflight/)
  assert.match(publishBlock, /Prove every matching target before protected publisher fanout/)
  assert.match(publishBlock, /--release-set-npm-observe/)
  assert.match(publishBlock, /--release-set-pypi-observe/)
  assert.match(publishBlock, /--release-set-rubygems-observe/)
  assert.match(publishBlock, /release-set-verified-preparation-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.doesNotMatch(publishBlock, /inputs\.release_set_plan_file/)
  for (const [job, observer] of [['release-set-publish-npm', '--release-set-npm-observe'], ['release-set-publish-pypi', '--release-set-pypi-observe'], ['release-set-publish-rubygems', '--release-set-rubygems-observe']]) {
    const start = workflow.indexOf(`  ${job}:`)
    const end = workflow.indexOf('\n  release-set-', start + 3)
    const block = workflow.slice(start, end === -1 ? workflow.length : end)
    assert.match(block, new RegExp(observer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(block, /continue-on-error: true/)
    assert.match(block, /if: always\(\)/)
    assert.match(block, /release-set-(?:npm|pypi|rubygems)-proof-/)
    assert.match(block, /release-set-(?:npm|pypi|rubygems)-publication-/)
    assert.match(block, /path: \$\{\{ runner\.temp \}\}\/release-set-(?:npm|pypi|rubygems)-receipt\/(?:npm|pypi|rubygems)-proof\.json/)
    assert.doesNotMatch(block, /release-set-proof-(?:npm|pypi|rubygems)-/)
    assert.doesNotMatch(block, /inputs\.release_set_plan_file/)
  }
  const autoStart = workflow.indexOf('  release-set-finalize-auto:')
  const autoEnd = workflow.indexOf('\n  release-set-observe:', autoStart)
  assert.ok(autoStart >= 0 && autoEnd > autoStart)
  const autoBlock = workflow.slice(autoStart, autoEnd)
  assert.match(autoBlock, /needs:[\s\S]*release-set-publish-npm[\s\S]*release-set-publish-pypi[\s\S]*release-set-publish-rubygems/)
  assert.match(autoBlock, /--release-set-rust-observe/)
  assert.match(autoBlock, /--release-set-go-observe/)
  assert.match(autoBlock, /--release-set-receipts-observe/)
  assert.match(autoBlock, /--release-set-snapshot-observe/)
  assert.match(autoBlock, /--release-set-assemble/)
  assert.match(autoBlock, /release-set-proof-manifest-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.match(autoBlock, /--release-set-github-observe/)
  assert.match(autoBlock, /--request POST[\s\S]*releases\/\$release_id\/assets/)
  assert.match(autoBlock, /gh api --method PATCH/)
  assert.match(autoBlock, /draft: false/)
  assert.match(autoBlock, /uploads\.github\.com/)
  assert.doesNotMatch(autoBlock, /--request POST "\$api\/releases\/\$release_id\/assets/)
  assert.doesNotMatch(autoBlock, /prepared:\s*false/)
  assert.match(autoBlock, /actions\/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131/)
  assert.doesNotMatch(autoBlock, /actions\/download-artifact@018cc2cf5baa6db3ef3c5f8a56943fffe632ef53/)
  const reconcileBlock = extractWorkflowRunBlock(workflow, 'Reconcile draft, verify every existing asset, and publish once')
  assert.match(reconcileBlock, /RELEASE_SET_CHECKPOINT_MANIFEST_OUTPUT_FILE=/)
  assert.match(reconcileBlock, /historical-manifest-work/)
  assert.match(reconcileBlock, /historical-checkpoint-work/)
  assert.match(reconcileBlock, /RELEASE_SET_CHECKPOINT_RECEIPT_OUTPUT_DIR=/)
  assert.match(reconcileBlock, /authenticated checkpoint/)
  assert.doesNotMatch(reconcileBlock, /unzip[^\n]*checkpoint_zip/)
  const verifier = await readFile(new URL('./verify-release.mjs', import.meta.url), 'utf8')
  assert.match(verifier, /checkpointManifestBytes/)
  assert.match(verifier, /const githubApplyReleaseSetDynamicHashes =/)
  assert.match(verifier, /supplied manifest differs from authenticated source lineage/)
})

test('CP2 extracted production steps execute receipt branches and reject unsafe preparation members', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-cp2-step-harness-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const stepNames = [
    'Preflight all release-set registries before protected publisher fanout',
    'Prove every matching target before protected publisher fanout',
    'Build authenticated protected-publisher handoff',
    'Recheck exact npm target and local upload bytes',
    'Build original npm publisher context',
    'Authenticate original npm publisher run context',
    'Observe npm public bytes, provenance, and consumers',
    'Record npm publication outcome',
    'Clean npm credential workspace',
    'Recheck PyPI files and stage only verified missing bytes',
    'Build original per-file PyPI publisher contexts',
    'Authenticate original PyPI publisher run contexts',
    'Verify existing PyPI files before missing-file authentication',
    'Observe PyPI files, attestations, and consumers',
    'Record PyPI publication outcome',
    'Clean PyPI credential and staging workspace',
    'Recheck exact RubyGems target and local upload bytes',
    'Clean RubyGems credentials before observer consumers',
    'Observe RubyGems bytes and isolated Ruby consumers',
    'Record RubyGems publication outcome and cleanup status',
    'Verify preparation and materialize receipt workspace',
    'Authenticate original package receipt ZIPs before tag effects',
    'Observe exact immutable Rust reuse',
    'Preflight and create only exact release and Go refs',
    'Observe public Go proxy and direct module bytes',
    'Bind all actual receipt and snapshot artifact IDs',
    'Authenticate current snapshot and receipt ZIPs before draft creation',
    'Build authenticated canonical manifest before draft creation',
    'Build exact Release asset descriptor from prepared bytes',
    'Reconcile draft, verify every existing asset, and publish once',
    'Run authenticated and anonymous full-A GitHub Release proof',
  ]
  for (const name of stepNames) {
    const block = extractWorkflowRunBlock(workflow, name)
    const script = join(directory, `${name.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase()}.sh`)
    await writeFile(script, `set -euo pipefail\n${block}\n`)
    await execFileAsync('bash', ['-n', script])
  }
  const barrierBlock = extractWorkflowRunBlock(workflow, 'Prove every matching target before protected publisher fanout')
  const barrierRoot = join(directory, 'barrier-control'); await mkdir(barrierRoot, { recursive: true })
  const barrierPlan = join(barrierRoot, 'plan.json'); const barrierPreflight = join(barrierRoot, 'preflight.json')
  await writeFile(barrierPlan, '{}\n'); await writeFile(barrierPreflight, JSON.stringify({ registries: { npm: { state: 'absent' }, pypi: { state: 'absent' }, rubygems: { state: 'absent' } } }))
  await execFileAsync('bash', ['-c', `set -euo pipefail\n${barrierBlock}`], { cwd: root.pathname, env: { ...process.env, RUNNER_TEMP: barrierRoot, PLAN_FILE: barrierPlan, PREFLIGHT_FILE: barrierPreflight, BARRIER_DIR: barrierRoot, RELEASE_SET_PLAN_SHA256: 'a'.repeat(64), EXPECTED_COMMIT: '4'.repeat(40), REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: '4'.repeat(40), WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml', WORKFLOW_SHA: '4'.repeat(40), PREPARED_RUN_ID: '1', PREPARED_RUN_ATTEMPT: '1', PREPARED_ARTIFACT_ID: '2', PREPARED_BINDING_ARTIFACT_ID: '3', BARRIER_RUBY31: process.execPath, BARRIER_RUBY34: process.execPath, RELEASE_USER_AGENT } })

  const runOutcome = async ({ name, family, success, cleanupOutcome = 'success' }) => {
    const rootDir = await mkdtemp(join(directory, `${family}-outcome-`))
    const outputDir = join(rootDir, 'publication'); const receiptDir = join(rootDir, 'receipt'); const observer = join(rootDir, `${family}-proof.json`)
    await mkdir(outputDir)
    if (success) await writeFile(observer, JSON.stringify({ schemaVersion: 1, kind: `${family}-public-observation`, state: 'observed', complete: true }))
    if (family === 'rubygems') await writeFile(join(rootDir, 'rubygems-credential-seen'), 'false\n')
    const env = {
      ...process.env,
      RUNNER_TEMP: rootDir,
      OUTPUT_DIR: outputDir,
      RECEIPT_DIR: receiptDir,
      OBSERVER_FILE: observer,
      PREFLIGHT_STATE: 'absent',
      MISSING: 'true',
      UPLOAD_OUTCOME: success ? 'success' : 'skipped',
      OBSERVER_OUTCOME: success ? 'success' : 'skipped',
      AUTH_OUTCOME: success ? 'success' : 'skipped',
      CLEANUP_OUTCOME: cleanupOutcome,
      EXPECTED_COMMIT: '4'.repeat(40),
      CREDENTIAL_SEEN: 'false',
    }
    const block = extractWorkflowRunBlock(workflow, name)
    await execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], { cwd: root.pathname, env })
    const publication = JSON.parse(await readFile(join(outputDir, 'publication.json'), 'utf8'))
    assert.equal(publication.auth.requested, success)
    assert.equal(publication.observer.receiptPresent, success)
    if (family === 'rubygems') assert.equal(publication.cleanup.envCleared, cleanupOutcome === 'success')
    if (success) {
      const receipt = join(receiptDir, `${family}-proof.json`)
      assert.equal((await readdir(receiptDir)).length, 1)
      assert.equal((await readFile(receipt, 'utf8')).length > 0, true)
    } else {
      await assert.rejects(() => stat(receiptDir), { code: 'ENOENT' })
    }
  }
  await runOutcome({ name: 'Record npm publication outcome', family: 'npm', success: false })
  await runOutcome({ name: 'Record npm publication outcome', family: 'npm', success: true })
  await runOutcome({ name: 'Record PyPI publication outcome', family: 'pypi', success: false })
  await runOutcome({ name: 'Record PyPI publication outcome', family: 'pypi', success: true })
  await runOutcome({ name: 'Record RubyGems publication outcome and cleanup status', family: 'rubygems', success: false })
  await runOutcome({ name: 'Record RubyGems publication outcome and cleanup status', family: 'rubygems', success: true })
  await runOutcome({ name: 'Record RubyGems publication outcome and cleanup status', family: 'rubygems', success: false, cleanupOutcome: 'failure' })

  const runContextProbe = async ({ stepName, publisher, currentId, currentAttempt, apiId, apiAttempt, apiStatus, apiConclusion, succeeds }) => {
    const rootDir = await mkdtemp(join(directory, 'publisher-context-')); const publisherFile = join(rootDir, 'publishers.json'); const contextDir = join(rootDir, 'contexts'); const gh = join(rootDir, 'gh')
    await mkdir(contextDir); await writeFile(publisherFile, JSON.stringify(publisher))
    await writeFile(gh, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({id:Number(process.env.API_ID),run_attempt:Number(process.env.API_ATTEMPT),status:process.env.API_STATUS,conclusion:process.env.API_CONCLUSION || null,head_sha:process.env.EXPECTED_COMMIT,head_branch:'main',event:'workflow_dispatch',path:'.github/workflows/release.yml',repository:{id:1429568627,full_name:'elsoul/erpc-sdk'}}))\n`); await chmod(gh, 0o755)
    const block = extractWorkflowRunBlock(workflow, stepName)
    const env = { ...process.env, PATH: `${rootDir}:${process.env.PATH ?? ''}`, PUBLISHER_FILE: publisherFile, PUBLISHERS_FILE: publisherFile, CONTEXT_DIR: contextDir, GH_TOKEN: 'fixture', REPOSITORY: 'elsoul/erpc-sdk', EXPECTED_COMMIT: '4'.repeat(40), GITHUB_RUN_ID: String(currentId), GITHUB_RUN_ATTEMPT: String(currentAttempt), API_ID: String(apiId), API_ATTEMPT: String(apiAttempt), API_STATUS: apiStatus, API_CONCLUSION: apiConclusion ?? '' }
    const result = execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], { cwd: root.pathname, env })
    if (succeeds) await result
    else await assert.rejects(result)
  }
  await runContextProbe({ stepName: 'Authenticate original npm publisher run context', publisher: { publisherRunId: '92001', publisherAttempt: '2' }, currentId: 92001, currentAttempt: 2, apiId: 92001, apiAttempt: 2, apiStatus: 'in_progress', succeeds: true })
  await runContextProbe({ stepName: 'Authenticate original npm publisher run context', publisher: { publisherRunId: '92001', publisherAttempt: '1' }, currentId: 92001, currentAttempt: 2, apiId: 92001, apiAttempt: 1, apiStatus: 'completed', apiConclusion: 'failure', succeeds: true })
  await runContextProbe({ stepName: 'Authenticate original npm publisher run context', publisher: { publisherRunId: '80001', publisherAttempt: '1' }, currentId: 92001, currentAttempt: 2, apiId: 80001, apiAttempt: 1, apiStatus: 'in_progress', succeeds: false })
  await runContextProbe({ stepName: 'Authenticate original PyPI publisher run contexts', publisher: { file: { publisherRunId: '92001', publisherAttempt: '1' } }, currentId: 92001, currentAttempt: 2, apiId: 92001, apiAttempt: 1, apiStatus: 'completed', apiConclusion: 'failure', succeeds: true })

  const pypiBarrierValidationMatch = barrierBlock.match(/node --input-type=module - "\$BARRIER_DIR\/\$run_id-\$attempt\.json" "\$EXPECTED_COMMIT" "\$run_id" "\$attempt" <<'NODE'\n([\s\S]*?)\nNODE/)
  assert.ok(pypiBarrierValidationMatch, 'global PyPI barrier context validator must remain extractable')
  const pypiBarrierValidationFile = join(directory, 'pypi-barrier-context-validation.mjs')
  await writeFile(pypiBarrierValidationFile, `${pypiBarrierValidationMatch[1]}\n`)
  const runBarrierContextProbe = async ({ requestedId, requestedAttempt, returnedId, returnedAttempt, status, conclusion, succeeds }) => {
    const runFile = join(directory, `pypi-barrier-${requestedId}-${requestedAttempt}-${returnedId}-${returnedAttempt}.json`)
    await writeFile(runFile, JSON.stringify({ id: returnedId, run_attempt: returnedAttempt, status, conclusion, head_sha: '4'.repeat(40), head_branch: 'main', event: 'workflow_dispatch', path: '.github/workflows/release.yml', repository: { id: 1429568627 } }))
    const result = execFileAsync(process.execPath, [pypiBarrierValidationFile, runFile, '4'.repeat(40), String(requestedId), String(requestedAttempt)], { env: { ...process.env, GITHUB_RUN_ID: '92001', GITHUB_RUN_ATTEMPT: '2' } })
    if (succeeds) await result
    else await assert.rejects(result)
  }
  await runBarrierContextProbe({ requestedId: '80001', requestedAttempt: '1', returnedId: '99999', returnedAttempt: '7', status: 'completed', conclusion: 'success', succeeds: false })
  await runBarrierContextProbe({ requestedId: '92001', requestedAttempt: '1', returnedId: '92001', returnedAttempt: '1', status: 'completed', conclusion: 'failure', succeeds: true })
  await runBarrierContextProbe({ requestedId: '80001', requestedAttempt: '1', returnedId: '80001', returnedAttempt: '1', status: 'in_progress', conclusion: null, succeeds: false })

  const publishBlock = extractWorkflowRunBlock(workflow, 'Download and authenticate exact allocated preparation artifacts')
  const safetyStart = publishBlock.indexOf('python - "$RUNNER_TEMP/release-set-zips/bundle.zip"')
  const safetyEnd = publishBlock.indexOf('unzip -q "$RUNNER_TEMP/release-set-zips/bundle.zip"', safetyStart)
  assert.ok(safetyStart >= 0 && safetyEnd > safetyStart)
  const safetyBlock = publishBlock.slice(safetyStart, safetyEnd)
  const zipRoot = join(directory, 'release-set-zips'); const bundleRoot = join(directory, 'safe-bundle'); const bindingRoot = join(directory, 'safe-binding')
  await mkdir(zipRoot); await mkdir(bundleRoot); await mkdir(bindingRoot)
  await writeFile(join(bundleRoot, 'release-set-plan.json'), '{}\n'); await writeFile(join(bindingRoot, 'release-set-binding.json'), '{}\n')
  await execFileAsync('zip', ['-q', join(zipRoot, 'bundle.zip'), 'release-set-plan.json'], { cwd: bundleRoot })
  await execFileAsync('zip', ['-q', join(zipRoot, 'binding.zip'), 'release-set-binding.json'], { cwd: bindingRoot })
  await symlink((await execFileAsync('which', ['python3'])).stdout.trim(), join(directory, 'python'))
  const safetyEnv = { ...process.env, PATH: `${directory}:${process.env.PATH ?? ''}`, RUNNER_TEMP: directory }
  await execFileAsync('bash', ['-c', `set -euo pipefail\n${safetyBlock}`], { cwd: root.pathname, env: safetyEnv })
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"secret"); z.close()', join(zipRoot, 'binding.zip')])
  await assert.rejects(execFileAsync('bash', ['-c', `set -euo pipefail\n${safetyBlock}`], { cwd: root.pathname, env: safetyEnv }))
  const gemBlock = extractWorkflowRunBlock(workflow, 'Publish the exact reviewed gem once')
  const gemRoot = join(directory, 'gem-push-fixture'); await mkdir(gemRoot); await writeFile(join(gemRoot, 'release-set-plan.json'), JSON.stringify({ artifacts: [{ kind: 'rubygems', filename: 'erpc-sdk-0.11.0.gem' }] })); await writeFile(join(gemRoot, 'erpc-sdk-0.11.0.gem'), 'fixture-gem')
  const gemCalls = join(gemRoot, 'calls.log'); const fakeGem = join(gemRoot, 'gem'); await writeFile(fakeGem, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$GEM_EFFECT_FILE"\n`); await chmod(fakeGem, 0o755)
  const runGem = async (authOutcome, shouldRun) => {
    const env = { ...process.env, PATH: `${gemRoot}:${process.env.PATH ?? ''}`, PLAN_FILE: join(gemRoot, 'release-set-plan.json'), BUNDLE_DIR: gemRoot, GEM_EFFECT_FILE: gemCalls, STATE: 'absent', AUTH_OUTCOME: authOutcome }
    const command = `set -euo pipefail\nif [ "$AUTH_OUTCOME" = success ] && [ "$STATE" = absent ]; then\n${gemBlock}\nfi`
    await execFileAsync('bash', ['-c', command], { cwd: root.pathname, env })
    if (shouldRun) assert.equal((await readFile(gemCalls, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 1)
    else await assert.rejects(() => readFile(gemCalls, 'utf8'), { code: 'ENOENT' })
  }
  await runGem('failure', false)
  await runGem('success', true)
})

test('recovery workflow is manual, M-bound, read-only for registries, and keeps the fifteen-asset boundary', async () => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const expectedWorkflow = (await execFileAsync('git', ['cat-file', 'blob', 'd8e3b3ac1f3257123beca4462e9317f1f5fa9514'], { cwd: root.pathname })).stdout
  const expectedVerifier = (await execFileAsync('git', ['cat-file', 'blob', '61641cd9a4ce597b8abc7278726a3ad219a670b4'], { cwd: root.pathname })).stdout
  // Recovery remains bound to immutable M blobs while the normal verifier
  // evolves through staged P1 checkpoints.
  assert.match(expectedWorkflow, /workflow_dispatch:/)
  assert.match(expectedVerifier, /validateFoundationPlan/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.doesNotMatch(workflow, /^\s+(schedule|push|pull_request|pull_request_target|workflow_call|release):/m)
  assert.match(workflow, /expected_control_commit:/)
  assert.match(workflow, /cancel-in-progress:\s*false/)
  assert.match(workflow, /permissions:\n\s+contents: read/)
  assert.match(workflow, /GH_TOKEN: \$\{\{ github\.token \}\}[\s\S]*CONTROL_COMMIT: \$\{\{ steps\.guard\.outputs\.control_commit \}\}/)
  assert.match(workflow, /Recheck main remains C at the read-before-write boundary[\s\S]*CONTROL_COMMIT: \$\{\{ steps\.guard\.outputs\.control_commit \}\}/)
  assert.doesNotMatch(workflow, /id-token:\s*write/)
  assert.doesNotMatch(workflow, /npm\s+publish|npm\s+dist-tag|twine\s+upload|gem\s+push|pypa\/gh-action-pypi-publish|configure-rubygems-credentials/)
  assert.doesNotMatch(workflow, /--local(?:\s|$)/m)
  assert.match(workflow, /SOURCE_M:\s*4677d67d14c8fbb17ada3ba824d1623180c6b4d9/)
  assert.match(workflow, /PUBLISH_RUN_ID:\s*'39871872971'/)
  assert.match(workflow, /PREPARED_ARTIFACT_ID:\s*'12461868771'/)
  assert.match(workflow, /PREPARED_BINDING_ARTIFACT_ID:\s*'12463070497'/)
  assert.match(workflow, /foundation-recovery-context-\$\{\{ github\.run_id \}\}/)
  assert.match(workflow, /gem install [^\n]*--both[^\n]*--clear-sources --source https:\/\/rubygems\.org\//)
  assert.match(workflow, /npm audit signatures --json --include-attestations/)
  assert.match(workflow, /pypi_attestations import Distribution, GitHubPublisher, Provenance/)
  assert.match(workflow, /test "\$\(find "\$ASSET_DIR" -maxdepth 1 -type f \| wc -l \| tr -d ' '\)" = 15/)
  const aggregateStep = workflow.slice(workflow.indexOf('- name: Verify current receipt/context artifact metadata and both Ruby consumers'), workflow.indexOf('\n      - name:', workflow.indexOf('- name: Verify current receipt/context artifact metadata and both Ruby consumers') + 1))
  assert.match(aggregateStep, /FOUNDATION_PLAN_FILE:/)
  assert.match(aggregateStep, /--foundation-verify/)
  assert.match(aggregateStep, /--foundation-proof-verify/)
  assert.match(workflow, /compare_consumed \"foundation-ruby-consumer-\$GITHUB_RUN_ID-3\.1\"/)
})

test('recovery control guard executes valid C/M fixtures and rejects event and projection changes', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Guard repository, event, control C, source M, and exact projection')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-guard-'))
  const outputDirectory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-guard-output-'))
  t.after(() => Promise.all([rm(directory, { recursive: true, force: true }), rm(outputDirectory, { recursive: true, force: true })]))
  const runGit = arguments_ => execFileAsync('git', arguments_, { cwd: directory })
  await runGit(['init', '-q'])
  await runGit(['config', 'user.email', 'fixture@example.invalid'])
  await runGit(['config', 'user.name', 'fixture'])
  await mkdir(join(directory, '.github', 'workflows'), { recursive: true })
  await mkdir(join(directory, 'scripts'), { recursive: true })
  await mkdir(join(directory, 'docs'), { recursive: true })
  await writeFile(join(directory, '.github/workflows/release.yml'), 'immutable release\n')
  await writeFile(join(directory, 'scripts/verify-release.mjs'), 'immutable verifier\n')
  await writeFile(join(directory, 'scripts/verify-release.test.mjs'), 'old test\n')
  await writeFile(join(directory, 'docs/RELEASING.md'), 'old docs\n')
  const gh = join(directory, 'gh')
  await writeFile(gh, '#!/usr/bin/env node\n' +
    'const args = process.argv.slice(2)\n' +
    'if (args.includes("--jq")) process.stdout.write(process.env.CONTROL_COMMIT + "\\n")\n' +
    'else process.stdout.write(JSON.stringify({ object: { sha: process.env.CONTROL_COMMIT } }))\n')
  await chmod(gh, 0o755)
  await runGit(['add', '.'])
  await runGit(['commit', '-qm', 'M fixture'])
  const sourceCommit = (await runGit(['rev-parse', 'HEAD'])).stdout.trim()
  await writeFile(join(directory, '.github/workflows/reconcile-foundation.yml'), 'recovery workflow\n')
  await writeFile(join(directory, 'scripts/verify-release.test.mjs'), 'new test\n')
  await writeFile(join(directory, 'docs/RELEASING.md'), 'new docs\n')
  await runGit(['add', '.'])
  await runGit(['commit', '-qm', 'C fixture'])
  const controlCommit = (await runGit(['rev-parse', 'HEAD'])).stdout.trim()
  const outputFile = join(outputDirectory, 'output')
  const runGuard = (overrides = {}) => execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], {
    cwd: directory,
    env: {
      ...process.env,
      PATH: directory + ':' + (process.env.PATH ?? ''),
      CONTROL_COMMIT: controlCommit,
      EVENT_SHA: controlCommit,
      WORKFLOW_SHA: controlCommit,
      WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/reconcile-foundation.yml@refs/heads/main',
      EVENT_NAME: 'workflow_dispatch',
      EVENT_REF: 'refs/heads/main',
      REPOSITORY: 'elsoul/erpc-sdk',
      REPOSITORY_ID: '1429568627',
      EXPECTED_REPOSITORY: 'elsoul/erpc-sdk',
      EXPECTED_REPOSITORY_ID: '1429568627',
      SOURCE_M: sourceCommit,
      GITHUB_OUTPUT: outputFile,
      ...overrides,
    },
  })
  await runGuard()
  assert.match(await readFile(outputFile, 'utf8'), new RegExp('control_commit=' + controlCommit))
  await assert.rejects(runGuard({ EVENT_NAME: 'push' }))
  await writeFile(join(directory, 'packages-extra.txt'), 'unapproved path\n')
  await runGit(['add', 'packages-extra.txt'])
  await runGit(['commit', '-qm', 'unapproved projection'])
  const hostileCommit = (await runGit(['rev-parse', 'HEAD'])).stdout.trim()
  await assert.rejects(runGuard({ CONTROL_COMMIT: hostileCommit, EVENT_SHA: hostileCommit, WORKFLOW_SHA: hostileCommit }))
})

test('recovery Ruby consumer block executes the isolated dependency path and fails on install errors', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Run the exact gem with declared dependencies from only RubyGems.org')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-ruby-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const gemFile = join(directory, 'erpc-sdk-0.9.1.gem')
  await writeFile(gemFile, 'approved gem fixture\n')
  const gemArgs = join(directory, 'gem-args')
  const gem = join(directory, 'gem')
  await writeFile(gem, '#!/bin/sh\n' +
    'printf "%s\\n" "$@" > "$GEM_ARGS"\n' +
    'pwd > "$GEM_PWD_FILE"\n' +
    'if [ "$GEM_FAIL" = 1 ]; then exit 23; fi\n')
  await chmod(gem, 0o755)
  const ruby = join(directory, 'ruby')
  await writeFile(ruby, '#!/bin/sh\n' +
    'cat > "$RUBY_STDIN"\n' +
    'if [ "$RUBY_FAIL" = 1 ]; then exit 24; fi\n')
  await chmod(ruby, 0o755)
  const proof = join(directory, 'rubygems-proof.json')
  const baseEnvironment = {
    ...process.env,
    PATH: directory + ':' + (process.env.PATH ?? ''),
    RUNNER_TEMP: directory,
    GEM_FILE: gemFile,
    GEM_SHA256: '9af4312d655206e3f71481a2414382095cf8857fd481fed878503577b2a946d2',
    RUBY_VERSION_UNDER_TEST: '3.4',
    GEM_ARGS: gemArgs,
    GEM_PWD_FILE: join(directory, 'gem-pwd'),
    RUBY_STDIN: join(directory, 'ruby-stdin'),
    RUBY_EVIDENCE_FILE: join(directory, 'ruby-consumer-3.4.json'),
    EXPECTED_REPOSITORY: 'elsoul/erpc-sdk',
    SOURCE_M: '4677d67d14c8fbb17ada3ba824d1623180c6b4d9',
    PLAN_SHA256: '779aa1c48dc9ba2178fcfe021e102a12df85e4098c66120b1a3d2e8d7ca1911c',
    PREPARED_RUN_ID: '39862319930',
    PREPARED_RUN_ATTEMPT: '1',
    PREPARED_ARTIFACT_ID: '12461868771',
    GITHUB_RUN_ID: '777777',
    GITHUB_RUN_ATTEMPT: '1',
  }
  for (const key of ['GEM_HOST_API_KEY', 'BUNDLE_GEM__PUSH_KEY', 'RUBYGEMS_API_KEY', 'RUBYGEMS_GEMDEPS', 'BUNDLER_ORIG_BUNDLE_BIN_PATH', 'BUNDLER_ORIG_BUNDLE_GEMFILE', 'BUNDLER_ORIG_BUNDLE_PATH', 'BUNDLER_ORIG_BUNDLE_WITH', 'BUNDLER_ORIG_BUNDLE_WITHOUT', 'BUNDLER_ORIG_RUBYOPT', 'BUNDLER_ORIG_RUBYLIB', 'BUNDLE_GEMFILE', 'BUNDLE_PATH', 'BUNDLE_WITH', 'BUNDLE_WITHOUT', 'RUBYOPT', 'RUBYLIB']) delete baseEnvironment[key]
  const runConsumer = (overrides = {}) => execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], {
    cwd: directory,
    env: { ...baseEnvironment, ...overrides },
  })
  await runConsumer()
  assert.equal((await readFile(join(directory, 'gem-pwd'), 'utf8')).trim(), join(directory, 'ruby-consumer-3.4'))
  const arguments_ = (await readFile(gemArgs, 'utf8')).trim().split(/\r?\n/)
  assert.ok(arguments_.includes(gemFile))
  assert.ok(arguments_.includes('--both'))
  assert.ok(arguments_.includes('--clear-sources'))
  assert.ok(arguments_.includes('--source'))
  assert.ok(arguments_.includes('https://rubygems.org/'))
  assert.equal(arguments_.includes('--local'), false)
  assert.equal(arguments_.includes('--ignore-dependencies'), false)
  const receipt = JSON.parse(await readFile(proof, 'utf8'))
  assert.equal(receipt.state, 'reused')
  assert.deepEqual(receipt.auth, { requested: false, uploadAttempted: false, credentialObserved: false })
  await rm(proof, { force: true })
  await assert.rejects(runConsumer({ GEM_FAIL: '1' }))
  await assert.rejects(runConsumer({ RUBY_FAIL: '1' }))
  await assert.rejects(runConsumer({ RUBYGEMS_GEMDEPS: join(directory, 'Gemfile') }))
})

test('recovery npm metadata block executes exact/full normalization and fails closed on hostile HTTP fixtures', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Download exact npm metadata with 404-only bounded observation')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-npm-metadata-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const exactFile = join(directory, 'exact.json')
  const fullFile = join(directory, 'full.json')
  const responseFile = join(directory, 'npm-version.json')
  const fullResponseFile = join(directory, 'npm-packument.json')
  const curl = join(directory, 'curl')
  await writeFile(curl, `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const output = args[args.indexOf('--output') + 1]
const url = args.at(-1)
const full = !url.endsWith('/0.9.1')
if (process.env.NPM_CASE === 'transport') { fs.writeFileSync(output, ''); process.exit(7) }
const caseName = process.env.NPM_CASE
const status = full ? (caseName === 'exact404-full200' || caseName === 'missing-selected' ? 200 : 200) : (caseName === 'exact404-full200' || caseName === 'missing-selected' ? 404 : caseName === 'http503' ? 503 : 200)
const file = full ? process.env.FULL_FIXTURE : process.env.EXACT_FIXTURE
fs.writeFileSync(output, fs.readFileSync(file))
process.stdout.write(String(status))
`)
  await chmod(curl, 0o755)
  const canonicalTarball = 'https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-0.9.1.tgz'
  const metadata = { name: '@elsoul/erpc-sdk', version: '0.9.1', dist: { integrity: 'sha512-AAAA', tarball: canonicalTarball } }
  const full = { name: '@elsoul/erpc-sdk', versions: { '0.9.1': metadata } }
  const runCase = async (caseName, exact, packument, succeeds) => {
    await writeFile(exactFile, JSON.stringify(exact))
    await writeFile(fullFile, JSON.stringify(packument))
    const result = execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], {
      cwd: new URL('../', import.meta.url).pathname,
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH ?? ''}`,
        NPM_CASE: caseName,
        EXACT_FIXTURE: exactFile,
        FULL_FIXTURE: fullFile,
        RESPONSE_FILE: responseFile,
        FULL_RESPONSE_FILE: fullResponseFile,
        RUNNER_TEMP: directory,
        RELEASE_USER_AGENT,
        EXPECTED_VERSION: '0.9.1',
        EXPECTED_REPOSITORY: 'elsoul/erpc-sdk',
      },
    })
    if (succeeds) await result
    else await assert.rejects(result)
  }
  await runCase('exact200-full200', metadata, full, true)
  await runCase('exact404-full200', {}, full, true)
  await runCase('missing-selected', {}, { name: '@elsoul/erpc-sdk', versions: {} }, false)
  await runCase('malformed200', { malformed: true }, full, false)
  await runCase('conflicting200', metadata, { name: '@elsoul/erpc-sdk', versions: { '0.9.1': { ...metadata, dist: { ...metadata.dist, integrity: 'sha512-BBBB' } } } }, false)
  await runCase('http503', metadata, full, false)
  await runCase('transport', metadata, full, false)
})

test('recovery npm provenance blocks execute cryptographic claim and SLSA policy negatives', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const claimsCode = extractWorkflowHeredoc(workflow, 'python - "$RUNNER_TEMP/npm-audit.json" "$RUNNER_TEMP/npm-certificate-claims.json" <<\'PY\'', 'PY')
  const proofCode = extractWorkflowHeredoc(workflow, 'node --input-type=module - "$RUNNER_TEMP/npm-audit.json" "$RUNNER_TEMP/npm-proof.json" <<\'NODE\'', 'NODE')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-npm-provenance-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pythonPath = join(directory, 'claims.py')
  const proofPath = join(directory, 'proof.mjs')
  await writeFile(pythonPath, claimsCode)
  await writeFile(proofPath, proofCode)
  let python = 'python3'
  try { await execFileAsync(python, ['-c', 'import cryptography']) } catch {
    const venv = join(directory, 'venv')
    await execFileAsync('python3', ['-m', 'venv', venv])
    python = join(venv, 'bin', 'python')
    await execFileAsync(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'cryptography==50.0.2'])
  }
  const source = '4677d67d14c8fbb17ada3ba824d1623180c6b4d9'
  const expectedWorkflow = 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main'
  const makeCertificate = async ({ sourceClaim = source, workflowClaim = expectedWorkflow, invocation = 'https://github.com/elsoul/erpc-sdk/actions/runs/39871872971/attempts/1' } = {}) => {
    const config = join(directory, `cert-${Math.random().toString(16).slice(2)}.cnf`)
    const key = `${config}.key`
    const cert = `${config}.der`
    const issuer = Buffer.from('https://token.actions.githubusercontent.com').toString('hex')
    await writeFile(config, `[req]\nprompt = no\ndistinguished_name = dn\nx509_extensions = claims\n[dn]\nCN = Fulcio fixture\n[claims]\n1.3.6.1.4.1.57264.1.1 = DER:${issuer}\n1.3.6.1.4.1.57264.1.9 = ASN1:UTF8String:${workflowClaim}\n1.3.6.1.4.1.57264.1.10 = ASN1:UTF8String:${sourceClaim}\n1.3.6.1.4.1.57264.1.12 = ASN1:UTF8String:https://github.com/elsoul/erpc-sdk\n1.3.6.1.4.1.57264.1.13 = ASN1:UTF8String:${sourceClaim}\n1.3.6.1.4.1.57264.1.14 = ASN1:UTF8String:refs/heads/main\n1.3.6.1.4.1.57264.1.15 = ASN1:UTF8String:1429568627\n1.3.6.1.4.1.57264.1.18 = ASN1:UTF8String:${workflowClaim}\n1.3.6.1.4.1.57264.1.19 = ASN1:UTF8String:${sourceClaim}\n1.3.6.1.4.1.57264.1.20 = ASN1:UTF8String:workflow_dispatch\n1.3.6.1.4.1.57264.1.21 = ASN1:UTF8String:${invocation}\n`)
    await execFileAsync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-outform', 'DER', '-days', '1', '-config', config], { maxBuffer: 1024 * 1024 })
    return (await readFile(cert)).toString('base64')
  }
  const auditFile = join(directory, 'npm-audit.json')
  const claimsFile = join(directory, 'npm-certificate-claims.json')
  const runClaims = async (certificate, succeeds = true) => {
    await writeFile(auditFile, JSON.stringify({ invalid: [], missing: [], verified: [{ name: '@elsoul/erpc-sdk', version: '0.9.1', registry: 'https://registry.npmjs.org', attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { verificationMaterial: { certificate: { rawBytes: certificate } } } }] }] }))
    const result = execFileAsync(python, [pythonPath, auditFile, claimsFile], { env: { ...process.env, SOURCE_M: source } })
    if (succeeds) await result
    else await assert.rejects(result)
  }
  await runClaims(await makeCertificate())
  await runClaims(await makeCertificate({ sourceClaim: 'c'.repeat(40) }), false)
  await runClaims(await makeCertificate({ workflowClaim: expectedWorkflow.replace('release.yml', 'other.yml') }), false)
  await runClaims(await makeCertificate({ invocation: 'https://github.com/elsoul/erpc-sdk/actions/runs/999/attempts/1' }), false)
  await runClaims('not-a-certificate', false)

  const archive = join(directory, 'npm.tgz')
  const archiveBytes = Buffer.from('approved npm archive')
  await writeFile(archive, archiveBytes)
  const archiveSha512 = (await import('node:crypto')).createHash('sha512').update(archiveBytes).digest('hex')
  const baseProvenance = {
    predicateType: 'https://slsa.dev/provenance/v1',
    subject: [{ name: 'pkg:npm/%40elsoul/erpc-sdk@0.9.1', digest: { sha512: archiveSha512 } }],
    predicate: { buildDefinition: { externalParameters: { workflow: { repository: 'https://github.com/elsoul/erpc-sdk', path: '.github/workflows/release.yml', ref: 'refs/heads/main' } }, internalParameters: { github: { repository_id: '1429568627', event_name: 'workflow_dispatch' } }, resolvedDependencies: [{ digest: { gitCommit: source } }] }, runDetails: { metadata: { invocationId: 'https://github.com/elsoul/erpc-sdk/actions/runs/39871872971/attempts/1' } } },
  }
  const metadataFile = join(directory, 'npm-version.json')
  await writeFile(metadataFile, JSON.stringify({ dist: { integrity: 'sha512-AAAA' } }))
  await writeFile(claimsFile, JSON.stringify({ '1.3.6.1.4.1.57264.1.8': 'https://token.actions.githubusercontent.com' }))
  const runProof = async (mutate, succeeds = true) => {
    const provenance = mutate(structuredClone(baseProvenance))
    const audit = { invalid: [], missing: [], verified: [{ name: '@elsoul/erpc-sdk', version: '0.9.1', registry: 'https://registry.npmjs.org', attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(provenance)).toString('base64') } } }] }] }
    await writeFile(auditFile, JSON.stringify(audit))
    const result = execFileAsync(process.execPath, [proofPath, auditFile, join(directory, 'npm-proof.json')], { env: { ...process.env, RUNNER_TEMP: directory, NPM_FILE: archive, SOURCE_M: source, EXPECTED_REPOSITORY: 'elsoul/erpc-sdk', PLAN_SHA256: 'a'.repeat(64), PREPARED_RUN_ID: '39862319930', PREPARED_RUN_ATTEMPT: '1', PREPARED_ARTIFACT_ID: '12461868771', GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '1' } })
    if (succeeds) await result
    else await assert.rejects(result)
  }
  await runProof(value => value)
  await runProof(value => { value.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = 'c'.repeat(40); return value }, false)
  await runProof(value => { value.predicate.buildDefinition.externalParameters.workflow.path = '.github/workflows/other.yml'; return value }, false)
  await runProof(value => { value.subject[0].digest.sha512 = '0'.repeat(128); return value }, false)
  await runProof(value => { value.predicate.runDetails.metadata.invocationId = 'https://github.com/elsoul/erpc-sdk/actions/runs/999/attempts/1'; return value }, false)
})

test('recovery PyPI provenance block executes its crypto verifier and rejects malformed evidence', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const code = extractWorkflowHeredoc(workflow, 'python - "$DOWNLOADS_FILE" "$RUNNER_TEMP" <<\'PY\'', 'PY')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-pypi-provenance-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const script = join(directory, 'pypi-check.py')
  const downloads = join(directory, 'downloads.tsv')
  const artifact = join(directory, 'erpc_sdk-0.9.1-py3-none-any.whl')
  const provenance = `${artifact}.provenance.json`
  await writeFile(script, code)
  await writeFile(artifact, 'not-a-wheel')
  await writeFile(provenance, '{}')
  await writeFile(downloads, `${artifact.split('/').pop()}\thttps://files.pythonhosted.org/packages/example\t${'0'.repeat(64)}\n`)
  let python = 'python3'
  try { await execFileAsync(python, ['-c', 'import pypi_attestations']) } catch {
    const venv = join(directory, 'venv')
    await execFileAsync('python3', ['-m', 'venv', venv])
    python = join(venv, 'bin', 'python')
    await execFileAsync(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'pypi-attestations==0.0.30', 'sigstore==4.5.1', 'cryptography==50.0.2'])
  }
  await assert.rejects(
    execFileAsync(python, [script, downloads, directory], { env: { ...process.env, SOURCE_M: '4677d67d14c8fbb17ada3ba824d1623180c6b4d9' } }),
  )
})

test('recovery aggregate metadata block rejects wrong run/head/observer and missing Ruby artifacts', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const code = extractWorkflowHeredoc(workflow, 'node --input-type=module - "$RUNNER_TEMP/current-artifacts.json" "$RUNNER_TEMP/proof-downloads" <<\'NODE\'', 'NODE')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-artifact-metadata-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const script = join(directory, 'metadata.mjs')
  const artifactFile = join(directory, 'artifacts.json')
  const proofRoot = join(directory, 'proof-downloads')
  await writeFile(script, code)
  const runId = '777'
  const attempt = '1'
  const shaValue = 'c'.repeat(40)
  const names = [
    `foundation-recovery-context-${runId}-${attempt}`,
    `foundation-proof-npm-${runId}`,
    `foundation-proof-pypi-${runId}`,
    `foundation-proof-rubygems-${runId}`,
    `foundation-proof-rust-${runId}`,
    `foundation-proof-tags-${runId}`,
    `foundation-proof-go-${runId}`,
    `foundation-ruby-consumer-${runId}-3.1`,
    `foundation-ruby-consumer-${runId}-3.4`,
  ]
  const artifacts = names.map((name, index) => ({ name, id: index + 1, expired: false, digest: `sha256:${String(index + 1).padStart(64, '0')}`, workflow_run: { id: Number(runId), head_sha: shaValue } }))
  const writeProof = async (relative, content) => { const path = join(proofRoot, relative); await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, content) }
  await writeProof('ruby-3.1/ruby-consumer-3.1.json', JSON.stringify({ ruby: '3.1.6', sdk: '/tmp/gem-home-3.1/gems/erpc-sdk', base64: '/tmp/gem-home-3.1/gems/base64', digest_keccak: '/tmp/gem-home-3.1/gems/digest-keccak' }))
  await writeProof('ruby-3.4/ruby-consumer-3.4.json', JSON.stringify({ ruby: '3.4.7', sdk: '/tmp/gem-home-3.4/gems/erpc-sdk', base64: '/tmp/gem-home-3.4/gems/base64', digest_keccak: '/tmp/gem-home-3.4/gems/digest-keccak' }))
  for (const [kind, file] of [['npm', 'npm/npm-proof.json'], ['pypi', 'pypi/pypi-proof.json'], ['rubygems', 'rubygems/rubygems-proof.json'], ['rust', 'rust/rust-proof.json'], ['tags', 'tags/tag-proof.json'], ['go', 'go/go-proof.json']]) await writeProof(file, JSON.stringify({ kind, observerRunId: runId, observerAttempt: attempt }))
  const context = join(directory, 'recovery-context')
  await mkdir(context, { recursive: true })
  await writeFile(join(context, 'recovery-context.json'), '{}')
  await writeFile(artifactFile, JSON.stringify({ artifacts }))
  const runMetadata = async (mutate = value => value, succeeds = true) => {
    const fixture = mutate(JSON.parse(await readFile(artifactFile, 'utf8')))
    await writeFile(artifactFile, JSON.stringify(fixture))
    const result = execFileAsync(process.execPath, [script, artifactFile, proofRoot], { env: { ...process.env, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: shaValue } })
    if (succeeds) await result
    else await assert.rejects(result)
    await writeFile(artifactFile, JSON.stringify({ artifacts }))
  }
  await runMetadata()
  await runMetadata(value => ({ artifacts: value.artifacts.map(item => item.name.includes('ruby-consumer') ? { ...item, workflow_run: { ...item.workflow_run, head_sha: 'd'.repeat(40) } } : item) }), false)
  await runMetadata(value => ({ artifacts: value.artifacts.map(item => item.name.includes('proof-npm') ? { ...item, digest: null } : item) }), false)
  await writeProof('npm/npm-proof.json', JSON.stringify({ kind: 'npm', observerRunId: 'wrong', observerAttempt: attempt }))
  await runMetadata(value => value, false)
})

test('recovery artifact ZIP binding compares consumed bytes and fails on changed members or digest', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const fragment = extractWorkflowFragment(workflow, 'Verify current receipt/context artifact metadata and both Ruby consumers', 'verified_root="$RUNNER_TEMP/verified-artifacts"', 'node --input-type=module - "$RUNNER_TEMP/current-artifacts.json"')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-artifact-zip-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const proofRoot = join(directory, 'proof-downloads')
  const contextRoot = join(directory, 'recovery-context')
  await mkdir(contextRoot, { recursive: true })
  await writeFile(join(contextRoot, 'recovery-context.json'), 'context bytes')
  const members = [
    ['foundation-recovery-context-777-1', 'recovery-context.json', join(contextRoot, 'recovery-context.json')],
    ['foundation-proof-npm-777', 'npm-proof.json', join(proofRoot, 'npm/npm-proof.json')],
    ['foundation-proof-pypi-777', 'pypi-proof.json', join(proofRoot, 'pypi/pypi-proof.json')],
    ['foundation-proof-rubygems-777', 'rubygems-proof.json', join(proofRoot, 'rubygems/rubygems-proof.json')],
    ['foundation-proof-rust-777', 'rust-proof.json', join(proofRoot, 'rust/rust-proof.json')],
    ['foundation-proof-tags-777', 'tag-proof.json', join(proofRoot, 'tags/tag-proof.json')],
    ['foundation-proof-go-777', 'go-proof.json', join(proofRoot, 'go/go-proof.json')],
    ['foundation-ruby-consumer-777-3.1', 'ruby-consumer-3.1.json', join(proofRoot, 'ruby-3.1/ruby-consumer-3.1.json')],
    ['foundation-ruby-consumer-777-3.4', 'ruby-consumer-3.4.json', join(proofRoot, 'ruby-3.4/ruby-consumer-3.4.json')],
  ]
  for (const [, member, consumed] of members) { await mkdir(join(consumed, '..'), { recursive: true }); await writeFile(consumed, member) }
  const zipRoot = join(directory, 'zips')
  await mkdir(zipRoot)
  const artifacts = []
  for (const [name, member, consumed] of members) {
    const zipPath = join(zipRoot, `${name}.zip`)
    await execFileAsync('python3', ['-c', 'import sys, zipfile; z=zipfile.ZipFile(sys.argv[1], "w"); z.write(sys.argv[2], arcname=sys.argv[3]); z.close()', zipPath, consumed, member])
    artifacts.push({ name, id: artifacts.length + 1, digest: `sha256:${sha256Hex(await readFile(zipPath))}`, expired: false, workflow_run: { id: 777, head_sha: 'c'.repeat(40) } })
  }
  const metadata = join(directory, 'current-artifacts.json')
  await writeFile(metadata, JSON.stringify({ artifacts }))
  const curl = join(directory, 'curl')
  await writeFile(curl, '#!/usr/bin/env node\nconst fs=require("node:fs"); const a=process.argv.slice(2); const out=a[a.indexOf("--output")+1]; const id=Number(a.at(-1).split("/").at(-2)); fs.copyFileSync(process.env.ZIP_ROOT + "/" + process.env.ZIP_NAMES.split(",")[id-1] + ".zip", out)\n')
  await chmod(curl, 0o755)
  const gh = join(directory, 'gh')
  await writeFile(gh, '#!/bin/sh\ncat "$CURRENT_ARTIFACTS_FILE"\n')
  await chmod(gh, 0o755)
  const run = async () => {
    await rm(join(directory, 'verified-artifacts'), { recursive: true, force: true })
    return execFileAsync('bash', ['-c', `set -euo pipefail\n${fragment}`], { cwd: new URL('../', import.meta.url).pathname, env: { ...process.env, PATH: `${directory}:${process.env.PATH ?? ''}`, RUNNER_TEMP: directory, CURRENT_ARTIFACTS_FILE: metadata, ZIP_ROOT: zipRoot, ZIP_NAMES: members.map(item => item[0]).join(','), EXPECTED_REPOSITORY: 'elsoul/erpc-sdk', GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'c'.repeat(40), GH_TOKEN: 'fixture', RELEASE_USER_AGENT } })
  }
  await run()
  await writeFile(join(proofRoot, 'npm/npm-proof.json'), 'changed member')
  await assert.rejects(run())
  await writeFile(join(proofRoot, 'npm/npm-proof.json'), 'npm-proof.json')
  artifacts[0].digest = 'sha256:bad'
  await writeFile(metadata, JSON.stringify({ artifacts }))
  await assert.rejects(run())
})

test('recovery Go proof block exercises transitive checksum preparation and hostile ZIP/inventory/origin fixtures', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Verify Go proxy, checksum, origin, and exact module members')
  assert.match(block, /go mod download all/)
  const pythonCode = extractWorkflowHeredoc(workflow, 'python - "$RUNNER_TEMP/go-download.json" "$RUNNER_TEMP/go-direct-download.json" "$SOURCE_M" <<\'PY\'', 'PY')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-go-proof-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const module = 'github.com/elsoul/erpc-sdk/packages/go'
  const version = 'v0.9.1'
  const commit = '4677d67d14c8fbb17ada3ba824d1623180c6b4d9'
  const sourceFiles = { 'go.mod': `module ${module}\n\ngo 1.22\n`, LICENSE: 'MIT\n' }
  const inventoryFiles = Object.entries(sourceFiles).map(([path, contents]) => ({ path, sha256: sha256Hex(contents) }))
  const inventory = { files: inventoryFiles, inventorySha256: sha256Hex(canonicalJson(inventoryFiles)) }
  const planDir = join(directory, 'sdk-foundation-bundle')
  await mkdir(planDir)
  await writeFile(join(planDir, 'foundation-plan.json'), JSON.stringify({ goInventory: inventory }))
  const info = join(directory, 'module.info'); const gomod = join(directory, 'module.mod'); const moduleDir = join(directory, 'module-dir')
  await mkdir(moduleDir); await writeFile(info, '{}'); await writeFile(gomod, sourceFiles['go.mod'])
  const checksum = `h1:${Buffer.from('a'.repeat(32)).toString('base64')}`
  const expectedOrigin = { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: commit, Ref: 'refs/tags/packages/go/v0.9.1', Subdir: 'packages/go' }
  const makeZip = async (members, name) => {
    const zipPath = join(directory, name)
    const fixture = join(directory, `${name}.files`); await mkdir(fixture, { recursive: true })
    for (const [member, contents] of members) { const file = join(fixture, member.replaceAll('/', '_')); await writeFile(file, contents) }
    const jsonMembers = JSON.stringify(members)
    await execFileAsync('python3', ['-c', 'import json,sys,zipfile; path,root,members=sys.argv[1:]; members=json.loads(members); z=zipfile.ZipFile(path,"w"); [z.writestr(name, contents) for name,contents in members]; z.close()', zipPath, fixture, jsonMembers])
    return zipPath
  }
  const validMembers = Object.entries(sourceFiles).map(([path, contents]) => [`${module}@${version}/${path}`, contents])
  const makeReceipt = (zip, origin = expectedOrigin) => ({ Path: module, Version: version, Info: info, GoMod: gomod, Zip: zip, Dir: moduleDir, Sum: checksum, GoModSum: checksum, Origin: origin, Reuse: false })
  const runPython = async (result, direct = result, succeeds = true) => {
    const resultFile = join(directory, 'go-download.json'); const directFile = join(directory, 'go-direct-download.json')
    await writeFile(resultFile, JSON.stringify(result)); await writeFile(directFile, JSON.stringify(direct))
    const script = join(directory, 'go-proof.py'); await writeFile(script, pythonCode)
    const command = execFileAsync('python3', [script, resultFile, directFile, commit], { cwd: directory, env: { ...process.env, RUNNER_TEMP: directory, MODULE: module, VERSION: version, SOURCE_M: commit, EXPECTED_REPOSITORY: 'elsoul/erpc-sdk', PLAN_SHA256: 'a'.repeat(64), PREPARED_RUN_ID: '39862319930', PREPARED_RUN_ATTEMPT: '1', PREPARED_ARTIFACT_ID: '12461868771', GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '1' } })
    if (succeeds) await command
    else await assert.rejects(command)
  }
  const validZip = await makeZip(validMembers, 'valid.zip')
  await runPython(makeReceipt(validZip))
  const duplicateZip = await makeZip([...validMembers, validMembers[0]], 'duplicate.zip')
  await runPython(makeReceipt(duplicateZip), makeReceipt(duplicateZip), false)
  const unsafeZip = await makeZip([[`${module}@${version}/../escape`, 'bad'], ...validMembers], 'unsafe.zip')
  await runPython(makeReceipt(unsafeZip), makeReceipt(unsafeZip), false)
  const wrongInventory = await makeZip([[`${module}@${version}/go.mod`, 'wrong'], [`${module}@${version}/LICENSE`, 'MIT\n']], 'wrong-inventory.zip')
  await runPython(makeReceipt(wrongInventory), makeReceipt(wrongInventory), false)
  await runPython(makeReceipt(validZip, { ...expectedOrigin, Hash: 'c'.repeat(40) }), makeReceipt(validZip, { ...expectedOrigin, Hash: 'c'.repeat(40) }), false)
})

test('recovery Go disposable consumer reproduces the old failure and passes the extracted tidy/download-all recipe on a portable offline proxy', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const fragment = extractWorkflowFragment(workflow, 'Verify Go proxy, checksum, origin, and exact module members', 'cat > "$RUNNER_TEMP/go-consumer/main.go"')
  assert.match(fragment, /go mod tidy/)
  assert.match(fragment, /go mod download all/)
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-go-consumer-'))
  t.after(async () => { await execFileAsync('chmod', ['-R', 'u+rwX', directory]).catch(() => {}); await rm(directory, { recursive: true, force: true }) })
  const proxy = join(directory, 'proxy')
  const consumer = join(directory, 'go-consumer')
  await mkdir(consumer, { recursive: true })
  const module = 'github.com/elsoul/erpc-sdk/packages/go'
  const version = 'v0.9.1'
  const transitive = 'fixture.invalid/transitive'
  const transitiveVersion = 'v0.1.0'
  const moduleGoMod = `module ${module}\n\ngo 1.22\n\nrequire ${transitive} ${transitiveVersion}\n`
  const moduleSource = `package erpc\nimport _ "${transitive}"\n`
  const transitiveGoMod = `module ${transitive}\n\ngo 1.22\n`
  const transitiveSource = 'package transitive\nvar Value = 1\n'
  const moduleModFile = join(directory, 'module-mod'); const transitiveModFile = join(directory, 'transitive-mod')
  await writeFile(moduleModFile, moduleGoMod); await writeFile(transitiveModFile, transitiveGoMod)
  const writeProxyModuleWithMod = async (name, moduleVersion, modFile, sourceName, source) => {
    const versionDirectory = join(proxy, name, '@v')
    await mkdir(versionDirectory, { recursive: true })
    await writeFile(join(versionDirectory, 'list'), `${moduleVersion}\n`)
    await writeFile(join(versionDirectory, `${moduleVersion}.info`), JSON.stringify({ Version: moduleVersion, Time: '2026-01-01T00:00:00Z' }))
    await writeFile(join(versionDirectory, `${moduleVersion}.mod`), await readFile(modFile))
    const sourceFile = join(directory, `${sourceName}-${moduleVersion}.go`)
    await writeFile(sourceFile, source)
    await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1], "w"); z.write(sys.argv[2], sys.argv[3]); z.write(sys.argv[4], sys.argv[5]); z.close()', join(versionDirectory, `${moduleVersion}.zip`), modFile, `${name}@${moduleVersion}/go.mod`, sourceFile, `${name}@${moduleVersion}/${sourceName}`])
  }
  await writeProxyModuleWithMod(module, version, moduleModFile, 'erpc.go', moduleSource)
  await writeProxyModuleWithMod(transitive, transitiveVersion, transitiveModFile, 'transitive.go', transitiveSource)
  await writeFile(join(consumer, 'go.mod'), `module example.invalid/consumer\n\ngo 1.22\n\nrequire ${module} ${version}\n`)
  await writeFile(join(consumer, 'main.go'), `package main\nimport _ "${module}"\nfunc main() {}\n`)
  const consumerEnv = { ...process.env, RUNNER_TEMP: directory, MODULE: module, VERSION: version, GOMODCACHE: join(directory, 'modcache'), GOPROXY: `file://${proxy}`, GOSUMDB: 'off' }
  await execFileAsync('go', ['mod', 'download', 'all'], { cwd: consumer, env: consumerEnv })
  await assert.rejects(execFileAsync('go', ['run', '.'], { cwd: consumer, env: consumerEnv }), /go mod tidy|updates to go\.mod needed|missing go\.sum/i)
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + fragment], { cwd: new URL('../', import.meta.url).pathname, env: consumerEnv })
  assert.ok((await readFile(join(consumer, 'go.sum'), 'utf8')).split(/\r?\n/).filter(Boolean).length > 2)
})

test('recovery tag and Release asset blocks fail closed before writes on conflicts', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const tagBlock = extractWorkflowRunBlock(workflow, 'Create or verify lightweight tags at immutable M')
  const releaseAssetBlock = extractWorkflowRunBlock(workflow, 'Reconcile fifteen Release assets without overwrite')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-writes-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const tagBin = join(directory, 'tag-bin')
  await mkdir(tagBin)
  const tagLog = join(directory, 'tag-log')
  await writeFile(tagLog, '')
  const curl = join(tagBin, 'curl')
  await writeFile(curl, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); const out=args[args.indexOf("--output")+1]; const url=args.at(-1); const key=url.split("/").at(-1); const state=JSON.parse(fs.readFileSync(process.env.TAG_STATE)); const index=state.calls[key]||0; state.calls[key]=index+1; fs.writeFileSync(process.env.TAG_STATE,JSON.stringify(state)); if(process.env.TAG_CASE==="mismatch"){fs.writeFileSync(out,JSON.stringify({object:{sha:"d".repeat(40),type:"commit"}})); process.stdout.write("200"); process.exit(0)} if(index===0){fs.writeFileSync(out,"{}"); process.stdout.write("404")} else {fs.writeFileSync(out,JSON.stringify({object:{sha:process.env.SOURCE_M,type:"commit"}})); process.stdout.write("200")}\n')
  await chmod(curl, 0o755)
  const gh = join(tagBin, 'gh')
  await writeFile(gh, '#!/bin/sh\nif [ "$1" = api ] && [ "$2" = --method ]; then printf \'POST\\n\' >> "$TAG_LOG"; exit 0; fi\nprintf \'{"object":{"sha":"%s","type":"commit"}}\n\' "$SOURCE_M"\n')
  await chmod(gh, 0o755)
  const tagState = join(directory, 'tag-state')
  const tagEnv = { ...process.env, PATH: tagBin + ':' + (process.env.PATH ?? ''), RUNNER_TEMP: directory, SOURCE_M: '4677d67d14c8fbb17ada3ba824d1623180c6b4d9', EXPECTED_REPOSITORY: 'elsoul/erpc-sdk', FOUNDATION_TAG: 'non-rust-v0.9.1', FOUNDATION_GO_TAG: 'packages/go/v0.9.1', PLAN_SHA256: 'a'.repeat(64), PREPARED_RUN_ID: '39862319930', PREPARED_RUN_ATTEMPT: '1', PREPARED_ARTIFACT_ID: '12461868771', GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '1', RELEASE_USER_AGENT, GH_TOKEN: 'fixture', TAG_LOG: tagLog, TAG_STATE: tagState, TAG_CASE: 'success' }
  await writeFile(tagState, JSON.stringify({ calls: {} }))
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + tagBlock], { cwd: new URL('../', import.meta.url).pathname, env: tagEnv })
  assert.equal((await readFile(tagLog, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 2)
  await writeFile(tagLog, '')
  await writeFile(tagState, JSON.stringify({ calls: {} }))
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + tagBlock], { cwd: new URL('../', import.meta.url).pathname, env: { ...tagEnv, TAG_CASE: 'mismatch' } }))
  assert.equal((await readFile(tagLog, 'utf8')).trim(), '')

  const assetDirectory = join(directory, 'assets')
  const remoteDirectory = join(directory, 'remote-assets')
  const assetBin = join(directory, 'asset-bin')
  const assetLog = join(directory, 'asset-log')
  await Promise.all([mkdir(assetDirectory), mkdir(remoteDirectory), mkdir(assetBin)])
  await writeFile(assetLog, '')
  const assetNames = Array.from({ length: 15 }, (_, index) => 'asset-' + String(index + 1).padStart(2, '0') + '.txt')
  for (const name of assetNames) {
    await writeFile(join(assetDirectory, name), 'local-' + name)
    if (name !== 'asset-15.txt') await writeFile(join(remoteDirectory, name), 'local-' + name)
  }
  const assetState = join(directory, 'asset-state.json')
  await writeFile(assetState, JSON.stringify(assetNames.slice(0, 14).map((name, index) => ({ id: index + 1, name }))))
  const assetGh = join(assetBin, 'gh')
  await writeFile(assetGh, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); if(args[0]==="api"&&args.includes("--paginate")){process.stdout.write(JSON.stringify([JSON.parse(fs.readFileSync(process.env.ASSET_STATE))]));process.exit(0)} process.exit(99)\n')
  await chmod(assetGh, 0o755)
  const assetCurl = join(assetBin, 'curl')
  await writeFile(assetCurl, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); const output=args[args.indexOf("--output")+1]; const url=args.at(-1); const stateFile=process.env.ASSET_STATE; const records=JSON.parse(fs.readFileSync(stateFile)); if(args.includes("--request")&&args.includes("POST")){const file=args.find(value=>value.startsWith("@")).slice(1); const name=new URL(url).searchParams.get("name"); const id=records.length+1; fs.copyFileSync(file,process.env.REMOTE_ASSETS+"/"+name); records.push({id,name}); fs.writeFileSync(stateFile,JSON.stringify(records)); fs.appendFileSync(process.env.ASSET_LOG,"upload "+name+"\\n"); fs.writeFileSync(output,JSON.stringify({id,name,state:"uploaded",release:{id:421343859}})); process.exit(0)} const id=Number(url.split("/").at(-1)); const record=records.find(value=>value.id===id); if(!record)process.exit(44); fs.copyFileSync(process.env.REMOTE_ASSETS+"/"+record.name,output); process.exit(0)\n')
  await chmod(assetCurl, 0o755)
  const assetTemp = join(directory, 'asset-temp')
  await mkdir(assetTemp)
  const assetEnv = { ...process.env, PATH: assetBin + ':' + (process.env.PATH ?? ''), RUNNER_TEMP: assetTemp, ASSET_DIR: assetDirectory, REMOTE_ASSETS: remoteDirectory, ASSET_STATE: assetState, ASSET_LOG: assetLog, GH_TOKEN: 'fixture', REPOSITORY: 'elsoul/erpc-sdk', RELEASE_ID: '421343859', TAG: 'non-rust-v0.9.1', RELEASE_USER_AGENT, SOURCE_M: '4677d67d14c8fbb17ada3ba824d1623180c6b4d9', PLAN_SHA256: 'a'.repeat(64), PREPARED_RUN_ID: '39862319930', PREPARED_RUN_ATTEMPT: '1', PREPARED_ARTIFACT_ID: '12461868771' }
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + releaseAssetBlock], { cwd: new URL('../', import.meta.url).pathname, env: assetEnv })
  assert.equal((await readFile(assetLog, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 1)
  await writeFile(assetLog, '')
  await writeFile(join(remoteDirectory, 'asset-01.txt'), 'conflict')
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + releaseAssetBlock], { cwd: new URL('../', import.meta.url).pathname, env: assetEnv }))
  assert.equal((await readFile(assetLog, 'utf8')).trim(), '')
})

test('all five recovery artifact ZIP requests reject old media type and follow a real local redirect with the JSON media type', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const requests = extractWorkflowCurlInvocations(workflow).filter(invocation => invocation.includes('/actions/artifacts/') && invocation.includes('/zip'))
  assert.equal(requests.length, 5)
  for (const request of requests) assert.match(request, /Accept: application\/vnd\.github\+json/)
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-http-415-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const zipFile = join(directory, 'fixture.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("npm-proof.json", "fixture-proof"); z.close()', zipFile])
  const zipBytes = await readFile(zipFile)
  const zipDigest = sha256Hex(zipBytes)
  const received = []
  const server = createServer((request, response) => {
    received.push({ path: request.url, accept: request.headers.accept })
    if (request.url === '/fixture.zip') {
      response.writeHead(200, { 'content-type': 'application/zip', 'content-length': zipBytes.length })
      response.end(zipBytes)
      return
    }
    if (request.headers.accept !== 'application/vnd.github+json') {
      response.writeHead(415, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ message: 'unsupported Accept' }))
      return
    }
    response.writeHead(302, { location: '/fixture.zip' })
    response.end()
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => server.close())
  const port = server.address().port
  const baseEnv = { ...process.env, RUNNER_TEMP: directory, EXPECTED_REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY: 'elsoul/erpc-sdk', RELEASE_USER_AGENT, GH_TOKEN: 'fixture-token', artifact_id: '12468544754', RECEIPT_ARTIFACT_ID: '12468544754', AGGREGATE_ARTIFACT_ID: '12468544754', snapshot_receipts_artifact: '12468544754', REPOSITORY: 'elsoul/erpc-sdk' }
  for (let index = 0; index < requests.length; index += 1) {
    const corrected = requests[index].replaceAll('https://api.github.com', `http://127.0.0.1:${port}`)
    const output = join(directory, `corrected-${index}.zip`)
    const replaceVariables = value => value
      .replace(/--output "\$RUNNER_TEMP\/[^" ]+"/, `--output "${output}"`)
      .replaceAll('"$recovery_zip"', `"${output}"`)
      .replaceAll('$snapshot_receipts_artifact', '12468544754')
    const oldHeader = replaceVariables(corrected).replaceAll('application/vnd.github+json', 'application/zip')
    await assert.rejects(execFileAsync('bash', ['-c', `set -euo pipefail\n${oldHeader}`], { cwd: new URL('../', import.meta.url).pathname, env: baseEnv }), /Command failed|exit code: 22/)
    const runnable = replaceVariables(corrected)
    await execFileAsync('bash', ['-c', `set -euo pipefail\n${runnable}`], { cwd: new URL('../', import.meta.url).pathname, env: baseEnv })
    assert.equal(sha256Hex(await readFile(output)), zipDigest)
  }
  const apiRequests = received.filter(item => item.path.includes('/actions/artifacts/'))
  assert.equal(apiRequests.filter(item => item.accept === 'application/zip').length, 5)
  assert.equal(apiRequests.filter(item => item.accept === 'application/vnd.github+json').length, 5)
  const tampered = Buffer.from(zipBytes); tampered[tampered.length - 1] ^= 1
  assert.notEqual(sha256Hex(tampered), zipDigest)
})

test('the release finalizer waits for the record of a file that was just uploaded', async t => {
  const workflow = await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Bind all actual receipt and snapshot artifact IDs')
  const run = async misses => {
    const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-artifact-record-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const commit = '4'.repeat(40)
    const families = ['npm', 'pypi', 'rubygems', 'rust', 'tag', 'go']
    const names = { ...Object.fromEntries(families.map((family, index) => [index + 1, `release-set-${family}-proof-77-1`])), 7: 'release-set-proof-receipts-77-1' }
    await writeFile(join(directory, 'names.json'), JSON.stringify(names))
    await mkdir(join(directory, 'release-set-receipts'))
    for (const family of families) await writeFile(join(directory, 'release-set-receipts', `${family}-proof.json`), '{}\n')
    await writeFile(join(directory, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs')
const id = process.argv.at(-1).split('/').at(-1)
const seen = process.env.RUNNER_TEMP + '/seen-' + id
fs.appendFileSync(seen, '.')
if (fs.statSync(seen).size <= Number(process.env.MISSES)) { console.error('gh: Not Found (HTTP 404)'); process.exit(1) }
const names = JSON.parse(fs.readFileSync(process.env.RUNNER_TEMP + '/names.json', 'utf8'))
console.log(JSON.stringify({ id: Number(id), name: names[id], expired: false, workflow_run: { id: 77, head_sha: process.env.EXPECTED_COMMIT }, digest: 'sha256:' + 'a'.repeat(64), size_in_bytes: 1 }))
`)
    await writeFile(join(directory, 'sleep'), '#!/bin/sh\nexit 0\n')
    await Promise.all(['gh', 'sleep'].map(name => chmod(join(directory, name), 0o755)))
    const ids = Object.fromEntries(['NPM_RECEIPT_ID', 'PYPI_RECEIPT_ID', 'RUBYGEMS_RECEIPT_ID', 'RUST_RECEIPT_ID', 'TAG_RECEIPT_ID', 'GO_RECEIPT_ID', 'SNAPSHOT_ID'].map((name, index) => [name, String(index + 1)]))
    await execFileAsync('bash', ['-c', block], { env: { ...process.env, ...ids, PATH: `${directory}:${process.env.PATH ?? ''}`, RUNNER_TEMP: directory, REPOSITORY: 'elsoul/erpc-sdk', EXPECTED_COMMIT: commit, GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1', MISSES: String(misses) } })
    return JSON.parse(await readFile(join(directory, 'release-set-snapshot-binding.json'), 'utf8'))
  }
  assert.equal((await run(2)).artifactId, '7')
  await assert.rejects(run(100), /HTTP 404/)
  // The run above covers one step. The two others that read a fresh record use the same function, and nothing else.
  const waiting = name => {
    const [before, after] = extractWorkflowRunBlock(workflow, name).split("<<'NODE'")[0].split('artifact_meta() {')
    assert.ok(after, `${name} does not wait`)
    const end = after.indexOf('\n}\n')
    assert.doesNotMatch(before + after.slice(end), /gh api/, `${name} reads a record without waiting`)
    return after.slice(0, end)
  }
  const expected = waiting('Bind all actual receipt and snapshot artifact IDs')
  for (const name of ['Authenticate original package receipt ZIPs before tag effects', 'Build exact Release asset descriptor from prepared bytes']) assert.equal(waiting(name), expected)
})

test('final Release draft lookup paginates to the approved numeric ID and rejects missing, ambiguous, wrong, and error listings', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Resolve and validate the existing draft Release by numeric ID')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-draft-lookup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const gh = join(directory, 'gh')
  const calls = join(directory, 'calls')
  await writeFile(calls, '')
  await writeFile(gh, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); fs.appendFileSync(process.env.CALLS,JSON.stringify(args)+"\\n"); const endpoint=args.find(value=>value.includes("/releases")); const makeRelease=()=>{const mode=process.env.DRAFT_CASE; const release={id:mode==="wrong-id"?999:421343859,tag_name:"non-rust-v0.9.1",name:"SDK release state: non-Rust 0.9.1 / Rust 0.10.0",body:"APPROVED\\n",target_commitish:"4677d67d14c8fbb17ada3ba824d1623180c6b4d9",prerelease:false,draft:true}; if(mode==="wrong-body")release.body="WRONG\\n"; if(mode==="wrong-title")release.name="wrong title"; if(mode==="wrong-source")release.target_commitish="wrong"; if(mode==="wrong-prerelease")release.prerelease=true; if(mode==="published")release.draft=false; return release}; if(args.includes("--paginate")){if(process.env.DRAFT_CASE==="error")process.exit(42); const match=makeRelease(); process.stdout.write(process.env.DRAFT_CASE==="missing"?"[[]]":process.env.DRAFT_CASE==="ambiguous"?JSON.stringify([[match],[match]]):JSON.stringify([[],[match]])); process.exit(0)} if(endpoint?.endsWith("/releases/421343859")){process.stdout.write(JSON.stringify(makeRelease()));process.exit(0)} process.exit(41)\n')
  await chmod(gh, 0o755)
  const body = join(directory, 'body.md')
  const plan = join(directory, 'plan.json')
  await writeFile(body, 'APPROVED\n')
  await writeFile(plan, JSON.stringify({ githubRelease: { body: 'APPROVED\n', bodySha256: sha256Hex('APPROVED\n') } }))
  const baseEnv = { ...process.env, PATH: directory + ':' + (process.env.PATH ?? ''), RUNNER_TEMP: directory, CALLS: calls, DRAFT_CASE: 'success', GH_TOKEN: 'fixture', REPOSITORY: 'elsoul/erpc-sdk', TAG: 'non-rust-v0.9.1', EXPECTED_COMMIT: '4677d67d14c8fbb17ada3ba824d1623180c6b4d9', BODY_FILE: body, PLAN_FILE: plan, FOUNDATION_RELEASE_TITLE: 'SDK release state: non-Rust 0.9.1 / Rust 0.10.0', GITHUB_OUTPUT: join(directory, 'output') }
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env: baseEnv })
  assert.match(await readFile(join(directory, 'output'), 'utf8'), /release_id=421343859/)
  for (const draftCase of ['missing', 'ambiguous', 'wrong-id', 'wrong-body', 'wrong-title', 'wrong-source', 'wrong-prerelease', 'error']) await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env: { ...baseEnv, DRAFT_CASE: draftCase } }))
  assert.equal((await readFile(calls, 'utf8')).includes('releases/tags/'), false)
})

test('final numeric-ID publication block patches only the approved draft and rejects ID substitution', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Publish the matching draft and verify the final immutable Release')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-draft-publish-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const body = join(directory, 'body.md')
  const calls = join(directory, 'calls')
  await writeFile(body, 'APPROVED\n')
  await writeFile(calls, '')
  const assetDirectory = join(directory, 'assets')
  await mkdir(assetDirectory)
  const assetNames = Array.from({ length: 15 }, (_, index) => 'asset-' + String(index + 1).padStart(2, '0') + '.txt')
  for (const name of assetNames) await writeFile(join(assetDirectory, name), name + '\n')
  const patches = join(directory, 'patches')
  await writeFile(patches, '')
  const verifiedAssetReceipt = join(directory, 'verified-assets.json')
  const recordedAssets = assetNames.map((name, index) => ({ id: index + 1, name, sha256: sha256Hex(name + '\n') }))
  await writeFile(verifiedAssetReceipt, JSON.stringify({ releaseId: 421343859, assets: recordedAssets }))
  const gh = join(directory, 'gh')
  await writeFile(gh, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); const endpoint=args.find(value=>value.includes("/releases/")); const baseAssets=Array.from({length:15},(_,i)=>({id:i+1,name:"asset-"+String(i+1).padStart(2,"0")+".txt"})); const getAssets=()=>{const assets=baseAssets.map(asset=>({...asset})); if(process.env.PUBLISH_CASE==="swapped-id"){assets[0].id=2; assets[1].id=1} return assets}; fs.appendFileSync(process.env.CALLS,JSON.stringify(args)+"\\n"); if(args.includes("--paginate")){process.stdout.write(JSON.stringify([getAssets()]));process.exit(0)} if(args.includes("--method")&&args.includes("PATCH")){let data="";process.stdin.on("data",chunk=>data+=chunk);process.stdin.on("end",()=>{if(data!=="{\\"draft\\":false,\\"make_latest\\":\\"false\\"}")process.exit(43);fs.appendFileSync(process.env.PATCHES,"PATCH\\n");fs.writeFileSync(process.env.STATE,"published");process.stdout.write(JSON.stringify({id:421343859}));});return} if(endpoint?.endsWith("/releases/421343859")){const mode=process.env.PUBLISH_CASE; const release={id:421343859,draft:!fs.existsSync(process.env.STATE),make_latest:false,tag_name:"non-rust-v0.9.1",name:"SDK release state: non-Rust 0.9.1 / Rust 0.10.0",body:"APPROVED\\n",target_commitish:"4677d67d14c8fbb17ada3ba824d1623180c6b4d9",prerelease:false,assets:getAssets()}; if(mode==="body")release.body="wrong\\n"; if(mode==="source")release.target_commitish="wrong"; if(mode==="prerelease")release.prerelease=true; if(mode==="assets")release.assets=release.assets.slice(0,14); process.stdout.write(JSON.stringify(release));process.exit(0)} process.exit(42)\n')
  await chmod(gh, 0o755)
  const curl = join(directory, 'curl')
  await writeFile(curl, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); const output=args[args.indexOf("--output")+1]; const url=args.at(-1); const id=Number(url.split("/").at(-1)); const name="asset-"+String(id).padStart(2,"0")+".txt"; if((process.env.PUBLISH_CASE==="changed-pre"||process.env.PUBLISH_CASE==="changed-post"&&fs.existsSync(process.env.STATE))&&id===1)fs.writeFileSync(output,"changed after publication\\n"); else fs.copyFileSync(process.env.ASSET_DIR+"/"+name,output); process.exit(0)\n')
  await chmod(curl, 0o755)
  const env = { ...process.env, PATH: directory + ':' + (process.env.PATH ?? ''), RUNNER_TEMP: directory, CALLS: calls, PATCHES: patches, STATE: join(directory, 'published'), PUBLISH_CASE: 'success', GH_TOKEN: 'fixture', RELEASE_USER_AGENT, REPOSITORY: 'elsoul/erpc-sdk', RELEASE_ID: '421343859', TAG: 'non-rust-v0.9.1', BODY_FILE: body, ASSET_DIR: assetDirectory, VERIFIED_ASSET_RECEIPT: verifiedAssetReceipt }
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env })
  assert.match(await readFile(calls, 'utf8'), /releases\/421343859/)
  assert.equal((await readFile(patches, 'utf8')).trim(), 'PATCH')
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env })
  assert.equal((await readFile(patches, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 1)
  const swappedDirectory = join(directory, 'swapped-publish')
  await mkdir(swappedDirectory)
  await writeFile(patches, '')
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], {
    cwd: new URL('../', import.meta.url).pathname,
    env: { ...env, PUBLISH_CASE: 'swapped-id', RUNNER_TEMP: swappedDirectory, STATE: join(swappedDirectory, 'published') },
  }))
  assert.equal((await readFile(patches, 'utf8')).trim(), '')
  await writeFile(patches, '')
  const changedPreDirectory = join(directory, 'changed-pre-publish')
  await mkdir(changedPreDirectory)
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], {
    cwd: new URL('../', import.meta.url).pathname,
    env: { ...env, PUBLISH_CASE: 'changed-pre', RUNNER_TEMP: changedPreDirectory, STATE: join(changedPreDirectory, 'published') },
  }))
  assert.equal((await readFile(patches, 'utf8')).trim(), '')
  const changedDirectory = join(directory, 'changed-post-publish')
  await mkdir(changedDirectory)
  await writeFile(patches, '')
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], {
    cwd: new URL('../', import.meta.url).pathname,
    env: { ...env, PUBLISH_CASE: 'changed-post', RUNNER_TEMP: changedDirectory, STATE: join(changedDirectory, 'published') },
  }))
  assert.equal((await readFile(patches, 'utf8')).trim(), 'PATCH')
  await assert.rejects(readFile(join(changedDirectory, 'final-release-proof.json')))
  for (const publishCase of ['body', 'source', 'prerelease', 'assets']) {
    await writeFile(patches, '')
    await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], {
      cwd: new URL('../', import.meta.url).pathname,
      env: { ...env, PUBLISH_CASE: publishCase, STATE: join(directory, `published-${publishCase}`) },
    }))
    assert.equal((await readFile(patches, 'utf8')).trim(), '')
  }
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], {
    cwd: new URL('../', import.meta.url).pathname,
    env: { ...env, RELEASE_ID: '421343858', STATE: join(directory, 'published-wrong-id') },
  }))
})

test('final numeric-ID asset block handles partial assets idempotently and stops before upload on a late conflict', async t => {
  const workflow = await readFile(new URL('../.github/workflows/reconcile-foundation.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Reconcile fifteen Release assets without overwrite')
  assert.match(block, /foundation-proof-manifest\.json/)
  assert.match(block, /snapshot_receipts_artifact/)
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-recovery-final-assets-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const assetDirectory = join(directory, 'assets')
  const remoteDirectory = join(directory, 'remote')
  const bin = join(directory, 'bin')
  const log = join(directory, 'uploads.log')
  const requests = join(directory, 'requests.log')
  const state = join(directory, 'remote.json')
  await Promise.all([mkdir(assetDirectory), mkdir(remoteDirectory), mkdir(bin)])
  await writeFile(log, '')
  await writeFile(requests, '')
  const names = Array.from({ length: 15 }, (_, i) => 'asset-' + String(i + 1).padStart(2, '0') + '.txt')
  const remoteRecords = []
  for (const [index, name] of names.entries()) {
    await writeFile(join(assetDirectory, name), 'local-' + name)
    if (index < 14) { await writeFile(join(remoteDirectory, name), 'local-' + name); remoteRecords.push({ id: index + 1, name }) }
  }
  await writeFile(state, JSON.stringify(remoteRecords))
  const gh = join(bin, 'gh')
  await writeFile(gh, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); if(args[0]==="api"&&args.includes("--paginate")){process.stdout.write(JSON.stringify([JSON.parse(fs.readFileSync(process.env.REMOTE_STATE))]));process.exit(0)} process.exit(99)\n')
  await chmod(gh, 0o755)
  const curl = join(bin, 'curl')
  await writeFile(curl, '#!/usr/bin/env node\n' +
    'const fs=require("node:fs"); const args=process.argv.slice(2); fs.appendFileSync(process.env.REQUESTS,JSON.stringify(args)+"\\n"); const out=args[args.indexOf("--output")+1]; const url=args.at(-1); if(args.includes("--request")&&args.includes("POST")){const file=args.find(x=>x.startsWith("@")).slice(1); const name=new URL(url).searchParams.get("name"); const records=JSON.parse(fs.readFileSync(process.env.REMOTE_STATE)); const id=records.length+1; fs.copyFileSync(file,process.env.REMOTE_DIR+"/"+name); records.push({id,name}); fs.writeFileSync(process.env.REMOTE_STATE,JSON.stringify(records)); fs.appendFileSync(process.env.UPLOAD_LOG,name+"\\n"); fs.writeFileSync(out,JSON.stringify({id,name,state:"uploaded",release:{id:421343859}})); process.stdout.write(""); process.exit(0)} const id=Number(url.split("/").at(-1)); const records=JSON.parse(fs.readFileSync(process.env.REMOTE_STATE)); const record=records.find(x=>x.id===id); fs.copyFileSync(process.env.REMOTE_DIR+"/"+record.name,out); process.stdout.write("");\n')
  await chmod(curl, 0o755)
  const env = { ...process.env, PATH: bin + ':' + (process.env.PATH ?? ''), RUNNER_TEMP: directory, REPOSITORY: 'elsoul/erpc-sdk', RELEASE_ID: '421343859', TAG: 'non-rust-v0.9.1', ASSET_DIR: assetDirectory, REMOTE_STATE: state, REMOTE_DIR: remoteDirectory, UPLOAD_LOG: log, REQUESTS: requests, GH_TOKEN: 'fixture', RELEASE_USER_AGENT, SOURCE_M: '4677d67d14c8fbb17ada3ba824d1623180c6b4d9', FOUNDATION_PLAN_SHA256: 'a'.repeat(64), FOUNDATION_PREPARED_RUN_ID: '39862319930', FOUNDATION_PREPARED_RUN_ATTEMPT: '1', FOUNDATION_PREPARED_ARTIFACT_ID: '12461868771' }
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env })
  assert.equal((await readFile(log, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 1)
  const verifiedReceipt = JSON.parse(await readFile(join(directory, 'verified-release-assets.json'), 'utf8'))
  assert.equal(verifiedReceipt.releaseId, 421343859)
  assert.deepEqual(verifiedReceipt.assets.map(asset => asset.name).sort(), names)
  assert.ok(verifiedReceipt.assets.every(asset => Number.isSafeInteger(asset.id) && /^[0-9a-f]{64}$/.test(asset.sha256)))
  const requestArgs = (await readFile(requests, 'utf8')).trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  const post = requestArgs.find(arguments_ => arguments_.includes('--request') && arguments_.includes('POST'))
  assert.ok(post)
  assert.equal(post.includes('--location'), false)
  assert.equal(post.includes('--retry'), false)
  assert.ok(post.includes('Accept: application/vnd.github+json'))
  assert.ok(post.includes('Content-Type: application/octet-stream'))
  assert.ok(post.some(value => value === 'https://uploads.github.com/repos/elsoul/erpc-sdk/releases/421343859/assets?name=asset-15.txt'))
  assert.deepEqual(await readFile(join(remoteDirectory, 'asset-15.txt')), await readFile(join(assetDirectory, 'asset-15.txt')))
  assert.ok(requestArgs.filter(arguments_ => arguments_.includes('Accept: application/octet-stream')).every(arguments_ => arguments_.some(value => value.startsWith('https://api.github.com/repos/elsoul/erpc-sdk/releases/assets/'))))
  await writeFile(log, '')
  await execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env })
  assert.equal((await readFile(log, 'utf8')).trim(), '')
  await writeFile(state, JSON.stringify([...remoteRecords, { id: 99, name: 'unexpected.txt' }]))
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env }))
  assert.equal((await readFile(log, 'utf8')).trim(), '')
  await writeFile(state, JSON.stringify([...remoteRecords, { id: 99, name: 'asset-01.txt' }]))
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env }))
  assert.equal((await readFile(log, 'utf8')).trim(), '')
  await writeFile(state, JSON.stringify(remoteRecords))
  await writeFile(join(remoteDirectory, 'asset-01.txt'), 'late conflict')
  await assert.rejects(execFileAsync('bash', ['-c', 'set -euo pipefail\n' + block], { cwd: new URL('../', import.meta.url).pathname, env }))
  assert.equal((await readFile(log, 'utf8')).trim(), '')
})
