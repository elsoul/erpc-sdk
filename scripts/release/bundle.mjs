// The prepared bundle: the prepare run completes the plan from the built files, and the publish run
// checks that it holds exactly the files, the plan and the run that were approved.

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { archiveEntries } from './archive-reader.mjs'
import {
  canonicalJson,
  fail,
  releaseSetKeys,
  releaseSetString,
  releaseSetVersion,
  requireArchiveSha,
  requireEqual,
  requireFuturePositiveId,
  requireSha,
  safeRelativePath,
  sha256File,
  sha256Hex,
} from './checks.mjs'
import { commandText, execFile } from './child-process.mjs'
import { validateReleaseSetCIEvidence } from './ci-proof.mjs'
import {
  EXPECTED_REPOSITORY,
  EXPECTED_REPOSITORY_ID,
  RELEASE_SET_ARTIFACT_KINDS,
  RELEASE_SET_BINDING_KIND,
  RELEASE_SET_NON_RUST_PROFILE,
  RELEASE_SET_SCHEMA_VERSION,
  RELEASE_SET_WORKFLOW,
} from './constants.mjs'
import { buildGoInventory } from './go-inventory.mjs'
import {
  inspectReleaseSetArtifactBytes,
  releaseSetInspectRustArchive,
  releaseSetReadMetadata,
} from './package-archive.mjs'
import {
  buildReleaseSetPlan,
  releaseSetArtifactFilename,
  releaseSetArtifactName,
  releaseSetExpectedBundleFiles,
  releaseSetPlanDigest,
  validateReleaseSetContext,
  validateReleaseSetPlan,
  validateReleaseSetTemplateIdentity,
} from './plan.mjs'

/** Build a schema2 plan and all fixed sidecars from measured archive/Go bytes. */
export async function prepareReleaseSetBundle({ template, artifactDirectory, goRoot, planFile, context, ciEvidence, reviewedPlanSha256 }) {
  if (context !== undefined) validateReleaseSetTemplateIdentity(template, context)
  if (context !== undefined && ciEvidence === undefined) fail('Release-set preparation requires actual CI evidence')
  const input = structuredClone(template)
  const runtimeSource = context?.expectedCommit ?? input.sourceCommit
  const runtimeCiProof = ciEvidence === undefined ? input.ciProof : validateReleaseSetCIEvidence(ciEvidence, runtimeSource)
  if (context !== undefined) {
    input.sourceCommit = runtimeSource
    input.controlCommit = runtimeSource
    input.workflowRevision = runtimeSource
    input.event = { name: context.eventName, ref: context.eventRef, sha: context.eventSha }
    input.checkoutHead = context.checkoutHead
    input.checkoutStatus = context.checkoutStatus
    input.ciProof = runtimeCiProof
    input.go = { ...input.go, sourceCommit: runtimeSource }
    input.tags = { ...input.tags, commit: runtimeSource }
  }
  const version = input.versions?.nonRustVersion
  releaseSetVersion(version, 'Release-set non-Rust version')
  const artifacts = []
  for (const kind of RELEASE_SET_ARTIFACT_KINDS) {
    const templateArtifact = input.artifacts?.find(item => item.kind === kind)
    if (templateArtifact === undefined) fail(`Release-set template is missing ${kind}`)
    const filename = releaseSetArtifactFilename(kind, version)
    const filePath = join(artifactDirectory, filename)
    const descriptor = { ...templateArtifact, kind, filename, name: releaseSetArtifactName(kind), version, profile: RELEASE_SET_NON_RUST_PROFILE, sha256: await sha256File(filePath), files: await releaseSetReadMetadata(filePath, kind, version, releaseSetArtifactName(kind)) }
    const inspected = await inspectReleaseSetArtifactBytes(descriptor, filePath, runtimeSource)
    artifacts.push({ ...descriptor, files: inspected.members })
  }
  const goInventory = await buildGoInventory(goRoot)
  const plan = buildReleaseSetPlan({ ...input, artifacts, go: { ...input.go, inventory: goInventory } })
  if (context !== undefined) validateReleaseSetContext(context, plan)
  const planSha256 = releaseSetPlanDigest(plan)
  if (reviewedPlanSha256 !== undefined) {
    requireArchiveSha(reviewedPlanSha256, 'Release-set reviewed plan digest')
    requireEqual(reviewedPlanSha256, planSha256, 'Release-set reviewed plan digest mismatch')
  }
  await writeFile(join(artifactDirectory, 'release-set-plan.json'), `${canonicalJson(plan)}\n`)
  await writeFile(join(artifactDirectory, 'release-set-plan.sha256'), `${releaseSetPlanDigest(plan)}\n`)
  await writeFile(join(artifactDirectory, 'release-body.md'), plan.githubRelease.body)
  await writeFile(join(artifactDirectory, 'go-inventory.json'), `${canonicalJson(plan.go.inventory)}\n`)
  const checksumFiles = releaseSetExpectedBundleFiles(plan).filter(file => file !== 'checksums.txt')
  const checksums = []
  for (const filename of checksumFiles) checksums.push(`${await sha256File(join(artifactDirectory, filename))}  ./${filename}`)
  await writeFile(join(artifactDirectory, 'checksums.txt'), `${checksums.join('\n')}\n`)
  await writeFile(planFile, `${canonicalJson(plan)}\n`)
  return plan
}

