import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'

import {
  canonicalTarballUrl,
  classifyNpmVersion,
  inspectAddon,
  inspectTarball,
  integrity,
  loaderTargets,
  readTargets,
  REPOSITORY_ROOT,
  selectTargets,
  sha256,
  validateEvidence,
  validateProvenance,
  validateReadback,
  validateSwqosWorkflowContext,
  validateValidationRun,
  validateVersionSources,
  WORKFLOW_PATH,
} from './release-typescript-swqos.mjs'

const PACKAGE = join(REPOSITORY_ROOT, 'packages/typescript-swqos')
const DATA = JSON.parse(readFileSync(join(PACKAGE, 'release-targets.json'), 'utf8'))
const TARGETS = readTargets(DATA)
const WORKFLOW = readFileSync(join(REPOSITORY_ROOT, WORKFLOW_PATH), 'utf8')
const COMMIT = 'a'.repeat(40)
const SHA256 = 'b'.repeat(64)

const target = (key) => TARGETS.find((item) => item.key === key)

function context(overrides = {}) {
  return {
    repository: 'elsoul/erpc-sdk',
    repositoryId: '1429568627',
    eventName: 'workflow_dispatch',
    eventRef: 'refs/heads/main',
    eventSha: COMMIT,
    expectedCommit: COMMIT,
    checkoutHead: COMMIT,
    expectedVersion: '0.13.1',
    distTag: 'latest',
    publish: 'false',
    validationRunId: '',
    approvedSha256: '',
    ...overrides,
  }
}

function elf({ machine = 0x3e, glibc = true, marker = '' } = {}) {
  const bytes = Buffer.alloc(8192)
  bytes.writeUInt32BE(0x7f454c46, 0)
  bytes[4] = 2
  bytes[5] = 1
  bytes.writeUInt16LE(3, 16)
  bytes.writeUInt16LE(machine, 18)
  if (glibc) bytes.write('GLIBC_2.17', 1024)
  if (marker) bytes.write(marker, 2048)
  return bytes
}

