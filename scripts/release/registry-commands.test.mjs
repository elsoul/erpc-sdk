import assert from 'node:assert/strict'
import { chmod, cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { canonicalJson, sha256Hex } from './checks.mjs'
import { releaseSetPlanDigest } from './plan.mjs'
import { makePreparedRelease } from './test-support/release-set.mjs'
import { execFileAsync, runVerifierCli } from './test-support/verifier.mjs'

test('--release-set-npm-observe removes an older receipt before it reads its input', async t => {
  const { directory, sourceCommit, strictEnv } = await makePreparedRelease(t)
  const npmPublisherFile = join(directory, 'npm-publisher.json')
  await writeFile(npmPublisherFile, JSON.stringify({ repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'npm', publisherRunId: '39871872971', publisherAttempt: '1' }))
  const npmOutput = join(directory, 'npm-receipt.json')
  await writeFile(npmOutput, `${JSON.stringify({ schemaVersion: 1, kind: 'npm-public-observation', state: 'observed' })}\n`)
  const npmWork = join(directory, 'npm-work')
  await mkdir(npmWork)
  const npmCliEnvironment = { ...strictEnv, RELEASE_SET_NPM_PUBLISHER_FILE: npmPublisherFile, RELEASE_SET_NPM_OUTPUT_FILE: npmOutput, RELEASE_SET_NPM_WORK_DIR: npmWork, RELEASE_SET_NPM_OBSERVER_RUN_ID: '9001', RELEASE_SET_NPM_OBSERVER_ATTEMPT: '1', RELEASE_SET_NPM_OBSERVER_WORKFLOW: '.github/workflows/release.yml', RELEASE_SET_NPM_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_NPM_NODE: process.execPath, RELEASE_SET_NPM_CLI: process.execPath, RELEASE_SET_NPM_PYTHON: process.execPath }
  delete npmCliEnvironment.RELEASE_SET_RUN_FILE
  await assert.rejects(runVerifierCli(['--release-set-npm-observe'], npmCliEnvironment), /Missing RELEASE_SET_RUN_FILE/)
  await assert.rejects(() => readFile(npmOutput, 'utf8'), { code: 'ENOENT' })
})

test('--release-set-rust-observe records a public crate and leaves no receipt for an absent one', async t => {
  const { bundle, directory, plan, sourceCommit, strictEnv, version } = await makePreparedRelease(t)
  const rustCliFixture = join(directory, 'rust-cli-public-fixture.mjs')
  await writeFile(rustCliFixture, `import { readFileSync } from 'node:fs'
let clock = 0
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true })
globalThis.fetch = async url => {
  const value = String(url)
  if (process.env.RUST_FIXTURE_MODE === 'absent') { clock = 600001; return new Response('{}', { status: 404 }) }
  if (value === 'https://crates.io/api/v1/crates/erpc-sdk/0.11.0') return new Response(JSON.stringify({ version: { crate: 'erpc-sdk', num: '0.11.0', checksum: process.env.RUST_FIXTURE_SHA, yanked: false } }), { status: 200 })
  if (value === 'https://crates.io/api/v1/crates/erpc-sdk/0.11.0/download') return new Response(null, { status: 302, headers: { location: 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-0.11.0.crate' } })
  if (value === 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-0.11.0.crate') return new Response(readFileSync(process.env.RUST_FIXTURE_CRATE), { status: 200 })
  throw new Error('unexpected Rust fixture URL ' + value)
}
`)
  const rustBaseEnvironment = { ...strictEnv, NODE_OPTIONS: `--import=${rustCliFixture}`, RELEASE_SET_RUST_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_RUST_OBSERVER_RUN_ID: '89201', RELEASE_SET_RUST_OBSERVER_ATTEMPT: '1', RELEASE_SET_RUST_OBSERVER_WORKFLOW: '.github/workflows/release.yml', RUST_FIXTURE_SHA: plan.rust.sha256, RUST_FIXTURE_CRATE: join(bundle, `erpc-sdk-${version}.crate`) }
  const rustCompleteWork = join(directory, 'rust-complete-work')
  const rustCompleteOutput = join(directory, 'rust-complete.json')
  await mkdir(rustCompleteWork)
  const rustCompleteResult = await runVerifierCli(['--release-set-rust-observe'], { ...rustBaseEnvironment, RELEASE_SET_RUST_WORK_DIR: rustCompleteWork, RELEASE_SET_RUST_OUTPUT_FILE: rustCompleteOutput })
  assert.match(rustCompleteResult.stdout, /^rust-public-observation=/m)
  assert.equal(JSON.parse(await readFile(rustCompleteOutput, 'utf8')).complete, true)
  const rustAbsentWork = join(directory, 'rust-absent-work')
  const rustAbsentOutput = join(directory, 'rust-absent.json')
  await mkdir(rustAbsentWork)
  await writeFile(rustAbsentOutput, JSON.stringify({ schemaVersion: 1, kind: 'rust-artifact-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-rust-observe'], { ...rustBaseEnvironment, RUST_FIXTURE_MODE: 'absent', RELEASE_SET_RUST_WORK_DIR: rustAbsentWork, RELEASE_SET_RUST_OUTPUT_FILE: rustAbsentOutput }), /rust-public-observation-incomplete/)
  await assert.rejects(() => readFile(rustAbsentOutput, 'utf8'), { code: 'ENOENT' })
})

test('--release-set-pypi-observe waits for both files, and accepts one alone only in the preflight', async t => {
  const { bundle, directory, plan, sourceCommit, strictEnv, version } = await makePreparedRelease(t)
  const wheelDescriptor = plan.artifacts.find(artifact => artifact.kind === 'pypi-wheel')
  const sdistDescriptor = plan.artifacts.find(artifact => artifact.kind === 'pypi-sdist')
  const pypiWheelPath = join(bundle, wheelDescriptor.filename)
  const pypiSdistPath = join(bundle, sdistDescriptor.filename)
  const pypiCliFixture = join(directory, 'pypi-cli-public-fixture.mjs')
  // Reading PYPI_FIXTURE_METADATA moves the clock past the five-minute wait for the second file.
  // PYPI_FIXTURE_FIRST_METADATA, when set, is the answer of the first read. The wait between two reads takes no time.
  await writeFile(pypiCliFixture, `import { readFileSync } from 'node:fs'
let clock = 0
let first = process.env.PYPI_FIXTURE_FIRST_METADATA
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = (callback, delay, ...rest) => realSetTimeout(callback, delay === 30_000 ? 0 : delay, ...rest)
Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true })
globalThis.fetch = async url => {
  const value = String(url)
  if (value.endsWith('/json') && first) { const file = first; first = undefined; return new Response(readFileSync(file), { status: 200 }) }
  if (value.endsWith('/json')) { clock = 300_001; return new Response(readFileSync(process.env.PYPI_FIXTURE_METADATA), { status: 200 }) }
  if (value.endsWith('.whl')) return new Response(readFileSync(process.env.PYPI_FIXTURE_WHEEL), { status: 200 })
  if (value.endsWith('.tar.gz')) return new Response(readFileSync(process.env.PYPI_FIXTURE_SDIST), { status: 200 })
  if (value.endsWith('/provenance')) return new Response('{}', { status: 200 })
  throw new Error('unexpected PyPI fixture URL ' + value)
}
`)
  const pypiFixturePython = join(directory, 'pypi-cli-python-fixture')
  const pypiRealPython = (await execFileAsync('which', ['python3'])).stdout.trim()
  await writeFile(pypiFixturePython, `#!/bin/sh
set -eu
if [ "$1" = '-m' ] && [ "$2" = 'pypi_attestations' ]; then exit 0; fi
if [ "$1" = '-m' ] && [ "$2" = 'pip' ]; then exit 0; fi
if [ "$1" = '-c' ] && printf '%s' "$2" | grep -q 'import sys,importlib.metadata,cryptography'; then printf '3.12.11\\n0.0.30\\n50.0.2\\n'; exit 0; fi
if [ "$1" = '-c' ] && printf '%s' "$2" | grep -q 'from pypi_attestations'; then
  filename="$4"; digest="$5"; source='${sourceCommit}'
  printf '{"claims":{"1.3.6.1.4.1.57264.1.8":"https://token.actions.githubusercontent.com","1.3.6.1.4.1.57264.1.9":"https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main","1.3.6.1.4.1.57264.1.10":"%s","1.3.6.1.4.1.57264.1.12":"https://github.com/elsoul/erpc-sdk","1.3.6.1.4.1.57264.1.13":"%s","1.3.6.1.4.1.57264.1.14":"refs/heads/main","1.3.6.1.4.1.57264.1.15":"1429568627","1.3.6.1.4.1.57264.1.18":"https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main","1.3.6.1.4.1.57264.1.19":"%s","1.3.6.1.4.1.57264.1.20":"workflow_dispatch","1.3.6.1.4.1.57264.1.21":"https://github.com/elsoul/erpc-sdk/actions/runs/39871872971/attempts/1","1.3.6.1.4.1.57264.1.23":"pypi","1.3.6.1.4.1.57264.1.24":"repo:elsoul@42315168/erpc-sdk@1429568627:environment:pypi"},"publisher":{"kind":"GitHub","repository":"elsoul/erpc-sdk","workflow":"release.yml","environment":"pypi"},"subject":{"name":"%s","digest":{"sha256":"%s"}}}' "$source" "$source" "$source" "$filename" "$digest"
  exit 0
fi
if [ "$1" = '-m' ] && [ "$2" = 'venv' ]; then mkdir -p "$3/bin"; cp "$0" "$3/bin/python"; chmod +x "$3/bin/python"; exit 0; fi
if [ "$1" = '-m' ] && [ "$2" = 'build' ] && [ "$3" = '--version' ]; then printf 'build 1.6.0\\n'; exit 0; fi
if [ "$1" = '-m' ] && [ "$2" = 'build' ]; then outdir="$5"; mkdir -p "$outdir"; cp '${pypiWheelPath}' "$outdir/$(basename '${pypiWheelPath}')"; exit 0; fi
if [ "$1" = '-c' ] && printf '%s' "$2" | grep -q 'import erpc_sdk'; then venv=$(dirname "$(dirname "$0")"); origin="$venv/lib/python3.12/site-packages/erpc_sdk/__init__.py"; mkdir -p "$(dirname "$origin")"; printf '__version__ = "0.11.0"\\n' > "$origin"; printf '{"origin":"%s","version":"0.11.0"}\\n' "$origin"; exit 0; fi
exec ${JSON.stringify(pypiRealPython)} "$@"
`)
  await chmod(pypiFixturePython, 0o755)
  const pypiMetadataFile = join(directory, 'pypi-cli-metadata.json')
  const pypiPublisherFile = join(directory, 'pypi-cli-publishers.json')
  const publisherContext = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'pypi', publisherRunId: '39871872971', publisherAttempt: '1' }
  await writeFile(pypiPublisherFile, JSON.stringify({ [wheelDescriptor.filename]: publisherContext, [sdistDescriptor.filename]: publisherContext }))
  const pypiMetadata = includeSdist => ({ info: { name: 'erpc-sdk', version }, urls: [wheelDescriptor, ...(includeSdist ? [sdistDescriptor] : [])].map(descriptor => ({ filename: descriptor.filename, url: `https://files.pythonhosted.org/packages/fixture/${descriptor.filename}`, packagetype: descriptor.kind === 'pypi-wheel' ? 'bdist_wheel' : 'sdist', yanked: false, digests: { sha256: descriptor.sha256 } })) })
  const pypiBaseEnvironment = { ...strictEnv, NODE_OPTIONS: `--import=${pypiCliFixture}`, RELEASE_SET_PYPI_PUBLISHERS_FILE: pypiPublisherFile, RELEASE_SET_PYPI_PYTHON: pypiFixturePython, RELEASE_SET_PYPI_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_PYPI_OBSERVER_RUN_ID: '89201', RELEASE_SET_PYPI_OBSERVER_ATTEMPT: '1', RELEASE_SET_PYPI_OBSERVER_WORKFLOW: '.github/workflows/release.yml', PYPI_FIXTURE_METADATA: pypiMetadataFile, PYPI_FIXTURE_WHEEL: pypiWheelPath, PYPI_FIXTURE_SDIST: pypiSdistPath, PYPI_REAL_PYTHON: pypiRealPython }
  const pypiCompleteWork = join(directory, 'pypi-complete-work')
  const pypiCompleteOutput = join(directory, 'pypi-complete.json')
  await mkdir(pypiCompleteWork)
  await writeFile(pypiMetadataFile, JSON.stringify(pypiMetadata(true)))
  const pypiFirstMetadataFile = join(directory, 'pypi-cli-first-metadata.json')
  await writeFile(pypiFirstMetadataFile, JSON.stringify(pypiMetadata(false)))
  const pypiCompleteResult = await runVerifierCli(['--release-set-pypi-observe'], { ...pypiBaseEnvironment, PYPI_FIXTURE_FIRST_METADATA: pypiFirstMetadataFile, RELEASE_SET_PYPI_WORK_DIR: pypiCompleteWork, RELEASE_SET_PYPI_OUTPUT_FILE: pypiCompleteOutput })
  assert.match(pypiCompleteResult.stdout, /^pypi-public-observation=/m)
  assert.equal(JSON.parse(await readFile(pypiCompleteOutput, 'utf8')).complete, true)
  const pypiPartialWork = join(directory, 'pypi-partial-work')
  const pypiPartialOutput = join(directory, 'pypi-partial.json')
  await mkdir(pypiPartialWork)
  await writeFile(pypiPartialOutput, JSON.stringify({ schemaVersion: 1, kind: 'pypi-public-observation', state: 'observed', complete: true }))
  await writeFile(pypiMetadataFile, JSON.stringify(pypiMetadata(false)))
  await assert.rejects(runVerifierCli(['--release-set-pypi-observe'], { ...pypiBaseEnvironment, RELEASE_SET_PYPI_WORK_DIR: pypiPartialWork, RELEASE_SET_PYPI_OUTPUT_FILE: pypiPartialOutput }), /pypi-public-observation-incomplete/)
  await assert.rejects(() => readFile(pypiPartialOutput, 'utf8'), { code: 'ENOENT' })
  const pypiPartialPreflightWork = join(directory, 'pypi-partial-preflight-work')
  const pypiPartialPreflightOutput = join(directory, 'pypi-partial-preflight.json')
  await mkdir(pypiPartialPreflightWork)
  const pypiPartialPreflightResult = await runVerifierCli(['--release-set-pypi-observe'], { ...pypiBaseEnvironment, RELEASE_SET_PYPI_PREFLIGHT_ONLY: 'true', RELEASE_SET_PYPI_WORK_DIR: pypiPartialPreflightWork, RELEASE_SET_PYPI_OUTPUT_FILE: pypiPartialPreflightOutput })
  assert.match(pypiPartialPreflightResult.stdout, /^pypi-public-observation-partial=/m)
  assert.equal(JSON.parse(await readFile(pypiPartialPreflightOutput, 'utf8')).state, 'partial')
})

