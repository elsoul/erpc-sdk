// Observing the npm package after it is published: metadata, bytes, provenance, and an installation
// in an empty project.

import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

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
import {
  npmCheckDeadline,
  npmDeadlineRemaining,
  npmDefaultRequest,
  npmInvalidateOutput,
  npmInvoke,
  npmRequireClaim,
  npmResponseBody,
  npmSafePath,
} from './observer-runtime.mjs'
import { inspectReleaseSetArtifactBytes } from './package-archive.mjs'
import { releaseSetArtifactFilename } from './plan.mjs'

const npmRegistryOrigin = 'https://registry.npmjs.org'
const npmRegistryExactUrl = version => `https://registry.npmjs.org/%40elsoul%2Ferpc-sdk/${version}`
export const npmTarballUrl = version => `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`

const npmCanonicalRegistry = value => {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.hostname !== 'registry.npmjs.org' || url.username || url.password || url.port || url.search || url.hash || !['', '/'].includes(url.pathname)) return null
    return npmRegistryOrigin
  } catch {
    return null
  }
}

const npmChildEnvironment = ({ workDir, emptyUserConfig, emptyGlobalConfig }) => ({
  PATH: process.env.PATH ?? '',
  TMPDIR: workDir,
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  NPM_CONFIG_USERCONFIG: emptyUserConfig,
  NPM_CONFIG_GLOBALCONFIG: emptyGlobalConfig,
  NPM_CONFIG_CACHE: join(workDir, 'npm-cache'),
  NPM_CONFIG_PREFIX: join(workDir, 'npm-prefix'),
  NPM_CONFIG_REGISTRY: npmRegistryOrigin,
  npm_config_registry: npmRegistryOrigin,
  NODE_OPTIONS: '',
  NODE_PATH: '',
})

const npmClaimsPython = String.raw`
import base64, json, sys
from cryptography import x509
from cryptography.hazmat.primitives import serialization

raw = base64.b64decode(json.load(open(sys.argv[1]))['rawBytes'])
cert = x509.load_der_x509_certificate(raw)
claims = {}
for extension in cert.extensions:
    oid = extension.oid.dotted_string
    if not oid.startswith('1.3.6.1.4.1.57264.'):
        continue
    value = getattr(extension.value, 'value', b'')
    if value[:1] == b'\x0c':
        length = value[1]
        offset = 2
        if length & 0x80:
            count = length & 0x7f
            length = int.from_bytes(value[offset:offset + count], 'big')
            offset += count
        value = value[offset:offset + length]
    try:
        claims[oid] = value.decode('utf-8')
    except UnicodeDecodeError:
        continue
print(json.dumps(claims, sort_keys=True))
`

