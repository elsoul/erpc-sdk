// Checking one built package: its name, version, licences and files, read from the bytes.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { archiveEntries, archiveText, metadataValue } from './archive-reader.mjs'
import {
  canonicalJson,
  fail,
  releaseSetMemberSet,
  requireEqual,
  requireSha,
  sha256File,
  sha256Hex,
} from './checks.mjs'
import { commandBuffer, commandText } from './child-process.mjs'
import {
  CRATE_NAME,
  RELEASE_SET_NON_RUST_LICENSE_FILES,
  RELEASE_SET_NON_RUST_LICENSE_PROFILE,
  RELEASE_SET_PROFILE_SOURCE_FILES,
  REPOSITORY_ROOT,
} from './constants.mjs'

export const releaseSetReadMetadata = async (filePath, kind, version, name, execution = {}) => {
  const members = await archiveEntries(filePath, kind === 'pypi-wheel' ? 'zip' : 'tar', execution)
  if (kind === 'npm') {
    const metadataPath = 'package/package.json'
    if (!members.includes(metadataPath)) fail('npm archive is missing package/package.json')
    const metadata = JSON.parse(await archiveText(filePath, metadataPath, false, execution))
    if (metadata.name !== name || metadata.version !== version) fail('npm archive identity/version mismatch')
    if (!members.includes('package/LICENSE') || !members.includes('package/README.md') || !members.some(member => member.startsWith('package/dist/'))) fail('npm archive is missing required package files')
  } else if (kind === 'pypi-wheel' || kind === 'pypi-sdist') {
    const metadataPath = members.find(member => kind === 'pypi-wheel' ? /\.dist-info\/METADATA$/.test(member) : /(?:^|\/)PKG-INFO$/.test(member))
    if (!metadataPath) fail(`${kind} archive metadata is missing`)
    const metadata = await archiveText(filePath, metadataPath, kind === 'pypi-wheel', execution)
    if (metadataValue(metadata, 'Name') !== name || metadataValue(metadata, 'Version') !== version) fail(`${kind} archive identity/version mismatch`)
  } else if (kind === 'rubygems') {
    const specification = JSON.parse(await commandText('ruby', ['-rrubygems/package', '-rjson', '-e', 'spec = Gem::Package.new(ARGV.fetch(0)).spec; puts JSON.generate({"name" => spec.name, "version" => spec.version.to_s, "platform" => spec.platform.to_s, "files" => spec.files})', filePath], execution))
    if (specification.name !== name || specification.version !== version || specification.platform !== 'ruby') fail('Ruby gem identity/version/platform mismatch')
    const outerMembers = new Set(members)
    const expectedOuterMembers = new Set(['metadata.gz', 'data.tar.gz', 'checksums.yaml.gz'])
    if (outerMembers.size !== expectedOuterMembers.size || [...expectedOuterMembers].some(member => !outerMembers.has(member))) fail('Ruby gem outer member set mismatch')
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-gem-'))
    try {
      const dataTar = await commandBuffer('tar', ['-xOf', filePath, 'data.tar.gz'], execution)
      const dataPath = join(temporaryDirectory, 'data.tar.gz')
      await writeFile(dataPath, dataTar)
      const dataMembers = await archiveEntries(dataPath, 'tar', execution)
      releaseSetMemberSet(dataMembers, specification.files, 'Ruby gem specification/data')
      return dataMembers
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true })
    }
  }
  return members
}

const releaseSetLicenseText = async (filePath, kind, member, execution = {}) => {
  if (kind === 'pypi-wheel') return Buffer.from(await commandBuffer('unzip', ['-p', filePath, member], execution)).toString('utf8')
  if (kind === 'rubygems') {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-profile-'))
    try {
      const dataPath = join(temporaryDirectory, 'data.tar.gz')
      await writeFile(dataPath, await commandBuffer('tar', ['-xOf', filePath, 'data.tar.gz'], execution))
      return Buffer.from(await commandBuffer('tar', ['-xOf', dataPath, member], execution)).toString('utf8')
    } finally { await rm(temporaryDirectory, { recursive: true, force: true }) }
  }
  return Buffer.from(await commandBuffer('tar', ['-xOf', filePath, member], execution)).toString('utf8')
}

