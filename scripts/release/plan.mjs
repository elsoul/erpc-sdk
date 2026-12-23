// The plan of a release set: its format, the template it is completed from, its digest, and the run
// it is approved for.

import {
  canonicalJson,
  fail,
  releaseSetKeys,
  releaseSetObject,
  releaseSetString,
  releaseSetVersion,
  requireArchiveSha,
  requireEqual,
  requireFuturePositiveId,
  requireSha,
  safeRelativePath,
  sha256Hex,
} from './checks.mjs'
import {
  CRATE_NAME,
  EXPECTED_REPOSITORY,
  EXPECTED_REPOSITORY_ID,
  RELEASE_SET_ARTIFACT_KINDS,
  RELEASE_SET_CI_JOB,
  RELEASE_SET_CI_WORKFLOW,
  RELEASE_SET_KIND,
  RELEASE_SET_NON_RUST_LICENSE_PROFILE,
  RELEASE_SET_NON_RUST_PROFILE,
  RELEASE_SET_PUBLIC_ASSET_ROLES,
  RELEASE_SET_RUST_MODES,
  RELEASE_SET_SCHEMA_VERSION,
  RELEASE_SET_WORKFLOW,
  RUST_011_LICENSE_PROFILE,
} from './constants.mjs'
import { validateGoInventory } from './go-inventory.mjs'

export const releaseSetArtifactFilename = (kind, version) => ({
  npm: `elsoul-erpc-sdk-${version}.tgz`,
  'pypi-wheel': `erpc_sdk-${version}-py3-none-any.whl`,
  'pypi-sdist': `erpc_sdk-${version}.tar.gz`,
  rubygems: `erpc-sdk-${version}.gem`,
}[kind])

export const releaseSetArtifactName = kind => kind === 'npm' ? '@elsoul/erpc-sdk' : 'erpc-sdk'

const releaseSetAssetFilename = role => ({
  'go-proof': 'go-proof.json',
  'npm-proof': 'npm-proof.json',
  'pypi-proof': 'pypi-proof.json',
  'rubygems-proof': 'rubygems-proof.json',
  'rust-proof': 'rust-proof.json',
  'tag-proof': 'tag-proof.json',
  'release-set-proof-manifest': 'release-set-proof-manifest.json',
  'release-body': 'release-body.md',
  'go-inventory': 'go-inventory.json',
}[role])

export const releaseSetExpectedBundleFiles = plan => [
  ...plan.artifacts.map(artifact => artifact.filename),
  ...(plan.rust.mode === 'publish' ? [plan.rust.archive.filename] : []),
  'release-set-plan.json',
  'release-set-plan.sha256',
  'release-body.md',
  'go-inventory.json',
  'checksums.txt',
]

const releaseSetValidateArtifact = (descriptor, expectedVersion) => {
  releaseSetKeys(descriptor, ['kind', 'filename', 'name', 'version', 'sha256', 'files', 'profile'], 'Release-set artifact')
  if (!RELEASE_SET_ARTIFACT_KINDS.includes(descriptor.kind)) fail(`Unknown release-set artifact kind ${descriptor.kind}`)
  releaseSetVersion(expectedVersion, 'Release-set non-Rust version')
  requireEqual(descriptor.version, expectedVersion, `${descriptor.kind} release-set version mismatch`)
  requireEqual(descriptor.filename, releaseSetArtifactFilename(descriptor.kind, expectedVersion), `${descriptor.kind} release-set filename mismatch`)
  requireEqual(descriptor.name, releaseSetArtifactName(descriptor.kind), `${descriptor.kind} release-set identity mismatch`)
  requireArchiveSha(descriptor.sha256, `${descriptor.kind} release-set archive SHA-256`)
  const profile = descriptor.profile ?? RELEASE_SET_NON_RUST_PROFILE
  requireEqual(profile, RELEASE_SET_NON_RUST_PROFILE, `${descriptor.kind} release-set profile mismatch`)
  if (!Array.isArray(descriptor.files) || descriptor.files.length === 0) fail(`${descriptor.kind} release-set member list is empty`)
  const files = descriptor.files.map(member => safeRelativePath(member))
  if (new Set(files).size !== files.length) fail(`${descriptor.kind} release-set member list contains duplicates`)
  return { ...descriptor, files, profile }
}

