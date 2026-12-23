// Tells the pre-push hook whether the branch can change what a check says.
//
//   node scripts/push-touches.mjs [<package>...]
//
// Exit 0, run the check: since origin/main, a file of one of these packages changed, or a
// file that they share, such as a fixture, a script or a lockfile. Exit 1, skip it: only
// other packages and documents changed. CI runs every check in any case.

import { spawnSync } from 'node:child_process'

const packages = process.argv.slice(2)
const { status, stdout } = spawnSync(
  'git', ['diff', '--name-only', '--no-renames', '-z', 'origin/main...HEAD'], { encoding: 'utf8' },
)

const touches = (path) => {
  const [, name] = /^packages\/([^/]+)\//.exec(path) ?? []
  return name === undefined ? !/^docs\/|\.md$/.test(path) : packages.includes(name)
}

// Without a common commit with origin/main nothing is known, so the check runs.
const run = status !== 0 || stdout.split('\0').some((path) => path !== '' && touches(path))
process.exit(run ? 0 : 1)
