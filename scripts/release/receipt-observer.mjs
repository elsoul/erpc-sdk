// Reading the receipts and the manifest back from the artifacts of the runs that made them.

import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { canonicalJson, fail, releaseSetKeys, requireEqual } from './checks.mjs'
import { RELEASE_SET_RECEIPT_FILENAMES } from './constants.mjs'
import { npmSafePath } from './observer-runtime.mjs'
import { validateReleaseSetPlan } from './plan.mjs'
import {
  buildReleaseSetProofManifest,
  releaseSetReceiptObserver,
  releaseSetValidateReceipt,
  validateReleaseSetProofManifest,
  validateReleaseSetProofReceipts,
} from './receipts.mjs'
import {
  githubObserveReleaseSetArtifact,
  githubRunAttempt,
  releaseSetArtifactBinding,
  releaseSetObserverIdentity,
  releaseSetPreparationTuple,
  releaseSetReceiptArtifactName,
  releaseSetReceiptRole,
  releaseSetRunIdentity,
  releaseSetSnapshotArtifactName,
} from './workflow-artifacts.mjs'

/** Authenticate a bounded subset of original one-member receipt artifacts before tag or Release effects. */
export async function observeReleaseSetReceiptArtifacts({ plan, preparation, receiptArtifacts, filenames, observer, workDir, request, now = () => performance.now(), currentProducer = true }) {
  const normalized = validateReleaseSetPlan(plan)
  const checkedPreparation = releaseSetPreparationTuple(preparation, 'Release-set receipt preparation')
  const names = filenames === undefined ? ['npm-proof.json', 'pypi-proof.json', 'rubygems-proof.json'] : [...filenames]
  releaseSetKeys(receiptArtifacts, names, 'Release-set receipt artifact map')
  const root = npmSafePath(workDir, 'Release-set receipt work directory')
  if ((await readdir(root, { withFileTypes: true })).length !== 0) fail('Release-set receipt work directory is not fresh')
  const observerIdentity = releaseSetObserverIdentity(observer, normalized.sourceCommit)
  const deadlineControl = { now, deadline: now() + 600_000 }
  const receipts = {}; const receiptBytes = {}; const actualBindings = {}; const observedRuns = new Map()
  for (const filename of names) {
    const binding = releaseSetArtifactBinding(receiptArtifacts[filename], `Release-set ${filename} binding`)
    const sameCurrent = binding.producer.runId === observerIdentity.runId && binding.producer.runAttempt === observerIdentity.runAttempt
    const producerKey = binding.producer.runId + '/' + binding.producer.runAttempt
    if (!observedRuns.has(producerKey)) observedRuns.set(producerKey, await githubRunAttempt(request, binding.producer, deadlineControl, `release-set-${releaseSetReceiptRole(filename)}`, currentProducer && sameCurrent))
    const observed = await githubObserveReleaseSetArtifact({ request, binding, expectedProducer: binding.producer, deadlineControl, workDir: root, expectedMembers: [filename], stage: `receipt-${releaseSetReceiptRole(filename)}`, current: currentProducer && sameCurrent })
    const bytes = observed.extracted.bytes.get(filename)
    let receipt
    try { receipt = JSON.parse(bytes.toString('utf8')) } catch { fail(`Release-set ${filename} receipt JSON is invalid`) }
    releaseSetValidateReceipt(receipt, filename, { plan: normalized, preparation: checkedPreparation })
    const receiptObserver = releaseSetReceiptObserver(receipt.observer, `Release-set ${filename} receipt observer`, normalized)
    requireEqual(canonicalJson(receiptObserver), canonicalJson(observed.binding.producer), `Release-set ${filename} producer lineage mismatch`)
    receipts[filename] = receipt; receiptBytes[filename] = bytes; actualBindings[filename] = observed.binding
  }
  return { receipts, receiptBytes, receiptArtifacts: actualBindings, producerRuns: Object.fromEntries(observedRuns) }
}

