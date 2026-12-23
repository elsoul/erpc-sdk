// What a `.crate` file must contain, read from its bytes.

import { stat } from 'node:fs/promises'

import { archiveMemberRecords } from './archive-reader.mjs'
import {
  assertRust011ManifestProfile,
  assertRust011TargetPolicy,
  findLocalCargoPackage,
  normalizedDependencyPolicy,
  parseCargoToml,
  sameMemberSet,
} from './cargo-manifest.mjs'
import {
  canonicalJson,
  fail,
  requireArchiveSha,
  requireEqual,
  requireSha,
  requireStableVersion,
  safeRelativePath,
  sha256File,
  sha256Hex,
} from './checks.mjs'
import { commandBuffer } from './child-process.mjs'
import { CRATE_NAME, RUST_011_LICENSE_PROFILE } from './constants.mjs'
import {
  RUST_011_CLIENT_MODULES,
  RUST_011_SUI_MEMBERS,
  rustArchiveProfile,
} from './rust-archive-profiles.mjs'

const normalizeRust011SuppliedList = (source, root, label) => {
  if (source === undefined) return undefined
  const values = String(source).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (values.length === 0) fail(`${label} is empty`)
  return values.map(value => {
    let member = value
    if (member.startsWith('./')) member = member.slice(2)
    member = member.replace(/\/$/, '')
    safeRelativePath(member)
    if (member === root || member.startsWith(`${root}/`)) return member
    return `${root}/${member}`
  })
}