const releaseSetNormalizeChecksumPath = value => {
  if (typeof value !== 'string') fail('Release-set checksum filename is missing')
  let normalized = value.trim()
  if (normalized.startsWith('./')) normalized = normalized.slice(2)
  safeRelativePath(normalized)
  return normalized
}

export function parseReleaseSetChecksums(source) {
  const records = String(source).split(/\r?\n/).filter(Boolean)
  if (records.length === 0) fail('Release-set checksum manifest is empty')
  const checksums = new Map()
  for (const line of records) {
    const match = line.match(/^([0-9a-f]{64})\s+(?:\*?)(.+)$/)
    if (!match) fail('Release-set checksum manifest has a malformed line')
    const filename = releaseSetNormalizeChecksumPath(match[2])
    if (checksums.has(filename)) fail(`Release-set checksum manifest duplicates ${filename}`)
    checksums.set(filename, match[1])
  }
  return checksums
}

/** Verify the complete prepared bundle and return prepared-byte evidence only. */
export async function ingestReleaseSetBundle({ plan, artifactDirectory }) {
  const normalized = validateReleaseSetPlan(plan)
  const expectedFiles = releaseSetExpectedBundleFiles(normalized)
  const entries = await readdir(artifactDirectory, { withFileTypes: true })
  if (entries.length !== expectedFiles.length || entries.some(entry => !entry.isFile() || !expectedFiles.includes(entry.name))) fail('Release-set bundle has missing, extra, or non-file members')
  const planBytes = JSON.parse(await readFile(join(artifactDirectory, 'release-set-plan.json'), 'utf8'))
  requireEqual(canonicalJson(planBytes), canonicalJson(normalized), 'Release-set plan sidecar mismatch')
  requireEqual((await readFile(join(artifactDirectory, 'release-set-plan.sha256'), 'utf8')).trim(), releaseSetPlanDigest(normalized), 'Release-set plan digest sidecar mismatch')
  requireEqual(await readFile(join(artifactDirectory, 'release-body.md'), 'utf8'), normalized.githubRelease.body, 'Release-set body sidecar mismatch')
  requireEqual(canonicalJson(JSON.parse(await readFile(join(artifactDirectory, 'go-inventory.json'), 'utf8'))), canonicalJson(normalized.go.inventory), 'Release-set Go inventory sidecar mismatch')
  const checksums = parseReleaseSetChecksums(await readFile(join(artifactDirectory, 'checksums.txt'), 'utf8'))
  const checksumExpected = expectedFiles.filter(file => file !== 'checksums.txt')
  if (checksums.size !== checksumExpected.length || checksumExpected.some(file => !checksums.has(file))) fail('Release-set checksum manifest file set mismatch')
  for (const filename of checksumExpected) requireEqual(checksums.get(filename), await sha256File(join(artifactDirectory, filename)), `Release-set checksum mismatch for ${filename}`)
  const prepared = []
  for (const artifact of normalized.artifacts) prepared.push(await inspectReleaseSetArtifactBytes(artifact, join(artifactDirectory, artifact.filename), normalized.sourceCommit))
  if (normalized.rust.mode === 'publish') {
    const rustPath = join(artifactDirectory, normalized.rust.archive.filename)
    requireEqual(await sha256File(rustPath), normalized.rust.sha256, 'Prepared Rust archive bytes do not match')
    prepared.push({ filename: normalized.rust.archive.filename, sha256: normalized.rust.sha256, members: await releaseSetInspectRustArchive(rustPath, normalized.rust.version, normalized.rust.sourceCommit) })
  }
  return { plan: normalized, prepared }
}