test('--release-set-go-observe leaves no receipt when a tool fails', async t => {
  const { directory, sourceCommit, strictEnv } = await makePreparedRelease(t)
  const goCliGit = join(directory, 'go-cli-git-fixture')
  await writeFile(goCliGit, `#!/usr/bin/env node\nconsole.log('${sourceCommit}\\trefs/tags/packages/go/v0.11.0')\n`)
  await chmod(goCliGit, 0o755)
  const goCliPython = join(directory, 'go-cli-python-fixture')
  await writeFile(goCliPython, '#!/usr/bin/env node\nconsole.log("Python 3.12.11")\n')
  await chmod(goCliPython, 0o755)
  const goCliWork = join(directory, 'go-cli-work'); const goCliOutput = join(directory, 'go-cli-output.json')
  await mkdir(goCliWork)
  await writeFile(goCliOutput, JSON.stringify({ schemaVersion: 1, kind: 'go-public-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-go-observe'], { ...strictEnv, RELEASE_SET_GO_WORK_DIR: goCliWork, RELEASE_SET_GO_OUTPUT_FILE: goCliOutput, RELEASE_SET_GO_GIT: goCliGit, RELEASE_SET_GO_GO: '/usr/bin/false', RELEASE_SET_GO_PYTHON: goCliPython, RELEASE_SET_GO_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_GO_OBSERVER_RUN_ID: '89201', RELEASE_SET_GO_OBSERVER_ATTEMPT: '1', RELEASE_SET_GO_OBSERVER_WORKFLOW: '.github/workflows/release.yml', GO_CLI_SOURCE: sourceCommit }), /go-observe-proxy-version-failed/)
  await assert.rejects(() => readFile(goCliOutput, 'utf8'), { code: 'ENOENT' })
})

