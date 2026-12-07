import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  canonicalJson,
  selectFoundationCIRun,
  validateReleaseSetCIEvidence,
  releaseSetPlanDigest,
  observePyPIRelease,
  observeRustArtifact,
  observeGoModule,
  validate0120Receipt,
  buildReleaseSetProofManifest,
  validateReleaseSetProofManifest,
  RELEASE_SET_RECEIPT_FILENAMES,
} from './verify-release.mjs'
import { collectRecoveryEvidence, readRecoveryArtifact } from './recovery-0120-evidence.mjs'
import {
  recovery0120 as fixed,
  recoveryOptions,
  recoveryContext,
  originalReceiptHashes,
  insist,
} from './recovery-0120-context.mjs'
import { ensureTags, findRelease, githubClient, publishRecoveryRelease } from './recovery-0120-github.mjs'

const original = Object.keys(originalReceiptHashes)
const all = RELEASE_SET_RECEIPT_FILENAMES
const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const jsonBytes = (value) => Buffer.from(canonicalJson(value) + '\n')
const numeric = (value) =>
  typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))
const names = {
  context: (r, a) => `release-0120-recovery-context-${r}-${a}`,
  manifest: (r, a) => `release-set-proof-manifest-${r}-${a}`,
  snapshot: (r, a) => `release-set-proof-receipts-${r}-${a}`,
  receipt: (f, r, a) => `release-set-${f.slice(0, -5)}-${r}-${a}`,
}

export function checkControlPaths(paths) {
  const permitted = new Set([
    '.github/workflows/release.yml',
    'docs/RELEASING.md',
    'registry/release-workflow.test.mjs',
    'scripts/verify-release.mjs',
    'scripts/verify-release.test.mjs',
    ...['context', 'controller', 'evidence', 'github'].flatMap((n) => [
      `scripts/recovery-0120-${n}.mjs`,
      `scripts/recovery-0120-${n}.test.mjs`,
    ]),
  ])
  insist(
    paths.length > 0 && paths.every((p) => permitted.has(p)),
    'controller changed files outside the recovery scope'
  )
}

function checkGitControl(control) {
  insist(/^[0-9a-f]{40}$/.test(control) && control !== fixed.sourceM, 'invalid control source')
  git(['merge-base', '--is-ancestor', fixed.sourceM, control])
  checkControlPaths(git(['diff', '--name-only', fixed.sourceM, control]).split('\n'))
}

export function checkDispatch(env, inputs, checkedHead, status) {
  insist(
    env.GITHUB_REPOSITORY === fixed.repository &&
      env.GITHUB_REPOSITORY_ID === fixed.repositoryId &&
      env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
      env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_WORKFLOW_REF === `${fixed.repository}/${fixed.workflowPath}@refs/heads/main` &&
      env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA &&
      env.GITHUB_SHA === inputs.expected_commit &&
      inputs.expected_version === '0.12.0' &&
      inputs.release_set_plan_sha256 === fixed.planSha256 &&
      inputs.recovery_mode === 'finish-0.12.0' &&
      inputs.release_set_mode === 'disabled' &&
      inputs.mode === 'publish',
    'invalid dispatch, version or approved plan'
  )
  insist(checkedHead === env.GITHUB_SHA && status === '', 'controller checkout mismatch')
}

