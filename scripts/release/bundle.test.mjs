import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  ingestReleaseSetBundle,
  parseReleaseSetChecksums,
  validateReleaseSetPreparationBinding,
  validateReleaseSetPreparationMetadata,
  verifyReleaseSetArtifactZip,
} from './bundle.mjs'
import { sha256File } from './checks.mjs'
import { inspectReleaseSetArtifactBytes } from './package-archive.mjs'
import { makeReleaseSet } from './test-support/release-set.mjs'
import { execFileAsync } from './test-support/verifier.mjs'

test('a prepared bundle holds exactly the planned archives, and a file that is no archive is refused', async t => {
  const { artifacts, bundle, digest, directory, plan, sourceCommit } = await makeReleaseSet(t)
  assert.deepEqual((await ingestReleaseSetBundle({ plan, artifactDirectory: bundle })).prepared.map(item => item.filename).sort(), plan.approval.bundleFiles.filter(file => !['release-set-plan.json', 'release-set-plan.sha256', 'release-body.md', 'go-inventory.json', 'checksums.txt'].includes(file)).sort())
  const plain = join(directory, 'plain.tgz')
  await writeFile(plain, 'This is not an archive\n')
  const plainDigest = await digest(plain)
  await assert.rejects(() => inspectReleaseSetArtifactBytes({ ...artifacts[0], filename: 'plain.tgz', sha256: plainDigest }, plain, sourceCommit), /Archive|failed|malformed/i)
  assert.throws(() => parseReleaseSetChecksums(`${'a'.repeat(64)}  ./same\n${'b'.repeat(64)}  same\n`), /duplicates/)
})

test('the binding and the artifacts of a preparation must come from the approved run', async t => {
  const { binding, bindingMetadata, metadata, plan, run, sourceCommit, version } = await makeReleaseSet(t)
  validateReleaseSetPreparationBinding(binding, { plan, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53' } })
  assert.throws(() => validateReleaseSetPreparationBinding({ ...binding, bindingArtifactId: '53' }, { plan, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53' } }), /unknown field/)
  assert.throws(() => validateReleaseSetPreparationBinding({ ...binding, versions: { nonRustVersion: '9.9.9', rustVersion: version } }, { plan }), /version mismatch/)
  validateReleaseSetPreparationMetadata({ plan, run, artifact: metadata, bindingArtifact: bindingMetadata, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', sourceCommit, bundleName: `release-set-bundle-${sourceCommit}`, bindingName: 'release-set-binding-51-1' } })
  assert.throws(() => validateReleaseSetPreparationMetadata({ plan, run: { ...run, head_sha: 'd'.repeat(40) }, artifact: metadata, bindingArtifact: bindingMetadata, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', sourceCommit } }), /source mismatch/)
  for (const [mutation, message] of [
    [{ run: { ...run, conclusion: 'failure' } }, /did not succeed/],
    [{ run: { ...run, path: '.github/workflows/other.yml' } }, /workflow mismatch/],
    [{ artifact: { ...metadata, workflow_run: { ...metadata.workflow_run, id: 999 } } }, /run binding mismatch/],
    [{ artifact: { ...metadata, workflow_run: { ...metadata.workflow_run, head_repository_id: 999 } } }, /source repository binding mismatch/],
    [{ bindingArtifact: { ...bindingMetadata, expired: true } }, /is expired/],
  ]) assert.throws(() => validateReleaseSetPreparationMetadata({ plan, run, artifact: metadata, bindingArtifact: bindingMetadata, expected: { runId: '51', runAttempt: '1', artifactId: '52', bindingArtifactId: '53', sourceCommit }, ...mutation }), message)
})

test('B1 carries A3 recomputed ZIP/API binding, member-set, and symlink regressions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-a3-zip-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const consumed = join(directory, 'consumed')
  await mkdir(consumed)
  const binding = Buffer.from('{"kind":"erpc-sdk-release-set-preparation-binding","sourceCommit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}\n')
  await writeFile(join(consumed, 'release-set-binding.json'), binding)
  const makeZip = async (name, script) => {
    const zip = join(directory, name)
    await execFileAsync('python3', ['-c', script, zip, join(consumed, 'release-set-binding.json')])
    return zip
  }
  const validZip = await makeZip('valid.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.write(sys.argv[2],"release-set-binding.json"); z.close()')
  const metadataFor = async zip => ({ id: 53, name: 'release-set-binding-51-1', expired: false, size_in_bytes: (await stat(zip)).size, digest: `sha256:${await sha256File(zip)}`, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/53/zip' })
  const expected = { zipFile: validZip, metadata: await metadataFor(validZip), expectedId: '53', consumedDirectory: consumed, expectedName: 'release-set-binding-51-1' }
  assert.equal((await verifyReleaseSetArtifactZip(expected)).members[0], 'release-set-binding.json')

  const nestedConsumed = join(directory, 'nested-consumed')
  await mkdir(join(nestedConsumed, 'nested-bundle'), { recursive: true })
  await writeFile(join(nestedConsumed, 'nested-bundle', 'release-set-plan.json'), Buffer.from('{"source":"M"}\n'))
  const nestedZip = join(directory, 'nested.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.write(sys.argv[2],"nested-bundle/release-set-plan.json"); z.close()', nestedZip, join(nestedConsumed, 'nested-bundle', 'release-set-plan.json')])
  const nestedMetadata = { id: 53, name: 'release-set-binding-51-1', expired: false, size_in_bytes: (await stat(nestedZip)).size, digest: `sha256:${await sha256File(nestedZip)}`, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/53/zip' }
  assert.deepEqual((await verifyReleaseSetArtifactZip({ zipFile: nestedZip, metadata: nestedMetadata, expectedId: '53', consumedDirectory: nestedConsumed, expectedName: 'release-set-binding-51-1' })).members, ['nested-bundle/release-set-plan.json'])

  const changedZip = await makeZip('changed.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("release-set-binding.json",b"{\\"kind\\":\\"different\\"}\\n"); z.close()')
  const changedMetadata = await metadataFor(changedZip)
  await assert.rejects(() => verifyReleaseSetArtifactZip({ ...expected, zipFile: changedZip, metadata: changedMetadata }), /member bytes differ/)

  const unrelatedZip = await makeZip('unrelated.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("unrelated.json",b"{}\\n"); z.close()')
  const unrelatedMetadata = await metadataFor(unrelatedZip)
  await assert.rejects(() => verifyReleaseSetArtifactZip({ ...expected, zipFile: unrelatedZip, metadata: unrelatedMetadata }), /members do not equal consumed files/)

  const symlinkZip = await makeZip('symlink.zip', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("release-set-binding.json"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"release-set-binding.json"); z.close()')
  const symlinkMetadata = await metadataFor(symlinkZip)
  await assert.rejects(() => verifyReleaseSetArtifactZip({ ...expected, zipFile: symlinkZip, metadata: symlinkMetadata }), /non-regular|symlink/)
})
