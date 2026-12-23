import assert from 'node:assert/strict'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { verifyReleaseSetPreparation } from './bundle.mjs'
import { sha256Hex } from './checks.mjs'
import { releaseSetPlanDigest } from './plan.mjs'
import { makePreparedRelease } from './test-support/release-set.mjs'
import { execFileAsync, runVerifierCli } from './test-support/verifier.mjs'

test('--release-set-verify accepts what a run uploaded and refuses the IDs of another run', async t => {
  const { binding, bundle, bundleZip, bundleZipBytes, directory, plan, sourceCommit, strictEnv, validContext } = await makePreparedRelease(t)
  await runVerifierCli(['--release-set-verify'], strictEnv)
  const {
    RELEASE_SET_RUN_FILE: _baselineRunFile,
    RELEASE_SET_ARTIFACT_METADATA_FILE: _baselineArtifactMetadataFile,
    RELEASE_SET_BINDING_METADATA_FILE: _baselineBindingMetadataFile,
    RELEASE_SET_BINDING_FILE: _baselineBindingFile,
    RELEASE_SET_BINDING_DIR: _baselineBindingDirectory,
    RELEASE_SET_BUNDLE_ZIP_FILE: _baselineBundleZipFile,
    RELEASE_SET_BINDING_ZIP_FILE: _baselineBindingZipFile,
    RELEASE_SET_PREPARED_RUN_ID: _baselinePreparedRunId,
    RELEASE_SET_PREPARED_RUN_ATTEMPT: _baselinePreparedRunAttempt,
    RELEASE_SET_PREPARED_ARTIFACT_ID: _baselinePreparedArtifactId,
    RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: _baselinePreparedBindingArtifactId,
    ...producerEnvBase
  } = strictEnv
  const producerPairs = [
    { runId: '74101', runAttempt: '1', artifactId: '74153', bindingArtifactId: '74171' },
    { runId: '89201', runAttempt: '1', artifactId: '89273', bindingArtifactId: '89291' },
  ]
  const makeUploadService = allocation => {
    let bundleUpload
    let bindingUpload
    const upload = async (kind, bytes) => {
      if (kind === 'bundle' && bundleUpload !== undefined) throw new Error('fixture bundle upload called more than once')
      if (kind === 'binding' && bindingUpload !== undefined) throw new Error('fixture binding upload called more than once')
      if (kind === 'binding' && bundleUpload === undefined) throw new Error('fixture binding upload requires bundle upload')
      const capturedBytes = Buffer.from(bytes)
      const captured = {
        kind,
        id: kind === 'bundle' ? allocation.artifactId : allocation.bindingArtifactId,
        bytes: capturedBytes,
        sizeInBytes: capturedBytes.length,
        sha256: sha256Hex(capturedBytes),
      }
      captured.archiveDownloadUrl = `https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/${captured.id}/zip`
      if (kind === 'bundle') bundleUpload = captured
      else bindingUpload = captured
      return captured
    }
    return {
      upload,
      get bindingArtifactId() {
        if (bindingUpload === undefined) throw new Error('fixture binding artifact ID unavailable before upload')
        return bindingUpload.id
      },
    }
  }
  const producerApiRecord = (upload, name, producerRun) => ({
    id: Number(upload.id),
    name,
    expired: false,
    size_in_bytes: upload.sizeInBytes,
    digest: `sha256:${upload.sha256}`,
    archive_download_url: upload.archiveDownloadUrl,
    workflow_run: {
      id: producerRun.id,
      repository_id: 1429568627,
      head_repository_id: 1429568627,
      head_sha: sourceCommit,
      head_branch: 'main',
      run_attempt: producerRun.run_attempt,
      path: '.github/workflows/release.yml',
    },
  })
  const bindingBodyFields = ({ runId, runAttempt, artifactId }) => ({
    schemaVersion: binding.schemaVersion,
    kind: binding.kind,
    repository: binding.repository,
    repositoryId: binding.repositoryId,
    workflowPath: binding.workflowPath,
    sourceCommit: binding.sourceCommit,
    versions: binding.versions,
    runId,
    runAttempt,
    artifactId,
    planSha256: binding.planSha256,
  })
  for (const [producerIndex, allocation] of producerPairs.entries()) {
    const service = makeUploadService(allocation)
    const producerRun = {
      id: Number(allocation.runId),
      run_attempt: Number(allocation.runAttempt),
      status: 'completed',
      conclusion: 'success',
      event: 'workflow_dispatch',
      head_branch: 'main',
      head_sha: sourceCommit,
      path: '.github/workflows/release.yml',
      repository: { full_name: 'elsoul/erpc-sdk', id: 1429568627 },
    }
    const producerRunFile = join(directory, `producer-${allocation.artifactId}-run.json`)
    await writeFile(producerRunFile, JSON.stringify(producerRun))
    const frozenBundle = await service.upload('bundle', bundleZipBytes)
    assert.equal(frozenBundle.id, allocation.artifactId)
    assert.equal(frozenBundle.sizeInBytes, bundleZipBytes.length)
    assert.equal(frozenBundle.sha256, sha256Hex(bundleZipBytes))
    const producerBindingBody = bindingBodyFields({ runId: allocation.runId, runAttempt: allocation.runAttempt, artifactId: frozenBundle.id })
    assert.equal(Object.hasOwn(producerBindingBody, 'bindingArtifactId'), false)
    const producerBindingDirectory = join(directory, `producer-${allocation.artifactId}-binding-directory`)
    await mkdir(producerBindingDirectory)
    const producerBindingFile = join(directory, `producer-${allocation.artifactId}-binding.json`)
    const producerBindingJson = JSON.stringify(producerBindingBody)
    const producerBindingBodyDigest = sha256Hex(Buffer.from(producerBindingJson))
    await writeFile(producerBindingFile, producerBindingJson)
    await writeFile(join(producerBindingDirectory, 'release-set-binding.json'), producerBindingJson)
    const producerBindingZip = join(directory, `producer-${allocation.artifactId}-binding.zip`)
    await execFileAsync('zip', ['-q', producerBindingZip, 'release-set-binding.json'], { cwd: producerBindingDirectory })
    const frozenBindingBytes = await readFile(producerBindingZip)
    const frozenBindingDigest = sha256Hex(frozenBindingBytes)
    assert.throws(() => service.bindingArtifactId, /unavailable before upload/)
    const allocatedBinding = await service.upload('binding', frozenBindingBytes)
    assert.equal(service.bindingArtifactId, allocatedBinding.id)
    assert.equal(allocatedBinding.id, allocation.bindingArtifactId)
    assert.equal(allocatedBinding.sizeInBytes, frozenBindingBytes.length)
    assert.equal(allocatedBinding.sha256, frozenBindingDigest)
    assert.equal(sha256Hex(await readFile(producerBindingFile)), producerBindingBodyDigest)
    assert.equal(sha256Hex(await readFile(producerBindingZip)), frozenBindingDigest)
    assert.equal(sha256Hex(await readFile(bundleZip)), frozenBundle.sha256)
    const bundleName = `release-set-bundle-${sourceCommit}`
    const bindingName = `release-set-binding-${allocation.runId}-${allocation.runAttempt}`
    const producerArtifact = producerApiRecord(frozenBundle, bundleName, producerRun)
    const producerBindingArtifact = producerApiRecord(allocatedBinding, bindingName, producerRun)
    const producerArtifactMetadataFile = join(directory, `producer-${allocation.artifactId}-artifact-metadata.json`)
    const producerBindingMetadataFile = join(directory, `producer-${allocation.artifactId}-binding-metadata.json`)
    await writeFile(producerArtifactMetadataFile, JSON.stringify(producerArtifact))
    await writeFile(producerBindingMetadataFile, JSON.stringify(producerBindingArtifact))
    const producerExpected = {
      runId: allocation.runId,
      runAttempt: allocation.runAttempt,
      artifactId: frozenBundle.id,
      bindingArtifactId: allocatedBinding.id,
      sourceCommit,
      bundleName,
      bindingName,
    }
    const producerEnv = {
      ...producerEnvBase,
      RELEASE_SET_RUN_FILE: producerRunFile,
      RELEASE_SET_ARTIFACT_DIR: bundle,
      RELEASE_SET_BINDING_FILE: producerBindingFile,
      RELEASE_SET_BINDING_DIR: producerBindingDirectory,
      RELEASE_SET_BUNDLE_ZIP_FILE: bundleZip,
      RELEASE_SET_BINDING_ZIP_FILE: producerBindingZip,
      RELEASE_SET_ARTIFACT_METADATA_FILE: producerArtifactMetadataFile,
      RELEASE_SET_BINDING_METADATA_FILE: producerBindingMetadataFile,
      RELEASE_SET_PREPARED_RUN_ID: producerExpected.runId,
      RELEASE_SET_PREPARED_RUN_ATTEMPT: producerExpected.runAttempt,
      RELEASE_SET_PREPARED_ARTIFACT_ID: producerExpected.artifactId,
      RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: producerExpected.bindingArtifactId,
    }
    if (producerIndex === 1) {
      const staleExpectedEnv = {
        ...producerEnv,
        RELEASE_SET_PREPARED_ARTIFACT_ID: producerPairs[0].artifactId,
        RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: producerPairs[0].bindingArtifactId,
      }
      await assert.rejects(runVerifierCli(['--release-set-verify'], staleExpectedEnv), /ID mismatch/)
      t.diagnostic(`stale expected pair ${producerPairs[0].artifactId}/${producerPairs[0].bindingArtifactId} rejected against allocated ${frozenBundle.id}/${allocatedBinding.id}`)
    }
    const helperResult = await verifyReleaseSetPreparation({
      plan,
      context: validContext,
      run: producerRun,
      artifact: producerArtifact,
      bindingArtifact: producerBindingArtifact,
      binding: producerBindingBody,
      bundleZip,
      bindingZip: producerBindingZip,
      artifactDirectory: bundle,
      bindingDirectory: producerBindingDirectory,
      expected: producerExpected,
    })
    assert.equal(helperResult.bundleZip.id, Number(frozenBundle.id))
    assert.equal(helperResult.bindingZip.id, Number(allocatedBinding.id))
    await runVerifierCli(['--release-set-verify'], producerEnv)
    t.diagnostic(`producer allocation pair ${producerIndex + 1}: bundle=${frozenBundle.id}, binding=${allocatedBinding.id}`)
  }
})

