// The artifacts of a workflow run: their names, the run that made them, and their bytes read back
// from GitHub.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { archiveMemberRecords } from './archive-reader.mjs'
import {
  canonicalJson,
  fail,
  releaseSetKeys,
  releaseSetString,
  requireArchiveSha,
  requireEqual,
  requireFuturePositiveId,
  requireSha,
  sha256Hex,
} from './checks.mjs'
import { commandBuffer } from './child-process.mjs'
import {
  EXPECTED_REPOSITORY,
  EXPECTED_REPOSITORY_ID,
  RELEASE_SET_RECEIPT_ARTIFACT_ROLES,
  RELEASE_SET_RECEIPT_FILENAMES,
  RELEASE_SET_WORKFLOW,
} from './constants.mjs'
import {
  githubApiOrigin,
  githubObserverApiJson,
  githubObserverRequest,
  githubRedirectHostAllowed,
} from './github-api.mjs'
import { npmResponseBody } from './observer-runtime.mjs'

export const releaseSetReceiptRole = filename => {
  if (!RELEASE_SET_RECEIPT_FILENAMES.includes(filename)) fail(`Unknown release-set receipt filename ${filename}`)
  return RELEASE_SET_RECEIPT_ARTIFACT_ROLES[filename]
}

export const releaseSetReceiptArtifactName = (filename, runId, runAttempt) =>
  `release-set-${releaseSetReceiptRole(filename)}-${runId}-${runAttempt}`

export const releaseSetSnapshotArtifactName = (runId, runAttempt) =>
  `release-set-proof-receipts-${runId}-${runAttempt}`

export const releaseSetRunIdentity = (value, label = 'Release-set producer') => {
  releaseSetKeys(value, ['repository', 'repositoryId', 'workflowPath', 'sourceCommit', 'runId', 'runAttempt', 'ref', 'event'], label)
  requireEqual(value.repository, EXPECTED_REPOSITORY, `${label} repository mismatch`)
  requireEqual(String(value.repositoryId), EXPECTED_REPOSITORY_ID, `${label} repository ID mismatch`)
  requireEqual(value.workflowPath, RELEASE_SET_WORKFLOW, `${label} workflow mismatch`)
  requireSha(value.sourceCommit, `${label} source commit`)
  requireFuturePositiveId(value.runId, `${label} run ID`)
  requireFuturePositiveId(value.runAttempt, `${label} attempt`)
  requireEqual(value.ref, 'refs/heads/main', `${label} ref mismatch`)
  requireEqual(value.event, 'workflow_dispatch', `${label} event mismatch`)
  return { ...value, repositoryId: String(value.repositoryId), runId: String(value.runId), runAttempt: String(value.runAttempt) }
}

export const releaseSetArtifactBinding = (value, label = 'Release-set artifact binding') => {
  releaseSetKeys(value, ['artifactId', 'artifactName', 'sha256', 'sizeInBytes', 'producer'], label)
  const artifactId = requireFuturePositiveId(value.artifactId, `${label} ID`)
  releaseSetString(value.artifactName, `${label} name`)
  const sha256 = requireArchiveSha(value.sha256, `${label} SHA-256`)
  if (!Number.isSafeInteger(value.sizeInBytes) || value.sizeInBytes <= 0) fail(`${label} size is invalid`)
  const producer = releaseSetRunIdentity(value.producer, `${label} producer`)
  return { artifactId, artifactName: value.artifactName, sha256, sizeInBytes: value.sizeInBytes, producer }
}

export const releaseSetPreparationTuple = (value, label = 'Release-set preparation') => {
  releaseSetKeys(value, ['sourceCommit', 'runId', 'runAttempt', 'artifactId', 'bindingArtifactId', 'planSha256'], label)
  requireSha(value.sourceCommit, `${label} source commit`)
  for (const [field, text] of [['runId', 'run ID'], ['runAttempt', 'attempt'], ['artifactId', 'artifact ID'], ['bindingArtifactId', 'binding artifact ID']]) requireFuturePositiveId(value[field], `${label} ${text}`)
  requireArchiveSha(value.planSha256, `${label} plan SHA-256`)
  return { ...value, runId: String(value.runId), runAttempt: String(value.runAttempt), artifactId: String(value.artifactId), bindingArtifactId: String(value.bindingArtifactId) }
}

