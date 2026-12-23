import assert from 'node:assert/strict'
import test from 'node:test'

import {
  selectReleaseSetCIRun,
  validateReleaseSetCIEvidence,
  validateReleaseSetCIProof,
} from './ci-proof.mjs'
import { sha } from './test-support/verifier.mjs'

test('bounded CI proof selects the newest exact-source attempt and rejects stale or incomplete evidence', () => {
  const workflow = { id: 77, path: '.github/workflows/ci.yml', url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/workflows/77' }
  const runs = {
    total_count: 2,
    workflow_runs: [
      { id: 100, run_attempt: 1, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-10-22T00:00:00Z' },
      { id: 101, run_attempt: 1, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: 'in_progress', conclusion: null, created_at: '2026-10-22T00:01:00Z' },
    ],
  }
  const selection = selectReleaseSetCIRun({ workflow, runs, expected: { sourceCommit: sha } })
  assert.equal(selection.id, 101)
  assert.throws(() => validateReleaseSetCIProof({ workflow, runs, selection, recheck: runs.workflow_runs[1], jobs: { total_count: 1, jobs: [{ id: 1, name: 'required-ci', status: 'completed', conclusion: 'success', run_id: 101, run_attempt: 1, head_sha: sha, repository_id: 1429568627 }] }, expected: { sourceCommit: sha } }), /not completed|did not succeed/)
  const successfulRuns = { ...runs, workflow_runs: runs.workflow_runs.map(run => run.id === 101 ? { ...run, status: 'completed', conclusion: 'success' } : run) }
  assert.throws(() => validateReleaseSetCIProof({ workflow, runs: successfulRuns, selection, recheck: successfulRuns.workflow_runs[1], jobs: { total_count: 2, jobs: [{ id: 1, name: 'required-ci', status: 'completed', conclusion: 'success' }, { id: 2, name: 'required-ci', status: 'completed', conclusion: 'success' }] }, expected: { sourceCommit: sha } }), /exactly one required-ci/)
  assert.throws(() => selectReleaseSetCIRun({ workflow, runs: { total_count: 1, workflow_runs: [{ ...successfulRuns.workflow_runs[1], event: 'pull_request' }] }, expected: { sourceCommit: sha } }), /ineligible|No eligible/)
})

test('schema2 preparation maps actual CI selection and proof into runtime plan identity', () => {
  const workflow = { id: 77, path: '.github/workflows/ci.yml', url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/workflows/77' }
  const run = { id: 101, run_attempt: 2, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sha, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-10-22T00:01:00Z' }
  const evidence = {
    workflow,
    runs: { total_count: 1, workflow_runs: [run] },
    selection: { id: 101, runAttempt: 2, workflowId: 77, sourceCommit: sha, event: 'push', headBranch: 'main' },
    recheck: { id: 101, run_attempt: 2, head_sha: sha, head_branch: 'main', status: 'completed', conclusion: 'success' },
    jobs: { total_count: 1, jobs: [{ id: 202, name: 'required-ci', status: 'completed', conclusion: 'success', run_id: 101, run_attempt: 2, head_sha: sha, repository_id: 1429568627 }] },
  }
  const proof = validateReleaseSetCIEvidence(evidence, sha)
  assert.deepEqual(proof, { workflowPath: '.github/workflows/ci.yml', sourceCommit: sha, runId: '101', runAttempt: '2', jobId: '202', requiredJob: 'required-ci', event: 'push', headBranch: 'main', status: 'completed', conclusion: 'success' })
  assert.throws(() => validateReleaseSetCIEvidence(evidence, 'c'.repeat(40)), /No eligible|source mismatch/)
})
