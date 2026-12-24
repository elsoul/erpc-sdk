// The six receipts of a release set, for the four registries, the tags and the Go module, and the
// manifest that binds them.

import {
  canonicalJson,
  fail,
  isGemVersion,
  releaseSetKeys,
  releaseSetMemberSet,
  releaseSetObject,
  requireArchiveSha,
  requireEqual,
  requireFuturePositiveId,
  requireSha,
  sha256Hex,
} from './checks.mjs'
import {
  EXPECTED_REPOSITORY,
  EXPECTED_REPOSITORY_ID,
  RELEASE_SET_RECEIPT_FILENAMES,
  RELEASE_SET_WORKFLOW,
} from './constants.mjs'
import { goOriginRefDecision } from './go-observer.mjs'
import { releaseSetPlanDigest, validateReleaseSetPlan } from './plan.mjs'
import {
  releaseSetArtifactBinding,
  releaseSetPreparationTuple,
  releaseSetReceiptArtifactName,
  releaseSetSnapshotArtifactName,
} from './workflow-artifacts.mjs'

const releaseSetManifestKeys = [
  'schemaVersion', 'kind', 'repository', 'repositoryId', 'sourceCommit', 'versions',
  'planSha256', 'preparation', 'snapshot', 'receipts', 'receiptArtifacts', 'state',
]

const releaseSetTagRead = (value, label) => {
  releaseSetKeys(value, ['ref', 'type', 'sha', 'recheck'], label)
  requireEqual(value.type, 'commit', `${label} type mismatch`)
  requireSha(value.sha, `${label} commit`)
  releaseSetKeys(value.recheck, ['ref', 'type', 'sha'], `${label} recheck`)
  requireEqual(value.recheck.ref, value.ref, `${label} recheck ref mismatch`)
  requireEqual(value.recheck.type, 'commit', `${label} recheck type mismatch`)
  requireEqual(value.recheck.sha, value.sha, `${label} recheck commit mismatch`)
  return value
}

export const releaseSetReceiptObserver = (value, label, plan) => {
  releaseSetKeys(value, ['runId', 'runAttempt', 'workflowPath', 'sourceCommit'], label)
  requireFuturePositiveId(value.runId, `${label} run ID`)
  requireFuturePositiveId(value.runAttempt, `${label} attempt`)
  requireEqual(value.workflowPath, RELEASE_SET_WORKFLOW, `${label} workflow mismatch`)
  requireEqual(value.sourceCommit, plan.sourceCommit, `${label} source mismatch`)
  return { repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID, workflowPath: RELEASE_SET_WORKFLOW, sourceCommit: value.sourceCommit, runId: String(value.runId), runAttempt: String(value.runAttempt), ref: 'refs/heads/main', event: 'workflow_dispatch' }
}

const releaseSetReceiptCommon = (receipt, kind, plan, preparation) => {
  releaseSetObject(receipt, `${kind} release receipt`)
  for (const key of ['schemaVersion', 'kind', 'state', 'repository', 'repositoryId', 'planSha256', 'preparation', 'observer', 'auth', 'observedAt']) if (!Object.hasOwn(receipt, key)) fail(`${kind} release receipt is missing ${key}`)
  requireEqual(receipt.schemaVersion, 1, `${kind} receipt schema mismatch`)
  requireEqual(receipt.kind, kind, `${kind} receipt kind mismatch`)
  requireEqual(receipt.state, 'observed', `${kind} receipt state is incomplete`)
  requireEqual(receipt.repository, EXPECTED_REPOSITORY, `${kind} receipt repository mismatch`)
  requireEqual(String(receipt.repositoryId), EXPECTED_REPOSITORY_ID, `${kind} receipt repository ID mismatch`)
  requireEqual(receipt.planSha256, releaseSetPlanDigest(plan), `${kind} receipt plan mismatch`)
  const checkedPreparation = releaseSetPreparationTuple(receipt.preparation, `${kind} receipt preparation`)
  requireEqual(canonicalJson(checkedPreparation), canonicalJson(releaseSetPreparationTuple(preparation, `${kind} expected preparation`)), `${kind} receipt preparation mismatch`)
  const observer = releaseSetReceiptObserver(receipt.observer, `${kind} receipt observer`, plan)
  releaseSetKeys(receipt.auth, ['requested', 'uploadAttempted'], `${kind} receipt auth`)
  requireEqual(receipt.auth.requested, false, `${kind} receipt requested credentials`)
  requireEqual(receipt.auth.uploadAttempted, false, `${kind} receipt attempted an upload`)
  if (typeof receipt.observedAt !== 'string' || Number.isNaN(Date.parse(receipt.observedAt))) fail(`${kind} receipt timestamp is invalid`)
  return { observer, preparation: checkedPreparation }
}

