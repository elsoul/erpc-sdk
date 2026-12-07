import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { selectFoundationCIRun } from './verify-release.mjs'
import {
  bindControlToCI,
  checkControlCIRecord,
  checkControlPaths,
  checkDispatch,
} from './recovery-0120-controller.mjs'
import {
  bind0120Receipt,
  recovery0120,
  recoveryContext,
  recoveryOptions,
  validate0120Options,
} from './recovery-0120-context.mjs'

const C = 'c'.repeat(40)
const env = {
  GITHUB_REPOSITORY: recovery0120.repository,
  GITHUB_REPOSITORY_ID: recovery0120.repositoryId,
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: C,
  GITHUB_WORKFLOW_SHA: C,
  GITHUB_WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main',
}
const inputs = {
  expected_commit: C,
  expected_version: '0.12.0',
  release_set_plan_sha256: recovery0120.planSha256,
  recovery_mode: 'finish-0.12.0',
  release_set_mode: 'disabled',
  mode: 'publish',
}
const ctx = recoveryContext({
  controlCommit: C,
  runId: '101',
  runAttempt: '1',
  ciRunId: '102',
  ciAttempt: '1',
  ciJobId: '103',
})
test('only the approved recovery may run on a clean exact main controller', () => {
  checkDispatch(env, inputs, C, '')
  for (const [k, v] of Object.entries({
    expected_commit: 'a'.repeat(40),
    expected_version: '0.11.0',
    release_set_plan_sha256: '0'.repeat(64),
    recovery_mode: 'finish-0.11.0',
    release_set_mode: 'publish',
    mode: 'prepare',
  })) {
    assert.throws(() => checkDispatch(env, { ...inputs, [k]: v }, C, ''))
  }
  assert.throws(() => checkDispatch({ ...env, GITHUB_WORKFLOW_SHA: 'a'.repeat(40) }, inputs, C, ''))
  assert.throws(() => checkDispatch(env, inputs, C, ' M file'))
  checkControlPaths(['.github/workflows/release.yml', 'scripts/recovery-0120-controller.mjs'])
  for (const path of [
    'packages/go/go.mod',
    'README.md',
    '.github/workflows/ci.yml',
    '.github/workflows/another.yml',
  ])
    assert.throws(() => checkControlPaths([path]))
})
test('receipt options bind the original publication and the actual controller independently', () => {
  const opts = recoveryOptions(ctx)
  assert.deepEqual(validate0120Options(opts), opts)
  assert.throws(() => recoveryOptions({ ...ctx, publishRun: '777' }))
  assert.throws(() => validate0120Options({ ...opts, contextSha256: '0'.repeat(64) }))
  assert.throws(() =>
    validate0120Options({
      ...opts,
      historicalReceiptFiles: [...opts.historicalReceiptFiles, 'pypi-proof.json'],
    })
  )
  assert.throws(() => validate0120Options({ ...opts, publisherSources: {} }))
})
test('read-only observations bind the exact old package run and the new observer', () => {
  const filename = 'erpc_sdk-0.12.0.tar.gz'
  const invocation = `https://github.com/${ctx.repository}/actions/runs/${ctx.publishRun}/attempts/${ctx.publishAttempt}`
  const rec = {
    auth: { requested: false, uploadAttempted: false },
    recoveryContextSha256: ctx.contextSha256,
    preparation: {
      sourceCommit: ctx.sourceM,
      planSha256: ctx.planSha256,
      runId: '46985456487',
      runAttempt: '1',
      artifactId: '15662445868',
      bindingArtifactId: 15661846230,
    },
    observer: { sourceCommit: C, runId: ctx.runId, runAttempt: ctx.runAttempt },
    files: [
      {
        filename,
        publisher: {
          sourceCommit: ctx.sourceM,
          publisherRunId: ctx.publishRun,
          publisherAttempt: ctx.publishAttempt,
          invocation,
        },
        certificateClaims: { '1.3.6.1.4.1.57264.1.21': invocation },
      },
    ],
  }
  const check = (r, h = ctx.planSha256) => bind0120Receipt('pypi-proof.json', r, Buffer.from('{}'), h, ctx)
  check(rec)
  for (const key of ['sourceCommit', 'runId', 'runAttempt', 'artifactId', 'bindingArtifactId', 'planSha256'])
    assert.throws(() => check({ ...rec, preparation: { ...rec.preparation, [key]: '9' } }))
  assert.throws(() => check({ ...rec, auth: { requested: true, uploadAttempted: true } }))
  assert.throws(() => check({ ...rec, observer: { ...rec.observer, sourceCommit: ctx.sourceM } }))
  assert.throws(() =>
    check({
      ...rec,
      files: [{ ...rec.files[0], publisher: { ...rec.files[0].publisher, publisherRunId: '9' } }],
    })
  )
  assert.throws(() => check({ ...rec, files: [{ ...rec.files[0], certificateClaims: {} }] }))
  assert.throws(() => check(rec, '0'.repeat(64)))
  assert.throws(() => bind0120Receipt('npm-proof.json', rec, Buffer.from('altered'), ctx.planSha256, ctx))
})
test('recovery workflow separates read-only observations from GitHub tag/Release writes', () => {
  const text = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
  const recovery = text.slice(text.indexOf('\n  recover-0120-observe:'))
  const sections = recovery.split('\n  recover-0120-finalize:')
  assert.equal(sections.length, 2)
  assert.match(sections[0], /permissions:\n      contents: read\n      actions: read/)
  assert.match(sections[1], /needs: recover-0120-observe/)
  assert.match(sections[1], /contents: write\n      actions: read/)
  assert.doesNotMatch(recovery, /id-token:|pypa\/gh-action-pypi-publish|npm publish|gem push|cargo publish/)
  assert.match(
    text.slice(text.indexOf('\n  release-set-publish-pypi:')).split('Recheck PyPI files')[0],
    /actions\/setup-python@[a-f0-9]{40}[\s\S]*python-version: '3\.12'[\s\S]*python -m venv[\s\S]*GITHUB_PATH/
  )
})

