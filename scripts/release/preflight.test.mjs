import assert from 'node:assert/strict'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { classifyReleaseSetPreflight } from './preflight.mjs'
import { makeReleaseSet } from './test-support/release-set.mjs'
import { execFileAsync, RELEASE_USER_AGENT, root } from './test-support/verifier.mjs'
import { extractWorkflowRunBlock } from './test-support/workflow-steps.mjs'

test('the registry preflight tells match, absent and partial from every answer that stops the release', async t => {
  const { artifacts, plan, version } = await makeReleaseSet(t)
  const wheelArtifact = artifacts.find(artifact => artifact.kind === 'pypi-wheel')
  const sdistArtifact = artifacts.find(artifact => artifact.kind === 'pypi-sdist')
  const rubyArtifact = artifacts.find(artifact => artifact.kind === 'rubygems')
  const npmBody = JSON.stringify({ name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } })
  const npmFullBody = JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { [version]: JSON.parse(npmBody) } })
  const npmMatchResponse = { status: 200, body: npmBody, fullStatus: 200, fullBody: npmFullBody, fullRecheckStatus: 200, fullRecheckBody: npmFullBody }
  const npmAbsentResponse = { status: 404, body: '', fullStatus: 404, fullBody: '', fullRecheckStatus: 404, fullRecheckBody: '', absenceGate: true }
  const npmFreshFullBody = JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { '0.9.1': { name: '@elsoul/erpc-sdk', version: '0.9.1' } } })
  const npmFreshVersionAbsentResponse = { status: 404, body: '', fullStatus: 200, fullBody: npmFreshFullBody, fullRecheckStatus: 200, fullRecheckBody: npmFreshFullBody, absenceGate: true }
  const pypiBody = JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: [
    { filename: wheelArtifact.filename, url: `https://files.pythonhosted.org/packages/fixture/${wheelArtifact.filename}`, packagetype: 'bdist_wheel', yanked: false, digests: { sha256: wheelArtifact.sha256 } },
    { filename: sdistArtifact.filename, url: `https://files.pythonhosted.org/packages/fixture/${sdistArtifact.filename}`, packagetype: 'sdist', yanked: false, digests: { sha256: sdistArtifact.sha256 } },
  ] })
  const rubyBody = JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: rubyArtifact.sha256, yanked: false })
  const preflight = classifyReleaseSetPreflight({ plan, responses: { npm: npmMatchResponse, pypi: { status: 200, body: pypiBody }, rubygems: { status: 200, body: rubyBody } } })
  assert.deepEqual(Object.fromEntries(Object.entries(preflight.registries).map(([registry, value]) => [registry, value.state])), { npm: 'match', pypi: 'match', rubygems: 'match' })
  const absent = classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } })
  assert.deepEqual(Object.fromEntries(Object.entries(absent.registries).map(([registry, value]) => [registry, value.state])), { npm: 'absent', pypi: 'absent', rubygems: 'absent' })
  const freshVersionAbsent = classifyReleaseSetPreflight({ plan, responses: { npm: npmFreshVersionAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } })
  assert.equal(freshVersionAbsent.registries.npm.state, 'absent')
  const partialPyPI = classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 200, body: JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: JSON.parse(pypiBody).urls.slice(0, 1) }) }, rubygems: { status: 404, body: '', absenceGate: true } } })
  assert.equal(partialPyPI.registries.pypi.state, 'partial')
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: { ...npmMatchResponse, body: npmBody.replace(/sha512-[^"]+/, 'sha512-QQ==') }, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } }), /preflight stopped/)
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '' }, rubygems: { status: 404, body: '', absenceGate: true } } }), /absence-gate/)
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 200, body: JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: rubyArtifact.sha256, yanked: true }) } } }), /preflight stopped/)
  const rubyOptional = classifyReleaseSetPreflight({ plan, responses: { npm: npmAbsentResponse, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 200, body: JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: rubyArtifact.sha256 }) } } })
  assert.equal(rubyOptional.registries.rubygems.state, 'match')
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: npmMatchResponse, pypi: { status: 200, body: JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: [] }) }, rubygems: { status: 404, body: '', absenceGate: true } } }), /incomplete/)
  assert.throws(() => classifyReleaseSetPreflight({ plan, responses: { npm: { status: 503, body: '', fullStatus: 503, fullBody: '' }, pypi: { status: 404, body: '', absenceGate: true }, rubygems: { status: 404, body: '', absenceGate: true } } }), /unknown/)
})

