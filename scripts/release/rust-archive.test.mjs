import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { sha256File, sha256Hex } from './checks.mjs'
import { CURRENT_RUST_VERSION } from './constants.mjs'
import {
  RUST_011_CLIENT_MODULES,
  RUST_011_LICENSE_HASHES,
  RUST_011_REQUIRED_EXAMPLES,
  RUST_011_REQUIRED_TESTS,
  RUST_011_SUI_MEMBERS,
  RUST_ARCHIVE_PROFILES,
  RUST_SOURCE_LICENSE_HASHES,
} from './rust-archive-profiles.mjs'
import { inspectRust011Archive } from './rust-archive.mjs'
import { execFileAsync } from './test-support/verifier.mjs'

const SWQOS_ONLY_MEMBERS = Object.freeze(['src/swqos', 'src/generated/swqos.rs', 'examples/swqos_quickstart.rs', 'tests/swqos.rs', 'tests/support/swqos_entry.rs'])
const AUTO_DISCOVERY_OFF = 'autolib = false\nautobins = false\nautoexamples = false\nautotests = false\nautobenches = false'

// Cargo's own rule (Cargo Book, "Target auto-discovery"): a direct `*.rs` file
// or a `<name>/main.rs` is a target; `<dir>/<other>.rs` is not.
const cargoDiscoveredTargets = async (crateRoot, directory) => {
  const found = []
  for (const entry of await readdir(join(crateRoot, directory), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.rs')) found.push({ name: entry.name.slice(0, -'.rs'.length), path: `${directory}/${entry.name}` })
    if (entry.isDirectory()) {
      try { await stat(join(crateRoot, directory, entry.name, 'main.rs')); found.push({ name: entry.name, path: `${directory}/${entry.name}/main.rs` }) } catch {}
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path))
}

// version '0.12.0' builds the published archive (Prost 0.14.4, no swqos);
// CURRENT_RUST_VERSION builds this tree's crate (Prost 0.14.6, swqos).
const makeRust011ArchiveFixture = async (t, options = {}) => {
  const version = options.version ?? '0.12.0'
  const published = version !== CURRENT_RUST_VERSION
  const prostPin = published ? '=0.14.4' : '=0.14.6'
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-rust-011-archive-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const rootName = `erpc-sdk-${version}`
  const crateRoot = join(directory, rootName)
  await cp(new URL('../../packages/rust/', import.meta.url), crateRoot, { recursive: true })
  await cp(new URL('../../Cargo.lock', import.meta.url), join(crateRoot, 'Cargo.lock'))
  const sourceCommit = 'c'.repeat(40)
  let sourceManifest
  if (published) {
    // Exercise the released archive, even when today's development crate has new dependencies.
    sourceManifest = await readFile(new URL('../tests/fixtures/erpc-sdk-0.12.0.Cargo.toml.orig', import.meta.url), 'utf8')
    await cp(new URL('../tests/fixtures/erpc-sdk-0.12.0.THIRD_PARTY_NOTICES.md', import.meta.url), join(crateRoot, 'THIRD_PARTY_NOTICES.md'))
    for (const member of SWQOS_ONLY_MEMBERS) await rm(join(crateRoot, member), { recursive: true, force: true })
    // The published profiles still list src/price.rs; this tree no longer has it.
    await writeFile(join(crateRoot, 'src/price.rs'), '// placeholder for the published price module\n')
    const lock = await readFile(join(crateRoot, 'Cargo.lock'), 'utf8')
    await writeFile(join(crateRoot, 'Cargo.lock'), lock.replace(`name = "erpc-sdk"\nversion = "${CURRENT_RUST_VERSION}"`, `name = "erpc-sdk"\nversion = "${version}"`))
  } else {
    sourceManifest = await readFile(join(crateRoot, 'Cargo.toml'), 'utf8')
  }
  await writeFile(join(crateRoot, 'Cargo.toml.orig'), sourceManifest)
  await writeFile(join(crateRoot, '.cargo_vcs_info.json'), `${JSON.stringify({ git: options.omitDirty ? { sha1: sourceCommit } : { sha1: sourceCommit, dirty: false }, path_in_vcs: 'packages/rust' })}\n`)
  const targetTables = [
    '[lib]\nname = "erpc_sdk"\npath = "src/lib.rs"\n',
    ...(await cargoDiscoveredTargets(crateRoot, 'examples')).map(target => `[[example]]\nname = "${target.name}"\npath = "${target.path}"\n`),
    ...(await cargoDiscoveredTargets(crateRoot, 'tests')).map(target => `[[test]]\nname = "${target.name}"\npath = "${target.path}"\n`),
    ...(options.extraTestTables ?? []),
  ].join('\n')
  const autoOffSource = sourceManifest.replace('publish = ["crates-io"]', `publish = ["crates-io"]\n${AUTO_DISCOVERY_OFF}`)
  const normalized = autoOffSource
    .replace(/^prost = \{[^\n]+\}\n/m, '')
    .replace(/^prost-types = \{[^\n]+\}\n/m, '')
    .concat(`\n[dependencies.prost]\nversion = "${prostPin}"\nfeatures = ["derive", "std"]\ndefault-features = false\n\n[dependencies.prost-types]\nversion = "${prostPin}"\nfeatures = ["std"]\ndefault-features = false\n\n`, targetTables)
  let normalizedAllStrings = normalized
  if (options.normalizeAllStrings) {
    const dependencyEmitter = String.raw`import json, sys, tomllib
document = tomllib.loads(sys.argv[1])
def value(value):
    if isinstance(value, bool): return 'true' if value else 'false'
    if isinstance(value, list): return json.dumps(value, separators=(',', ':'))
    return json.dumps(value)
for section in ('dependencies', 'dev-dependencies', 'build-dependencies'):
    for name, entry in sorted(document.get(section, {}).items()):
        print(f'[{section}.{name}]')
        if isinstance(entry, str): entry = {'version': entry}
        for key, item in entry.items(): print(f'{key} = {value(item)}')
        print()`
    const emitted = (await execFileAsync('python3', ['-c', dependencyEmitter, sourceManifest])).stdout
    const dependencyStart = sourceManifest.indexOf('\n[dependencies]\n')
    const lintStart = sourceManifest.indexOf('\n[lints.rust]\n')
    normalizedAllStrings = `${autoOffSource.slice(0, autoOffSource.indexOf('\n[dependencies]\n'))}\n${emitted}\n${sourceManifest.slice(lintStart + 1)}\n${targetTables}`
  }
  await writeFile(join(crateRoot, 'Cargo.toml'), normalizedAllStrings)
  const archive = join(directory, `${rootName}.crate`)
  const writeArchive = async (includeRoot = options.includeRoot === true) => {
    const script = String.raw`from pathlib import Path
import sys, tarfile
archive, directory, root_name, include_root = sys.argv[1:]
directory_path = Path(directory)
root_path = directory_path / root_name
with tarfile.open(archive, 'w:gz', format=tarfile.USTAR_FORMAT) as output:
    if include_root == '1':
        info = tarfile.TarInfo(root_name)
        info.type = tarfile.DIRTYPE
        output.addfile(info)
    for path in sorted(root_path.rglob('*')):
        relative = path.relative_to(directory_path).as_posix()
        info = output.gettarinfo(str(path), arcname=relative)
        if info.isreg():
            with path.open('rb') as contents:
                output.addfile(info, contents)
        else:
            output.addfile(info)`
    await execFileAsync('python3', ['-c', script, archive, directory, rootName, includeRoot ? '1' : '0'])
  }
  await writeArchive()
  const archiveList = (await execFileAsync('tar', ['-tzf', archive])).stdout
  const packageList = (await execFileAsync('find', [crateRoot, '-type', 'f'])).stdout
    .split(/\r?\n/).filter(Boolean).map(path => path.slice(crateRoot.length + 1)).join('\n') + '\n'
  const archiveSha256 = await sha256File(archive)
  const manifest = await readFile(join(crateRoot, 'Cargo.toml'), 'utf8')
  const vcsInfo = await readFile(join(crateRoot, '.cargo_vcs_info.json'), 'utf8')
  return { directory, version, rootName, crateRoot, archive, archiveList, packageList, archiveSha256, manifest, vcsInfo, sourceCommit, writeArchive }
}

test('Rust 0.11 archive control reads genuine bytes and records full licence/module evidence', async t => {
  const fixture = await makeRust011ArchiveFixture(t)
  const evidence = await inspectRust011Archive({
    filePath: fixture.archive,
    packageList: fixture.packageList,
    archiveList: fixture.archiveList,
    suppliedManifest: fixture.manifest,
    suppliedVcsInfo: fixture.vcsInfo,
    expectedVersion: '0.12.0',
    expectedCommit: fixture.sourceCommit,
    expectedArchiveSha256: fixture.archiveSha256,
  })
  assert.equal(evidence.sha256, fixture.archiveSha256)
  assert.equal(evidence.licenseProfile, 'MIT AND Apache-2.0')
  assert.deepEqual(evidence.licenseHashes, RUST_011_LICENSE_HASHES)
  assert.deepEqual(evidence.clientModules, RUST_011_CLIENT_MODULES.map(module => `src/${module}.rs`))
  assert.deepEqual(evidence.suiMembers, [...RUST_011_SUI_MEMBERS])
  assert.deepEqual(evidence.examples, [...RUST_011_REQUIRED_EXAMPLES])
  assert.deepEqual(evidence.tests, [...RUST_011_REQUIRED_TESTS])
  for (const member of [`${fixture.rootName}/LICENSES/Apache-2.0.txt`, `${fixture.rootName}/THIRD_PARTY_NOTICES.md`, `${fixture.rootName}/src/sui_proto.rs`]) assert.ok(evidence.members.includes(member))
})

test('Rust 0.11 archive control accepts Cargo-shaped no-directory, lock, normalized-table, and omitted-dirty conventions', async t => {
  for (const options of [{}, { omitDirty: true }, { normalizeAllStrings: true }]) {
    const fixture = await makeRust011ArchiveFixture(t, options)
    await inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit })
  }
})

