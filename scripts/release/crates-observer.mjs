// Observing the crate on crates.io: what the registry says about a version, and the bytes it
// serves.

import { readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  ARCHIVE_SHA256,
  canonicalJson,
  fail,
  releaseSetKeys,
  releaseSetVersion,
  requireArchiveSha,
  requireEqual,
  requireFuturePositiveId,
  requireSha,
  sha256Hex,
} from './checks.mjs'
import { npmBoundedExecFile, npmDefaultRun } from './child-process.mjs'
import {
  CRATE_NAME,
  EXPECTED_REPOSITORY,
  EXPECTED_REPOSITORY_ID,
  RELEASE_SET_RUST_MODES,
  RELEASE_SET_WORKFLOW,
  RELEASE_USER_AGENT,
} from './constants.mjs'
import { npmDefaultRequest, npmInvalidateOutput, npmResponseBody, npmSafePath } from './observer-runtime.mjs'
import { inspectReleaseSetRustArchiveBytes } from './package-archive.mjs'

/** Classify the fixed crates.io API response before any authentication. */
export function classifyRegistryResponse({
  status,
  body,
  expectedVersion,
  expectedChecksum,
}) {
  const numericStatus = Number(status)
  if (numericStatus === 404) return { state: 'absent' }
  if (numericStatus !== 200) {
    return { state: 'http-error', status: numericStatus }
  }

  let payload
  try {
    payload = JSON.parse(body)
  } catch {
    return { state: 'malformed' }
  }
  const version = payload?.version
  if (
    version === null ||
    typeof version !== 'object' ||
    Array.isArray(version) ||
    version.crate !== CRATE_NAME ||
    version.num !== expectedVersion ||
    typeof version.checksum !== 'string' ||
    !ARCHIVE_SHA256.test(version.checksum) ||
    typeof version.yanked !== 'boolean'
  ) {
    return { state: 'malformed' }
  }
  if (version.yanked !== false) return { state: 'yanked' }
  if (expectedChecksum !== undefined && version.checksum !== expectedChecksum) {
    return { state: 'conflict', checksum: version.checksum }
  }
  return { state: 'match', checksum: version.checksum }
}

const cratesIoOrigin = 'https://crates.io'
const cratesIoMetadataUrl = version => `${cratesIoOrigin}/api/v1/crates/${CRATE_NAME}/${version}`
const cratesIoDownloadUrl = version => `${cratesIoOrigin}/api/v1/crates/${CRATE_NAME}/${version}/download`
const cratesIoStaticDownloadUrl = version => `https://static.crates.io/crates/${CRATE_NAME}/${CRATE_NAME}-${version}.crate`

const rustObserverDescriptor = descriptor => {
  releaseSetKeys(descriptor, ['mode', 'version', 'sourceCommit', 'sha256', 'archive', 'reuse', 'prepared'], 'Rust observer descriptor')
  if (!RELEASE_SET_RUST_MODES.includes(descriptor.mode)) fail('Rust observer mode is invalid')
  releaseSetVersion(descriptor.version, 'Rust observer version')
  requireSha(descriptor.sourceCommit, 'Rust observer source commit')
  requireArchiveSha(descriptor.sha256, 'Rust observer archive SHA-256')
  const filename = `${CRATE_NAME}-${descriptor.version}.crate`
  if (descriptor.mode === 'reuse') {
    if (descriptor.archive !== undefined || descriptor.prepared !== undefined) fail('Rust reuse observer descriptor contains publish fields')
    releaseSetKeys(descriptor.reuse, ['registry', 'downloadUrl', 'sourceCommit', 'sha256', 'sizeInBytes', 'yanked'], 'Rust observer reuse')
    requireEqual(descriptor.reuse.registry, 'crates.io', 'Rust observer reuse registry mismatch')
    requireEqual(descriptor.reuse.downloadUrl, cratesIoDownloadUrl(descriptor.version), 'Rust observer reuse URL mismatch')
    requireEqual(descriptor.reuse.sourceCommit, descriptor.sourceCommit, 'Rust observer reuse source mismatch')
    requireEqual(descriptor.reuse.sha256, descriptor.sha256, 'Rust observer reuse checksum mismatch')
    requireEqual(descriptor.reuse.yanked, false, 'Rust observer reuse is yanked')
  } else {
    if (descriptor.reuse !== undefined) fail('Rust publish observer descriptor contains reuse fields')
    releaseSetKeys(descriptor.archive, ['filename', 'sha256'], 'Rust observer archive')
    requireEqual(descriptor.archive.filename, filename, 'Rust observer archive filename mismatch')
    requireEqual(descriptor.archive.sha256, descriptor.sha256, 'Rust observer archive checksum mismatch')
  }
  return { mode: descriptor.mode, version: descriptor.version, sourceCommit: descriptor.sourceCommit, sha256: descriptor.sha256, filename }
}