const npmStrictInput = input => {
  releaseSetKeys(input, ['descriptor', 'planSha256', 'preparation', 'publisher', 'observer', 'workDir', 'outputFile', 'toolPaths'], 'npm observer input')
  releaseSetKeys(input.descriptor, ['kind', 'filename', 'name', 'version', 'sha256', 'files', 'profile'], 'npm observer descriptor')
  requireEqual(input.descriptor.kind, 'npm', 'npm observer descriptor kind mismatch')
  requireEqual(input.descriptor.name, '@elsoul/erpc-sdk', 'npm observer package identity mismatch')
  releaseSetVersion(input.descriptor.version, 'npm observer version')
  requireEqual(input.descriptor.filename, releaseSetArtifactFilename('npm', input.descriptor.version), 'npm observer archive filename mismatch')
  requireArchiveSha(input.descriptor.sha256, 'npm observer descriptor SHA-256')
  requireArchiveSha(input.planSha256, 'npm observer plan SHA-256')
  releaseSetKeys(input.preparation, ['sourceCommit', 'runId', 'runAttempt', 'artifactId', 'bindingArtifactId', 'planSha256'], 'npm observer preparation')
  requireSha(input.preparation.sourceCommit, 'npm observer preparation source')
  requireArchiveSha(input.preparation.planSha256, 'npm observer preparation plan SHA-256')
  requireEqual(input.preparation.planSha256, input.planSha256, 'npm observer preparation plan mismatch')
  for (const [value, label] of [[input.preparation.runId, 'npm observer preparation run ID'], [input.preparation.runAttempt, 'npm observer preparation attempt'], [input.preparation.artifactId, 'npm observer preparation artifact ID'], [input.preparation.bindingArtifactId, 'npm observer preparation binding artifact ID']]) requireFuturePositiveId(value, label)
  releaseSetKeys(input.publisher, ['repository', 'repositoryId', 'sourceCommit', 'workflowPath', 'ref', 'event', 'environment', 'publisherRunId', 'publisherAttempt'], 'npm observer publisher')
  requireEqual(input.publisher.repository, EXPECTED_REPOSITORY, 'npm observer publisher repository mismatch')
  requireEqual(String(input.publisher.repositoryId), EXPECTED_REPOSITORY_ID, 'npm observer publisher repository ID mismatch')
  requireEqual(input.publisher.sourceCommit, input.preparation.sourceCommit, 'npm observer publisher source mismatch')
  requireEqual(input.publisher.workflowPath, RELEASE_SET_WORKFLOW, 'npm observer publisher workflow mismatch')
  requireEqual(input.publisher.ref, 'refs/heads/main', 'npm observer publisher ref mismatch')
  requireEqual(input.publisher.event, 'workflow_dispatch', 'npm observer publisher event mismatch')
  requireEqual(input.publisher.environment, 'npm', 'npm observer publisher environment mismatch')
  requireFuturePositiveId(input.publisher.publisherRunId, 'npm observer publisher run ID')
  requireFuturePositiveId(input.publisher.publisherAttempt, 'npm observer publisher attempt')
  releaseSetKeys(input.observer, ['runId', 'runAttempt', 'workflowPath', 'sourceCommit'], 'npm observer context')
  requireFuturePositiveId(input.observer.runId, 'npm observer run ID')
  requireFuturePositiveId(input.observer.runAttempt, 'npm observer attempt')
  requireEqual(input.observer.workflowPath, RELEASE_SET_WORKFLOW, 'npm observer workflow mismatch')
  requireSha(input.observer.sourceCommit, 'npm observer source')
  releaseSetKeys(input.toolPaths, ['node', 'npmCli', 'python'], 'npm observer tool paths')
  for (const [name, value] of Object.entries(input.toolPaths)) npmSafePath(value, `npm observer ${name} path`)
  return input
}

/**
 * Execute the real read-only npm observation operation. Adapters are limited
 * to raw HTTP, subprocess, monotonic clock, and sleep; they cannot return a
 * trusted receipt or bypass any verification stage.
 */
