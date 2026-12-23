// Observing the GitHub Release and its tags, first with the read token and then as anyone sees
// them.

import { readdir, rename, rm, writeFile } from 'node:fs/promises'

import { canonicalJson, fail, requireEqual, sha256Hex } from './checks.mjs'
import { EXPECTED_REPOSITORY, EXPECTED_REPOSITORY_ID } from './constants.mjs'
import {
  githubApiOrigin,
  githubCapabilityRequest,
  githubObserverAnonymousRequest,
  githubObserverJson,
  githubObserverPages,
  githubObserverRedirectBytes,
  githubObserverRequest,
} from './github-api.mjs'
import { githubApplyReleaseSetDynamicHashes, githubObserverInput } from './github-release.mjs'
import {
  npmCheckDeadline,
  npmDefaultRequest,
  npmInvalidateOutput,
  npmResponseBody,
  npmSafePath,
} from './observer-runtime.mjs'
import { observeReleaseSetProofSnapshot } from './receipt-observer.mjs'
import { validateReleaseSetProofManifest } from './receipts.mjs'

const githubObserverEffectiveLatest = async (request, descriptor, observedRelease, deadlineControl, stage, requestHelper = githubObserverRequest) => {
  const response = await requestHelper(request, `${githubApiOrigin}/repos/${descriptor.repository}/releases/latest`, deadlineControl, stage)
  if (response.status === 404) return false
  if (response.status !== 200) fail(`github-observe-${stage}-http-${response.status}`)
  const latest = githubObserverJson(response, `${stage}-json`)
  if (!Number.isSafeInteger(latest?.id) || latest.id <= 0) fail(`github-observe-${stage}-id-invalid`)
  return latest.id === observedRelease.id
}

const githubObserverAssetMap = (records, descriptor) => {
  if (!Array.isArray(records)) fail('GitHub observer asset response is invalid')
  const expected = new Map(descriptor.assets.map(asset => [asset.filename, asset]))
  const actual = new Map()
  const ids = new Set()
  for (const record of records) {
    if (!Number.isSafeInteger(record?.id) || record.id <= 0 || typeof record.name !== 'string' || actual.has(record.name)) fail('GitHub observer asset identity is invalid')
    if (!expected.has(record.name)) fail('GitHub observer asset set contains an unexpected member')
    if (ids.has(record.id)) fail('GitHub observer asset IDs are duplicated')
    ids.add(record.id)
    if (record.digest !== undefined && typeof record.digest !== 'string') fail('GitHub observer asset digest is invalid')
    if (record.size !== undefined && (!Number.isSafeInteger(record.size) || record.size < 0)) fail('GitHub observer asset size is invalid')
    actual.set(record.name, { id: record.id, name: record.name, expected: expected.get(record.name), apiDigest: record.digest, apiSize: record.size })
  }
  return { expected, actual }
}

const githubObserverRelease = (release, descriptor) => {
  if (!Number.isSafeInteger(release?.id) || release.id <= 0) fail('GitHub observer release ID is invalid')
  requireEqual(release.id, Number(descriptor.releaseId), 'GitHub observer release ID mismatch')
  requireEqual(release.tag_name, descriptor.releaseTag, 'GitHub observer release tag mismatch')
  requireEqual(release.name, descriptor.title, 'GitHub observer release title mismatch')
  requireEqual(sha256Hex(String(release.body ?? '')), descriptor.bodySha256, 'GitHub observer release body mismatch')
  if (typeof release.draft !== 'boolean' || typeof release.prerelease !== 'boolean') fail('GitHub observer release state is invalid')
  if (release.prerelease !== false) fail('GitHub observer release prerelease state is invalid')
  if (release.target_commitish !== descriptor.sourceCommit && release.target_commitish !== descriptor.releaseTag) fail('GitHub observer release source mismatch')
  return { id: release.id, tag: release.tag_name, title: release.name, bodySha256: sha256Hex(String(release.body ?? '')), draft: release.draft === true, prerelease: release.prerelease === true, latest: release.latest ?? release.make_latest ?? release.is_latest, targetCommitish: release.target_commitish }
}

