// The list of the files of the Go module with their hashes.

import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import {
  canonicalJson,
  fail,
  requireArchiveSha,
  requireEqual,
  safeRelativePath,
  sha256File,
  sha256Hex,
} from './checks.mjs'
import {
  RELEASE_SET_NON_RUST_LICENSE_FILES,
  RELEASE_SET_PROFILE_SOURCE_FILES,
  REPOSITORY_ROOT,
} from './constants.mjs'

export const validateGoInventory = inventory => {
  if (!inventory || !Array.isArray(inventory.files) || inventory.files.length === 0) {
    fail('Go inventory is empty')
  }
  const files = inventory.files.map(file => ({
    path: safeRelativePath(file.path),
    sha256: requireArchiveSha(file.sha256, `Go inventory SHA-256 for ${file.path}`),
  }))
  if (new Set(files.map(file => file.path)).size !== files.length) fail('Go inventory contains duplicate paths')
  const requiredPaths = ['go.mod', 'LICENSE', 'LICENSES/Apache-2.0.txt', 'LICENSES/BSD-3-Clause-Google-Protobuf.txt', 'THIRD_PARTY_NOTICES.md']
  for (const required of requiredPaths) {
    if (!files.some(file => file.path === required)) fail(`Go inventory must include ${required}`)
  }
  const inventoryDigest = sha256Hex(canonicalJson(files))
  if (inventory.inventorySha256 !== inventoryDigest) fail('Go inventory digest does not match its files')
  return { inventorySha256: inventoryDigest, files }
}

const collectFiles = async (root, current = root) => {
  const entries = await readdir(current, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const absolute = join(current, entry.name)
    if (entry.isDirectory()) files.push(...await collectFiles(root, absolute))
    else if (entry.isFile()) files.push({ path: safeRelativePath(absolute.slice(root.length + 1)), sha256: await sha256File(absolute) })
    else fail(`Go inventory encountered a non-regular entry ${entry.name}`)
  }
  return files
}

export async function buildGoInventory(goRoot) {
  const files = (await collectFiles(resolve(goRoot))).sort((a, b) => a.path.localeCompare(b.path))
  for (const path of [...RELEASE_SET_NON_RUST_LICENSE_FILES, 'go.mod']) if (!files.some(file => file.path === path)) fail(`Go inventory is missing ${path}`)
  const sourceRoot = resolve(join(REPOSITORY_ROOT, 'packages/go'))
  const sourceFiles = RELEASE_SET_PROFILE_SOURCE_FILES.go
  for (const [key, relative] of Object.entries(sourceFiles)) {
    const sourceSha = await sha256File(join(sourceRoot, relative.slice('packages/go/'.length)))
    const inventoryPath = key === 'license' ? 'LICENSE' : key === 'apache' ? 'LICENSES/Apache-2.0.txt' : key === 'bsd' ? 'LICENSES/BSD-3-Clause-Google-Protobuf.txt' : key === 'notice' ? 'THIRD_PARTY_NOTICES.md' : 'go.mod'
    requireEqual(files.find(file => file.path === inventoryPath)?.sha256, sourceSha, `Go inventory ${inventoryPath} is not bound to the current source`)
  }
  return validateGoInventory({ files, inventorySha256: sha256Hex(canonicalJson(files)) })
}
