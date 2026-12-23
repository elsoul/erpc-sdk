// The proof that the required CI job passed for the release commit.

import { fail, releaseSetKeys, requireEqual, requirePositiveId, requireSha } from './checks.mjs'
import {
  EXPECTED_REPOSITORY,
  EXPECTED_REPOSITORY_ID,
  RELEASE_SET_CI_JOB,
  RELEASE_SET_CI_WORKFLOW,
} from './constants.mjs'

const releaseSetCIRunIsEligible = (run, expected) =>
  run?.workflow_id === expected.workflowId &&
  run?.path === RELEASE_SET_CI_WORKFLOW &&
  run?.head_sha === expected.sourceCommit &&
  run?.head_branch === 'main' &&
  (run?.event === 'push' || run?.event === 'workflow_dispatch') &&
  String(run?.repository?.id ?? run?.repository_id) === EXPECTED_REPOSITORY_ID &&
  (run?.repository?.full_name === undefined || run.repository.full_name === EXPECTED_REPOSITORY) &&
  (run?.head_repository?.id === undefined || String(run.head_repository.id) === EXPECTED_REPOSITORY_ID) &&
  (run?.head_repository?.full_name === undefined || run.head_repository.full_name === EXPECTED_REPOSITORY)

export function selectReleaseSetCIRun({ workflow, runs, expected }) {
  requirePositiveId(workflow?.id, 'CI workflow ID')
  requireEqual(workflow?.path, RELEASE_SET_CI_WORKFLOW, 'CI workflow path mismatch')
  if (workflow?.url !== undefined && workflow.url !== `https://api.github.com/repos/${EXPECTED_REPOSITORY}/actions/workflows/${workflow.id}`) fail('CI workflow URL is not bound to the expected repository and workflow ID')
  if (!Array.isArray(runs?.workflow_runs) || !Number.isSafeInteger(runs?.total_count) || runs.total_count !== runs.workflow_runs.length || runs.total_count > 100) {
    fail('CI workflow run enumeration is missing, truncated, or malformed')
  }
  const runIds = new Set()
  for (const run of runs.workflow_runs) {
    const id = requirePositiveId(run?.id, 'CI workflow run ID')
    if (runIds.has(id)) fail('CI workflow run enumeration contains duplicate run identities')
    runIds.add(id)
  }
  const sourceRuns = runs.workflow_runs.filter(run => run?.head_sha === expected.sourceCommit && String(run?.repository?.id ?? run?.repository_id) === EXPECTED_REPOSITORY_ID)
  if (sourceRuns.some(run => run?.workflow_id === workflow.id && (run?.event === 'pull_request' || run?.head_branch !== 'main' || run?.path !== RELEASE_SET_CI_WORKFLOW))) {
    fail('CI proof includes an ineligible pull-request, branch, or workflow run for the release source')
  }
  const eligible = runs.workflow_runs.filter(run => releaseSetCIRunIsEligible(run, { ...expected, workflowId: workflow.id }))
  if (eligible.length === 0) fail('No eligible main CI run exists for the exact release source')
  eligible.sort((left, right) => {
    const created = String(right.created_at ?? '').localeCompare(String(left.created_at ?? ''))
    if (created !== 0) return created
    const number = Number(right.run_number ?? right.id) - Number(left.run_number ?? left.id)
    return Number.isNaN(number) ? 0 : number
  })
  const selected = eligible[0]
  requirePositiveId(selected.id, 'Selected CI run ID')
  requirePositiveId(selected.run_attempt, 'Selected CI run attempt')
  return {
    id: Number(selected.id),
    runAttempt: Number(selected.run_attempt),
    workflowId: Number(workflow.id),
    sourceCommit: selected.head_sha,
    event: selected.event,
    headBranch: selected.head_branch,
    createdAt: selected.created_at,
  }
}

export function validateReleaseSetCIProof({ workflow, runs, selection, recheck, jobs, expected }) {
  const selected = selectReleaseSetCIRun({ workflow, runs, expected })
  requireEqual(selection?.id, selected.id, 'CI selected run binding mismatch')
  requireEqual(selection?.runAttempt, selected.runAttempt, 'CI selected attempt binding mismatch')
  const selectedRun = runs.workflow_runs.find(run => Number(run.id) === selected.id)
  requireEqual(selectedRun?.status, 'completed', 'Selected CI run is not completed')
  requireEqual(selectedRun?.conclusion, 'success', 'Selected CI run did not succeed')
  requireEqual(recheck?.id, selected.id, 'CI run changed while proof was fetched')
  requireEqual(recheck?.run_attempt, selected.runAttempt, 'CI run attempt changed while proof was fetched')
  requireEqual(recheck?.head_sha, expected.sourceCommit, 'CI recheck source mismatch')
  requireEqual(recheck?.head_branch, 'main', 'CI recheck branch mismatch')
  requireEqual(recheck?.status, 'completed', 'CI recheck is not completed')
  requireEqual(recheck?.conclusion, 'success', 'CI recheck did not succeed')
  if (!Array.isArray(jobs?.jobs) || !Number.isSafeInteger(jobs?.total_count) || jobs.total_count !== jobs.jobs.length || jobs.total_count > 100) fail('CI job enumeration is missing, truncated, or malformed')
  const requiredJobs = jobs.jobs.filter(job => job?.name === RELEASE_SET_CI_JOB)
  if (requiredJobs.length !== 1) fail('CI proof must contain exactly one required-ci job')
  const job = requiredJobs[0]
  requirePositiveId(job.id, 'required-ci job ID')
  requireEqual(job.status, 'completed', 'required-ci job is not completed')
  requireEqual(job.conclusion, 'success', 'required-ci job did not succeed')
  requireEqual(job.run_id, selected.id, 'required-ci run binding mismatch')
  if (job.run_attempt !== undefined) requireEqual(job.run_attempt, selected.runAttempt, 'required-ci attempt binding mismatch')
  requireEqual(job.head_sha, expected.sourceCommit, 'required-ci source binding mismatch')
  if (job.repository_id !== undefined) requireEqual(String(job.repository_id), EXPECTED_REPOSITORY_ID, 'required-ci repository binding mismatch')
  return { ...selected, requiredJobId: job.id, requiredJobName: job.name, requiredJobStatus: job.status, requiredJobConclusion: job.conclusion }
}

/** Reuse the accepted CI selection/proof helpers and convert their evidence to schema2 fields. */
export function validateReleaseSetCIEvidence(evidence, expectedSourceCommit) {
  requireSha(expectedSourceCommit, 'Release-set CI expected source')
  releaseSetKeys(evidence, ['workflow', 'runs', 'selection', 'recheck', 'jobs'], 'Release-set CI evidence')
  const validated = validateReleaseSetCIProof({
    workflow: evidence.workflow,
    runs: evidence.runs,
    selection: evidence.selection,
    recheck: evidence.recheck,
    jobs: evidence.jobs,
    expected: { sourceCommit: expectedSourceCommit },
  })
  return {
    workflowPath: RELEASE_SET_CI_WORKFLOW,
    sourceCommit: expectedSourceCommit,
    runId: String(validated.id),
    runAttempt: String(validated.runAttempt),
    jobId: String(validated.requiredJobId),
    requiredJob: validated.requiredJobName,
    event: validated.event,
    headBranch: validated.headBranch,
    status: validated.requiredJobStatus,
    conclusion: validated.requiredJobConclusion,
  }
}
