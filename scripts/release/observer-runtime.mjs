// What every observer of a public registry shares: one HTTP request, the deadline, the work
// directory, and the output file that is removed before the first check.

import { lstat, readFile, realpath, rm } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

import { fail } from './checks.mjs'
import { REPOSITORY_ROOT } from './constants.mjs'

export const npmResponseBody = response => Buffer.isBuffer(response?.body) ? response.body : Buffer.from(response?.body ?? '')

const npmRequireRunSuccess = (result, stage) => {
  if (!result || result.exitCode !== 0) fail(`npm-observe-${stage}-failed`)
  return result
}

export const npmDefaultRequest = async (url, options = {}) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000)
  try {
    const response = await fetch(url, { headers: options.headers ?? {}, redirect: 'manual', signal: controller.signal })
    return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: Buffer.from(await response.arrayBuffer()) }
  } catch {
    fail('npm-observe-http-failed')
  } finally {
    clearTimeout(timer)
  }
}

export const npmSafePath = (path, label) => {
  if (typeof path !== 'string' || path.length === 0) fail(`${label} is required`)
  const resolved = resolve(path)
  const root = `${REPOSITORY_ROOT}${sep}`
  if (!resolved.startsWith('/') || resolved === REPOSITORY_ROOT || resolved.startsWith(root)) fail(`${label} must be outside the repository`)
  return resolved
}

export const npmInvalidateOutput = async (path, workPath, label, expectedKind = 'npm-public-observation') => {
  const workDir = npmSafePath(workPath, 'npm observer work directory')
  const workStat = await lstat(workDir)
  if (!workStat.isDirectory()) fail('npm observer work directory must be a directory')
  const repositoryRoot = await realpath(REPOSITORY_ROOT)
  const canonicalWorkDir = await realpath(workDir)
  const insideRepository = value => value === repositoryRoot || value.startsWith(`${repositoryRoot}${sep}`)
  if (insideRepository(canonicalWorkDir)) fail('npm observer work directory must be outside the repository')
  const workParent = await realpath(resolve(canonicalWorkDir, '..'))
  const outputFile = npmSafePath(path, label)
  const outputParent = await realpath(resolve(outputFile, '..'))
  if (insideRepository(outputParent)) fail(`${label} must be outside the repository`)
  if (outputParent !== workParent) fail(`${label} must share the external work root`)
  try {
    const existingOutput = await lstat(outputFile)
    if (!existingOutput.isFile() && !existingOutput.isSymbolicLink()) fail(`${label} must be a file path`)
    let priorReceipt
    try { priorReceipt = JSON.parse(await readFile(outputFile, 'utf8')) } catch { fail(`${label} is not a prior npm observation receipt`) }
    if (priorReceipt?.schemaVersion !== 1 || priorReceipt?.kind !== expectedKind || !['observed', 'partial'].includes(priorReceipt?.state)) fail(`${label} is not a prior ${expectedKind} receipt`)
    await rm(outputFile)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  return outputFile
}

export const npmDeadlineRemaining = (now, deadline) => {
  const remaining = deadline - now()
  if (!(remaining > 0)) fail('npm-observe-deadline-exceeded')
  return Math.max(1, Math.ceil(remaining))
}

export const npmCheckDeadline = (now, deadline) => {
  if (now() >= deadline) fail('npm-observe-deadline-exceeded')
}

export const npmRequireClaim = (claims, keys, expected, label) => {
  const present = keys.filter(key => claims[key] !== undefined)
  if (present.length === 0 || present.some(key => claims[key] !== expected)) fail(`npm-observe-${label}-claim-failed`)
  return claims[present[0]]
}

export const npmInvoke = async (run, command, arguments_, options, stage, deadlineControl) => {
  const boundedOptions = deadlineControl === undefined
    ? options
    : {
        ...options,
        timeout: Math.min(options.timeout ?? Number.POSITIVE_INFINITY, npmDeadlineRemaining(deadlineControl.now, deadlineControl.deadline)),
        killSignal: 'SIGTERM',
      }
  const result = npmRequireRunSuccess(await run(command, arguments_, boundedOptions), stage)
  if (deadlineControl !== undefined) npmCheckDeadline(deadlineControl.now, deadlineControl.deadline)
  return result
}
