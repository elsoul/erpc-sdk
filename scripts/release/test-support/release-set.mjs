// A complete release set for the tests of the commands that prepare, verify and observe one.

import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { canonicalJson, sha256Hex } from '../checks.mjs'
import {
  RELEASE_SET_ARTIFACT_KINDS,
  RELEASE_SET_NON_RUST_LICENSE_PROFILE,
  RELEASE_SET_PUBLIC_ASSET_ROLES,
} from '../constants.mjs'
import { buildReleaseSetPlan, releaseSetPlanDigest } from '../plan.mjs'
import { execFileAsync, root } from './verifier.mjs'

/**
 * One release set of a future version: real npm, PyPI, RubyGems and Rust archives, the plan made
 * from them, the prepared bundle, and what GitHub says about the run that prepared it.
 */
export const makeReleaseSet = async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-release-set-a-'))
  const bundle = join(directory, 'bundle')
  const sourceCommit = 'c'.repeat(40)
  const version = '0.11.0'
  await mkdir(bundle)
  t.after(() => rm(directory, { recursive: true, force: true }))

  const npmRoot = join(directory, 'npm-root')
  await mkdir(join(npmRoot, 'package', 'dist'), { recursive: true })
  await writeFile(join(npmRoot, 'package', 'package.json'), JSON.stringify({ name: '@elsoul/erpc-sdk', version, license: RELEASE_SET_NON_RUST_LICENSE_PROFILE }))
  await cp(new URL('../../../packages/typescript/LICENSE', import.meta.url), join(npmRoot, 'package', 'LICENSE'))
  await mkdir(join(npmRoot, 'package', 'LICENSES'), { recursive: true })
  await cp(new URL('../../../packages/typescript/LICENSES/Apache-2.0.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'))
  await cp(new URL('../../../packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt', import.meta.url), join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../../../packages/typescript/THIRD_PARTY_NOTICES.md', import.meta.url), join(npmRoot, 'package', 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(npmRoot, 'package', 'README.md'), '# SDK\n')
  await writeFile(join(npmRoot, 'package', 'dist', 'index.js'), 'module.exports = {}\n')
  const npmFile = join(bundle, `elsoul-erpc-sdk-${version}.tgz`)
  await execFileAsync('tar', ['-czf', npmFile, '-C', npmRoot, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })

  const wheelFile = join(bundle, `erpc_sdk-${version}-py3-none-any.whl`)
  await execFileAsync('python3', ['-c', 'import sys,zipfile; wheel,license,apache,bsd,notice=sys.argv[1:]; z=zipfile.ZipFile(wheel,"w"); z.writestr("erpc_sdk/__init__.py", "__version__ = \\\"0.11.0\\\"\\n"); metadata="Metadata-Version: 2.4\\nName: erpc-sdk\\nVersion: 0.11.0\\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\\n" + "License-File: LICENSE\\nLicense-File: LICENSES/Apache-2.0.txt\\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\\nLicense-File: THIRD_PARTY_NOTICES.md\\n"; z.writestr("erpc_sdk-0.11.0.dist-info/METADATA", metadata); z.write(license, "erpc_sdk-0.11.0.dist-info/LICENSE"); z.write(apache, "erpc_sdk-0.11.0.dist-info/LICENSES/Apache-2.0.txt"); z.write(bsd, "erpc_sdk-0.11.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt"); z.write(notice, "erpc_sdk-0.11.0.dist-info/THIRD_PARTY_NOTICES.md"); z.close()', wheelFile, join(root.pathname, 'packages/python/LICENSE'), join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'), join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'), join(root.pathname, 'packages/python/THIRD_PARTY_NOTICES.md')])

  const sdistRoot = join(directory, 'sdist-root', `erpc_sdk-${version}`)
  await mkdir(sdistRoot, { recursive: true })
  await writeFile(join(sdistRoot, 'PKG-INFO'), `Metadata-Version: 2.4\nName: erpc-sdk\nVersion: ${version}\nLicense-Expression: MIT AND Apache-2.0 AND BSD-3-Clause\nLicense-File: LICENSE\nLicense-File: LICENSES/Apache-2.0.txt\nLicense-File: LICENSES/BSD-3-Clause-Google-Protobuf.txt\nLicense-File: THIRD_PARTY_NOTICES.md\n`)
  await cp(new URL('../../../packages/python/LICENSE', import.meta.url), join(sdistRoot, 'LICENSE'))
  await mkdir(join(sdistRoot, 'LICENSES'), { recursive: true })
  await cp(join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'), join(sdistRoot, 'LICENSES', 'Apache-2.0.txt'))
  await cp(join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'), join(sdistRoot, 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../../../packages/python/THIRD_PARTY_NOTICES.md', import.meta.url), join(sdistRoot, 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(sdistRoot, 'erpc_sdk.py'), '__version__ = "0.11.0"\n')
  const sdistFile = join(bundle, `erpc_sdk-${version}.tar.gz`)
  await execFileAsync('tar', ['-czf', sdistFile, '-C', join(directory, 'sdist-root'), `erpc_sdk-${version}`], { env: { ...process.env, COPYFILE_DISABLE: '1' } })

  const gemRoot = join(directory, 'gem-root')
  await mkdir(join(gemRoot, 'lib', 'erpc_sdk'), { recursive: true })
  await writeFile(join(gemRoot, 'lib', 'erpc_sdk.rb'), 'module ERPC; VERSION = "0.11.0"; end\n')
  await cp(new URL('../../../packages/ruby/LICENSE', import.meta.url), join(gemRoot, 'LICENSE'))
  await mkdir(join(gemRoot, 'LICENSES'), { recursive: true })
  await cp(join(npmRoot, 'package', 'LICENSES', 'Apache-2.0.txt'), join(gemRoot, 'LICENSES', 'Apache-2.0.txt'))
  await cp(join(npmRoot, 'package', 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'), join(gemRoot, 'LICENSES', 'BSD-3-Clause-Google-Protobuf.txt'))
  await cp(new URL('../../../packages/ruby/THIRD_PARTY_NOTICES.md', import.meta.url), join(gemRoot, 'THIRD_PARTY_NOTICES.md'))
  await writeFile(join(gemRoot, 'README.md'), '# SDK\n')
  await writeFile(join(gemRoot, 'erpc-sdk.gemspec'), `Gem::Specification.new do |spec|
  spec.name = 'erpc-sdk'
  spec.version = '0.11.0'
  spec.summary = 'checkpoint A fixture'
  spec.authors = ['fixture']
  spec.files = Dir['lib/**/*.rb'].sort + %w[LICENSE README.md THIRD_PARTY_NOTICES.md LICENSES/Apache-2.0.txt LICENSES/BSD-3-Clause-Google-Protobuf.txt]
  spec.require_paths = ['lib']
  spec.licenses = ['MIT', 'Apache-2.0', 'BSD-3-Clause']
end
`)
  await execFileAsync('gem', ['build', 'erpc-sdk.gemspec'], { cwd: gemRoot })
  const gemFile = join(bundle, `erpc-sdk-${version}.gem`)
  await cp(join(gemRoot, `erpc-sdk-${version}.gem`), gemFile)

  const crateRoot = join(directory, `erpc-sdk-${version}`)
  await mkdir(crateRoot, { recursive: true })
  await writeFile(join(crateRoot, 'Cargo.toml'), `[package]\nname = "erpc-sdk"\nversion = "${version}"\n`)
  await writeFile(join(crateRoot, 'LICENSE'), 'MIT\n')
  await writeFile(join(crateRoot, 'README.md'), '# SDK\n')
  await writeFile(join(crateRoot, '.cargo_vcs_info.json'), JSON.stringify({ git: { sha1: sourceCommit, dirty: false }, path_in_vcs: 'packages/rust' }))
  const crateFile = join(bundle, `erpc-sdk-${version}.crate`)
  await execFileAsync('tar', ['-czf', crateFile, '-C', directory, `erpc-sdk-${version}`], { env: { ...process.env, COPYFILE_DISABLE: '1' } })

  const digest = async file => sha256Hex(await readFile(file))
  const artifacts = [
    { kind: 'npm', filename: `elsoul-erpc-sdk-${version}.tgz`, name: '@elsoul/erpc-sdk', version, sha256: await digest(npmFile), files: ['package', 'package/dist', 'package/LICENSE', 'package/README.md', 'package/LICENSES', 'package/LICENSES/Apache-2.0.txt', 'package/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'package/THIRD_PARTY_NOTICES.md', 'package/dist/index.js', 'package/package.json'] },
    { kind: 'pypi-wheel', filename: `erpc_sdk-${version}-py3-none-any.whl`, name: 'erpc-sdk', version, sha256: await digest(wheelFile), files: ['erpc_sdk-0.11.0.dist-info/LICENSE', 'erpc_sdk-0.11.0.dist-info/LICENSES/Apache-2.0.txt', 'erpc_sdk-0.11.0.dist-info/LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'erpc_sdk-0.11.0.dist-info/THIRD_PARTY_NOTICES.md', 'erpc_sdk-0.11.0.dist-info/METADATA', 'erpc_sdk/__init__.py'] },
    { kind: 'pypi-sdist', filename: `erpc_sdk-${version}.tar.gz`, name: 'erpc-sdk', version, sha256: await digest(sdistFile), files: [`erpc_sdk-${version}`, `erpc_sdk-${version}/LICENSE`, `erpc_sdk-${version}/LICENSES`, `erpc_sdk-${version}/LICENSES/Apache-2.0.txt`, `erpc_sdk-${version}/LICENSES/BSD-3-Clause-Google-Protobuf.txt`, `erpc_sdk-${version}/THIRD_PARTY_NOTICES.md`, `erpc_sdk-${version}/PKG-INFO`, `erpc_sdk-${version}/erpc_sdk.py`] },
    { kind: 'rubygems', filename: `erpc-sdk-${version}.gem`, name: 'erpc-sdk', version, sha256: await digest(gemFile), files: ['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'LICENSES/Apache-2.0.txt', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'lib/erpc_sdk.rb'] },
  ]
  const rustSha = await digest(crateFile)
  const inventoryFiles = [
    { path: 'LICENSE', sha256: '5'.repeat(64) },
    { path: 'LICENSES/Apache-2.0.txt', sha256: '7'.repeat(64) },
    { path: 'LICENSES/BSD-3-Clause-Google-Protobuf.txt', sha256: '8'.repeat(64) },
    { path: 'THIRD_PARTY_NOTICES.md', sha256: '9'.repeat(64) },
    { path: 'go.mod', sha256: '6'.repeat(64) },
  ]
  const inventory = { files: inventoryFiles, inventorySha256: sha256Hex(canonicalJson(inventoryFiles)) }
  const publicAssets = [
    ...RELEASE_SET_ARTIFACT_KINDS.map(role => ({ role, filename: artifacts.find(artifact => artifact.kind === role).filename })),
    ...RELEASE_SET_PUBLIC_ASSET_ROLES.filter(role => !RELEASE_SET_ARTIFACT_KINDS.includes(role)).map(role => ({ role, filename: ({ 'rust-proof': 'rust-proof.json' })[role] ?? ({ 'go-proof': 'go-proof.json', 'npm-proof': 'npm-proof.json', 'pypi-proof': 'pypi-proof.json', 'rubygems-proof': 'rubygems-proof.json', 'tag-proof': 'tag-proof.json', 'release-set-proof-manifest': 'release-set-proof-manifest.json', 'release-body': 'release-body.md', 'go-inventory': 'go-inventory.json' })[role] })),
    { role: 'rust-crate', filename: `erpc-sdk-${version}.crate` },
  ]
  const plan = buildReleaseSetPlan({
    repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', workflowPath: '.github/workflows/release.yml', ciWorkflowPath: '.github/workflows/ci.yml',
    sourceCommit, controlCommit: sourceCommit, workflowRevision: sourceCommit,
    event: { name: 'workflow_dispatch', ref: 'refs/heads/main', sha: sourceCommit }, checkoutHead: sourceCommit, checkoutStatus: '',
    versions: { nonRustVersion: version, rustVersion: version }, artifacts,
    go: { module: 'github.com/elsoul/erpc-sdk/packages/go', version: 'v0.11.0', tag: 'packages/go/v0.11.0', sourceCommit, inventory },
    rust: { mode: 'publish', version, sourceCommit, sha256: rustSha, archive: { filename: `erpc-sdk-${version}.crate`, sha256: rustSha }, prepared: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', sourceCommit, archiveSha256: rustSha, licenseProfile: 'MIT AND Apache-2.0' } },
    ciProof: { workflowPath: '.github/workflows/ci.yml', sourceCommit, runId: '61', runAttempt: '1', jobId: '62', requiredJob: 'required-ci', event: 'push', headBranch: 'main', status: 'completed', conclusion: 'success' },
    tags: { release: 'non-rust-v0.11.0', go: 'packages/go/v0.11.0', commit: sourceCommit },
    githubRelease: { title: 'SDK release set: non-Rust 0.11.0 / Rust 0.11.0', tag: 'non-rust-v0.11.0', body: '# Future release\n', bodySha256: sha256Hex('# Future release\n') },
    approval: { environments: { npm: 'npm', pypi: 'pypi', rubygems: 'rubygems', cratesIo: 'crates-io' }, effects: ['publish npm', 'publish PyPI', 'publish RubyGems', 'create tags', 'create GitHub Release'], publicAssets, bundleFiles: [...artifacts.map(artifact => artifact.filename), `erpc-sdk-${version}.crate`, 'release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'] },
    licenseProfile: { nonRust: RELEASE_SET_NON_RUST_LICENSE_PROFILE, rust: 'MIT AND Apache-2.0' }, toolchain: { node: '24', python: '3.12', go: '1.26', ruby: '3.1', rust: '1.85.0' },
  })

  await writeFile(join(bundle, 'release-set-plan.json'), `${canonicalJson(plan)}\n`)
  await writeFile(join(bundle, 'release-set-plan.sha256'), `${releaseSetPlanDigest(plan)}\n`)
  await writeFile(join(bundle, 'release-body.md'), plan.githubRelease.body)
  await writeFile(join(bundle, 'go-inventory.json'), `${canonicalJson(plan.go.inventory)}\n`)
  const checksumFiles = [...plan.approval.bundleFiles].filter(file => file !== 'checksums.txt')
  await writeFile(join(bundle, 'checksums.txt'), `${(await Promise.all(checksumFiles.map(async file => `${await digest(join(bundle, file))}  ./${file}`))).join('\n')}\n`)
  const planFile = join(directory, 'plan.json')
  await writeFile(planFile, `${canonicalJson(plan)}\n`)

  const validContext = { repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', eventName: 'workflow_dispatch', eventRef: 'refs/heads/main', eventSha: sourceCommit, expectedCommit: sourceCommit, checkoutHead: sourceCommit, checkoutStatus: '', workflowRef: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', workflowSha: sourceCommit }
  const binding = { schemaVersion: 2, kind: 'erpc-sdk-release-set-preparation-binding', repository: 'elsoul/erpc-sdk', repositoryId: '1429568627', workflowPath: '.github/workflows/release.yml', sourceCommit, versions: { nonRustVersion: version, rustVersion: version }, runId: '51', runAttempt: '1', artifactId: '52', planSha256: releaseSetPlanDigest(plan) }
  const run = { id: 51, run_attempt: 1, status: 'completed', conclusion: 'success', event: 'workflow_dispatch', head_branch: 'main', head_sha: sourceCommit, path: '.github/workflows/release.yml', repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 } }
  const metadata = { id: 52, name: `release-set-bundle-${sourceCommit}`, expired: false, size_in_bytes: 10, digest: `sha256:${'0'.repeat(64)}`, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/52/zip', workflow_run: { id: 51, repository_id: 1429568627, head_repository_id: 1429568627, head_sha: sourceCommit, head_branch: 'main', run_attempt: 1, path: '.github/workflows/release.yml' } }
  const bindingMetadata = { ...metadata, id: 53, name: 'release-set-binding-51-1', archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/53/zip' }
  return { artifacts, binding, bindingMetadata, bundle, digest, directory, gemRoot, metadata, npmFile, npmRoot, plan, planFile, run, sourceCommit, validContext, version }
}

/** The files a publish job reads back for that release set, and the environment that names them. */
export const makePreparedRelease = async t => {
  const releaseSet = await makeReleaseSet(t)
  const { binding, bindingMetadata, bundle, directory, metadata, plan, planFile, run, sourceCommit } = releaseSet
  const bindingFile = join(directory, 'binding.json')
  const bindingDirectory = join(directory, 'binding-directory')
  await mkdir(bindingDirectory)
  await writeFile(join(bindingDirectory, 'release-set-binding.json'), JSON.stringify(binding))
  await writeFile(bindingFile, JSON.stringify(binding))
  const bundleZip = join(directory, 'bundle.zip')
  const bindingZip = join(directory, 'binding.zip')
  await execFileAsync('zip', ['-q', bundleZip, ...plan.approval.bundleFiles], { cwd: bundle })
  await execFileAsync('zip', ['-q', bindingZip, 'release-set-binding.json'], { cwd: bindingDirectory })
  const bundleZipBytes = await readFile(bundleZip)
  const bindingZipBytes = await readFile(bindingZip)
  const strictMetadata = { ...metadata, size_in_bytes: bundleZipBytes.length, digest: `sha256:${sha256Hex(bundleZipBytes)}` }
  const strictBindingMetadata = { ...bindingMetadata, size_in_bytes: bindingZipBytes.length, digest: `sha256:${sha256Hex(bindingZipBytes)}` }
  const runFile = join(directory, 'run.json')
  const artifactMetadataFile = join(directory, 'artifact-metadata.json')
  const bindingMetadataFile = join(directory, 'binding-metadata.json')
  await writeFile(runFile, JSON.stringify(run))
  await writeFile(artifactMetadataFile, JSON.stringify(strictMetadata))
  await writeFile(bindingMetadataFile, JSON.stringify(strictBindingMetadata))
  const strictEnv = {
    RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile,
    RELEASE_SET_ARTIFACT_DIR: bundle, RELEASE_SET_BINDING_DIR: bindingDirectory, RELEASE_SET_BUNDLE_ZIP_FILE: bundleZip, RELEASE_SET_BINDING_ZIP_FILE: bindingZip,
    RELEASE_SET_RUN_FILE: runFile, RELEASE_SET_ARTIFACT_METADATA_FILE: artifactMetadataFile, RELEASE_SET_BINDING_METADATA_FILE: bindingMetadataFile,
    RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53',
    REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: sourceCommit,
    EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit,
  }
  return { ...releaseSet, bindingDirectory, bindingFile, bundleZip, bundleZipBytes, strictBindingMetadata, strictEnv, strictMetadata }
}