const githubObserverNamedTagSource = async (request, descriptor, tagName, deadlineControl, stage, requestHelper = githubObserverRequest) => {
  const tagUrl = `${githubApiOrigin}/repos/${descriptor.repository}/git/ref/tags/${encodeURIComponent(tagName)}`
  const response = await requestHelper(request, tagUrl, deadlineControl, stage)
  if (response.status !== 200) fail(`github-observe-${stage}-http-${response.status}`)
  const payload = githubObserverJson(response, stage)
  requireEqual(payload?.ref, `refs/tags/${tagName}`, `GitHub observer ${stage} tag ref mismatch`)
  requireEqual(payload?.object?.type, 'commit', `GitHub observer ${stage} tag type mismatch`)
  requireEqual(payload?.object?.sha, descriptor.sourceCommit, `GitHub observer ${stage} tag source mismatch`)
  return { ref: payload.ref, type: payload.object.type, sha: payload.object.sha }
}

const githubObserverTagSource = async (request, descriptor, deadlineControl, stage, requestHelper = githubObserverRequest) => githubObserverNamedTagSource(request, descriptor, descriptor.releaseTag, deadlineControl, stage, requestHelper)

const githubObserverPublicRead = async (publicRead, descriptor, observedRelease, observedAssets, anonymousRequest, deadlineControl) => {
  const publicDescriptor = { ...descriptor, releaseId: observedRelease.id }
  let releases
  try {
    releases = await githubObserverPages(anonymousRequest, `${githubApiOrigin}/repos/${descriptor.repository}/releases?per_page=100`, deadlineControl, 'public-release-list', githubObserverAnonymousRequest)
  } catch (error) {
    if (String(error?.message ?? error).includes('npm-observe-deadline-exceeded')) throw error
    return { complete: false, reason: 'public-release-list-unavailable', anonymous: true }
  }
  const matches = releases.filter(item => item?.tag_name === descriptor.releaseTag)
  if (matches.length !== 1) return { complete: false, reason: matches.length === 0 ? 'public-release-absent' : 'public-release-ambiguous', anonymous: true }
  const listed = matches[0]
  if (!Number.isSafeInteger(listed.id) || listed.id <= 0 || listed.id !== observedRelease.id) return { complete: false, reason: 'public-release-id-mismatch', anonymous: true }
  const releaseUrl = `${githubApiOrigin}/repos/${descriptor.repository}/releases/${listed.id}`
  const releaseResponse = await githubObserverAnonymousRequest(anonymousRequest, releaseUrl, deadlineControl, 'public-release')
  if (releaseResponse.status !== 200) return { complete: false, reason: 'public-release-unavailable', anonymous: true }
  const release = githubObserverRelease(githubObserverJson(releaseResponse, 'public-release'), publicDescriptor)
  if (release.draft || release.prerelease) return { complete: false, reason: 'public-release-not-publishable', anonymous: true }
  const tagSource = await githubObserverTagSource(anonymousRequest, publicDescriptor, deadlineControl, 'public-tag-source', githubObserverAnonymousRequest)
  const initialAssets = githubObserverAssetMap(await githubObserverPages(anonymousRequest, `${githubApiOrigin}/repos/${descriptor.repository}/releases/${listed.id}/assets?per_page=100`, deadlineControl, 'public-asset-list', githubObserverAnonymousRequest), publicDescriptor)
  const expectedAssets = new Map(descriptor.assets.map(asset => [asset.filename, asset]))
  const observedByName = new Map(observedAssets.map(asset => [asset.filename, asset]))
  const observedMissingAssets = [...expectedAssets.keys()].filter(filename => !observedByName.has(filename))
  const publicMissingAssets = [...expectedAssets.keys()].filter(filename => !initialAssets.actual.has(filename))
  if (observedMissingAssets.length > 0 || publicMissingAssets.length > 0) return { complete: false, reason: 'public-assets-incomplete', anonymous: true, missingAssets: [...new Set([...observedMissingAssets, ...publicMissingAssets])].sort(), observedMissingAssets, publicMissingAssets }
  if (initialAssets.actual.size !== expectedAssets.size || [...expectedAssets].some(([filename, asset]) => {
    const observed = observedByName.get(filename)
    const record = initialAssets.actual.get(filename)
    return !observed || !record || record.id !== observed.id || observed.sha256 !== asset.sha256 || observed.sizeInBytes !== asset.sizeInBytes || record.apiDigest !== `sha256:${asset.sha256}` || record.apiSize !== asset.sizeInBytes
  })) return { complete: false, reason: 'public-asset-metadata-mismatch', anonymous: true }
  const publicAssets = []
  for (const [filename, expected] of expectedAssets) {
    const record = initialAssets.actual.get(filename)
    const downloaded = await githubObserverRedirectBytes(anonymousRequest, `${githubApiOrigin}/repos/${descriptor.repository}/releases/assets/${record.id}`, deadlineControl, `public-asset-${record.id}`, githubObserverAnonymousRequest)
    const bytes = npmResponseBody(downloaded.response)
    const observedSha256 = sha256Hex(bytes)
    requireEqual(observedSha256, expected.sha256, `GitHub observer public asset ${filename} bytes mismatch`)
    requireEqual(bytes.length, expected.sizeInBytes, `GitHub observer public asset ${filename} size mismatch`)
    requireEqual(record.apiDigest, `sha256:${observedSha256}`, `GitHub observer public asset ${filename} API digest mismatch`)
    requireEqual(record.apiSize, bytes.length, `GitHub observer public asset ${filename} API size mismatch`)
    publicAssets.push({ filename, id: record.id, sha256: observedSha256, sizeInBytes: bytes.length })
  }
  const finalAssets = githubObserverAssetMap(await githubObserverPages(anonymousRequest, `${githubApiOrigin}/repos/${descriptor.repository}/releases/${listed.id}/assets?per_page=100`, deadlineControl, 'public-asset-final-list', githubObserverAnonymousRequest), publicDescriptor)
  if (finalAssets.actual.size !== initialAssets.actual.size || [...initialAssets.actual.entries()].some(([filename, item]) => {
    const final = finalAssets.actual.get(filename)
    return !final || final.id !== item.id || final.apiDigest !== item.apiDigest || final.apiSize !== item.apiSize
  })) return { complete: false, reason: 'public-asset-metadata-changed', anonymous: true }
  for (const asset of publicAssets) {
    const finalRecord = finalAssets.actual.get(asset.filename)
    const finalDownload = await githubObserverRedirectBytes(anonymousRequest, `${githubApiOrigin}/repos/${descriptor.repository}/releases/assets/${finalRecord.id}`, deadlineControl, `public-asset-final-${finalRecord.id}`, githubObserverAnonymousRequest)
    const finalBytes = npmResponseBody(finalDownload.response)
    requireEqual(sha256Hex(finalBytes), asset.sha256, `GitHub observer public asset ${asset.filename} changed after reread`)
    requireEqual(finalBytes.length, asset.sizeInBytes, `GitHub observer public asset ${asset.filename} final size mismatch`)
    requireEqual(finalRecord.apiSize, finalBytes.length, `GitHub observer public asset ${asset.filename} final API size mismatch`)
  }
  const finalReleaseResponse = await githubObserverAnonymousRequest(anonymousRequest, releaseUrl, deadlineControl, 'public-release-final-reread')
  if (finalReleaseResponse.status !== 200) return { complete: false, reason: 'public-release-final-unavailable', anonymous: true }
  const finalRelease = githubObserverRelease(githubObserverJson(finalReleaseResponse, 'public-release-final-reread'), publicDescriptor)
  if (finalRelease.id !== release.id || finalRelease.tag !== release.tag || finalRelease.title !== release.title || finalRelease.bodySha256 !== release.bodySha256 || finalRelease.targetCommitish !== release.targetCommitish || finalRelease.draft !== release.draft || finalRelease.prerelease !== release.prerelease || finalRelease.latest !== release.latest) return { complete: false, reason: 'public-release-changed', anonymous: true }
  const finalTagSource = await githubObserverTagSource(anonymousRequest, publicDescriptor, deadlineControl, 'public-tag-final', githubObserverAnonymousRequest)
  if (finalTagSource.sha !== tagSource.sha || finalTagSource.ref !== tagSource.ref || finalTagSource.type !== tagSource.type) return { complete: false, reason: 'public-tag-changed', anonymous: true }
  const effectiveLatest = await githubObserverEffectiveLatest(anonymousRequest, publicDescriptor, finalRelease, deadlineControl, 'public-effective-latest', githubObserverAnonymousRequest)
  if (effectiveLatest !== (publicDescriptor.latest === true)) return { complete: false, reason: 'public-latest-mismatch', anonymous: true }
  return { complete: true, anonymous: true, release: { id: release.id, tag: release.tag, title: release.title, bodySha256: release.bodySha256, targetCommitish: release.targetCommitish }, assets: publicAssets.sort((a, b) => a.filename.localeCompare(b.filename)), requestedByCaller: publicRead !== undefined }
}