/** Inspect the actual raw 0.11 .crate bytes, including licences and source. */
export async function inspectRust011Archive({
  filePath,
  packageList,
  archiveList,
  suppliedManifest,
  suppliedVcsInfo,
  expectedVersion,
  expectedCommit,
  expectedArchiveSha256,
  execution = {},
}) {
  requireStableVersion(expectedVersion, 'Expected Rust archive version')
  const profile = rustArchiveProfile(expectedVersion)
  requireSha(expectedCommit, 'Expected Rust archive source commit')
  const archiveSha256 = await sha256File(filePath)
  if (expectedArchiveSha256 !== undefined && expectedArchiveSha256 !== '') {
    requireArchiveSha(expectedArchiveSha256, 'Approved Rust archive SHA-256')
    requireEqual(archiveSha256, expectedArchiveSha256, 'Rust archive SHA-256 does not match the approved bytes')
  }

  const root = `${CRATE_NAME}-${expectedVersion}`
  const records = await archiveMemberRecords(filePath, 'tar', execution)
  const names = records.map(record => record.name)
  const roots = new Set(names.map(name => name.split('/')[0]))
  if (roots.size !== 1 || !roots.has(root)) fail(`Rust 0.11 archive must contain only the ${root} root`)
  const files = records.filter(record => record.type === 'file').map(record => record.name)
  const requiredStatic = [
    `${root}/Cargo.toml`,
    `${root}/Cargo.toml.orig`,
    `${root}/Cargo.lock`,
    `${root}/LICENSE`,
    `${root}/README.md`,
    `${root}/LICENSES/Apache-2.0.txt`,
    `${root}/THIRD_PARTY_NOTICES.md`,
    `${root}/.cargo_vcs_info.json`,
    ...RUST_011_CLIENT_MODULES.map(module => `${root}/src/${module}.rs`),
    ...profile.requiredSourceFiles.map(member => `${root}/${member}`),
    ...RUST_011_SUI_MEMBERS.map(member => `${root}/${member}`),
    ...profile.examples.map(member => `${root}/${member}`),
    ...profile.tests.map(member => `${root}/${member}`),
  ]
  for (const member of requiredStatic) if (!files.includes(member)) fail(`Rust 0.11 archive is missing ${member}`)

  const allowedFiles = new Set([
    `${root}/Cargo.toml`, `${root}/Cargo.toml.orig`, `${root}/Cargo.lock`, `${root}/LICENSE`, `${root}/README.md`,
    `${root}/LICENSES/Apache-2.0.txt`, `${root}/THIRD_PARTY_NOTICES.md`,
    `${root}/.cargo_vcs_info.json`,
  ])
  for (const member of files) {
    if (allowedFiles.has(member)) continue
    const relative = member.slice(root.length + 1)
    if (!/^(?:examples|src|tests)\/.+\.rs$/.test(relative)) fail(`Rust 0.11 archive contains an unlisted member ${member}`)
  }

  const manifestBytes = await commandBuffer('tar', ['-xOf', filePath, `${root}/Cargo.toml`], execution)
  const manifest = Buffer.from(manifestBytes).toString('utf8')
  if (suppliedManifest !== undefined) requireEqual(String(suppliedManifest), manifest, 'Rust archive manifest evidence differs from raw bytes')
  const lockSource = Buffer.from(await commandBuffer('tar', ['-xOf', filePath, `${root}/Cargo.lock`], execution)).toString('utf8')
  const lockPackage = await findLocalCargoPackage(lockSource, CRATE_NAME, execution)
  requireEqual(lockPackage.version, expectedVersion, 'Rust 0.11 archive Cargo.lock version mismatch')
  const manifestToml = await parseCargoToml(manifest, 'Rust 0.11 archive Cargo.toml', execution)
  const packageTable = assertRust011ManifestProfile(manifestToml, 'Rust archive Cargo.toml', expectedVersion)
  const originalBytes = await commandBuffer('tar', ['-xOf', filePath, `${root}/Cargo.toml.orig`], execution)
  const originalToml = await parseCargoToml(Buffer.from(originalBytes).toString('utf8'), 'Rust 0.11 archive Cargo.toml.orig', execution)
  const originalPackageTable = assertRust011ManifestProfile(originalToml, 'Rust archive Cargo.toml.orig', expectedVersion)
  for (const field of ['name', 'version', 'license', 'repository', 'edition', 'rust-version']) requireEqual(originalPackageTable[field], packageTable[field], `Rust 0.11 original/normalized ${field} mismatch`)
  requireEqual(canonicalJson(normalizedDependencyPolicy(originalToml)), canonicalJson(normalizedDependencyPolicy(manifestToml)), 'Rust 0.11 original/normalized dependency policy mismatch')
  assertRust011TargetPolicy(originalToml, manifestToml, files, root)
  requireEqual(lockPackage.version, packageTable.version, 'Rust 0.11 archive lock/package version mismatch')
  requireEqual(manifestToml.lib?.path, 'src/lib.rs', 'Rust 0.11 archive library target mismatch')
  requireEqual(manifestToml.lib?.name, 'erpc_sdk', 'Rust 0.11 archive library name mismatch')
  const selectedExamples = Array.isArray(manifestToml.example) ? manifestToml.example : []
  const selectedTests = Array.isArray(manifestToml.test) ? manifestToml.test : []
  if (selectedExamples.length === 0 || selectedTests.length === 0) fail('Rust 0.11 archive has no selected example/test targets')
  for (const target of [...selectedExamples, ...selectedTests]) {
    if (typeof target?.path !== 'string' || !files.includes(`${root}/${target.path}`)) fail(`Rust 0.11 archive target is missing ${target?.path ?? '<unnamed>'}`)
  }

  const vcsBytes = await commandBuffer('tar', ['-xOf', filePath, `${root}/.cargo_vcs_info.json`], execution)
  const vcsInfo = Buffer.from(vcsBytes).toString('utf8')
  if (suppliedVcsInfo !== undefined) requireEqual(String(suppliedVcsInfo), vcsInfo, 'Rust archive VCS evidence differs from raw bytes')
  let vcs
  try { vcs = JSON.parse(vcsInfo) } catch { fail('Rust 0.11 archive VCS metadata is malformed') }
  requireEqual(vcs?.git?.sha1 ?? vcs?.git?.commit, expectedCommit, 'Rust 0.11 archive VCS source mismatch')
  if (vcs?.git?.dirty !== undefined && vcs.git.dirty !== false) fail('Rust 0.11 archive VCS metadata dirty value is not clean')
  requireEqual(vcs?.path_in_vcs, 'packages/rust', 'Rust 0.11 archive VCS path mismatch')

  const licenseHashes = {}
  for (const [relative, expectedHash] of Object.entries(profile.licenseHashes)) {
    const member = `${root}/${relative}`
    const digest = sha256Hex(await commandBuffer('tar', ['-xOf', filePath, member], execution))
    requireEqual(digest, expectedHash, `Rust 0.11 archive hash mismatch for ${relative}`)
    licenseHashes[relative] = digest
  }
  const notices = Buffer.from(await commandBuffer('tar', ['-xOf', filePath, `${root}/THIRD_PARTY_NOTICES.md`], execution)).toString('utf8')
  for (const marker of profile.noticeMarkers) if (!notices.includes(marker)) fail(`Rust 0.11 notice is missing ${marker}`)

  const suppliedArchiveMembers = normalizeRust011SuppliedList(archiveList, root, 'Rust archive member list')
  if (suppliedArchiveMembers !== undefined) {
    const rawLines = String(archiveList).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    const includesDirectories = rawLines.some(line => line.endsWith('/'))
    sameMemberSet(suppliedArchiveMembers, includesDirectories ? names : files, 'Rust archive supplied list')
  }
  const suppliedPackageMembers = normalizeRust011SuppliedList(packageList, root, 'Rust package member list')
  if (suppliedPackageMembers !== undefined) sameMemberSet(suppliedPackageMembers, files, 'Rust package supplied list')

  return {
    crate: CRATE_NAME,
    version: expectedVersion,
    sha256: archiveSha256,
    sizeInBytes: (await stat(filePath)).size,
    root,
    sourceCommit: expectedCommit,
    pathInVcs: vcs.path_in_vcs,
    licenseProfile: RUST_011_LICENSE_PROFILE,
    licenseHashes,
    members: names.slice().sort(),
    clientModules: RUST_011_CLIENT_MODULES.map(module => `src/${module}.rs`),
    suiMembers: RUST_011_SUI_MEMBERS.slice(),
    examples: profile.examples.slice(),
    tests: profile.tests.slice(),
  }
}