function tgz(files) {
  const blocks = []
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write('0000644\0', 100)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.write('        ', 148)
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write('00', 263)
    let sum = 0
    for (const byte of header) sum += byte
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

const MANIFEST = JSON.stringify({ name: '@elsoul/erpc-sdk-swqos', version: '0.13.1' })

test('release-targets.json names exactly the loader SUPPORTED_TARGETS', () => {
  const loader = loaderTargets(readFileSync(join(PACKAGE, 'src/loader.ts'), 'utf8'))
  assert.deepEqual(TARGETS.map((item) => item.key).sort(), [...loader].sort())
})

test('the guard accepts only a manual main dispatch of the public repository at the checked-out commit', () => {
  assert.equal(validateSwqosWorkflowContext(context()).publish, false)
  for (const overrides of [
    { repository: 'other/example' },
    { repositoryId: '999' },
    { eventName: 'push' },
    { eventRef: 'refs/heads/release' },
    { eventSha: 'c'.repeat(40) },
    { checkoutHead: 'c'.repeat(40) },
    { expectedCommit: 'A'.repeat(40), eventSha: 'A'.repeat(40), checkoutHead: 'A'.repeat(40) },
  ]) {
    assert.throws(() => validateSwqosWorkflowContext(context(overrides)), undefined, JSON.stringify(overrides))
  }
})

test('an rc version goes only to next and a stable version only to latest', () => {
  assert.equal(validateSwqosWorkflowContext(context({ expectedVersion: '0.13.2-rc.1', distTag: 'next' })).prerelease, true)
  assert.throws(() => validateSwqosWorkflowContext(context({ expectedVersion: '0.13.2-rc.1', distTag: 'latest' })), /next/)
  assert.throws(() => validateSwqosWorkflowContext(context({ expectedVersion: '0.13.1', distTag: 'next' })), /latest/)
  assert.throws(() => validateSwqosWorkflowContext(context({ expectedVersion: '0.13.1-beta.1', distTag: 'next' })), /X\.Y\.Z/)
})

test('publish inputs are all or none', () => {
  assert.equal(validateSwqosWorkflowContext(context({ publish: 'true', validationRunId: '123', approvedSha256: SHA256 })).publish, true)
  assert.throws(() => validateSwqosWorkflowContext(context({ publish: 'true', approvedSha256: SHA256 })), /validation run ID/)
  assert.throws(() => validateSwqosWorkflowContext(context({ publish: 'true', validationRunId: '123' })), /SHA-256/)
  assert.throws(() => validateSwqosWorkflowContext(context({ validationRunId: '123' })), /takes no/)
})

test('the package, addon crate and Rust SDK crate versions must all name the release', () => {
  const sources = {
    expectedVersion: '0.13.2-rc.1',
    packageJson: { name: '@elsoul/erpc-sdk-swqos', version: '0.13.2-rc.1', scripts: { build: 'tsup' } },
    addonCargoToml: '[package]\nname = "erpc-sdk-swqos-node"\nversion = "0.13.2"\n',
    rustCargoToml: '[package]\nname = "erpc-sdk"\nversion = "0.13.2"\n',
  }
  assert.deepEqual(validateVersionSources(sources), { base: '0.13.2' })
  assert.throws(() => validateVersionSources({ ...sources, rustCargoToml: '[package]\nversion = "0.13.1"\n' }), /Rust SDK/)
  assert.throws(() => validateVersionSources({ ...sources, packageJson: { ...sources.packageJson, version: '0.13.2' } }), /package\.json version/)
  assert.throws(() => validateVersionSources({ ...sources, packageJson: { ...sources.packageJson, scripts: { postinstall: 'node x' } } }), /install hook/)
})

test('a run can narrow to listed targets and rejects unknown ones', () => {
  assert.equal(selectTargets(TARGETS, 'all').length, TARGETS.length)
  assert.deepEqual(selectTargets(TARGETS, 'darwin-arm64,linux-x64').map((item) => item.key), ['linux-x64', 'darwin-arm64'])
  assert.throws(() => selectTargets(TARGETS, 'linux-riscv64'), /unknown target/)
  assert.throws(() => selectTargets(TARGETS, 'linux-x64,linux-x64'), /duplicate/)
})

test('an addon carrying the test entry is rejected', () => {
  assert.equal(inspectAddon(elf(), target('linux-x64')).key, 'linux-x64')
  assert.throws(() => inspectAddon(elf({ marker: 'fakeEntryStart' }), target('linux-x64')), /test entry/)
})

test('an addon of the wrong machine or libc is rejected', () => {
  assert.throws(() => inspectAddon(elf({ machine: 0xb7 }), target('linux-x64')), /machine/)
  assert.throws(() => inspectAddon(elf(), target('linux-x64-musl')), /glibc/)
  assert.throws(() => inspectAddon(elf(), target('darwin-arm64')), /Mach-O/)
})

test('the tarball must carry exactly the selected addons and no test addon', () => {
  const selected = selectTargets(TARGETS, 'linux-x64')
  const base = { 'package/package.json': MANIFEST, 'package/dist/index.js': 'export {}' }
  const good = tgz({ ...base, 'package/prebuilds/linux-x64/erpc_sdk_swqos.node': elf() })
  assert.equal(inspectTarball(good, { version: '0.13.1', targets: selected }).addons.length, 1)
  assert.throws(() => inspectTarball(tgz(base), { version: '0.13.1', targets: selected }), /lacks prebuilds\/linux-x64/)
  assert.throws(() => inspectTarball(tgz({ ...base, 'package/prebuilds/linux-x64/erpc_sdk_swqos.node': elf(), 'package/prebuilds/linux-x64/erpc_sdk_swqos.test-entry.node': elf() }), { version: '0.13.1', targets: selected }), /unexpected prebuild/)
  assert.throws(() => inspectTarball(tgz({ ...base, 'package/prebuilds/linux-x64/erpc_sdk_swqos.node': elf(), 'package/src/index.ts': '' }), { version: '0.13.1', targets: selected }), /unexpected file/)
})

test('the publish run accepts only evidence of the approved bytes with every load check passed', () => {
  const tarball = Buffer.from('validated tarball')
  const digest = sha256(tarball)
  const evidence = {
    schemaVersion: 1, package: '@elsoul/erpc-sdk-swqos', version: '0.13.1', distTag: 'latest', repositoryId: '1429568627',
    workflow: WORKFLOW_PATH, sourceCommit: COMMIT, runId: '77', runAttempt: '1', sha256: digest, integrity: integrity(tarball),
    targets: ['linux-x64'], nodeVersions: ['20', '24'],
    loadChecks: [{ key: 'linux-x64', node: '20', result: 'passed' }, { key: 'linux-x64', node: '24', result: 'passed' }],
  }
  const expected = { version: '0.13.1', distTag: 'latest', sourceCommit: COMMIT, runId: '77', runAttempt: '1', approvedSha256: digest, tarball }
  assert.equal(validateEvidence(evidence, expected).sha256, digest)
  assert.throws(() => validateEvidence(evidence, { ...expected, approvedSha256: SHA256 }), /approved digest/)
  assert.throws(() => validateEvidence(evidence, { ...expected, tarball: Buffer.from('rebuilt tarball') }), /downloaded tarball/)
  assert.throws(() => validateEvidence({ ...evidence, loadChecks: evidence.loadChecks.slice(1) }, expected), /Node\.js 20/)
})

test('the validation run must be a successful main dispatch of this workflow at the expected commit', () => {
  const run = {
    id: 77, run_attempt: 2, repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 }, path: WORKFLOW_PATH,
    event: 'workflow_dispatch', head_branch: 'main', head_sha: COMMIT, status: 'completed', conclusion: 'success',
  }
  assert.equal(validateValidationRun(run, { runId: '77', sourceCommit: COMMIT }).artifact, 'erpc-sdk-swqos-npm-validated-77-2')
  for (const overrides of [{ path: '.github/workflows/release.yml' }, { head_sha: 'c'.repeat(40) }, { conclusion: 'failure' }, { event: 'push' }]) {
    assert.throws(() => validateValidationRun({ ...run, ...overrides }, { runId: '77', sourceCommit: COMMIT }), undefined, JSON.stringify(overrides))
  }
})

