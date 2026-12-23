// Reading a tar or a ZIP file: its members, and the text of one of them.

import { fail, safeRelativePath } from './checks.mjs'
import { commandText } from './child-process.mjs'

const archiveInspectionScript = String.raw`
import json, stat, sys, tarfile, zipfile
path, kind = sys.argv[1:]
entries = []
if kind == 'zip':
    with zipfile.ZipFile(path) as archive:
        for info in archive.infolist():
            mode = (info.external_attr >> 16) & 0o170000
            if info.is_dir(): entry_type = 'directory'
            elif stat.S_ISLNK(mode): entry_type = 'symlink'
            elif mode == 0 or stat.S_ISREG(mode): entry_type = 'file'
            else: entry_type = 'other'
            entries.append({'name': info.filename, 'type': entry_type})
else:
    with tarfile.open(path, 'r:*') as archive:
        for info in archive.getmembers():
            if info.isdir(): entry_type = 'directory'
            elif info.isfile(): entry_type = 'file'
            elif info.issym(): entry_type = 'symlink'
            elif info.islnk(): entry_type = 'hardlink'
            else: entry_type = 'other'
            entries.append({'name': info.name, 'type': entry_type})
print(json.dumps(entries))
`

export const archiveMemberRecords = async (filePath, kind, execution = {}) => {
  const raw = await commandText('python3', ['-c', archiveInspectionScript, filePath, kind], execution)
  let records
  try { records = JSON.parse(raw) } catch { fail(`Archive inspection is malformed for ${filePath}`) }
  if (!Array.isArray(records) || records.length === 0) fail(`Archive ${filePath} is empty`)
  const seen = new Set()
  const normalized = []
  for (const record of records) {
    if (record?.type !== 'file' && record?.type !== 'directory') fail(`Archive ${filePath} contains a non-regular member`)
    if (typeof record?.name !== 'string' || record.name.length === 0) fail(`Archive ${filePath} contains an invalid member name`)
    const name = record.type === 'directory' ? record.name.replace(/\/$/, '') : record.name
    safeRelativePath(name)
    if (seen.has(name)) fail(`Archive ${filePath} contains duplicate member ${name}`)
    seen.add(name)
    normalized.push({ name, type: record.type })
  }
  return normalized
}

export const archiveEntries = async (filePath, kind, execution = {}) =>
  (await archiveMemberRecords(filePath, kind, execution)).map(record => record.name)

export const archiveText = async (filePath, member, wheel = false, execution = {}) => {
  const output = wheel
    ? await commandText('unzip', ['-p', filePath, member], execution)
    : await commandText('tar', ['-xOf', filePath, member], execution)
  return output
}

export const metadataValue = (metadata, field) =>
  metadata.match(new RegExp(`^${field}:\\s*(.+)$`, 'm'))?.[1]?.trim()