async function currentContext(gh, env) {
  const { inputs } = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'))
  checkDispatch(env, inputs, git(['rev-parse', 'HEAD']), git(['status', '--porcelain']))
  checkGitControl(env.GITHUB_SHA)
  insist((await gh.get('commits/main'))?.sha === env.GITHUB_SHA, 'main moved after dispatch')
  const run = await gh.get(`actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`)
  insist(
    run?.head_sha === env.GITHUB_SHA &&
      run.head_branch === 'main' &&
      run.event === 'workflow_dispatch' &&
      run.path === fixed.workflowPath &&
      String(run.id) === env.GITHUB_RUN_ID &&
      String(run.run_attempt) === env.GITHUB_RUN_ATTEMPT &&
      run.repository?.full_name === fixed.repository &&
      String(run.repository.id) === fixed.repositoryId,
    'actual controller run differs from dispatch'
  )
  const workflow = await gh.get('actions/workflows/ci.yml')
  const runs = await gh.get(
    `actions/workflows/${workflow.id}/runs?branch=main&event=push&head_sha=${env.GITHUB_SHA}&per_page=100`
  )
  const selection = selectFoundationCIRun({ workflow, runs, expected: { sourceCommit: env.GITHUB_SHA } })
  const recheck = await gh.get(`actions/runs/${selection.id}/attempts/${selection.runAttempt}`)
  const jobs = await gh.get(`actions/runs/${selection.id}/attempts/${selection.runAttempt}/jobs?per_page=100`)
  return bindControlToCI(
    { workflow, runs, selection, recheck, jobs },
    env.GITHUB_SHA,
    env.GITHUB_RUN_ID,
    env.GITHUB_RUN_ATTEMPT
  )
}

export function bindControlToCI(evidence, controlCommit, runId, runAttempt) {
  const ci = validateReleaseSetCIEvidence(evidence, controlCommit)
  const context = recoveryContext({
    controlCommit,
    runId,
    runAttempt,
    ciRunId: ci.runId,
    ciAttempt: ci.runAttempt,
    ciJobId: ci.jobId,
  })
  checkControlCIRecord(
    context,
    evidence.recheck,
    evidence.jobs.jobs.find((job) => String(job.id) === ci.jobId)
  )
  return context
}

const observer = (c) => ({
  runId: c.runId,
  runAttempt: c.runAttempt,
  workflowPath: fixed.workflowPath,
  sourceCommit: c.controlCommit,
})

async function freshDirectory(directory, prefix) {
  await mkdir(directory, { recursive: true })
  return mkdtemp(join(directory, prefix + '-'))
}

async function sealedReceipt(r, filename, data, context) {
  // The unmodified observer returns its authenticated result. The recovery
  // job seals its own new receipt; the original npm and gem bytes are never edited.
  const bytes = jsonBytes({ ...r, recoveryContextSha256: context.contextSha256 })
  validate0120Receipt(bytes, filename, data.plan, data.preparation, recoveryOptions(context))
  await writeFile(join(data.proof, filename), bytes)
}

function pypiPublisher() {
  return {
    repository: fixed.repository,
    repositoryId: fixed.repositoryId,
    sourceCommit: fixed.sourceM,
    workflowPath: fixed.workflowPath,
    ref: 'refs/heads/main',
    event: 'workflow_dispatch',
    environment: 'pypi',
    publisherRunId: fixed.publishRun,
    publisherAttempt: fixed.publishAttempt,
  }
}

async function observePackages(data, context, env) {
  const descriptors = Object.fromEntries(
    data.plan.artifacts.filter((a) => a.kind.startsWith('pypi-')).map((a) => [a.kind, a])
  )
  const publishers = Object.fromEntries(Object.values(descriptors).map((d) => [d.filename, pypiPublisher()]))
  const common = { preparation: data.preparation, planSha256: fixed.planSha256, observer: observer(context) }
  const pyDir = await freshDirectory(data.root, 'python')
  const py = await observePyPIRelease({
    ...common,
    descriptors,
    publishers,
    workDir: pyDir,
    outputFile: join(data.root, 'observed-pypi.json'),
    toolPaths: { python: env.RECOVERY_PYTHON },
  })
  await sealedReceipt(py, 'pypi-proof.json', data, context)
  const rustDir = await freshDirectory(data.root, 'rust')
  const rust = await observeRustArtifact({
    ...common,
    descriptor: data.plan.rust,
    workDir: rustDir,
    outputFile: join(data.root, 'observed-rust.json'),
  })
  await sealedReceipt(rust, 'rust-proof.json', data, context)
  await writeFile(join(data.root, 'context.json'), jsonBytes(context))
}

