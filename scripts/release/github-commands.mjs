// The commands of `release.yml` that read the receipts back, bind them into one manifest, and
// observe the GitHub Release.

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { verifyReleaseSetPreparation } from './bundle.mjs'
import { canonicalJson, fail, requireEqual, sha256Hex } from './checks.mjs'
import { env, releaseSetExecutionContextFromEnv, requireExactInternalMode } from './command-input.mjs'
import { RELEASE_SET_RECEIPT_FILENAMES } from './constants.mjs'
import {
  githubAnonymousDefaultRequest,
  githubCapabilityRequest,
  readReleaseSetGithubReadTokenFd,
} from './github-api.mjs'
import { observeGitHubRelease } from './github-release-observer.mjs'
import { validateGitHubReleaseDescriptor } from './github-release.mjs'
import { npmDefaultRequest, npmInvalidateOutput, npmSafePath } from './observer-runtime.mjs'
import { releaseSetPlanDigest, validateReleaseSetContext, validateReleaseSetPlan } from './plan.mjs'
import { observeReleaseSetProofSnapshot, observeReleaseSetReceiptArtifacts } from './receipt-observer.mjs'
import { buildReleaseSetProofManifest, validateReleaseSetProofManifest } from './receipts.mjs'

export const githubCommands = {
  async '--release-set-assemble'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-assemble')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const preparation = JSON.parse(await readFile(env('RELEASE_SET_PREPARATION_FILE'), 'utf8'))
    const snapshot = JSON.parse(await readFile(env('RELEASE_SET_SNAPSHOT_BINDING_FILE'), 'utf8'))
    const receiptArtifacts = JSON.parse(await readFile(env('RELEASE_SET_RECEIPT_ARTIFACTS_FILE'), 'utf8'))
    const receipts = {}
    const receiptBytes = {}
    for (const filename of RELEASE_SET_RECEIPT_FILENAMES) {
      receiptBytes[filename] = await readFile(join(env('RELEASE_SET_RECEIPTS_DIR'), filename))
      try { receipts[filename] = JSON.parse(receiptBytes[filename].toString('utf8')) } catch { fail(`Release-set ${filename} receipt JSON is invalid`) }
    }
    const manifest = buildReleaseSetProofManifest({ plan, preparation, snapshot, receipts, receiptBytes, receiptArtifacts })
    const outputFile = env('RELEASE_SET_MANIFEST_FILE')
    await writeFile(outputFile, `${canonicalJson(manifest)}\n`, { flag: 'wx' })
    console.log(`release-set-manifest=${sha256Hex(`${canonicalJson(manifest)}\n`)}`)
  },

  async '--release-set-receipts-observe'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-receipts-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256'); requireEqual(releaseSetPlanDigest(plan), planSha256, 'Release-set receipt observer plan digest mismatch')
    const context = releaseSetExecutionContextFromEnv(); validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: 'release-set-bundle-' + plan.sourceCommit, bindingName: 'release-set-binding-' + env('RELEASE_SET_PREPARED_RUN_ID') + '-' + env('RELEASE_SET_PREPARED_RUN_ATTEMPT') }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const names = env('RELEASE_SET_RECEIPT_NAMES').split(',').map(value => value.trim()).filter(Boolean)
    const receiptArtifacts = JSON.parse(await readFile(env('RELEASE_SET_RECEIPT_ARTIFACTS_FILE'), 'utf8'))
    const token = await readReleaseSetGithubReadTokenFd(process.env.RELEASE_SET_RECEIPT_READ_TOKEN_FD)
    const result = await observeReleaseSetReceiptArtifacts({ plan, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, receiptArtifacts, filenames: names, observer: { runId: env('RELEASE_SET_RECEIPT_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_RECEIPT_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_RECEIPT_OBSERVER_WORKFLOW'), sourceCommit: env('RELEASE_SET_RECEIPT_OBSERVER_SOURCE') }, workDir: env('RELEASE_SET_RECEIPT_WORK_DIR'), request: githubCapabilityRequest(npmDefaultRequest, token) })
    await writeFile(env('RELEASE_SET_RECEIPTS_OBSERVATION_FILE'), canonicalJson({ schemaVersion: 1, kind: 'release-set-receipts-observation', state: 'observed', complete: true, receiptDigests: Object.fromEntries(Object.entries(result.receiptBytes).map(([name, bytes]) => [name, sha256Hex(bytes)])) }) + '\n')
    console.log('release-set-receipts-observation=' + sha256Hex(canonicalJson(result.receipts)))
  },

  async '--release-set-snapshot-observe'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-snapshot-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256'); requireEqual(releaseSetPlanDigest(plan), planSha256, 'Release-set snapshot observer plan digest mismatch')
    const context = releaseSetExecutionContextFromEnv(); validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: 'release-set-bundle-' + plan.sourceCommit, bindingName: 'release-set-binding-' + env('RELEASE_SET_PREPARED_RUN_ID') + '-' + env('RELEASE_SET_PREPARED_RUN_ATTEMPT') }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const snapshot = JSON.parse(await readFile(env('RELEASE_SET_SNAPSHOT_BINDING_FILE'), 'utf8'))
    const receiptArtifacts = JSON.parse(await readFile(env('RELEASE_SET_RECEIPT_ARTIFACTS_FILE'), 'utf8'))
    const token = await readReleaseSetGithubReadTokenFd(process.env.RELEASE_SET_SNAPSHOT_READ_TOKEN_FD)
    const result = await observeReleaseSetProofSnapshot({ plan, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, selector: { mode: 'current', snapshot, receiptArtifacts }, observer: { runId: env('RELEASE_SET_SNAPSHOT_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_SNAPSHOT_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_SNAPSHOT_OBSERVER_WORKFLOW'), sourceCommit: env('RELEASE_SET_SNAPSHOT_OBSERVER_SOURCE') }, workDir: env('RELEASE_SET_SNAPSHOT_WORK_DIR'), request: githubCapabilityRequest(npmDefaultRequest, token), currentProducer: true })
    await writeFile(env('RELEASE_SET_SNAPSHOT_OBSERVATION_FILE'), canonicalJson(result.manifest) + '\n')
    console.log('release-set-snapshot-observation=' + sha256Hex(canonicalJson(result.manifest)))
  },

  async '--release-set-manifest-observe'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-manifest-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256'); requireEqual(releaseSetPlanDigest(plan), planSha256, 'Release-set manifest observer plan digest mismatch')
    const context = releaseSetExecutionContextFromEnv(); validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: 'release-set-bundle-' + plan.sourceCommit, bindingName: 'release-set-binding-' + env('RELEASE_SET_PREPARED_RUN_ID') + '-' + env('RELEASE_SET_PREPARED_RUN_ATTEMPT') }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const manifestBytes = await readFile(env('RELEASE_SET_MANIFEST_FILE')); const manifest = (() => { try { return JSON.parse(manifestBytes.toString('utf8')) } catch { fail('Release-set supplied manifest JSON is invalid') } })(); const validated = validateReleaseSetProofManifest(manifest, { plan, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 } })
    const token = await readReleaseSetGithubReadTokenFd(process.env.RELEASE_SET_MANIFEST_READ_TOKEN_FD)
    const result = await observeReleaseSetProofSnapshot({ plan, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, selector: { mode: 'current', snapshot: validated.snapshot, receiptArtifacts: validated.receiptArtifacts }, observer: undefined, workDir: env('RELEASE_SET_MANIFEST_WORK_DIR'), request: githubCapabilityRequest(npmDefaultRequest, token), currentProducer: false })
    requireEqual(Buffer.compare(manifestBytes, Buffer.from(`${canonicalJson(result.manifest)}\n`)), 0, 'Release-set supplied manifest differs from authenticated source lineage')
    await writeFile(env('RELEASE_SET_MANIFEST_OBSERVATION_FILE'), canonicalJson(result.manifest) + '\n')
    console.log('release-set-manifest-observation=' + sha256Hex(canonicalJson(result.manifest)))
  },

  async '--release-set-checkpoint-observe'(arguments_) {
    requireExactInternalMode(arguments_, '--release-set-checkpoint-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256'); requireEqual(releaseSetPlanDigest(plan), planSha256, 'Release-set checkpoint observer plan digest mismatch')
    const context = releaseSetExecutionContextFromEnv(); validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: 'release-set-bundle-' + plan.sourceCommit, bindingName: 'release-set-binding-' + env('RELEASE_SET_PREPARED_RUN_ID') + '-' + env('RELEASE_SET_PREPARED_RUN_ATTEMPT') }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const checkpoint = JSON.parse(await readFile(env('RELEASE_SET_CHECKPOINT_BINDING_FILE'), 'utf8')); const token = await readReleaseSetGithubReadTokenFd(process.env.RELEASE_SET_CHECKPOINT_READ_TOKEN_FD)
    const result = await observeReleaseSetProofSnapshot({ plan, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, selector: { mode: 'preserved-checkpoint', checkpoint }, observer: undefined, workDir: env('RELEASE_SET_CHECKPOINT_WORK_DIR'), request: githubCapabilityRequest(npmDefaultRequest, token), currentProducer: false })
    if (!Buffer.isBuffer(result.checkpointManifestBytes)) fail('Release-set checkpoint observer did not return authenticated manifest bytes')
    await writeFile(env('RELEASE_SET_CHECKPOINT_MANIFEST_OUTPUT_FILE'), result.checkpointManifestBytes)
    const receiptOutputDir = npmSafePath(env('RELEASE_SET_CHECKPOINT_RECEIPT_OUTPUT_DIR'), 'Release-set checkpoint receipt output directory')
    if ((await readdir(receiptOutputDir, { withFileTypes: true })).length !== 0) fail('Release-set checkpoint receipt output directory is not fresh')
    for (const [filename, bytes] of Object.entries(result.receiptBytes ?? {})) {
      if (!RELEASE_SET_RECEIPT_FILENAMES.includes(filename) || !Buffer.isBuffer(bytes)) fail('Release-set checkpoint authenticated receipt bytes are invalid')
      await writeFile(join(receiptOutputDir, filename), bytes, { flag: 'wx' })
    }
    await writeFile(env('RELEASE_SET_CHECKPOINT_OBSERVATION_FILE'), canonicalJson(result.manifest) + '\n')
    console.log('release-set-checkpoint-observation=' + sha256Hex(canonicalJson(result.manifest)))
  },

  async '--release-set-github-observe'(arguments_) {
    const outputFile = await npmInvalidateOutput(process.env.RELEASE_SET_GITHUB_OUTPUT_FILE, process.env.RELEASE_SET_GITHUB_WORK_DIR, 'GitHub observer output file', 'github-public-observation')
    requireExactInternalMode(arguments_, '--release-set-github-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256'); requireEqual(releaseSetPlanDigest(plan), planSha256, 'GitHub observer plan digest mismatch')
    const context = { repository: env('REPOSITORY'), repositoryId: env('REPOSITORY_ID'), eventName: env('EVENT_NAME'), eventRef: env('EVENT_REF'), eventSha: env('EVENT_SHA'), expectedCommit: env('EXPECTED_COMMIT'), checkoutHead: env('CHECKOUT_HEAD'), checkoutStatus: env('CHECKOUT_STATUS'), workflowRef: env('WORKFLOW_REF'), workflowSha: env('WORKFLOW_SHA') }
    validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: `release-set-bundle-${plan.sourceCommit}`, bindingName: `release-set-binding-${env('RELEASE_SET_PREPARED_RUN_ID')}-${env('RELEASE_SET_PREPARED_RUN_ATTEMPT')}` }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const descriptorFile = JSON.parse(await readFile(env('RELEASE_SET_GITHUB_DESCRIPTOR_FILE'), 'utf8')); const snapshot = descriptorFile.snapshot ?? (process.env.RELEASE_SET_GITHUB_SNAPSHOT_FILE === undefined ? undefined : JSON.parse(await readFile(process.env.RELEASE_SET_GITHUB_SNAPSHOT_FILE, 'utf8'))); const { snapshot: _snapshot, ...descriptor } = descriptorFile
    const boundDescriptor = await validateGitHubReleaseDescriptor({ plan, descriptor, artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR') })
    const observerSource = env('RELEASE_SET_GITHUB_OBSERVER_SOURCE'); requireEqual(observerSource, context.eventSha, 'GitHub observer source must bind to execution context')
    if (process.env.GITHUB_RUN_ID !== undefined) requireEqual(String(process.env.GITHUB_RUN_ID), String(process.env.RELEASE_SET_GITHUB_OBSERVER_RUN_ID), 'GitHub observer run ID is not the current execution')
    if (process.env.GITHUB_RUN_ATTEMPT !== undefined) requireEqual(String(process.env.GITHUB_RUN_ATTEMPT), String(process.env.RELEASE_SET_GITHUB_OBSERVER_ATTEMPT), 'GitHub observer attempt is not the current execution')
    const token = await readReleaseSetGithubReadTokenFd()
    const publicRead = process.env.RELEASE_SET_GITHUB_PUBLIC_READ_FILE === undefined ? undefined : JSON.parse(await readFile(process.env.RELEASE_SET_GITHUB_PUBLIC_READ_FILE, 'utf8'))
    const receipt = await observeGitHubRelease({ plan, descriptor: boundDescriptor.descriptor, planSha256, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, observer: { runId: env('RELEASE_SET_GITHUB_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_GITHUB_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_GITHUB_OBSERVER_WORKFLOW'), sourceCommit: observerSource }, workDir: env('RELEASE_SET_GITHUB_WORK_DIR'), outputFile, snapshot, publicRead }, { githubReadToken: token, anonymousRequest: githubAnonymousDefaultRequest })
    if (receipt.state !== 'matching-public' || receipt.complete !== true || receipt.publicRead?.anonymous !== true || receipt.publicRead?.complete !== true) fail('github-public-observation-incomplete')
    console.log(`github-public-observation=${sha256Hex(canonicalJson(receipt))}`)
  },
}