const releaseSetExpectedGoInventory = plan => Object.fromEntries(plan.go.inventory.files.map(file => [file.path, file.sha256]))

export const releaseSetValidateReceipt = (receipt, filename, { plan, preparation }) => {
  const artifactByKind = Object.fromEntries(plan.artifacts.map(artifact => [artifact.kind, artifact]))
  if (filename === 'npm-proof.json') {
    releaseSetKeys(receipt, ['schemaVersion', 'kind', 'state', 'repository', 'repositoryId', 'planSha256', 'preparation', 'observer', 'auth', 'observedAt', 'descriptor', 'registry', 'publisher', 'provenance', 'toolVersions', 'consumer'], 'npm receipt')
    releaseSetReceiptCommon(receipt, 'npm-public-observation', plan, preparation)
    releaseSetKeys(receipt.descriptor, ['kind', 'filename', 'name', 'version', 'expectedSha256', 'observedSha256', 'observedSRI'], 'npm receipt descriptor')
    const expected = artifactByKind.npm
    requireEqual(receipt.descriptor.kind, expected.kind, 'npm receipt descriptor kind mismatch')
    requireEqual(receipt.descriptor.filename, expected.filename, 'npm receipt descriptor filename mismatch')
    requireEqual(receipt.descriptor.name, expected.name, 'npm receipt descriptor name mismatch')
    requireEqual(receipt.descriptor.version, expected.version, 'npm receipt descriptor version mismatch')
    requireEqual(receipt.descriptor.expectedSha256, expected.sha256, 'npm receipt prepared digest mismatch')
    requireEqual(receipt.descriptor.observedSha256, expected.sha256, 'npm receipt observed digest mismatch')
    releaseSetKeys(receipt.publisher, ['repository', 'repositoryId', 'sourceCommit', 'workflowPath', 'ref', 'event', 'environment', 'publisherRunId', 'publisherAttempt', 'invocation'], 'npm receipt publisher')
    requireEqual(receipt.publisher.repository, EXPECTED_REPOSITORY, 'npm receipt publisher repository mismatch')
    requireEqual(String(receipt.publisher.repositoryId), EXPECTED_REPOSITORY_ID, 'npm receipt publisher repository ID mismatch')
    requireEqual(receipt.publisher.sourceCommit, plan.sourceCommit, 'npm receipt publisher source mismatch')
    requireEqual(receipt.publisher.workflowPath, RELEASE_SET_WORKFLOW, 'npm receipt publisher workflow mismatch')
    requireEqual(receipt.publisher.ref, 'refs/heads/main', 'npm receipt publisher ref mismatch')
    requireEqual(receipt.publisher.event, 'workflow_dispatch', 'npm receipt publisher event mismatch')
    requireEqual(receipt.publisher.environment, 'npm', 'npm receipt publisher environment mismatch')
    requireFuturePositiveId(receipt.publisher.publisherRunId, 'npm receipt publisher run ID')
    requireFuturePositiveId(receipt.publisher.publisherAttempt, 'npm receipt publisher attempt')
    requireEqual(receipt.provenance?.invocation, receipt.publisher.invocation, 'npm receipt invocation mismatch')
    requireEqual(receipt.provenance?.certificateClaims?.['1.3.6.1.4.1.57264.1.13'], plan.sourceCommit, 'npm receipt provenance source mismatch')
    requireEqual(receipt.provenance?.certificateClaims?.['1.3.6.1.4.1.57264.1.20'], 'workflow_dispatch', 'npm receipt provenance event mismatch')
    requireEqual(receipt.provenance?.certificateClaims?.['1.3.6.1.4.1.57264.1.21'], receipt.publisher.invocation, 'npm receipt provenance invocation mismatch')
    if (receipt.consumer?.audit?.exitCode !== 0 || receipt.consumer?.audit?.invalid !== 0 || receipt.consumer?.audit?.missing !== 0 || !(receipt.consumer?.audit?.verifiedTargetCount > 0) || receipt.consumer?.smoke?.exitCodes?.install !== 0 || receipt.consumer?.smoke?.exitCodes?.require !== 0 || receipt.consumer?.smoke?.exitCodes?.import !== 0) fail('npm receipt consumer proof is incomplete')
  } else if (filename === 'pypi-proof.json') {
    releaseSetKeys(receipt, ['schemaVersion', 'kind', 'state', 'complete', 'repository', 'repositoryId', 'planSha256', 'preparation', 'observer', 'auth', 'observedAt', 'version', 'publishers', 'metadata', 'files', 'consumers'], 'PyPI receipt')
    releaseSetReceiptCommon(receipt, 'pypi-public-observation', plan, preparation)
    requireEqual(receipt.complete, true, 'PyPI receipt is incomplete')
    requireEqual(receipt.version, plan.versions.nonRustVersion, 'PyPI receipt version mismatch')
    const expectedFiles = new Map(plan.artifacts.filter(artifact => artifact.kind.startsWith('pypi')).map(artifact => [artifact.filename, artifact]))
    if (!Array.isArray(receipt.files) || receipt.files.length !== expectedFiles.size || !receipt.publishers || typeof receipt.publishers !== 'object') fail('PyPI receipt file set is incomplete')
    const seen = new Set()
    for (const file of receipt.files) {
      releaseSetKeys(file, ['filename', 'kind', 'url', 'sha256', 'provenanceUrl', 'certificateClaims', 'environmentClaimsPresent', 'subject', 'publisher'], 'PyPI receipt file')
      if (seen.has(file.filename) || !expectedFiles.has(file.filename)) fail('PyPI receipt file set is invalid')
      seen.add(file.filename)
      requireEqual(file.sha256, expectedFiles.get(file.filename).sha256, `PyPI receipt ${file.filename} digest mismatch`)
      requireEqual(receipt.publishers[file.filename] !== undefined, true, `PyPI receipt ${file.filename} publisher missing`)
      requireEqual(canonicalJson(file.publisher), canonicalJson(receipt.publishers[file.filename]), `PyPI receipt ${file.filename} publisher mismatch`)
    }
    if (seen.size !== expectedFiles.size || receipt.consumers?.wheel?.exitCode !== 0 || receipt.consumers?.sdist?.exitCode !== 0) fail('PyPI receipt consumer proof is incomplete')
  } else if (filename === 'rubygems-proof.json') {
    releaseSetKeys(receipt, ['schemaVersion', 'kind', 'state', 'complete', 'repository', 'repositoryId', 'planSha256', 'preparation', 'observer', 'auth', 'observedAt', 'version', 'metadata', 'download', 'archive', 'consumers'], 'RubyGems receipt')
    releaseSetReceiptCommon(receipt, 'rubygems-public-observation', plan, preparation)
    requireEqual(receipt.complete, true, 'RubyGems receipt is incomplete')
    requireEqual(receipt.version, plan.versions.nonRustVersion, 'RubyGems receipt version mismatch')
    const expected = artifactByKind.rubygems
    requireEqual(receipt.archive?.filename, expected.filename, 'RubyGems receipt filename mismatch')
    requireEqual(receipt.archive?.sha256, expected.sha256, 'RubyGems receipt digest mismatch')
    if (!Array.isArray(receipt.archive?.members)) fail('RubyGems receipt member evidence is missing')
    releaseSetMemberSet(receipt.archive.members, expected.files, 'RubyGems receipt archive')
    for (const runtime of ['ruby31', 'ruby34']) {
      const proof = receipt.consumers?.[runtime]
      if (proof?.exitCode !== 0 || !isGemVersion(proof.base64Version) || !isGemVersion(proof.digestKeccakVersion) || !Array.isArray(proof.nativeExtensionFiles) || proof.nativeExtensionFiles.length === 0) fail(`RubyGems receipt ${runtime} consumer proof is incomplete`)
    }
  } else if (filename === 'rust-proof.json') {
    releaseSetKeys(receipt, ['schemaVersion', 'kind', 'state', 'complete', 'repository', 'repositoryId', 'planSha256', 'preparation', 'observer', 'auth', 'observedAt', 'registry', 'mode', 'version', 'metadata', 'download', 'archive'], 'Rust receipt')
    releaseSetReceiptCommon(receipt, 'rust-artifact-observation', plan, preparation)
    requireEqual(receipt.complete, true, 'Rust receipt is incomplete')
    requireEqual(receipt.registry, 'crates.io', 'Rust receipt registry mismatch')
    requireEqual(receipt.mode, plan.rust.mode, 'Rust receipt mode mismatch')
    requireEqual(receipt.version, plan.rust.version, 'Rust receipt version mismatch')
    requireEqual(receipt.metadata?.checksum, plan.rust.sha256, 'Rust receipt metadata checksum mismatch')
    requireEqual(receipt.metadata?.yanked, false, 'Rust receipt yanked state mismatch')
    requireEqual(receipt.download?.sha256, plan.rust.sha256, 'Rust receipt download digest mismatch')
    requireEqual(receipt.archive?.sha256, plan.rust.sha256, 'Rust receipt archive digest mismatch')
    if (plan.rust.reuse?.sizeInBytes !== undefined) requireEqual(receipt.download?.sizeInBytes, plan.rust.reuse.sizeInBytes, 'Rust receipt download size mismatch')
    if (plan.rust.mode === 'reuse') requireEqual(receipt.archive?.sourceCommit, plan.rust.sourceCommit, 'Rust receipt reuse source mismatch')
  } else if (filename === 'tag-proof.json') {
    releaseSetKeys(receipt, ['schemaVersion', 'kind', 'state', 'complete', 'repository', 'repositoryId', 'planSha256', 'preparation', 'observer', 'auth', 'observedAt', 'tags'], 'Tag receipt')
    releaseSetReceiptCommon(receipt, 'tag-public-observation', plan, preparation)
    requireEqual(receipt.complete, true, 'Tag receipt is incomplete')
    releaseSetTagRead(receipt.tags?.release, 'Release tag receipt')
    releaseSetTagRead(receipt.tags?.go, 'Go tag receipt')
    requireEqual(receipt.tags.release.ref, `refs/tags/${plan.tags.release}`, 'Release tag receipt ref mismatch')
    requireEqual(receipt.tags.go.ref, `refs/tags/${plan.tags.go}`, 'Go tag receipt ref mismatch')
    requireEqual(receipt.tags.release.sha, plan.sourceCommit, 'Release tag receipt source mismatch')
    requireEqual(receipt.tags.go.sha, plan.sourceCommit, 'Go tag receipt source mismatch')
  } else if (filename === 'go-proof.json') {
    releaseSetKeys(receipt, ['schemaVersion', 'kind', 'state', 'complete', 'repository', 'repositoryId', 'registry', 'module', 'version', 'tag', 'sourceCommit', 'planSha256', 'preparation', 'observer', 'tooling', 'proxy', 'direct', 'auth', 'observedAt'], 'Go receipt')
    releaseSetReceiptCommon(receipt, 'go-public-observation', plan, preparation)
    requireEqual(receipt.complete, true, 'Go receipt is incomplete')
    requireEqual(receipt.module, plan.go.module, 'Go receipt module mismatch')
    requireEqual(receipt.version, plan.go.version, 'Go receipt version mismatch')
    requireEqual(receipt.sourceCommit, plan.sourceCommit, 'Go receipt source mismatch')
    const expectedInventory = releaseSetExpectedGoInventory(plan)
    const planSha256 = releaseSetPlanDigest(plan)
    for (const label of ['proxy', 'direct']) {
      const branch = receipt[label]
      if (branch?.consumerExitCode !== 0 || !branch?.origin || branch.origin.Hash !== plan.sourceCommit || branch.origin.Subdir !== 'packages/go') fail(`Go receipt ${label} proof is incomplete`)
      goOriginRefDecision({ origin: branch.origin, descriptor: plan.go, label })
      requireEqual(canonicalJson(branch.inventory), canonicalJson(expectedInventory), `Go receipt ${label} inventory mismatch`)
      if (branch.sum !== undefined && receipt.proxy?.sum !== undefined) requireEqual(branch.sum, receipt.proxy.sum, `Go receipt ${label} checksum mismatch`)
    }
    requireEqual(canonicalJson(receipt.proxy.inventory), canonicalJson(receipt.direct.inventory), 'Go receipt proxy/direct inventory mismatch')
  } else fail(`Unknown release-set receipt ${filename}`)
  return receipt
}

