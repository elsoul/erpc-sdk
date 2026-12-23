// What the registries answer before anything is sent: absent, already the planned bytes, or
// something that stops the release.

import { canonicalJson, fail, releaseSetKeys, sha256Hex } from './checks.mjs'
import { npmTarballUrl } from './npm-observer.mjs'
import { releaseSetPlanDigest, validateReleaseSetPlan } from './plan.mjs'
import { pypiCanonicalFileUrl } from './pypi-observer.mjs'

/**
 * Classify the finite read-only registry preflight used before protected
 * publisher fanout. This operation only authenticates package identity and
 * prepared digests; the package observers still perform the full public-byte,
 * attestation, and consumer proof after any upload or reuse decision.
 */
export function classifyReleaseSetPreflight({ plan, responses }) {
  const normalized = validateReleaseSetPlan(plan)
  releaseSetKeys(responses, ['npm', 'pypi', 'rubygems'], 'Release-set preflight responses')
  const version = normalized.versions.nonRustVersion
  const artifacts = Object.fromEntries(normalized.artifacts.map(artifact => [artifact.kind, artifact]))
  const parseResponse = (name, response) => {
    releaseSetKeys(response, ['status', 'body', 'absenceGate', 'fullStatus', 'fullBody', 'fullRecheckStatus', 'fullRecheckBody'], `Release-set ${name} preflight response`)
    const status = Number(response.status)
    if (!Number.isInteger(status) || status < 100 || status > 599) return { state: 'malformed', status: response.status }
    if (status === 404 && response.absenceGate !== true) return { state: 'unknown', status, reason: 'absence-gate-missing' }
    let payload
    if (status === 200) {
      try { payload = JSON.parse(response.body) } catch { return { state: 'malformed', status } }
    }
    return { status, payload, absenceGate: response.absenceGate }
  }

  const npmResponse = parseResponse('npm', responses.npm)
  const npmFullResponse = parseResponse('npm-full', { status: responses.npm.fullStatus, body: responses.npm.fullBody, absenceGate: responses.npm.absenceGate })
  const npmFullRecheckResponse = parseResponse('npm-full-recheck', { status: responses.npm.fullRecheckStatus, body: responses.npm.fullRecheckBody, absenceGate: responses.npm.absenceGate })
  const npmFullPackument = npmFullResponse.payload
  const npmFullRecheckPackument = npmFullRecheckResponse.payload
  const npmFullTarget = npmFullPackument?.versions?.[version]
  const npmFullRecheckTarget = npmFullRecheckPackument?.versions?.[version]
  const npmFullPayload = npmFullTarget === undefined
    ? undefined
    : { ...npmFullTarget, name: npmFullPackument.name ?? npmFullTarget.name }
  const npmIntegrity = value => {
    if (typeof value !== 'string' || !value.startsWith('sha512-')) return false
    const encoded = value.slice('sha512-'.length)
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false
    try { return Buffer.from(encoded, 'base64').length === 64 && Buffer.from(encoded, 'base64').toString('base64') === encoded } catch { return false }
  }
  const npmComparable = payload => ({ name: payload?.name, version: payload?.version, tarball: payload?.dist?.tarball, integrity: payload?.dist?.integrity })
  let npm
  if (npmResponse.state !== undefined && npmResponse.state !== 'unknown' && npmResponse.state !== 'malformed') npm = { state: npmResponse.state, status: npmResponse.status, reason: npmResponse.reason }
  else if (npmResponse.status === 404) {
    const fullIsCanonical = npmFullResponse.status === 200 && npmFullPackument?.name === '@elsoul/erpc-sdk' && npmFullPackument?.versions !== null && typeof npmFullPackument?.versions === 'object' && !Array.isArray(npmFullPackument.versions)
    if (npmFullResponse.status === 404 && npmResponse.absenceGate === true) npm = { state: 'absent', status: npmResponse.status }
    else if (fullIsCanonical && npmFullRecheckResponse.status === 200 && npmFullRecheckPackument?.name === '@elsoul/erpc-sdk' && npmFullRecheckPackument?.versions !== null && typeof npmFullRecheckPackument?.versions === 'object' && !Array.isArray(npmFullRecheckPackument.versions) && npmResponse.absenceGate === true && npmFullTarget === undefined && npmFullRecheckTarget === undefined) npm = { state: 'absent', status: npmResponse.status, scope: 'target-version', fullBodySha256: sha256Hex(responses.npm.fullBody), fullRecheckBodySha256: sha256Hex(responses.npm.fullRecheckBody) }
    else npm = { state: 'conflict', status: npmResponse.status, reason: 'npm exact/full absence is inconsistent' }
  }
  else if (npmResponse.status !== 200) npm = { state: 'unknown', status: npmResponse.status }
  else if (npmFullResponse.status !== 200 || npmFullRecheckResponse.status !== 200 || npmResponse.payload?.name !== '@elsoul/erpc-sdk' || npmResponse.payload.version !== version || npmResponse.payload.dist?.tarball !== npmTarballUrl(version) || !npmIntegrity(npmResponse.payload.dist?.integrity) || npmFullPackument?.name !== '@elsoul/erpc-sdk' || npmFullPackument?.versions === null || typeof npmFullPackument?.versions !== 'object' || Array.isArray(npmFullPackument.versions) || npmFullRecheckPackument?.name !== '@elsoul/erpc-sdk' || npmFullRecheckPackument?.versions === null || typeof npmFullRecheckPackument.versions !== 'object' || Array.isArray(npmFullRecheckPackument.versions) || npmFullPayload?.name !== '@elsoul/erpc-sdk' || npmFullPayload.version !== version || npmFullPayload.dist?.tarball !== npmTarballUrl(version) || !npmIntegrity(npmFullPayload.dist?.integrity) || npmFullRecheckTarget === undefined || npmFullRecheckTarget.name !== '@elsoul/erpc-sdk' || npmFullRecheckTarget.version !== version || npmFullRecheckTarget.dist?.tarball !== npmTarballUrl(version) || !npmIntegrity(npmFullRecheckTarget.dist?.integrity) || canonicalJson(npmComparable(npmResponse.payload)) !== canonicalJson(npmComparable(npmFullPayload)) || canonicalJson(npmComparable(npmFullPayload)) !== canonicalJson(npmComparable({ ...npmFullRecheckTarget, name: npmFullRecheckPackument.name ?? npmFullRecheckTarget.name }))) npm = { state: 'conflict', status: npmResponse.status, reason: 'npm exact/full metadata mismatch' }
  else npm = { state: 'match', status: npmResponse.status, bodySha256: sha256Hex(responses.npm.body), fullBodySha256: sha256Hex(responses.npm.fullBody), tarball: npmResponse.payload.dist.tarball, integrity: npmResponse.payload.dist.integrity }

  const pypiResponse = parseResponse('pypi', responses.pypi)
  const expectedPyPI = new Map(['pypi-wheel', 'pypi-sdist'].map(kind => [artifacts[kind].filename, artifacts[kind]]))
  let pypi
  if (pypiResponse.status === 404) pypi = pypiResponse.absenceGate === true ? { state: 'absent', status: pypiResponse.status, files: [] } : { state: 'unknown', status: pypiResponse.status, reason: 'absence-gate-missing' }
  else if (pypiResponse.status !== 200) pypi = { state: 'unknown', status: pypiResponse.status }
  else if (pypiResponse.payload?.info?.name !== 'erpc-sdk' || pypiResponse.payload.info.version !== version || !Array.isArray(pypiResponse.payload.urls)) pypi = { state: 'conflict', status: pypiResponse.status }
  else {
    const seen = new Set()
    const files = []
    let invalid = false
    for (const file of pypiResponse.payload.urls) {
      const descriptor = expectedPyPI.get(file?.filename)
      if (descriptor === undefined || seen.has(file.filename)) { invalid = true; continue }
      seen.add(file.filename)
      const expectedType = descriptor.kind === 'pypi-wheel' ? 'bdist_wheel' : 'sdist'
      if (file.yanked !== false || file.packagetype !== expectedType || pypiCanonicalFileUrl(file.url) === null || file.digests?.sha256 !== descriptor.sha256) invalid = true
      files.push({ filename: file.filename, kind: descriptor.kind, sha256: file.digests?.sha256, url: file.url, packagetype: file.packagetype, yanked: file.yanked })
    }
    if (invalid) pypi = { state: 'conflict', status: pypiResponse.status, files }
    else if (files.length === 0) pypi = { state: 'incomplete', status: pypiResponse.status, files }
    else pypi = { state: files.length === expectedPyPI.size ? 'match' : 'partial', status: pypiResponse.status, files: files.sort((left, right) => left.filename.localeCompare(right.filename)) }
  }

  const rubyResponse = parseResponse('rubygems', responses.rubygems)
  const rubyArtifact = artifacts.rubygems
  let rubygems
  if (rubyResponse.status === 404) rubygems = rubyResponse.absenceGate === true ? { state: 'absent', status: rubyResponse.status } : { state: 'unknown', status: rubyResponse.status, reason: 'absence-gate-missing' }
  else if (rubyResponse.status !== 200) rubygems = { state: 'unknown', status: rubyResponse.status }
  else if (rubyResponse.payload?.name !== 'erpc-sdk' || rubyResponse.payload.version !== version || rubyResponse.payload.platform !== 'ruby' || rubyResponse.payload.sha !== rubyArtifact.sha256 || (rubyResponse.payload.yanked !== undefined && rubyResponse.payload.yanked !== false)) rubygems = { state: 'conflict', status: rubyResponse.status }
  else rubygems = { state: 'match', status: rubyResponse.status, sha256: rubyResponse.payload.sha }

  const result = { schemaVersion: 1, kind: 'erpc-sdk-release-set-preflight', sourceCommit: normalized.sourceCommit, planSha256: releaseSetPlanDigest(normalized), registries: { npm, pypi, rubygems }, observedAt: new Date().toISOString() }
  const invalidStates = Object.entries(result.registries).filter(([, state]) => !['absent', 'match', 'partial'].includes(state.state))
  if (invalidStates.length > 0) fail(`Release-set preflight stopped in ${invalidStates.map(([registry, state]) => `${registry}:${state.state}${state.reason ? `:${state.reason}` : ''}`).join(',')}`)
  return result
}