function originalBinding(meta) {
  return {
    artifactId: String(meta.id),
    artifactName: meta.name,
    sha256: meta.digest.replace(/^sha256:/u, ''),
    sizeInBytes: meta.size_in_bytes,
    producer: {
      repository: fixed.repository,
      repositoryId: fixed.repositoryId,
      workflowPath: fixed.workflowPath,
      sourceCommit: fixed.sourceM,
      runId: fixed.publishRun,
      runAttempt: fixed.publishAttempt,
      ref: 'refs/heads/main',
      event: 'workflow_dispatch',
    },
  }
}

async function artifact(data, id, name, members, c) {
  insist(numeric(String(id)), 'invalid artifact ID')
  const directory = join(await freshDirectory(data.root, 'artifact'), 'contents')
  const result = await readRecoveryArtifact({
    id: String(id),
    name,
    members,
    directory,
    sourceCommit: c.controlCommit,
    runId: c.runId,
    runAttempt: c.runAttempt,
  })
  return { ...result, directory }
}

async function readReceipts(data, ctx, ids) {
  const receipts = {},
    raw = {},
    bindings = {}
  for (const [file, id] of Object.entries(ids)) {
    if (original.includes(file)) {
      raw[file] = await readFile(join(data.evidence, 'original', file))
      bindings[file] = originalBinding(file === 'npm-proof.json' ? data.npmArtifact : data.rubyArtifact)
    } else {
      const item = await artifact(data, id, names.receipt(file, ctx.runId, ctx.runAttempt), [file], ctx)
      raw[file] = await readFile(join(item.directory, file))
      bindings[file] = item.binding
    }
    receipts[file] = validate0120Receipt(raw[file], file, data.plan, data.preparation, recoveryOptions(ctx))
  }
  return { raw, receipts, bindings }
}

async function tagsAndGo(gh, data, ctx, env) {
  // Authenticate all four registry receipts before either tag can be written.
  const checked = await readReceipts(data, ctx, {
    'npm-proof.json': null,
    'rubygems-proof.json': null,
    'pypi-proof.json': env.RECOVERY_PYPI_ID,
    'rust-proof.json': env.RECOVERY_RUST_ID,
  })
  if (await findRelease(gh, data.plan)) {
    for (const n of [data.plan.tags.release, data.plan.tags.go]) {
      const r = await gh.get(`git/ref/tags/${n}`)
      insist(
        r?.ref === `refs/tags/${n}` && r.object?.type === 'commit' && r.object.sha === fixed.sourceM,
        'existing Release lacks its expected tag'
      )
    }
  }
  const tags = await ensureTags(gh)
  const common = { planSha256: fixed.planSha256, preparation: data.preparation, observer: observer(ctx) }
  await sealedReceipt(
    {
      ...common,
      schemaVersion: 1,
      kind: 'tag-public-observation',
      state: 'observed',
      complete: true,
      repository: fixed.repository,
      repositoryId: fixed.repositoryId,
      auth: { requested: false, uploadAttempted: false },
      observedAt: new Date().toISOString(),
      tags,
    },
    'tag-proof.json',
    data,
    ctx
  )
  const dir = await freshDirectory(data.root, 'go')
  const go = await observeGoModule({
    ...common,
    descriptor: data.plan.go,
    workDir: dir,
    outputFile: join(data.root, 'observed-go.json'),
    toolPaths: { go: env.RECOVERY_GO, git: env.RECOVERY_GIT, python3: env.RECOVERY_PYTHON },
  })
  await sealedReceipt(go, 'go-proof.json', data, ctx)
  for (const [name, bytes] of Object.entries(checked.raw)) await writeFile(join(data.proof, name), bytes)
}

function assertBinding(expected, observed) {
  insist(
    canonicalJson(expected) === canonicalJson(observed),
    'manifest lineage differs from authenticated GitHub ZIP'
  )
}

