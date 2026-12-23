import assert from 'node:assert/strict'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { RELEASE_SET_ARTIFACT_KINDS, RELEASE_SET_NON_RUST_LICENSE_PROFILE } from './constants.mjs'
import { releaseSetPlanDigest } from './plan.mjs'
import { makeReleaseSet } from './test-support/release-set.mjs'
import { execFileAsync, root, runVerifierCli } from './test-support/verifier.mjs'

test('--release-set-prepare completes a plan from the built files and refuses a digest nobody reviewed', async t => {
  const { bundle, directory, gemRoot, npmRoot, plan, planFile, sourceCommit, version } = await makeReleaseSet(t)
  const prepareEvidenceFile = join(directory, 'prepare-evidence.json')
  const prepareEnv = { RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_ARTIFACT_DIR: bundle, RELEASE_SET_GO_ROOT: join(directory, 'go-fixture'), RELEASE_SET_PREPARED_EVIDENCE_FILE: prepareEvidenceFile, REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: sourceCommit, EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit }
  await mkdir(prepareEnv.RELEASE_SET_GO_ROOT, { recursive: true })
  const goLicenseTexts = { license: await readFile(join(root.pathname, 'packages/go/LICENSE')), apache: await readFile(join(root.pathname, 'packages/go/LICENSES/Apache-2.0.txt')), bsd: await readFile(join(root.pathname, 'packages/go/LICENSES/BSD-3-Clause-Google-Protobuf.txt')), notice: await readFile(join(root.pathname, 'packages/go/THIRD_PARTY_NOTICES.md')), goMod: await readFile(join(root.pathname, 'packages/go/go.mod')) }
  for (const file of ['go.mod', 'LICENSE', 'LICENSES/Apache-2.0.txt', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'THIRD_PARTY_NOTICES.md']) {
    const target = join(prepareEnv.RELEASE_SET_GO_ROOT, file); await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, file === 'go.mod' ? goLicenseTexts.goMod : file.includes('LICENSES/Apache') ? goLicenseTexts.apache : file.includes('BSD') ? goLicenseTexts.bsd : file.includes('THIRD') ? goLicenseTexts.notice : goLicenseTexts.license)
  }
  await runVerifierCli(['--release-set-prepare'], prepareEnv)
  assert.equal(JSON.parse(await readFile(prepareEvidenceFile, 'utf8')).prepared, true)

  const templateBundle = join(directory, 'template-bundle')
  await mkdir(templateBundle)
  for (const filename of plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file))) await cp(join(bundle, filename), join(templateBundle, filename))
  const template = structuredClone(plan)
  template.artifacts = template.artifacts.map(artifact => ({ ...artifact, sha256: 'a'.repeat(64), files: ['unmeasured-placeholder'] }))
  template.go.inventory = { files: [{ path: 'LICENSE', sha256: 'a'.repeat(64) }, { path: 'go.mod', sha256: 'b'.repeat(64) }], inventorySha256: 'c'.repeat(64) }
  const templateFile = join(directory, 'plan-template.json')
  await writeFile(templateFile, `${JSON.stringify(template)}\n`)
  const ciRun = { id: 701, run_attempt: 2, workflow_id: 77, path: '.github/workflows/ci.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, head_sha: sourceCommit, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-10-22T00:02:00Z' }
  const ciEvidence = { workflow: { id: 77, path: '.github/workflows/ci.yml', url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/workflows/77' }, runs: { total_count: 1, workflow_runs: [ciRun] }, selection: { id: 701, runAttempt: 2, workflowId: 77, sourceCommit, event: 'push', headBranch: 'main' }, recheck: { id: 701, run_attempt: 2, head_sha: sourceCommit, head_branch: 'main', status: 'completed', conclusion: 'success' }, jobs: { total_count: 1, jobs: [{ id: 702, name: 'required-ci', status: 'completed', conclusion: 'success', run_id: 701, run_attempt: 2, head_sha: sourceCommit, repository_id: 1429568627 }] } }
  const ciEvidenceFile = join(directory, 'ci-evidence.json')
  await writeFile(ciEvidenceFile, `${JSON.stringify(ciEvidence)}\n`)
  const templatePlanFile = join(templateBundle, 'release-set-plan.json')
  const templateEvidenceFile = join(directory, 'template-prepared.json')
  const templateEnv = { ...prepareEnv, RELEASE_SET_PLAN_FILE: templatePlanFile, RELEASE_SET_PLAN_TEMPLATE_FILE: templateFile, RELEASE_SET_ARTIFACT_DIR: templateBundle, RELEASE_SET_CI_EVIDENCE_FILE: ciEvidenceFile, RELEASE_SET_PLAN_SHA256: undefined, RELEASE_SET_PREPARED_EVIDENCE_FILE: templateEvidenceFile }
  delete templateEnv.RELEASE_SET_PLAN_SHA256
  await runVerifierCli(['--release-set-prepare'], templateEnv)
  const measuredTemplatePlan = JSON.parse(await readFile(templatePlanFile, 'utf8'))
  assert.equal(JSON.parse(await readFile(templateEvidenceFile, 'utf8')).prepared, true)
  assert.equal(measuredTemplatePlan.ciProof.runId, '701')

  const publishedRust = { sourceCommit: 'd'.repeat(40), sha256: 'e'.repeat(64) }
  const secondVersion = '0.12.0'
  const secondBundle = join(directory, 'template-bundle-0.12')
  await mkdir(secondBundle)
  const secondNames = {
    npm: `elsoul-erpc-sdk-${secondVersion}.tgz`,
    'pypi-wheel': `erpc_sdk-${secondVersion}-py3-none-any.whl`,
    'pypi-sdist': `erpc_sdk-${secondVersion}.tar.gz`,
    rubygems: `erpc-sdk-${secondVersion}.gem`,
  }
  const secondNpmRoot = join(directory, 'npm-root-0.12')
  await cp(npmRoot, secondNpmRoot, { recursive: true })
  await writeFile(join(secondNpmRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version: secondVersion, license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
  await execFileAsync('tar', ['-czf', join(secondBundle, secondNames.npm), '-C', secondNpmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  await execFileAsync('python3', ['-c', 'import sys,zipfile; wheel,version,license,apache,bsd,notice=sys.argv[1:]; root=f"erpc_sdk-{version}.dist-info"; z=zipfile.ZipFile(wheel,"w"); z.writestr("erpc_sdk/__init__.py", f"__version__ = \\"{version}\\"\\n"); z.writestr(f"{root}/METADATA", f"Metadata-Version: 2.4\\nName: erpc-sdk\\nVersion: {version}\\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\\nLicense-File: LICENSE\\nLicense-File: LICENSES/Apache-2.0.txt\\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\\nLicense-File: THIRD_PARTY_NOTICES.md\\n"); z.write(license, f"{root}/LICENSE"); z.write(apache, f"{root}/LICENSES/Apache-2.0.txt"); z.write(bsd, f"{root}/LICENSES/BSD-3-Clause-Google-Protobuf.txt"); z.write(notice, f"{root}/THIRD_PARTY_NOTICES.md"); z.close()', join(secondBundle, secondNames['pypi-wheel']), secondVersion, join(root.pathname, 'packages/python/LICENSE'), join(root.pathname, 'packages/python/LICENSES/Apache-2.0.txt'), join(root.pathname, 'packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt'), join(root.pathname, 'packages/python/THIRD_PARTY_NOTICES.md')])
  const secondSdistRoot = join(directory, 'sdist-root-0.12', `erpc_sdk-${secondVersion}`)
  await mkdir(secondSdistRoot, { recursive: true })
  await writeFile(join(secondSdistRoot, 'PKG-INFO'), `Metadata-Version: 2.4\nName: erpc-sdk\nVersion: ${secondVersion}\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\nLicense-File: LICENSE\nLicense-File: LICENSES/Apache-2.0.txt\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\nLicense-File: THIRD_PARTY_NOTICES.md\n`)
  await cp(new URL('../../packages/python/LICENSE', import.meta.url), join(secondSdistRoot, 'LICENSE'))
  await mkdir(join(secondSdistRoot, 'LICENSES'), { recursive: true })
  await cp(new URL('../../packages/python/LICENSES/Apache-2.0.txt', import.meta.url), join(secondSdistRoot, 'LICENSES/Apache-2.0.txt'))
  await cp(new URL('../../packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(secondSdistRoot, 'LICENSES/BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../../packages/python/THIRD_PARTY_NOTICES.md', import.meta.url), join(secondSdistRoot, 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(secondSdistRoot, 'erpc_sdk.py'), `__version__ = "${secondVersion}"\n`)
  await execFileAsync('tar', ['-czf', join(secondBundle, secondNames['pypi-sdist']), '-C', join(directory, 'sdist-root-0.12'), `erpc_sdk-${secondVersion}`], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const secondGemRoot = join(directory, 'gem-root-0.12')
  await cp(gemRoot, secondGemRoot, { recursive: true })
  await rm(join(secondGemRoot, `erpc-sdk-${version}.gem`), { force: true })
  await writeFile(join(secondGemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "0.12.0"; end\n')
  const secondGemspec = (await readFile(join(secondGemRoot, 'erpc-sdk.gemspec'), 'utf8')).replaceAll(version, secondVersion)
  await writeFile(join(secondGemRoot, 'erpc-sdk.gemspec'), secondGemspec)
  await execFileAsync('gem', ['build', 'erpc-sdk.gemspec'], { cwd: secondGemRoot })
  await cp(join(secondGemRoot, secondNames.rubygems), join(secondBundle, secondNames.rubygems))
  const template2 = structuredClone(template)
  template2.versions = { nonRustVersion: secondVersion, rustVersion: '0.11.0' }
  template2.artifacts = RELEASE_SET_ARTIFACT_KINDS.map(kind => ({ ...template.artifacts.find(artifact => artifact.kind === kind), kind, filename: secondNames[kind], version: secondVersion, name: kind === 'npm' ? '@elsoul/erpc-sdk' : 'erpc-sdk', sha256: 'a'.repeat(64), files: ['unmeasured-placeholder'] }))
  template2.go = { ...template.go, version: `v${secondVersion}`, tag: `packages/go/v${secondVersion}`, sourceCommit, inventory: template.go.inventory }
  template2.rust = { mode: 'reuse', version: '0.11.0', ...publishedRust, reuse: { registry: 'crates.io', downloadUrl: `https://crates.io/api/v1/crates/erpc-sdk/0.11.0/download`, ...publishedRust, sizeInBytes: 1, yanked: false } }
  template2.licenseProfile = { nonRust: RELEASE_SET_NON_RUST_LICENSE_PROFILE, rust: 'MIT AND Apache-2.0' }
  template2.tags = { release: `non-rust-v${secondVersion}`, go: `packages/go/v${secondVersion}`, commit: sourceCommit }
  template2.githubRelease = { title: `SDK release set: non-Rust ${secondVersion} / Rust 0.11.0`, tag: `non-rust-v${secondVersion}`, body: template.githubRelease.body, bodySha256: template.githubRelease.bodySha256, latest: true }
  template2.approval.publicAssets = template.approval.publicAssets.filter(asset => asset.role !== 'rust-crate').map(asset => RELEASE_SET_ARTIFACT_KINDS.includes(asset.role) ? { ...asset, filename: secondNames[asset.role] } : asset)
  template2.approval.bundleFiles = [...RELEASE_SET_ARTIFACT_KINDS.map(kind => secondNames[kind]), 'release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt']
  const template2File = join(directory, 'plan-template-0.12.json')
  await writeFile(template2File, `${JSON.stringify(template2)}\n`)
  const template2PlanFile = join(secondBundle, 'release-set-plan.json')
  const template2EvidenceFile = join(directory, 'template-0.12-prepared.json')
  const template2Env = { ...prepareEnv, RELEASE_SET_PLAN_FILE: template2PlanFile, RELEASE_SET_PLAN_TEMPLATE_FILE: template2File, RELEASE_SET_ARTIFACT_DIR: secondBundle, RELEASE_SET_CI_EVIDENCE_FILE: ciEvidenceFile, RELEASE_SET_PREPARED_EVIDENCE_FILE: template2EvidenceFile }
  delete template2Env.RELEASE_SET_PLAN_SHA256
  await runVerifierCli(['--release-set-prepare'], template2Env)
  const measuredTemplate2Plan = JSON.parse(await readFile(template2PlanFile, 'utf8'))
  assert.equal(measuredTemplate2Plan.versions.nonRustVersion, secondVersion)
  assert.equal(measuredTemplate2Plan.rust.reuse.sourceCommit, publishedRust.sourceCommit)
  const wrongDigestBundle = join(directory, 'wrong-digest-template-bundle')
  await mkdir(wrongDigestBundle)
  for (const filename of plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file))) await cp(join(bundle, filename), join(wrongDigestBundle, filename))
  const wrongTemplateFile = join(directory, 'wrong-digest-template.json')
  await writeFile(wrongTemplateFile, `${JSON.stringify(template)}\n`)
  await assert.rejects(runVerifierCli(['--release-set-prepare'], { ...templateEnv, RELEASE_SET_PLAN_FILE: join(wrongDigestBundle, 'release-set-plan.json'), RELEASE_SET_PLAN_TEMPLATE_FILE: wrongTemplateFile, RELEASE_SET_ARTIFACT_DIR: wrongDigestBundle, RELEASE_SET_PLAN_SHA256: '0'.repeat(64) }), /reviewed plan digest mismatch/)
  assert.deepEqual((await readdir(wrongDigestBundle)).sort(), plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file)).sort())
  await assert.rejects(runVerifierCli(['--release-set-prepare'], { ...prepareEnv, RELEASE_SET_PLAN_SHA256: '0'.repeat(64) }), /reviewed plan digest mismatch/)
})
