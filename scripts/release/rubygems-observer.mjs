// Observing the gem on RubyGems: metadata, bytes, and an installation on Ruby 3.1 and 3.4.

import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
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
  EXPECTED_REPOSITORY,
  EXPECTED_REPOSITORY_ID,
  RELEASE_SET_WORKFLOW,
  RELEASE_USER_AGENT,
} from './constants.mjs'
import { npmDefaultRequest, npmInvalidateOutput, npmResponseBody, npmSafePath } from './observer-runtime.mjs'
import { inspectReleaseSetArtifactBytes } from './package-archive.mjs'
import { releaseSetArtifactFilename } from './plan.mjs'
import {
  rubyCheckDeadline,
  rubyChildEnvironment,
  rubyConsumerProof,
  rubyConsumerScript,
  rubyDeadlineRemaining,
  rubyInvoke,
} from './rubygems-consumer.mjs'

const rubyGemsOrigin = 'https://rubygems.org'
const rubyGemsMetadataUrl = version => `${rubyGemsOrigin}/api/v2/rubygems/erpc-sdk/versions/${version}.json`
const rubyGemsDownloadUrl = version => `${rubyGemsOrigin}/downloads/erpc-sdk-${version}.gem`

const rubyStrictInput = input => {
  releaseSetKeys(input, ['descriptor', 'planSha256', 'preparation', 'observer', 'workDir', 'outputFile', 'toolPaths'], 'RubyGems observer input')
  releaseSetKeys(input.descriptor, ['kind', 'filename', 'name', 'version', 'sha256', 'files', 'profile'], 'RubyGems observer descriptor')
  requireEqual(input.descriptor.kind, 'rubygems', 'RubyGems observer descriptor kind mismatch')
  requireEqual(input.descriptor.name, 'erpc-sdk', 'RubyGems observer package identity mismatch')
  releaseSetVersion(input.descriptor.version, 'RubyGems observer version')
  requireEqual(input.descriptor.filename, releaseSetArtifactFilename('rubygems', input.descriptor.version), 'RubyGems observer archive filename mismatch')
  requireArchiveSha(input.descriptor.sha256, 'RubyGems observer descriptor SHA-256')
  requireArchiveSha(input.planSha256, 'RubyGems observer plan SHA-256')
  releaseSetKeys(input.preparation, ['sourceCommit', 'runId', 'runAttempt', 'artifactId', 'bindingArtifactId', 'planSha256'], 'RubyGems observer preparation')
  requireSha(input.preparation.sourceCommit, 'RubyGems observer preparation source')
  requireArchiveSha(input.preparation.planSha256, 'RubyGems observer preparation plan SHA-256')
  requireEqual(input.preparation.planSha256, input.planSha256, 'RubyGems observer preparation plan mismatch')
  for (const [value, label] of [[input.preparation.runId, 'RubyGems observer preparation run ID'], [input.preparation.runAttempt, 'RubyGems observer preparation attempt'], [input.preparation.artifactId, 'RubyGems observer preparation artifact ID'], [input.preparation.bindingArtifactId, 'RubyGems observer preparation binding artifact ID']]) requireFuturePositiveId(value, label)
  releaseSetKeys(input.observer, ['runId', 'runAttempt', 'workflowPath', 'sourceCommit'], 'RubyGems observer context')
  requireFuturePositiveId(input.observer.runId, 'RubyGems observer run ID')
  requireFuturePositiveId(input.observer.runAttempt, 'RubyGems observer attempt')
  requireEqual(input.observer.workflowPath, RELEASE_SET_WORKFLOW, 'RubyGems observer workflow mismatch')
  requireSha(input.observer.sourceCommit, 'RubyGems observer source')
  requireEqual(input.observer.sourceCommit, input.preparation.sourceCommit, 'RubyGems observer source mismatch')
  releaseSetKeys(input.toolPaths, ['ruby31', 'ruby34'], 'RubyGems observer tool paths')
  for (const [name, value] of Object.entries(input.toolPaths)) npmSafePath(value, `RubyGems observer ${name} path`)
  return input
}

