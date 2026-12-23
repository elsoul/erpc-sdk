import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { sha256File, sha256Hex } from './checks.mjs'
import {
  RELEASE_SET_NON_RUST_LICENSE_FILES,
  RELEASE_SET_NON_RUST_LICENSE_PROFILE,
  RELEASE_SET_NON_RUST_PROFILE,
} from './constants.mjs'
import { buildGoInventory } from './go-inventory.mjs'
import { inspectReleaseSetArtifactBytes, inspectReleaseSetRustArchiveBytes } from './package-archive.mjs'
import { copyLicenceFiles, execFileAsync, root, sha } from './test-support/verifier.mjs'

test('checkpoint A rejects malformed Rust roots/TOML/VCS and malformed Ruby containers/spec payloads', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-a-archives-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rustScript = `import io, json, sys, tarfile
out, mode = sys.argv[1:]
root = 'erpc-sdk-0.11.0'
manifest = '[package]\\nname = "erpc-sdk"\\nversion = "0.11.0"\\n' if mode != 'no-package' else '[dependencies.not_the_sdk]\\nname = "erpc-sdk"\\nversion = "0.11.0"\\n'
vcs = {'git': {'sha1': '${'c'.repeat(40)}', 'dirty': False}, 'path_in_vcs': 'packages/rust'}
if mode == 'dirty-string': vcs['git']['dirty'] = 'true'
with tarfile.open(out, 'w:gz') as archive:
    def add(name, data):
        info = tarfile.TarInfo(name); info.size = len(data); archive.addfile(info, io.BytesIO(data))
    add(root + '/Cargo.toml', manifest.encode())
    add(root + '/LICENSE', b'MIT\\n')
    add(root + '/README.md', b'# SDK\\n')
    add(root + '/.cargo_vcs_info.json', json.dumps(vcs).encode())
    if mode == 'duplicate': add(root + '/README.md', b'duplicate\\n')
    if mode == 'extra-root': add('other-root/extra.txt', b'extra\\n')
    if mode == 'symlink':
        info = tarfile.TarInfo(root + '/link'); info.type = tarfile.SYMTYPE; info.linkname = 'README.md'; archive.addfile(info)
`
  const makeRust = async mode => {
    const file = join(directory, `rust-${mode}.crate`)
    await execFileAsync('python3', ['-c', rustScript, file, mode])
    return file
  }
  const dirtyRust = await makeRust('dirty-string')
  const noPackageRust = await makeRust('no-package')
  const extraRootRust = await makeRust('extra-root')
  const duplicateRust = await makeRust('duplicate')
  const symlinkRust = await makeRust('symlink')
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: dirtyRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /VCS provenance/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: noPackageRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /package table|identity|Cargo\.toml/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: extraRootRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /exactly one/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: duplicateRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /duplicate member/)
  await assert.rejects(() => inspectReleaseSetRustArchiveBytes({ filePath: symlinkRust, version: '0.11.0', sourceCommit: 'c'.repeat(40) }), /non-regular/)

  const gemRoot = join(directory, 'gem-root')
  await mkdir(join(gemRoot, 'lib'), { recursive: true })
  await writeFile(join(gemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "0.11.0"; end\n')
  await copyLicenceFiles('ruby', gemRoot)
  await writeFile(join(gemRoot, 'README.md'), '# SDK\n')
  await writeFile(join(gemRoot, 'erpc-sdk.gemspec'), `Gem::Specification.new do |spec|
  spec.name = 'erpc-sdk'
  spec.version = '0.11.0'
  spec.summary = 'checkpoint A fixture'
  spec.authors = ['fixture']
  spec.files = Dir['lib/**/*.rb'].sort + %w[README.md ${RELEASE_SET_NON_RUST_LICENSE_FILES.join(' ')}]
  spec.require_paths = ['lib']
  spec.licenses = ['MIT', 'Apache-2.0', 'BSD-3-Clause']
end
`)
  await execFileAsync('gem', ['build', 'erpc-sdk.gemspec'], { cwd: gemRoot })
  const gem = join(directory, 'erpc-sdk-0.11.0.gem')
  await cp(join(gemRoot, 'erpc-sdk-0.11.0.gem'), gem)
  const gemFiles = ['README.md', 'lib/erpc_sdk.rb', ...RELEASE_SET_NON_RUST_LICENSE_FILES]
  const inspectGem = async filePath => inspectReleaseSetArtifactBytes({ kind: 'rubygems', filename: 'erpc-sdk-0.11.0.gem', name: 'erpc-sdk', version: '0.11.0', sha256: await sha256File(filePath), files: gemFiles }, filePath, 'c'.repeat(40))
  assert.deepEqual((await inspectGem(gem)).members.sort(), gemFiles.toSorted())
  const mutateGemScript = `import io, sys, tarfile, gzip
source, output, mode = sys.argv[1:]
with tarfile.open(source, 'r:') as outer:
    records = [(info, outer.extractfile(info).read() if info.isfile() else None) for info in outer.getmembers()]
if mode == 'extra-outer':
    info = tarfile.TarInfo('unexpected.bin'); info.size = 5; records.append((info, b'extra'))
else:
    data = next(data for info, data in records if info.name == 'data.tar.gz')
    with tarfile.open(fileobj=io.BytesIO(gzip.decompress(data)), mode='r:') as data_tar:
        members = [(info, data_tar.extractfile(info).read() if info.isfile() else None) for info in data_tar.getmembers()]
    info = tarfile.TarInfo('extra.rb'); info.size = 8; members.append((info, b'extra.rb'))
    data_buffer = io.BytesIO()
    with tarfile.open(fileobj=data_buffer, mode='w:') as data_tar:
        for info, body in members:
            info = tarfile.TarInfo(info.name); info.size = len(body or b''); data_tar.addfile(info, io.BytesIO(body) if body is not None else None)
    records = [(info, gzip.compress(data_buffer.getvalue()) if info.name == 'data.tar.gz' else body) for info, body in records]
with tarfile.open(output, 'w:') as outer:
    for info, body in records:
        info = tarfile.TarInfo(info.name); info.size = len(body or b''); outer.addfile(info, io.BytesIO(body) if body is not None else None)
`
  for (const mode of ['extra-outer', 'spec-payload']) {
    const mutated = join(directory, `gem-${mode}.gem`)
    await execFileAsync('python3', ['-c', mutateGemScript, gem, mutated, mode])
    await assert.rejects(() => inspectGem(mutated), /outer member|specification\/data|mismatch/)
  }
})

