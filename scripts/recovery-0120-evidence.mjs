import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  EXPECTED_REPOSITORY, EXPECTED_REPOSITORY_ID, releaseSetPlanDigest, sha256Hex,
  validateReleaseSetPreparationBinding, validateReleaseSetPreparationMetadata, verifyReleaseSetArtifactZip,
} from './verify-release.mjs'

const exec = promisify(execFile)
const M = '4cf5d135c887aa619aa12573ffc23e7b31f71015'
const PLAN = '60ff79e1a19f1d2cc76bd6e3d6c3549ded631e7de19a6252d62d6135ef112109'
const PREPARE = 46985456487
const PUBLISH = 46986189332
const WORKFLOW = '.github/workflows/release.yml'
const API = `https://api.github.com/repos/${EXPECTED_REPOSITORY}/actions`
const REPO_ID = Number(EXPECTED_REPOSITORY_ID)
const ZIP_LIMIT = 64 * 1024 * 1024
const BUNDLE_FILES = [
  'elsoul-erpc-sdk-0.12.0.tgz', 'erpc-sdk-0.12.0.gem', 'checksums.txt', 'erpc_sdk-0.12.0-py3-none-any.whl',
  'erpc_sdk-0.12.0.tar.gz', 'go-inventory.json', 'release-body.md', 'release-set-plan.json', 'release-set-plan.sha256',
]
const artifacts = {
  bundle: { run: PREPARE, id: 15662445868, category: 'bundle', size: 1156818, sha: '9ea3fa74dab5110ef52b1c05051a89a109168bc6b8c3086e54cad50871d55df1', members: BUNDLE_FILES },
  binding: { run: PREPARE, id: 15661846230, category: 'binding', size: 457, sha: '875e24931fd9c57203e64a44b1ef94839fed9f4950a46efaa5303d5d26324154', members: ['release-set-binding.json'] },
  npm: { run: PUBLISH, id: 15661967291, category: 'npm-proof', size: 1510, sha: 'b0084282e89ecc670f72066ca35693005946a6832bdb01d0c003339e828721c2', members: ['npm-proof.json'] },
  ruby: { run: PUBLISH, id: 15662131375, category: 'rubygems-proof', size: 1584, sha: '6fe9992742b16c503a10a9d1a15ff00f86bbde24881a628c4a86a0049149ff1f', members: ['rubygems-proof.json'] },
  pypi: { run: PUBLISH, id: 15664060998, category: 'pypi-publication', size: 377, sha: '920327d73cd7e3a4fb286258e48ef11801fa60737edf96d13a164134a495969f', members: ['publication.json'] },
}
const publishers = {
  npm: { id: 143840788259, name: 'Publish or reuse schema2 npm artifact', conclusion: 'success', steps: {
    'Publish exact npm archive once when absent': 'success', 'Observe npm public bytes, provenance, and consumers': 'success', 'Upload successful npm receipt': 'success',
  } },
  ruby: { id: 143840788223, name: 'Publish or reuse schema2 RubyGems artifact', conclusion: 'success', steps: {
    'Publish the exact reviewed gem once': 'success', 'Observe RubyGems bytes and isolated Ruby consumers': 'success', 'Upload successful RubyGems receipt': 'success',
  } },
  pypi: { id: 143840788111, name: 'Publish or reuse schema2 PyPI artifacts', conclusion: 'failure', steps: {
    'Publish exact missing PyPI files with the pinned trusted publisher': 'success', 'Observe PyPI files, attestations, and consumers': 'failure',
    'Upload successful PyPI receipt': 'skipped', 'Record PyPI publication outcome': 'success', 'Upload PyPI publication outcome': 'success',
  } },
}

function requireFields(record, fields, label) {
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(record?.[key], value, `${label}: unexpected ${key}`)
}