const releaseSetValidateRunRecord = (run, identity, { current = false } = {}) => {
  const expected = releaseSetRunIdentity(identity, 'Release-set run identity')
  requireEqual(run?.id, Number(expected.runId), 'Release-set run ID mismatch')
  requireEqual(run?.run_attempt, Number(expected.runAttempt), 'Release-set run attempt mismatch')
  requireEqual(run?.repository?.full_name, EXPECTED_REPOSITORY, 'Release-set run repository mismatch')
  requireEqual(String(run?.repository?.id), EXPECTED_REPOSITORY_ID, 'Release-set run repository ID mismatch')
  requireEqual(run?.head_sha, expected.sourceCommit, 'Release-set run source mismatch')
  requireEqual(run?.head_branch, 'main', 'Release-set run branch mismatch')
  requireEqual(run?.event, 'workflow_dispatch', 'Release-set run event mismatch')
  if (run?.path !== undefined) requireEqual(run.path, RELEASE_SET_WORKFLOW, 'Release-set run workflow mismatch')
  if (run?.status === 'completed') {
    if (!['success', 'failure', 'cancelled', 'timed_out', 'action_required', 'skipped'].includes(run.conclusion)) fail('Release-set terminal run conclusion is invalid')
  } else if (current && run?.status === 'in_progress' && run?.conclusion == null) {
    // The current immutable source artifact may be observed while its producer is running.
  } else {
    fail('Release-set producer run is active or incomplete')
  }
  return { id: Number(expected.runId), runAttempt: Number(expected.runAttempt), status: run.status, conclusion: run.conclusion ?? null }
}

export const releaseSetObserverIdentity = (observer, sourceCommit) => {
  releaseSetKeys(observer, ['runId', 'runAttempt', 'workflowPath', 'sourceCommit', 'repository', 'repositoryId', 'ref', 'event'], 'Release-set current observer')
  const identity = {
    repository: observer.repository ?? EXPECTED_REPOSITORY,
    repositoryId: observer.repositoryId ?? EXPECTED_REPOSITORY_ID,
    workflowPath: observer.workflowPath,
    sourceCommit: observer.sourceCommit ?? sourceCommit,
    runId: observer.runId,
    runAttempt: observer.runAttempt,
    ref: observer.ref ?? 'refs/heads/main',
    event: observer.event ?? 'workflow_dispatch',
  }
  return releaseSetRunIdentity(identity, 'Release-set current observer')
}

const githubArtifactZipBytes = async (request, artifactId, deadlineControl, stage) => {
  const initial = `${githubApiOrigin}/repos/${EXPECTED_REPOSITORY}/actions/artifacts/${artifactId}/zip`
  let current = initial
  const redirects = []
  for (let index = 0; index < 4; index += 1) {
    const response = await githubObserverRequest(request, current, deadlineControl, `${stage}-${index + 1}`, 'application/vnd.github+json')
    if (response.status === 200) return { bytes: npmResponseBody(response), redirects }
    if (![301, 302, 303, 307, 308].includes(response.status)) fail(`github-observe-${stage}-http-${response.status}`)
    const location = response.headers?.location ?? response.headers?.Location
    let target
    try { target = new URL(location, current) } catch { fail(`github-observe-${stage}-redirect-invalid`) }
    const currentOrigin = new URL(current).origin
    if (target.protocol !== 'https:' || (!githubRedirectHostAllowed(target.hostname) && target.origin !== currentOrigin) || redirects.includes(target.href)) fail(`github-observe-${stage}-redirect-unsafe`)
    redirects.push(target.href)
    current = target.href
  }
  fail(`github-observe-${stage}-redirect-limit`)
}

