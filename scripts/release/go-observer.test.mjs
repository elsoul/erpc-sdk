import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { canonicalJson, sha256File, sha256Hex } from './checks.mjs'
import { observeGoModule } from './go-observer.mjs'
import { execFileAsync } from './test-support/verifier.mjs'

test('B5 Go observer binds proxy/direct receipts, ZIP inventory, and command sequence', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b5-go-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const module = 'github.com/elsoul/erpc-sdk/packages/go'; const sourceCommit = '7'.repeat(40); const sum = `h1:${Buffer.from('a'.repeat(32)).toString('base64')}`
  const makeFixture = async (version, name) => {
    const root = join(directory, name); const prefix = `${module}@${version}`; const moduleRoot = join(root, prefix)
    await mkdir(moduleRoot, { recursive: true })
    const files = { 'go.mod': `module ${module}\n\ngo 1.26.0\n`, 'LICENSE': 'MIT\n', 'LICENSES/Apache-2.0.txt': 'Apache\n', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt': 'BSD\n', 'THIRD_PARTY_NOTICES.md': 'notice\n', 'rpc.go': 'package erpc\n' }
    await mkdir(join(moduleRoot, 'LICENSES'), { recursive: true })
    for (const [file, contents] of Object.entries(files)) await writeFile(join(moduleRoot, file), contents)
    const inventoryFiles = Object.entries(files).map(([path, contents]) => ({ path, sha256: sha256Hex(contents) })); const inventory = { files: inventoryFiles, inventorySha256: sha256Hex(canonicalJson(inventoryFiles)) }
    const zipPath = join(root, `${name}.zip`); await execFileAsync('zip', ['-q', '-r', zipPath, prefix], { cwd: root })
    const infoPath = join(root, 'module.info'); const goModPath = join(root, 'module.mod'); const dirPath = join(root, 'module-dir'); await writeFile(infoPath, JSON.stringify({ Version: version, Time: '2026-10-23T00:00:00Z' })); await writeFile(goModPath, files['go.mod']); await mkdir(dirPath)
    return { root, zipPath, infoPath, goModPath, dirPath, inventory, zipSha256: await sha256File(zipPath) }
  }
  const goTool = join(directory, 'go-fixture'); const gitTool = join(directory, 'git-fixture'); const commands = []
  const runObserverCase = async options => {
    const { version, name, shouldComplete = true, rejection } = options
    const planSha256 = Object.hasOwn(options, 'planSha256') ? options.planSha256 : 'a'.repeat(64)
    const proxyOriginRef = Object.hasOwn(options, 'proxyOriginRef') ? options.proxyOriginRef : `refs/tags/packages/go/${version}`
    const directOriginRef = Object.hasOwn(options, 'directOriginRef') ? options.directOriginRef : proxyOriginRef
    const fixture = await makeFixture(version, name); const origin = { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: sourceCommit, Subdir: 'packages/go' }
    const run = async (command, args, options = {}) => {
      commands.push({ command, args, options })
      if (args[0] === '--version') return { exitCode: 0, stdout: 'Python 3.12.11\n', stderr: '' }
      if (args[0] === 'version') return { exitCode: 0, stdout: 'go version go1.26.11 linux/arm64\n', stderr: '' }
      if (args.includes('ls-remote')) return { exitCode: 0, stdout: `${sourceCommit}\trefs/tags/packages/go/${version}\n`, stderr: '' }
      if (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {
        const cacheRoot = options.env.GOMODCACHE; const receiptRoot = join(cacheRoot, 'download'); await mkdir(receiptRoot, { recursive: true }); const cacheName = version.replaceAll('.', '-'); const zip = join(receiptRoot, `${cacheName}.zip`); const info = join(receiptRoot, `${cacheName}.info`); const goMod = join(receiptRoot, `${cacheName}.mod`); const dir = join(cacheRoot, 'pkg', cacheName); await cp(fixture.zipPath, zip); await cp(fixture.infoPath, info); await cp(fixture.goModPath, goMod); await mkdir(dir, { recursive: true }); return { exitCode: 0, stdout: JSON.stringify({ Path: module, Version: version, Info: info, GoMod: goMod, Zip: zip, Dir: dir, Sum: sum, GoModSum: sum, Origin: { ...origin, Ref: options.env.GOPROXY === 'direct' ? directOriginRef : proxyOriginRef }, Reuse: false }), stderr: '' }
      }
      if (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) return { exitCode: 0, stdout: '', stderr: '' }
      if (args[0] === 'run') return { exitCode: 0, stdout: '', stderr: '' }
      throw new Error(`unexpected Go fixture command ${command} ${args.join(' ')}`)
    }
    const input = { descriptor: { module, version, tag: `packages/go/${version}`, sourceCommit, inventory: fixture.inventory }, planSha256, preparation: { sourceCommit: '8'.repeat(40), runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: planSha256 ?? 'a'.repeat(64) }, observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: '8'.repeat(40) }, workDir: join(directory, `work-${name}`), outputFile: join(directory, `receipt-${name}.json`), toolPaths: { go: goTool, git: gitTool, python3: '/usr/bin/python3' } }
    await mkdir(input.workDir)
    if (shouldComplete) {
      const receipt = await observeGoModule(input, { run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} })
      assert.equal(receipt.state, 'observed'); assert.equal(receipt.complete, true); assert.equal(receipt.proxy.sum, sum); assert.equal(receipt.direct.goModSum, sum); assert.match(receipt.proxy.runtimeVersion, /^go version go1\.26\./); assert.match(receipt.direct.runtimeVersion, /^go version go1\.26\./); assert.equal(receipt.proxy.consumerExitCode, 0); assert.equal(receipt.direct.consumerExitCode, 0); assert.deepEqual(receipt.proxy.inventory, receipt.direct.inventory); assert.ok(receipt.proxy.zipSha256)
      const persisted = JSON.parse(await readFile(input.outputFile, 'utf8'))
      assert.equal(persisted.proxy.consumerExitCode, 0); assert.equal(persisted.direct.consumerExitCode, 0)
      return { input, receipt, persisted }
    }
    await assert.rejects(() => observeGoModule(input, { run, now: (() => { let value = 0; return () => value += 1 })(), sleep: async () => {} }), rejection)
    await assert.rejects(() => readFile(input.outputFile), { code: 'ENOENT' })
  }
  for (const version of ['v1.2.3', 'v1.2.4']) {
    const result = await runObserverCase({ version, name: version.replaceAll('.', '-') })
    const runtimeCommands = commands.filter(command => command.args[0] === 'version')
    assert.equal(runtimeCommands.length, (version === 'v1.2.3' ? 2 : 4))
    assert.ok(runtimeCommands.every(command => command.options.env.GOTOOLCHAIN === 'local'))
    assert.equal(result.receipt.proxy.origin.Ref, `refs/tags/packages/go/${version}`)
    assert.equal(result.receipt.direct.origin.Ref, `refs/tags/packages/go/${version}`)
  }
  assert.equal(commands.filter(command => command.args[0] === 'mod' && command.args[1] === 'tidy').length, 4)

  const releaseCommitVersion = 'v1.2.6'
  const releaseCommitDirectRef = `refs/tags/packages/go/${releaseCommitVersion}`
  for (const [name, proxyOriginRef] of [['release-tag-proxy-ref', `refs/tags/non-rust-${releaseCommitVersion}`], ['main-proxy-ref', 'refs/heads/main']]) {
    const result = await runObserverCase({ version: releaseCommitVersion, name, proxyOriginRef, directOriginRef: releaseCommitDirectRef })
    assert.equal(result.receipt.proxy.origin.Ref, proxyOriginRef)
    assert.equal(result.receipt.direct.origin.Ref, releaseCommitDirectRef)
    assert.equal(result.persisted.proxy.origin.Ref, proxyOriginRef)
    assert.equal(result.persisted.direct.origin.Ref, releaseCommitDirectRef)
  }
  await runObserverCase({ version: releaseCommitVersion, name: 'other-release-proxy-ref', proxyOriginRef: 'refs/tags/non-rust-v1.2.5', directOriginRef: releaseCommitDirectRef, shouldComplete: false, rejection: /Go proxy origin ref mismatch/ })
  await runObserverCase({ version: releaseCommitVersion, name: 'release-tag-direct-ref', proxyOriginRef: releaseCommitDirectRef, directOriginRef: `refs/tags/non-rust-${releaseCommitVersion}`, shouldComplete: false, rejection: /Go direct origin ref mismatch/ })
  await runObserverCase({ version: releaseCommitVersion, name: 'unrelated-branch-proxy-ref', proxyOriginRef: 'refs/heads/other', directOriginRef: releaseCommitDirectRef, shouldComplete: false, rejection: /Go proxy origin ref mismatch/ })
  const missingProxyRef = await runObserverCase({ version: releaseCommitVersion, name: 'missing-proxy-ref', proxyOriginRef: undefined, directOriginRef: releaseCommitDirectRef })
  assert.equal(Object.hasOwn(missingProxyRef.receipt.proxy.origin, 'Ref'), false)
  assert.equal(Object.hasOwn(missingProxyRef.persisted.proxy.origin, 'Ref'), false)
  assert.equal(missingProxyRef.receipt.direct.origin.Ref, releaseCommitDirectRef)
  assert.equal(missingProxyRef.persisted.direct.origin.Ref, releaseCommitDirectRef)
  await runObserverCase({ version: releaseCommitVersion, name: 'null-proxy-ref', proxyOriginRef: null, directOriginRef: releaseCommitDirectRef, shouldComplete: false, rejection: /Go proxy origin ref mismatch/ })
  await runObserverCase({ version: releaseCommitVersion, name: 'missing-direct-ref', proxyOriginRef: releaseCommitDirectRef, directOriginRef: undefined, shouldComplete: false, rejection: /Go direct origin ref mismatch/ })

  const negativeFixture = await makeFixture('v1.2.5', 'negative-base')
  const negativeOrigin = { VCS: 'git', URL: 'https://github.com/elsoul/erpc-sdk', Hash: sourceCommit, Ref: 'refs/tags/packages/go/v1.2.5', Subdir: 'packages/go' }
  const makeNegativeInput = (name, inventory = negativeFixture.inventory) => ({
    descriptor: { module, version: 'v1.2.5', tag: 'packages/go/v1.2.5', sourceCommit, inventory },
    planSha256: 'a'.repeat(64),
    preparation: { sourceCommit: '8'.repeat(40), runId: '74153', runAttempt: '1', artifactId: '74171', bindingArtifactId: '74191', planSha256: 'a'.repeat(64) },
    observer: { runId: '89201', runAttempt: '1', workflowPath: '.github/workflows/release.yml', sourceCommit: '8'.repeat(40) },
    workDir: join(directory, `negative-work-${name}`),
    outputFile: join(directory, `negative-receipt-${name}.json`),
    toolPaths: { go: goTool, git: gitTool, python3: '/usr/bin/python3' },
  })
  const runNegative = async (name, { origin = negativeOrigin, reuse, moveTag = false, missingTagOnce = false, proxy404Once = false, terminalError, thrown404 = false, foreign404 = false, foreignQuery404 = false, body404 = false, requireLocalToolchain = false, requireNewerGo = false, consumerExitCode = 0, zipPath = negativeFixture.zipPath, paths = {}, expireOnRename = false, shouldComplete = false, expectedDownloads } = {}, inventory = negativeFixture.inventory) => {
    const input = makeNegativeInput(name, inventory)
    await mkdir(input.workDir)
    let tagReads = 0; let downloads = 0; let clock = 0
    const run = async (command, args, options = {}) => {
      if (args[0] === '--version') return { exitCode: 0, stdout: 'Python 3.12.11\n', stderr: '' }
      if (args[0] === 'version') return { exitCode: 0, stdout: 'go version go1.26.11 linux/arm64\n', stderr: '' }
      if (args.includes('ls-remote')) {
        tagReads += 1
        if (missingTagOnce && tagReads === 1) return { exitCode: 0, stdout: '', stderr: '' }
        const commit = moveTag && tagReads > 1 ? '8'.repeat(40) : sourceCommit
        return { exitCode: 0, stdout: `${commit}\trefs/tags/packages/go/v1.2.5\n`, stderr: '' }
      }
      if (args[0] === 'mod' && args[1] === 'download' && args[2] === '-json') {
        downloads += 1
        if (thrown404) throw new Error('TLS handshake trace id: 404')
        if (proxy404Once && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info: 404 Not Found` }), stderr: 'UNTRUSTED_NATIVE_BODY_DO_NOT_ECHO' }
        if (terminalError && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info: ${terminalError}` }), stderr: 'diagnostic id: 404' }
        if (foreign404 && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: 'example.invalid/foreign', Version: 'v1.2.5', Error: 'reading https://proxy.golang.org/example.invalid/foreign/@v/v1.2.5.info: 404 Not Found' }), stderr: '' }
        if (foreignQuery404 && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info?query=404: 404 Not Found` }), stderr: '' }
        if (body404 && downloads === 1) return { exitCode: 1, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Error: `${module}@v1.2.5: reading https://proxy.golang.org/${module}/@v/v1.2.5.info: 403 Forbidden\n\tserver response: diagnostic reference https://proxy.golang.org/${module}/@v/v1.2.5.info: 404 Not Found` }), stderr: '' }
        const cacheRoot = options.env.GOMODCACHE; const receiptRoot = join(cacheRoot, 'download'); await mkdir(receiptRoot, { recursive: true });
        const pathsForReceipt = { info: join(receiptRoot, 'module.info'), goMod: join(receiptRoot, 'module.mod'), zip: join(receiptRoot, 'module.zip'), dir: join(cacheRoot, 'module-dir') }
        await cp(negativeFixture.infoPath, pathsForReceipt.info); await cp(negativeFixture.goModPath, pathsForReceipt.goMod); await cp(zipPath, pathsForReceipt.zip); await mkdir(pathsForReceipt.dir, { recursive: true })
        if (requireNewerGo) await writeFile(join(options.cwd, 'go.mod'), `module example.invalid/newer\n\ngo 1.27\n`)
        return { exitCode: 0, stdout: JSON.stringify({ Path: module, Version: 'v1.2.5', Info: paths.info ?? pathsForReceipt.info, GoMod: paths.goMod ?? pathsForReceipt.goMod, Zip: paths.zip ?? pathsForReceipt.zip, Dir: paths.dir ?? pathsForReceipt.dir, Sum: sum, GoModSum: sum, Origin: origin, ...(reuse === undefined ? {} : { Reuse: reuse }) }), stderr: '' }
      }
      if (args[0] === 'mod' && (args[1] === 'tidy' || args[1] === 'download')) {
        if (requireLocalToolchain && options.env.GOTOOLCHAIN !== 'local') return { exitCode: 1, stdout: '', stderr: 'automatic toolchain selection sentinel' }
        if (requireNewerGo && args[1] === 'tidy') return options.env.GOTOOLCHAIN === 'local' ? { exitCode: 1, stdout: '', stderr: 'go.mod requires go >= 1.27.0 (running go1.26.11; GOTOOLCHAIN=local)' } : { exitCode: 0, stdout: '', stderr: '' }
        return { exitCode: 0, stdout: '', stderr: '' }
      }
      if (args[0] === 'run') return { exitCode: consumerExitCode, stdout: '', stderr: consumerExitCode === 0 ? '' : 'consumer failed' }
      throw new Error(`unexpected Go negative fixture command ${command} ${args.join(' ')}`)
    }
    const adapters = { run, now: () => clock, sleep: async () => {} }
    if (expireOnRename) adapters.rename = async (from, to) => { await rename(from, to); clock = 600001 }
    if (shouldComplete) {
      const receipt = await observeGoModule(input, adapters)
      assert.equal(receipt.state, 'observed'); assert.equal(receipt.complete, true); assert.equal(receipt.proxy.consumerExitCode, 0); assert.equal(receipt.direct.consumerExitCode, 0)
      if (expectedDownloads !== undefined) assert.equal(downloads, expectedDownloads)
      return receipt
    }
    await assert.rejects(() => observeGoModule(input, adapters))
    await assert.rejects(() => readFile(input.outputFile), { code: 'ENOENT' })
    if (expectedDownloads !== undefined) assert.equal(downloads, expectedDownloads)
  }
  await runNegative('wrong-origin', { origin: { ...negativeOrigin, Hash: '8'.repeat(40) } })
  const wrongInventoryFiles = negativeFixture.inventory.files.map(file => file.path === 'rpc.go' ? { ...file, sha256: '9'.repeat(64) } : file)
  await runNegative('wrong-inventory', {}, { files: wrongInventoryFiles, inventorySha256: sha256Hex(canonicalJson(wrongInventoryFiles)) })
  await runNegative('reused-cache', { reuse: true })
  await runNegative('moved-tag', { moveTag: true })
  await runNegative('consumer-failure', { consumerExitCode: 1 })
  await runNegative('missing-tag-then-visible', { missingTagOnce: true, shouldComplete: true })
  await runNegative('proxy-404-then-visible', { proxy404Once: true, expectedDownloads: 3, shouldComplete: true })
  await runNegative('terminal-403-incidental-404', { terminalError: '403 Forbidden', expectedDownloads: 1 })
  await runNegative('thrown-tls-incidental-404', { thrown404: true, expectedDownloads: 1 })
  await runNegative('foreign-module-404', { foreign404: true, expectedDownloads: 1 })
  await runNegative('foreign-query-404', { foreignQuery404: true, expectedDownloads: 1 })
  await runNegative('body-404', { body404: true, expectedDownloads: 1 })
  await runNegative('newer-go-rejected-locally', { requireNewerGo: true })
  await runNegative('toolchain-policy-observed', { requireLocalToolchain: true, shouldComplete: true })
  await runNegative('final-rename-deadline', { expireOnRename: true })
  const escapedPath = join(directory, 'escaped-module.info'); await writeFile(escapedPath, '{}')
  await runNegative('escaped-receipt-path', { paths: { info: escapedPath } })
  const symlinkZip = join(directory, 'go-symlink.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1], "w"); i=zipfile.ZipInfo("github.com/elsoul/erpc-sdk/packages/go@v1.2.5/link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i, "rpc.go"); z.close()', symlinkZip])
  await runNegative('symlink-member', { zipPath: symlinkZip })
})
