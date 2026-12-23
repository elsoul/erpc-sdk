// The commands of `release.yml` from the CI proof to the verified bundle.

import { readFile, writeFile } from 'node:fs/promises'

import { ingestReleaseSetBundle, prepareReleaseSetBundle, verifyReleaseSetPreparation } from './bundle.mjs'
import { canonicalJson, fail, requireArchiveSha, requireEqual, sha256Hex } from './checks.mjs'
import { selectReleaseSetCIRun, validateReleaseSetCIEvidence } from './ci-proof.mjs'
import {
  env,
  optionalReleaseSetEnv,
  releaseSetExecutionContextFromEnv,
  requireExactInternalMode,
} from './command-input.mjs'
import {
  releaseSetPlanDigest,
  validateReleaseSetContext,
  validateReleaseSetPlan,
  validateReleaseSetTemplateIdentity,
} from './plan.mjs'
import { classifyReleaseSetPreflight } from './preflight.mjs'

export const preparationCommands = {
  async '--release-set-ci-select'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-ci-select')
    const selection = selectReleaseSetCIRun({
      workflow: JSON.parse(await readFile(env('RELEASE_SET_CI_WORKFLOW_FILE'), 'utf8')),
      runs: JSON.parse(await readFile(env('RELEASE_SET_CI_RUNS_FILE'), 'utf8')),
      expected: { sourceCommit: env('EXPECTED_COMMIT') },
    })
    await writeFile(env('RELEASE_SET_CI_SELECTION_FILE'), `${canonicalJson(selection)}\n`)
    console.log(`release-set-ci-selection=${canonicalJson(selection)}`)
  },

  async '--release-set-ci-proof'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-ci-proof')
    const evidence = validateReleaseSetCIEvidence({
      workflow: JSON.parse(await readFile(env('RELEASE_SET_CI_WORKFLOW_FILE'), 'utf8')),
      runs: JSON.parse(await readFile(env('RELEASE_SET_CI_RUNS_FILE'), 'utf8')),
      selection: JSON.parse(await readFile(env('RELEASE_SET_CI_SELECTION_FILE'), 'utf8')),
      recheck: JSON.parse(await readFile(env('RELEASE_SET_CI_RECHECK_FILE'), 'utf8')),
      jobs: JSON.parse(await readFile(env('RELEASE_SET_CI_JOBS_FILE'), 'utf8')),
    }, env('EXPECTED_COMMIT'))
    await writeFile(env('RELEASE_SET_CI_EVIDENCE_FILE'), `${canonicalJson({
      workflow: JSON.parse(await readFile(env('RELEASE_SET_CI_WORKFLOW_FILE'), 'utf8')),
      runs: JSON.parse(await readFile(env('RELEASE_SET_CI_RUNS_FILE'), 'utf8')),
      selection: JSON.parse(await readFile(env('RELEASE_SET_CI_SELECTION_FILE'), 'utf8')),
      recheck: JSON.parse(await readFile(env('RELEASE_SET_CI_RECHECK_FILE'), 'utf8')),
      jobs: JSON.parse(await readFile(env('RELEASE_SET_CI_JOBS_FILE'), 'utf8')),
    })}\n`)
    console.log(`release-set-ci-proof=${canonicalJson(evidence)}`)
  },

  async '--release-set-prepare-guard'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-prepare-guard')
    const context = releaseSetExecutionContextFromEnv()
    const template = JSON.parse(await readFile(env('RELEASE_SET_PLAN_TEMPLATE_FILE'), 'utf8'))
    validateReleaseSetTemplateIdentity(template, context)
    if (process.env.RELEASE_SET_CI_EVIDENCE_FILE === undefined) fail('Release-set preparation requires actual CI evidence')
    validateReleaseSetCIEvidence(JSON.parse(await readFile(process.env.RELEASE_SET_CI_EVIDENCE_FILE, 'utf8')), context.expectedCommit)
    if (optionalReleaseSetEnv('RELEASE_SET_PLAN_SHA256') !== undefined) requireArchiveSha(optionalReleaseSetEnv('RELEASE_SET_PLAN_SHA256'), 'Release-set reviewed plan digest')
    console.log('release-set-prepare-guard-passed')
  },

  async '--release-set-preflight'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-preflight')
    const plan = JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8'))
    const responses = JSON.parse(await readFile(env('RELEASE_SET_PREFLIGHT_INPUT_FILE'), 'utf8'))
    const result = classifyReleaseSetPreflight({ plan, responses })
    await writeFile(env('RELEASE_SET_PREFLIGHT_OUTPUT_FILE'), `${canonicalJson(result)}\n`)
    console.log(`release-set-preflight=${sha256Hex(canonicalJson(result))}`)
  },

  async '--release-set-validate'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-validate')
    const plan = JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8'))
    const digest = releaseSetPlanDigest(plan)
    if (optionalReleaseSetEnv('RELEASE_SET_PLAN_SHA256') !== undefined) requireEqual(optionalReleaseSetEnv('RELEASE_SET_PLAN_SHA256'), digest, 'Release-set reviewed plan digest mismatch')
    console.log(`release-set-plan=${digest}`)
  },

  async '--release-set-prepare'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-prepare')
    const artifactDirectory = env('RELEASE_SET_ARTIFACT_DIR')
    const planFile = env('RELEASE_SET_PLAN_FILE')
    const context = releaseSetExecutionContextFromEnv()
    let plan
    if (process.env.RELEASE_SET_PLAN_TEMPLATE_FILE !== undefined) {
      plan = await prepareReleaseSetBundle({
        template: JSON.parse(await readFile(process.env.RELEASE_SET_PLAN_TEMPLATE_FILE, 'utf8')),
        artifactDirectory,
        goRoot: env('RELEASE_SET_GO_ROOT'),
        planFile,
        context,
        ciEvidence: process.env.RELEASE_SET_CI_EVIDENCE_FILE === undefined ? undefined : JSON.parse(await readFile(process.env.RELEASE_SET_CI_EVIDENCE_FILE, 'utf8')),
        reviewedPlanSha256: optionalReleaseSetEnv('RELEASE_SET_PLAN_SHA256'),
      })
    } else plan = validateReleaseSetPlan(JSON.parse(await readFile(planFile, 'utf8')))
    validateReleaseSetContext(context, plan)
    const planSha256 = releaseSetPlanDigest(plan)
    if (optionalReleaseSetEnv('RELEASE_SET_PLAN_SHA256') !== undefined) requireEqual(optionalReleaseSetEnv('RELEASE_SET_PLAN_SHA256'), planSha256, 'Release-set reviewed plan digest mismatch')
    const result = { ...(await ingestReleaseSetBundle({ plan, artifactDirectory })), planSha256, prepared: true }
    if (process.env.RELEASE_SET_PREPARED_EVIDENCE_FILE !== undefined) await writeFile(process.env.RELEASE_SET_PREPARED_EVIDENCE_FILE, `${canonicalJson(result)}\n`)
    if (process.env.RELEASE_SET_PLAN_DIGEST_OUTPUT !== undefined) await writeFile(process.env.RELEASE_SET_PLAN_DIGEST_OUTPUT, `${planSha256}\n`)
    console.log(`release-set-prepare=${result.planSha256}`)
  },

  async '--release-set-verify'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-verify')
    const plan = JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8'))
    const normalized = validateReleaseSetPlan(plan)
    const planDigest = releaseSetPlanDigest(normalized)
    requireEqual(planDigest, env('RELEASE_SET_PLAN_SHA256'), 'Release-set plan digest mismatch')
    const expected = {
      runId: env('RELEASE_SET_PREPARED_RUN_ID'),
      runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'),
      artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'),
      bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'),
      sourceCommit: normalized.sourceCommit,
      bundleName: `release-set-bundle-${normalized.sourceCommit}`,
      bindingName: `release-set-binding-${env('RELEASE_SET_PREPARED_RUN_ID')}-${env('RELEASE_SET_PREPARED_RUN_ATTEMPT')}`,
    }
    const result = await verifyReleaseSetPreparation({
      plan: normalized,
      context: {
        repository: env('REPOSITORY'), repositoryId: env('REPOSITORY_ID'), eventName: env('EVENT_NAME'), eventRef: env('EVENT_REF'),
        eventSha: env('EVENT_SHA'), expectedCommit: env('EXPECTED_COMMIT'), checkoutHead: env('CHECKOUT_HEAD'), checkoutStatus: env('CHECKOUT_STATUS'),
        workflowRef: env('WORKFLOW_REF'), workflowSha: env('WORKFLOW_SHA'),
      },
      run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')),
      artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')),
      bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')),
      binding: JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8')),
      bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'),
      bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'),
      artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'),
      bindingDirectory: env('RELEASE_SET_BINDING_DIR'),
      expected,
    })
    if (process.env.RELEASE_SET_PREPARED_EVIDENCE_FILE) await writeFile(process.env.RELEASE_SET_PREPARED_EVIDENCE_FILE, `${canonicalJson(result)}\n`)
    console.log('release-set-authenticated-preparation-verified')
  },
}
