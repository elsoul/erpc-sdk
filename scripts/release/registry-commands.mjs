// The commands of `release.yml` that observe a package on its registry.

import { readFile, writeFile } from 'node:fs/promises'

import { verifyReleaseSetPreparation } from './bundle.mjs'
import { canonicalJson, fail, requireEqual, sha256Hex } from './checks.mjs'
import { env, optionalReleaseSetEnv, requireExactInternalMode } from './command-input.mjs'
import { observeRustArtifact } from './crates-observer.mjs'
import { observeGoModule } from './go-observer.mjs'
import { observeNpmRelease } from './npm-observer.mjs'
import { npmInvalidateOutput } from './observer-runtime.mjs'
import { releaseSetPlanDigest, validateReleaseSetContext, validateReleaseSetPlan } from './plan.mjs'
import { observePyPIRelease } from './pypi-observer.mjs'
import { observeRubyGemsRelease } from './rubygems-observer.mjs'

export const registryCommands = {
  async '--release-set-npm-observe'(arguments_) {
    const outputFile = await npmInvalidateOutput(process.env.RELEASE_SET_NPM_OUTPUT_FILE, process.env.RELEASE_SET_NPM_WORK_DIR, 'npm observer output file')
    requireExactInternalMode(arguments_, '--release-set-npm-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256')
    requireEqual(releaseSetPlanDigest(plan), planSha256, 'npm observer plan digest mismatch')
    const context = {
      repository: env('REPOSITORY'), repositoryId: env('REPOSITORY_ID'), eventName: env('EVENT_NAME'), eventRef: env('EVENT_REF'),
      eventSha: env('EVENT_SHA'), expectedCommit: env('EXPECTED_COMMIT'), checkoutHead: env('CHECKOUT_HEAD'), checkoutStatus: env('CHECKOUT_STATUS'),
      workflowRef: env('WORKFLOW_REF'), workflowSha: env('WORKFLOW_SHA'),
    }
    validateReleaseSetContext(context, plan)
    const preparedExpected = {
      runId: env('RELEASE_SET_PREPARED_RUN_ID'),
      runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'),
      artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'),
      bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'),
      sourceCommit: plan.sourceCommit,
      bundleName: `release-set-bundle-${plan.sourceCommit}`,
      bindingName: `release-set-binding-${env('RELEASE_SET_PREPARED_RUN_ID')}-${env('RELEASE_SET_PREPARED_RUN_ATTEMPT')}`,
    }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({
      plan,
      context,
      run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')),
      artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')),
      bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')),
      binding,
      bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'),
      bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'),
      artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'),
      bindingDirectory: env('RELEASE_SET_BINDING_DIR'),
      expected: preparedExpected,
    })
    const observerSource = env('RELEASE_SET_NPM_OBSERVER_SOURCE')
    requireEqual(observerSource, context.eventSha, 'npm observer source must bind to execution context')
    const publisher = JSON.parse(await readFile(env('RELEASE_SET_NPM_PUBLISHER_FILE'), 'utf8'))
    const receipt = await observeNpmRelease({
      descriptor: plan.artifacts.find(artifact => artifact.kind === 'npm'),
      planSha256,
      preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 },
      publisher,
      observer: { runId: env('RELEASE_SET_NPM_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_NPM_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_NPM_OBSERVER_WORKFLOW'), sourceCommit: observerSource },
      workDir: env('RELEASE_SET_NPM_WORK_DIR'), outputFile,
      toolPaths: { node: env('RELEASE_SET_NPM_NODE'), npmCli: env('RELEASE_SET_NPM_CLI'), python: env('RELEASE_SET_NPM_PYTHON') },
    })
    console.log(`npm-public-observation=${sha256Hex(canonicalJson(receipt))}`)
  },

  async '--release-set-pypi-observe'(arguments_) {
    const outputFile = await npmInvalidateOutput(process.env.RELEASE_SET_PYPI_OUTPUT_FILE, process.env.RELEASE_SET_PYPI_WORK_DIR, 'PyPI observer output file', 'pypi-public-observation')
    requireExactInternalMode(arguments_, '--release-set-pypi-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256'); requireEqual(releaseSetPlanDigest(plan), planSha256, 'PyPI observer plan digest mismatch')
    const context = { repository: env('REPOSITORY'), repositoryId: env('REPOSITORY_ID'), eventName: env('EVENT_NAME'), eventRef: env('EVENT_REF'), eventSha: env('EVENT_SHA'), expectedCommit: env('EXPECTED_COMMIT'), checkoutHead: env('CHECKOUT_HEAD'), checkoutStatus: env('CHECKOUT_STATUS'), workflowRef: env('WORKFLOW_REF'), workflowSha: env('WORKFLOW_SHA') }
    validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: `release-set-bundle-${plan.sourceCommit}`, bindingName: `release-set-binding-${env('RELEASE_SET_PREPARED_RUN_ID')}-${env('RELEASE_SET_PREPARED_RUN_ATTEMPT')}` }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const observerSource = env('RELEASE_SET_PYPI_OBSERVER_SOURCE'); requireEqual(observerSource, context.eventSha, 'PyPI observer source must bind to execution context')
    const publishers = JSON.parse(await readFile(env('RELEASE_SET_PYPI_PUBLISHERS_FILE'), 'utf8'))
    const receipt = await observePyPIRelease({ descriptors: { 'pypi-wheel': plan.artifacts.find(artifact => artifact.kind === 'pypi-wheel'), 'pypi-sdist': plan.artifacts.find(artifact => artifact.kind === 'pypi-sdist') }, planSha256, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, publishers, observer: { runId: env('RELEASE_SET_PYPI_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_PYPI_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_PYPI_OBSERVER_WORKFLOW'), sourceCommit: observerSource }, workDir: env('RELEASE_SET_PYPI_WORK_DIR'), outputFile, toolPaths: { python: env('RELEASE_SET_PYPI_PYTHON') }, waitForAllFiles: optionalReleaseSetEnv('RELEASE_SET_PYPI_PREFLIGHT_ONLY') !== 'true' })
    if (receipt.state === 'partial' && optionalReleaseSetEnv('RELEASE_SET_PYPI_PREFLIGHT_ONLY') === 'true') {
      await writeFile(outputFile, `${canonicalJson(receipt)}\n`)
      console.log(`pypi-public-observation-partial=${sha256Hex(canonicalJson(receipt))}`)
      return
    }
    if (receipt.state !== 'observed' || receipt.complete !== true) fail('pypi-public-observation-incomplete')
    console.log(`pypi-public-observation=${sha256Hex(canonicalJson(receipt))}`)
  },

  async '--release-set-rubygems-observe'(arguments_) {
    const outputFile = await npmInvalidateOutput(process.env.RELEASE_SET_RUBYGEMS_OUTPUT_FILE, process.env.RELEASE_SET_RUBYGEMS_WORK_DIR, 'RubyGems observer output file', 'rubygems-public-observation')
    requireExactInternalMode(arguments_, '--release-set-rubygems-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256')
    requireEqual(releaseSetPlanDigest(plan), planSha256, 'RubyGems observer plan digest mismatch')
    const context = { repository: env('REPOSITORY'), repositoryId: env('REPOSITORY_ID'), eventName: env('EVENT_NAME'), eventRef: env('EVENT_REF'), eventSha: env('EVENT_SHA'), expectedCommit: env('EXPECTED_COMMIT'), checkoutHead: env('CHECKOUT_HEAD'), checkoutStatus: env('CHECKOUT_STATUS'), workflowRef: env('WORKFLOW_REF'), workflowSha: env('WORKFLOW_SHA') }
    validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: `release-set-bundle-${plan.sourceCommit}`, bindingName: `release-set-binding-${env('RELEASE_SET_PREPARED_RUN_ID')}-${env('RELEASE_SET_PREPARED_RUN_ATTEMPT')}` }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const observerSource = env('RELEASE_SET_RUBYGEMS_OBSERVER_SOURCE')
    requireEqual(observerSource, context.eventSha, 'RubyGems observer source must bind to execution context')
    const receipt = await observeRubyGemsRelease({ descriptor: plan.artifacts.find(artifact => artifact.kind === 'rubygems'), planSha256, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, observer: { runId: env('RELEASE_SET_RUBYGEMS_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_RUBYGEMS_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_RUBYGEMS_OBSERVER_WORKFLOW'), sourceCommit: observerSource }, workDir: env('RELEASE_SET_RUBYGEMS_WORK_DIR'), outputFile, toolPaths: { ruby31: env('RELEASE_SET_RUBYGEMS_RUBY31'), ruby34: env('RELEASE_SET_RUBYGEMS_RUBY34') } })
    console.log(`rubygems-public-observation=${sha256Hex(canonicalJson(receipt))}`)
  },

  async '--release-set-rust-observe'(arguments_) {
    const outputFile = await npmInvalidateOutput(process.env.RELEASE_SET_RUST_OUTPUT_FILE, process.env.RELEASE_SET_RUST_WORK_DIR, 'Rust observer output file', 'rust-artifact-observation')
    requireExactInternalMode(arguments_, '--release-set-rust-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256')
    requireEqual(releaseSetPlanDigest(plan), planSha256, 'Rust observer plan digest mismatch')
    const context = { repository: env('REPOSITORY'), repositoryId: env('REPOSITORY_ID'), eventName: env('EVENT_NAME'), eventRef: env('EVENT_REF'), eventSha: env('EVENT_SHA'), expectedCommit: env('EXPECTED_COMMIT'), checkoutHead: env('CHECKOUT_HEAD'), checkoutStatus: env('CHECKOUT_STATUS'), workflowRef: env('WORKFLOW_REF'), workflowSha: env('WORKFLOW_SHA') }
    validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: `release-set-bundle-${plan.sourceCommit}`, bindingName: `release-set-binding-${env('RELEASE_SET_PREPARED_RUN_ID')}-${env('RELEASE_SET_PREPARED_RUN_ATTEMPT')}` }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const observerSource = env('RELEASE_SET_RUST_OBSERVER_SOURCE')
    requireEqual(observerSource, context.eventSha, 'Rust observer source must bind to execution context')
    const receipt = await observeRustArtifact({ descriptor: plan.rust, planSha256, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, observer: { runId: env('RELEASE_SET_RUST_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_RUST_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_RUST_OBSERVER_WORKFLOW'), sourceCommit: observerSource }, workDir: env('RELEASE_SET_RUST_WORK_DIR'), outputFile })
    if (receipt.state !== 'observed' || receipt.complete !== true) fail('rust-public-observation-incomplete')
    console.log(`rust-public-observation=${sha256Hex(canonicalJson(receipt))}`)
  },

  async '--release-set-go-observe'(arguments_) {
    const outputFile = await npmInvalidateOutput(process.env.RELEASE_SET_GO_OUTPUT_FILE, process.env.RELEASE_SET_GO_WORK_DIR, 'Go observer output file', 'go-public-observation')
    requireExactInternalMode(arguments_, '--release-set-go-observe')
    const plan = validateReleaseSetPlan(JSON.parse(await readFile(env('RELEASE_SET_PLAN_FILE'), 'utf8')))
    const planSha256 = env('RELEASE_SET_PLAN_SHA256'); requireEqual(releaseSetPlanDigest(plan), planSha256, 'Go observer plan digest mismatch')
    const context = { repository: env('REPOSITORY'), repositoryId: env('REPOSITORY_ID'), eventName: env('EVENT_NAME'), eventRef: env('EVENT_REF'), eventSha: env('EVENT_SHA'), expectedCommit: env('EXPECTED_COMMIT'), checkoutHead: env('CHECKOUT_HEAD'), checkoutStatus: env('CHECKOUT_STATUS'), workflowRef: env('WORKFLOW_REF'), workflowSha: env('WORKFLOW_SHA') }
    validateReleaseSetContext(context, plan)
    const preparedExpected = { runId: env('RELEASE_SET_PREPARED_RUN_ID'), runAttempt: env('RELEASE_SET_PREPARED_RUN_ATTEMPT'), artifactId: env('RELEASE_SET_PREPARED_ARTIFACT_ID'), bindingArtifactId: env('RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID'), sourceCommit: plan.sourceCommit, bundleName: `release-set-bundle-${plan.sourceCommit}`, bindingName: `release-set-binding-${env('RELEASE_SET_PREPARED_RUN_ID')}-${env('RELEASE_SET_PREPARED_RUN_ATTEMPT')}` }
    const binding = JSON.parse(await readFile(env('RELEASE_SET_BINDING_FILE'), 'utf8'))
    const preparation = await verifyReleaseSetPreparation({ plan, context, run: JSON.parse(await readFile(env('RELEASE_SET_RUN_FILE'), 'utf8')), artifact: JSON.parse(await readFile(env('RELEASE_SET_ARTIFACT_METADATA_FILE'), 'utf8')), bindingArtifact: JSON.parse(await readFile(env('RELEASE_SET_BINDING_METADATA_FILE'), 'utf8')), binding, bundleZip: env('RELEASE_SET_BUNDLE_ZIP_FILE'), bindingZip: env('RELEASE_SET_BINDING_ZIP_FILE'), artifactDirectory: env('RELEASE_SET_ARTIFACT_DIR'), bindingDirectory: env('RELEASE_SET_BINDING_DIR'), expected: preparedExpected })
    const observerSource = env('RELEASE_SET_GO_OBSERVER_SOURCE'); requireEqual(observerSource, context.eventSha, 'Go observer source must bind to execution context')
    const receipt = await observeGoModule({ descriptor: plan.go, planSha256, preparation: { sourceCommit: preparation.context.sourceCommit, runId: binding.runId, runAttempt: binding.runAttempt, artifactId: binding.artifactId, bindingArtifactId: preparation.metadata.bindingArtifactId, planSha256: binding.planSha256 }, observer: { runId: env('RELEASE_SET_GO_OBSERVER_RUN_ID'), runAttempt: env('RELEASE_SET_GO_OBSERVER_ATTEMPT'), workflowPath: env('RELEASE_SET_GO_OBSERVER_WORKFLOW'), sourceCommit: observerSource }, workDir: env('RELEASE_SET_GO_WORK_DIR'), outputFile, toolPaths: { go: env('RELEASE_SET_GO_GO'), git: env('RELEASE_SET_GO_GIT'), python3: env('RELEASE_SET_GO_PYTHON') } })
    if (receipt.state !== 'observed' || receipt.complete !== true) fail('go-public-observation-incomplete')
    console.log(`go-public-observation=${sha256Hex(canonicalJson(receipt))}`)
  },
}
