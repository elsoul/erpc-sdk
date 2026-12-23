// The GitHub Release a plan describes: its tag, text and files, with the hashes that are known only
// after the proofs exist.

import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'

import {
  canonicalJson,
  fail,
  releaseSetKeys,
  releaseSetString,
  requireArchiveSha,
  requireEqual,
  requireFuturePositiveId,
  requireSha,
  safeRelativePath,
  sha256File,
  sha256Hex,
} from './checks.mjs'
import { EXPECTED_REPOSITORY, EXPECTED_REPOSITORY_ID, RELEASE_SET_WORKFLOW } from './constants.mjs'
import { validateReleaseSetPlan } from './plan.mjs'
import { releaseSetSelector } from './receipt-observer.mjs'

const githubDynamicProofRoles = new Set(['go-proof', 'npm-proof', 'pypi-proof', 'rubygems-proof', 'rust-proof', 'tag-proof', 'release-set-proof-manifest'])

const githubObserverAsset = asset => {
  releaseSetKeys(asset, ['role', 'filename', 'sha256', 'sizeInBytes'], 'GitHub observer asset')
  if (typeof asset.role !== 'string' || asset.role.length === 0) fail('GitHub observer asset role is invalid')
  safeRelativePath(asset.filename)
  requireArchiveSha(asset.sha256, `GitHub observer ${asset.role} SHA-256`)
  if (!Number.isSafeInteger(asset.sizeInBytes) || asset.sizeInBytes <= 0) fail(`GitHub observer ${asset.role} size is invalid`)
  return asset
}

const githubObserverDescriptor = descriptor => {
  releaseSetKeys(descriptor, ['repository', 'repositoryId', 'releaseTag', 'title', 'bodySha256', 'sourceCommit', 'assets', 'releaseId', 'requirePublic', 'prerelease', 'latest'], 'GitHub observer descriptor')
  requireEqual(descriptor.repository, EXPECTED_REPOSITORY, 'GitHub observer repository mismatch')
  requireEqual(String(descriptor.repositoryId), EXPECTED_REPOSITORY_ID, 'GitHub observer repository ID mismatch')
  if (typeof descriptor.releaseTag !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(descriptor.releaseTag)) fail('GitHub observer release tag is invalid')
  releaseSetString(descriptor.title, 'GitHub observer release title')
  requireArchiveSha(descriptor.bodySha256, 'GitHub observer release body SHA-256')
  requireSha(descriptor.sourceCommit, 'GitHub observer source commit')
  if (descriptor.prerelease !== false) fail('GitHub observer prerelease intent must be false')
  if (descriptor.latest !== undefined && typeof descriptor.latest !== 'boolean') fail('GitHub observer Latest intent must be boolean')
  if (!Array.isArray(descriptor.assets) || descriptor.assets.length === 0) fail('GitHub observer asset set is empty')
  const assets = descriptor.assets.map(githubObserverAsset)
  if (new Set(assets.map(asset => asset.role)).size !== assets.length || new Set(assets.map(asset => asset.filename)).size !== assets.length) fail('GitHub observer asset roles or filenames are duplicated')
  if (descriptor.releaseId !== undefined) requireFuturePositiveId(descriptor.releaseId, 'GitHub observer release ID')
  if (descriptor.requirePublic !== undefined && typeof descriptor.requirePublic !== 'boolean') fail('GitHub observer requirePublic must be boolean')
  return { ...descriptor, assets }
}

export const githubObserverInput = input => {
  releaseSetKeys(input, ['plan', 'descriptor', 'planSha256', 'preparation', 'observer', 'workDir', 'outputFile', 'snapshot', 'publicRead', 'requireSnapshot'], 'GitHub observer input')
  const descriptor = githubObserverDescriptor(input.descriptor)
  if (input.plan !== undefined) validateReleaseSetPlan(input.plan)
  if (input.planSha256 !== undefined) requireArchiveSha(input.planSha256, 'GitHub observer plan SHA-256')
  if (input.preparation !== undefined) {
    releaseSetKeys(input.preparation, ['sourceCommit', 'runId', 'runAttempt', 'artifactId', 'bindingArtifactId', 'planSha256'], 'GitHub observer preparation')
    requireSha(input.preparation.sourceCommit, 'GitHub observer preparation source')
    for (const [value, label] of [[input.preparation.runId, 'GitHub observer preparation run ID'], [input.preparation.runAttempt, 'GitHub observer preparation attempt'], [input.preparation.artifactId, 'GitHub observer preparation artifact ID'], [input.preparation.bindingArtifactId, 'GitHub observer preparation binding artifact ID']]) requireFuturePositiveId(value, label)
    requireArchiveSha(input.preparation.planSha256, 'GitHub observer preparation plan SHA-256')
    if (input.planSha256 !== undefined) requireEqual(input.preparation.planSha256, input.planSha256, 'GitHub observer preparation plan mismatch')
  }
  releaseSetKeys(input.observer, ['runId', 'runAttempt', 'workflowPath', 'sourceCommit'], 'GitHub observer context')
  requireFuturePositiveId(input.observer.runId, 'GitHub observer run ID')
  requireFuturePositiveId(input.observer.runAttempt, 'GitHub observer attempt')
  requireEqual(input.observer.workflowPath, RELEASE_SET_WORKFLOW, 'GitHub observer workflow mismatch')
  requireSha(input.observer.sourceCommit, 'GitHub observer source')
  if (input.snapshot !== undefined && input.plan !== undefined && input.snapshot.mode !== undefined) releaseSetSelector(input.snapshot)
  return { ...input, descriptor, requireSnapshot: input.requireSnapshot === true || descriptor.assets.some(asset => githubDynamicProofRoles.has(asset.role)) }
}