const releaseSetValidateRust = (rust, planSourceCommit) => {
  releaseSetKeys(rust, ['mode', 'version', 'sourceCommit', 'sha256', 'archive', 'reuse', 'prepared'], 'Release-set Rust descriptor')
  if (!RELEASE_SET_RUST_MODES.includes(rust.mode)) fail('Release-set Rust mode is invalid')
  releaseSetVersion(rust.version, 'Release-set Rust version')
  requireArchiveSha(rust.sha256, 'Release-set Rust archive SHA-256')
  if (rust.mode === 'reuse') {
    if (rust.prepared !== undefined || rust.archive !== undefined) fail('Rust reuse cannot include prepared archive fields')
    requireSha(rust.sourceCommit, 'Rust reuse source commit')
    requireEqual(rust.sourceCommit, rust.reuse?.sourceCommit, 'Rust reuse top-level/source intent mismatch')
    requireEqual(rust.sha256, rust.reuse?.sha256, 'Rust reuse top-level/checksum intent mismatch')
    releaseSetKeys(rust.reuse, ['registry', 'downloadUrl', 'sourceCommit', 'sha256', 'sizeInBytes', 'yanked'], 'Rust reuse intent')
    requireEqual(rust.reuse.registry, 'crates.io', 'Rust reuse registry mismatch')
    requireEqual(rust.reuse.downloadUrl, `https://crates.io/api/v1/crates/${CRATE_NAME}/${rust.version}/download`, 'Rust reuse download URL mismatch')
    requireSha(rust.reuse.sourceCommit, 'Rust reuse source commit')
    requireArchiveSha(rust.reuse.sha256, 'Rust reuse checksum')
    requireEqual(rust.reuse.sha256, rust.sha256, 'Rust reuse checksum mismatch')
    requireEqual(rust.reuse.yanked, false, 'Rust reuse must prove an unyanked intent')
    return { ...rust }
  }
  if (rust.reuse !== undefined) fail('Rust publish cannot include a reuse intent')
  requireEqual(rust.sourceCommit, planSourceCommit, 'Prepared Rust source must bind to the plan source')
  releaseSetKeys(rust.archive, ['filename', 'sha256'], 'Prepared Rust archive')
  requireEqual(rust.archive.filename, `${CRATE_NAME}-${rust.version}.crate`, 'Prepared Rust archive filename mismatch')
  requireEqual(rust.archive.sha256, rust.sha256, 'Prepared Rust archive checksum mismatch')
  releaseSetKeys(rust.prepared, ['runId', 'runAttempt', 'artifactId', 'bindingArtifactId', 'sourceCommit', 'archiveSha256', 'licenseProfile'], 'Prepared Rust binding')
  requireEqual(rust.prepared.licenseProfile, 'MIT AND Apache-2.0', 'Prepared Rust license profile is not the approved named profile')
  for (const [value, label] of [[rust.prepared.runId, 'Rust preparation run ID'], [rust.prepared.runAttempt, 'Rust preparation attempt'], [rust.prepared.artifactId, 'Rust preparation artifact ID'], [rust.prepared.bindingArtifactId, 'Rust preparation binding artifact ID']]) requireFuturePositiveId(value, label)
  requireEqual(rust.prepared.sourceCommit, rust.sourceCommit, 'Prepared Rust binding source mismatch')
  requireEqual(rust.prepared.archiveSha256, rust.sha256, 'Prepared Rust binding checksum mismatch')
  return { ...rust }
}

