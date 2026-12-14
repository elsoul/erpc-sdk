import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const workflow = readFileSync(new URL('./ci.yml', import.meta.url), 'utf8')
function job(name) {
  const match = workflow.match(
    new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z0-9-]*:|$(?![\\s\\S]))`, 'm'),
  )
  assert.ok(match, `missing job ${name}`)
  return match[1]
}
function condition(name) {
  const match = job(name).match(/^    if: (.+)$/m)
  assert.ok(match, `missing condition for ${name}`)
  return match[1].replace(/^\$\{\{\s*|\s*\}\}$/g, '')
}
// Evaluate only the small expression grammar used by these job conditions.
function eligible(expression, github, inputs = {}, needs = {}, cancelled = false) {
  assert.match(expression, /^[\w.\[\]' ()!=&|,\/-]+$/)
  const startsWith = (value, prefix) =>
    String(value ?? '')
      .toLowerCase()
      .startsWith(prefix.toLowerCase())
  const contains = (list, value) => list.toLowerCase().includes(String(value ?? '').toLowerCase())
  expression = expression.replace(/needs\.([a-z0-9-]+)/g, (_, name) => `needs['${name}']`)
  return Function(
    'github',
    'inputs',
    'needs',
    'startsWith',
    'contains',
    'always',
    'cancelled',
    `return Boolean(${expression})`,
  )(
    github,
    inputs,
    needs,
    startsWith,
    contains,
    () => true,
    () => cancelled,
  )
}
function script(name, step) {
  const content = job(name)
  const start = content.indexOf(`      - name: ${step}\n`)
  assert.notEqual(start, -1)
  const section = content.slice(start).split(/\n      - /)[0]
  const match = section.match(/\n        run: \|\n((?:          .*\n|\n)+)/)
  assert.ok(match, `missing shell for ${step}`)
  return match[1].replace(/^          /gm, '')
}
const validGithub = (privateRepo, event = 'push') => ({
  event_name: event,
  actor: 'alice',
  triggering_actor: 'alice',
  head_ref: '',
  ref_name: 'main',
  repository: 'org/sdk',
  event: {
    repository: { private: privateRepo },
    sender: { login: 'alice' },
    pull_request: { user: { login: 'alice' }, head: { repo: { full_name: 'org/sdk' } } },
  },
})

test('private source eligibility rejects forks, bots, and bot branches while public stays eligible', () => {
  const expr = condition('validate-source')
  for (const event of ['push', 'pull_request', 'workflow_dispatch'])
    assert.equal(eligible(expr, validGithub(true, event)), true)
  const fork = validGithub(true, 'pull_request')
  fork.event.pull_request.head.repo.full_name = 'other/sdk'
  assert.equal(eligible(expr, fork), false)
  for (const actor of ['dependabot[bot]', 'dependabot-preview[bot]', 'renovate[bot]']) {
    for (const key of ['actor', 'triggering_actor']) {
      const g = validGithub(true)
      g[key] = actor
      assert.equal(eligible(expr, g), false)
    }
    for (const object of ['sender', 'user']) {
      const g = validGithub(true)
      ;(object === 'sender' ? g.event.sender : g.event.pull_request.user).login = actor
      assert.equal(eligible(expr, g), false)
    }
  }
  for (const key of ['head_ref', 'ref_name'])
    for (const branch of ['dependabot/npm/foo', 'renovate/foo']) {
      const g = validGithub(true)
      g[key] = branch
      assert.equal(eligible(expr, g), false)
    }
  fork.event.repository.private = false
  assert.equal(eligible(expr, fork), true)
})

test('macOS and private aggregators have correct eligibility', () => {
  const mac = condition('oss-hygiene-bash32')
  const needs = { 'validate-source': { result: 'success' } }
  for (const [priv, event, selected, expected] of [
    [false, 'push', false, true],
    [true, 'push', false, false],
    [true, 'pull_request', false, false],
    [true, 'workflow_dispatch', false, false],
    [true, 'workflow_dispatch', true, true],
  ]) {
    assert.equal(eligible(mac, validGithub(priv, event), { run_macos: selected }, needs), expected)
  }
  for (const name of ['dex-parity', 'ranking-parity', 'swap-execution-parity', 'bridge-parity']) {
    const expr = condition(name)
    assert.equal(
      eligible(expr, validGithub(true), {}, { 'validate-source': { result: 'failure' } }),
      false,
    )
    assert.equal(
      eligible(expr, validGithub(false), {}, { 'validate-source': { result: 'failure' } }),
      true,
    )
  }
  assert.equal(
    eligible(
      condition('required-ci'),
      validGithub(true),
      {},
      { 'validate-source': { result: 'skipped' } },
    ),
    true,
  )
  assert.doesNotMatch(job('required-ci'), /uses:|checkout/)
})

test('dispatch source shell binds private heads and ancestor bases; public branch policy remains', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-ci-'))
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  try {
    git('init', '-q')
    git('config', 'user.email', 'ci@example.invalid')
    git('config', 'user.name', 'CI')
    writeFileSync(join(dir, 'file'), 'base')
    git('add', 'file')
    git('commit', '-qm', 'base')
    const base = git('rev-parse', 'HEAD')
    writeFileSync(join(dir, 'file'), 'head')
    git('commit', '-qam', 'head')
    const head = git('rev-parse', 'HEAD')
    git('checkout', '-q', '--orphan', 'unrelated')
    git('rm', '-q', '-rf', '.')
    writeFileSync(join(dir, 'other'), 'other')
    git('add', 'other')
    git('commit', '-qm', 'unrelated')
    const unrelated = git('rev-parse', 'HEAD')
    git('checkout', '-q', head)
    const shell = script('validate-source', 'Enforce event and checkout binding')
    const run = (overrides = {}) =>
      spawnSync('bash', ['-c', shell], {
        cwd: dir,
        env: {
          ...process.env,
          EVENT_NAME: 'workflow_dispatch',
          EVENT_REF: 'refs/heads/feature',
          EVENT_SHA: head,
          EXPECTED_HEAD_SHA: head,
          DISPATCH_BASE_SHA: base,
          IS_PRIVATE: 'true',
          ...overrides,
        },
      }).status
    assert.equal(run(), 0)
    assert.notEqual(run({ EXPECTED_HEAD_SHA: base }), 0)
    assert.notEqual(run({ DISPATCH_BASE_SHA: unrelated }), 0)
    assert.notEqual(run({ DISPATCH_BASE_SHA: 'A'.repeat(40) }), 0)
    assert.notEqual(run({ IS_PRIVATE: 'false' }), 0)
    assert.equal(
      run({ IS_PRIVATE: 'false', EVENT_REF: 'refs/heads/codex/dependency-maintenance' }),
      0,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a successful required check emits a source binding after an optional job skips', () => {
  const expression = condition('source-binding')
  // An explicit status function overrides Actions' implicit success() across all ancestors.
  assert.match(expression, /!cancelled\(\)/)
  assert.equal(
    eligible(expression, validGithub(true), {}, { 'required-ci': { result: 'success' } }, true),
    false,
  )
  for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
    assert.equal(
      eligible(expression, validGithub(true), {}, { 'required-ci': { result } }),
      result === 'success',
    )
  }
})

test('required aggregator accepts only expected macOS result and successful normal jobs', () => {
  const shell = script('required-ci', 'Require every required CI job to pass')
  const names = [...shell.matchAll(/\$([A-Z0-9_]+_RESULT)/g)].map((m) => m[1])
  const env = Object.fromEntries(names.map((name) => [name, 'success']))
  const run = (expected, result, overrides = {}) =>
    spawnSync('bash', ['-c', shell], {
      env: {
        ...process.env,
        ...env,
        MACOS_EXPECTED: expected,
        OSS_HYGIENE_BASH32_RESULT: result,
        ...overrides,
      },
    }).status
  assert.equal(run('true', 'success'), 0)
  assert.notEqual(run('true', 'skipped'), 0)
  assert.equal(run('false', 'skipped'), 0)
  assert.notEqual(run('false', 'success'), 0)
  for (const result of ['failure', 'cancelled'])
    for (const expected of ['true', 'false']) assert.notEqual(run(expected, result), 0)
  assert.notEqual(run('false', 'skipped', { RUST_RESULT: 'failure' }), 0)
  for (const result of ['skipped', 'failure', 'cancelled']) {
    assert.notEqual(run('false', 'skipped', { VALIDATE_SOURCE_RESULT: result }), 0)
  }
})

test('typescript-swqos runs on the same runner and gate as the other required jobs', () => {
  const content = job('typescript-swqos')
  assert.equal(condition('typescript-swqos'), condition('typescript'))
  assert.match(content, /^    needs: validate-source$/m)
  assert.match(
    content,
    /^    runs-on: \$\{\{ github\.event\.repository\.private && 'erpc-sdk-private-vps' \|\| 'ubuntu-latest' \}\}$/m,
  )
  assert.match(content, /^    timeout-minutes: \d+$/m)
  // Every action in the job is pinned to a commit SHA that the other jobs already use.
  for (const [, pin] of content.matchAll(/^\s+- (?:name: .*\n\s+)?uses: (\S+@\S+)/gm)) {
    assert.match(pin, /@[0-9a-f]{40}$/)
    assert.ok(workflow.replace(job('typescript-swqos'), '').includes(pin), `new action pin ${pin}`)
  }
  for (const command of [
    'cargo fmt -- --check',
    'cargo clippy --all-targets --features test-entry --locked -- -D warnings',
    'corepack pnpm --filter @elsoul/erpc-sdk build',
    'corepack pnpm --filter @elsoul/erpc-sdk-swqos check',
    'corepack pnpm --filter @elsoul/erpc-sdk-swqos test',
    'corepack pnpm --filter @elsoul/erpc-sdk-swqos build',
    'corepack pnpm --filter @elsoul/erpc-sdk-swqos build:addon',
    'node packages/typescript-swqos/scripts/verify-package.mjs',
  ])
    assert.ok(content.includes(command), `missing step command ${command}`)
  // The dist of @elsoul/erpc-sdk is built before the type check, and the release
  // addon before the package check.
  const at = (command) => content.indexOf(`- run: ${command}\n`)
  assert.ok(at('corepack pnpm --filter @elsoul/erpc-sdk build') >= 0)
  assert.ok(
    at('corepack pnpm --filter @elsoul/erpc-sdk build') <
      at('corepack pnpm --filter @elsoul/erpc-sdk-swqos check'),
  )
  assert.ok(
    at('corepack pnpm --filter @elsoul/erpc-sdk-swqos build:addon') >= 0 &&
      at('corepack pnpm --filter @elsoul/erpc-sdk-swqos build:addon') <
        content.indexOf('node packages/typescript-swqos/scripts/verify-package.mjs'),
  )
  assert.match(content, /node-version: 24/)
  assert.match(content, /node-version: 20/)
})

test('required aggregator waits for typescript-swqos', () => {
  const content = job('required-ci')
  assert.match(content, /^      - typescript-swqos$/m)
  assert.match(content, /TYPESCRIPT_SWQOS_RESULT: \$\{\{ needs\.typescript-swqos\.result \}\}/)
  const shell = script('required-ci', 'Require every required CI job to pass')
  assert.match(shell, /test "\$TYPESCRIPT_SWQOS_RESULT" = success/)
  const env = Object.fromEntries(
    [...shell.matchAll(/\$([A-Z0-9_]+_RESULT)/g)].map((m) => [m[1], 'success']),
  )
  const run = (result) =>
    spawnSync('bash', ['-c', shell], {
      env: { ...process.env, ...env, MACOS_EXPECTED: 'false', OSS_HYGIENE_BASH32_RESULT: 'skipped', TYPESCRIPT_SWQOS_RESULT: result },
    }).status
  assert.equal(run('success'), 0)
  for (const result of ['failure', 'cancelled', 'skipped']) assert.notEqual(run(result), 0)
})