/** Bind a caller descriptor to the authenticated preparation plan and bytes before GitHub reads. */
export async function validateGitHubReleaseDescriptor({ plan, descriptor, artifactDirectory }) {
  const normalized = validateReleaseSetPlan(plan)
  const checked = githubObserverDescriptor(descriptor)
  requireEqual(checked.repository, normalized.repository, 'GitHub observer descriptor repository does not match plan')
  requireEqual(String(checked.repositoryId), String(normalized.repositoryId), 'GitHub observer descriptor repository ID does not match plan')
  requireEqual(checked.releaseTag, normalized.tags.release, 'GitHub observer descriptor tag does not match plan')
  requireEqual(checked.title, normalized.githubRelease.title, 'GitHub observer descriptor title does not match plan')
  requireEqual(checked.bodySha256, normalized.githubRelease.bodySha256, 'GitHub observer descriptor body does not match plan')
  requireEqual(checked.sourceCommit, normalized.sourceCommit, 'GitHub observer descriptor source does not match plan')
  requireEqual(checked.latest ?? false, normalized.githubRelease.latest ?? false, 'GitHub observer Latest intent does not match plan')
  const expectedAssets = new Map(normalized.approval.publicAssets.map(asset => [asset.role, asset.filename]))
  const actualAssets = new Map(checked.assets.map(asset => [asset.role, asset.filename]))
  if (expectedAssets.size !== actualAssets.size || [...expectedAssets].some(([role, filename]) => actualAssets.get(role) !== filename)) fail('GitHub observer descriptor asset inventory does not match plan')
  const staticFiles = new Map(normalized.artifacts.map(artifact => [artifact.kind, { filename: artifact.filename, sha256: artifact.sha256 }]))
  if (normalized.rust.mode === 'publish') staticFiles.set('rust-crate', { filename: normalized.rust.archive.filename, sha256: normalized.rust.sha256 })
  staticFiles.set('release-body', { filename: 'release-body.md', sha256: sha256Hex(normalized.githubRelease.body) })
  staticFiles.set('go-inventory', { filename: 'go-inventory.json', sha256: sha256Hex(`${canonicalJson(normalized.go.inventory)}\n`) })
  const dynamicRoles = []
  for (const asset of checked.assets) {
    const staticFile = staticFiles.get(asset.role)
    if (!staticFile) { dynamicRoles.push(asset.role); continue }
    requireEqual(asset.filename, staticFile.filename, `GitHub observer static ${asset.role} filename mismatch`)
    const preparedPath = join(await realpath(artifactDirectory), staticFile.filename)
    const preparedStat = await stat(preparedPath)
    requireEqual(await sha256File(preparedPath), staticFile.sha256, `GitHub observer prepared ${asset.role} bytes mismatch`)
    requireEqual(asset.sha256, staticFile.sha256, `GitHub observer descriptor ${asset.role} hash mismatch`)
    requireEqual(asset.sizeInBytes, preparedStat.size, `GitHub observer descriptor ${asset.role} size mismatch`)
  }
  return { descriptor: checked, dynamicRoles }
}

export const githubApplyReleaseSetDynamicHashes = (descriptor, evidence) => {
  const checked = githubObserverDescriptor(descriptor)
  if (!evidence || typeof evidence !== 'object') fail('GitHub observer release-set evidence is missing')
  const receiptBytes = evidence.receiptBytes ?? {}
  const manifestBytes = Buffer.from(`${canonicalJson(evidence.manifest)}\n`)
  const assets = checked.assets.map(asset => {
    let bytes
    if (asset.role === 'release-set-proof-manifest') bytes = manifestBytes
    else if (githubDynamicProofRoles.has(asset.role)) bytes = receiptBytes[asset.filename]
    if (bytes === undefined) return asset
    if (!Buffer.isBuffer(bytes)) fail(`GitHub observer dynamic ${asset.role} bytes are invalid`)
    return { ...asset, sha256: sha256Hex(bytes), sizeInBytes: bytes.length }
  })
  return { descriptor: { ...checked, assets } }
}