export const releaseSetSelector = selector => {
  releaseSetKeys(selector, ['mode', 'snapshot', 'receiptArtifacts', 'checkpoint'], 'Release-set proof selector')
  if (!['current', 'preserved-manifest', 'preserved-checkpoint'].includes(selector.mode)) fail('Release-set proof selector mode is invalid')
  if (selector.mode === 'current') {
    if (selector.snapshot === undefined || selector.receiptArtifacts === undefined || selector.checkpoint !== undefined) fail('Current release-set selector requires snapshot and receipt artifacts')
    releaseSetArtifactBinding(selector.snapshot, 'Release-set current snapshot')
  } else if (selector.mode === 'preserved-checkpoint') {
    if (selector.checkpoint === undefined || selector.snapshot !== undefined || selector.receiptArtifacts !== undefined) fail('Preserved checkpoint selector requires only checkpoint')
    releaseSetArtifactBinding(selector.checkpoint, 'Release-set manifest checkpoint')
  } else if (selector.snapshot !== undefined || selector.receiptArtifacts !== undefined || selector.checkpoint !== undefined) fail('Preserved manifest selector cannot carry source bindings')
  return selector
}

/** Authenticate the six source receipts and the immutable receipt-only snapshot. */
export async function observeReleaseSetProofSnapshot({ plan, preparation, selector, observer, workDir, request, now = () => performance.now(), currentProducer = true }) {
  const normalized = validateReleaseSetPlan(plan)
  const checkedPreparation = releaseSetPreparationTuple(preparation, 'Release-set snapshot preparation')
  const checkedSelector = releaseSetSelector(selector)
  const root = npmSafePath(workDir, 'Release-set snapshot work directory')
  if ((await readdir(root, { withFileTypes: true })).length !== 0) fail('Release-set snapshot work directory is not fresh')
  const deadlineControl = { now, deadline: now() + 600_000 }
  if (checkedSelector.mode === 'preserved-manifest') fail('Preserved manifest selector is verified by the Release observer')
  const producerIdentity = checkedSelector.mode === 'current'
    ? releaseSetRunIdentity(checkedSelector.snapshot.producer, 'Release-set snapshot producer')
    : releaseSetRunIdentity(checkedSelector.checkpoint.producer, 'Release-set checkpoint producer')
  if (observer !== undefined && checkedSelector.mode === 'current') {
    const currentIdentity = releaseSetObserverIdentity(observer, normalized.sourceCommit)
    requireEqual(canonicalJson(currentIdentity), canonicalJson(producerIdentity), 'Release-set current snapshot producer is not the current observer')
  }
  const sourceBindings = checkedSelector.mode === 'current' ? checkedSelector.receiptArtifacts : undefined
  const snapshotBinding = checkedSelector.mode === 'current' ? checkedSelector.snapshot : undefined
  if (checkedSelector.mode === 'preserved-checkpoint') {
    const checkpoint = await githubObserveReleaseSetArtifact({ request, binding: checkedSelector.checkpoint, deadlineControl, workDir: root, expectedMembers: ['release-set-proof-manifest.json'], stage: 'manifest-checkpoint', current: false })
    const bytes = checkpoint.extracted.bytes.get('release-set-proof-manifest.json')
    let manifest
    try { manifest = JSON.parse(bytes.toString('utf8')) } catch { fail('Release-set checkpoint manifest JSON is invalid') }
    const validated = validateReleaseSetProofManifest(manifest, { plan: normalized, preparation: checkedPreparation })
    const nestedRoot = join(root, 'checkpoint-lineage')
    await mkdir(nestedRoot)
    const nested = await observeReleaseSetProofSnapshot({ plan: normalized, preparation: checkedPreparation, selector: { mode: 'current', snapshot: validated.snapshot, receiptArtifacts: validated.receiptArtifacts }, observer: undefined, workDir: nestedRoot, request, now, currentProducer: false })
    requireEqual(canonicalJson(nested.manifest), canonicalJson(validated), 'Release-set checkpoint manifest lineage changed')
    return { ...nested, checkpointManifestBytes: bytes }
  }
  releaseSetKeys(sourceBindings, RELEASE_SET_RECEIPT_FILENAMES, 'Release-set source receipt artifact map')
  await githubRunAttempt(request, producerIdentity, deadlineControl, 'release-set-snapshot', currentProducer)
  const snapshotExpectedName = releaseSetSnapshotArtifactName(producerIdentity.runId, producerIdentity.runAttempt)
  requireEqual(snapshotBinding.artifactName, snapshotExpectedName, 'Release-set snapshot artifact name mismatch')
  const snapshot = await githubObserveReleaseSetArtifact({ request, binding: snapshotBinding, expectedProducer: producerIdentity, deadlineControl, workDir: root, expectedMembers: [...RELEASE_SET_RECEIPT_FILENAMES], stage: 'proof-snapshot', current: currentProducer })
  const receipts = {}
  const receiptBytes = {}
  const actualReceiptBindings = {}
  const observedProducerRuns = new Map()
  for (const filename of RELEASE_SET_RECEIPT_FILENAMES) {
    const binding = releaseSetArtifactBinding(sourceBindings[filename], `Release-set ${filename} binding`)
    const expectedName = releaseSetReceiptArtifactName(filename, binding.producer.runId, binding.producer.runAttempt)
    requireEqual(binding.artifactName, expectedName, `Release-set ${filename} artifact name mismatch`)
    const sameCurrent = binding.producer.runId === producerIdentity.runId && binding.producer.runAttempt === producerIdentity.runAttempt
    if (!observedProducerRuns.has(`${binding.producer.runId}/${binding.producer.runAttempt}`)) {
      observedProducerRuns.set(`${binding.producer.runId}/${binding.producer.runAttempt}`, await githubRunAttempt(request, binding.producer, deadlineControl, `release-set-${releaseSetReceiptRole(filename)}`, currentProducer && sameCurrent))
    }
    const observed = await githubObserveReleaseSetArtifact({ request, binding, expectedProducer: binding.producer, deadlineControl, workDir: root, expectedMembers: [filename], stage: `receipt-${releaseSetReceiptRole(filename)}`, current: currentProducer && sameCurrent })
    const bytes = observed.extracted.bytes.get(filename)
    const snapshotBytes = snapshot.extracted.bytes.get(filename)
    requireEqual(Buffer.compare(bytes, snapshotBytes), 0, `Release-set ${filename} differs from snapshot receipt bytes`)
    try { receipts[filename] = JSON.parse(bytes.toString('utf8')) } catch { fail(`Release-set ${filename} receipt JSON is invalid`) }
    receiptBytes[filename] = bytes
    actualReceiptBindings[filename] = observed.binding
  }
  const checkedReceipts = validateReleaseSetProofReceipts({ plan: normalized, preparation: checkedPreparation, receipts, receiptBytes })
  for (const filename of RELEASE_SET_RECEIPT_FILENAMES) {
    const receiptObserver = releaseSetReceiptObserver(checkedReceipts.receipts[filename].observer, `Release-set ${filename} receipt observer`, normalized)
    requireEqual(canonicalJson(receiptObserver), canonicalJson(actualReceiptBindings[filename].producer), `Release-set ${filename} producer lineage mismatch`)
  }
  const manifest = buildReleaseSetProofManifest({ plan: normalized, preparation: checkedPreparation, snapshot: snapshot.binding, receipts: checkedReceipts.receipts, receiptBytes, receiptArtifacts: actualReceiptBindings })
  return { selector: checkedSelector, snapshot: snapshot.binding, receiptArtifacts: actualReceiptBindings, receipts: checkedReceipts.receipts, receiptBytes, receiptDigests: checkedReceipts.receiptDigests, manifest, producerRuns: Object.fromEntries(observedProducerRuns) }
}