test('--release-set-verify refuses a binding, an archive or an environment that differs from the approved one', async t => {
  const { binding, bindingDirectory, bindingFile, bundle, directory, plan, planFile, sourceCommit, strictBindingMetadata, strictEnv } = await makePreparedRelease(t)
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '54' }), /ID mismatch/)
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '9007199254740993' }), /safe positive numeric ID/)
  const differentBindingDirectory = join(directory, 'different-binding')
  await mkdir(differentBindingDirectory)
  const differentBinding = { ...binding, bindingArtifactId: '54' }
  const differentBindingFile = join(directory, 'different-binding.json')
  await writeFile(differentBindingFile, JSON.stringify(differentBinding))
  await writeFile(join(differentBindingDirectory, 'release-set-binding.json'), JSON.stringify(differentBinding))
  const differentBindingMetadataFile = join(directory, 'different-binding-metadata.json')
  await writeFile(differentBindingMetadataFile, JSON.stringify({ ...strictBindingMetadata, id: 54, archive_download_url: 'https://api.github.com/repos/elsoul/erpc-sdk/actions/artifacts/54/zip' }))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_FILE: differentBindingFile, RELEASE_SET_BINDING_DIR: differentBindingDirectory, RELEASE_SET_BINDING_METADATA_FILE: differentBindingMetadataFile, RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '54' }), /unknown field|ZIP member bytes differ|binding ZIP\/consumed binding mismatch/)
  await writeFile(join(bindingDirectory, 'unrelated.json'), 'unrelated')
  await assert.rejects(runVerifierCli(['--release-set-verify'], strictEnv), /ZIP members do not equal consumed files|exactly release-set-binding/)
  await rm(join(bindingDirectory, 'unrelated.json'))
  await writeFile(join(bindingDirectory, 'release-set-binding.json'), JSON.stringify(binding))
  const symlinkZip = join(directory, 'symlink-binding.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"release-set-binding.json"); z.writestr("release-set-binding.json",open(sys.argv[2],"rb").read()); z.close()', symlinkZip, bindingFile])
  const symlinkBytes = await readFile(symlinkZip)
  const symlinkMetadataFile = join(directory, 'symlink-binding-metadata.json')
  await writeFile(symlinkMetadataFile, JSON.stringify({ ...strictBindingMetadata, size_in_bytes: symlinkBytes.length, digest: `sha256:${sha256Hex(symlinkBytes)}` }))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_ZIP_FILE: symlinkZip, RELEASE_SET_BINDING_METADATA_FILE: symlinkMetadataFile }), /non-regular|symlink/)
  await assert.rejects(runVerifierCli(['--release-set-verify'], {
    RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile, RELEASE_SET_ARTIFACT_DIR: bundle,
    RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53',
    REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: sourceCommit,
    EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit,
  }), /Missing RELEASE_SET_RUN_FILE/)
  await assert.rejects(runVerifierCli(['--release-set-verify'], {
    RELEASE_SET_PLAN_FILE: planFile, RELEASE_SET_PLAN_SHA256: releaseSetPlanDigest(plan), RELEASE_SET_BINDING_FILE: bindingFile, RELEASE_SET_ARTIFACT_DIR: bundle,
    RELEASE_SET_PREPARED_RUN_ID: '51', RELEASE_SET_PREPARED_RUN_ATTEMPT: '1', RELEASE_SET_PREPARED_ARTIFACT_ID: '52', RELEASE_SET_PREPARED_BINDING_ARTIFACT_ID: '53',
    REPOSITORY: 'elsoul/erpc-sdk', REPOSITORY_ID: '1429568627', EVENT_NAME: 'workflow_dispatch', EVENT_REF: 'refs/heads/main', EVENT_SHA: 'd'.repeat(40), EXPECTED_COMMIT: sourceCommit, CHECKOUT_HEAD: sourceCommit, CHECKOUT_STATUS: '', WORKFLOW_REF: 'elsoul/erpc-sdk/.github/workflows/release.yml@refs/heads/main', WORKFLOW_SHA: sourceCommit,
  }), /event SHA mismatch|Missing RELEASE_SET_RUN_FILE/)
  const recomputedBindingMetadata = async zipFile => {
    const bytes = await readFile(zipFile)
    return { ...strictBindingMetadata, size_in_bytes: bytes.length, digest: `sha256:${sha256Hex(bytes)}` }
  }
  const b1DifferentBindingDirectory = join(directory, 'b1-different-binding-directory')
  await mkdir(b1DifferentBindingDirectory)
  await writeFile(join(b1DifferentBindingDirectory, 'release-set-binding.json'), JSON.stringify({ ...binding, sourceCommit: 'd'.repeat(40) }))
  const b1DifferentBindingZip = join(directory, 'b1-different-binding.zip')
  await execFileAsync('zip', ['-q', b1DifferentBindingZip, 'release-set-binding.json'], { cwd: b1DifferentBindingDirectory })
  const b1DifferentBindingMetadataFile = join(directory, 'b1-different-binding-metadata.json')
  await writeFile(b1DifferentBindingMetadataFile, JSON.stringify(await recomputedBindingMetadata(b1DifferentBindingZip)))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_DIR: b1DifferentBindingDirectory, RELEASE_SET_BINDING_ZIP_FILE: b1DifferentBindingZip, RELEASE_SET_BINDING_METADATA_FILE: b1DifferentBindingMetadataFile }), /binding ZIP\/consumed binding mismatch/)

  const b1UnrelatedBindingDirectory = join(directory, 'b1-unrelated-binding-directory')
  await mkdir(b1UnrelatedBindingDirectory)
  await writeFile(join(b1UnrelatedBindingDirectory, 'unrelated.json'), '{"unrelated":true}\n')
  const b1UnrelatedBindingZip = join(directory, 'b1-unrelated-binding.zip')
  await execFileAsync('zip', ['-q', b1UnrelatedBindingZip, 'unrelated.json'], { cwd: b1UnrelatedBindingDirectory })
  const b1UnrelatedBindingMetadataFile = join(directory, 'b1-unrelated-binding-metadata.json')
  await writeFile(b1UnrelatedBindingMetadataFile, JSON.stringify(await recomputedBindingMetadata(b1UnrelatedBindingZip)))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_DIR: b1UnrelatedBindingDirectory, RELEASE_SET_BINDING_ZIP_FILE: b1UnrelatedBindingZip, RELEASE_SET_BINDING_METADATA_FILE: b1UnrelatedBindingMetadataFile }), /exactly release-set-binding/)

  const typedSymlinkZip = join(directory, 'b1-typed-symlink-binding.zip')
  await execFileAsync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); i=zipfile.ZipInfo("link"); i.create_system=3; i.external_attr=(0o120777 << 16); z.writestr(i,"release-set-binding.json"); z.writestr("release-set-binding.json",open(sys.argv[2],"rb").read()); z.close()', typedSymlinkZip, bindingFile])
  const typedSymlinkMetadataFile = join(directory, 'b1-typed-symlink-binding-metadata.json')
  await writeFile(typedSymlinkMetadataFile, JSON.stringify(await recomputedBindingMetadata(typedSymlinkZip)))
  await assert.rejects(runVerifierCli(['--release-set-verify'], { ...strictEnv, RELEASE_SET_BINDING_ZIP_FILE: typedSymlinkZip, RELEASE_SET_BINDING_METADATA_FILE: typedSymlinkMetadataFile }), /non-regular|symlink/)
})