/** Validate only stable approved content. No public observation or mutation is performed here. */
export function validateReleaseSetPlan(plan) {
  releaseSetKeys(plan, [
    'schemaVersion', 'kind', 'repository', 'repositoryId', 'workflowPath', 'ciWorkflowPath',
    'sourceCommit', 'controlCommit', 'workflowRevision', 'event', 'checkoutHead', 'checkoutStatus',
    'versions', 'artifacts', 'go', 'rust', 'ciProof', 'tags', 'githubRelease', 'approval',
    'licenseProfile', 'toolchain',
  ], 'Release-set plan')
  requireEqual(plan.schemaVersion, RELEASE_SET_SCHEMA_VERSION, 'Unsupported release-set schema')
  requireEqual(plan.kind, RELEASE_SET_KIND, 'Unexpected release-set kind')
  requireEqual(plan.repository, EXPECTED_REPOSITORY, 'Release-set repository mismatch')
  requireEqual(String(plan.repositoryId), EXPECTED_REPOSITORY_ID, 'Release-set repository ID mismatch')
  requireEqual(plan.workflowPath, RELEASE_SET_WORKFLOW, 'Release-set workflow mismatch')
  requireEqual(plan.ciWorkflowPath, RELEASE_SET_CI_WORKFLOW, 'Release-set CI workflow mismatch')
  requireSha(plan.sourceCommit, 'Release-set source commit')
  requireEqual(plan.controlCommit, plan.sourceCommit, 'Release-set control commit mismatch')
  requireEqual(plan.workflowRevision, plan.sourceCommit, 'Release-set workflow revision mismatch')
  requireEqual(plan.checkoutHead, plan.sourceCommit, 'Release-set checkout head mismatch')
  requireEqual(plan.checkoutStatus, '', 'Release-set checkout must be clean')
  releaseSetKeys(plan.event, ['name', 'ref', 'sha'], 'Release-set event')
  requireEqual(plan.event.name, 'workflow_dispatch', 'Release-set event must be workflow_dispatch')
  requireEqual(plan.event.ref, 'refs/heads/main', 'Release-set event must run on main')
  requireEqual(plan.event.sha, plan.sourceCommit, 'Release-set event SHA mismatch')
  releaseSetKeys(plan.versions, ['nonRustVersion', 'rustVersion'], 'Release-set versions')
  releaseSetVersion(plan.versions.nonRustVersion, 'Release-set non-Rust version')
  releaseSetVersion(plan.versions.rustVersion, 'Release-set Rust version')
  const artifactMap = new Map()
  if (!Array.isArray(plan.artifacts) || plan.artifacts.length !== RELEASE_SET_ARTIFACT_KINDS.length) fail('Release-set artifact set is incomplete')
  for (const descriptor of plan.artifacts) {
    const normalized = releaseSetValidateArtifact(descriptor, plan.versions.nonRustVersion)
    if (artifactMap.has(normalized.kind)) fail('Release-set artifact roles are duplicated')
    artifactMap.set(normalized.kind, normalized)
  }
  if (artifactMap.size !== RELEASE_SET_ARTIFACT_KINDS.length || RELEASE_SET_ARTIFACT_KINDS.some(kind => !artifactMap.has(kind))) fail('Release-set artifact roles are incomplete')
  releaseSetKeys(plan.go, ['module', 'version', 'tag', 'sourceCommit', 'inventory'], 'Release-set Go descriptor')
  requireEqual(plan.go.module, 'github.com/elsoul/erpc-sdk/packages/go', 'Release-set Go module mismatch')
  requireEqual(plan.go.version, `v${plan.versions.nonRustVersion}`, 'Release-set Go version mismatch')
  requireEqual(plan.go.tag, `packages/go/v${plan.versions.nonRustVersion}`, 'Release-set Go tag mismatch')
  requireEqual(plan.go.sourceCommit, plan.sourceCommit, 'Release-set Go source mismatch')
  const goInventory = validateGoInventory(plan.go.inventory)
  const rust = releaseSetValidateRust(plan.rust, plan.sourceCommit)
  requireEqual(rust.version, plan.versions.rustVersion, 'Release-set Rust version mismatch')
  releaseSetKeys(plan.ciProof, ['workflowPath', 'sourceCommit', 'runId', 'runAttempt', 'jobId', 'requiredJob', 'event', 'headBranch', 'status', 'conclusion'], 'Release-set CI proof')
  requireEqual(plan.ciProof.workflowPath, RELEASE_SET_CI_WORKFLOW, 'Release-set CI proof workflow mismatch')
  requireEqual(plan.ciProof.sourceCommit, plan.sourceCommit, 'Release-set CI proof source mismatch')
  for (const [value, label] of [[plan.ciProof.runId, 'Release-set CI run ID'], [plan.ciProof.runAttempt, 'Release-set CI attempt'], [plan.ciProof.jobId, 'Release-set CI job ID']]) requireFuturePositiveId(value, label)
  requireEqual(plan.ciProof.requiredJob, RELEASE_SET_CI_JOB, 'Release-set CI job mismatch')
  requireEqual(plan.ciProof.event, 'push', 'Release-set CI event mismatch')
  requireEqual(plan.ciProof.headBranch, 'main', 'Release-set CI branch mismatch')
  requireEqual(plan.ciProof.status, 'completed', 'Release-set CI status mismatch')
  requireEqual(plan.ciProof.conclusion, 'success', 'Release-set CI conclusion mismatch')
  releaseSetKeys(plan.tags, ['release', 'go', 'commit'], 'Release-set tags')
  requireEqual(plan.tags.release, `non-rust-v${plan.versions.nonRustVersion}`, 'Release-set release tag mismatch')
  requireEqual(plan.tags.go, `packages/go/v${plan.versions.nonRustVersion}`, 'Release-set Go tag mismatch')
  requireEqual(plan.tags.commit, plan.sourceCommit, 'Release-set tag source mismatch')
  releaseSetKeys(plan.githubRelease, ['title', 'tag', 'body', 'bodySha256', 'latest'], 'Release-set Release descriptor')
  requireEqual(plan.githubRelease.title, `SDK release set: non-Rust ${plan.versions.nonRustVersion} / Rust ${plan.versions.rustVersion}`, 'Release-set Release title mismatch')
  requireEqual(plan.githubRelease.tag, plan.tags.release, 'Release-set Release tag mismatch')
  releaseSetString(plan.githubRelease.body, 'Release-set Release body')
  requireEqual(plan.githubRelease.bodySha256, sha256Hex(plan.githubRelease.body), 'Release-set Release body hash mismatch')
  if (plan.githubRelease.latest !== undefined && typeof plan.githubRelease.latest !== 'boolean') fail('Release-set Latest designation must be boolean')
  releaseSetKeys(plan.licenseProfile, ['nonRust', 'rust'], 'Release-set license profile')
  requireEqual(plan.licenseProfile.nonRust, RELEASE_SET_NON_RUST_LICENSE_PROFILE, 'Release-set non-Rust license profile mismatch')
  releaseSetString(plan.licenseProfile.rust, 'Release-set Rust license profile')
  requireEqual(plan.licenseProfile.rust, RUST_011_LICENSE_PROFILE, 'Release-set Rust license profile does not match the bound artifact')
  releaseSetKeys(plan.toolchain, ['node', 'python', 'go', 'ruby', 'rust'], 'Release-set toolchain')
  const requiredToolchain = { node: '24', python: '3.12', go: '1.26', ruby: '3.1', rust: '1.85.0' }
  for (const [tool, value] of Object.entries(requiredToolchain)) requireEqual(plan.toolchain[tool], value, `Release-set ${tool} toolchain mismatch`)
  releaseSetKeys(plan.approval, ['environments', 'effects', 'publicAssets', 'bundleFiles'], 'Release-set approval')
  releaseSetKeys(plan.approval.environments, ['npm', 'pypi', 'rubygems', 'cratesIo'], 'Release-set environments')
  const requiredEnvironments = { npm: 'npm', pypi: 'pypi', rubygems: 'rubygems', cratesIo: 'crates-io' }
  for (const [name, environment] of Object.entries(requiredEnvironments)) {
    releaseSetString(plan.approval.environments[name], `Release-set ${name} environment`)
    requireEqual(plan.approval.environments[name], environment, `Release-set ${name} environment mismatch`)
  }
  const allowedEffects = new Set(['publish npm', 'publish PyPI', 'publish RubyGems', 'create tags', 'create GitHub Release'])
  if (!Array.isArray(plan.approval.effects) || plan.approval.effects.length !== allowedEffects.size || plan.approval.effects.some(effect => !allowedEffects.has(effect)) || new Set(plan.approval.effects).size !== plan.approval.effects.length) fail('Release-set effects are not the approved closed set')
  if (!Array.isArray(plan.approval.publicAssets) || plan.approval.publicAssets.length !== RELEASE_SET_PUBLIC_ASSET_ROLES.length + (rust.mode === 'publish' ? 1 : 0)) fail('Release-set public asset roles are incomplete')
  const publicRoles = new Set()
  for (const asset of plan.approval.publicAssets) {
    releaseSetKeys(asset, ['role', 'filename'], 'Release-set public asset')
    if (!RELEASE_SET_PUBLIC_ASSET_ROLES.includes(asset.role) && !(rust.mode === 'publish' && asset.role === 'rust-crate')) fail(`Unknown Release-set public asset role ${asset.role}`)
    if (publicRoles.has(asset.role)) fail('Release-set public asset roles are duplicated')
    publicRoles.add(asset.role)
    const expectedFilename = RELEASE_SET_ARTIFACT_KINDS.includes(asset.role) ? artifactMap.get(asset.role).filename : asset.role === 'rust-crate' ? rust.archive.filename : releaseSetAssetFilename(asset.role)
    requireEqual(asset.filename, expectedFilename, `Release-set public asset filename mismatch for ${asset.role}`)
    safeRelativePath(asset.filename)
  }
  const expectedRoles = [...RELEASE_SET_PUBLIC_ASSET_ROLES, ...(rust.mode === 'publish' ? ['rust-crate'] : [])]
  if (publicRoles.size !== expectedRoles.length || expectedRoles.some(role => !publicRoles.has(role))) fail('Release-set public asset roles are incomplete')
  const expectedBundle = [
    ...RELEASE_SET_ARTIFACT_KINDS.map(kind => artifactMap.get(kind).filename),
    ...(rust.mode === 'publish' ? [rust.archive.filename] : []),
    'release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt',
  ]
  if (!Array.isArray(plan.approval.bundleFiles) || canonicalJson(plan.approval.bundleFiles) !== canonicalJson(expectedBundle)) fail('Release-set preparation bundle file set is not canonical')
  return { ...plan, artifacts: [...artifactMap.values()], go: { ...plan.go, inventory: goInventory }, rust }
}