export function validateReleaseSetPreparationBinding(binding, { plan, expected = {} }) {
  const normalized = validateReleaseSetPlan(plan)
  releaseSetKeys(binding, ['schemaVersion', 'kind', 'repository', 'repositoryId', 'workflowPath', 'sourceCommit', 'versions', 'runId', 'runAttempt', 'artifactId', 'planSha256'], 'Release-set preparation binding')
  requireEqual(binding.schemaVersion, RELEASE_SET_SCHEMA_VERSION, 'Release-set binding schema mismatch')
  requireEqual(binding.kind, RELEASE_SET_BINDING_KIND, 'Release-set binding kind mismatch')
  requireEqual(binding.repository, EXPECTED_REPOSITORY, 'Release-set binding repository mismatch')
  requireEqual(String(binding.repositoryId), EXPECTED_REPOSITORY_ID, 'Release-set binding repository ID mismatch')
  requireEqual(binding.workflowPath, RELEASE_SET_WORKFLOW, 'Release-set binding workflow mismatch')
  requireEqual(binding.sourceCommit, normalized.sourceCommit, 'Release-set binding source mismatch')
  releaseSetKeys(binding.versions, ['nonRustVersion', 'rustVersion'], 'Release-set binding versions')
  requireEqual(binding.versions.nonRustVersion, normalized.versions.nonRustVersion, 'Release-set binding non-Rust version mismatch')
  requireEqual(binding.versions.rustVersion, normalized.versions.rustVersion, 'Release-set binding Rust version mismatch')
  for (const [value, label] of [[binding.runId, 'Release-set binding run ID'], [binding.runAttempt, 'Release-set binding attempt'], [binding.artifactId, 'Release-set binding artifact ID']]) requireFuturePositiveId(value, label)
  requireArchiveSha(binding.planSha256, 'Release-set binding plan hash')
  requireEqual(binding.planSha256, releaseSetPlanDigest(normalized), 'Release-set binding plan hash mismatch')
  for (const key of ['runId', 'runAttempt', 'artifactId']) if (expected[key] !== undefined) requireEqual(String(binding[key]), String(expected[key]), `Release-set binding ${key} mismatch`)
  return binding
}

