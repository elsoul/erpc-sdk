import assert from 'node:assert/strict'
import test from 'node:test'

import { validateReleaseSetContext, validateReleaseSetPlan } from './plan.mjs'
import { makeReleaseSet } from './test-support/release-set.mjs'

test('a release set plan can reuse a public crate, and refuses another toolchain, environment, licence or commit', async t => {
  const { plan, sourceCommit, validContext, version } = await makeReleaseSet(t)
  assert.throws(
    () => validateReleaseSetPlan({ ...plan, toolchain: { ...plan.toolchain, go: '1.22' } }),
    /go toolchain mismatch/,
  )
  const publishedRust = { sourceCommit: 'd'.repeat(40), sha256: 'e'.repeat(64) }
  const reusePlan = structuredClone(plan)
  reusePlan.rust = { mode: 'reuse', version, ...publishedRust, reuse: { registry: 'crates.io', downloadUrl: `https://crates.io/api/v1/crates/erpc-sdk/${version}/download`, ...publishedRust, yanked: false } }
  reusePlan.approval.publicAssets = reusePlan.approval.publicAssets.filter(asset => asset.role !== 'rust-crate')
  reusePlan.approval.bundleFiles = reusePlan.approval.bundleFiles.filter(file => file !== `erpc-sdk-${version}.crate`)
  assert.equal(validateReleaseSetPlan(reusePlan).rust.reuse.sourceCommit, publishedRust.sourceCommit)
  assert.throws(() => validateReleaseSetPlan({ ...reusePlan, rust: { ...reusePlan.rust, sourceCommit: 'not-a-source-sha' } }), /source commit/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, approval: { ...plan.approval, environments: {} } }), /environment/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, approval: { ...plan.approval, environments: { npm: 'unprotected-new', pypi: 'wrong', rubygems: 'wrong', cratesIo: 'wrong' } } }), /environment mismatch/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, rust: { ...plan.rust, reuse: { registry: 'crates.io' } } }), /cannot include a reuse/)
  assert.throws(() => validateReleaseSetPlan({ ...plan, rust: { ...plan.rust, prepared: { ...plan.rust.prepared, licenseProfile: 'different arbitrary license' } } }), /approved named profile/)
  assert.equal(validateReleaseSetContext(validContext, plan).sourceCommit, sourceCommit)
  assert.throws(() => validateReleaseSetContext({ ...validContext, eventSha: 'd'.repeat(40) }, plan), /event SHA mismatch/)
})