async function manifestAndFiles(data, ctx, ids, snapshotId, originalManifest) {
  const checked = await readReceipts(data, ctx, ids)
  const snap = await artifact(data, snapshotId, names.snapshot(ctx.runId, ctx.runAttempt), [...all], ctx)
  for (const file of all)
    insist(
      (await readFile(join(snap.directory, file))).equals(checked.raw[file]),
      'snapshot differs from individual authenticated receipt'
    )
  const manifest = buildReleaseSetProofManifest({
    plan: data.plan,
    preparation: data.preparation,
    snapshot: snap.binding,
    receipts: checked.receipts,
    receiptBytes: checked.raw,
    receiptArtifacts: checked.bindings,
    recoveryOptions: recoveryOptions(ctx),
  })
  if (originalManifest) {
    assertBinding(originalManifest.snapshot, manifest.snapshot)
    for (const f of all) assertBinding(originalManifest.receiptArtifacts[f], manifest.receiptArtifacts[f])
    insist(canonicalJson(originalManifest) === canonicalJson(manifest), 'recomputed manifest differs')
  }
  const files = { ...checked.raw, 'release-set-proof-manifest.json': jsonBytes(manifest) }
  for (const n of [...data.plan.artifacts.map((a) => a.filename), 'release-body.md', 'go-inventory.json'])
    files[n] = await readFile(join(data.evidence, 'bundle', n))
  return { manifest, files }
}

async function uniqueArtifact(gh, id, name) {
  const listing = await gh.get(`actions/runs/${id}/artifacts?name=${encodeURIComponent(name)}&per_page=100`)
  const rows = listing?.artifacts?.filter((x) => x.name === name && !x.expired) ?? []
  insist(rows.length === 1 && listing.total_count === 1, 'missing or ambiguous checkpoint artifact')
  return rows[0]
}

async function authenticateControl(gh, context) {
  recoveryOptions(context)
  checkGitControl(context.controlCommit)
  git(['merge-base', '--is-ancestor', context.controlCommit, 'HEAD'])
  const ci = await gh.get(`actions/runs/${context.ciRunId}/attempts/${context.ciAttempt}`)
  const job = await gh.get(`actions/jobs/${context.ciJobId}`)
  checkControlCIRecord(context, ci, job)
}

// A fresh run and a checkpoint retry must agree on which controller CI is
// acceptable. Check the original push attempt and required job on both paths.
export function checkControlCIRecord(context, ci, job) {
  insist(
    ci?.path === '.github/workflows/ci.yml' &&
      ci.workflow_id === 392738007 &&
      String(ci.id) === context.ciRunId &&
      String(ci.run_attempt) === context.ciAttempt &&
      ci.head_sha === context.controlCommit &&
      ci.event === 'push' &&
      ci.head_branch === 'main' &&
      ci.status === 'completed' &&
      ci.conclusion === 'success' &&
      ci.repository?.full_name === fixed.repository &&
      String(ci.repository.id) === fixed.repositoryId &&
      job?.run_id === ci.id &&
      job.run_attempt === ci.run_attempt &&
      String(job.id) === context.ciJobId &&
      job.head_sha === context.controlCommit &&
      job.name === 'required-ci' &&
      job.status === 'completed' &&
      job.conclusion === 'success',
    'controller CI must be the same successful main push and required job'
  )
}

