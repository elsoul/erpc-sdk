import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import test from 'node:test'

import { hash, runVerifierCli, sha } from './release/test-support/verifier.mjs'

test('every internal verifier mode rejects extra, duplicate, and conflicting CLI arguments', async () => {
  const workflowEnvironment = {
    REPOSITORY: 'elsoul/erpc-sdk',
    REPOSITORY_ID: '1429568627',
    EVENT_NAME: 'workflow_dispatch',
    EVENT_REF: 'refs/heads/main',
    EVENT_SHA: sha,
    EXPECTED_COMMIT: sha,
    CHECKOUT_HEAD: sha,
    EXPECTED_VERSION: '0.10.0',
    PUBLISH: 'false',
    APPROVED_SHA256: '',
  }
  const registryEnvironment = {
    REGISTRY_STATUS: '200',
    REGISTRY_RESPONSE_FILE: '/dev/null',
    EXPECTED_VERSION: '0.10.0',
    APPROVED_SHA256: hash,
  }
  const archiveEnvironment = {
    ARCHIVE_LIST_FILE: '/dev/null',
    MANIFEST_FILE: '/dev/null',
    VCS_INFO_FILE: '/dev/null',
    EXPECTED_VERSION: '0.10.0',
    EXPECTED_COMMIT: sha,
  }
  const selectEnvironment = {
    ARCHIVE_DIR: '/tmp/erpc-sdk-no-such-archive-directory',
    EXPECTED_VERSION: '0.10.0',
  }
  const npmModeEnvironment = { RELEASE_SET_NPM_OUTPUT_FILE: '/tmp/erpc-sdk-npm-mode-test.json', RELEASE_SET_NPM_WORK_DIR: '/tmp/erpc-sdk-npm-mode-test-work' }
  await mkdir(npmModeEnvironment.RELEASE_SET_NPM_WORK_DIR, { recursive: true })
  const pypiModeEnvironment = { RELEASE_SET_PYPI_OUTPUT_FILE: '/tmp/erpc-sdk-pypi-mode-test.json', RELEASE_SET_PYPI_WORK_DIR: '/tmp/erpc-sdk-pypi-mode-test-work' }
  await mkdir(pypiModeEnvironment.RELEASE_SET_PYPI_WORK_DIR, { recursive: true })
  const rubyGemsModeEnvironment = { RELEASE_SET_RUBYGEMS_OUTPUT_FILE: '/tmp/erpc-sdk-rubygems-mode-test.json', RELEASE_SET_RUBYGEMS_WORK_DIR: '/tmp/erpc-sdk-rubygems-mode-test-work' }
  await mkdir(rubyGemsModeEnvironment.RELEASE_SET_RUBYGEMS_WORK_DIR, { recursive: true })
  const rustModeEnvironment = { RELEASE_SET_RUST_OUTPUT_FILE: '/tmp/erpc-sdk-rust-mode-test.json', RELEASE_SET_RUST_WORK_DIR: '/tmp/erpc-sdk-rust-mode-test-work' }
  await mkdir(rustModeEnvironment.RELEASE_SET_RUST_WORK_DIR, { recursive: true })
  const goModeEnvironment = { RELEASE_SET_GO_OUTPUT_FILE: '/tmp/erpc-sdk-go-mode-test.json', RELEASE_SET_GO_WORK_DIR: '/tmp/erpc-sdk-go-mode-test-work' }
  await mkdir(goModeEnvironment.RELEASE_SET_GO_WORK_DIR, { recursive: true })
  const githubModeEnvironment = { RELEASE_SET_GITHUB_OUTPUT_FILE: '/tmp/erpc-sdk-github-mode-test.json', RELEASE_SET_GITHUB_WORK_DIR: '/tmp/erpc-sdk-github-mode-test-work' }
  await mkdir(githubModeEnvironment.RELEASE_SET_GITHUB_WORK_DIR, { recursive: true })
  const cases = [
    [['--workflow-guard', '--unknown'], workflowEnvironment],
    [['--workflow-guard', '--scope', 'all'], workflowEnvironment],
    [['--workflow-guard', '--workflow-guard'], workflowEnvironment],
    [['--registry-check', '--unknown'], registryEnvironment],
    [['--registry-check', '--registry-check'], registryEnvironment],
    [['--archive-check', '--scope', 'rust'], archiveEnvironment],
    [['--archive-check', '--archive-check'], archiveEnvironment],
    [['--select-archive', '--scope', 'rust'], selectEnvironment],
    [['--select-archive', '--select-archive'], selectEnvironment],
    [['--release-set-ci-select', '--unknown'], {}],
    [['--release-set-ci-proof', '--unknown'], {}],
    [['--release-set-preflight', '--unknown'], {}],
    [['--release-set-prepare-guard', '--unknown'], {}],
    [['--release-set-prepare', '--unknown'], {}],
    [['--release-set-validate', '--unknown'], {}],
    [['--release-set-verify', '--unknown'], {}],
    [['--release-set-assemble', '--unknown'], {}],
    [['--release-set-receipts-observe', '--unknown'], {}],
    [['--release-set-snapshot-observe', '--unknown'], {}],
    [['--release-set-manifest-observe', '--unknown'], {}],
    [['--release-set-checkpoint-observe', '--unknown'], {}],
    [['--release-set-npm-observe', '--unknown'], npmModeEnvironment],
    [['--release-set-npm-observe', '--release-set-npm-observe'], npmModeEnvironment],
    [['--release-set-pypi-observe', '--unknown'], pypiModeEnvironment],
    [['--release-set-pypi-observe', '--release-set-pypi-observe'], pypiModeEnvironment],
    [['--release-set-rubygems-observe', '--unknown'], rubyGemsModeEnvironment],
    [['--release-set-rubygems-observe', '--release-set-rubygems-observe'], rubyGemsModeEnvironment],
    [['--release-set-rust-observe', '--unknown'], rustModeEnvironment],
    [['--release-set-rust-observe', '--release-set-rust-observe'], rustModeEnvironment],
    [['--release-set-go-observe', '--unknown'], goModeEnvironment],
    [['--release-set-go-observe', '--release-set-go-observe'], goModeEnvironment],
    [['--release-set-github-observe', '--unknown'], githubModeEnvironment],
    [['--release-set-github-observe', '--release-set-github-observe'], githubModeEnvironment],
  ]
  for (const [arguments_, environment] of cases) {
    await assert.rejects(
      runVerifierCli(arguments_, environment),
      /accepts exactly one mode argument/,
    )
  }
})