export function buildReleaseSetPlan(input) {
  releaseSetObject(input, 'Release-set plan input')
  return validateReleaseSetPlan({ ...input, schemaVersion: RELEASE_SET_SCHEMA_VERSION, kind: RELEASE_SET_KIND })
}

/** Validate the live dispatch/checkout identity before any package command runs. */
function validateReleaseSetRuntimeContext(context) {
  releaseSetKeys(context, ['repository', 'repositoryId', 'eventName', 'eventRef', 'eventSha', 'expectedCommit', 'checkoutHead', 'checkoutStatus', 'workflowRef', 'workflowSha'], 'Release-set execution context')
  requireEqual(context.repository, EXPECTED_REPOSITORY, 'Release-set execution repository mismatch')
  requireEqual(String(context.repositoryId), EXPECTED_REPOSITORY_ID, 'Release-set execution repository ID mismatch')
  requireEqual(context.eventName, 'workflow_dispatch', 'Release-set execution must be manually dispatched')
  requireEqual(context.eventRef, 'refs/heads/main', 'Release-set execution must run on main')
  requireSha(context.expectedCommit, 'Release-set expected commit')
  requireSha(context.eventSha, 'Release-set event commit')
  requireSha(context.checkoutHead, 'Release-set checkout HEAD')
  requireEqual(context.expectedCommit, context.eventSha, 'Release-set expected commit/event SHA mismatch')
  requireEqual(context.expectedCommit, context.checkoutHead, 'Release-set expected commit/checkout mismatch')
  requireEqual(context.checkoutStatus, '', 'Release-set checkout must be clean')
  requireEqual(context.workflowRef, `${EXPECTED_REPOSITORY}/${RELEASE_SET_WORKFLOW}@refs/heads/main`, 'Release-set workflow ref mismatch')
  requireSha(context.workflowSha, 'Release-set workflow SHA')
  requireEqual(context.workflowSha, context.expectedCommit, 'Release-set workflow SHA mismatch')
  return context
}