export function validateReleaseSetProofReceipts({ plan, preparation, receipts, receiptBytes }) {
  const normalized = validateReleaseSetPlan(plan)
  const checkedPreparation = releaseSetPreparationTuple(preparation, 'Release-set proof preparation')
  if (!receipts || typeof receipts !== 'object' || Array.isArray(receipts)) fail('Release-set proof receipts are missing')
  const names = Object.keys(receipts).sort()
  if (names.length !== RELEASE_SET_RECEIPT_FILENAMES.length || names.some((name, index) => name !== [...RELEASE_SET_RECEIPT_FILENAMES].sort()[index])) fail('Release-set proof receipt set is incomplete')
  const digests = {}
  const normalizedReceipts = {}
  for (const filename of RELEASE_SET_RECEIPT_FILENAMES) {
    const value = receipts[filename]
    const bytes = receiptBytes?.[filename] ?? Buffer.from(`${canonicalJson(value)}\n`)
    if (!Buffer.isBuffer(bytes)) fail(`Release-set ${filename} raw bytes are invalid`)
    let parsed = value
    if (parsed === undefined) { try { parsed = JSON.parse(bytes.toString('utf8')) } catch { fail(`Release-set ${filename} JSON is invalid`) } }
    releaseSetValidateReceipt(parsed, filename, { plan: normalized, preparation: checkedPreparation })
    digests[filename] = sha256Hex(bytes)
    normalizedReceipts[filename] = parsed
  }
  return { receipts: normalizedReceipts, receiptDigests: Object.fromEntries(Object.entries(digests).sort()), preparation: checkedPreparation }
}

