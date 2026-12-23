// Prints the public API surface of the Rust crate, one item per line.
//
// The facts come from rustdoc JSON. Private items are documented too, because a
// public signature can mention a type that a user cannot name, and a public
// constant can take its value from a private one. Only what a user can reach
// from the crate root is printed.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { surface } from './rust/surface.mjs'

const FORMAT_VERSION = 37
const FEATURE = 'swqos'

function rustdocJson(name, args) {
  // One directory per feature set: rustdoc always writes the same file name.
  const root = process.env.CARGO_TARGET_DIR || 'target'
  const target = path.resolve(root, 'public-api', name)
  const env = { ...process.env, RUSTC_BOOTSTRAP: '1' }
  // The first moves the output; the second can turn a doc warning into an error.
  delete env.CARGO_BUILD_TARGET
  delete env.RUSTDOCFLAGS
  const cargo = ['rustdoc', '-p', 'erpc-sdk', '--lib', '--locked', '--target-dir', target, ...args]
  const rustdoc = [
    ...['-Z', 'unstable-options', '--output-format', 'json'],
    ...['--document-private-items', '--document-hidden-items'],
  ]
  const run = spawnSync('cargo', [...cargo, '--', ...rustdoc], {
    encoding: 'utf8',
    env,
    maxBuffer: 1 << 28,
  })
  if (run.error) throw new Error(`cargo could not be started: ${run.error.message}`)
  if (run.status !== 0) {
    const reason = /^error(?:: )?(.*)/m.exec(run.stderr)?.[1]
    throw new Error(
      `cargo rustdoc failed for the feature set "${name}": ${reason ?? `exit ${run.status}`}`,
    )
  }
  const json = JSON.parse(readFileSync(path.join(target, 'doc', 'erpc_sdk.json'), 'utf8'))
  if (json.format_version !== FORMAT_VERSION) {
    throw new Error(
      `rustdoc JSON format ${json.format_version} is not supported; ` +
        `this script reads format ${FORMAT_VERSION} of the toolchain in rust-toolchain.toml`,
    )
  }
  return json
}

try {
  const plain = surface(rustdocJson('default', []))
  const extended = surface(rustdocJson(FEATURE, ['--features', FEATURE]))
  const lines = [...plain].map((line) =>
    extended.has(line) ? line : `${line} [not(feature = "${FEATURE}")]`,
  )
  for (const line of extended) {
    if (!plain.has(line)) lines.push(`${line} [feature = "${FEATURE}"]`)
  }
  process.stdout.write(`${lines.sort().join('\n')}\n`)
} catch (error) {
  process.stderr.write(`public-api/rust: ${error.message}\n`)
  process.exitCode = 1
}