export async function observeNpmRelease(input, adapters = {}) {
  const outputFile = await npmInvalidateOutput(input?.outputFile, input?.workDir, 'npm observer output file')
  npmStrictInput(input)
  const request = adapters.request ?? npmDefaultRequest
  const run = adapters.run ?? npmDefaultRun
  const now = adapters.now ?? (() => performance.now())
  const sleep = adapters.sleep ?? (milliseconds => new Promise(resolve_ => setTimeout(resolve_, milliseconds)))
  const workDir = npmSafePath(input.workDir, 'npm observer work directory')
  const workEntries = await readdir(workDir, { withFileTypes: true })
  if (workEntries.length !== 0) fail('npm-observe-work-directory-not-fresh')
  const started = now()
  const deadline = started + 600_000
  const deadlineControl = { now, deadline }
  const headers = { 'user-agent': RELEASE_USER_AGENT, accept: 'application/json' }
  const get = async (url, timeoutMs) => {
    const remaining = npmDeadlineRemaining(now, deadline)
    try {
      const response = await request(url, { headers, timeoutMs: Math.min(timeoutMs, remaining), deadline })
      npmCheckDeadline(now, deadline)
      return response
    } catch (error) {
      if (error?.message === 'npm-observe-deadline-exceeded') throw error
      fail('npm-observe-http-failed')
    }
  }
  const version = input.descriptor.version
  const exactUrl = npmRegistryExactUrl(version)
  const fullUrl = `${npmRegistryOrigin}/%40elsoul%2Ferpc-sdk`
  let exactResponse
  let fullResponse
  let exactPayload
  let exact404 = false
  while (true) {
    exactResponse = await get(exactUrl, 20_000)
    const exactBody = npmResponseBody(exactResponse)
    if (exactResponse.status === 200) {
      try { exactPayload = JSON.parse(exactBody.toString('utf8')) } catch { fail('npm-observe-exact-json-invalid') }
      exact404 = false
      break
    }
    if (exactResponse.status !== 404) fail(`npm-observe-exact-http-${exactResponse.status}`)
    exact404 = true
    const candidateFullResponse = await get(fullUrl, 20_000)
    if (candidateFullResponse.status === 200) {
      let candidateFullPayload
      try { candidateFullPayload = JSON.parse(npmResponseBody(candidateFullResponse).toString('utf8')) } catch { fail('npm-observe-full-json-invalid') }
      if (candidateFullPayload.name === '@elsoul/erpc-sdk' && candidateFullPayload.versions?.[version]) {
        fullResponse = candidateFullResponse
        break
      }
    } else if (candidateFullResponse.status !== 404) {
      fail(`npm-observe-full-http-${candidateFullResponse.status}`)
    }
    npmCheckDeadline(now, deadline)
    const remaining = npmDeadlineRemaining(now, deadline)
    await sleep(Math.min(30_000, remaining))
    npmCheckDeadline(now, deadline)
  }
  // A full-packument response from a prior exact-version 404 is never reused
  // after the exact endpoint becomes visible. Fetch the current packument.
  if (!fullResponse || exactResponse.status === 200) fullResponse = await get(fullUrl, 20_000)
  const fullBody = npmResponseBody(fullResponse)
  if (fullResponse.status !== 200) fail(`npm-observe-full-http-${fullResponse.status}`)
  let fullPayload
  try { fullPayload = JSON.parse(fullBody.toString('utf8')) } catch { fail('npm-observe-full-json-invalid') }
  if (fullPayload.name !== '@elsoul/erpc-sdk' || !fullPayload.versions?.[version]) fail('npm-observe-full-selected-version-missing')
  const selected = fullPayload.versions[version]
  const comparable = metadata => ({ name: metadata?.name, version: metadata?.version, tarball: metadata?.dist?.tarball, integrity: metadata?.dist?.integrity })
  if (!exact404 && canonicalJson(comparable(exactPayload)) !== canonicalJson(comparable(selected))) fail('npm-observe-exact-full-conflict')
  const metadata = selected
  if (metadata.name !== '@elsoul/erpc-sdk' || metadata.version !== version) fail('npm-observe-metadata-identity-failed')
  const canonicalUrl = npmTarballUrl(version)
  if (metadata.dist?.tarball !== canonicalUrl || typeof metadata.dist?.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(metadata.dist.integrity)) fail('npm-observe-metadata-integrity-failed')
  const archiveResponse = await get(canonicalUrl, 60_000)
  if (archiveResponse.status !== 200) fail(`npm-observe-archive-http-${archiveResponse.status}`)
  const archiveBytes = npmResponseBody(archiveResponse)
  npmCheckDeadline(now, deadline)
  const archivePath = join(workDir, input.descriptor.filename)
  await writeFile(archivePath, archiveBytes)
  const observedSha256 = sha256Hex(archiveBytes)
  const observedSha512 = createHash('sha512').update(archiveBytes).digest('hex')
  const observedSRI = `sha512-${createHash('sha512').update(archiveBytes).digest('base64')}`
  requireEqual(observedSha256, input.descriptor.sha256, 'npm-observe archive SHA-256 mismatch')
  requireEqual(observedSRI, metadata.dist.integrity, 'npm-observe archive SRI mismatch')
  const emptyUserConfig = join(workDir, 'empty-npmrc')
  const emptyGlobalConfig = join(workDir, 'empty-global-npmrc')
  await writeFile(emptyUserConfig, '')
  await writeFile(emptyGlobalConfig, '')
  const isolatedEnv = npmChildEnvironment({ workDir, emptyUserConfig, emptyGlobalConfig })
  const archiveExecutor = async (command, arguments_, options = {}) => {
    const remaining = npmDeadlineRemaining(now, deadline)
    const result = await npmBoundedExecFile(command, arguments_, {
      ...options,
      cwd: options.cwd ?? workDir,
      env: isolatedEnv,
      timeout: Math.min(options.timeout ?? Number.POSITIVE_INFINITY, remaining),
      killSignal: 'SIGTERM',
    })
    npmCheckDeadline(now, deadline)
    return result
  }
  await inspectReleaseSetArtifactBytes(input.descriptor, archivePath, input.publisher.sourceCommit, {
    execFile: archiveExecutor,
    commandMap: { python3: input.toolPaths.python },
  })

  const auditDirectory = await mkdtemp(join(workDir, 'audit-consumer-'))
  const smokeDirectory = await mkdtemp(join(workDir, 'smoke-consumer-'))
  const nodeVersion = await npmInvoke(run, input.toolPaths.node, ['--version'], { cwd: workDir, env: isolatedEnv }, 'node-version', deadlineControl)
  const npmVersion = await npmInvoke(run, input.toolPaths.node, [input.toolPaths.npmCli, '--version'], { cwd: workDir, env: isolatedEnv }, 'npm-version', deadlineControl)
  if (!/^v24\./.test(String(nodeVersion.stdout).trim()) || String(npmVersion.stdout).trim() !== '11.19.1') fail('npm-observe-tool-version-mismatch')
  const pythonVersion = await npmInvoke(run, input.toolPaths.python, ['-c', 'import sys, cryptography; print(sys.version.split()[0]); print(cryptography.__version__)'], { cwd: workDir, env: isolatedEnv }, 'python-version', deadlineControl)
  if (!/^3\.12\./m.test(pythonVersion.stdout) || !/^50\.0\.2$/m.test(pythonVersion.stdout)) fail('npm-observe-python-tool-version-mismatch')
  const install = await npmInvoke(run, input.toolPaths.node, [input.toolPaths.npmCli, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', auditDirectory, `@elsoul/erpc-sdk@${version}`, `--registry=${npmRegistryOrigin}`], { cwd: auditDirectory, env: isolatedEnv }, 'audit-install', deadlineControl)
  const lockFile = join(auditDirectory, 'package-lock.json')
  const lock = JSON.parse(await readFile(lockFile, 'utf8'))
  const lockMatches = Object.entries(lock.packages ?? {}).filter(([key]) => key === 'node_modules/@elsoul/erpc-sdk' || key.endsWith('/node_modules/@elsoul/erpc-sdk'))
  if (lockMatches.length !== 1) fail('npm-observe-audit-lock-target-ambiguous')
  const lockPackage = lockMatches[0][1]
  if (lockPackage.version !== version || lockPackage.resolved !== canonicalUrl || lockPackage.integrity !== metadata.dist.integrity) fail('npm-observe-audit-lock-binding-failed')
  const audit = await npmInvoke(run, input.toolPaths.node, [input.toolPaths.npmCli, 'audit', 'signatures', '--json', '--include-attestations', '--prefix', auditDirectory], { cwd: auditDirectory, env: isolatedEnv }, 'audit-signatures', deadlineControl)
  let auditPayload
  try { auditPayload = JSON.parse(audit.stdout) } catch { fail('npm-observe-audit-json-invalid') }
  if (!Array.isArray(auditPayload.invalid) || auditPayload.invalid.length !== 0 || !Array.isArray(auditPayload.missing) || auditPayload.missing.length !== 0 || !Array.isArray(auditPayload.verified)) fail('npm-observe-audit-result-invalid')
  const targets = auditPayload.verified.filter(item => item.name === '@elsoul/erpc-sdk' && item.version === version && npmCanonicalRegistry(item.registry) === npmRegistryOrigin)
  if (targets.length !== 1) fail('npm-observe-audit-target-ambiguous')
  const slsaBundles = (targets[0].attestationBundles ?? []).filter(bundle => bundle.predicateType === 'https://slsa.dev/provenance/v1' && bundle.bundle?.verificationMaterial?.certificate?.rawBytes && bundle.bundle?.dsseEnvelope?.payload)
  if (slsaBundles.length !== 1) fail('npm-observe-slsa-bundle-ambiguous')
  const slsa = slsaBundles[0].bundle
  const certificateFile = join(workDir, 'npm-certificate.json')
  await writeFile(certificateFile, JSON.stringify({ rawBytes: slsa.verificationMaterial.certificate.rawBytes }))
  const claimsResult = await npmInvoke(run, input.toolPaths.python, ['-c', npmClaimsPython, certificateFile], { cwd: workDir, env: isolatedEnv }, 'certificate-claims', deadlineControl)
  let claims
  try { claims = JSON.parse(claimsResult.stdout) } catch { fail('npm-observe-certificate-claims-invalid') }
  const expectedInvocation = `https://github.com/${EXPECTED_REPOSITORY}/actions/runs/${input.publisher.publisherRunId}/attempts/${input.publisher.publisherAttempt}`
  npmRequireClaim(claims, ['1.3.6.1.4.1.57264.1.8', '1.3.6.1.4.1.57264.1.1'], 'https://token.actions.githubusercontent.com', 'issuer')
  for (const [key, expected, label] of [
    ['1.3.6.1.4.1.57264.1.9', `https://github.com/${EXPECTED_REPOSITORY}/${RELEASE_SET_WORKFLOW}@refs/heads/main`, 'workflow-legacy'],
    ['1.3.6.1.4.1.57264.1.18', `https://github.com/${EXPECTED_REPOSITORY}/${RELEASE_SET_WORKFLOW}@refs/heads/main`, 'workflow'],
    ['1.3.6.1.4.1.57264.1.10', input.publisher.sourceCommit, 'source-legacy'],
    ['1.3.6.1.4.1.57264.1.13', input.publisher.sourceCommit, 'source'],
    ['1.3.6.1.4.1.57264.1.19', input.publisher.sourceCommit, 'source-workflow'],
    ['1.3.6.1.4.1.57264.1.12', `https://github.com/${EXPECTED_REPOSITORY}`, 'repository'],
    ['1.3.6.1.4.1.57264.1.14', 'refs/heads/main', 'ref'],
    ['1.3.6.1.4.1.57264.1.15', EXPECTED_REPOSITORY_ID, 'repository-id'],
    ['1.3.6.1.4.1.57264.1.20', 'workflow_dispatch', 'event'],
    ['1.3.6.1.4.1.57264.1.21', expectedInvocation, 'invocation'],
  ]) npmRequireClaim(claims, [key], expected, label)
  if (claims['1.3.6.1.4.1.57264.1.23'] !== undefined) requireEqual(claims['1.3.6.1.4.1.57264.1.23'], 'npm', 'npm-observe environment claim mismatch')
  if (claims['1.3.6.1.4.1.57264.1.24'] !== undefined) requireEqual(claims['1.3.6.1.4.1.57264.1.24'], `repo:elsoul@42315168/erpc-sdk@${EXPECTED_REPOSITORY_ID}:environment:npm`, 'npm-observe environment identity claim mismatch')
  let provenance
  try { provenance = JSON.parse(Buffer.from(slsa.dsseEnvelope.payload, 'base64').toString('utf8')) } catch { fail('npm-observe-slsa-payload-invalid') }
  const subject = provenance.subject?.filter(item => item.name === `pkg:npm/%40elsoul/erpc-sdk@${version}`)
  if (subject?.length !== 1 || subject[0].digest?.sha512 !== observedSha512) fail('npm-observe-slsa-subject-mismatch')
  const predicate = provenance.predicate
  const workflow = predicate?.buildDefinition?.externalParameters?.workflow
  const github = predicate?.buildDefinition?.internalParameters?.github
  const dependencies = predicate?.buildDefinition?.resolvedDependencies ?? []
  if (provenance.predicateType !== 'https://slsa.dev/provenance/v1' || workflow?.repository !== `https://github.com/${EXPECTED_REPOSITORY}` || workflow?.path !== RELEASE_SET_WORKFLOW || workflow?.ref !== 'refs/heads/main' || String(github?.repository_id) !== EXPECTED_REPOSITORY_ID || github?.event_name !== 'workflow_dispatch' || !dependencies.some(item => item.digest?.gitCommit === input.publisher.sourceCommit)) fail('npm-observe-slsa-build-binding-failed')
  if (predicate.runDetails?.metadata?.invocationId !== expectedInvocation) fail('npm-observe-slsa-invocation-mismatch')
  const smokeInstall = await npmInvoke(run, input.toolPaths.node, [input.toolPaths.npmCli, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', smokeDirectory, archivePath, `--registry=${npmRegistryOrigin}`], { cwd: smokeDirectory, env: isolatedEnv }, 'smoke-install', deadlineControl)
  const smokePackage = resolve(smokeDirectory, 'node_modules/@elsoul/erpc-sdk')
  const smokeMetadata = JSON.parse(await readFile(join(smokePackage, 'package.json'), 'utf8'))
  if (smokeMetadata.name !== '@elsoul/erpc-sdk' || smokeMetadata.version !== version || !smokePackage.startsWith(`${resolve(smokeDirectory)}${sep}`)) fail('npm-observe-smoke-identity-failed')
  const smokeRequire = await npmInvoke(run, input.toolPaths.node, ['-e', 'const fs=require("node:fs"); const path=require("node:path"); const root=fs.realpathSync(process.env.ERPC_EXPECTED_ROOT); const p=fs.realpathSync(require.resolve("@elsoul/erpc-sdk")); if (!p.startsWith(root + path.sep)) process.exit(2); require("@elsoul/erpc-sdk")'], { cwd: smokeDirectory, env: { ...isolatedEnv, ERPC_EXPECTED_ROOT: join(smokeDirectory, 'node_modules', '@elsoul', 'erpc-sdk') } }, 'smoke-require', deadlineControl)
  const smokeImport = await npmInvoke(run, input.toolPaths.node, ['--input-type=module', '-e', 'import fs from "node:fs"; import path from "node:path"; import { fileURLToPath } from "node:url"; const root=fs.realpathSync(process.env.ERPC_EXPECTED_ROOT); const p=await import.meta.resolve("@elsoul/erpc-sdk"); if (!p.startsWith("file://") || !fs.realpathSync(fileURLToPath(p)).startsWith(root + path.sep)) process.exit(2); await import("@elsoul/erpc-sdk")'], { cwd: smokeDirectory, env: { ...isolatedEnv, ERPC_EXPECTED_ROOT: join(smokeDirectory, 'node_modules', '@elsoul', 'erpc-sdk') } }, 'smoke-import', deadlineControl)
  npmCheckDeadline(now, deadline)
  const receipt = {
    schemaVersion: 1, kind: 'npm-public-observation', state: 'observed', repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID,
    planSha256: input.planSha256, preparation: input.preparation, descriptor: { kind: 'npm', name: '@elsoul/erpc-sdk', version, filename: input.descriptor.filename, expectedSha256: input.descriptor.sha256, observedSha256, observedSRI },
    registry: { exactUrl, fullUrl, exactStatus: exactResponse.status, fullStatus: fullResponse.status, exactBodySha256: sha256Hex(npmResponseBody(exactResponse)), fullBodySha256: sha256Hex(fullBody), tarballUrl: canonicalUrl },
    publisher: { ...input.publisher, invocation: expectedInvocation }, observer: input.observer, provenance: { certificateClaims: claims, subject: subject[0], workflow, invocation: predicate.runDetails.metadata.invocationId },
    toolVersions: { node: String(nodeVersion.stdout).trim(), npm: String(npmVersion.stdout).trim(), python: String(pythonVersion.stdout).trim() },
    consumer: { audit: { exitCode: audit.exitCode, invalid: auditPayload.invalid.length, missing: auditPayload.missing.length, verifiedTargetCount: targets.length }, smoke: { exitCodes: { install: smokeInstall.exitCode, require: smokeRequire.exitCode, import: smokeImport.exitCode }, packageRoot: 'external-consumer/node_modules/@elsoul/erpc-sdk' } },
    auth: { requested: false, uploadAttempted: false }, observedAt: new Date().toISOString(),
  }
  const temporaryOutput = `${outputFile}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`
  await writeFile(temporaryOutput, `${canonicalJson(receipt)}\n`, { flag: 'wx' })
  await rename(temporaryOutput, outputFile)
  try {
    npmCheckDeadline(now, deadline)
  } catch (error) {
    await rm(outputFile, { force: true })
    throw error
  }
  return receipt
}