test('--release-set-go-observe records the module, stops at its deadline, and retries only a plain 404 of the proxy', async t => {
  const { binding, bundle, directory, plan, sourceCommit, strictBindingMetadata, strictEnv, strictMetadata } = await makePreparedRelease(t)
  const goCliPlan = structuredClone(plan)
  const goCliFiles = { LICENSE: 'MIT\n', 'LICENSES/Apache-2.0.txt': 'Apache\n', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt': 'BSD\n', 'THIRD_PARTY_NOTICES.md': 'notice\n', 'go.mod': `module ${goCliPlan.go.module}\n\ngo 1.26.0\n`, 'rpc.go': 'package erpc\n' }
  const goCliInventoryFiles = Object.entries(goCliFiles).map(([path, contents]) => ({ path, sha256: sha256Hex(contents) }))
  goCliPlan.go.inventory = { files: goCliInventoryFiles, inventorySha256: sha256Hex(canonicalJson(goCliInventoryFiles)) }
  const goCliPlanDirectory = join(directory, 'go-cli-plan-bundle')
  await cp(bundle, goCliPlanDirectory, { recursive: true })
  await writeFile(join(goCliPlanDirectory, 'release-set-plan.json'), `${canonicalJson(goCliPlan)}\n`)
  const goCliPlanSha = releaseSetPlanDigest(goCliPlan)
  await writeFile(join(goCliPlanDirectory, 'release-set-plan.sha256'), `${goCliPlanSha}\n`)
  await writeFile(join(goCliPlanDirectory, 'go-inventory.json'), `${canonicalJson(goCliPlan.go.inventory)}\n`)
  const goCliChecksumFiles = goCliPlan.approval.bundleFiles.filter(file => file !== 'checksums.txt')
  await writeFile(join(goCliPlanDirectory, 'checksums.txt'), `${(await Promise.all(goCliChecksumFiles.map(async file => `${sha256Hex(await readFile(join(goCliPlanDirectory, file)))}  ./${file}`))).join('\n')}\n`)
  const goCliBinding = { ...binding, planSha256: goCliPlanSha }
  const goCliBindingFile = join(directory, 'go-cli-binding.json'); const goCliBindingDirectory = join(directory, 'go-cli-binding-directory')
  await mkdir(goCliBindingDirectory)
  await writeFile(goCliBindingFile, JSON.stringify(goCliBinding)); await writeFile(join(goCliBindingDirectory, 'release-set-binding.json'), JSON.stringify(goCliBinding))
  const goCliBundleZip = join(directory, 'go-cli-bundle.zip'); const goCliBindingZip = join(directory, 'go-cli-binding.zip')
  await execFileAsync('zip', ['-q', goCliBundleZip, ...goCliPlan.approval.bundleFiles], { cwd: goCliPlanDirectory })
  await execFileAsync('zip', ['-q', goCliBindingZip, 'release-set-binding.json'], { cwd: goCliBindingDirectory })
  const goCliBundleBytes = await readFile(goCliBundleZip); const goCliBindingBytes = await readFile(goCliBindingZip)
  const goCliArtifactMetadataFile = join(directory, 'go-cli-artifact-metadata.json'); const goCliBindingMetadataFile = join(directory, 'go-cli-binding-metadata.json')
  await writeFile(goCliArtifactMetadataFile, JSON.stringify({ ...strictMetadata, size_in_bytes: goCliBundleBytes.length, digest: `sha256:${sha256Hex(goCliBundleBytes)}` }))
  await writeFile(goCliBindingMetadataFile, JSON.stringify({ ...strictBindingMetadata, size_in_bytes: goCliBindingBytes.length, digest: `sha256:${sha256Hex(goCliBindingBytes)}` }))
  const goCliModuleRoot = join(directory, 'go-cli-module'); const goCliModulePrefix = `${goCliPlan.go.module}@${goCliPlan.go.version}`
  await mkdir(join(goCliModuleRoot, goCliModulePrefix), { recursive: true })
  await mkdir(join(goCliModuleRoot, goCliModulePrefix, 'LICENSES'), { recursive: true })
  for (const [file, contents] of Object.entries(goCliFiles)) await writeFile(join(goCliModuleRoot, goCliModulePrefix, file), contents)
  const goCliModuleZip = join(directory, 'go-cli-module.zip')
  await execFileAsync('zip', ['-q', '-r', goCliModuleZip, goCliModulePrefix], { cwd: goCliModuleRoot })
  const goCliGo = join(directory, 'go-cli-go-fixture')
  await writeFile(goCliGo, `#!/usr/bin/env node\nimport { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'\nimport { join } from 'node:path'\nconst args = process.argv.slice(2)\nif (args[0] === 'version') { console.log('go version go1.26.11 linux/arm64'); process.exit(0) }\nif (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {\n  const cache = process.env.GOMODCACHE; const download = join(cache, 'download'); mkdirSync(download, { recursive: true }); const info = join(download, 'module.info'); const goMod = join(download, 'module.mod'); const zip = join(download, 'module.zip'); const dir = join(cache, 'module-dir'); mkdirSync(dir, { recursive: true }); writeFileSync(info, JSON.stringify({ Version: '${goCliPlan.go.version}' })); writeFileSync(goMod, ${JSON.stringify(goCliFiles['go.mod'])}); copyFileSync(${JSON.stringify(goCliModuleZip)}, zip); console.log(JSON.stringify({ Path: '${goCliPlan.go.module}', Version: '${goCliPlan.go.version}', Info: info, GoMod: goMod, Zip: zip, Dir: dir, Sum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', GoModSum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', Origin: { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: '${sourceCommit}', Ref: 'refs/tags/${goCliPlan.go.tag}', Subdir: 'packages/go' } })); process.exit(0)\n}\nif (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) process.exit(0)\nif (args[0] === 'run') process.exit(0)\nprocess.exit(99)\n`)
  await chmod(goCliGo, 0o755)
  const goCliPythonPath = (await execFileAsync('which', ['python3.12'])).stdout.trim()
  const goCliGitPositive = join(directory, 'go-cli-git-positive')
  await writeFile(goCliGitPositive, `#!/usr/bin/env node\nconsole.log('${sourceCommit}\\trefs/tags/${goCliPlan.go.tag}')\n`); await chmod(goCliGitPositive, 0o755)
  const goCliBaseEnvironment = { ...strictEnv, RELEASE_SET_PLAN_FILE: join(goCliPlanDirectory, 'release-set-plan.json'), RELEASE_SET_PLAN_SHA256: goCliPlanSha, RELEASE_SET_BINDING_FILE: goCliBindingFile, RELEASE_SET_ARTIFACT_DIR: goCliPlanDirectory, RELEASE_SET_BINDING_DIR: goCliBindingDirectory, RELEASE_SET_BUNDLE_ZIP_FILE: goCliBundleZip, RELEASE_SET_BINDING_ZIP_FILE: goCliBindingZip, RELEASE_SET_ARTIFACT_METADATA_FILE: goCliArtifactMetadataFile, RELEASE_SET_BINDING_METADATA_FILE: goCliBindingMetadataFile, RELEASE_SET_GO_GIT: goCliGitPositive, RELEASE_SET_GO_GO: goCliGo, RELEASE_SET_GO_PYTHON: goCliPythonPath, RELEASE_SET_GO_OBSERVER_SOURCE: sourceCommit, RELEASE_SET_GO_OBSERVER_RUN_ID: '89201', RELEASE_SET_GO_OBSERVER_ATTEMPT: '1', RELEASE_SET_GO_OBSERVER_WORKFLOW: '.github/workflows/release.yml' }
  const goCliPositiveWork = join(directory, 'go-cli-positive-work'); const goCliPositiveOutput = join(directory, 'go-cli-positive.json'); await mkdir(goCliPositiveWork)
  const goCliPositiveResult = await runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, RELEASE_SET_GO_WORK_DIR: goCliPositiveWork, RELEASE_SET_GO_OUTPUT_FILE: goCliPositiveOutput })
  assert.match(goCliPositiveResult.stdout, /^go-public-observation=/m)
  const goCliPositiveReceipt = JSON.parse(await readFile(goCliPositiveOutput, 'utf8')); assert.equal(goCliPositiveReceipt.complete, true); assert.equal(goCliPositiveReceipt.proxy.consumerExitCode, 0); assert.equal(goCliPositiveReceipt.direct.consumerExitCode, 0)
  const deadlinePreload = join(directory, 'go-cli-deadline-preload.mjs')
  await writeFile(deadlinePreload, `import fsp from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module'; let clock = 0; Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true }); const originalRename = fsp.rename; fsp.rename = async (...args) => { const result = await originalRename(...args); if (args[1] === process.env.RELEASE_SET_GO_OUTPUT_FILE) clock = 600001; return result }; syncBuiltinESMExports();\n`)
  const goCliExpiredWork = join(directory, 'go-cli-expired-work'); const goCliExpiredOutput = join(directory, 'go-cli-expired.json'); await mkdir(goCliExpiredWork); await writeFile(goCliExpiredOutput, JSON.stringify({ schemaVersion: 1, kind: 'go-public-observation', state: 'observed', complete: true }))
  await assert.rejects(runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, NODE_OPTIONS: `--import=${deadlinePreload}`, RELEASE_SET_GO_WORK_DIR: goCliExpiredWork, RELEASE_SET_GO_OUTPUT_FILE: goCliExpiredOutput }), /npm-observe-deadline-exceeded/)
  await assert.rejects(() => readFile(goCliExpiredOutput, 'utf8'), { code: 'ENOENT' })
  const makeClassifierGo = async (name, firstError) => {
    const stateFile = join(directory, `${name}-go-state`); const tool = join(directory, `${name}-go`)
    const source = `#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args[0] === 'version') { console.log('go version go1.26.11 linux/arm64'); process.exit(0) }
if (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {
  const state = ${JSON.stringify(stateFile)}; const count = existsSync(state) ? Number(readFileSync(state, 'utf8')) + 1 : 1; writeFileSync(state, String(count))
  if (count === 1) { console.log(JSON.stringify({ Path: ${JSON.stringify(goCliPlan.go.module)}, Version: ${JSON.stringify(goCliPlan.go.version)}, Error: ${JSON.stringify(firstError)} })); process.exit(1) }
  const cache = process.env.GOMODCACHE; const download = join(cache, 'download'); mkdirSync(download, { recursive: true }); const info = join(download, 'module.info'); const goMod = join(download, 'module.mod'); const zip = join(download, 'module.zip'); const dir = join(cache, 'module-dir'); mkdirSync(dir, { recursive: true }); writeFileSync(info, JSON.stringify({ Version: ${JSON.stringify(goCliPlan.go.version)} })); writeFileSync(goMod, ${JSON.stringify(goCliFiles['go.mod'])}); copyFileSync(${JSON.stringify(goCliModuleZip)}, zip); console.log(JSON.stringify({ Path: ${JSON.stringify(goCliPlan.go.module)}, Version: ${JSON.stringify(goCliPlan.go.version)}, Info: info, GoMod: goMod, Zip: zip, Dir: dir, Sum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', GoModSum: 'h1:${Buffer.from('a'.repeat(32)).toString('base64')}', Origin: { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: ${JSON.stringify(sourceCommit)}, Ref: ${JSON.stringify(`refs/tags/${goCliPlan.go.tag}`)}, Subdir: 'packages/go' } })); process.exit(0)
}
if (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) process.exit(0)
if (args[0] === 'run') process.exit(0)
process.exit(99)
`
    await writeFile(tool, source); await chmod(tool, 0o755); return { stateFile, tool }
  }
  const canonicalInfoUrl = `https://proxy.golang.org/${goCliPlan.go.module}/@v/${goCliPlan.go.version}.info`
  const structured404 = `${goCliPlan.go.module}@${goCliPlan.go.version}: reading ${canonicalInfoUrl}: 404 Not Found\n\tserver response: not found: ${goCliPlan.go.module}@${goCliPlan.go.version}: invalid version: unknown revision ${goCliPlan.go.tag}`
  const canonical403Body404 = `${goCliPlan.go.module}@${goCliPlan.go.version}: reading ${canonicalInfoUrl}: 403 Forbidden\n\tserver response: diagnostic reference ${canonicalInfoUrl}: 404 Not Found`
  const foreignQuery404 = `${goCliPlan.go.module}@${goCliPlan.go.version}: reading ${canonicalInfoUrl}?diagnostic=404: 404 Not Found`
  const classifierPreload = join(directory, 'go-cli-classifier-preload.mjs')
  await writeFile(classifierPreload, `const originalSetTimeout = globalThis.setTimeout; globalThis.setTimeout = (callback, delay, ...args) => originalSetTimeout(callback, delay >= 60000 ? delay : 0, ...args);\n`)
  const classifierPositive = await makeClassifierGo('canonical-404-positive', structured404)
  const classifierPositiveWork = join(directory, 'canonical-404-positive-work'); const classifierPositiveOutput = join(directory, 'canonical-404-positive.json'); await mkdir(classifierPositiveWork)
  const classifierPositiveResult = await runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, NODE_OPTIONS: `--import=${classifierPreload}`, RELEASE_SET_GO_GO: classifierPositive.tool, RELEASE_SET_GO_WORK_DIR: classifierPositiveWork, RELEASE_SET_GO_OUTPUT_FILE: classifierPositiveOutput })
  assert.match(classifierPositiveResult.stdout, /^go-public-observation=/m); assert.equal(Number(await readFile(classifierPositive.stateFile, 'utf8')), 3); assert.equal(JSON.parse(await readFile(classifierPositiveOutput, 'utf8')).complete, true)
  for (const [name, error] of [['canonical-403-body-404', canonical403Body404], ['foreign-query-404', foreignQuery404]]) {
    const fixture = await makeClassifierGo(name, error); const work = join(directory, `${name}-work`); const output = join(directory, `${name}.json`); await mkdir(work); await writeFile(output, JSON.stringify({ schemaVersion: 1, kind: 'go-public-observation', state: 'observed', complete: true }))
    await assert.rejects(runVerifierCli(['--release-set-go-observe'], { ...goCliBaseEnvironment, RELEASE_SET_GO_GO: fixture.tool, RELEASE_SET_GO_WORK_DIR: work, RELEASE_SET_GO_OUTPUT_FILE: output }), /go-observe-proxy-download-failed/)
    assert.equal(Number(await readFile(fixture.stateFile, 'utf8')), 1); await assert.rejects(() => readFile(output, 'utf8'), { code: 'ENOENT' })
  }
})