/** Validate only template identity; archive hashes/members are filled from measured bytes later. */
export function validateReleaseSetTemplateIdentity(template, context) {
  const normalizedContext = validateReleaseSetRuntimeContext(context)
  releaseSetObject(template, 'Release-set plan template')
  const requireOptionalEqual = (value, expected, label) => {
    if (value !== undefined) requireEqual(value, expected, label)
  }
  for (const [value, expected, label] of [
    [template.repository, EXPECTED_REPOSITORY, 'Release-set template repository'],
    [String(template.repositoryId), EXPECTED_REPOSITORY_ID, 'Release-set template repository ID'],
    [template.workflowPath, RELEASE_SET_WORKFLOW, 'Release-set template workflow path'],
    [template.ciWorkflowPath, RELEASE_SET_CI_WORKFLOW, 'Release-set template CI workflow path'],
  ]) requireEqual(value, expected, label)
  for (const [value, expected, label] of [
    [template.sourceCommit, normalizedContext.expectedCommit, 'Release-set template source'],
    [template.controlCommit, normalizedContext.expectedCommit, 'Release-set template control commit'],
    [template.workflowRevision, normalizedContext.expectedCommit, 'Release-set template workflow revision'],
    [template.checkoutHead, normalizedContext.expectedCommit, 'Release-set template checkout head'],
    [template.checkoutStatus, '', 'Release-set template checkout status'],
    [template.event?.name, 'workflow_dispatch', 'Release-set template event'],
    [template.event?.ref, 'refs/heads/main', 'Release-set template event ref'],
    [template.event?.sha, normalizedContext.expectedCommit, 'Release-set template event SHA'],
    [template.go?.sourceCommit, normalizedContext.expectedCommit, 'Release-set template Go source'],
    [template.tags?.commit, normalizedContext.expectedCommit, 'Release-set template tag source'],
    [template.ciProof?.sourceCommit, normalizedContext.expectedCommit, 'Release-set template CI source'],
  ]) requireOptionalEqual(value, expected, label)
  releaseSetVersion(template.versions?.nonRustVersion, 'Release-set template non-Rust version')
  releaseSetVersion(template.versions?.rustVersion, 'Release-set template Rust version')
  if (!Array.isArray(template.artifacts) || template.artifacts.length !== RELEASE_SET_ARTIFACT_KINDS.length) fail('Release-set template artifact set is incomplete')
  for (const artifact of template.artifacts) {
    releaseSetObject(artifact, 'Release-set template artifact')
    if (!RELEASE_SET_ARTIFACT_KINDS.includes(artifact.kind)) fail(`Unknown release-set template artifact kind ${artifact.kind}`)
    requireEqual(artifact.filename, releaseSetArtifactFilename(artifact.kind, template.versions.nonRustVersion), `${artifact.kind} release-set template filename mismatch`)
    requireEqual(artifact.name, releaseSetArtifactName(artifact.kind), `${artifact.kind} release-set template identity mismatch`)
    requireEqual(artifact.version, template.versions.nonRustVersion, `${artifact.kind} release-set template version mismatch`)
  }
  return template
}

