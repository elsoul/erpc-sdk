import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

// The original release, including the actual protected PyPI publisher. A
// recovery controller has a different commit and never assumes that identity.
export const recovery0120 = Object.freeze({
  kind: 'erpc-sdk-0.12.0-observer-recovery',
  repository: 'elsoul/erpc-sdk',
  repositoryId: '1429568627',
  workflowPath: '.github/workflows/release.yml',
  sourceM: '4cf5d135c887aa619aa12573ffc23e7b31f71015',
  planSha256: '60ff79e1a19f1d2cc76bd6e3d6c3549ded631e7de19a6252d62d6135ef112109',
  publishRun: '46986189332',
  publishAttempt: '1',
  pypiJob: '143840788111',
})
export const originalReceiptHashes = Object.freeze({
  'npm-proof.json': '178a80cb89561fed310a9f441d4a4b41bf5cbf41b0543942f7fdb8c458ce8075',
  'rubygems-proof.json': 'f027a08c802a81cdc1bda271ecc6ea53c87bcded3dc262602e935842a14cb905',
})
export function insist(condition, message) {
  if (!condition) throw new Error(`0.12.0 recovery: ${message}`)
}

export function recoveryContext({ controlCommit, runId, runAttempt, ciRunId, ciAttempt, ciJobId }) {
  insist(
    typeof controlCommit === 'string' &&
      /^[a-f0-9]{40}$/.test(controlCommit) &&
      controlCommit !== recovery0120.sourceM,
    'invalid controller commit'
  )
  for (const id of [runId, runAttempt, ciRunId, ciAttempt, ciJobId]) {
    insist(
      typeof id === 'string' && /^[1-9][0-9]*$/.test(id) && Number.isSafeInteger(Number(id)),
      'invalid run, attempt or job ID'
    )
  }
  const context = { ...recovery0120, controlCommit, runId, runAttempt, ciRunId, ciAttempt, ciJobId }
  const contextSha256 = createHash('sha256').update(JSON.stringify(context)).digest('hex')
  return { ...context, contextSha256 }
}

export function recoveryOptions(context) {
  insist(
    isDeepStrictEqual(context, recoveryContext(context)),
    'recovery context differs from its fixed scope'
  )
  const original = Object.keys(originalReceiptHashes)
  return {
    recovery: true,
    context,
    contextSha256: context.contextSha256,
    observerSourceCommit: context.controlCommit,
    observerSources: Object.fromEntries(original.map((name) => [name, context.sourceM])),
    publisherSources: {
      'erpc_sdk-0.12.0-py3-none-any.whl': context.sourceM,
      'erpc_sdk-0.12.0.tar.gz': context.sourceM,
    },
    historicalReceiptFiles: original,
  }
}

export function validate0120Options(options) {
  const expected = recoveryOptions(options.context)
  insist(isDeepStrictEqual(options, expected), 'unauthenticated observer or publisher override')
  return expected
}

export function bind0120Receipt(filename, receipt, raw, planHash, context) {
  insist(planHash === recovery0120.planSha256, 'receipt is for a different plan')
  insist(
    receipt.auth?.requested === false && receipt.auth?.uploadAttempted === false,
    'observation attempted registry authentication or upload'
  )
  const prep = receipt.preparation
  insist(
    prep?.sourceCommit === recovery0120.sourceM &&
      prep.planSha256 === recovery0120.planSha256 &&
      String(prep.runId) === '46985456487' &&
      String(prep.runAttempt) === '1' &&
      String(prep.artifactId) === '15662445868' &&
      String(prep.bindingArtifactId) === '15661846230',
    'preparation binding changed'
  )
  const original = Object.hasOwn(originalReceiptHashes, filename)
  if (original) {
    insist(
      createHash('sha256').update(raw).digest('hex') === originalReceiptHashes[filename],
      'original receipt bytes changed'
    )
  } else {
    insist(receipt.recoveryContextSha256 === context.contextSha256, 'missing recovery context digest')
  }
  const who = receipt.observer
  insist(
    who?.sourceCommit === (original ? context.sourceM : context.controlCommit) &&
      String(who.runId) === (original ? context.publishRun : context.runId) &&
      String(who.runAttempt) === (original ? context.publishAttempt : context.runAttempt),
    'receipt observer lineage changed'
  )
  if (filename === 'pypi-proof.json') {
    const invocation = `https://github.com/${context.repository}/actions/runs/${context.publishRun}/attempts/${context.publishAttempt}`
    for (const file of receipt.files) {
      insist(
        file.publisher.sourceCommit === context.sourceM &&
          String(file.publisher.publisherRunId) === context.publishRun &&
          String(file.publisher.publisherAttempt) === context.publishAttempt &&
          file.publisher.invocation === invocation &&
          file.certificateClaims?.['1.3.6.1.4.1.57264.1.21'] === invocation,
        'PyPI attestation does not identify the original publisher'
      )
    }
  }
}