export function validateReleaseSetPreparationMetadata({ plan, run, artifact, bindingArtifact, expected }) {
  const normalized = validateReleaseSetPlan(plan)
  const runId = requireFuturePositiveId(expected.runId, 'Release-set preparation run ID')
  const runAttempt = requireFuturePositiveId(expected.runAttempt, 'Release-set preparation attempt')
  const artifactId = requireFuturePositiveId(expected.artifactId, 'Release-set preparation artifact ID')
  const bindingArtifactId = requireFuturePositiveId(expected.bindingArtifactId, 'Release-set binding artifact ID')
  requireSha(expected.sourceCommit, 'Release-set preparation source')
  requireEqual(expected.sourceCommit, normalized.sourceCommit, 'Release-set preparation source does not match the plan')
  requireEqual(run?.id, Number(runId), 'Release-set preparation run ID mismatch')
  requireEqual(run?.run_attempt, Number(runAttempt), 'Release-set preparation attempt mismatch')
  requireEqual(run?.status, 'completed', 'Release-set preparation run is not complete')
  requireEqual(run?.conclusion, 'success', 'Release-set preparation run did not succeed')
  requireEqual(run?.event, 'workflow_dispatch', 'Release-set preparation event mismatch')
  requireEqual(run?.head_branch, 'main', 'Release-set preparation branch mismatch')
  requireEqual(run?.head_sha, normalized.sourceCommit, 'Release-set preparation source mismatch')
  requireEqual(run?.path, RELEASE_SET_WORKFLOW, 'Release-set preparation workflow mismatch')
  requireEqual(run?.repository?.full_name, EXPECTED_REPOSITORY, 'Release-set preparation repository mismatch')
  requireEqual(String(run?.repository?.id), EXPECTED_REPOSITORY_ID, 'Release-set preparation repository ID mismatch')
  const checkArtifact = (record, id, label) => {
    requireEqual(record?.id, Number(id), `${label} ID mismatch`)
    requireEqual(record?.expired, false, `${label} is expired`)
    if (!Number.isSafeInteger(record?.size_in_bytes) || record.size_in_bytes <= 0) fail(`${label} size is invalid`)
    releaseSetString(record?.name, `${label} name`)
    requireEqual(record?.workflow_run?.id, Number(runId), `${label} run binding mismatch`)
    requireEqual(String(record?.workflow_run?.repository_id), EXPECTED_REPOSITORY_ID, `${label} repository binding mismatch`)
    if (record?.workflow_run?.head_repository_id !== undefined) requireEqual(String(record.workflow_run.head_repository_id), EXPECTED_REPOSITORY_ID, `${label} source repository binding mismatch`)
    requireEqual(record?.workflow_run?.head_sha, normalized.sourceCommit, `${label} source binding mismatch`)
    requireEqual(record?.workflow_run?.head_branch, 'main', `${label} branch binding mismatch`)
    if (record?.workflow_run?.run_attempt !== undefined) requireEqual(record.workflow_run.run_attempt, Number(runAttempt), `${label} attempt binding mismatch`)
    if (record?.workflow_run?.path !== undefined) requireEqual(record.workflow_run.path, RELEASE_SET_WORKFLOW, `${label} workflow binding mismatch`)
    if (record?.archive_download_url !== undefined) {
      const expectedUrl = `https://api.github.com/repos/${EXPECTED_REPOSITORY}/actions/artifacts/${id}/zip`
      requireEqual(record.archive_download_url, expectedUrl, `${label} archive URL is not canonical`)
    }
    if (typeof record?.digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(record.digest)) fail(`${label} metadata digest is missing or malformed`)
  }
  if (expected.bundleName !== undefined) requireEqual(artifact.name, expected.bundleName, 'Release-set bundle artifact name mismatch')
  if (expected.bindingName !== undefined) requireEqual(bindingArtifact.name, expected.bindingName, 'Release-set binding artifact name mismatch')
  checkArtifact(artifact, artifactId, 'Release-set bundle artifact')
  checkArtifact(bindingArtifact, bindingArtifactId, 'Release-set binding artifact')
  return { runId: Number(runId), runAttempt: Number(runAttempt), artifactId: Number(artifactId), bindingArtifactId: Number(bindingArtifactId), sourceCommit: normalized.sourceCommit }
}

const releaseSetZipFileMembers = async zipFile => {
  await archiveEntries(zipFile, 'zip')
  const names = (await commandText('unzip', ['-Z1', zipFile])).split(/\r?\n/).filter(Boolean)
  const files = []
  const seen = new Set()
  for (const raw of names) {
    const name = raw.endsWith('/') ? raw.slice(0, -1) : raw
    safeRelativePath(name)
    if (seen.has(name)) fail(`Release-set ZIP contains duplicate member ${name}`)
    seen.add(name)
    if (!raw.endsWith('/')) files.push(name)
  }
  return files
}