export const releaseSetPlanDigest = plan => sha256Hex(canonicalJson(validateReleaseSetPlan(plan)))

/** Bind runtime event/checkout identity to an already validated stable plan. */
export function validateReleaseSetContext(context, plan) {
  const normalized = validateReleaseSetPlan(plan)
  releaseSetKeys(context, ['repository', 'repositoryId', 'eventName', 'eventRef', 'eventSha', 'expectedCommit', 'checkoutHead', 'checkoutStatus', 'workflowRef', 'workflowSha'], 'Release-set execution context')
  requireEqual(context.repository, EXPECTED_REPOSITORY, 'Release-set execution repository mismatch')
  requireEqual(String(context.repositoryId), EXPECTED_REPOSITORY_ID, 'Release-set execution repository ID mismatch')
  requireEqual(context.eventName, 'workflow_dispatch', 'Release-set execution must be manually dispatched')
  requireEqual(context.eventRef, 'refs/heads/main', 'Release-set execution must run on main')
  requireEqual(context.expectedCommit, normalized.sourceCommit, 'Release-set execution expected commit mismatch')
  requireEqual(context.eventSha, normalized.sourceCommit, 'Release-set execution event SHA mismatch')
  requireEqual(context.checkoutHead, normalized.sourceCommit, 'Release-set execution checkout mismatch')
  requireEqual(context.checkoutStatus, '', 'Release-set execution checkout must be clean')
  requireEqual(context.workflowRef, `${EXPECTED_REPOSITORY}/${RELEASE_SET_WORKFLOW}@refs/heads/main`, 'Release-set execution workflow ref mismatch')
  requireEqual(context.workflowSha, normalized.sourceCommit, 'Release-set execution workflow SHA mismatch')
  return { sourceCommit: normalized.sourceCommit }
}
