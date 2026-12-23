import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { sha256Hex } from './checks.mjs'
import { observeGitHubRelease } from './github-release-observer.mjs'

test('B6 GitHub observer reads paginated releases/assets and rejects races, unsafe IDs, redirects, and incomplete sets', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b6-github-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sourceCommit = '8'.repeat(40); const releaseTag = 'non-rust-v0.11.0'; const body = '# Approved release\n'
  const bytes = { 'go-inventory.json': Buffer.from('go inventory bytes'), 'release-body.md': Buffer.from(body) }
  const assets = [
    { role: 'go-inventory', filename: 'go-inventory.json', sha256: sha256Hex(bytes['go-inventory.json']), sizeInBytes: bytes['go-inventory.json'].length },
    { role: 'release-body', filename: 'release-body.md', sha256: sha256Hex(bytes['release-body.md']), sizeInBytes: bytes['release-body.md'].length },
  ]
  const descriptor = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', releaseTag, title: 'SDK release set: non-Rust 0.11.0 / Rust 0.10.0', bodySha256: sha256Hex(body), sourceCommit, releaseId: '777', requirePublic: true, prerelease: false, assets }
  let mode = 'positive'; let tagReads = 0; let assetListCalls = 0; const methods = []; const cdnHeaders = []; const downloadCounts = new Map(); const release = { id: 777, tag_name: releaseTag, name: descriptor.title, body, draft: false, prerelease: false, target_commitish: sourceCommit }
  const server = createServer((request, response) => {
    const authenticated = Boolean(request.headers.authorization)
    const anonymous = !authenticated
    methods.push({ method: request.method, url: request.url, authorizationPresent: authenticated, cookiePresent: Boolean(request.headers.cookie) })
    const url = new URL(request.url, 'http://127.0.0.1')
    const json = payload => { const bodyBytes = Buffer.from(JSON.stringify(payload)); response.writeHead(200, { 'content-type': 'application/vnd.github+json' }); response.end(bodyBytes) }
    if (mode === 'auth-only' && anonymous) { response.writeHead(404); response.end('private'); return }
    const visibleRelease = anonymous && mode === 'public-wrong-title' ? { ...release, name: 'wrong public title' } : anonymous && mode === 'public-wrong-source' ? { ...release, target_commitish: '9'.repeat(40) } : anonymous && mode === 'public-wrong-body' ? { ...release, body: '# Wrong public body\n' } : anonymous && mode === 'public-wrong-id' ? { ...release, id: 888 } : anonymous && mode === 'public-wrong-tag' ? { ...release, tag_name: 'wrong-public-tag' } : release
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases' && url.searchParams.get('page') !== '2') { if (mode === 'absent') { json([]); return }; response.writeHead(200, { 'content-type': 'application/vnd.github+json', link: `<${mode === 'foreign-link' ? 'https://foreign.invalid' : 'https://api.github.com'}/repos/elsoul/erpc-sdk/releases?per_page=100&page=2>; rel="next"` }); response.end(JSON.stringify([{ id: 700, tag_name: 'other-tag', name: 'other', body: '', draft: true, prerelease: false, target_commitish: sourceCommit }])); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases' && url.searchParams.get('page') === '2') { const listed = mode === 'string-release-id' ? { ...visibleRelease, id: '777' } : mode === 'query-release-id' ? { ...visibleRelease, id: '777?unexpected=1' } : visibleRelease; json(mode === 'duplicate-release' ? [listed, listed] : [listed]); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777') { const value = mode === 'draft' ? { ...visibleRelease, draft: true } : mode === 'missing-state' ? { ...visibleRelease, draft: undefined, prerelease: undefined } : visibleRelease; json(value); return }
    if (url.pathname.includes('/git/ref/tags/')) { tagReads += 1; json({ ref: anonymous && mode === 'public-wrong-tag' ? 'refs/tags/wrong-public-tag' : `refs/tags/${releaseTag}`, object: { type: mode === 'tag-tree' ? 'tree' : 'commit', sha: mode === 'tag-moved' && tagReads > 1 ? '9'.repeat(40) : anonymous && mode === 'public-wrong-source' ? '9'.repeat(40) : sourceCommit } }); return }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777/assets') {
      assetListCalls += 1
      const records = assets.map((asset, index) => ({ id: 7001 + index, name: asset.filename, digest: `sha256:${asset.sha256}`, size: asset.sizeInBytes }))
      if (mode === 'missing-asset') records.pop()
      if (mode === 'string-id') records[0].id = '777'
      if (mode === 'unsafe-id') records[0].id = '9007199254740993'
      if (mode === 'query-id') records[0].id = '777?unexpected=1'
      if (mode === 'extra-name') records.push({ id: 7999, name: 'BAD\nUNTRUSTED_UPSTREAM_SECRET' })
      if (mode === 'final-digest' && assetListCalls > 1) records[0].digest = `sha256:${'f'.repeat(64)}`
      if (mode === 'final-size' && assetListCalls > 1) records[0].size += 1
      json(records); return
    }
    const assetMatch = url.pathname.match(/^\/repos\/elsoul\/erpc-sdk\/releases\/assets\/(\d+)$/)
    if (assetMatch) {
      const id = Number(assetMatch[1]); const asset = assets[id - 7001]; const count = (downloadCounts.get(id) ?? 0) + 1; downloadCounts.set(id, count)
      if (mode === 'unsafe-redirect' && count === 1) { response.writeHead(302, { location: 'https://evil.invalid/asset' }); response.end(); return }
      if ((mode === 'official-cdn-redirect' || mode === 'sibling-cdn-redirect') && count === 1) { const host = mode === 'official-cdn-redirect' ? 'release-assets.githubusercontent.com' : 'evil.release-assets.githubusercontent.com'; response.writeHead(302, { location: `https://${host}${url.pathname}` }); response.end(); return }
      const output = mode === 'changed-final' && count > 1 || anonymous && mode === 'public-changed-bytes' ? Buffer.concat([bytes[asset.filename], Buffer.from('changed')]) : bytes[asset.filename]
      response.writeHead(200, { 'content-type': 'application/octet-stream' }); response.end(output); return
    }
    response.writeHead(404); response.end('missing')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const port = server.address().port
  const request = async (url, options) => { const parsed = new URL(url); const headers = { ...options.headers }; if (parsed.hostname === 'api.github.com') headers.authorization = 'Bearer fixture-auth'; else delete headers.authorization; if (parsed.hostname === 'release-assets.githubusercontent.com') cdnHeaders.push({ host: parsed.hostname, authorizationPresent: headers.authorization !== undefined }); const local = await fetch(`http://127.0.0.1:${port}${parsed.pathname}${parsed.search}`, { method: options.method, headers, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const anonymousRequest = async (url, options) => { const local = await fetch(`http://127.0.0.1:${port}${new URL(url).pathname}${new URL(url).search}`, { method: options.method, headers: options.headers, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const observe = input => observeGitHubRelease(input, { request, anonymousRequest })
  const makeInput = name => ({ descriptor, planSha256: 'a'.repeat(64), preparation: { sourceCommit, runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'a'.repeat(64) }, observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit }, workDir: join(directory, `${name}-work`), outputFile: join(directory, `${name}.json`) })
  const noPriorDescriptor = { ...descriptor }; delete noPriorDescriptor.releaseId
  const dynamicNoPriorDescriptor = { ...noPriorDescriptor, assets: noPriorDescriptor.assets.map((asset, index) => index === 0 ? { ...asset, role: 'go-proof' } : asset) }
  const runCase = async (name, expectedFailure = false) => { downloadCounts.clear(); assetListCalls = 0; tagReads = 0; const input = makeInput(name); await mkdir(input.workDir); await writeFile(input.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const result = observe(input); if (expectedFailure) await assert.rejects(result); else return result }
  const positive = await runCase('positive'); assert.equal(positive.state, 'matching-public'); assert.equal(positive.complete, true); assert.equal(positive.assets.length, 2); assert.equal(positive.publicRead.complete, true); assert.equal(positive.publicRead.anonymous, true); assert.equal(JSON.parse(await readFile(join(directory, 'positive.json'), 'utf8')).complete, true)
  assert.ok(methods.every(item => item.method === 'GET')); assert.ok(methods.some(item => item.authorizationPresent)); assert.ok(methods.some(item => !item.authorizationPresent)); assert.ok(methods.filter(item => !item.authorizationPresent).every(item => !item.cookiePresent)); assert.ok(methods.filter(item => !item.authorizationPresent).every(item => !item.url.includes('token=')))
  mode = 'auth-only'; const authOnly = await runCase('auth-only'); assert.equal(authOnly.state, 'matching-public'); assert.equal(authOnly.complete, false); assert.equal(authOnly.publicRead.complete, false); assert.equal(authOnly.publicRead.reason, 'public-release-list-unavailable'); await assert.rejects(() => readFile(join(directory, 'auth-only.json'), 'utf8'), { code: 'ENOENT' }); mode = 'positive'
  cdnHeaders.length = 0; mode = 'official-cdn-redirect'; const officialCdn = await runCase('official-cdn-redirect'); assert.equal(officialCdn.complete, true); assert.ok(cdnHeaders.some(item => item.host === 'release-assets.githubusercontent.com' && item.authorizationPresent === false)); mode = 'sibling-cdn-redirect'; await runCase('sibling-cdn-redirect', true); mode = 'positive'
  const suppliedFlagInput = makeInput('supplied-public-flag'); suppliedFlagInput.publicRead = { releaseUrl: 'https://api.github.com/repos/elsoul/erpc-sdk/releases/777?token=untrusted', assets: [] }; await mkdir(suppliedFlagInput.workDir); await writeFile(suppliedFlagInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const suppliedFlag = await observeGitHubRelease(suppliedFlagInput, { request }); assert.equal(suppliedFlag.complete, false); assert.equal(suppliedFlag.publicRead.complete, false); assert.equal(suppliedFlag.publicRead.reason, 'anonymous-read-unavailable'); await assert.rejects(() => readFile(suppliedFlagInput.outputFile, 'utf8'), { code: 'ENOENT' })
  const suppliedUrlInput = makeInput('supplied-public-url'); suppliedUrlInput.publicRead = { releaseUrl: 'https://evil.invalid/private?token=untrusted', assets: [{ filename: 'go-proof.json', url: 'https://evil.invalid/asset?token=untrusted' }] }; await mkdir(suppliedUrlInput.workDir); await writeFile(suppliedUrlInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const suppliedUrl = await observe(suppliedUrlInput); assert.equal(suppliedUrl.complete, true); assert.equal(suppliedUrl.publicRead.complete, true); assert.equal(methods.some(item => item.url.includes('evil.invalid') || item.url.includes('token=')), false); assert.equal(JSON.parse(await readFile(suppliedUrlInput.outputFile, 'utf8')).complete, true)
  const reusedCapabilityInput = makeInput('reused-auth-capability'); reusedCapabilityInput.publicRead = { releaseUrl: 'https://api.github.com/repos/elsoul/erpc-sdk/releases/777', assets: [] }; await mkdir(reusedCapabilityInput.workDir); await writeFile(reusedCapabilityInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const reusedCapability = await observeGitHubRelease(reusedCapabilityInput, { request, anonymousRequest: request }); assert.equal(reusedCapability.complete, false); assert.equal(reusedCapability.publicRead.complete, false); assert.equal(reusedCapability.publicRead.reason, 'anonymous-read-unavailable'); await assert.rejects(() => readFile(reusedCapabilityInput.outputFile, 'utf8'), { code: 'ENOENT' })
  for (const publicMode of ['public-wrong-title', 'public-wrong-source', 'public-wrong-body', 'public-wrong-id', 'public-wrong-tag']) {
    mode = publicMode
    if (publicMode === 'public-wrong-id' || publicMode === 'public-wrong-tag') {
      const result = await runCase(publicMode); assert.equal(result.complete, false); assert.equal(result.publicRead.complete, false); await assert.rejects(() => readFile(join(directory, `${publicMode}.json`), 'utf8'), { code: 'ENOENT' })
    } else await assert.rejects(() => runCase(publicMode), error => { assert.doesNotMatch(error.message, /token|Bearer|UNTRUSTED/); return true })
  }
  mode = 'public-changed-bytes'; await assert.rejects(() => runCase('public-changed-bytes'), /public asset .* bytes mismatch/); mode = 'positive'
  mode = 'absent'; const absentInput = makeInput('expected-prior-disappeared'); await mkdir(absentInput.workDir); await writeFile(absentInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const absentRequestsBefore = methods.length; const absent = await observe(absentInput); assert.equal(absent.state, 'conflict'); assert.equal(absent.complete, false); assert.equal(methods.slice(absentRequestsBefore).some(item => item.url.endsWith('/releases/777')), false); await assert.rejects(() => readFile(absentInput.outputFile, 'utf8'), { code: 'ENOENT' }); mode = 'positive'
  const pendingInput = { ...makeInput('dynamic-pending'), requireSnapshot: true }; await mkdir(pendingInput.workDir); await writeFile(pendingInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const pending = await observe(pendingInput);
  assert.equal(pending.state, 'incomplete'); assert.equal(pending.complete, false); await assert.rejects(() => readFile(pendingInput.outputFile, 'utf8'), { code: 'ENOENT' })
  for (const flag of [undefined, false]) {
    const dynamicInput = { ...makeInput(`dynamic-flag-${flag ?? 'omitted'}`), descriptor: { ...descriptor, assets: descriptor.assets.map((asset, index) => index === 0 ? { ...asset, role: 'go-proof' } : asset) } }
    if (flag !== undefined) dynamicInput.requireSnapshot = flag
    await mkdir(dynamicInput.workDir); await writeFile(dynamicInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const dynamicResult = await observe(dynamicInput);
    assert.equal(dynamicResult.state, 'incomplete'); assert.equal(dynamicResult.complete, false); await assert.rejects(() => readFile(dynamicInput.outputFile, 'utf8'), { code: 'ENOENT' })
  }
  const discoveryInput = { ...makeInput('no-prior-discovery'), descriptor: dynamicNoPriorDescriptor }; await mkdir(discoveryInput.workDir); await writeFile(discoveryInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const discovery = await observe(discoveryInput); assert.equal(discovery.state, 'incomplete'); assert.equal(discovery.complete, false); await assert.rejects(() => readFile(discoveryInput.outputFile, 'utf8'), { code: 'ENOENT' })
  mode = 'absent'; const noPriorAbsentInput = { ...makeInput('no-prior-absence'), descriptor: noPriorDescriptor }; await mkdir(noPriorAbsentInput.workDir); await writeFile(noPriorAbsentInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); const noPriorAbsent = await observe(noPriorAbsentInput); assert.equal(noPriorAbsent.state, 'absent'); assert.equal(noPriorAbsent.complete, false); await assert.rejects(() => readFile(noPriorAbsentInput.outputFile, 'utf8'), { code: 'ENOENT' }); mode = 'positive'
  mode = 'draft'; const draft = await runCase('draft'); assert.equal(draft.state, 'matching-draft'); assert.equal(draft.complete, false)
  mode = 'missing-asset'; const partial = await runCase('missing-asset'); assert.equal(partial.state, 'matching-public'); assert.equal(partial.complete, false); assert.deepEqual(partial.missingAssets, ['release-body.md']); assert.equal(partial.publicRead.complete, false); assert.deepEqual(partial.publicRead.missingAssets, ['release-body.md'])
  mode = 'changed-final'; await runCase('changed-final', true)
  mode = 'duplicate-release'; await runCase('duplicate-release', true)
  mode = 'unsafe-id'; await runCase('unsafe-id', true)
  mode = 'unsafe-redirect'; await runCase('unsafe-redirect', true)
  mode = 'missing-state'; await runCase('missing-state', true)
  mode = 'tag-moved'; await runCase('tag-moved', true)
  mode = 'tag-tree'; await runCase('tag-tree', true)
  mode = 'foreign-link'; await runCase('foreign-link', true)
  for (const idMode of ['string-release-id', 'query-release-id']) { mode = idMode; const before = methods.length; const malformedInput = { ...makeInput(idMode), descriptor: noPriorDescriptor }; await mkdir(malformedInput.workDir); await writeFile(malformedInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); await assert.rejects(() => observe(malformedInput), /github-observe-release-ID-invalid/); assert.equal(methods.slice(before).some(item => item.url.endsWith('/releases/777')), false); await assert.rejects(() => readFile(malformedInput.outputFile, 'utf8'), { code: 'ENOENT' }) }
  mode = 'final-digest'; await runCase('final-digest', true)
  mode = 'final-size'; await runCase('final-size', true)
  mode = 'extra-name'; const redactionInput = makeInput('extra-name'); await mkdir(redactionInput.workDir); await writeFile(redactionInput.outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true })); await assert.rejects(() => observe(redactionInput), error => { assert.doesNotMatch(error.message, /BAD|UNTRUSTED_UPSTREAM_SECRET|\n/); return true }); await assert.rejects(() => readFile(redactionInput.outputFile, 'utf8'), { code: 'ENOENT' })
})

test('B6b anonymous public evidence requires the full approved asset inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b6b-inventory-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const sourceCommit = '7'.repeat(40); const releaseTag = 'non-rust-v0.11.0'; const body = '# Full approved release\n'
  const filenames = Array.from({ length: 14 }, (_, index) => `approved-asset-${String(index + 1).padStart(2, '0')}.bin`)
  const roles = ['go-proof', 'release-body', 'npm-proof', 'pypi-proof', 'rubygems-proof', 'rust-proof', 'tag-proof', 'release-set-proof-manifest', 'go-inventory', 'npm-artifact', 'pypi-wheel', 'pypi-sdist', 'rubygems-gem', 'rust-crate']
  const bytes = Object.fromEntries(filenames.map((filename, index) => [filename, Buffer.from(index === 1 ? body : `approved bytes ${index + 1}\n`)]))
  const assets = filenames.map((filename, index) => ({ role: roles[index], filename, sha256: sha256Hex(bytes[filename]), sizeInBytes: bytes[filename].length }))
  const descriptor = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', releaseTag, title: 'SDK release set: non-Rust 0.11.0 / Rust 0.10.0', bodySha256: sha256Hex(body), sourceCommit, releaseId: '777', requirePublic: true, prerelease: false, assets }
  const release = { id: 777, tag_name: releaseTag, name: descriptor.title, body, draft: false, prerelease: false, target_commitish: sourceCommit }
  const records = assets.map((asset, index) => ({ id: 8101 + index, name: asset.filename, digest: `sha256:${asset.sha256}`, size: asset.sizeInBytes }))
  let mode = 'full'; const requests = []; const downloadCounts = new Map()
  const server = createServer((request, response) => {
    const authenticated = Boolean(request.headers.authorization)
    requests.push({ method: request.method, url: request.url, authenticated, cookie: Boolean(request.headers.cookie) })
    const url = new URL(request.url, 'http://127.0.0.1')
    const json = payload => { response.writeHead(200, { 'content-type': 'application/vnd.github+json' }); response.end(JSON.stringify(payload)) }
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases') return json([release])
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777') return json(release)
    if (url.pathname.includes('/git/ref/tags/')) return json({ ref: `refs/tags/${releaseTag}`, object: { type: 'commit', sha: sourceCommit } })
    if (url.pathname === '/repos/elsoul/erpc-sdk/releases/777/assets') {
      const visible = mode === 'empty' ? [] : mode === 'partial' ? records.slice(0, -1) : records
      return json(visible)
    }
    const assetMatch = url.pathname.match(/^\/repos\/elsoul\/erpc-sdk\/releases\/assets\/(\d+)$/)
    if (assetMatch) {
      const id = Number(assetMatch[1]); const asset = assets[id - 8101]; const count = (downloadCounts.get(id) ?? 0) + 1; downloadCounts.set(id, count)
      if (!asset) { response.writeHead(404); response.end('missing'); return }
      response.writeHead(200, { 'content-type': 'application/octet-stream' }); response.end(bytes[asset.filename]); return
    }
    response.writeHead(404); response.end('missing')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close())
  const port = server.address().port
  const request = async (url, options) => { const local = await fetch(`http://127.0.0.1:${port}${new URL(url).pathname}${new URL(url).search}`, { method: options.method, headers: { ...options.headers, authorization: 'Bearer fixture-auth', cookie: 'fixture-cookie' }, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const anonymousRequest = async (url, options) => { const local = await fetch(`http://127.0.0.1:${port}${new URL(url).pathname}${new URL(url).search}`, { method: options.method, headers: options.headers, redirect: 'manual' }); return { status: local.status, headers: Object.fromEntries(local.headers.entries()), body: Buffer.from(await local.arrayBuffer()) } }
  const runCase = async name => {
    requests.length = 0; downloadCounts.clear(); const workDir = join(directory, `${name}-work`); const outputFile = join(directory, `${name}.json`); await mkdir(workDir); await writeFile(outputFile, JSON.stringify({ schemaVersion: 1, kind: 'github-public-observation', state: 'observed', complete: true }))
    const result = await observeGitHubRelease({ descriptor, planSha256: 'b'.repeat(64), preparation: { sourceCommit, runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'b'.repeat(64) }, observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit }, workDir, outputFile }, { request, anonymousRequest })
    await assert.rejects(() => readFile(outputFile, 'utf8'), { code: 'ENOENT' })
    return { result, trace: [...requests] }
  }
  const full = await runCase('full'); assert.equal(full.result.complete, false); assert.equal(full.result.publicRead.complete, true); assert.equal(full.result.publicRead.assets.length, 14); assert.ok(full.trace.some(item => item.authenticated)); assert.ok(full.trace.some(item => !item.authenticated)); assert.ok(full.trace.every(item => item.method === 'GET')); assert.ok(full.trace.filter(item => !item.authenticated).every(item => !item.cookie))
  mode = 'partial'; const partial = await runCase('partial'); assert.equal(partial.result.complete, false); assert.equal(partial.result.publicRead.complete, false); assert.deepEqual(partial.result.publicRead.missingAssets, [filenames.at(-1)]); assert.deepEqual(partial.result.publicRead.observedMissingAssets, [filenames.at(-1)]); assert.deepEqual(partial.result.publicRead.publicMissingAssets, [filenames.at(-1)])
  mode = 'empty'; const empty = await runCase('empty'); assert.equal(empty.result.complete, false); assert.equal(empty.result.publicRead.complete, false); assert.deepEqual(empty.result.publicRead.missingAssets, filenames); assert.deepEqual(empty.result.publicRead.observedMissingAssets, filenames); assert.deepEqual(empty.result.publicRead.publicMissingAssets, filenames)
})
