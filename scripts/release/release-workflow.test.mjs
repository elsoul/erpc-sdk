import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { execFileAsync, RELEASE_USER_AGENT, root, sha } from './test-support/verifier.mjs'
import { extractWorkflowHeredoc, extractWorkflowRunBlock } from './test-support/workflow-steps.mjs'

test('schema2 release-set workflow is manual, pinned, and checks its inputs before it builds', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
  assert.match(workflow, /release_set_mode/)
  assert.match(workflow, /release_set_plan_json/)
  assert.match(workflow, /release_set_plan_template_json/)
  assert.match(workflow, /- finalize/)
  assert.match(workflow, /--release-set-prepare/)
  assert.match(workflow, /--release-set-ci-select/)
  assert.match(workflow, /--release-set-ci-proof/)
  assert.match(workflow, /--release-set-prepare-guard/)
  assert.match(workflow, /bundle install --jobs 4 --retry 3 && bundle exec rake/)
  assert.match(workflow, /RELEASE_SET_PLAN_SHA256: \$\{\{ inputs\.release_set_plan_sha256 \}\}/)
  const prepareStart = workflow.indexOf('  release-set-prepare:')
  const materializeStart = workflow.indexOf('- name: Materialize schema2 JSON inputs before guards', prepareStart)
  const buildStart = workflow.indexOf('- name: Build measured package archives', prepareStart)
  const guardStart = workflow.indexOf('--release-set-prepare-guard', prepareStart)
  assert.ok(prepareStart >= 0 && materializeStart > prepareStart && guardStart > materializeStart && buildStart > guardStart)
  const materializeBlock = extractWorkflowRunBlock(workflow, 'Materialize schema2 JSON inputs before guards')
  assert.match(materializeBlock, /JSON\.parse\(raw\)/)
  assert.match(materializeBlock, /RELEASE_SET_PLAN_TEMPLATE_FILE/)
  assert.match(materializeBlock, /RELEASE_SET_PLAN_FILE/)
  assert.doesNotMatch(materializeBlock, /\$\{\{\s*inputs\.release_set_plan_(?:template_)?file\s*\}\}/)
  assert.match(workflow, /plan_sha256=%s\\n.*RELEASE_SET_PLAN_DIGEST_OUTPUT.*GITHUB_OUTPUT/s)
  assert.match(workflow, /release-set-proof-receipts-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  for (const match of workflow.matchAll(/uses:\s+[^@\s]+@([^\s]+)/g)) assert.match(match[1], /^[0-9a-f]{40}$/)
})