test('the registry preflight is absent, match, or a stop for other bytes', () => {
  const body = JSON.stringify({ name: '@elsoul/erpc-sdk-swqos', version: '0.13.1', dist: { integrity: 'sha512-x' } })
  assert.equal(classifyNpmVersion({ status: '404', body: '{}', version: '0.13.1', expectedIntegrity: 'sha512-x' }), 'absent')
  assert.equal(classifyNpmVersion({ status: '200', body, version: '0.13.1', expectedIntegrity: 'sha512-x' }), 'match')
  assert.throws(() => classifyNpmVersion({ status: '200', body, version: '0.13.1', expectedIntegrity: 'sha512-y' }), /never reused/)
  assert.throws(() => classifyNpmVersion({ status: '503', body: '', version: '0.13.1', expectedIntegrity: 'sha512-x' }), /HTTP 503/)
})

test('the read-back binds the downloaded bytes, the dist-tag, and an unmoved latest', () => {
  const tarball = Buffer.from('published tarball')
  const document = {
    name: '@elsoul/erpc-sdk-swqos', version: '0.13.2-rc.1',
    dist: { tarball: canonicalTarballUrl('0.13.2-rc.1'), integrity: integrity(tarball), attestations: { provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } },
  }
  const expected = { version: '0.13.2-rc.1', sha256: sha256(tarball), distTag: 'next', latestBefore: '0.13.1' }
  assert.ok(validateReadback({ document, tarball, distTags: { latest: '0.13.1', next: '0.13.2-rc.1' }, expected }))
  assert.throws(() => validateReadback({ document, tarball, distTags: { latest: '0.13.2-rc.1', next: '0.13.2-rc.1' }, expected }), /latest after a next publish/)
  assert.throws(() => validateReadback({ document, tarball: Buffer.from('other'), distTags: { latest: '0.13.1', next: '0.13.2-rc.1' }, expected }), /SHA-256/)
})

