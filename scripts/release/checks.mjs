// The small checks and hashes every part of the verifier uses. A check that fails throws.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const COMMIT_SHA = /^[0-9a-f]{40}$/
export const ARCHIVE_SHA256 = /^[0-9a-f]{64}$/
// The gem says which versions of its dependencies it accepts. The script that loads the gem compares them.
export const isGemVersion = value => typeof value === 'string' && /^\d+(?:\.\d+)+$/.test(value)

export const fail = message => {
  throw new Error(message)
}

const sortedObject = value => {
  if (Array.isArray(value)) return value.map(sortedObject)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, sortedObject(value[key])]),
    )
  }
  return value
}

/** Stable JSON used for approval content hashes; run metadata stays outside it. */
export const canonicalJson = value => JSON.stringify(sortedObject(value))

export const sha256Hex = value => createHash('sha256').update(value).digest('hex')

export const safeRelativePath = value => {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    value.split('/').includes('..') ||
    value.split('/').includes('.') ||
    value.split('/').includes('') ||
    /^[A-Za-z]:/.test(value)
  ) {
    fail(`Unsafe release path ${value}`)
  }
  return value
}

export const requireStableVersion = (value, label) => {
  if (typeof value !== 'string' || !STABLE_VERSION.test(value)) {
    fail(`${label} must be a stable X.Y.Z version`)
  }
  return value
}

export const requireSha = (value, label) => {
  if (typeof value !== 'string' || !COMMIT_SHA.test(value)) {
    fail(`${label} must be a 40-character lowercase commit SHA`)
  }
  return value
}

export const requireArchiveSha = (value, label) => {
  if (typeof value !== 'string' || !ARCHIVE_SHA256.test(value)) {
    fail(`${label} must be a 64-character hexadecimal SHA-256`)
  }
  return value
}

export const requireEqual = (actual, expected, message) => {
  if (actual !== expected) fail(message)
}

export async function sha256File(filePath) {
  return sha256Hex(await readFile(filePath))
}

export const requirePositiveId = (value, label) => {
  if (!/^[1-9][0-9]*$/.test(String(value))) fail(`${label} must be a positive numeric ID`)
  return String(value)
}

export const releaseSetObject = (value, label) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object`)
  return value
}

export const releaseSetKeys = (value, keys, label) => {
  releaseSetObject(value, label)
  const allowed = new Set(keys)
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(`${label} contains unknown field ${key}`)
  return value
}

export const releaseSetString = (value, label) => {
  if (typeof value !== 'string' || value.length === 0) fail(`${label} is missing`)
  return value
}

export const requireFuturePositiveId = (value, label) => {
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^[1-9][0-9]*$/.test(String(value))) fail(`${label} must be a positive numeric ID`)
  const numeric = Number(value)
  if (!Number.isSafeInteger(numeric) || numeric <= 0 || String(numeric) !== String(value)) fail(`${label} must be a safe positive numeric ID`)
  return String(value)
}

export const releaseSetVersion = (value, label) => requireStableVersion(value, label)

export const releaseSetMemberSet = (left, right, label) => {
  if (canonicalJson([...left].sort()) !== canonicalJson([...right].sort())) fail(`${label} member set mismatch`)
}