function verifyRunIdentity(run, id, attempt, sourceCommit) {
  requireFields(run, { id, url: `${API}/runs/${id}`, workflow_id: 392738020, path: WORKFLOW, event: 'workflow_dispatch',
    head_branch: 'main', head_sha: sourceCommit, run_attempt: attempt }, 'workflow run')
  for (const key of ['repository', 'head_repository']) requireFields(run[key], { id: REPO_ID, full_name: EXPECTED_REPOSITORY }, key)
}

export function verifyOriginalRun(run, phase) {
  assert.ok(['prepare', 'publish'].includes(phase), 'unknown original run')
  verifyRunIdentity(run, phase === 'prepare' ? PREPARE : PUBLISH, 1, M)
  requireFields(run, { status: 'completed', conclusion: phase === 'prepare' ? 'success' : 'failure' }, phase)
}

export function verifyOriginalPublisher(job, key) {
  const spec = publishers[key]
  assert.ok(Object.hasOwn(publishers, key), 'unknown original publisher')
  requireFields(job, { id: spec.id, url: `${API}/jobs/${spec.id}`, run_id: PUBLISH, run_url: `${API}/runs/${PUBLISH}`, run_attempt: 1,
    head_sha: M, head_branch: 'main', status: 'completed', conclusion: spec.conclusion, name: spec.name }, key)
  for (const [name, conclusion] of Object.entries(spec.steps)) {
    const matches = job.steps.filter(step => step.name === name)
    assert.equal(matches.length, 1, `${key}: missing or duplicate step ${name}`)
    requireFields(matches[0], { status: 'completed', conclusion }, name)
  }
}

const originalName = spec => spec.category === 'bundle'
  ? `release-set-bundle-${M}` : `release-set-${spec.category}-${spec.run}-1`

function verifyArtifactIdentity(metadata, { id, name, runId, sourceCommit }) {
  requireFields(metadata, { id, name, url: `${API}/artifacts/${id}`, archive_download_url: `${API}/artifacts/${id}/zip`,
    expired: false }, name)
  assert.ok(Number.isSafeInteger(metadata.size_in_bytes) && metadata.size_in_bytes > 0 && metadata.size_in_bytes <= ZIP_LIMIT, 'invalid release artifact size')
  assert.match(metadata.digest, /^sha256:[0-9a-f]{64}$/, 'invalid release artifact digest')
  requireFields(metadata.workflow_run, { id: runId, repository_id: REPO_ID, head_repository_id: REPO_ID, head_sha: sourceCommit, head_branch: 'main' }, name)
}

export function verifyOriginalArtifact(metadata, key) {
  assert.ok(Object.hasOwn(artifacts, key), 'unknown original archive')
  const spec = artifacts[key]
  verifyArtifactIdentity(metadata, { id: spec.id, name: originalName(spec), runId: spec.run, sourceCommit: M })
  requireFields(metadata, { size_in_bytes: spec.size, digest: `sha256:${spec.sha}` }, key)
}

async function github(path, token) {
  return fetch(`${API}/${path}`, { redirect: 'manual', signal: AbortSignal.timeout(60000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'erpc-sdk-recovery-0.12.0' } })
}

async function apiRecord(path, token) {
  const response = await github(path, token)
  assert.equal(response.status, 200, `GitHub returned ${response.status} for ${path}`)
  return response.json()
}

async function archiveBytes(spec, token) {
  let response = await github(`artifacts/${spec.id}/zip`, token)
  if (response.status === 302) {
    const url = new URL(response.headers.get('location'))
    assert.ok(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (url.hostname.endsWith('.blob.core.windows.net') || url.hostname.endsWith('.githubusercontent.com')), 'unexpected GitHub archive redirect')
    // The signed artifact URL is sufficient; do not forward the GitHub credential.
    response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) })
  }
  assert.equal(response.status, 200, `GitHub returned ${response.status} for archive ${spec.id}`)
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    assert.ok(length <= spec.size, `oversized archive ${spec.id}`)
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  assert.equal(bytes.length, spec.size, `archive length mismatch for ${spec.id}`)
  assert.equal(sha256Hex(bytes), spec.sha, `pinned ZIP digest mismatch for ${spec.id}`)
  return bytes
}