async function restoreFiles(gh, data, bytes) {
  const previous = validateReleaseSetProofManifest(JSON.parse(bytes), {
    plan: data.plan,
    preparation: data.preparation,
  })
  const p = previous.snapshot.producer
  const identity = { runId: p.runId, runAttempt: p.runAttempt, controlCommit: p.sourceCommit }
  const mName = names.manifest(p.runId, p.runAttempt)
  const mArtifact = await uniqueArtifact(gh, p.runId, mName)
  const m = await artifact(data, mArtifact.id, mName, ['release-set-proof-manifest.json'], identity)
  insist(
    (await readFile(join(m.directory, 'release-set-proof-manifest.json'))).equals(bytes),
    'public manifest differs from immutable checkpoint'
  )
  const cName = names.context(p.runId, p.runAttempt)
  const cMeta = await uniqueArtifact(gh, p.runId, cName)
  const c = await artifact(data, cMeta.id, cName, ['context.json'], identity)
  const context = JSON.parse(await readFile(join(c.directory, 'context.json'), 'utf8'))
  insist(
    context.runId === p.runId &&
      context.runAttempt === p.runAttempt &&
      context.controlCommit === p.sourceCommit,
    'snapshot and control artifact differ'
  )
  await authenticateControl(gh, context)
  const ids = Object.fromEntries(all.map((n) => [n, previous.receiptArtifacts[n].artifactId]))
  const result = await manifestAndFiles(data, context, ids, previous.snapshot.artifactId, previous)
  insist(result.files['release-set-proof-manifest.json'].equals(bytes), 'historical checkpoint bytes differ')
  return result.files
}

async function run(command, env = process.env) {
  insist(['observe', 'tags', 'manifest', 'publish'].includes(command), 'unsupported command')
  const gh = githubClient(env.GH_TOKEN)
  const ctx = await currentContext(gh, env)
  const root = join(resolve(env.RUNNER_TEMP), 'recovery-0120')
  await mkdir(root, { recursive: true })
  const evidence = join(await freshDirectory(root, 'evidence'), 'data')
  const data = { ...(await collectRecoveryEvidence(evidence)), evidence, root, proof: join(root, 'receipts') }
  insist(
    releaseSetPlanDigest(data.plan) === fixed.planSha256 &&
      data.plan.sourceCommit === fixed.sourceM &&
      data.preparation.sourceCommit === fixed.sourceM &&
      data.preparation.planSha256 === fixed.planSha256,
    'invalid evidence tuple'
  )
  await mkdir(data.proof, { recursive: true })
  if (command === 'observe') return observePackages(data, ctx, env)
  if (command === 'tags') return tagsAndGo(gh, data, ctx, env)
  const ids = {
    'npm-proof.json': null,
    'rubygems-proof.json': null,
    'pypi-proof.json': env.RECOVERY_PYPI_ID,
    'rust-proof.json': env.RECOVERY_RUST_ID,
    'go-proof.json': env.RECOVERY_GO_ID,
    'tag-proof.json': env.RECOVERY_TAG_ID,
  }
  const generated = await manifestAndFiles(data, ctx, ids, env.RECOVERY_SNAPSHOT_ID)
  if (command === 'manifest')
    return writeFile(
      join(root, 'release-set-proof-manifest.json'),
      generated.files['release-set-proof-manifest.json']
    )
  const m = await artifact(
    data,
    env.RECOVERY_MANIFEST_ID,
    names.manifest(ctx.runId, ctx.runAttempt),
    ['release-set-proof-manifest.json'],
    ctx
  )
  insist(
    (await readFile(join(m.directory, 'release-set-proof-manifest.json'))).equals(
      generated.files['release-set-proof-manifest.json']
    ),
    'checkpoint manifest changed before publishing'
  )
  const published = await publishRecoveryRelease({
    client: gh,
    plan: data.plan,
    files: generated.files,
    restoreManifest: (bytes) => restoreFiles(gh, data, bytes),
  })
  const result = {
    ...published,
    tag: data.plan.tags.release,
    sourceCommit: fixed.sourceM,
    controlCommit: ctx.controlCommit,
    planSha256: fixed.planSha256,
    runId: ctx.runId,
    runAttempt: ctx.runAttempt,
    observedAt: new Date().toISOString(),
  }
  await writeFile(join(root, 'github-proof.json'), jsonBytes(result))
  if (env.GITHUB_STEP_SUMMARY)
    await appendFile(
      env.GITHUB_STEP_SUMMARY,
      `Verified public Release ${published.releaseId} and Latest, both tags, and all 13 assets.\n`
    )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv[2]).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