test('released Rust archive profiles reject later development Prost pins', async t => {
  const fixture = await makeRust011ArchiveFixture(t)
  for (const member of ['Cargo.toml', 'Cargo.toml.orig']) {
    const path = join(fixture.crateRoot, member)
    const historical = await readFile(path, 'utf8')
    assert.ok(historical.includes('=0.14.4'))
    await writeFile(path, historical.replaceAll('=0.14.4', '=0.14.6'))
    await fixture.writeArchive()
    await assert.rejects(() => inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit }), /Prost version is not exact/)
    await writeFile(path, historical)
  }
})

test('Rust 0.11 archive target policy accepts inferred defaults and rejects unsupported target kinds', async t => {
  for (const mutate of [
    async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[lib]\npath = "src/lib.rs"\n\n[[test]]\nname = "base"\n`)
    },
  ]) {
    const fixture = await makeRust011ArchiveFixture(t)
    await mutate(fixture)
    await fixture.writeArchive()
    await inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit })
  }
  const cases = [
    ['normalized proc-macro', async fixture => { const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('path = "src/lib.rs"', 'path = "src/lib.rs"\nproc-macro = true')) }],
    ['normalized crate-type', async fixture => { const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('path = "src/lib.rs"', 'path = "src/lib.rs"\ncrate-type = ["cdylib"]')) }],
    ['original autolib disabled', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('publish = ["crates-io"]', 'autolib = false\npublish = ["crates-io"]')) }],
    ['original autotests disabled', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('publish = ["crates-io"]', 'autotests = false\npublish = ["crates-io"]')) }],
    ['original build script', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('publish = ["crates-io"]', 'build = "build.rs"\npublish = ["crates-io"]')) }],
    ['original binary target', async fixture => { const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8'); await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[[bin]]\nname = "extra_binary"\npath = "examples/basic.rs"\n`) }],
  ]
  for (const [label, mutate] of cases) {
    const fixture = await makeRust011ArchiveFixture(t)
    await mutate(fixture)
    await fixture.writeArchive()
    await assert.rejects(() => inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit }), /unsupported|disables|binary|build-script/)
  }
})

