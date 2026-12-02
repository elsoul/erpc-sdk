import { createHash } from 'node:crypto'
import { insist, recovery0120 as fixed } from './recovery-0120-context.mjs'

const api = 'https://api.github.com'
const uploads = 'https://uploads.github.com'
const prefix = `/repos/${fixed.repository}/`
const tagNames = ['non-rust-v0.12.0', 'packages/go/v0.12.0']
const releaseTitle = 'SDK release set: non-Rust 0.12.0 / Rust 0.12.0'
const releaseBodyHash = 'cd22c6ab937d4af1849a4c8a66ace293863324d7e8b89a489869d6b120d638ba'
export const recoveryAssetNames = Object.freeze([
  'elsoul-erpc-sdk-0.12.0.tgz',
  'erpc_sdk-0.12.0-py3-none-any.whl',
  'erpc_sdk-0.12.0.tar.gz',
  'erpc-sdk-0.12.0.gem',
  'npm-proof.json',
  'pypi-proof.json',
  'rubygems-proof.json',
  'rust-proof.json',
  'go-proof.json',
  'tag-proof.json',
  'release-set-proof-manifest.json',
  'release-body.md',
  'go-inventory.json',
])
const digest = (data) => createHash('sha256').update(data).digest('hex')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function limitedBody(response, limit) {
  const chunks = []
  let length = 0
  for await (const chunk of response.body ?? []) {
    length += chunk.length
    insist(length <= limit, 'GitHub response exceeds its size bound')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function restrictWrite(method, path, body, filename) {
  if (filename !== undefined) {
    insist(
      method === 'POST' &&
        /^releases\/[1-9]\d*\/assets$/.test(path) &&
        recoveryAssetNames.includes(filename) &&
        Buffer.isBuffer(body),
      'unexpected asset write'
    )
  } else if (method === 'POST' && path === 'git/refs') {
    insist(
      Object.keys(body).length === 2 &&
        tagNames.some((n) => body.ref === 'refs/tags/' + n) &&
        body.sha === fixed.sourceM,
      'unexpected ref write'
    )
  } else if (method === 'POST' && path === 'releases') {
    insist(
      Object.keys(body).length === 7 &&
        body.tag_name === tagNames[0] &&
        body.target_commitish === fixed.sourceM &&
        body.name === releaseTitle &&
        typeof body.body === 'string' &&
        digest(body.body) === releaseBodyHash &&
        body.draft === true &&
        body.prerelease === false &&
        body.make_latest === 'false',
      'unexpected draft creation'
    )
  } else {
    insist(
      method === 'PATCH' &&
        /^releases\/[1-9]\d*$/.test(path) &&
        Object.keys(body).length === 3 &&
        body.draft === false &&
        body.prerelease === false &&
        body.make_latest === 'true',
      'unexpected Release write'
    )
  }
}

export function githubClient(token, fetchImpl = fetch) {
  insist(typeof token === 'string' && token.length > 0, 'missing GitHub capability')
  async function request(path, { method = 'GET', body, anonymous = false, binary = false, filename } = {}) {
    if (method !== 'GET') restrictWrite(method, path, body, filename)
    const origin = filename === undefined ? api : uploads
    let url = new URL(prefix + path, origin)
    insist(url.origin === origin && url.pathname.startsWith(prefix), 'invalid repository URL')
    if (filename !== undefined) url.searchParams.set('name', filename)
    for (let hop = 0; hop < 5; hop++) {
      const headers = {
        'user-agent': 'erpc-sdk-release-verification',
        accept: binary ? 'application/octet-stream' : 'application/vnd.github+json',
      }
      if (!anonymous && hop === 0) headers.authorization = `Bearer ${token}`
      if (body !== undefined)
        headers['content-type'] = filename === undefined ? 'application/json' : 'application/octet-stream'
      const response = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : filename === undefined ? JSON.stringify(body) : body,
        redirect: 'manual',
        signal: AbortSignal.timeout(45_000),
      })
      if (method === 'GET' && [301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        await response.body?.cancel()
        insist(location, 'GitHub redirect lacks a target')
        url = new URL(location, url)
        insist(
          url.protocol === 'https:' &&
            !url.username &&
            !url.password &&
            !url.port &&
            ([
              'api.github.com',
              'github.com',
              'objects.githubusercontent.com',
              'release-assets.githubusercontent.com',
            ].includes(url.hostname) ||
              url.hostname.endsWith('.blob.core.windows.net')),
          'unsafe GitHub redirect'
        )
        continue
      }
      const bytes = await limitedBody(response, 16 * 1024 * 1024)
      if (method === 'GET' && response.status === 404) return null
      insist(response.ok, `GitHub ${method} ${path.split('?')[0]} returned HTTP ${response.status}`)
      return binary ? bytes : bytes.length ? JSON.parse(bytes) : null
    }
    throw new Error('0.12.0 recovery: GitHub redirect limit')
  }
  return {
    get: (path, anonymous = false) => request(path, { anonymous }),
    bytes: (path, anonymous = false) => request(path, { anonymous, binary: true }),
    write: (method, path, body) => request(path, { method, body }),
    upload: (id, name, bytes) =>
      request(`releases/${id}/assets`, { method: 'POST', filename: name, body: bytes }),
  }
}

function checkedRef(ref, name) {
  insist(
    ref?.ref === `refs/tags/${name}` && ref.object?.type === 'commit' && ref.object.sha === fixed.sourceM,
    `tag collision: ${name}`
  )
  return { ref: ref.ref, type: ref.object.type, sha: ref.object.sha }
}

// A response can be lost after GitHub has committed a write. Read back that
// one effect. Only a new operator invocation can attempt another write.
async function onceAndObserve(write, read, delay = wait) {
  let writeError
  try {
    await write()
  } catch (error) {
    writeError = error
  }
  for (const ms of [0, 1000, 3000]) {
    if (ms) await delay(ms)
    const result = await read()
    if (result !== null) return result
  }
  throw writeError ?? new Error('0.12.0 recovery: write outcome not observable')
}

export async function ensureTags(client) {
  const read = async (name) => {
    const ref = await client.get(`git/ref/tags/${name}`)
    return ref === null ? null : checkedRef(ref, name)
  }
  const initial = await Promise.all(tagNames.map(read))
  for (const [i, name] of tagNames.entries()) {
    if (initial[i] === null)
      await onceAndObserve(
        () => client.write('POST', 'git/refs', { ref: `refs/tags/${name}`, sha: fixed.sourceM }),
        () => read(name)
      )
  }
  const proof = {}
  for (const [i, name] of tagNames.entries()) {
    const value = await read(name),
      recheck = await read(name)
    insist(value && recheck, 'a verified tag disappeared')
    proof[i === 0 ? 'release' : 'go'] = { ...value, recheck }
  }
  return proof
}

function identity(release, plan) {
  insist(
    Number.isSafeInteger(release?.id) &&
      release.id > 0 &&
      release.tag_name === plan.tags.release &&
      release.target_commitish === fixed.sourceM &&
      release.name === plan.githubRelease.title &&
      release.body === plan.githubRelease.body &&
      release.prerelease === false,
    'conflicting Release identity'
  )
  return release
}

export async function findRelease(client, plan) {
  const matches = []
  for (let page = 1; page <= 100; page++) {
    const rows = await client.get(`releases?per_page=100&page=${page}`)
    insist(Array.isArray(rows), 'invalid Release listing')
    matches.push(...rows.filter((x) => x.tag_name === plan.tags.release))
    if (rows.length === 100) continue
    insist(matches.length <= 1, 'ambiguous Release listing')
    return matches.length ? identity(matches[0], plan) : null
  }
  throw new Error('0.12.0 recovery: Release listing exceeds bound')
}

async function assets(client, id, anonymous = false) {
  const rows = await client.get(`releases/${id}/assets?per_page=100`, anonymous)
  insist(
    Array.isArray(rows) &&
      rows.length < 100 &&
      rows.every((a) => Number.isSafeInteger(a.id) && a.id > 0 && a.state === 'uploaded') &&
      new Set(rows.map((a) => a.name)).size === rows.length,
    'invalid or duplicate Release assets'
  )
  return new Map(rows.map((a) => [a.name, a]))
}

async function checkAsset(client, row, expected, anonymous = false) {
  const bytes = await client.bytes(`releases/assets/${row.id}`, anonymous)
  insist(
    Buffer.isBuffer(bytes) &&
      bytes.equals(expected) &&
      row.size === bytes.length &&
      (!row.digest || row.digest === 'sha256:' + digest(bytes)),
    `Release asset bytes differ: ${row.name}`
  )
}

export async function publishRecoveryRelease({ client, plan, files, restoreManifest }) {
  // The immutable preparation supplies four packages, the body and Go
  // inventory. The other seven files come from authenticated proof artifacts.
  let expected = files
  const allowed = new Set(plan.approval.publicAssets.map((x) => x.filename))
  insist(
    plan.tags.release === tagNames[0] && plan.tags.go === tagNames[1] && plan.tags.commit === fixed.sourceM,
    'incorrect recovery tag set'
  )
  insist(
    recoveryAssetNames.every((n) => allowed.has(n)) &&
      allowed.size === 13 &&
      Object.keys(expected).length === 13 &&
      Object.keys(expected).every((n) => allowed.has(n)),
    'invalid public asset set'
  )
  const manifestName = 'release-set-proof-manifest.json'
  const tag = plan.tags.release
  let release = await findRelease(client, plan)
  if (release === null) {
    release = await onceAndObserve(
      () =>
        client.write('POST', 'releases', {
          tag_name: tag,
          target_commitish: fixed.sourceM,
          name: plan.githubRelease.title,
          body: plan.githubRelease.body,
          draft: true,
          prerelease: false,
          make_latest: 'false',
        }),
      () => findRelease(client, plan)
    )
  }
  const id = release.id
  release = identity(await client.get(`releases/${id}`), plan)
  const existing = await assets(client, id)
  insist(
    [...existing.keys()].every((n) => allowed.has(n)),
    'unexpected Release asset'
  )
  if (existing.size > 0) {
    insist(existing.has(manifestName), 'existing assets without an authenticated manifest')
    const m = await client.bytes(`releases/assets/${existing.get(manifestName).id}`)
    insist(Buffer.isBuffer(m), 'cannot read existing manifest')
    if (!m.equals(expected[manifestName])) expected = await restoreManifest(m)
    insist(expected[manifestName].equals(m), 'existing manifest is not the authenticated checkpoint')
    for (const [name, asset] of existing) await checkAsset(client, asset, expected[name])
  }
  if (!release.draft) insist(existing.size === allowed.size, 'published Release is incomplete')
  if (release.draft) {
    // Manifest first: after any partial upload, a retry can recover exactly
    // this run's receipt bytes from the snapshot identified in this asset.
    for (const name of [manifestName, ...[...allowed].filter((n) => n !== manifestName)]) {
      if (existing.has(name)) continue
      const row = await onceAndObserve(
        () => client.upload(id, name, expected[name]),
        async () => (await assets(client, id)).get(name) ?? null
      )
      await checkAsset(client, row, expected[name])
    }
    const completed = await assets(client, id)
    insist(
      completed.size === allowed.size && [...completed.keys()].every((n) => allowed.has(n)),
      'draft is incomplete'
    )
    for (const [name, row] of completed) await checkAsset(client, row, expected[name])
    await onceAndObserve(
      () => client.write('PATCH', `releases/${id}`, { draft: false, prerelease: false, make_latest: 'true' }),
      async () => {
        const r = identity(await client.get(`releases/${id}`), plan)
        return r.draft === false ? r : null
      }
    )
  }
  let observedAssets
  for (const anonymous of [false, true]) {
    const pub = identity(await client.get(`releases/${id}`, anonymous), plan)
    insist(
      pub.draft === false &&
        (await client.get('releases/latest', anonymous))?.id === id &&
        (await client.get(`releases/tags/${tag}`, anonymous))?.id === id,
      'public Release or Latest mismatch'
    )
    const rows = await assets(client, id, anonymous)
    insist(
      rows.size === allowed.size && [...rows.keys()].every((n) => allowed.has(n)),
      'public asset set mismatch'
    )
    for (const [name, row] of rows) await checkAsset(client, row, expected[name], anonymous)
    const ids = Object.fromEntries([...rows].map(([name, row]) => [name, row.id]))
    if (anonymous)
      insist(
        Object.keys(ids).every((n) => ids[n] === observedAssets[n]),
        'authenticated and anonymous asset IDs differ'
      )
    observedAssets = ids
    for (const name of tagNames) checkedRef(await client.get(`git/ref/tags/${name}`, anonymous), name)
  }
  return {
    releaseId: id,
    assetCount: allowed.size,
    assets: observedAssets,
    manifestSha256: digest(expected[manifestName]),
    latest: true,
  }
}
