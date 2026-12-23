// Compares the public API of each package with the record in `surface/`.
//
//   node scripts/public-api/check.mjs --language rust
//   node scripts/public-api/check.mjs --language all --write

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../..')
const MAX_PRINTED_LINES = 200

/** The command that prints the public API of each package. */
export const EXTRACTORS = {
  typescript: ['node', 'scripts/public-api/typescript.mjs', 'packages/typescript'],
  'typescript-swqos': ['node', 'scripts/public-api/typescript.mjs', 'packages/typescript-swqos'],
  rust: ['node', 'scripts/public-api/rust.mjs'],
  python: ['python3', 'scripts/public-api/python.py'],
  go: ['go', 'run', 'scripts/public-api/go.go'],
  ruby: ['ruby', 'scripts/public-api/ruby.rb'],
}

/** The recorded lines that are gone (`-`) and the lines that are new (`+`), in order. */
export const changes = (recorded, current) => {
  const before = new Set(recorded.split('\n'))
  const after = new Set(current.split('\n'))
  return [
    ...[...before].filter((line) => !after.has(line)).map((line) => `- ${line}`),
    ...[...after].filter((line) => !before.has(line)).map((line) => `+ ${line}`),
  ].sort((a, b) => (a.slice(2) < b.slice(2) ? -1 : 1))
}

const extract = (language) => {
  const [command, ...args] = EXTRACTORS[language]
  const { status, stdout, stderr, error } = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (error || status !== 0 || stdout === '') {
    throw new Error(`Could not read the public API of ${language}: ${error?.message ?? stderr.trim()}`)
  }
  return stdout
}

const check = (language, write) => {
  const file = `scripts/public-api/surface/${language}.txt`
  const current = extract(language)
  const recorded = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : ''
  if (recorded === current) {
    console.log(`${language}: the public API matches ${file}.`)
    return true
  }
  const found = changes(recorded, current)
  if (write) {
    writeFileSync(join(root, file), current)
    console.log(`${language}: recorded ${found.length} changed lines in ${file}.`)
    return true
  }
  console.error(`${language}: the public API is not the one recorded in ${file}.\n`)
  console.error(found.slice(0, MAX_PRINTED_LINES).join('\n'))
  if (found.length > MAX_PRINTED_LINES) {
    console.error(`… and ${found.length - MAX_PRINTED_LINES} more lines`)
  }
  console.error(`
A line with "-" is gone: a program that uses it breaks. If the change is meant for users,
record it, and describe it in CHANGELOG.md:

  node scripts/public-api/check.mjs --language ${language} --write
`)
  return false
}

const main = (args) => {
  const write = args.includes('--write')
  const [flag, language, ...rest] = args.filter((arg) => arg !== '--write')
  const languages = language === 'all' ? Object.keys(EXTRACTORS) : [language]
  if (flag !== '--language' || rest.length > 0 || !languages.every((name) => EXTRACTORS[name])) {
    throw new Error(
      `Usage: node scripts/public-api/check.mjs --language <${Object.keys(EXTRACTORS).join('|')}|all> [--write]`,
    )
  }
  return languages.map((name) => check(name, write)).every(Boolean)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2)) ? 0 : 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