test('the provenance must name these bytes, this workflow on main, and the expected commit', () => {
  const tarball = Buffer.from('published tarball')
  const statement = (workflowPath, commit) => ({
    subject: [{ name: 'pkg:npm/%40elsoul/erpc-sdk-swqos@0.13.1', digest: { sha512: createHash('sha512').update(tarball).digest('hex') } }],
    predicate: { buildDefinition: {
      externalParameters: { workflow: { repository: 'https://github.com/elsoul/erpc-sdk', path: workflowPath, ref: 'refs/heads/main' } },
      internalParameters: { github: { repository_id: '1429568627', event_name: 'workflow_dispatch' } },
      resolvedDependencies: [{ digest: { gitCommit: commit } }],
    } },
  })
  const audit = (payload) => ({
    invalid: [], missing: [],
    verified: [{ name: '@elsoul/erpc-sdk-swqos', version: '0.13.1', attestationBundles: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(payload)).toString('base64') } } }] }],
  })
  assert.ok(validateProvenance(audit(statement(WORKFLOW_PATH, COMMIT)), { version: '0.13.1', tarball, sourceCommit: COMMIT }))
  assert.throws(() => validateProvenance(audit(statement('.github/workflows/release.yml', COMMIT)), { version: '0.13.1', tarball, sourceCommit: COMMIT }), /workflow/)
  assert.throws(() => validateProvenance(audit(statement(WORKFLOW_PATH, 'c'.repeat(40))), { version: '0.13.1', tarball, sourceCommit: COMMIT }), /commit/)
})

