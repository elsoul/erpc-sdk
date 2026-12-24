import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
function script(name, step) {
  const content = job(name)
  const start = content.indexOf(`      - name: ${step}\n`)
  assert.notEqual(start, -1)
  const section = `${content.slice(start).split(/\n      - /)[0]}\n`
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

test('Python is also tested with the oldest dependencies that its package allows', () => {
  const project = readFileSync(new URL('../../packages/python/pyproject.toml', import.meta.url), 'utf8')
  const dependencies = project.match(/^dependencies = \[\n([\s\S]*?)^\]$/m)[1]
  const oldest = [...dependencies.matchAll(/"([\w-]+)>=([\d.]+)/g)].map((bound) => `${bound[1]}==${bound[2]}`)
  const shell = script('python', 'Test HTTP, WebSocket, and logs with the oldest dependencies')
  const [, python, installed] = shell.match(/^(\S+) -m pip install \S+ (.+)$/m)
  assert.deepEqual(installed.split(' '), oldest)
  assert.notEqual(python, 'python')
  assert.ok(shell.includes(`\n${python} -m pytest `), 'the tests run where the oldest dependencies are')
})

test('a Rust toolchain that is only half there is removed and installed once more', () => {
  const dir = mkdtempSync(join(tmpdir(), 'erpc-ci-rust-'))
  try {
    // Stands in for rustup. A call that starts with BROKEN fails in the first FAILURES installations.
    const rustup = `#!/usr/bin/env bash
echo "$*" >> "$CALLS"
[ "$(grep -c '^toolchain install' "$CALLS")" -gt "$FAILURES" ] || [[ "$*" != "$BROKEN"* ]]`
    writeFileSync(join(dir, 'rustup'), rustup, { mode: 0o755 })
    const CALLS = join(dir, 'calls')
    const run = (shell, BROKEN, FAILURES) => {
      writeFileSync(CALLS, '')
      const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, CALLS, BROKEN, FAILURES }
      const { status } = spawnSync('bash', ['-e', '-c', shell], { env })
      const calls = readFileSync(CALLS, 'utf8').match(/^(toolchain \w+|default)/gm)
      return { ok: status === 0, calls: calls.join(', ') }
    }
    const steps = [
      ['catalog', 'Install the pinned Rust toolchain for catalog render checks'],
      ['typescript-swqos', 'Install the minimum supported Rust toolchain'],
      ['rust', 'Install the minimum supported Rust toolchain'],
    ]
    assert.equal(workflow.match(/rustup toolchain install/g).length, steps.length)
    const twice = 'toolchain install, toolchain uninstall, toolchain install'
    for (const [name, step] of steps) {
      const shell = script(name, step)
      assert.deepEqual(run(shell, 'run', '0'), { ok: true, calls: 'toolchain install, default' })
      const tools = ['rustc', 'cargo', 'rustfmt', 'cargo-clippy'].map((tool) => `run 1.85.0 ${tool} `)
      for (const broken of ['toolchain install', ...tools]) {
        assert.deepEqual(run(shell, broken, '1'), { ok: true, calls: `${twice}, default` })
        assert.deepEqual(run(shell, broken, '2'), { ok: false, calls: twice })
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the public workflow has no repository-visibility branch and single-label runners are GitHub-hosted', () => {
  assert.doesNotMatch(workflow, /repository\.private|IS_PRIVATE/)
  for (const [, label] of workflow.matchAll(/^    runs-on: (\S+)$/gm))
    assert.ok(['ubuntu-latest', 'ubuntu-24.04', 'macos-latest'].includes(label), label)
})