test('the fresh guard and checkpoint resume accept the same recorded main push, and both reject manual CI', () => {
  // Public CI run 46952170441/2 and required-ci job 143726653410.
  const source = '879e9962f7a2daa537bc4fab843a75c28fcde41d'
  const workflow = { id: 392738007, path: '.github/workflows/ci.yml' }
  const run = {
    id: 46952170441,
    run_attempt: 2,
    workflow_id: workflow.id,
    path: workflow.path,
    event: 'push',
    head_branch: 'main',
    head_sha: source,
    status: 'completed',
    conclusion: 'success',
    repository: { id: 1429568627, full_name: 'elsoul/erpc-sdk' },
  }
  const job = {
    id: 143726653410,
    run_id: run.id,
    run_attempt: 2,
    head_sha: source,
    name: 'required-ci',
    status: 'completed',
    conclusion: 'success',
  }
  function initial(record) {
    const runs = { total_count: 1, workflow_runs: [record] }
    const selection = selectFoundationCIRun({ workflow, runs, expected: { sourceCommit: source } })
    return bindControlToCI(
      { workflow, runs, selection, recheck: record, jobs: { total_count: 1, jobs: [job] } },
      source,
      '101',
      '1'
    )
  }
  const created = initial(run)
  const restored = JSON.parse(JSON.stringify(created))
  checkControlCIRecord(restored, run, job)
  const manual = { ...run, event: 'workflow_dispatch' }
  assert.throws(() => initial(manual), /main push/)
  assert.throws(() => checkControlCIRecord(restored, manual, job), /main push/)
  for (const record of [
    { ...job, id: job.id + 1 },
    { ...job, run_attempt: 1 },
    { ...job, head_sha: C },
  ]) {
    assert.throws(() => checkControlCIRecord(restored, run, record), /main push/)
  }
})