export function validateReleaseSetProofManifest(manifest, { plan, preparation } = {}) {
  releaseSetKeys(manifest, releaseSetManifestKeys, 'Release-set proof manifest')
  const normalized = validateReleaseSetPlan(plan)
  requireEqual(manifest.schemaVersion, 2, 'Release-set proof manifest schema mismatch')
  requireEqual(manifest.kind, 'erpc-sdk-release-set-proof-manifest', 'Release-set proof manifest kind mismatch')
  requireEqual(manifest.repository, EXPECTED_REPOSITORY, 'Release-set proof manifest repository mismatch')
  requireEqual(String(manifest.repositoryId), EXPECTED_REPOSITORY_ID, 'Release-set proof manifest repository ID mismatch')
  requireEqual(manifest.sourceCommit, normalized.sourceCommit, 'Release-set proof manifest source mismatch')
  releaseSetKeys(manifest.versions, ['nonRustVersion', 'rustVersion'], 'Release-set proof manifest versions')
  requireEqual(manifest.versions.nonRustVersion, normalized.versions.nonRustVersion, 'Release-set proof manifest non-Rust version mismatch')
  requireEqual(manifest.versions.rustVersion, normalized.versions.rustVersion, 'Release-set proof manifest Rust version mismatch')
  requireEqual(manifest.planSha256, releaseSetPlanDigest(normalized), 'Release-set proof manifest plan mismatch')
  const checkedPreparation = releaseSetPreparationTuple(manifest.preparation, 'Release-set proof manifest preparation')
  if (preparation !== undefined) requireEqual(canonicalJson(checkedPreparation), canonicalJson(releaseSetPreparationTuple(preparation, 'Expected release-set preparation')), 'Release-set proof manifest preparation mismatch')
  const snapshot = releaseSetArtifactBinding(manifest.snapshot, 'Release-set proof snapshot')
  requireEqual(snapshot.artifactName, releaseSetSnapshotArtifactName(snapshot.producer.runId, snapshot.producer.runAttempt), 'Release-set proof snapshot name mismatch')
  if (manifest.state !== 'complete') fail('Release-set proof manifest state is incomplete')
  const receiptNames = Object.keys(manifest.receipts ?? {}).sort()
  const expectedNames = [...RELEASE_SET_RECEIPT_FILENAMES].sort()
  if (receiptNames.length !== expectedNames.length || receiptNames.some((name, index) => name !== expectedNames[index])) fail('Release-set proof manifest receipt set is incomplete')
  const artifactNames = Object.keys(manifest.receiptArtifacts ?? {}).sort()
  if (artifactNames.length !== expectedNames.length || artifactNames.some((name, index) => name !== expectedNames[index])) fail('Release-set proof manifest receipt artifact set is incomplete')
  const receiptDigests = {}
  const receiptArtifacts = {}
  for (const filename of RELEASE_SET_RECEIPT_FILENAMES) {
    receiptDigests[filename] = requireArchiveSha(manifest.receipts[filename], `Release-set proof ${filename} digest`)
    const binding = releaseSetArtifactBinding(manifest.receiptArtifacts[filename], `Release-set proof ${filename} artifact`)
    requireEqual(binding.artifactName, releaseSetReceiptArtifactName(filename, binding.producer.runId, binding.producer.runAttempt), `Release-set proof ${filename} artifact name mismatch`)
    receiptArtifacts[filename] = binding
  }
  return { ...manifest, repositoryId: EXPECTED_REPOSITORY_ID, preparation: checkedPreparation, snapshot, receipts: Object.fromEntries(Object.entries(receiptDigests).sort()), receiptArtifacts: Object.fromEntries(Object.entries(receiptArtifacts).sort()) }
}