// Python reads ZIP metadata, including archived file types. Only the exact flat,
// regular members are ever materialized. write-exclusive also prevents overwrites.
export async function extractExactMembers(zip, destination, names) {
  assert.ok(names.length && names.every(name => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)), 'unsafe expected ZIP member')
  await mkdir(destination, { mode: 0o700 })
  await exec('python3', ['-I', '-c', `
import pathlib, stat, sys, zipfile
archive, target, *wanted = sys.argv[1:]
with zipfile.ZipFile(archive) as z:
    members = z.infolist()
    if sorted(m.filename for m in members) != sorted(wanted) or len(set(wanted)) != len(wanted):
        raise ValueError("unexpected, repeated or missing ZIP member")
    for m in members:
        if m.is_dir() or stat.S_IFMT(m.external_attr >> 16) not in (0, stat.S_IFREG) or m.external_attr & 0x10:
            raise ValueError("non-regular ZIP member")
        if m.file_size > 64 * 1024 * 1024:
            raise ValueError("oversized ZIP member")
        with (pathlib.Path(target) / m.filename).open("xb") as f:
            f.write(z.read(m))
`, zip, destination, ...names])
}

const jsonFile = async path => JSON.parse(await readFile(path, 'utf8'))

function artifactToken() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  assert.ok(token, 'GH_TOKEN or GITHUB_TOKEN is required to read Actions artifacts')
  return token
}

async function materializeVerified(metadata, expectedMembers, temp, destination, token) {
  const zip = join(temp, `${metadata.id}.zip`)
  const bytes = await archiveBytes({ id: metadata.id, size: metadata.size_in_bytes, sha: metadata.digest.slice(7) }, token)
  await writeFile(zip, bytes, { flag: 'wx', mode: 0o600 })
  await extractExactMembers(zip, destination, expectedMembers)
  return verifyReleaseSetArtifactZip({ zipFile: zip, metadata, expectedId: metadata.id, expectedName: metadata.name, consumedDirectory: destination })
}

