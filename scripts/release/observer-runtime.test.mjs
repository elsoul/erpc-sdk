import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

test('B1 canonical output boundary preserves a sentinel behind a symlinked repository ancestor', async t => {
  const fixture = await mkdtemp(join(tmpdir(), 'erpc-sdk-b1-path-boundary-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const fakeRepo = join(fixture, 'synthetic-repository')
  await mkdir(join(fakeRepo, 'work'), { recursive: true })
  for (const file of ['scripts/release', 'registry/ruby-lockfile.mjs']) {
    await cp(new URL(`../../${file}`, import.meta.url), join(fakeRepo, file), { recursive: true })
  }
  const alias = join(fixture, 'external-alias')
  await symlink(fakeRepo, alias, 'dir')
  const sentinel = join(fakeRepo, 'protected-sentinel.txt')
  await writeFile(sentinel, 'KEEP-UNRELATED-FILE')
  const observer = await import(pathToFileURL(join(fakeRepo, 'scripts', 'release', 'npm-observer.mjs')).href)
  await assert.rejects(() => observer.observeNpmRelease({ workDir: join(alias, 'work'), outputFile: join(alias, 'protected-sentinel.txt'), descriptor: {} }), /outside the repository/)
  assert.equal(await readFile(sentinel, 'utf8'), 'KEEP-UNRELATED-FILE')
})