const releaseSetProfileMembers = ({ kind, members, metadata, label }) => {
  if (kind === 'npm') {
    const expected = new Map([
      ['license', 'package/LICENSE'],
      ['apache', 'package/LICENSES/Apache-2.0.txt'],
      ['bsd', 'package/LICENSES/BSD-3-Clause-Google-Protobuf.txt'],
      ['notice', 'package/THIRD_PARTY_NOTICES.md'],
    ])
    for (const [key, member] of expected) if (!members.includes(member)) fail(`${label} is missing ${member}`)
    return Object.fromEntries(expected)
  }
  if (kind === 'rubygems') {
    const expected = new Map([
      ['license', 'LICENSE'],
      ['apache', 'LICENSES/Apache-2.0.txt'],
      ['bsd', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt'],
      ['notice', 'THIRD_PARTY_NOTICES.md'],
    ])
    for (const [key, member] of expected) if (!members.includes(member)) fail(`${label} is missing ${member}`)
    return Object.fromEntries(expected)
  }
  if (!Array.isArray(metadata?.licenseFiles) || metadata.licenseFiles.length !== RELEASE_SET_NON_RUST_LICENSE_FILES.length || new Set(metadata.licenseFiles).size !== metadata.licenseFiles.length || canonicalJson([...metadata.licenseFiles].sort()) !== canonicalJson([...RELEASE_SET_NON_RUST_LICENSE_FILES].sort())) fail(`${label} Python License-File entries are not the exact approved set`)
  const metadataMember = metadata.metadataMember
  const prefix = metadataMember?.replace(/\/(?:METADATA|PKG-INFO)$/, '')
  if (!prefix) fail(`${label} Python metadata member root is missing`)
  const resolved = {}
  for (const value of RELEASE_SET_NON_RUST_LICENSE_FILES) {
    const basename = value.slice(value.lastIndexOf('/') + 1)
    const candidates = kind === 'pypi-wheel'
      ? [`${prefix}/${value}`, `${prefix}/licenses/${value}`, `${prefix}/licenses/${basename}`]
      : [`${prefix}/${value}`]
    const matches = [...new Set(candidates.filter(candidate => members.includes(candidate)))]
    if (matches.length !== 1) fail(`${label} Python License-File ${value} does not map to exactly one archive member`)
    resolved[value === 'LICENSE' ? 'license' : value.startsWith('LICENSES/Apache') ? 'apache' : value.startsWith('LICENSES/BSD') ? 'bsd' : 'notice'] = matches[0]
  }
  return resolved
}

const releaseSetProfileSourceHashes = async kind => {
  const source = RELEASE_SET_PROFILE_SOURCE_FILES[kind === 'pypi-wheel' || kind === 'pypi-sdist' ? 'pypi' : kind]
  if (!source) fail(`No source-bound release-set profile exists for ${kind}`)
  const hashes = {}
  for (const [key, relative] of Object.entries(source)) hashes[key] = await sha256File(join(REPOSITORY_ROOT, relative))
  return hashes
}

const validateReleaseSetMixedLicenseProfile = async ({ filePath, kind, version, members, metadata, expectedSourceCommit, execution = {} }) => {
  requireSha(expectedSourceCommit, `${kind} profile source commit`)
  const label = `${kind} mixed-license profile`
  if (kind === 'npm' && metadata?.license !== RELEASE_SET_NON_RUST_LICENSE_PROFILE) fail(`${label} package expression mismatch`)
  if (kind === 'rubygems' && canonicalJson(metadata?.licenses) !== canonicalJson(['MIT', 'Apache-2.0', 'BSD-3-Clause'])) fail(`${label} gem license array mismatch`)
  const profileMembers = releaseSetProfileMembers({ kind, members, metadata, label })
  const sourceHashes = await releaseSetProfileSourceHashes(kind)
  const license = await releaseSetLicenseText(filePath, kind, profileMembers.license, execution)
  const apache = await releaseSetLicenseText(filePath, kind, profileMembers.apache, execution)
  const bsd = await releaseSetLicenseText(filePath, kind, profileMembers.bsd, execution)
  const notice = await releaseSetLicenseText(filePath, kind, profileMembers.notice, execution)
  requireEqual(sha256Hex(license), sourceHashes.license, `${label} original MIT text hash mismatch`)
  requireEqual(sha256Hex(apache), sourceHashes.apache, `${label} Apache text hash mismatch`)
  requireEqual(sha256Hex(bsd), sourceHashes.bsd, `${label} Google BSD text hash mismatch`)
  requireEqual(sha256Hex(notice), sourceHashes.notice, `${label} full provenance notice hash mismatch`)
  if (kind === 'pypi-wheel' || kind === 'pypi-sdist') {
    if (metadata === undefined || metadata.version !== '2.4' || metadata.licenseExpression !== RELEASE_SET_NON_RUST_LICENSE_PROFILE) fail(`${label} Python metadata license evidence is incomplete`)
  }
  return { sourceCommit: expectedSourceCommit, license: sourceHashes.license, apache: sourceHashes.apache, bsd: sourceHashes.bsd, notice: sourceHashes.notice, members: profileMembers }
}

export const releaseSetInspectRustArchive = async (filePath, version, expectedCommit, execution = {}) => {
  const members = await archiveEntries(filePath, 'tar', execution)
  const root = `${CRATE_NAME}-${version}`
  const roots = new Set(members.map(member => member.split('/')[0]))
  if (roots.size !== 1 || !roots.has(root)) fail(`Rust archive must contain exactly one ${root} root`)
  const required = [`${root}/Cargo.toml`, `${root}/LICENSE`, `${root}/README.md`, `${root}/.cargo_vcs_info.json`]
  for (const member of required) if (!members.includes(member)) fail(`Rust archive is missing ${member}`)
  const manifest = await archiveText(filePath, `${root}/Cargo.toml`, false, execution)
  const packageSections = manifest.match(/^\[package\]\s*$/gm) ?? []
  if (packageSections.length !== 1) fail('Rust archive Cargo.toml must contain exactly one [package] table')
  const packageBody = manifest.split(/^\[package\]\s*$/m)[1]?.split(/^\[[^\]]+\]\s*$/m)[0] ?? ''
  if (packageBody.match(/^name\s*=\s*"([^"]+)"$/m)?.[1] !== CRATE_NAME || packageBody.match(/^version\s*=\s*"([^"]+)"$/m)?.[1] !== version) fail('Rust archive [package] identity/version mismatch')
  let vcs
  try { vcs = JSON.parse(await archiveText(filePath, `${root}/.cargo_vcs_info.json`, false, execution)) } catch { fail('Rust archive VCS metadata is malformed') }
  if ((vcs.git?.sha1 ?? vcs.git?.commit) !== expectedCommit || (vcs.git?.dirty !== undefined && vcs.git.dirty !== false) || vcs.path_in_vcs !== 'packages/rust') fail('Rust archive VCS provenance mismatch')
  return members
}