export function buildReleaseSetProofManifest({ plan, preparation, snapshot, receipts, receiptBytes, receiptArtifacts }) {
  const normalized = validateReleaseSetPlan(plan)
  const checked = validateReleaseSetProofReceipts({ plan: normalized, preparation, receipts, receiptBytes })
  const snapshotBinding = releaseSetArtifactBinding(snapshot, 'Release-set proof snapshot')
  requireEqual(snapshotBinding.artifactName, releaseSetSnapshotArtifactName(snapshotBinding.producer.runId, snapshotBinding.producer.runAttempt), 'Release-set proof snapshot name mismatch')
  if (!receiptArtifacts || typeof receiptArtifacts !== 'object' || Array.isArray(receiptArtifacts)) fail('Release-set proof receipt artifact bindings are missing')
  const actualBindings = {}
  for (const filename of RELEASE_SET_RECEIPT_FILENAMES) {
    actualBindings[filename] = releaseSetArtifactBinding(receiptArtifacts[filename], `Release-set proof ${filename} artifact`)
    requireEqual(actualBindings[filename].artifactName, releaseSetReceiptArtifactName(filename, actualBindings[filename].producer.runId, actualBindings[filename].producer.runAttempt), `Release-set proof ${filename} artifact name mismatch`)
  }
  const manifest = {
    schemaVersion: 2,
    kind: 'erpc-sdk-release-set-proof-manifest',
    repository: EXPECTED_REPOSITORY,
    repositoryId: EXPECTED_REPOSITORY_ID,
    sourceCommit: normalized.sourceCommit,
    versions: { nonRustVersion: normalized.versions.nonRustVersion, rustVersion: normalized.versions.rustVersion },
    planSha256: releaseSetPlanDigest(normalized),
    preparation: checked.preparation,
    snapshot: snapshotBinding,
    receipts: checked.receiptDigests,
    receiptArtifacts: Object.fromEntries(Object.entries(actualBindings).sort()),
    state: 'complete',
  }
  return validateReleaseSetProofManifest(manifest, { plan: normalized, preparation: checked.preparation })
}