const rubyValidateMetadata = (metadata, descriptor) => {
  if (!metadata || metadata.name !== descriptor.name || metadata.version !== descriptor.version || metadata.platform !== 'ruby') fail('rubygems-observe-metadata-identity-failed')
  if (metadata.sha !== descriptor.sha256) fail('rubygems-observe-metadata-digest-mismatch')
  for (const key of ['yanked', 'conflict', 'conflicted', 'version_yanked']) {
    if (metadata[key] !== undefined && metadata[key] !== false) fail(`rubygems-observe-metadata-${key}-conflict`)
  }
  return metadata
}

/** Execute exact RubyGems metadata, archive, and isolated Ruby 3.1/3.4 consumers. */
export async function observeRubyGemsRelease(input, adapters = {}) {
  const outputFile = await npmInvalidateOutput(input?.outputFile, input?.workDir, 'RubyGems observer output file', 'rubygems-public-observation')
  rubyStrictInput(input)
  const request = adapters.request ?? npmDefaultRequest
  const run = adapters.run ?? npmDefaultRun
  const now = adapters.now ?? (() => performance.now())
  const sleep = adapters.sleep ?? (milliseconds => new Promise(resolve_ => setTimeout(resolve_, milliseconds)))
  const workDir = npmSafePath(input.workDir, 'RubyGems observer work directory')
  const workEntries = await readdir(workDir, { withFileTypes: true })
  if (workEntries.length !== 0) fail('rubygems-observe-work-directory-not-fresh')
  const started = now()
  const deadline = started + 600_000
  const deadlineControl = { now, deadline }
  const headers = { 'user-agent': RELEASE_USER_AGENT, accept: 'application/json' }
  const get = async (url, timeoutMs, accept = 'application/json') => {
    const remaining = rubyDeadlineRemaining(now, deadline)
    try {
      const response = await request(url, { headers: { ...headers, accept }, timeoutMs: Math.min(timeoutMs, remaining), deadline })
      rubyCheckDeadline(now, deadline)
      return response
    } catch (error) {
      if (error?.message === 'rubygems-observe-deadline-exceeded') throw error
      fail('rubygems-observe-http-failed')
    }
  }
  const version = input.descriptor.version
  const metadataUrl = rubyGemsMetadataUrl(version)
  let metadataResponse
  while (true) {
    metadataResponse = await get(metadataUrl, 20_000)
    if (metadataResponse.status === 200) break
    if (metadataResponse.status !== 404) fail(`rubygems-observe-metadata-http-${metadataResponse.status}`)
    await sleep(Math.min(30_000, rubyDeadlineRemaining(now, deadline)))
    rubyCheckDeadline(now, deadline)
  }
  const metadataBody = npmResponseBody(metadataResponse)
  let metadata
  try { metadata = JSON.parse(metadataBody.toString('utf8')) } catch { fail('rubygems-observe-metadata-json-invalid') }
  rubyValidateMetadata(metadata, input.descriptor)
  const downloadUrl = rubyGemsDownloadUrl(version)
  let downloadResponse
  while (true) {
    downloadResponse = await get(downloadUrl, 60_000, 'application/octet-stream')
    if (downloadResponse.status === 200) break
    if (downloadResponse.status !== 404) fail(`rubygems-observe-download-http-${downloadResponse.status}`)
    await sleep(Math.min(30_000, rubyDeadlineRemaining(now, deadline)))
    rubyCheckDeadline(now, deadline)
  }
  const gemBytes = npmResponseBody(downloadResponse)
  const observedSha256 = sha256Hex(gemBytes)
  requireEqual(observedSha256, metadata.sha, 'RubyGems downloaded digest does not match registry metadata')
  requireEqual(observedSha256, input.descriptor.sha256, 'RubyGems downloaded digest does not match preparation')
  const gemPath = join(workDir, input.descriptor.filename)
  await writeFile(gemPath, gemBytes, { flag: 'wx' })
  const runtimes = [
    { key: 'ruby31', label: '3.1', command: input.toolPaths.ruby31 },
    { key: 'ruby34', label: '3.4', command: input.toolPaths.ruby34 },
  ]
  const runtimeRoots = new Map()
  for (const runtime of runtimes) {
    const runtimeDir = join(workDir, `ruby-${runtime.label}`)
    const gemHome = join(runtimeDir, 'gem-home')
    const gemCache = join(runtimeDir, 'gem-cache')
    const consumerDir = join(runtimeDir, 'consumer')
    const bundleConfig = join(runtimeDir, 'bundle-config')
    const gemrc = join(runtimeDir, 'empty-gemrc')
    await mkdir(gemHome, { recursive: true })
    await mkdir(gemCache, { recursive: true })
    await mkdir(consumerDir, { recursive: true })
    await mkdir(bundleConfig, { recursive: true })
    await writeFile(gemrc, '')
    runtimeRoots.set(runtime.key, { ...runtime, runtimeDir, gemHome, gemCache, consumerDir, bundleConfig, gemrc, env: rubyChildEnvironment({ workDir: runtimeDir, gemHome, gemCache, gemrc, bundleConfig }) })
  }
  const inspection = runtimeRoots.get('ruby34')
  const archiveExecutor = async (command, arguments_, options = {}) => {
    const timeout = Math.min(options.timeout ?? Number.POSITIVE_INFINITY, rubyDeadlineRemaining(now, deadline))
    const result = await npmBoundedExecFile(command, arguments_, { ...options, cwd: options.cwd ?? inspection.runtimeDir, env: inspection.env, timeout, killSignal: 'SIGTERM' })
    rubyCheckDeadline(now, deadline)
    return result
  }
  const archiveEvidence = await inspectReleaseSetArtifactBytes(input.descriptor, gemPath, input.preparation.sourceCommit, { execFile: archiveExecutor, commandMap: { ruby: input.toolPaths.ruby34 } })
  const consumers = {}
  for (const runtime of runtimes) {
    const isolated = runtimeRoots.get(runtime.key)
    const versionResult = await rubyInvoke(run, runtime.command, ['-e', 'print RUBY_VERSION'], { cwd: isolated.consumerDir, env: isolated.env }, `${runtime.label}-version`, deadlineControl)
    const actualRuntime = String(versionResult.stdout).trim()
    if (!new RegExp(`^${runtime.label}\\.`).test(actualRuntime)) fail(`rubygems-observe-${runtime.label}-interpreter-mismatch`)
    const consumerScript = join(isolated.runtimeDir, 'consumer.rb')
    await writeFile(consumerScript, rubyConsumerScript, { flag: 'wx' })
    const installResult = await rubyInvoke(run, runtime.command, ['-S', 'gem', 'install', '--norc', gemPath, '--install-dir', isolated.gemHome, '--both', '--clear-sources', '--source', `${rubyGemsOrigin}/`, '--no-document'], { cwd: isolated.consumerDir, env: isolated.env }, `${runtime.label}-install`, deadlineControl)
    const consumerResult = await rubyInvoke(run, runtime.command, [consumerScript, isolated.gemHome, version, runtime.label], { cwd: isolated.consumerDir, env: isolated.env }, `${runtime.label}-consumer`, deadlineControl)
    const proof = await rubyConsumerProof(consumerResult, runtime.label, version, isolated.gemHome)
    consumers[runtime.key] = { ruby: actualRuntime, installExitCode: installResult.exitCode, ...proof }
  }
  rubyCheckDeadline(now, deadline)
  const receipt = {
    schemaVersion: 1,
    kind: 'rubygems-public-observation',
    state: 'observed',
    complete: true,
    repository: EXPECTED_REPOSITORY,
    repositoryId: EXPECTED_REPOSITORY_ID,
    planSha256: input.planSha256,
    preparation: input.preparation,
    observer: input.observer,
    version,
    metadata: { url: metadataUrl, status: metadataResponse.status, bodySha256: sha256Hex(metadataBody), name: metadata.name, version: metadata.version, platform: metadata.platform, registrySha256: metadata.sha, yanked: metadata.yanked },
    download: { url: downloadUrl, status: downloadResponse.status, sha256: observedSha256, sizeInBytes: gemBytes.length },
    archive: { filename: archiveEvidence.filename, sha256: archiveEvidence.sha256, members: archiveEvidence.members },
    consumers,
    auth: { requested: false, uploadAttempted: false },
    observedAt: new Date().toISOString(),
  }
  const temporaryOutput = `${outputFile}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`
  await writeFile(temporaryOutput, `${canonicalJson(receipt)}\n`, { flag: 'wx' })
  await rename(temporaryOutput, outputFile)
  try { rubyCheckDeadline(now, deadline) } catch (error) { await rm(outputFile, { force: true }); throw error }
  return receipt
}
