import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const workflow = readFileSync(new URL('./ci.yml', import.meta.url), 'utf8')
function job(name) {
  const match = workflow.match(
    new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z0-9-]*:|$(?![\\s\\S]))`, 'm'),
  )
  assert.ok(match, `missing job ${name}`)
  return match[1]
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
test('typescript-swqos runs on the same runner and gate as the other required jobs', () => {
  const content = job('typescript-swqos')
  const condition = (name) => job(name).match(/^    if: (.+)$/m)?.[1]
  assert.ok(condition('typescript-swqos'))
  assert.equal(condition('typescript-swqos'), condition('typescript'))
  assert.match(content, /^    needs: validate-source$/m)
  assert.match(content, /^    runs-on: ubuntu-latest$/m)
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
      env: { ...process.env, ...env, TYPESCRIPT_SWQOS_RESULT: result },
    }).status
  assert.equal(run('success'), 0)
  for (const result of ['failure', 'cancelled', 'skipped']) assert.notEqual(run(result), 0)
})

test('the public workflow has no repository-visibility branch and single-label runners are GitHub-hosted', () => {
  assert.doesNotMatch(workflow, /repository\.private|IS_PRIVATE/)
  // The macOS job keeps its multi-line runner expression (`>-`).
  for (const [, label] of workflow.matchAll(/^    runs-on: (\S+)$/gm))
    if (label !== '>-') assert.equal(label, 'ubuntu-latest')
})