test('B1 synthetic npm archive inspection covers two future versions from actual bytes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-future-npm-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const version of ['0.11.0', '1.2.3']) {
    const packageRoot = join(directory, `root-${version}`)
    await mkdir(join(packageRoot, 'package', 'dist'), { recursive: true })
    await writeFile(join(packageRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version, main: 'dist/index.js', license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
    await cp(new URL('../../packages/typescript/LICENSE', import.meta.url), join(packageRoot, 'package', 'LICENSE'))
    await mkdir(join(packageRoot, 'package', 'LICENSES'), { recursive: true })
    await cp(new URL('../../packages/typescript/LICENSES/Apache-2.0.txt', import.meta.url), join(packageRoot, 'package', 'LICENSES', 'Apache-2.0.txt'))
    await cp(new URL('../../packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(packageRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
    await cp(new URL('../../packages/typescript/THIRD_PARTY_NOTICES.md', import.meta.url), join(packageRoot, 'package', 'THIRD_PARTY_NOTICES.md'))
    await writeFile(join(packageRoot, 'package', 'README.md'), `# ${version}\n`)
    await writeFile(join(packageRoot, 'package', 'dist', 'index.js'), 'module.exports = {}\n')
    const archive = join(directory, `elsoul-erpc-sdk-${version}.tgz`)
    await execFileAsync('tar', ['-czf', archive, '-C', packageRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
    const files = ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/LICENSES', 'package/LICENSES/Apache-2.0.txt', 'package/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'package/THIRD_PARTY_NOTICES.md', 'package/dist/index.js', 'package/package.json']
    const descriptor = { kind: 'npm', filename: `elsoul-erpc-sdk-${version}.tgz`, name: '@elsoul/erpc-sdk', version, sha256: sha256Hex(await readFile(archive)), files }
    const inspected = await inspectReleaseSetArtifactBytes(descriptor, archive, 'a'.repeat(40))
    assert.equal(inspected.sha256, descriptor.sha256)
    assert.deepEqual(inspected.members.slice().sort(), files.slice().sort())
  }
})

test('future profile binds exact source bytes, Python metadata paths, and the Go inventory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-profile-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const npmRoot = join(directory, 'npm-root')
  await mkdir(join(npmRoot, 'package', 'dist'), { recursive: true })
  await writeFile(join(npmRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version: '0.12.0', license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
  await cp(new URL('../../packages/typescript/LICENSE', import.meta.url), join(npmRoot, 'package', 'LICENSE'))
  await mkdir(join(npmRoot, 'package', 'LICENSES'), { recursive: true })
  await cp(new URL('../../packages/typescript/LICENSES/Apache-2.0.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'))
  await cp(new URL('../../packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../../packages/typescript/THIRD_PARTY_NOTICES.md', import.meta.url), join(npmRoot, 'package', 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(npmRoot, 'package', 'README.md'), '# SDK\n')
  await writeFile(join(npmRoot, 'package', 'dist', 'index.js'), 'module.exports = {}\n')
  const npmFile = join(directory, 'elsoul-erpc-sdk-0.12.0.tgz')
  const npmFiles = ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/LICENSES', 'package/LICENSES/Apache-2.0.txt', 'package/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'package/THIRD_PARTY_NOTICES.md', 'package/dist/index.js', 'package/package.json']
  await execFileAsync('tar', ['-czf', npmFile, '-C', npmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const npmDescriptor = { kind: 'npm', filename: 'elsoul-erpc-sdk-0.12.0.tgz', name: '@elsoul/erpc-sdk', version: '0.12.0', profile: RELEASE_SET_NON_RUST_PROFILE, sha256: await sha256File(npmFile), files: npmFiles }
  assert.equal((await inspectReleaseSetArtifactBytes(npmDescriptor, npmFile, sha)).sourceCommit, sha)
  await writeFile(join(npmRoot, 'package', 'LICENSE'), 'MIT License\n')
  await writeFile(join(npmRoot, 'package', 'THIRD_PARTY_NOTICES.md'), 'aa9ba2c13b2a9348059b38110e64af39849a0377\nproto/sui/rpc/v2/ledger_service.proto\n')
  await execFileAsync('tar', ['-czf', npmFile, '-C', npmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const weakNpmDescriptor = { ...npmDescriptor, sha256: await sha256File(npmFile) }
  await assert.rejects(() => inspectReleaseSetArtifactBytes(weakNpmDescriptor, npmFile, sha), /original MIT|provenance notice/)

  const wheel = join(directory, 'erpc_sdk-0.12.0-py3-none-any.whl')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; wheel,license,apache,bsd,notice=sys.argv[1:]; z=zipfile.ZipFile(wheel,"w"); z.writestr("erpc_sdk/__init__.py", "__version__ = \\"0.12.0\\"\\n"); z.writestr("erpc_sdk-0.12.0.dist-info/METADATA", "Metadata-Version: 2.4\\nName: erpc-sdk\\nVersion: 0.12.0\\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\\nLicense-File: nonexistent-1\\nLicense-File: nonexistent-2\\nLicense-File: nonexistent-3\\nLicense-File: nonexistent-4\\n"); z.write(license, "erpc_sdk-0.12.0.dist-info/LICENSE"); z.write(apache, "erpc_sdk-0.12.0.dist-info/LICENSES/Apache-2.0.txt"); z.write(bsd, "erpc_sdk-0.12.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt"); z.write(notice, "erpc_sdk-0.12.0.dist-info/THIRD_PARTY_NOTICES.md"); z.close()', wheel, join(root.pathname, 'packages/python/LICENSE'), join(root.pathname, 'packages/python/LICENSES/Apache-2.0.txt'), join(root.pathname, 'packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt'), join(root.pathname, 'packages/python/THIRD_PARTY_NOTICES.md')])
  const wheelFiles = ['erpc_sdk/__init__.py', 'erpc_sdk-0.12.0.dist-info/METADATA', 'erpc_sdk-0.12.0.dist-info/LICENSE', 'erpc_sdk-0.12.0.dist-info/LICENSES/Apache-2.0.txt', 'erpc_sdk-0.12.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'erpc_sdk-0.12.0.dist-info/THIRD_PARTY_NOTICES.md']
  const weakWheelDescriptor = { kind: 'pypi-wheel', filename: 'erpc_sdk-0.12.0-py3-none-any.whl', name: 'erpc-sdk', version: '0.12.0', profile: RELEASE_SET_NON_RUST_PROFILE, sha256: await sha256File(wheel), files: wheelFiles }
  await assert.rejects(() => inspectReleaseSetArtifactBytes(weakWheelDescriptor, wheel, sha), /License-File/)

  const goRoot = join(directory, 'go-future')
  await cp(new URL('../../packages/go', import.meta.url), goRoot, { recursive: true })
  assert.equal((await buildGoInventory(goRoot)).files.some(file => file.path === 'LICENSES/Apache-2.0.txt'), true)
  await writeFile(join(goRoot, 'LICENSE'), '')
  await writeFile(join(goRoot, 'THIRD_PARTY_NOTICES.md'), 'aa9ba2c13b2a9348059b38110e64af39849a0377\nproto/sui/rpc/v2/ledger_service.proto\nproto/google/protobuf/timestamp.proto\n')
  await assert.rejects(() => buildGoInventory(goRoot), /not bound to the current source/)
  const bareGo = join(directory, 'go-without-licences')
  await mkdir(bareGo)
  await cp(new URL('../../packages/go/LICENSE', import.meta.url), join(bareGo, 'LICENSE'))
  await cp(new URL('../../packages/go/go.mod', import.meta.url), join(bareGo, 'go.mod'))
  await assert.rejects(() => buildGoInventory(bareGo), /Go inventory is missing LICENSES\/Apache-2\.0\.txt/)
})
