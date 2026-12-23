// The commands of `release-rust.yml`: the guard of the run, the state of crates.io, and the choice
// and the check of the archive.

import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import {
  canonicalJson,
  fail,
  requireArchiveSha,
  requireEqual,
  requireSha,
  requireStableVersion,
} from './checks.mjs'
import { env, requireExactInternalMode } from './command-input.mjs'
import { CRATE_NAME, EXPECTED_REPOSITORY, EXPECTED_REPOSITORY_ID } from './constants.mjs'
import { classifyRegistryResponse } from './crates-observer.mjs'
import { inspectRust011Archive } from './rust-archive.mjs'

/**
 * Validate the exact event/source binding shared by the Rust workflow jobs.
 * This is intentionally pure so tests can exercise hostile event fixtures.
 */
export function validateWorkflowContext(context) {
  const {
    repository,
    repositoryId,
    eventName,
    eventRef,
    eventSha,
    expectedCommit,
    checkoutHead,
    expectedVersion,
    publish,
    approvedSha256,
  } = context
  requireEqual(repository, EXPECTED_REPOSITORY, 'Unexpected repository')
  requireEqual(
    String(repositoryId),
    EXPECTED_REPOSITORY_ID,
    'Unexpected repository ID',
  )
  requireEqual(eventName, 'workflow_dispatch', 'Rust release must be manually dispatched')
  requireEqual(eventRef, 'refs/heads/main', 'Rust release must run from main')
  requireSha(expectedCommit, 'Expected commit')
  requireSha(eventSha, 'Event commit')
  requireSha(checkoutHead, 'Checkout HEAD')
  requireEqual(expectedCommit, eventSha, 'Expected commit must match event commit')
  requireEqual(expectedCommit, checkoutHead, 'Checkout HEAD must match expected commit')
  requireStableVersion(expectedVersion, 'Expected version')

  const publishValue = publish === true || publish === 'true'
    ? true
    : publish === false || publish === 'false'
      ? false
      : fail('Publish input must be a boolean')
  if (approvedSha256 !== undefined && approvedSha256 !== '') {
    requireArchiveSha(approvedSha256, 'Approved crate hash')
  }
  if (publishValue && !approvedSha256) {
    fail('Publish requires a nonempty approved crate hash')
  }
  return { expectedCommit, expectedVersion, publish: publishValue, approvedSha256 }
}

/**
 * Select exactly one Cargo archive for the expected crate version. Cargo has
 * historically emitted both hyphenated and underscore spellings in different
 * contexts; a release must reject zero or multiple exact-version candidates.
 */
async function selectArchive(archiveDirectory, expectedVersion) {
  requireStableVersion(expectedVersion, 'Expected version')
  const candidates = [
    join(archiveDirectory, `${CRATE_NAME}-${expectedVersion}.crate`),
    join(archiveDirectory, `${CRATE_NAME.replaceAll('-', '_')}-${expectedVersion}.crate`),
  ]
  const existing = []
  for (const candidate of candidates) {
    try {
      if ((await lstat(candidate)).isFile()) existing.push(resolve(candidate))
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  if (existing.length !== 1) {
    fail(
      `Expected exactly one ${CRATE_NAME} ${expectedVersion} archive; ` +
        `found ${existing.length}`,
    )
  }
  return existing[0]
}

export const rustCommands = {
  async '--workflow-guard'(arguments_) {
    requireExactInternalMode(arguments_, '--workflow-guard')
    validateWorkflowContext({
      repository: env('REPOSITORY'),
      repositoryId: env('REPOSITORY_ID'),
      eventName: env('EVENT_NAME'),
      eventRef: env('EVENT_REF'),
      eventSha: env('EVENT_SHA'),
      expectedCommit: env('EXPECTED_COMMIT'),
      checkoutHead: env('CHECKOUT_HEAD'),
      expectedVersion: env('EXPECTED_VERSION'),
      publish: env('PUBLISH'),
      approvedSha256: process.env.APPROVED_SHA256 ?? '',
    })
    console.log('Rust release source and input guard passed.')
  },

  async '--registry-check'(arguments_) {
    requireExactInternalMode(arguments_, '--registry-check')
    const result = classifyRegistryResponse({
      status: env('REGISTRY_STATUS'),
      body: await readFile(env('REGISTRY_RESPONSE_FILE'), 'utf8'),
      expectedVersion: env('EXPECTED_VERSION'),
      expectedChecksum: process.env.APPROVED_SHA256 || undefined,
    })
    console.log(`${result.state}${result.checksum ? `:${result.checksum}` : ''}`)
    if (result.state !== 'absent' && result.state !== 'match') {
      fail(`Registry check stopped in ${result.state} state`)
    }
  },

  async '--archive-check'(arguments_) {
    requireExactInternalMode(arguments_, '--archive-check')
    const archive = await inspectRust011Archive({
      filePath: env('ARCHIVE_FILE'),
      packageList: process.env.PACKAGE_LIST_FILE === undefined ? undefined : await readFile(env('PACKAGE_LIST_FILE'), 'utf8'),
      archiveList: process.env.ARCHIVE_LIST_FILE === undefined ? undefined : await readFile(env('ARCHIVE_LIST_FILE'), 'utf8'),
      suppliedManifest: process.env.MANIFEST_FILE === undefined ? undefined : await readFile(env('MANIFEST_FILE'), 'utf8'),
      suppliedVcsInfo: process.env.VCS_INFO_FILE === undefined ? undefined : await readFile(env('VCS_INFO_FILE'), 'utf8'),
      expectedVersion: env('EXPECTED_VERSION'),
      expectedCommit: env('EXPECTED_COMMIT'),
      expectedArchiveSha256: process.env.APPROVED_SHA256 || undefined,
    })
    if (process.env.ARCHIVE_RESULT_FILE !== undefined) await writeFile(env('ARCHIVE_RESULT_FILE'), `${canonicalJson(archive)}\n`)
    console.log(`archive_sha256=${archive.sha256}`)
    console.log(`Rust 0.11 archive provenance and distribution contents passed (${archive.members.length} members).`)
  },

  async '--select-archive'(arguments_) {
    requireExactInternalMode(arguments_, '--select-archive')
    const archivePath = await selectArchive(
      env('ARCHIVE_DIR'),
      env('EXPECTED_VERSION'),
    )
    console.log(archivePath)
  },
}