const githubArtifactMetadata = async (request, binding, deadlineControl, expectedProducer, stage) => {
  const checked = releaseSetArtifactBinding(binding, `Release-set ${stage} binding`)
  const url = `${githubApiOrigin}/repos/${EXPECTED_REPOSITORY}/actions/artifacts/${checked.artifactId}`
  const metadata = await githubObserverApiJson(request, url, deadlineControl, `${stage}-metadata`)
  requireEqual(metadata?.id, Number(checked.artifactId), `Release-set ${stage} returned artifact ID mismatch`)
  requireEqual(metadata?.name, checked.artifactName, `Release-set ${stage} returned artifact name mismatch`)
  requireEqual(metadata?.expired, false, `Release-set ${stage} artifact is expired`)
  if (!Number.isSafeInteger(metadata?.size_in_bytes) || metadata.size_in_bytes <= 0) fail(`Release-set ${stage} artifact size is invalid`)
  requireEqual(metadata.size_in_bytes, checked.sizeInBytes, `Release-set ${stage} artifact size mismatch`)
  requireEqual(metadata?.digest, `sha256:${checked.sha256}`, `Release-set ${stage} artifact digest mismatch`)
  requireEqual(metadata?.archive_download_url, `${githubApiOrigin}/repos/${EXPECTED_REPOSITORY}/actions/artifacts/${checked.artifactId}/zip`, `Release-set ${stage} artifact URL mismatch`)
  requireEqual(metadata?.workflow_run?.id, Number(checked.producer.runId), `Release-set ${stage} producer run mismatch`)
  requireEqual(String(metadata?.workflow_run?.repository_id), EXPECTED_REPOSITORY_ID, `Release-set ${stage} producer repository mismatch`)
  if (metadata?.workflow_run?.head_repository_id !== undefined) requireEqual(String(metadata.workflow_run.head_repository_id), EXPECTED_REPOSITORY_ID, `Release-set ${stage} producer source repository mismatch`)
  requireEqual(metadata?.workflow_run?.head_sha, checked.producer.sourceCommit, `Release-set ${stage} producer source mismatch`)
  requireEqual(metadata?.workflow_run?.head_branch, 'main', `Release-set ${stage} producer branch mismatch`)
  if (metadata?.workflow_run?.path !== undefined) requireEqual(metadata.workflow_run.path, RELEASE_SET_WORKFLOW, `Release-set ${stage} producer workflow mismatch`)
  if (expectedProducer !== undefined) requireEqual(canonicalJson(checked.producer), canonicalJson(releaseSetRunIdentity(expectedProducer, `Release-set ${stage} expected producer`)), `Release-set ${stage} producer identity mismatch`)
  return { binding: checked, metadata }
}

const githubArtifactMembers = async (zipBytes, workDir, expectedNames, stage) => {
  const zipFile = join(workDir, `${stage}-${process.pid}-${Math.random().toString(16).slice(2)}.zip`)
  await writeFile(zipFile, zipBytes, { flag: 'wx' })
  const members = await archiveMemberRecords(zipFile, 'zip')
  const expected = [...expectedNames]
  if (members.length !== expected.length || members.some(member => member.type !== 'file') || members.some(member => !expected.includes(member.name)) || new Set(members.map(member => member.name)).size !== members.length) fail(`Release-set ${stage} ZIP members do not match the exact receipt layout`)
  const bytes = new Map()
  for (const member of members) bytes.set(member.name, await commandBuffer('unzip', ['-p', zipFile, member.name]))
  return { zipFile, members: members.map(member => member.name).sort(), bytes }
}

export const githubRunAttempt = async (request, producer, deadlineControl, stage, current = false) => {
  const identity = releaseSetRunIdentity(producer, `${stage} expected producer`)
  const url = `${githubApiOrigin}/repos/${EXPECTED_REPOSITORY}/actions/runs/${identity.runId}/attempts/${identity.runAttempt}`
  const run = await githubObserverApiJson(request, url, deadlineControl, `${stage}-run`)
  return releaseSetValidateRunRecord(run, identity, { current })
}

export const githubObserveReleaseSetArtifact = async ({ request, binding, expectedProducer, deadlineControl, workDir, expectedMembers, stage, current = false }) => {
  const checked = releaseSetArtifactBinding(binding, `Release-set ${stage} binding`)
  await githubRunAttempt(request, checked.producer, deadlineControl, stage, current)
  const actual = await githubArtifactMetadata(request, checked, deadlineControl, expectedProducer, stage)
  const zip = await githubArtifactZipBytes(request, checked.artifactId, deadlineControl, stage)
  requireEqual(sha256Hex(zip.bytes), checked.sha256, `Release-set ${stage} raw ZIP digest mismatch`)
  requireEqual(zip.bytes.length, checked.sizeInBytes, `Release-set ${stage} raw ZIP size mismatch`)
  const extracted = await githubArtifactMembers(zip.bytes, workDir, expectedMembers, stage)
  const actualBinding = { ...checked, sha256: sha256Hex(zip.bytes), sizeInBytes: zip.bytes.length }
  return { binding: actualBinding, metadata: actual.metadata, zip, extracted }
}