/** Observe an existing GitHub release and assets through GET-only operations. */
export async function observeGitHubRelease(input, adapters = {}) {
  const outputFile = await npmInvalidateOutput(input?.outputFile, input?.workDir, 'GitHub observer output file', 'github-public-observation')
  const normalized = githubObserverInput(input)
  const baseRequest = adapters.request ?? npmDefaultRequest
  const anonymousRequest = adapters.anonymousRequest
  const request = adapters.githubReadToken === undefined ? baseRequest : githubCapabilityRequest(baseRequest, adapters.githubReadToken)
  const now = adapters.now ?? (() => performance.now())
  const workDir = npmSafePath(input.workDir, 'GitHub observer work directory')
  if ((await readdir(workDir, { withFileTypes: true })).length !== 0) fail('github-observe-work-directory-not-fresh')
  const deadlineControl = { now, deadline: now() + 600_000 }
  let snapshotEvidence
  if (normalized.plan !== undefined && normalized.snapshot !== undefined && normalized.snapshot.mode !== 'preserved-manifest') {
    if (normalized.plan === undefined) fail('Release-set GitHub observer requires the validated plan for snapshot lineage')
    snapshotEvidence = await observeReleaseSetProofSnapshot({
      plan: normalized.plan,
      preparation: normalized.preparation,
      selector: normalized.snapshot,
      observer: normalized.observer,
      workDir,
      request,
      now,
      currentProducer: normalized.snapshot.mode === 'current',
    })
    normalized.descriptor = githubApplyReleaseSetDynamicHashes(normalized.descriptor, snapshotEvidence).descriptor
  }
  const repositoryPath = `/repos/${normalized.descriptor.repository}`
  const releaseListUrl = `${githubApiOrigin}${repositoryPath}/releases?per_page=100`
  const releases = await githubObserverPages(request, releaseListUrl, deadlineControl, 'release-list')
  const matches = releases.filter(release => release?.tag_name === normalized.descriptor.releaseTag)
  if (matches.length === 0) {
    if (normalized.descriptor.releaseId !== undefined) return { schemaVersion: 1, kind: 'github-public-observation', state: 'conflict', complete: false, reason: 'expected-release-id-not-found', repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID, tag: normalized.descriptor.releaseTag, sourceCommit: normalized.descriptor.sourceCommit, planSha256: input.planSha256, auth: { requested: false, uploadAttempted: false } }
    return { schemaVersion: 1, kind: 'github-public-observation', state: 'absent', complete: false, repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID, tag: normalized.descriptor.releaseTag, sourceCommit: normalized.descriptor.sourceCommit, planSha256: input.planSha256, auth: { requested: false, uploadAttempted: false } }
  }
  if (matches.length !== 1) fail('github-observe-release-match-ambiguous')
  const listedId = matches[0]?.id
  if (!Number.isSafeInteger(listedId) || listedId <= 0) fail('github-observe-release-ID-invalid')
  if (normalized.descriptor.releaseId !== undefined) requireEqual(listedId, Number(normalized.descriptor.releaseId), 'GitHub observer listed release ID mismatch')
  const releaseUrl = `${githubApiOrigin}${repositoryPath}/releases/${listedId}`
  const releaseResponse = await githubObserverRequest(request, releaseUrl, deadlineControl, 'release-reread')
  if (releaseResponse.status !== 200) fail(`github-observe-release-reread-http-${releaseResponse.status}`)
  const releasePayload = githubObserverJson(releaseResponse, 'release-reread')
  const release = githubObserverRelease(releasePayload, { ...normalized.descriptor, releaseId: listedId })
  const tagSource = await githubObserverTagSource(request, normalized.descriptor, deadlineControl, 'tag-source')
  const goTagSource = normalized.plan === undefined
    ? undefined
    : await githubObserverNamedTagSource(request, normalized.descriptor, normalized.plan.tags.go, deadlineControl, 'go-tag-source')
  if (release.targetCommitish !== normalized.descriptor.sourceCommit && release.targetCommitish !== normalized.descriptor.releaseTag) fail('GitHub observer source mismatch')
  const assetsUrl = `${githubApiOrigin}${repositoryPath}/releases/${listedId}/assets?per_page=100`
  if (normalized.snapshot?.mode === 'preserved-manifest') {
    if (normalized.plan === undefined || normalized.preparation === undefined) fail('Preserved manifest observation requires the validated plan and preparation')
    const listedAssets = await githubObserverPages(request, assetsUrl, deadlineControl, 'manifest-asset-list')
    const manifestRecords = listedAssets.filter(record => record?.name === 'release-set-proof-manifest.json')
    if (manifestRecords.length !== 1 || !Number.isSafeInteger(manifestRecords[0]?.id) || manifestRecords[0].id <= 0) return { schemaVersion: 1, kind: 'github-public-observation', state: 'incomplete', complete: false, reason: 'manifest-asset-missing', repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID, tag: normalized.descriptor.releaseTag, sourceCommit: normalized.descriptor.sourceCommit, planSha256: input.planSha256, auth: { requested: false, uploadAttempted: false } }
    const manifestDownload = await githubObserverRedirectBytes(request, `${githubApiOrigin}${repositoryPath}/releases/assets/${manifestRecords[0].id}`, deadlineControl, 'manifest-asset')
    const manifestBytes = npmResponseBody(manifestDownload.response)
    if (manifestRecords[0].digest !== undefined) requireEqual(manifestRecords[0].digest, `sha256:${sha256Hex(manifestBytes)}`, 'Release-set public manifest API digest mismatch')
    if (manifestRecords[0].size !== undefined) requireEqual(manifestRecords[0].size, manifestBytes.length, 'Release-set public manifest API size mismatch')
    let manifest
    try { manifest = JSON.parse(manifestBytes.toString('utf8')) } catch { fail('Release-set public manifest JSON is invalid') }
    const validatedManifest = validateReleaseSetProofManifest(manifest, { plan: normalized.plan, preparation: normalized.preparation })
    const nested = await observeReleaseSetProofSnapshot({ plan: normalized.plan, preparation: normalized.preparation, selector: { mode: 'current', snapshot: validatedManifest.snapshot, receiptArtifacts: validatedManifest.receiptArtifacts }, workDir, request, now, currentProducer: false })
    requireEqual(Buffer.compare(Buffer.from(`${canonicalJson(nested.manifest)}\n`), manifestBytes), 0, 'Release-set public manifest bytes changed')
    snapshotEvidence = nested
    normalized.descriptor = githubApplyReleaseSetDynamicHashes(normalized.descriptor, snapshotEvidence).descriptor
  }
  const snapshot = snapshotEvidence === undefined ? undefined : {
    mode: snapshotEvidence.selector.mode,
    artifactId: snapshotEvidence.snapshot.artifactId,
    artifactName: snapshotEvidence.snapshot.artifactName,
    sha256: snapshotEvidence.snapshot.sha256,
    sizeInBytes: snapshotEvidence.snapshot.sizeInBytes,
    manifestSha256: sha256Hex(Buffer.from(`${canonicalJson(snapshotEvidence.manifest)}\n`)),
  }
  const initialAssets = githubObserverAssetMap(await githubObserverPages(request, assetsUrl, deadlineControl, 'asset-list'), normalized.descriptor)
  const missing = normalized.descriptor.assets.filter(asset => !initialAssets.actual.has(asset.filename)).map(asset => asset.filename)
  const observation = { release, assets: [], missing }
  if (initialAssets.actual.size !== normalized.descriptor.assets.length && missing.length === 0) fail('github-observe-asset-set-ambiguous')
  for (const descriptorAsset of normalized.descriptor.assets) {
    const record = initialAssets.actual.get(descriptorAsset.filename)
    if (!record) continue
    const downloadUrl = `${githubApiOrigin}${repositoryPath}/releases/assets/${record.id}`
    const downloaded = await githubObserverRedirectBytes(request, downloadUrl, deadlineControl, `asset-${record.id}`)
    const bytes = npmResponseBody(downloaded.response)
    const observedSha256 = sha256Hex(bytes)
    requireEqual(observedSha256, descriptorAsset.sha256, `GitHub observer asset ${descriptorAsset.filename} bytes mismatch`)
    requireEqual(bytes.length, descriptorAsset.sizeInBytes, `GitHub observer asset ${descriptorAsset.filename} size mismatch`)
    if (record.apiDigest !== undefined) requireEqual(record.apiDigest, `sha256:${observedSha256}`, `GitHub observer asset ${descriptorAsset.filename} API digest mismatch`)
    if (record.apiSize !== undefined) requireEqual(record.apiSize, bytes.length, `GitHub observer asset ${descriptorAsset.filename} API size mismatch`)
    observation.assets.push({ role: descriptorAsset.role, filename: descriptorAsset.filename, id: record.id, sha256: observedSha256, sizeInBytes: bytes.length })
  }
  const finalAssets = githubObserverAssetMap(await githubObserverPages(request, assetsUrl, deadlineControl, 'asset-final-list'), normalized.descriptor)
  if (finalAssets.actual.size !== initialAssets.actual.size || [...finalAssets.actual.entries()].some(([name, item]) => {
    const initial = initialAssets.actual.get(name)
    return initial?.id !== item.id || initial?.apiDigest !== item.apiDigest || initial?.apiSize !== item.apiSize
  })) fail('github-observe-asset-identity-changed')
  for (const observed of observation.assets) {
    const finalRecord = finalAssets.actual.get(observed.filename)
    const finalDownload = await githubObserverRedirectBytes(request, `${githubApiOrigin}${repositoryPath}/releases/assets/${finalRecord.id}`, deadlineControl, `asset-final-${finalRecord.id}`)
    const finalBytes = npmResponseBody(finalDownload.response)
    requireEqual(sha256Hex(finalBytes), observed.sha256, `GitHub observer asset ${observed.filename} changed after reread`)
    requireEqual(finalBytes.length, observed.sizeInBytes, `GitHub observer asset ${observed.filename} final size mismatch`)
    if (finalRecord.apiSize !== undefined) requireEqual(finalRecord.apiSize, finalBytes.length, `GitHub observer asset ${observed.filename} final API size mismatch`)
  }
  const finalReleaseResponse = await githubObserverRequest(request, releaseUrl, deadlineControl, 'release-final-reread')
  if (finalReleaseResponse.status !== 200) fail(`github-observe-release-final-http-${finalReleaseResponse.status}`)
  const finalRelease = githubObserverRelease(githubObserverJson(finalReleaseResponse, 'release-final-reread'), { ...normalized.descriptor, releaseId: listedId })
  const finalTagSource = await githubObserverTagSource(request, normalized.descriptor, deadlineControl, 'tag-final')
  const finalGoTagSource = goTagSource === undefined
    ? undefined
    : await githubObserverNamedTagSource(request, normalized.descriptor, normalized.plan.tags.go, deadlineControl, 'go-tag-final')
  if (finalTagSource.sha !== tagSource.sha || finalTagSource.ref !== tagSource.ref || finalTagSource.type !== tagSource.type) fail('github-observe-tag-changed')
  if (goTagSource !== undefined && (finalGoTagSource.sha !== goTagSource.sha || finalGoTagSource.ref !== goTagSource.ref || finalGoTagSource.type !== goTagSource.type)) fail('github-observe-go-tag-changed')
  if (finalRelease.bodySha256 !== release.bodySha256 || finalRelease.targetCommitish !== release.targetCommitish || finalRelease.draft !== release.draft || finalRelease.latest !== release.latest) fail('github-observe-release-changed')
  const effectiveLatest = await githubObserverEffectiveLatest(request, normalized.descriptor, finalRelease, deadlineControl, 'effective-latest')
  if (effectiveLatest !== (normalized.descriptor.latest === true)) fail('github-observe-effective-latest-mismatch')
  const snapshotRequired = (normalized.plan === undefined ? normalized.requireSnapshot === true : normalized.snapshot === undefined && normalized.requireSnapshot === true)
  const state = snapshotRequired ? 'incomplete' : release.draft ? 'matching-draft' : 'matching-public'
  const publicRequested = normalized.descriptor.requirePublic === true || input.publicRead !== undefined
  const publicRead = publicRequested
    ? typeof anonymousRequest === 'function' && anonymousRequest !== baseRequest
      ? await githubObserverPublicRead(input.publicRead ?? {}, normalized.descriptor, release, observation.assets, anonymousRequest, deadlineControl)
      : { complete: false, anonymous: true, reason: 'anonymous-read-unavailable' }
    : undefined
  const complete = (snapshotEvidence !== undefined || normalized.plan === undefined) && !snapshotRequired && !release.draft && missing.length === 0 && observation.assets.length === normalized.descriptor.assets.length && (publicRead?.anonymous === true && publicRead?.complete === true)
  const receipt = { schemaVersion: 1, kind: 'github-public-observation', state, complete, snapshotRequired, repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID, release, assets: observation.assets.sort((a, b) => a.filename.localeCompare(b.filename)), missingAssets: missing, snapshot, publicRead, planSha256: input.planSha256, preparation: input.preparation, observer: input.observer, auth: { requested: false, uploadAttempted: false }, observedAt: new Date().toISOString() }
  if (!complete) return receipt
  const temporaryOutput = `${outputFile}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`
  npmCheckDeadline(now, deadlineControl.deadline)
  await writeFile(temporaryOutput, `${canonicalJson(receipt)}\n`, { flag: 'wx' })
  try { npmCheckDeadline(now, deadlineControl.deadline); await rename(temporaryOutput, outputFile); npmCheckDeadline(now, deadlineControl.deadline) } catch (error) { await rm(temporaryOutput, { force: true }).catch(() => {}); await rm(outputFile, { force: true }).catch(() => {}); throw error }
  return receipt
}
