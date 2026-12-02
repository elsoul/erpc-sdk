import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  extractExactMembers, readRecoveryArtifact, verifyOriginalArtifact, verifyOriginalPublisher, verifyOriginalRun,
} from './recovery-0120-evidence.mjs'

const M = '4cf5d135c887aa619aa12573ffc23e7b31f71015'
const repository = { id: 1429568627, full_name: 'elsoul/erpc-sdk' }
const api = 'https://api.github.com/repos/elsoul/erpc-sdk/actions'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function runRecord(id, attempt = 1, conclusion = 'success') {
  return { id, url: `${api}/runs/${id}`, workflow_id: 392738020, path: '.github/workflows/release.yml', event: 'workflow_dispatch',
    head_branch: 'main', head_sha: M, run_attempt: attempt, status: 'completed', conclusion, repository, head_repository: repository }
}

function artifactRecord(id, name, runId, size, sha) {
  return { id, name, url: `${api}/artifacts/${id}`, archive_download_url: `${api}/artifacts/${id}/zip`, expired: false,
    size_in_bytes: size, digest: `sha256:${sha}`, workflow_run: { id: runId, repository_id: repository.id, head_repository_id: repository.id, head_branch: 'main', head_sha: M } }
}

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'erpc-sdk-evidence-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function archive(filename, entries) {
  execFileSync('python3', ['-I', '-c', `
import json, stat, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as archive:
    for name, kind, value in json.loads(sys.argv[2]):
        item = zipfile.ZipInfo(name)
        item.create_system = 3
        item.external_attr = (getattr(stat, kind) | 0o600) << 16
        archive.writestr(item, value)
`, filename, JSON.stringify(entries)])
}

test('the historical inputs are bound to their source, workflow, attempt and outcome', () => {
  const good = runRecord(46985456487)
  verifyOriginalRun(good, 'prepare')
  verifyOriginalRun(runRecord(46986189332, 1, 'failure'), 'publish')
  for (const fields of [
    { path: '.github/workflows/ci.yml' }, { head_sha: '0'.repeat(40) }, { head_branch: 'other' },
    { run_attempt: 2 }, { repository: { ...repository, id: 1 } }, { head_repository: { ...repository, full_name: 'fork/erpc-sdk' } },
    { conclusion: 'failure' },
  ]) assert.throws(() => verifyOriginalRun({ ...good, ...fields }, 'prepare'))
  assert.throws(() => verifyOriginalRun(runRecord(46986189332), 'publish'))
})

test('the PyPI job must record a successful upload and failed observation on the original attempt', () => {
  const job = { id: 143840788111, name: 'Publish or reuse schema2 PyPI artifacts', url: `${api}/jobs/143840788111`,
    head_branch: 'main', head_sha: M, run_id: 46986189332, run_url: `${api}/runs/46986189332`, run_attempt: 1, status: 'completed', conclusion: 'failure',
    steps: [
      ['Publish exact missing PyPI files with the pinned trusted publisher', 'success'],
      ['Observe PyPI files, attestations, and consumers', 'failure'], ['Upload successful PyPI receipt', 'skipped'],
      ['Record PyPI publication outcome', 'success'], ['Upload PyPI publication outcome', 'success'],
    ].map(([name, conclusion]) => ({ name, conclusion, status: 'completed' })),
  }
  verifyOriginalPublisher(job, 'pypi')
  assert.throws(() => verifyOriginalPublisher({ ...job, run_id: 8 }, 'pypi'))
  assert.throws(() => verifyOriginalPublisher({ ...job, id: 143840788259 }, 'pypi'))
  assert.throws(() => verifyOriginalPublisher({ ...job, steps: [...job.steps, job.steps[0]] }, 'pypi'))
  assert.throws(() => verifyOriginalPublisher({ ...job, steps: job.steps.map(s => ({ ...s, conclusion: 'success' })) }, 'pypi'))
})

