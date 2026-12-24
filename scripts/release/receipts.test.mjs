import assert from 'node:assert/strict'
import test from 'node:test'

import { EXPECTED_REPOSITORY, EXPECTED_REPOSITORY_ID, RELEASE_SET_WORKFLOW } from './constants.mjs'
import { releaseSetPlanDigest } from './plan.mjs'
import { releaseSetValidateReceipt } from './receipts.mjs'
import { makeReleaseSet } from './test-support/release-set.mjs'

test('the receipt of the gem holds any version of a dependency, but has to name one', async t => {
  const { artifacts, plan, sourceCommit, version } = await makeReleaseSet(t)
  const planSha256 = releaseSetPlanDigest(plan)
  const preparation = { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256 }
  const gem = artifacts.find(artifact => artifact.kind === 'rubygems')
  const receipt = base64Version => {
    const proof = { exitCode: 0, base64Version, digestKeccakVersion: '0.0.7', nativeExtensionFiles: ['keccak.so'] }
    return {
      schemaVersion: 1, kind: 'rubygems-public-observation', state: 'observed', complete: true, repository: EXPECTED_REPOSITORY, repositoryId: EXPECTED_REPOSITORY_ID,
      planSha256, preparation, observer: { runId: '71', runAttempt: '1', workflowPath: RELEASE_SET_WORKFLOW, sourceCommit }, auth: { requested: false, uploadAttempted: false }, observedAt: '2026-12-23T00:00:00Z',
      version, metadata: {}, download: {}, archive: { filename: gem.filename, sha256: gem.sha256, members: gem.files }, consumers: { ruby31: proof, ruby34: proof },
    }
  }
  const validate = value => releaseSetValidateReceipt(value, 'rubygems-proof.json', { plan, preparation })
  validate(receipt('0.2.0'))
  validate(receipt('0.3.0'))
  for (const missing of [undefined, '', 'latest']) assert.throws(() => validate(receipt(missing)), /ruby31 consumer proof is incomplete/)
})
