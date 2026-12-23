import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { sha256Hex } from './checks.mjs'
import { RELEASE_SET_NON_RUST_LICENSE_FILES, RELEASE_SET_NON_RUST_LICENSE_PROFILE } from './constants.mjs'
import { observePyPIRelease } from './pypi-observer.mjs'
import { copyLicenceFiles, execFileAsync } from './test-support/verifier.mjs'

test('B2 PyPI observer executes wheel/sdist byte, attestation, partial, and consumer paths', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b2-pypi-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const pythonPath = (await execFileAsync('which', ['python3'])).stdout.trim()
  const wheel = join(directory, 'erpc_sdk-1.2.3-py3-none-any.whl'); const sdist = join(directory, 'erpc_sdk-1.2.3.tar.gz')
  const coreMetadata = `Metadata-Version: 2.4\nName: erpc-sdk\nVersion: 1.2.3\nLicense-Expression: ${RELEASE_SET_NON_RUST_LICENSE_PROFILE}\n${RELEASE_SET_NON_RUST_LICENSE_FILES.map(file => `License-File: ${file}\n`).join('')}`
  const wheelRoot = join(directory, 'wheel-root'); const distInfo = join(wheelRoot, 'erpc_sdk-1.2.3.dist-info')
  await copyLicenceFiles('python', distInfo); await writeFile(join(distInfo, 'METADATA'), coreMetadata)
  await mkdir(join(wheelRoot, 'erpc_sdk')); await writeFile(join(wheelRoot, 'erpc_sdk', '__init__.py'), "__version__ = '1.2.3'\n")
  await execFileAsync('zip', ['-q', '-D', '-r', wheel, '.'], { cwd: wheelRoot })
  const sdistRoot = join(directory, 'sdist-root', 'erpc_sdk-1.2.3')
  await copyLicenceFiles('python', sdistRoot); await writeFile(join(sdistRoot, 'PKG-INFO'), coreMetadata); await writeFile(join(sdistRoot, 'erpc_sdk.py'), '__version__ = "1.2.3"\n')
  await execFileAsync('tar', ['-czf', sdist, '-C', join(directory, 'sdist-root'), 'erpc_sdk-1.2.3'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const wheelBytes = await readFile(wheel); const sdistBytes = await readFile(sdist); const wheelSha = sha256Hex(wheelBytes); const sdistSha = sha256Hex(sdistBytes)
  const wheelDescriptor = { kind: 'pypi-wheel', filename: 'erpc_sdk-1.2.3-py3-none-any.whl', name: 'erpc-sdk', version: '1.2.3', sha256: wheelSha, files: ['erpc_sdk/__init__.py', 'erpc_sdk-1.2.3.dist-info/METADATA', ...RELEASE_SET_NON_RUST_LICENSE_FILES.map(file => `erpc_sdk-1.2.3.dist-info/${file}`)] }
  const sdistDescriptor = { kind: 'pypi-sdist', filename: 'erpc_sdk-1.2.3.tar.gz', name: 'erpc-sdk', version: '1.2.3', sha256: sdistSha, files: ['erpc_sdk-1.2.3', 'erpc_sdk-1.2.3/LICENSES', 'erpc_sdk-1.2.3/PKG-INFO', 'erpc_sdk-1.2.3/erpc_sdk.py', ...RELEASE_SET_NON_RUST_LICENSE_FILES.map(file => `erpc_sdk-1.2.3/${file}`)] }
  const base = 'https://files.pythonhosted.org/packages/test/'; const metadata = { info: { name: 'erpc-sdk', version: '1.2.3' }, urls: [{ filename: wheelDescriptor.filename, url: `${base}${wheelDescriptor.filename}`, packagetype: 'bdist_wheel', yanked: false, digests: { sha256: wheelSha } }, { filename: sdistDescriptor.filename, url: `${base}${sdistDescriptor.filename}`, packagetype: 'sdist', yanked: false, digests: { sha256: sdistSha } }] }
  const sourceCommit = '4'.repeat(40); const invocation = 'https://github.com/elsoul/erpc-sdk/actions/runs/39871872971/attempts/1'; const claims = { claims: Object.fromEntries([[8, 'https://token.actions.githubusercontent.com'], [9, 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main'], [10, sourceCommit], [12, 'https://github.com/elsoul/erpc-sdk'], [13, sourceCommit], [14, 'refs/heads/main'], [15, '1429568627'], [18, 'https://github.com/elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main'], [19, sourceCommit], [20, 'workflow_dispatch'], [21, invocation]].map(([key, value]) => [`1.3.6.1.4.1.57264.1.${key}`, value])), publisher: { kind: 'GitHub', repository: 'elsoul/erpc-sdk', workflow: 'release.yml', environment: 'pypi' } }
  let partialMode = false; let sdistOnly = false; let retryDownload = false; const retryStatuses = []; const request = async url => {
    if (url.endsWith('/json')) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(partialMode ? { ...metadata, urls: [sdistOnly ? metadata.urls[1] : metadata.urls[0]] } : metadata)) }
    if (url.endsWith('.whl')) { const status = retryDownload ? 404 : 200; if (retryDownload) retryDownload = false; retryStatuses.push(status); return { status, headers: {}, body: status === 200 ? wheelBytes : Buffer.from('{}') } }
    if (url.endsWith('.tar.gz')) return { status: 200, headers: {}, body: sdistBytes }
    return { status: 200, headers: {}, body: Buffer.from('{}') }
  }
  const run = async (command, args, options = {}) => {
    if (args[0] === '--version') return { exitCode: 0, stdout: 'Python 3.12.11\n', stderr: '' }
    if (args[0] === '-m' && args[1] === 'pypi_attestations') return { exitCode: 0, stdout: '', stderr: '' }
    if (args[0] === '-c' && args[1]?.includes('import sys,importlib.metadata')) return { exitCode: 0, stdout: '3.12.11\n0.0.30\n50.0.2\n', stderr: '' }
    if (args[0] === '-c' && args[1]?.includes('Provenance')) { const filename = args.at(-2).includes('whl') ? wheelDescriptor.filename : sdistDescriptor.filename; return { exitCode: 0, stdout: JSON.stringify({ ...claims, subject: { name: filename, digest: { sha256: filename.endsWith('.whl') ? wheelSha : sdistSha } } }), stderr: '' } }
    if (args[0] === '-m' && args[1] === 'venv') { await mkdir(join(args[2], 'bin'), { recursive: true }); await mkdir(join(args[2], 'lib', 'python3.12', 'site-packages', 'erpc_sdk'), { recursive: true }); await writeFile(join(args[2], 'lib', 'python3.12', 'site-packages', 'erpc_sdk', '__init__.py'), '__version__ = "1.2.3"\n'); return { exitCode: 0, stdout: '', stderr: '' } }
    if (args[0] === '-m' && args[1] === 'build' && args.includes('--version')) return { exitCode: 0, stdout: 'build 1.6.0\n', stderr: '' }
    if (args[0] === '-m' && args[1] === 'build') { const outdir = args[args.indexOf('--outdir') + 1]; await cp(wheel, join(outdir, wheelDescriptor.filename)); return { exitCode: 0, stdout: '', stderr: '' } }
    if (args[0] === '-c' && args[1]?.includes('import erpc_sdk')) return { exitCode: 0, stdout: JSON.stringify({ origin: join(command, '..', '..', 'lib', 'python3.12', 'site-packages', 'erpc_sdk', '__init__.py'), version: '1.2.3' }) + '\n', stderr: '' }
    return { exitCode: 0, stdout: '', stderr: '' }
  }
  const publisher = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', sourceCommit, workflowPath: '.github/workflows/release.yml', ref: 'refs/heads/main', event: 'workflow_dispatch', environment: 'pypi', publisherRunId: '39871872971', publisherAttempt: '1' }
  const makeInput = (name, descriptors = { 'pypi-wheel': wheelDescriptor, 'pypi-sdist': sdistDescriptor }) => ({ descriptors, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', planSha256: 'a'.repeat(64) }, publishers: { [wheelDescriptor.filename]: publisher, [sdistDescriptor.filename]: publisher }, observer: { runId: '9001', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: 'b'.repeat(40) }, workDir: join(directory, `${name}-work`), outputFile: join(directory, `${name}.json`), toolPaths: { python: pythonPath } })
  await mkdir(join(directory, 'complete-work')); const receipt = await observePyPIRelease(makeInput('complete'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }); assert.equal(receipt.state, 'observed'); assert.equal(receipt.files.length, 2)
  partialMode = true; await mkdir(join(directory, 'partial-work')); const partial = await observePyPIRelease(makeInput('partial'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }); assert.equal(partial.state, 'partial'); await assert.rejects(() => readFile(join(directory, 'partial.json'), 'utf8'), { code: 'ENOENT' })
  const approvedWheelSha = metadata.urls[0].digests.sha256
  metadata.urls[0].digests.sha256 = 'f'.repeat(64)
  await mkdir(join(directory, 'conflict-work'))
  await assert.rejects(() => observePyPIRelease(makeInput('conflict'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /metadata digest conflicts/)
  metadata.urls[0].digests.sha256 = approvedWheelSha
  sdistOnly = true; await mkdir(join(directory, 'sdist-only-work')); const sdistPartial = await observePyPIRelease(makeInput('sdist-only'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }); assert.equal(sdistPartial.state, 'partial'); assert.equal(sdistPartial.consumers.sdist.exitCode, 0)
  sdistOnly = false; partialMode = false; await mkdir(join(directory, 'missing-publisher-work')); await assert.rejects(() => observePyPIRelease({ ...makeInput('missing-publisher'), publishers: { [sdistDescriptor.filename]: publisher } }, { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /publisher-context-missing/)
  retryDownload = true; retryStatuses.length = 0; let retrySleeps = 0; await mkdir(join(directory, 'retry-work')); const retryReceipt = await observePyPIRelease(makeInput('retry'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => { retrySleeps += 1 } }); assert.equal(retryReceipt.state, 'observed'); assert.deepEqual(retryStatuses, [404, 200]); assert.equal(retrySleeps >= 1, true)
  partialMode = true; let fileSleeps = 0; await mkdir(join(directory, 'second-file-work')); const waited = await observePyPIRelease({ ...makeInput('second-file'), waitForAllFiles: true }, { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => { fileSleeps += 1; partialMode = fileSleeps < 2 } }); assert.equal(waited.state, 'observed'); assert.equal(fileSleeps, 2)
  partialMode = true; let clock = 0; await mkdir(join(directory, 'no-second-file-work')); const gaveUp = await observePyPIRelease({ ...makeInput('no-second-file'), waitForAllFiles: true }, { request, run, now: () => clock, sleep: async milliseconds => { clock += milliseconds } }); assert.equal(gaveUp.state, 'partial'); assert.equal(clock, 300_000); partialMode = false
  claims.claims['1.3.6.1.4.1.57264.1.23'] = 'npm'; await mkdir(join(directory, 'wrong-environment-work')); await assert.rejects(() => observePyPIRelease(makeInput('wrong-environment'), { request, run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /environment claim/)
})