test('original allocated artifact identity, exact ZIP digest, size, and repository are pinned', () => {
  const a = artifactRecord(15661967291, 'release-set-npm-proof-46986189332-1', 46986189332, 1510,
    'b0084282e89ecc670f72066ca35693005946a6832bdb01d0c003339e828721c2')
  verifyOriginalArtifact(a, 'npm')
  for (const fields of [{ id: 15662131375 }, { expired: true }, { size_in_bytes: 1509 },
    { digest: 'sha256:' + '0'.repeat(64) }, { name: a.name.replace(/-1$/, '-2') }, { workflow_run: { ...a.workflow_run, head_repository_id: 2 } }]) {
    assert.throws(() => verifyOriginalArtifact({ ...a, ...fields }, 'npm'))
  }
})

test('duplicate, missing, extra, non-regular and non-flat archive members are rejected', async t => {
  const dir = await scratch(t)
  const one = ['receipt.json', 'S_IFREG', '{}']
  for (const [i, members] of [[one, one], [], [one, ['extra', 'S_IFREG', 'x']], [['receipt.json', 'S_IFLNK', 'other']],
    [['nested/receipt.json', 'S_IFREG', '{}']], [['../receipt.json', 'S_IFREG', '{}']]].entries()) {
    const path = join(dir, i + '.zip')
    archive(path, members)
    await assert.rejects(extractExactMembers(path, join(dir, 'out-' + i), ['receipt.json']))
  }
})

test('a current workflow checkpoint is authenticated, materialized without overwrite, and receives its own producer binding', async t => {
  const dir = await scratch(t)
  const zip = join(dir, 'test.zip')
  archive(zip, [['proof.json', 'S_IFREG', '{"ok":true}\n']])
  const data = await readFile(zip)
  const id = 1001, runId = 789, runAttempt = 2, name = 'release-set-proof-manifest-789-2'
  const metadata = artifactRecord(id, name, runId, data.length, hash(data))
  const run = { ...runRecord(runId, runAttempt), status: 'in_progress', conclusion: null }
  const expected = { id, name, runId, runAttempt, sourceCommit: M, members: ['proof.json'], directory: join(dir, 'observed') }
  let changed = false
  const token = process.env.GH_TOKEN
  process.env.GH_TOKEN = 'local-test'
  t.after(() => { if (token === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = token })
  t.mock.method(globalThis, 'fetch', async (input, opts) => {
    const url = String(input)
    if (url === 'https://fixture.blob.core.windows.net/artifact.zip') {
      assert.equal(new Headers(opts.headers).has('Authorization'), false)
      return new Response(changed ? Buffer.alloc(data.length) : data)
    }
    assert.equal(new Headers(opts.headers).get('Authorization'), 'Bearer local-test')
    assert.equal(opts.redirect, 'manual')
    if (url === `${api}/runs/${runId}/attempts/${runAttempt}`) return Response.json(run)
    if (url === metadata.url) return Response.json(metadata)
    if (url === metadata.archive_download_url) return new Response(null, { status: 302, headers: { Location: 'https://fixture.blob.core.windows.net/artifact.zip' } })
    throw new Error('unexpected URL ' + url)
  })
  const { binding, metadata: actual } = await readRecoveryArtifact(expected)
  assert.deepEqual(actual, metadata)
  assert.deepEqual(binding, { artifactId: '1001', artifactName: name, sha256: hash(data), sizeInBytes: data.length, producer: {
    repository: repository.full_name, repositoryId: String(repository.id), workflowPath: '.github/workflows/release.yml', sourceCommit: M,
    runId: '789', runAttempt: '2', ref: 'refs/heads/main', event: 'workflow_dispatch',
  } })
  assert.equal(await readFile(join(expected.directory, 'proof.json'), 'utf8'), '{"ok":true}\n')
  await assert.rejects(readRecoveryArtifact({ ...expected, runAttempt: 1 }))
  await assert.rejects(readRecoveryArtifact({ ...expected, members: ['wrong.json'], directory: join(dir, 'wrong') }))
  changed = true
  const preserved = join(dir, 'preserved')
  await mkdir(preserved)
  await writeFile(join(preserved, 'existing'), 'unchanged')
  await assert.rejects(readRecoveryArtifact({ ...expected, directory: preserved }), /digest mismatch/)
  assert.deepEqual(await readdir(preserved), ['existing'])
  assert.equal(await readFile(join(preserved, 'existing'), 'utf8'), 'unchanged')
})