test('the guard CLI emits a build and a load matrix for the selected targets', () => {
  const directory = mkdtempSync(join(tmpdir(), 'swqos-guard-'))
  try {
    const output = join(directory, 'output')
    writeFileSync(output, '')
    const version = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8')).version
    const result = spawnSync(process.execPath, ['scripts/release-typescript-swqos.mjs', '--guard'], {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env, REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main',
        EVENT_SHA: COMMIT, EXPECTED_COMMIT: COMMIT, CHECKOUT_HEAD: COMMIT, EXPECTED_VERSION: version, DIST_TAG: version.includes('-rc.') ? 'next' : 'latest',
        TARGETS: 'linux-x64,linux-arm64-musl', PUBLISH: 'false', VALIDATION_RUN_ID: '', APPROVED_SHA256: '', GITHUB_OUTPUT: output,
      },
    })
    assert.equal(result.status, 0, result.stderr)
    const outputs = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
    assert.equal(outputs.targets, 'linux-x64,linux-arm64-musl')
    assert.deepEqual(JSON.parse(outputs.build_matrix).include.map((item) => item.key), ['linux-x64', 'linux-arm64-musl'])
    const load = JSON.parse(outputs.load_matrix).include
    assert.equal(load.length, 2 * DATA.nodeVersions.length)
    assert.ok(load.filter((item) => item.loadIn === 'alpine').every((item) => item.image.includes('@sha256:')))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

function job(name) {
  const match = WORKFLOW.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z0-9-]*:\\n|(?![\\s\\S]))`, 'm'))
  assert.ok(match, `missing job ${name}`)
  return match[1]
}

test('the workflow is manual only, pins every action, and grants publish rights only to the protected publish job', () => {
  assert.match(WORKFLOW, /^on:\n  workflow_dispatch:\n/m)
  assert.doesNotMatch(WORKFLOW, /^\s+(schedule|push|pull_request|pull_request_target|workflow_call|workflow_run):/m)
  assert.match(WORKFLOW, /^permissions:\n  contents: read\n/m)
  for (const line of WORKFLOW.match(/uses: \S+/g)) assert.match(line, /@[0-9a-f]{40}$/, line)
  assert.equal((WORKFLOW.match(/id-token: write/g) ?? []).length, 1)
  assert.equal((WORKFLOW.match(/environment:/g) ?? []).length, 1)
  const publish = job('publish')
  assert.match(publish, /id-token: write/)
  assert.match(publish, /environment: npm-swqos/)
  assert.match(publish, /^\s+npm install --global npm@[0-9.]+ --ignore-scripts$/m)
  assert.match(publish, /if: \$\{\{ inputs\.publish == true \}\}/)
  for (const name of ['build', 'pack', 'load', 'evidence']) assert.match(job(name), /if: \$\{\{ inputs\.publish == false \}\}/, name)
  assert.match(WORKFLOW, /persist-credentials: false/)
  assert.doesNotMatch(WORKFLOW, /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN/)
})

test('the publish job publishes the downloaded validated bytes and never builds', () => {
  const publish = job('publish')
  assert.doesNotMatch(publish, /cargo|zigbuild|pnpm|npm pack|tsup/)
  assert.match(publish, /run-id: \$\{\{ inputs\.validation_run_id \}\}/)
  assert.equal((WORKFLOW.match(/npm publish /g) ?? []).length, 1)
  const verify = publish.indexOf('--verify-download')
  const preflight = publish.indexOf('--registry-state')
  const upload = publish.indexOf('npm publish ')
  assert.ok(verify > 0 && verify < preflight && preflight < upload)
  assert.match(publish, /if: steps\.preflight\.outputs\.state == 'absent'\n/)
  assert.match(publish, /npm publish "\$TARBALL" [^\n]*--tag "\$DIST_TAG" --provenance --ignore-scripts/)
  assert.match(publish, /--readback/)
})

test('the read-back waits for the provenance, which npm can serve later than the version', () => {
  const [, step] = job('publish').match(/- name: Read back the registry[^\n]*\n[\s\S]*?run: \|\n((?: {10}.*\n|\n)+)/)
  const directory = mkdtempSync(join(tmpdir(), 'swqos-readback-'))
  const commands = {
    curl: 'case "$*" in *--write-out*) printf 200 ;; esac',
    sleep: 'exit 0',
    // The provenance is there at the third question.
    npm: `[ "$1" = audit ] || exit 0
echo x >> "$RUNNER_TEMP/audits"
[ "$(wc -l < "$RUNNER_TEMP/audits")" -ge 3 ] || { echo '{"error":{"code":"E404"}}'; exit 1; }
echo '{"invalid":[],"missing":[]}'`,
    node: 'cat "$AUDIT_FILE"',
  }
  try {
    for (const [name, body] of Object.entries(commands)) writeFileSync(join(directory, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 })
    const environment = { RUNNER_TEMP: directory, NPM_CONFIG_USERCONFIG: join(directory, 'npmrc'), RELEASE_USER_AGENT: 'test', EXPECTED_VERSION: '0.13.1' }
    const run = spawnSync('bash', ['-c', step.replace(/^ {10}/gm, '')], { encoding: 'utf8', env: { PATH: `${directory}:${process.env.PATH}`, ...environment } })
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout.trim().split('\n').at(-1), '{"invalid":[],"missing":[]}')
  } finally {
    rmSync(directory, { recursive: true })
  }
})

test('the release build never enables the test entry', () => {
  assert.doesNotMatch(WORKFLOW, /test-entry|build:addon:test/)
  assert.match(job('build'), /cargo "\+\$TOOLCHAIN" (zig)?build --locked --release --target/)
})
