import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  ensureTags,
  githubClient,
  publishRecoveryRelease,
  recoveryAssetNames,
} from './recovery-0120-github.mjs'
import { recovery0120 as c } from './recovery-0120-context.mjs'

const tag = 'non-rust-v0.12.0',
  go = 'packages/go/v0.12.0'
const manifest = 'release-set-proof-manifest.json'
const files = Object.fromEntries(
  [manifest, ...recoveryAssetNames.filter((n) => n !== manifest)].map((n) => [n, Buffer.from(n)])
)
const plan = {
  tags: { release: tag, go, commit: c.sourceM },
  githubRelease: { title: '0.12.0', body: 'approved' },
  approval: { publicAssets: Object.keys(files).map((filename) => ({ filename })) },
}
function mock() {
  const refs = new Map(),
    assets = new Map(),
    writes = [],
    reads = []
  let release = null,
    counter = 2
  const get = async (path, anonymous = false) => {
    reads.push([path, anonymous])
    if (path.startsWith('git/ref/tags/')) return refs.get(path.slice('git/ref/tags/'.length)) ?? null
    if (path.startsWith('releases?')) return release ? [{ ...release }] : []
    if (path === 'releases/latest' || path === 'releases/tags/' + tag)
      return release?.draft === false ? { ...release } : null
    if (path === 'releases/1') return release ? { ...release } : null
    if (path.startsWith('releases/1/assets?')) return [...assets.values()]
    throw Error(path)
  }
  const client = {
    get,
    bytes: async (path, anon) => {
      reads.push([path, Boolean(anon)])
      return [...assets.values()].find((x) => path === 'releases/assets/' + x.id)?.bytes
    },
    write: async (method, path, body) => {
      writes.push([method, path])
      if (path === 'git/refs') {
        refs.set(body.ref.slice(10), { ref: body.ref, object: { type: 'commit', sha: body.sha } })
        return
      }
      if (path === 'releases') {
        release = { id: 1, ...body }
        return
      }
      if (path === 'releases/1') {
        Object.assign(release, body)
        return
      }
      throw Error(path)
    },
    upload: async (id, name, bytes) => {
      writes.push(['upload', name])
      assets.set(name, {
        id: counter++,
        name,
        size: bytes.length,
        state: 'uploaded',
        digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        bytes,
      })
    },
  }
  return { client, refs, assets, writes, reads }
}
test('both immutable tags are preflighted; an existing conflict cannot create the other', async () => {
  const { client, refs, writes } = mock()
  refs.set(go, { ref: 'refs/tags/' + go, object: { type: 'commit', sha: '0'.repeat(40) } })
  await assert.rejects(ensureTags(client), /tag collision/)
  assert.equal(writes.length, 0)
})
test('a tag committed before a transport error is observed; retry sends no POST', async () => {
  const { client, writes } = mock(),
    write = client.write
  client.write = async (...args) => {
    await write(...args)
    throw Error('response lost')
  }
  const p = await ensureTags(client)
  assert.equal(p.go.sha, c.sourceM)
  assert.equal(writes.length, 2)
  await ensureTags(client)
  assert.equal(writes.length, 2)
})
test('manifest is staged first and the published release verifies without further writes on retry', async () => {
  const { client, writes, reads } = mock()
  await ensureTags(client)
  const result = await publishRecoveryRelease({ client, plan, files, restoreManifest: () => assert.fail() })
  assert.equal(result.releaseId, 1)
  assert.equal(result.assetCount, 13)
  assert.equal(writes.find((w) => w[0] === 'upload')[1], manifest)
  const size = writes.length
  await publishRecoveryRelease({ client, plan, files, restoreManifest: () => assert.fail() })
  assert.equal(writes.length, size)
  assert.ok(reads.some(([p, anon]) => p === 'releases/latest' && anon))
})
test('a partial draft resumes from its authenticated earlier checkpoint; conflicting bytes fail before uploads', async () => {
  const { client, writes, assets } = mock()
  await ensureTags(client)
  const upload = client.upload
  client.upload = async (id, n, b) => {
    if (n === 'erpc_sdk-0.12.0-py3-none-any.whl') throw Error('interrupted')
    return upload(id, n, b)
  }
  await assert.rejects(
    publishRecoveryRelease({ client, plan, files, restoreManifest: () => assert.fail() }),
    /interrupted/
  )
  client.upload = upload
  const fresh = { ...files, [manifest]: Buffer.from('new candidate') }
  const bad = { ...files, 'elsoul-erpc-sdk-0.12.0.tgz': Buffer.from('changed') }
  const count = writes.length
  await assert.rejects(
    publishRecoveryRelease({ client, plan, files: fresh, restoreManifest: async () => bad }),
    /bytes differ/
  )
  assert.equal(writes.length, count)
  await publishRecoveryRelease({
    client,
    plan,
    files: fresh,
    restoreManifest: async (observed) => {
      assert.deepEqual(observed, files[manifest])
      return files
    },
  })
  assert.equal(assets.size, 13)
})
test('GitHub capability does not accompany redirects and arbitrary destinations are rejected', async () => {
  const headers = []
  const c = githubClient('example-token', async (url, options) => {
    headers.push(options.headers)
    return headers.length === 1
      ? new Response(null, {
          status: 302,
          headers: { Location: 'https://release-assets.githubusercontent.com/a' },
        })
      : new Response('data')
  })
  assert.equal(String(await c.bytes('releases/assets/1')), 'data')
  assert.equal(headers[1].authorization, undefined)
  await assert.rejects(
    githubClient(
      'x',
      async () => new Response(null, { status: 302, headers: { Location: 'https://example.invalid' } })
    ).bytes('releases/assets/1'),
    /unsafe GitHub redirect/
  )
})

test('the real capability refuses other tags, commits, files and write methods before sending', async () => {
  const client = githubClient('example-token', () => assert.fail('unexpected network'))
  await assert.rejects(client.write('POST', 'git/refs', { ref: 'refs/tags/elsewhere', sha: c.sourceM }))
  await assert.rejects(client.write('POST', 'git/refs', { ref: 'refs/tags/' + go, sha: 'a'.repeat(40) }))
  await assert.rejects(client.write('DELETE', 'releases/123', {}))
  await assert.rejects(
    client.write('PATCH', 'releases/123', {
      draft: false,
      prerelease: false,
      make_latest: 'true',
      name: 'other',
    })
  )
  await assert.rejects(client.upload(1, 'unexpected.zip', Buffer.from('x')))
})