const rustObserverInput = input => {
  releaseSetKeys(input, ['descriptor', 'planSha256', 'preparation', 'observer', 'workDir', 'outputFile'], 'Rust observer input')
  const descriptor = rustObserverDescriptor(input.descriptor)
  if (input.planSha256 !== undefined) requireArchiveSha(input.planSha256, 'Rust observer plan SHA-256')
  if (input.preparation !== undefined) {
    releaseSetKeys(input.preparation, ['sourceCommit', 'runId', 'runAttempt', 'artifactId', 'bindingArtifactId', 'planSha256'], 'Rust observer preparation')
    requireSha(input.preparation.sourceCommit, 'Rust observer preparation source')
    requireFuturePositiveId(input.preparation.runId, 'Rust observer preparation run ID')
    requireFuturePositiveId(input.preparation.runAttempt, 'Rust observer preparation attempt')
    requireFuturePositiveId(input.preparation.artifactId, 'Rust observer preparation artifact ID')
    requireFuturePositiveId(input.preparation.bindingArtifactId, 'Rust observer preparation binding artifact ID')
    requireArchiveSha(input.preparation.planSha256, 'Rust observer preparation plan SHA-256')
    if (input.planSha256 !== undefined) requireEqual(input.preparation.planSha256, input.planSha256, 'Rust observer preparation plan mismatch')
  }
  releaseSetKeys(input.observer, ['runId', 'runAttempt', 'workflowPath', 'sourceCommit'], 'Rust observer context')
  requireFuturePositiveId(input.observer.runId, 'Rust observer run ID')
  requireFuturePositiveId(input.observer.runAttempt, 'Rust observer attempt')
  requireEqual(input.observer.workflowPath, RELEASE_SET_WORKFLOW, 'Rust observer workflow mismatch')
  requireSha(input.observer.sourceCommit, 'Rust observer source')
  return { ...input, descriptor }
}

const rustObserverDeadlineRemaining = (now, deadline) => {
  const remaining = deadline - now()
  if (!(remaining > 0)) fail('rust-observe-deadline-exceeded')
  return Math.max(1, Math.ceil(remaining))
}

const rustObserverCheckDeadline = (now, deadline) => {
  if (now() >= deadline) fail('rust-observe-deadline-exceeded')
}

const rustObserverIncomplete = ({ input, metadataUrl, metadataResponse, planSha256 }) => ({
  schemaVersion: 1,
  kind: 'rust-artifact-observation',
  state: 'incomplete',
  complete: false,
  repository: EXPECTED_REPOSITORY,
  repositoryId: EXPECTED_REPOSITORY_ID,
  mode: input.descriptor.mode,
  version: input.descriptor.version,
  planSha256,
  preparation: input.preparation,
  observer: input.observer,
  metadata: { url: metadataUrl, status: metadataResponse.status, bodySha256: sha256Hex(npmResponseBody(metadataResponse)) },
  auth: { requested: false, uploadAttempted: false },
})