export async function inspectReleaseSetRustArchiveBytes({ filePath, version, sourceCommit, execution = {} }) {
  return releaseSetInspectRustArchive(filePath, version, sourceCommit, execution)
}

/** Read and validate genuine prepared archive bytes; plaintext files fail closed. */
export async function inspectReleaseSetArtifactBytes(descriptor, filePath, expectedSourceCommit, execution = {}) {
  if (await sha256File(filePath) !== descriptor.sha256) fail(`Prepared artifact bytes do not match ${descriptor.filename}`)
  const members = await releaseSetReadMetadata(filePath, descriptor.kind, descriptor.version, descriptor.name, execution)
  let profileMetadata
  if (descriptor.kind === 'npm') profileMetadata = { ...JSON.parse(await archiveText(filePath, 'package/package.json', false, execution)), profile: descriptor.profile }
  if (descriptor.kind === 'pypi-wheel' || descriptor.kind === 'pypi-sdist') {
    const metadataMember = members.find(member => descriptor.kind === 'pypi-wheel' ? /\.dist-info\/METADATA$/.test(member) : /(?:^|\/)PKG-INFO$/.test(member))
    const text = await releaseSetLicenseText(filePath, descriptor.kind, metadataMember, execution)
    profileMetadata = { profile: descriptor.profile, metadataMember, version: metadataValue(text, 'Metadata-Version'), licenseExpression: metadataValue(text, 'License-Expression'), licenseFiles: [...text.matchAll(/^License-File:\s*(.+)$/gm)].map(match => match[1].trim()) }
  }
  if (descriptor.kind === 'rubygems') profileMetadata = { ...JSON.parse(await commandText('ruby', ['-rrubygems/package', '-rjson', '-e', 'spec = Gem::Package.new(ARGV.fetch(0)).spec; puts JSON.generate({"licenses" => spec.licenses})', filePath], execution)), profile: descriptor.profile }
  await validateReleaseSetMixedLicenseProfile({ filePath, kind: descriptor.kind, version: descriptor.version, members, metadata: profileMetadata, expectedSourceCommit, execution })
  releaseSetMemberSet(members, descriptor.files, descriptor.kind)
  return { filename: descriptor.filename, sha256: descriptor.sha256, members, sourceCommit: expectedSourceCommit }
}