test('Rust 0.11 archive control rejects changed licence bytes, links, missing Sui projection, and dirty VCS', async t => {
  const cases = [
    ['wrong licence bytes', async fixture => { await writeFile(join(fixture.crateRoot, 'LICENSE'), 'MIT\nchanged\n') }],
    ['link member', async fixture => { await symlink('lib.rs', join(fixture.crateRoot, 'src', 'link.rs')) }],
    ['missing Sui projection', async fixture => { await rm(join(fixture.crateRoot, 'src', 'sui_proto.rs')) }],
    ['missing library entrypoint', async fixture => { await rm(join(fixture.crateRoot, 'src', 'lib.rs')) }],
    ['missing support source', async fixture => { await rm(join(fixture.crateRoot, 'src', 'config.rs')) }],
    ['dirty VCS', async fixture => { await writeFile(join(fixture.crateRoot, '.cargo_vcs_info.json'), `${JSON.stringify({ git: { sha1: fixture.sourceCommit, dirty: true }, path_in_vcs: 'packages/rust' })}\n`) }],
    ['duplicate TOML license', async fixture => {
      const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('license = "MIT AND Apache-2.0"', 'license = "MIT AND Apache-2.0"\nlicense = "MIT OR Apache-2.0"'))
    }],
    ['license string spoof', async fixture => {
      const manifest = await readFile(join(fixture.crateRoot, 'Cargo.toml'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml'), manifest.replace('license = "MIT AND Apache-2.0"', 'license = "MIT OR Apache-2.0"').replace('description = "Async multi-network Rust SDK for ERPC"', 'description = """\nlicense = "MIT AND Apache-2.0"\n"""'))
    }],
    ['wrong original manifest', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('license = "MIT AND Apache-2.0"', 'license = "MIT OR Apache-2.0"'))
    }],
    ['lock version string spoof', async fixture => {
      const lock = await readFile(join(fixture.crateRoot, 'Cargo.lock'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.lock'), lock.replace('name = "erpc-sdk"\nversion = "0.12.0"', 'name = "erpc-sdk"\nextra = """\nversion = "0.12.0"\n"""\nversion = "0.10.0"'))
    }],
    ['original git source selector', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), original.replace('prost = { version = "=0.14.4", default-features = false, features = ["derive", "std"] }', '').replace('prost-types = { version = "=0.14.4", default-features = false, features = ["std"] }', '') + '\n[dependencies.prost]\nversion = "=0.14.4"\ndefault-features = false\nfeatures = ["derive", "std"]\ngit = "https://example.invalid/prost.git"\n\n[dependencies.prost-types]\nversion = "=0.14.4"\ndefault-features = false\nfeatures = ["std"]\n')
    }],
    ['original target dependency', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[target.'cfg(windows)'.dependencies]\nserde = "0.9"\n`)
    }],
    ['original library target conflict', async fixture => {
      const original = await readFile(join(fixture.crateRoot, 'Cargo.toml.orig'), 'utf8')
      await writeFile(join(fixture.crateRoot, 'Cargo.toml.orig'), `${original}\n[lib]\nname = "other_library"\npath = "src/config.rs"\n`)
    }],
  ]
  for (const [label, mutate] of cases) {
    const fixture = await makeRust011ArchiveFixture(t)
    await mutate(fixture)
    await fixture.writeArchive()
    await assert.rejects(() => inspectRust011Archive({ filePath: fixture.archive, expectedVersion: '0.12.0', expectedCommit: fixture.sourceCommit }), new RegExp(label === 'wrong licence bytes' ? 'hash mismatch' : label === 'link member' ? 'non-regular' : label === 'dirty VCS' ? 'dirty value' : label === 'duplicate TOML license' ? 'TOML' : label === 'license string spoof' ? 'license mismatch' : label === 'wrong original manifest' ? 'Cargo\.toml\.orig license mismatch|original/normalized|original manifest' : label === 'lock version string spoof' ? 'lock version' : label.includes('source selector') ? 'dependency policy' : label.includes('target dependency') ? 'dependency policy' : label.includes('library target') ? 'library target' : 'missing'))
  }
})

const currentArchiveEvidence = async (fixture, expectedVersion = CURRENT_RUST_VERSION) => inspectRust011Archive({ filePath: fixture.archive, expectedVersion, expectedCommit: fixture.sourceCommit })
const readTreeFile = path => readFile(new URL(`../../${path}`, import.meta.url))

test('the published 0.13.0 to 0.14.0 rows bind the notice their crates carry, and this source binds its own', async () => {
  const published = sha256Hex(await readTreeFile('scripts/tests/fixtures/erpc-sdk-0.14.0.THIRD_PARTY_NOTICES.md'))
  for (const version of ['0.13.0', '0.13.1', '0.13.2', '0.14.0']) {
    assert.equal(RUST_ARCHIVE_PROFILES[version].licenseHashes['THIRD_PARTY_NOTICES.md'], published, version)
  }
  for (const [path, hash] of Object.entries(RUST_SOURCE_LICENSE_HASHES)) {
    assert.equal(hash, sha256Hex(await readTreeFile(`packages/rust/${path}`)), path)
  }
})

test('a current-profile archive passes and records its licence hashes', async t => {
  const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
  const evidence = await currentArchiveEvidence(fixture)
  assert.equal(evidence.version, CURRENT_RUST_VERSION)
  assert.deepEqual(evidence.licenseHashes, RUST_ARCHIVE_PROFILES[CURRENT_RUST_VERSION].licenseHashes)
  assert.equal(evidence.licenseHashes['src/swqos/cert.rs'], sha256Hex(await readTreeFile('packages/rust/src/swqos/cert.rs')))
  for (const member of ['src/swqos/client.rs', 'src/generated/swqos.rs', 'examples/swqos_quickstart.rs', 'tests/swqos.rs', 'tests/support/swqos_entry.rs']) assert.ok(evidence.members.includes(`${fixture.rootName}/${member}`), member)
})

test('a helper file under tests/support is not a Cargo test target, but tests/<dir>/main.rs is', async t => {
  const withExtra = async (version, files, extraTestTables) => {
    const fixture = await makeRust011ArchiveFixture(t, { version, extraTestTables })
    for (const [path, body] of Object.entries(files)) {
      await mkdir(join(fixture.crateRoot, path, '..'), { recursive: true })
      await writeFile(join(fixture.crateRoot, path), body)
    }
    await fixture.writeArchive()
    return fixture
  }
  const helper = await withExtra('0.12.0', { 'tests/support/extra.rs': '// helper\n' })
  await currentArchiveEvidence(helper, '0.12.0')
  const multiFile = await withExtra('0.12.0', { 'tests/extra_dir/main.rs': 'fn main() {}\n' }, ['[[test]]\nname = "extra_dir"\npath = "tests/extra_dir/main.rs"\n'])
  await currentArchiveEvidence(multiFile, '0.12.0')
  const unlisted = await withExtra('0.12.0', { 'tests/extra_dir/main.rs': 'fn main() {}\n' })
  await assert.rejects(() => currentArchiveEvidence(unlisted, '0.12.0'), /Rust original\/normalized test target mismatch/)
})

test('a published-profile archive rejects the current manifest and notice', async t => {
  for (const [label, member, mutate, expected] of [
    ['current Prost pin', 'Cargo.toml', text => text.replaceAll('=0.14.4', '=0.14.6'), /Prost version is not exact/],
    ['current notice', 'THIRD_PARTY_NOTICES.md', () => readTreeFile('packages/rust/THIRD_PARTY_NOTICES.md'), /hash mismatch for THIRD_PARTY_NOTICES\.md/],
  ]) {
    const fixture = await makeRust011ArchiveFixture(t)
    const path = join(fixture.crateRoot, member)
    await writeFile(path, await mutate(await readFile(path, 'utf8')))
    await fixture.writeArchive()
    await assert.rejects(() => currentArchiveEvidence(fixture, '0.12.0'), expected, label)
  }
})

test('a current-profile archive rejects an older manifest and any other notice', async t => {
  for (const [label, member, mutate, expected] of [
    ['published Prost pin', 'Cargo.toml', text => text.replaceAll('=0.14.6', '=0.14.4'), /Prost version is not exact/],
    ['0.12.0 notice', 'THIRD_PARTY_NOTICES.md', () => readTreeFile('scripts/tests/fixtures/erpc-sdk-0.12.0.THIRD_PARTY_NOTICES.md'), /hash mismatch for THIRD_PARTY_NOTICES\.md/],
    ['0.14.0 notice', 'THIRD_PARTY_NOTICES.md', () => readTreeFile('scripts/tests/fixtures/erpc-sdk-0.14.0.THIRD_PARTY_NOTICES.md'), /hash mismatch for THIRD_PARTY_NOTICES\.md/],
  ]) {
    const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
    const path = join(fixture.crateRoot, member)
    await writeFile(path, await mutate(await readFile(path, 'utf8')))
    await fixture.writeArchive()
    await assert.rejects(() => currentArchiveEvidence(fixture), expected, label)
  }
})

test('a current-profile archive without a swqos member is rejected as missing', async t => {
  const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
  await rm(join(fixture.crateRoot, 'src', 'swqos', 'client.rs'))
  await fixture.writeArchive()
  await assert.rejects(() => currentArchiveEvidence(fixture), new RegExp(`archive is missing erpc-sdk-${CURRENT_RUST_VERSION}/src/swqos/client\\.rs`))
})

test('a current-profile archive without the tip recipients module is rejected as missing', async t => {
  const fixture = await makeRust011ArchiveFixture(t, { version: CURRENT_RUST_VERSION })
  await rm(join(fixture.crateRoot, 'src', 'swqos', 'tip.rs'))
  await fixture.writeArchive()
  await assert.rejects(() => currentArchiveEvidence(fixture), new RegExp(`archive is missing erpc-sdk-${CURRENT_RUST_VERSION}/src/swqos/tip\\.rs`))
})