test('the preflight steps of release.yml pass a new version, and stop on a wrong answer or changed npm bytes', async t => {
  const { artifacts, bundle, directory, npmFile, version } = await makeReleaseSet(t)
  const releaseWorkflow = await readFile(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8')
  const preflightBlock = extractWorkflowRunBlock(releaseWorkflow, 'Preflight all release-set registries before protected publisher fanout')
  const preflightFixtureDir = join(directory, 'cp2-preflight-fixtures')
  await mkdir(preflightFixtureDir)
  const preflightBodies = {
    npm: JSON.stringify({ name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } }),
    'npm-full': JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { [version]: { name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } } } }),
    'npm-full-old': JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { '0.9.1': { name: '@elsoul/erpc-sdk', version: '0.9.1' } } }),
    'npm-full-target': JSON.stringify({ name: '@elsoul/erpc-sdk', versions: { [version]: { name: '@elsoul/erpc-sdk', version, dist: { tarball: `https://registry.npmjs.org/@elsoul/erpc-sdk/-/erpc-sdk-${version}.tgz`, integrity: `sha512-${Buffer.alloc(64, 0xaa).toString('base64')}` } } } }),
    'npm-full-foreign': JSON.stringify({ name: 'foreign-sdk', versions: { '0.9.1': { name: 'foreign-sdk', version: '0.9.1' } } }),
    pypi: JSON.stringify({ info: { name: 'erpc-sdk', version }, urls: artifacts.filter(artifact => artifact.kind.startsWith('pypi')).map(artifact => ({ filename: artifact.filename, url: `https://files.pythonhosted.org/packages/fixture/${artifact.filename}`, packagetype: artifact.kind === 'pypi-wheel' ? 'bdist_wheel' : 'sdist', yanked: false, digests: { sha256: artifact.sha256 } })) }),
    rubygems: JSON.stringify({ name: 'erpc-sdk', version, platform: 'ruby', sha: artifacts.find(artifact => artifact.kind === 'rubygems').sha256, yanked: false }),
  }
  for (const [name, body] of Object.entries(preflightBodies)) await writeFile(join(preflightFixtureDir, `${name}.json`), body)
  const preflightCalls = join(preflightFixtureDir, 'calls.log')
  const preflightCurl = join(preflightFixtureDir, 'curl')
  await writeFile(preflightCurl, String.raw`#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
const output = args[args.indexOf('--output') + 1]
const url = args.at(-1)
const name = url.includes('registry.npmjs.org') ? (url.endsWith('/0.11.0') ? 'npm' : 'npm-full') : url.includes('pypi.org') ? 'pypi' : 'rubygems'
const mode = process.env.FAKE_CURL_MODE
const status = mode === 'absent' ? '404' : mode === 'new-version' ? (name === 'npm' ? '404' : name === 'npm-full' ? '200' : '404') : mode === 'target-appears' ? (name === 'npm' ? '404' : name === 'npm-full' ? '200' : '404') : '200'
const fixture = mode === 'new-version' && name === 'npm-full' ? 'npm-full-old' : name
const countFile = join(process.env.FAKE_CURL_FIXTURE_DIR, name + '.count'); let count = 0; try { count = Number(readFileSync(countFile, 'utf8')) } catch {} count += 1; writeFileSync(countFile, String(count))
const selectedFixture = (mode === 'target-appears' || mode === 'foreign-recheck' || mode === 'malformed-recheck') && name === 'npm-full' ? (count >= 2 ? (mode === 'target-appears' ? 'npm-full-target' : mode === 'foreign-recheck' ? 'npm-full-foreign' : null) : 'npm-full-old') : fixture
const body = mode === 'conflict' && name === 'npm' ? '{}' : mode === 'malformed-recheck' && name === 'npm-full' && count >= 2 ? Buffer.from('{malformed') : readFileSync(join(process.env.FAKE_CURL_FIXTURE_DIR, selectedFixture + '.json'))
writeFileSync(output, body)
appendFileSync(process.env.FAKE_CURL_CALLS, name + '\n')
process.stdout.write(status)
`)
  await chmod(preflightCurl, 0o755)
  const runPreflight = async (name, mode, succeeds) => {
    const output = join(preflightFixtureDir, `${name}.json`)
    await rm(join(preflightFixtureDir, 'npm-full.count'), { force: true })
    await rm(join(preflightFixtureDir, 'npm.count'), { force: true })
    const environment = { ...process.env, PATH: `${preflightFixtureDir}:${process.env.PATH ?? ''}`, RUNNER_TEMP: preflightFixtureDir, PLAN_FILE: join(bundle, 'release-set-plan.json'), PREFLIGHT_INPUT_FILE: join(preflightFixtureDir, `${name}-input.json`), PREFLIGHT_OUTPUT_FILE: output, RELEASE_USER_AGENT, FAKE_CURL_MODE: mode, FAKE_CURL_FIXTURE_DIR: preflightFixtureDir, FAKE_CURL_CALLS: preflightCalls }
    const result = execFileAsync('bash', ['-c', `set -euo pipefail\n${preflightBlock}`], { cwd: root.pathname, env: environment })
    if (succeeds) await result
    else await assert.rejects(result)
    return output
  }
  const preflightMatch = JSON.parse(await readFile(await runPreflight('match', 'match', true), 'utf8'))
  assert.deepEqual(Object.fromEntries(Object.entries(preflightMatch.registries).map(([registry, value]) => [registry, value.state])), { npm: 'match', pypi: 'match', rubygems: 'match' })
  const preflightAbsent = JSON.parse(await readFile(await runPreflight('absent', 'absent', true), 'utf8'))
  assert.deepEqual(Object.fromEntries(Object.entries(preflightAbsent.registries).map(([registry, value]) => [registry, value.state])), { npm: 'absent', pypi: 'absent', rubygems: 'absent' })
  const preflightNewVersion = JSON.parse(await readFile(await runPreflight('new-version', 'new-version', true), 'utf8'))
  assert.equal(preflightNewVersion.registries.npm.state, 'absent')
  await runPreflight('target-appears', 'target-appears', false)
  await runPreflight('foreign-recheck', 'foreign-recheck', false)
  await runPreflight('malformed-recheck', 'malformed-recheck', false)
  await runPreflight('conflict', 'conflict', false)
  assert.equal((await readFile(preflightCalls, 'utf8')).trim().split(/\r?\n/).filter(Boolean).length, 56)
  const npmPreflightBlock = extractWorkflowRunBlock(releaseWorkflow, 'Recheck exact npm target and local upload bytes')
  const originalNpmBytes = await readFile(npmFile)
  await writeFile(npmFile, Buffer.concat([originalNpmBytes, Buffer.from('tampered-local-package-byte')]))
  const npmEffectFile = join(preflightFixtureDir, 'npm-effect.log')
  const npmDouble = join(preflightFixtureDir, 'npm')
  await writeFile(npmDouble, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$NPM_EFFECT_FILE"\n`)
  await chmod(npmDouble, 0o755)
  const tamperEnv = { ...process.env, PATH: `${preflightFixtureDir}:${process.env.PATH ?? ''}`, RUNNER_TEMP: preflightFixtureDir, PLAN_FILE: join(bundle, 'release-set-plan.json'), BUNDLE_DIR: bundle, RELEASE_USER_AGENT: RELEASE_USER_AGENT, FAKE_CURL_MODE: 'absent', FAKE_CURL_FIXTURE_DIR: preflightFixtureDir, FAKE_CURL_CALLS: preflightCalls, NPM_EFFECT_FILE: npmEffectFile, GITHUB_OUTPUT: join(preflightFixtureDir, 'npm-output') }
  await assert.rejects(execFileAsync('bash', ['-c', `set +e\n${npmPreflightBlock}\nstatus=$?\nif [ "$status" -eq 0 ]; then npm publish "$BUNDLE_DIR/elsoul-erpc-sdk-${version}.tgz"; fi\nexit "$status"`], { cwd: root.pathname, env: tamperEnv }))
  await assert.rejects(() => readFile(npmEffectFile, 'utf8'), { code: 'ENOENT' })
  await writeFile(npmFile, originalNpmBytes)
})