/** Observe a crates.io artifact and its actual source archive without publication claims. */
export async function observeRustArtifact(input, adapters = {}) {
  const outputFile = await npmInvalidateOutput(input?.outputFile, input?.workDir, 'Rust observer output file', 'rust-artifact-observation')
  const normalizedInput = rustObserverInput(input)
  const request = adapters.request ?? npmDefaultRequest
  const now = adapters.now ?? (() => performance.now())
  const sleep = adapters.sleep ?? (milliseconds => new Promise(resolve_ => setTimeout(resolve_, milliseconds)))
  const run = adapters.run ?? npmDefaultRun
  const workDir = npmSafePath(input.workDir, 'Rust observer work directory')
  const workEntries = await readdir(workDir, { withFileTypes: true })
  if (workEntries.length !== 0) fail('rust-observe-work-directory-not-fresh')
  const deadline = now() + 600_000
  const headers = { 'user-agent': RELEASE_USER_AGENT, accept: 'application/json' }
  const get = async (url, timeoutMs, accept = 'application/json') => {
    const response = await request(url, { headers: { ...headers, accept }, timeoutMs: Math.min(timeoutMs, rustObserverDeadlineRemaining(now, deadline)), deadline })
    return response
  }
  const fetch404Bounded = async (url, timeoutMs, accept, allowRedirect = false) => {
    let lastResponse
    while (true) {
      if (lastResponse !== undefined && now() >= deadline) return { response: lastResponse, incomplete: true }
      const response = await get(url, timeoutMs, accept)
      lastResponse = response
      if (response.status === 200) return { response, incomplete: false }
      if (allowRedirect && [301, 302, 303, 307, 308].includes(response.status)) return { response, incomplete: false }
      if (response.status !== 404) fail(`rust-observe-http-${response.status}`)
      if (now() >= deadline) return { response, incomplete: true }
      await sleep(Math.min(30_000, rustObserverDeadlineRemaining(now, deadline)))
      if (now() >= deadline) return { response, incomplete: true }
    }
  }
  const version = normalizedInput.descriptor.version
  const metadataUrl = cratesIoMetadataUrl(version)
  const metadataResult = await fetch404Bounded(metadataUrl, 30_000)
  if (metadataResult.incomplete) return rustObserverIncomplete({ input: normalizedInput, metadataUrl, metadataResponse: metadataResult.response, planSha256: input.planSha256 })
  const metadataBody = npmResponseBody(metadataResult.response)
  let metadata
  try { metadata = JSON.parse(metadataBody.toString('utf8')) } catch { fail('rust-observe-metadata-json-invalid') }
  const classification = classifyRegistryResponse({ status: metadataResult.response.status, body: metadataBody.toString('utf8'), expectedVersion: version, expectedChecksum: normalizedInput.descriptor.sha256 })
  if (classification.state !== 'match') fail(`rust-observe-metadata-${classification.state}`)
  const apiDownloadUrl = cratesIoDownloadUrl(version)
  const staticDownloadUrl = cratesIoStaticDownloadUrl(version)
  let currentUrl = apiDownloadUrl
  const redirects = []
  let downloadResponse
  while (true) {
    const result = await fetch404Bounded(currentUrl, 60_000, 'application/octet-stream', true)
    if (result.incomplete) return { ...rustObserverIncomplete({ input: normalizedInput, metadataUrl, metadataResponse: metadataResult.response, planSha256: input.planSha256 }), download: { url: currentUrl, status: result.response.status } }
    downloadResponse = result.response
    if (downloadResponse.status === 200) break
    const location = downloadResponse.headers?.location ?? downloadResponse.headers?.Location
    if (![301, 302, 303, 307, 308].includes(downloadResponse.status) || location !== staticDownloadUrl || redirects.includes(location)) fail('rust-observe-download-redirect-unsafe')
    redirects.push(location)
    currentUrl = location
  }
  rustObserverCheckDeadline(now, deadline)
  const crateBytes = npmResponseBody(downloadResponse)
  const observedSha256 = sha256Hex(crateBytes)
  requireEqual(observedSha256, classification.checksum, 'Rust downloaded digest does not match registry metadata')
  requireEqual(observedSha256, normalizedInput.descriptor.sha256, 'Rust downloaded digest does not match preparation')
  const cratePath = join(workDir, normalizedInput.descriptor.filename)
  await writeFile(cratePath, crateBytes, { flag: 'wx' })
  const archiveExecutor = async (command, arguments_, options = {}) => {
    const result = await npmBoundedExecFile(command, arguments_, { ...options, cwd: options.cwd ?? workDir, env: { PATH: process.env.PATH ?? '', TMPDIR: workDir, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }, timeout: Math.min(options.timeout ?? Number.POSITIVE_INFINITY, rustObserverDeadlineRemaining(now, deadline)), killSignal: 'SIGTERM' })
    rustObserverCheckDeadline(now, deadline)
    return result
  }
  const archive = await inspectReleaseSetRustArchiveBytes({ filePath: cratePath, version, sourceCommit: normalizedInput.descriptor.sourceCommit, execution: { execFile: archiveExecutor } })
  rustObserverCheckDeadline(now, deadline)
  const receipt = {
    schemaVersion: 1,
    kind: 'rust-artifact-observation',
    state: 'observed',
    complete: true,
    repository: EXPECTED_REPOSITORY,
    repositoryId: EXPECTED_REPOSITORY_ID,
    registry: 'crates.io',
    mode: normalizedInput.descriptor.mode,
    version,
    planSha256: input.planSha256,
    preparation: input.preparation,
    observer: input.observer,
    metadata: { url: metadataUrl, status: metadataResult.response.status, bodySha256: sha256Hex(metadataBody), checksum: classification.checksum, yanked: false },
    download: { requestedUrl: apiDownloadUrl, url: currentUrl, status: downloadResponse.status, redirects, sha256: observedSha256, sizeInBytes: crateBytes.length },
    archive: { filename: normalizedInput.descriptor.filename, sha256: observedSha256, members: archive, sourceCommit: normalizedInput.descriptor.sourceCommit, pathInVcs: 'packages/rust' },
    auth: { requested: false, uploadAttempted: false },
    observedAt: new Date().toISOString(),
  }
  const temporaryOutput = `${outputFile}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`
  await writeFile(temporaryOutput, `${canonicalJson(receipt)}\n`, { flag: 'wx' })
  await rename(temporaryOutput, outputFile)
  try { rustObserverCheckDeadline(now, deadline) } catch (error) { await rm(outputFile, { force: true }); throw error }
  return receipt
}