// Staging and rename keep partial or racing collections from overwriting prior
// results. Callers supply an absent or empty dedicated destination.
async function stageEvidence(directory, build) {
  const output = resolve(directory)
  await mkdir(dirname(output), { recursive: true })
  const temp = await mkdtemp(join(dirname(output), `.${basename(output)}-evidence-`))
  const staged = join(temp, 'output')
  try {
    const result = await build(temp, staged)
    await rename(staged, output)
    return result
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

function positiveId(value, label) {
  const n = Number(value)
  assert.ok((typeof value === 'string' || typeof value === 'number') && Number.isSafeInteger(n) && n > 0 && String(n) === String(value), `invalid ${label}`)
  return n
}

/** Read one attempt-named output of the public, main-branch release workflow. */
export async function readRecoveryArtifact({ id, name, runId, runAttempt, sourceCommit, members, directory }) {
  const artifactId = positiveId(id, 'artifact ID')
  const run = positiveId(runId, 'run ID')
  const attempt = positiveId(runAttempt, 'run attempt')
  assert.match(sourceCommit, /^[0-9a-f]{40}$/, 'invalid source commit')
  assert.ok(typeof name === 'string' && name.endsWith(`-${run}-${attempt}`), 'release artifact name must identify its run and attempt')
  const token = artifactToken()
  const [producerRun, metadata] = await Promise.all([
    apiRecord(`runs/${run}/attempts/${attempt}`, token),
    apiRecord(`artifacts/${artifactId}`, token),
  ])
  verifyRunIdentity(producerRun, run, attempt, sourceCommit)
  verifyArtifactIdentity(metadata, { id: artifactId, name, runId: run, sourceCommit })
  return stageEvidence(directory, async (temp, staged) => {
    const checked = await materializeVerified(metadata, members, temp, staged, token)
    return { metadata, binding: { artifactId: String(artifactId), artifactName: name, sha256: checked.digest,
      sizeInBytes: checked.sizeInBytes, producer: { repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID,
        workflowPath: WORKFLOW, sourceCommit, runId: String(run), runAttempt: String(attempt), ref: 'refs/heads/main', event: 'workflow_dispatch' } } }
  })
}

/** Collect evidence from the original public Actions run. Never issues a write request. */
export async function collectRecoveryEvidence(directory) {
  const token = artifactToken()
  return stageEvidence(directory, async (temp, staged) => {
    await mkdir(staged, { mode: 0o700 })
    const [prepareRun, publishRun] = await Promise.all([PREPARE, PUBLISH].map(id => apiRecord(`runs/${id}/attempts/1`, token)))
    verifyOriginalRun(prepareRun, 'prepare')
    verifyOriginalRun(publishRun, 'publish')
    const jobs = Object.fromEntries(await Promise.all(Object.entries(publishers).map(async ([key, spec]) => {
      const job = await apiRecord(`jobs/${spec.id}`, token)
      verifyOriginalPublisher(job, key)
      return [key, job]
    })))
    const originals = {}
    await mkdir(join(staged, 'original'), { mode: 0o700 })
    for (const [key, spec] of Object.entries(artifacts)) {
      const metadata = await apiRecord(`artifacts/${spec.id}`, token)
      verifyOriginalArtifact(metadata, key)
      const extracted = join(temp, key)
      await materializeVerified(metadata, spec.members, temp, extracted, token)
      if (key === 'bundle' || key === 'binding') await rename(extracted, join(staged, key))
      else await rename(join(extracted, spec.members[0]), join(staged, 'original', key === 'pypi' ? 'pypi-publication.json' : spec.members[0]))
      originals[key] = metadata
    }

    const binding = await jsonFile(join(staged, 'binding', 'release-set-binding.json'))
    const plan = await jsonFile(join(staged, 'bundle', 'release-set-plan.json'))
    assert.equal(releaseSetPlanDigest(plan), PLAN, 'approved plan digest mismatch')
    const expected = { runId: PREPARE, runAttempt: 1, artifactId: artifacts.bundle.id, bindingArtifactId: artifacts.binding.id, sourceCommit: M }
    validateReleaseSetPreparationMetadata({ plan, run: prepareRun, artifact: originals.bundle, bindingArtifact: originals.binding, expected })
    validateReleaseSetPreparationBinding(binding, { plan, expected })
    const preparation = { sourceCommit: M, runId: String(PREPARE), runAttempt: '1', artifactId: String(artifacts.bundle.id), bindingArtifactId: artifacts.binding.id, planSha256: PLAN }
    for (const [key, kind] of [['npm', 'npm-public-observation'], ['ruby', 'rubygems-public-observation']]) {
      const proof = await jsonFile(join(staged, 'original', artifacts[key].members[0]))
      requireFields(proof, { schemaVersion: 1, kind, repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID, state: 'observed', planSha256: PLAN, preparation }, key)
      requireFields(proof.observer, { sourceCommit: M, runId: String(PUBLISH), runAttempt: '1', workflowPath: WORKFLOW }, key)
    }
    const pypiPublication = await jsonFile(join(staged, 'original', 'pypi-publication.json'))
    requireFields(pypiPublication, { schemaVersion: 1, kind: 'pypi-public-publication-outcome', sourceCommit: M, observedRunId: String(PUBLISH),
      observedAttempt: '1', preflightState: 'absent', missing: true, auth: { requested: true, uploadAttempted: true, uploadOutcome: 'success' },
      observer: { outcome: 'failure', receiptPresent: false } }, 'original PyPI publication')
    await writeFile(join(staged, 'evidence.json'), JSON.stringify({ schemaVersion: 1, sourceCommit: M, planSha256: PLAN, runs: { prepare: prepareRun, publish: publishRun }, jobs, artifacts: originals }) + '\n', { flag: 'wx' })
    return { plan, preparation, npmArtifact: originals.npm, rubyArtifact: originals.ruby, pypiPublication }
  })
}