test('schema2 CP2 publish consumes the authenticated bundle and observes every protected registry', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
  const publishStart = workflow.indexOf('  release-set-publish:')
  const observeStart = workflow.indexOf('  release-set-observe:', publishStart)
  const publishBlock = workflow.slice(publishStart, observeStart)
  assert.match(publishBlock, /RELEASE_SET_PLAN_FILE: \$\{\{ runner\.temp \}\}\/release-set-bundle\/release-set-plan\.json/)
  assert.match(publishBlock, /--release-set-verify/)
  assert.match(publishBlock, /--release-set-preflight/)
  assert.match(publishBlock, /Prove every matching target before protected publisher fanout/)
  assert.match(publishBlock, /--release-set-npm-observe/)
  assert.match(publishBlock, /--release-set-pypi-observe/)
  assert.match(publishBlock, /--release-set-rubygems-observe/)
  assert.match(publishBlock, /release-set-verified-preparation-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.doesNotMatch(publishBlock, /inputs\.release_set_plan_file/)
  for (const [job, observer] of [['release-set-publish-npm', '--release-set-npm-observe'], ['release-set-publish-pypi', '--release-set-pypi-observe'], ['release-set-publish-rubygems', '--release-set-rubygems-observe']]) {
    const start = workflow.indexOf(`  ${job}:`)
    const end = workflow.indexOf('\n  release-set-', start + 3)
    const block = workflow.slice(start, end === -1 ? workflow.length : end)
    assert.match(block, new RegExp(observer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    assert.match(block, /continue-on-error: true/)
    assert.match(block, /if: always\(\)/)
    assert.match(block, /release-set-(?:npm|pypi|rubygems)-proof-/)
    assert.match(block, /release-set-(?:npm|pypi|rubygems)-publication-/)
    assert.match(block, /path: \$\{\{ runner\.temp \}\}\/release-set-(?:npm|pypi|rubygems)-receipt\/(?:npm|pypi|rubygems)-proof\.json/)
    assert.doesNotMatch(block, /release-set-proof-(?:npm|pypi|rubygems)-/)
    assert.doesNotMatch(block, /inputs\.release_set_plan_file/)
  }
  const autoStart = workflow.indexOf('  release-set-finalize-auto:')
  const autoEnd = workflow.indexOf('\n  release-set-observe:', autoStart)
  assert.ok(autoStart >= 0 && autoEnd > autoStart)
  const autoBlock = workflow.slice(autoStart, autoEnd)
  assert.match(autoBlock, /needs:[\s\S]*release-set-publish-npm[\s\S]*release-set-publish-pypi[\s\S]*release-set-publish-rubygems/)
  assert.match(autoBlock, /--release-set-rust-observe/)
  assert.match(autoBlock, /--release-set-go-observe/)
  assert.match(autoBlock, /--release-set-receipts-observe/)
  assert.match(autoBlock, /--release-set-snapshot-observe/)
  assert.match(autoBlock, /--release-set-assemble/)
  assert.match(autoBlock, /release-set-proof-manifest-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/)
  assert.match(autoBlock, /--release-set-github-observe/)
  assert.match(autoBlock, /--request POST[\s\S]*releases\/\$release_id\/assets/)
  assert.match(autoBlock, /gh api --method PATCH/)
  assert.match(autoBlock, /draft: false/)
  assert.match(autoBlock, /uploads\.github\.com/)
  assert.doesNotMatch(autoBlock, /--request POST "\$api\/releases\/\$release_id\/assets/)
  assert.doesNotMatch(autoBlock, /prepared:\s*false/)
  assert.match(autoBlock, /actions\/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131/)
  assert.doesNotMatch(autoBlock, /actions\/download-artifact@018cc2cf5baa6db3ef3c5f8a56943fffe632ef53/)
  const reconcileBlock = extractWorkflowRunBlock(workflow, 'Reconcile draft, verify every existing asset, and publish once')
  assert.match(reconcileBlock, /RELEASE_SET_CHECKPOINT_MANIFEST_OUTPUT_FILE=/)
  assert.match(reconcileBlock, /historical-manifest-work/)
  assert.match(reconcileBlock, /historical-checkpoint-work/)
  assert.match(reconcileBlock, /RELEASE_SET_CHECKPOINT_RECEIPT_OUTPUT_DIR=/)
  assert.match(reconcileBlock, /authenticated checkpoint/)
  assert.doesNotMatch(reconcileBlock, /unzip[^\n]*checkpoint_zip/)
  const commands = await readFile(new URL('./github-commands.mjs', import.meta.url), 'utf8')
  assert.match(commands, /checkpointManifestBytes/)
  assert.match(await readFile(new URL('./github-release.mjs', import.meta.url), 'utf8'), /const githubApplyReleaseSetDynamicHashes =/)
  assert.match(commands, /supplied manifest differs from authenticated source lineage/)
})

test('CP2 extracted production steps execute receipt branches and reject unsafe preparation members', async t => {
  const workflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-cp2-step-harness-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const stepNames = [
    'Preflight all release-set registries before protected publisher fanout',
    'Prove every matching target before protected publisher fanout',
    'Build authenticated protected-publisher handoff',
    'Recheck exact npm target and local upload bytes',
    'Build original npm publisher context',
    'Authenticate original npm publisher run context',
    'Observe npm public bytes, provenance, and consumers',
    'Record npm publication outcome',
    'Clean npm credential workspace',
    'Recheck PyPI files and stage only verified missing bytes',
    'Build original per-file PyPI publisher contexts',
    'Authenticate original PyPI publisher run contexts',
    'Verify existing PyPI files before missing-file authentication',
    'Observe PyPI files, attestations, and consumers',
    'Record PyPI publication outcome',
    'Clean PyPI credential and staging workspace',
    'Recheck exact RubyGems target and local upload bytes',
    'Clean RubyGems credentials before observer consumers',
    'Observe RubyGems bytes and isolated Ruby consumers',
    'Record RubyGems publication outcome and cleanup status',
    'Verify preparation and materialize receipt workspace',
    'Authenticate original package receipt ZIPs before tag effects',
    'Observe exact immutable Rust reuse',
    'Preflight and create only exact release and Go refs',
    'Observe public Go proxy and direct module bytes',
    'Bind all actual receipt and snapshot artifact IDs',
    'Authenticate current snapshot and receipt ZIPs before draft creation',
    'Build authenticated canonical manifest before draft creation',
    'Build exact Release asset descriptor from prepared bytes',
    'Reconcile draft, verify every existing asset, and publish once',
    'Run authenticated and anonymous full-A GitHub Release proof',
  ]
  for (const name of stepNames) {
    const block = extractWorkflowRunBlock(workflow, name)
    const script = join(directory, `${name.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase()}.sh`)
    await writeFile(script, `set -euo pipefail\n${block}\n`)
    await execFileAsync('bash', ['-n', script])
  }
  const barrierBlock = extractWorkflowRunBlock(workflow, 'Prove every matching target before protected publisher fanout')
  const barrierRoot = join(directory, 'barrier-control'); await mkdir(barrierRoot, { recursive: true })
  const barrierPlan = join(barrierRoot, 'plan.json'); const barrierPreflight = join(barrierRoot, 'preflight.json')
  await writeFile(barrierPlan, '{}\n'); await writeFile(barrierPreflight, JSON.stringify({ registries: { npm: { state: 'absent' }, pypi: { state: 'absent' }, rubygems: { state: 'absent' } } }))
  await execFileAsync('bash', ['-c', `set -euo pipefail\n${barrierBlock}`], { cwd: root.pathname, env: { ...process.env, RUNNER_TEMP: barrierRoot, PLAN_FILE: barrierPlan, PREFLIGHT_FILE: barrierPreflight, BARRIER_DIR: barrierRoot, RELEASE_SET_PLAN_SHA256: 'a'.repeat(64), EXPECTED_COMMIT: '4'.repeat(40), REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: '4'.repeat(40), WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml', WORKFLOW_SHA: '4'.repeat(40), PREPARED_RUN_ID: '1', PREPARED_RUN_ATTEMPT: '1', PREPARED_ARTIFACT_ID: '2', PREPARED_BINDING_ARTIFACT_ID: '3', BARRIER_RUBY31: process.execPath, BARRIER_RUBY34: process.execPath, RELEASE_USER_AGENT } })

  const runOutcome = async ({ name, family, success, cleanupOutcome = 'success' }) => {
    const rootDir = await mkdtemp(join(directory, `${family}-outcome-`))
    const outputDir = join(rootDir, 'publication'); const receiptDir = join(rootDir, 'receipt'); const observer = join(rootDir, `${family}-proof.json`)
    await mkdir(outputDir)
    if (success) await writeFile(observer, JSON.stringify({ schemaVersion: 1, kind: `${family}-public-observation`, state: 'observed', complete: true }))
    if (family === 'rubygems') await writeFile(join(rootDir, 'rubygems-credential-seen'), 'false\n')
    const env = {
      ...process.env,
      RUNNER_TEMP: rootDir,
      OUTPUT_DIR: outputDir,
      RECEIPT_DIR: receiptDir,
      OBSERVER_FILE: observer,
      PREFLIGHT_STATE: 'absent',
      MISSING: 'true',
      UPLOAD_OUTCOME: success ? 'success' : 'skipped',
      OBSERVER_OUTCOME: success ? 'success' : 'skipped',
      AUTH_OUTCOME: success ? 'success' : 'skipped',
      CLEANUP_OUTCOME: cleanupOutcome,
      EXPECTED_COMMIT: '4'.repeat(40),
      CREDENTIAL_SEEN: 'false',
    }
    const block = extractWorkflowRunBlock(workflow, name)
    await execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], { cwd: root.pathname, env })
    const publication = JSON.parse(await readFile(join(outputDir, 'publication.json'), 'utf8'))
    assert.equal(publication.auth.requested, success)
    assert.equal(publication.observer.receiptPresent, success)
    if (family === 'rubygems') assert.equal(publication.cleanup.envCleared, cleanupOutcome === 'success')
    if (success) {
      const receipt = join(receiptDir, `${family}-proof.json`)
      assert.equal((await readdir(receiptDir)).length, 1)
      assert.equal((await readFile(receipt, 'utf8')).length > 0, true)
    } else {
      await assert.rejects(() => stat(receiptDir), { code: 'ENOENT' })
    }
  }
  await runOutcome({ name: 'Record npm publication outcome', family: 'npm', success: false })
  await runOutcome({ name: 'Record npm publication outcome', family: 'npm', success: true })
  await runOutcome({ name: 'Record PyPI publication outcome', family: 'pypi', success: false })
  await runOutcome({ name: 'Record PyPI publication outcome', family: 'pypi', success: true })
  await runOutcome({ name: 'Record RubyGems publication outcome and cleanup status', family: 'rubygems', success: false })
  await runOutcome({ name: 'Record RubyGems publication outcome and cleanup status', family: 'rubygems', success: true })
  await runOutcome({ name: 'Record RubyGems publication outcome and cleanup status', family: 'rubygems', success: false, cleanupOutcome: 'failure' })

  const runContextProbe = async ({ stepName, publisher, currentId, currentAttempt, apiId, apiAttempt, apiStatus, apiConclusion, succeeds }) => {
    const rootDir = await mkdtemp(join(directory, 'publisher-context-')); const publisherFile = join(rootDir, 'publishers.json'); const contextDir = join(rootDir, 'contexts'); const gh = join(rootDir, 'gh')
    await mkdir(contextDir); await writeFile(publisherFile, JSON.stringify(publisher))
    await writeFile(gh, `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify({id:Number(process.env.API_ID),run_attempt:Number(process.env.API_ATTEMPT),status:process.env.API_STATUS,conclusion:process.env.API_CONCLUSION || null,head_sha:process.env.EXPECTED_COMMIT,head_branch:'main',event:'workflow_dispatch',path:'.github/workflows/release.yml',repository:{id:1429568627,full_name:'elsoul/erpc-sdk'}}))\n`); await chmod(gh, 0o755)
    const block = extractWorkflowRunBlock(workflow, stepName)
    const env = { ...process.env, PATH: `${rootDir}:${process.env.PATH ?? ''}`, PUBLISHER_FILE: publisherFile, PUBLISHERS_FILE: publisherFile, CONTEXT_DIR: contextDir, GH_TOKEN: 'fixture', REPOSITORY: 'elsoul/erpc-sdk', EXPECTED_COMMIT: '4'.repeat(40), GITHUB_RUN_ID: String(currentId), GITHUB_RUN_ATTEMPT: String(currentAttempt), API_ID: String(apiId), API_ATTEMPT: String(apiAttempt), API_STATUS: apiStatus, API_CONCLUSION: apiConclusion ?? '' }
    const result = execFileAsync('bash', ['-c', `set -euo pipefail\n${block}`], { cwd: root.pathname, env })
    if (succeeds) await result
    else await assert.rejects(result)
  }
  await runContextProbe({ stepName: 'Authenticate original npm publisher run context', publisher: { publisherRunId: '92001', publisherAttempt: '2' }, currentId: 92001, currentAttempt: 2, apiId: 92001, apiAttempt: 2, apiStatus: 'in_progress', succeeds: true })
  await runContextProbe({ stepName: 'Authenticate original npm publisher run context', publisher: { publisherRunId: '92001', publisherAttempt: '1' }, currentId: 92001, currentAttempt: 2, apiId: 92001, apiAttempt: 1, apiStatus: 'completed', apiConclusion: 'failure', succeeds: true })
  await runContextProbe({ stepName: 'Authenticate original npm publisher run context', publisher: { publisherRunId: '80001', publisherAttempt: '1' }, currentId: 92001, currentAttempt: 2, apiId: 80001, apiAttempt: 1, apiStatus: 'in_progress', succeeds: false })
  await runContextProbe({ stepName: 'Authenticate original PyPI publisher run contexts', publisher: { file: { publisherRunId: '92001', publisherAttempt: '1' } }, currentId: 92001, currentAttempt: 2, apiId: 92001, apiAttempt: 1, apiStatus: 'completed', apiConclusion: 'failure', succeeds: true })

  const pypiBarrierValidationMatch = barrierBlock.match(/node --input-type=module - "\$BARRIER_DIR\/\$run_id-\$attempt\.json" "\$EXPECTED_COMMIT" "\$run_id" "\$attempt" <<'NODE'\n([\s\S]*?)\nNODE/)
  assert.ok(pypiBarrierValidationMatch, 'global PyPI barrier context validator must remain extractable')
  const pypiBarrierValidationFile = join(directory, 'pypi-barrier-context-validation.mjs')
  await writeFile(pypiBarrierValidationFile, `${pypiBarrierValidationMatch[1]}\n`)
  const runBarrierContextProbe = async ({ requestedId, requestedAttempt, returnedId, returnedAttempt, status, conclusion, succeeds }) => {
    const runFile = join(directory, `pypi-barrier-${requestedId}-${requestedAttempt}-${returnedId}-${returnedAttempt}.json`)
    await writeFile(runFile, JSON.stringify({ id: returnedId, run_attempt: returnedAttempt, status, conclusion, head_sha: '4'.repeat(40), head_branch: 'main', event: 'workflow_dispatch', path: '.github/workflows/release.yml', repository: { id: 1429568627 } }))
    const result = execFileAsync(process.execPath, [pypiBarrierValidationFile, runFile, '4'.repeat(40), String(requestedId), String(requestedAttempt)], { env: { ...process.env, GITHUB_RUN_ID: '92001', GITHUB_RUN_ATTEMPT: '2' } })
    if (succeeds) await result
    else await assert.rejects(result)
  }
  await runBarrierContextProbe({ requestedId: '80001', requestedAttempt: '1', returnedId: '99999', returnedAttempt: '7', status: 'completed', conclusion: 'success', succeeds: false })
  await runBarrierContextProbe({ requestedId: '92001', requestedAttempt: '1', returnedId: '92001', returnedAttempt: '1', status: 'completed', conclusion: 'failure', succeeds: true })
  await runBarrierContextProbe({ requestedId: '80001', requestedAttempt: '1', returnedId: '80001', returnedAttempt: '1', status: 'in_progress', conclusion: null, succeeds: false })

  const publishBlock = extractWorkflowRunBlock(workflow, 'Download and authenticate exact allocated preparation artifacts')
  const safetyStart = publishBlock.indexOf('python - "$RUNNER_TEMP/release-set-zips/bundle.zip"')
  const safetyEnd = publishBlock.indexOf('unzip -q "$RUNNER_TEMP/release-set-zips/bundle.zip"', safetyStart)
  assert.ok(safetyStart >= 0 && safetyEnd > safetyStart)
  const safetyBlock = publishBlock.slice(safetyStart, safetyEnd)
  const zipRoot = join(directory, 'release-set-zips'); const bundleRoot = join(directory, 'safe-bundle'); const bindingRoot = join(directory, 'safe-binding')
  await mkdir(zipRoot); await mkdir(bundleRoot); await mkdir(bindingRoot)
  await writeFile(join(bundleRoot, 'release-set-plan.json'), '{}\n'); await writeFile(join(bindingRoot, 'release-set-binding.json'), '{}\n')
  await execFileAsync('zip', ['-q', join(zipRoot, 'bundle.zip'), 'release-set-plan.json'], { cwd: bundleRoot })
  await execFileAsync('zip', ['-q', join(zipRoot, 'binding.zip'), 'release-set-binding.json'], { cwd: bindingRoot })
  await symlink((await execFileAsync('which', ['python3'])).stdout.trim(), join(directory, 'python'))
  const safetyEnv = { ...process.env, PATH: `${directory}:${process.env.PATH ?? ''}`, RUNNER_TEMP: directory }
  await execFileAsync('bash', ['-c', `set -euo pipefail\n${safetyBlock}`], { cwd: root.pathname, env: safetyEnv })
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"secret"); z.close()', join(zipRoot, 'binding.zip')])
  await assert.rejects(execFileAsync('bash', ['-c', `set -euo pipefail\n${safetyBlock}`], { cwd: root.pathname, env: safetyEnv }))
  const gemBlock = extractWorkflowRunBlock(workflow, 'Publish the exact reviewed gem once')
  const gemRoot = join(directory, 'gem-push-fixture'); await mkdir(gemRoot); await writeFile(join(gemRoot, 'release-set-plan.json'), JSON.stringify({ artifacts: [{ kind: 'rubygems', filename: 'erpc-sdk-0.11.0.gem' }] })); await writeFile(join(gemRoot, 'erpc-sdk-0.11.0.gem'), 'fixture-gem')
  const gemCalls = join(gemRoot, 'calls.log'); const fakeGem = join(gemRoot, 'gem'); await writeFile(fakeGem, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$GEM_EFFECT_FILE"\n`); await chmod(fakeGem, 0o755)
  const runGem = async (authOutcome, shouldRun) => {
    const env = { ...process.env, PATH: `${gemRoot}:${process.env.PATH ?? ''}`, PLAN_FILE: join(gemRoot, 'release-set-plan.json'), BUNDLE_DIR: gemRoot, GEM_EFFECT_FILE: gemCalls, STATE: 'absent', AUTH_OUTCOME: authOutcome }
    const command = `set -euo pipefail\nif [ "$AUTH_OUTCOME" = success ] && [ "$STATE" = absent ]; then\n${gemBlock}\nfi`
    await execFileAsync('bash', ['-c', command], { cwd: root.pathname, env })
    if (shouldRun) assert.equal((await readFile(gemCalls, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 1)
    else await assert.rejects(() => readFile(gemCalls, 'utf8'), { code: 'ENOENT' })
  }
  await runGem('failure', false)
  await runGem('success', true)
})

test('a publish run that finds its npm version already public reads the original publisher from the audit', async t => {
  const workflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-npm-reuse-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const [auditFile, output, planFile] = ['audit.json', 'publisher.json', 'plan.json'].map(name => join(directory, name))
  await writeFile(planFile, JSON.stringify({ sourceCommit: sha, versions: { nonRustVersion: '1.2.3' } }))
  const payload = Buffer.from(JSON.stringify({ predicate: { runDetails: { metadata: { invocationId: 'https://github.com/elsoul/erpc-sdk/actions/runs/51/attempts/2' } }, buildDefinition: { resolvedDependencies: [{ digest: { gitCommit: sha } }] } } })).toString('base64')
  for (const marker of ['- "$BARRIER_DIR/npm-audit.json" "$BARRIER_DIR/npm-publisher.json" "$PLAN_FILE" <<\'NODE\'', '- "$RUNNER_TEMP/npm-publisher-audit.json" "$PUBLISHER_FILE" "$PLAN_FILE" <<\'NODE\'']) {
    const codeFile = join(directory, 'code.mjs')
    await writeFile(codeFile, extractWorkflowHeredoc(workflow, marker, 'NODE'))
    const publisherFor = async registry => {
      await writeFile(auditFile, JSON.stringify({ invalid: [], missing: [], verified: [{ name: '@elsoul/erpc-sdk', version: '1.2.3', registry, attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payload } } }] }] }))
      await execFileAsync(process.execPath, [codeFile, auditFile, output, planFile])
      return JSON.parse(await readFile(output, 'utf8'))
    }
    // npm prints the registry with a trailing slash.
    const publisher = await publisherFor('https://registry.npmjs.org/')
    assert.deepEqual([publisher.publisherRunId, publisher.publisherAttempt, publisher.sourceCommit], ['51', '2', sha])
    await assert.rejects(publisherFor('https://registry.npmjs.org.evil/'), /attestation is not unique/)
  }
})

test('the release finalizer waits for the record of a file that was just uploaded', async t => {
  const workflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
  const block = extractWorkflowRunBlock(workflow, 'Bind all actual receipt and snapshot artifact IDs')
  const run = async misses => {
    const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-artifact-record-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const commit = '4'.repeat(40)
    const families = ['npm', 'pypi', 'rubygems', 'rust', 'tag', 'go']
    const names = { ...Object.fromEntries(families.map((family, index) => [index + 1, `release-set-${family}-proof-77-1`])), 7: 'release-set-proof-receipts-77-1' }
    await writeFile(join(directory, 'names.json'), JSON.stringify(names))
    await mkdir(join(directory, 'release-set-receipts'))
    for (const family of families) await writeFile(join(directory, 'release-set-receipts', `${family}-proof.json`), '{}\n')
    await writeFile(join(directory, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs')
const id = process.argv.at(-1).split('/').at(-1)
const seen = process.env.RUNNER_TEMP + '/seen-' + id
fs.appendFileSync(seen, '.')
if (fs.statSync(seen).size <= Number(process.env.MISSES)) { console.error('gh: Not Found (HTTP 404)'); process.exit(1) }
const names = JSON.parse(fs.readFileSync(process.env.RUNNER_TEMP + '/names.json', 'utf8'))
console.log(JSON.stringify({ id: Number(id), name: names[id], expired: false, workflow_run: { id: 77, head_sha: process.env.EXPECTED_COMMIT }, digest: 'sha256:' + 'a'.repeat(64), size_in_bytes: 1 }))
`)
    await writeFile(join(directory, 'sleep'), '#!/bin/sh\nexit 0\n')
    await Promise.all(['gh', 'sleep'].map(name => chmod(join(directory, name), 0o755)))
    const ids = Object.fromEntries(['NPM_RECEIPT_ID', 'PYPI_RECEIPT_ID', 'RUBYGEMS_RECEIPT_ID', 'RUST_RECEIPT_ID', 'TAG_RECEIPT_ID', 'GO_RECEIPT_ID', 'SNAPSHOT_ID'].map((name, index) => [name, String(index + 1)]))
    await execFileAsync('bash', ['-c', block], { env: { ...process.env, ...ids, PATH: `${directory}:${process.env.PATH ?? ''}`, RUNNER_TEMP: directory, REPOSITORY: 'elsoul/erpc-sdk', EXPECTED_COMMIT: commit, GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1', MISSES: String(misses) } })
    return JSON.parse(await readFile(join(directory, 'release-set-snapshot-binding.json'), 'utf8'))
  }
  assert.equal((await run(2)).artifactId, '7')
  await assert.rejects(run(100), /HTTP 404/)
  // The run above covers one step. The two others that read a fresh record use the same function, and nothing else.
  const waiting = name => {
    const [before, after] = extractWorkflowRunBlock(workflow, name).split("<<'NODE'")[0].split('artifact_meta() {')
    assert.ok(after, `${name} does not wait`)
    const end = after.indexOf('\n}\n')
    assert.doesNotMatch(before + after.slice(end), /gh api/, `${name} reads a record without waiting`)
    return after.slice(0, end)
  }
  const expected = waiting('Bind all actual receipt and snapshot artifact IDs')
  for (const name of ['Authenticate original package receipt ZIPs before tag effects', 'Build exact Release asset descriptor from prepared bytes']) assert.equal(waiting(name), expected)
})