/** Bind an Actions artifact API record to the exact downloaded ZIP and consumed files. */
export async function verifyReleaseSetArtifactZip({ zipFile, metadata, expectedId, consumedDirectory, expectedName }) {
  const id = requireFuturePositiveId(expectedId, 'Release-set ZIP artifact ID')
  requireEqual(metadata?.id, Number(id), 'Release-set ZIP metadata ID mismatch')
  if (expectedName !== undefined) requireEqual(metadata?.name, expectedName, 'Release-set ZIP metadata name mismatch')
  requireEqual(metadata?.expired, false, 'Release-set ZIP artifact is expired')
  const bytes = await readFile(zipFile)
  requireEqual(metadata?.size_in_bytes, bytes.length, 'Release-set ZIP size mismatch')
  requireEqual(metadata?.digest, `sha256:${sha256Hex(bytes)}`, 'Release-set ZIP API digest mismatch')
  requireEqual(metadata?.archive_download_url, `https://api.github.com/repos/${EXPECTED_REPOSITORY}/actions/artifacts/${id}/zip`, 'Release-set ZIP URL mismatch')
  const zipMembers = await releaseSetZipFileMembers(zipFile)
  const collectConsumedFiles = async (root, current = root) => {
    const entries = await readdir(current, { withFileTypes: true })
    const names = []
    for (const entry of entries) {
      const absolute = join(current, entry.name)
      if (entry.isDirectory()) names.push(...await collectConsumedFiles(root, absolute))
      else if (entry.isFile()) names.push(safeRelativePath(absolute.slice(root.length + 1)))
      else fail(`Release-set consumed artifact directory contains a non-regular member ${entry.name}`)
    }
    return names
  }
  const consumedNames = (await collectConsumedFiles(consumedDirectory)).sort()
  if (canonicalJson(zipMembers.slice().sort()) !== canonicalJson(consumedNames)) fail('Release-set ZIP members do not equal consumed files')
  for (const name of zipMembers) {
    const extracted = await execFile('unzip', ['-p', zipFile, name], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
    const consumed = await readFile(join(consumedDirectory, name))
    if (!Buffer.from(extracted.stdout).equals(consumed)) fail(`Release-set ZIP member bytes differ for ${name}`)
  }
  return { id: Number(id), name: metadata.name, sizeInBytes: bytes.length, digest: sha256Hex(bytes), members: zipMembers }
}

/** Full authenticated verification: context, API metadata, raw ZIPs, and consumed bytes are mandatory. */
export async function verifyReleaseSetPreparation({ plan, context, run, artifact, bindingArtifact, binding, bundleZip, bindingZip, artifactDirectory, bindingDirectory, expected }) {
  const normalized = validateReleaseSetPlan(plan)
  validateReleaseSetContext(context, normalized)
  const metadata = validateReleaseSetPreparationMetadata({ plan: normalized, run, artifact, bindingArtifact, expected })
  validateReleaseSetPreparationBinding(binding, { plan: normalized, expected })
  const bundleZipEvidence = await verifyReleaseSetArtifactZip({ zipFile: bundleZip, metadata: artifact, expectedId: expected.artifactId, consumedDirectory: artifactDirectory, expectedName: expected.bundleName })
  const bindingZipEvidence = await verifyReleaseSetArtifactZip({ zipFile: bindingZip, metadata: bindingArtifact, expectedId: expected.bindingArtifactId, consumedDirectory: bindingDirectory, expectedName: expected.bindingName })
  const bindingEntries = await readdir(bindingDirectory, { withFileTypes: true })
  if (bindingEntries.length !== 1 || !bindingEntries[0].isFile() || bindingEntries[0].name !== 'release-set-binding.json') fail('Release-set binding directory must contain exactly release-set-binding.json')
  requireEqual(canonicalJson(JSON.parse(await readFile(join(bindingDirectory, 'release-set-binding.json'), 'utf8'))), canonicalJson(binding), 'Release-set binding ZIP/consumed binding mismatch')
  const prepared = await ingestReleaseSetBundle({ plan: normalized, artifactDirectory })
  return { context: { sourceCommit: normalized.sourceCommit }, metadata, bundleZip: bundleZipEvidence, bindingZip: bindingZipEvidence, prepared }
}
