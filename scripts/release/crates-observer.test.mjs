import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { sha256File } from './checks.mjs'
import { classifyRegistryResponse, observeRustArtifact } from './crates-observer.mjs'
import { execFileAsync, hash, RELEASE_USER_AGENT } from './test-support/verifier.mjs'

test('registry classification distinguishes absent, match, conflict, yanked, malformed, and HTTP failure', () => {
  const response = JSON.stringify({
    version: { crate: 'erpc-sdk', num: '0.10.0', checksum: hash, yanked: false },
  })
  assert.deepEqual(classifyRegistryResponse({ status: 404, body: '', expectedVersion: '0.10.0', expectedChecksum: hash }), { state: 'absent' })
  assert.deepEqual(classifyRegistryResponse({ status: 200, body: response, expectedVersion: '0.10.0', expectedChecksum: hash }), { state: 'match', checksum: hash })
  assert.equal(classifyRegistryResponse({ status: 200, body: response.replace(hash, 'c'.repeat(64)), expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'conflict')
  assert.equal(classifyRegistryResponse({ status: 200, body: response.replace('false', 'true'), expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'yanked')
  assert.equal(classifyRegistryResponse({ status: 200, body: '{', expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'malformed')
  assert.equal(classifyRegistryResponse({ status: 200, body: JSON.stringify({ version: { crate: 'other', num: '0.10.0', checksum: hash, yanked: false } }), expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'malformed')
  assert.equal(classifyRegistryResponse({ status: 500, body: '', expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'http-error')
  assert.equal(classifyRegistryResponse({ status: 0, body: '', expectedVersion: '0.10.0', expectedChecksum: hash }).state, 'http-error')
})

test('B4 crates.io observer verifies redirects, bytes, and historical Rust source', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b4-rust-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sourceCommit = '5'.repeat(40)
  const rustScript = `import io, json, sys, tarfile
out, version, commit, mode = sys.argv[1:]
root = 'erpc-sdk-' + version
vcs = {'git': {'sha1': commit, 'dirty': False}, 'path_in_vcs': 'packages/rust'}
if mode == 'dirty': vcs['git']['dirty'] = True
with tarfile.open(out, 'w:gz') as archive:
    def add(name, data):
        info = tarfile.TarInfo(name); info.size = len(data); archive.addfile(info, io.BytesIO(data))
    add(root + '/Cargo.toml', ('[package]\\nname = "erpc-sdk"\\nversion = "' + version + '"\\n').encode())
    add(root + '/LICENSE', b'MIT\\n')
    add(root + '/README.md', b'# SDK\\n')
    add(root + '/src/bitcoin.rs', b'pub fn bitcoin() {}\\n')
    add(root + '/tests/bitcoin.rs', b'#[test] fn bitcoin() {}\\n')
    add(root + '/.cargo_vcs_info.json', json.dumps(vcs).encode())
`
  const makeCrate = async (version, mode = 'valid') => {
    const file = join(directory, `erpc-sdk-${version}-${mode}.crate`)
    await execFileAsync('python3', ['-c', rustScript, file, version, sourceCommit, mode])
    return { file, bytes: await readFile(file), sha256: await sha256File(file) }
  }
  const makeInput = (name, descriptor, outputName = name) => ({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit: '6'.repeat(40), runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'a'.repeat(64) }, observer: { runId: '89273', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: '6'.repeat(40) }, workDir: join(directory, `${name}-work`), outputFile: join(directory, `${outputName}.json`) })
  const valid = {}
  for (const version of ['1.2.3', '1.2.4']) {
    valid[version] = await makeCrate(version)
    valid[version].descriptor = { mode: 'publish', version, sourceCommit, sha256: valid[version].sha256, archive: { filename: `erpc-sdk-${version}.crate`, sha256: valid[version].sha256 } }
  }
  const requests = []
  let retryMetadata = false
  let retrySleeps = 0
  const request = async (url, options) => {
    requests.push({ url, headers: options.headers })
    assert.equal(options.headers['user-agent'], RELEASE_USER_AGENT)
    const version = url.match(/erpc-sdk\/(1\.2\.[34])/)?.[1] ?? url.match(/erpc-sdk-(1\.2\.[34])\.crate/)?.[1]
    const item = valid[version]
    if (url.endsWith(`/api/v1/crates/erpc-sdk/${version}`)) {
      if (retryMetadata) { retryMetadata = false; return { status: 404, headers: {}, body: Buffer.from('{}') } }
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: version, checksum: item.sha256, yanked: false } })) }
    }
    if (url === `https://crates.io/api/v1/crates/erpc-sdk/${version}/download`) return { status: 302, headers: { location: `https://static.crates.io/crates/erpc-sdk/erpc-sdk-${version}.crate` }, body: Buffer.alloc(0) }
    if (url === `https://static.crates.io/crates/erpc-sdk/erpc-sdk-${version}.crate`) return { status: 200, headers: {}, body: item.bytes }
    throw new Error(`unexpected URL ${url}`)
  }
  for (const version of ['1.2.3', '1.2.4']) {
    const input = makeInput(`positive-${version}`, valid[version].descriptor)
    await mkdir(input.workDir)
    const receipt = await observeRustArtifact(input, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} })
    assert.equal(receipt.state, 'observed')
    assert.equal(receipt.complete, true)
    assert.equal(receipt.download.redirects.length, 1)
    assert.equal(receipt.download.url, `https://static.crates.io/crates/erpc-sdk/erpc-sdk-${version}.crate`)
    assert.equal(receipt.archive.sourceCommit, sourceCommit)
  }
  retryMetadata = true
  const retryInput = makeInput('metadata-retry', valid['1.2.3'].descriptor)
  await mkdir(retryInput.workDir)
  await observeRustArtifact(retryInput, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => { retrySleeps += 1 } })
  assert.equal(retrySleeps, 1)
  const conflictInput = makeInput('metadata-conflict', { ...valid['1.2.3'].descriptor, sha256: 'f'.repeat(64), archive: { filename: 'erpc-sdk-1.2.3.crate', sha256: 'f'.repeat(64) } })
  await mkdir(conflictInput.workDir)
  await assert.rejects(() => observeRustArtifact(conflictInput, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /metadata-conflict/)
  await assert.rejects(() => readFile(conflictInput.outputFile), { code: 'ENOENT' })
  const yankedInput = makeInput('yanked', valid['1.2.3'].descriptor)
  await mkdir(yankedInput.workDir)
  await assert.rejects(() => observeRustArtifact(yankedInput, { request: async (url, options) => url.includes('/1.2.3') && url.includes('/api/') ? { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: '1.2.3', checksum: valid['1.2.3'].sha256, yanked: true } })) } : request(url, options), now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /metadata-yanked/)
  const corrupt = await makeCrate('1.2.5')
  const corruptDescriptor = { mode: 'publish', version: '1.2.5', sourceCommit, sha256: corrupt.sha256, archive: { filename: 'erpc-sdk-1.2.5.crate', sha256: corrupt.sha256 } }
  const corruptInput = makeInput('corrupt', corruptDescriptor)
  await mkdir(corruptInput.workDir)
  const corruptRequest = async url => {
    if (url.endsWith('/1.2.5')) return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: '1.2.5', checksum: corrupt.sha256, yanked: false } })) }
    if (url.includes('/download')) return { status: 302, headers: { location: 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-1.2.5.crate' }, body: Buffer.alloc(0) }
    return { status: 200, headers: {}, body: Buffer.from('corrupt') }
  }
  await assert.rejects(() => observeRustArtifact(corruptInput, { request: corruptRequest, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /digest|Archive|malformed/)
  const redirectInput = makeInput('unsafe-redirect', valid['1.2.3'].descriptor)
  await mkdir(redirectInput.workDir)
  await assert.rejects(() => observeRustArtifact(redirectInput, { request: async (url, options) => url.includes('/download') ? { status: 302, headers: { location: 'https://evil.invalid/erpc-sdk.crate' }, body: Buffer.alloc(0) } : request(url, options), now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /redirect-unsafe/)
  const dirty = await makeCrate('1.2.6', 'dirty')
  const dirtyDescriptor = { mode: 'publish', version: '1.2.6', sourceCommit, sha256: dirty.sha256, archive: { filename: 'erpc-sdk-1.2.6.crate', sha256: dirty.sha256 } }
  const dirtyInput = makeInput('dirty-vcs', dirtyDescriptor)
  await mkdir(dirtyInput.workDir)
  await assert.rejects(() => observeRustArtifact({ ...dirtyInput, descriptor: dirtyDescriptor }, { request: async url => url.endsWith('/1.2.6') ? { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ version: { crate: 'erpc-sdk', num: '1.2.6', checksum: dirty.sha256, yanked: false } })) } : url.includes('/download') ? { status: 302, headers: { location: 'https://static.crates.io/crates/erpc-sdk/erpc-sdk-1.2.6.crate' }, body: Buffer.alloc(0) } : { status: 200, headers: {}, body: dirty.bytes }, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /VCS provenance/)
  const incompleteInput = makeInput('incomplete-404', valid['1.2.3'].descriptor)
  await mkdir(incompleteInput.workDir)
  let incompleteCalls = 0
  const incomplete = await observeRustArtifact(incompleteInput, { request: async () => ({ status: 404, headers: {}, body: Buffer.from('{}') }), now: () => incompleteCalls++ < 2 ? 0 : 600001, sleep: async () => {} })
  assert.equal(incomplete.state, 'incomplete')
  assert.equal(incomplete.complete, false)
  await assert.rejects(() => readFile(incompleteInput.outputFile), { code: 'ENOENT' })
  const publishedFlagInput = makeInput('published-flag', { ...valid['1.2.3'].descriptor, published: true })
  await mkdir(publishedFlagInput.workDir)
  await assert.rejects(() => observeRustArtifact(publishedFlagInput, { request, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), /unknown field/)
})
