// Requests to the GitHub API: with the read token, without it, over several pages, and through the
// redirects GitHub uses for files.

import { closeSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { fail } from './checks.mjs'
import { EXPECTED_REPOSITORY, RELEASE_USER_AGENT } from './constants.mjs'
import { npmCheckDeadline, npmDeadlineRemaining, npmResponseBody } from './observer-runtime.mjs'

export const githubApiOrigin = 'https://api.github.com'
const githubAllowedRedirectHosts = new Set(['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])

export const githubRedirectHostAllowed = hostname => githubAllowedRedirectHosts.has(hostname) || (hostname.endsWith('.blob.core.windows.net') && hostname.length > '.blob.core.windows.net'.length)

/** Read only the explicitly inherited descriptor used by the completion job. */
export async function readReleaseSetGithubReadTokenFd(fdValue = process.env.RELEASE_SET_GITHUB_READ_TOKEN_FD) {
  if (typeof fdValue !== 'string' || !/^(?:[3-9]|[1-9][0-9]{1,9})$/.test(fdValue)) fail('Release-set GitHub read capability FD is invalid')
  const fd = Number(fdValue)
  if (!Number.isSafeInteger(fd) || fd < 3 || fd > 2147483647) fail('Release-set GitHub read capability FD is invalid')
  const path = `/dev/fd/${fd}`
  let content
  let timeoutId
  const controller = new AbortController()
  try {
    content = await Promise.race([
      readFile(path, { encoding: 'utf8', signal: controller.signal }),
      new Promise((_, reject) => { timeoutId = setTimeout(() => { controller.abort(); reject(new Error('capability-timeout')) }, 5_000) }),
    ])
  } catch {
    fail('Release-set GitHub read capability is unavailable')
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId)
    try { closeSync(fd) } catch {}
  }
  const token = String(content).replace(/\n$/, '')
  if (token.length === 0 || token.length > 8192 || /[^\x21-\x7e]/.test(token) || /\s/.test(token)) fail('Release-set GitHub read capability is malformed')
  return token
}

export const githubCapabilityRequest = (request, token) => async (url, options = {}) => {
  const parsed = (() => { try { return new URL(url) } catch { return undefined } })()
  const canonical = parsed?.protocol === 'https:' && parsed.origin === githubApiOrigin && parsed.pathname.startsWith(`/repos/${EXPECTED_REPOSITORY}/`)
  if (options.method !== undefined && options.method !== 'GET') fail('Release-set GitHub observer allows GET only')
  const headers = { ...(options.headers ?? {}) }
  if (canonical) headers.authorization = `Bearer ${token}`
  else delete headers.authorization
  return request(url, { ...options, method: 'GET', headers })
}

export const githubObserverApiJson = async (request, url, deadlineControl, stage) => {
  const response = await githubObserverRequest(request, url, deadlineControl, stage)
  if (response.status !== 200) fail(`github-observe-${stage}-http-${response.status}`)
  return githubObserverJson(response, stage)
}

const githubObserverHeaders = Object.freeze({ 'user-agent': RELEASE_USER_AGENT, accept: 'application/vnd.github+json' })
const githubAnonymousHeaders = Object.freeze({ 'user-agent': RELEASE_USER_AGENT, accept: 'application/vnd.github+json' })

export const githubAnonymousDefaultRequest = async (url, options = {}) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000)
  try {
    const response = await fetch(url, { method: 'GET', headers: options.headers ?? {}, redirect: 'manual', signal: controller.signal })
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: Buffer.from(await response.arrayBuffer()) }
  } catch {
    fail('github-observe-anonymous-http-failed')
  } finally {
    clearTimeout(timer)
  }
}

export const githubObserverRequest = async (request, url, deadlineControl, stage, accept = 'application/vnd.github+json', baseHeaders = githubObserverHeaders) => {
  let response
  try { response = await request(url, { method: 'GET', headers: { ...baseHeaders, accept }, timeoutMs: Math.min(60_000, npmDeadlineRemaining(deadlineControl.now, deadlineControl.deadline)), deadline: deadlineControl.deadline }) } catch { fail(`github-observe-${stage}-http-failed`) }
  npmCheckDeadline(deadlineControl.now, deadlineControl.deadline)
  if (!response || !Number.isInteger(response.status)) fail(`github-observe-${stage}-response-invalid`)
  return response
}

export const githubObserverAnonymousRequest = (request, url, deadlineControl, stage, accept = 'application/vnd.github+json') => githubObserverRequest(request, url, deadlineControl, stage, accept, githubAnonymousHeaders)

export const githubObserverJson = (response, stage) => {
  try { return JSON.parse(npmResponseBody(response).toString('utf8')) } catch { fail(`github-observe-${stage}-json-invalid`) }
}

export const githubObserverPages = async (request, firstUrl, deadlineControl, stage, requestHelper = githubObserverRequest) => {
  const pages = []
  let url = firstUrl
  for (let page = 0; page < 100; page += 1) {
    const response = await requestHelper(request, url, deadlineControl, `${stage}-page-${page + 1}`)
    if (response.status !== 200) fail(`github-observe-${stage}-http-${response.status}`)
    const payload = githubObserverJson(response, `${stage}-page-${page + 1}`)
    if (!Array.isArray(payload)) fail(`github-observe-${stage}-page-invalid`)
    pages.push(...payload)
    const link = response.headers?.link ?? response.headers?.Link
    const next = typeof link === 'string' ? link.split(',').map(value => value.match(/<([^>]+)>;\s*rel="?next"?/i)?.[1]).find(Boolean) : undefined
    if (next) {
      let nextUrl
      try { nextUrl = new URL(next, url) } catch { fail(`github-observe-${stage}-pagination-invalid`) }
      const first = new URL(firstUrl)
      if (nextUrl.origin !== first.origin || nextUrl.pathname !== first.pathname || nextUrl.username || nextUrl.password || nextUrl.hash) fail(`github-observe-${stage}-pagination-invalid`)
      const allowed = new Set(['page', 'per_page'])
      if ([...nextUrl.searchParams.keys()].some(key => !allowed.has(key)) || nextUrl.searchParams.get('per_page') !== '100' || !/^[1-9][0-9]*$/.test(nextUrl.searchParams.get('page') ?? '')) fail(`github-observe-${stage}-pagination-invalid`)
      url = nextUrl.href; continue
    }
    if (payload.length < 100) return pages
    const separator = firstUrl.includes('?') ? '&' : '?'
    url = `${firstUrl}${separator}page=${page + 2}`
  }
  fail(`github-observe-${stage}-pagination-unbounded`)
}

export const githubObserverRedirectBytes = async (request, url, deadlineControl, stage, requestHelper = githubObserverRequest) => {
  let current = url
  const redirects = []
  for (let count = 0; count < 4; count += 1) {
    const response = await requestHelper(request, current, deadlineControl, `${stage}-${count + 1}`, 'application/octet-stream')
    if (response.status === 200) return { response, redirects }
    if (![301, 302, 303, 307, 308].includes(response.status)) fail(`github-observe-${stage}-http-${response.status}`)
    const location = response.headers?.location ?? response.headers?.Location
    let target
    try { target = new URL(location, current) } catch { fail(`github-observe-${stage}-redirect-invalid`) }
    if (target.protocol !== 'https:' || (!githubRedirectHostAllowed(target.hostname) && target.origin !== new URL(current).origin) || redirects.includes(target.href)) fail(`github-observe-${stage}-redirect-unsafe`)
    redirects.push(target.href); current = target.href
  }
  fail(`github-observe-${stage}-redirect-limit`)
}
