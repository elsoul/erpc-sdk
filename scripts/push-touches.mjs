// Tells the pre-push hook which checks to leave out: those that the branch cannot affect.
//
//   node scripts/push-touches.mjs [<package>...]
//
// Exit 0, leave the check out: since origin/main, only other packages and documents changed.
// Any other exit runs it: a file of one of these packages changed, or a file that they share,
// such as a fixture, a script or a lockfile, or this script failed.

import { spawnSync } from 'node:child_process'

const packages = process.argv.slice(2)
const { status, stdout } = spawnSync(
  'git', ['diff', '--name-only', '--no-renames', '-z', 'origin/main...HEAD'], { encoding: 'utf8' },
)

const touches = (path) => {
  const [, name] = /^packages\/([^/]+)\//.exec(path) ?? []
  return name === undefined ? !/\.md$/.test(path) : packages.includes(name)
}

// Without a common commit with origin/main nothing is known, so the check runs.
const run = status !== 0 || stdout.split('\0').some((path) => path !== '' && touches(path))
process.exit(run ? 1 : 0)
