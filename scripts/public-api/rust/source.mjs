// Facts that rustdoc JSON leaves out or prints as a placeholder, read from the
// attributes and from the source text of an item.
import { readFileSync } from 'node:fs'

const STRING = String.raw`"(?:[^"\\]|\\.)*"`

// The value of these keys is a path to a function or a type, often a private
// one; the key alone says what a user can notice.
const SERDE_KEY_ONLY = new Set([
  ...['bound', 'crate', 'default', 'deserialize_with', 'from', 'into', 'remote'],
  ...['serialize_with', 'skip_serializing_if', 'try_from', 'with'],
])

export function attributes(item) {
  const found = item.deprecation ? ['#[deprecated]'] : []
  for (const raw of item.attrs) {
    const text = raw.replace(/\s+/g, ' ')
    const mark = /^#\[(must_use|non_exhaustive|default|doc\(hidden\)|repr\([^)]*\))/.exec(text)
    if (mark) found.push(`#[${mark[1]}]`)
    // These decide the names in the JSON that a user reads or writes.
    const serde = /^#\[serde\((.*)\)\]$/.exec(text)?.[1] ?? ''
    for (const [pair, key] of serde.matchAll(/(\w+)(?: = "[^"]*"|\([^)]*\))?/g)) {
      found.push(`#[serde(${SERDE_KEY_ONLY.has(key) ? key : pair})]`)
    }
  }
  return found.sort().join(' ')
}

const files = new Map()

function sourceOf({ span }) {
  if (!span) return ''
  if (!files.has(span.filename)) {
    files.set(span.filename, readFileSync(span.filename, 'utf8').split('\n'))
  }
  const lines = files.get(span.filename).slice(span.begin[0] - 1, span.end[0])
  lines.push(lines.pop().slice(0, span.end[1]))
  lines[0] = lines[0].slice(span.begin[1])
  // Strings stay whole: a URL contains the start of a comment.
  return lines
    .join('\n')
    .replace(new RegExp(String.raw`(${STRING})|\/\/[^\n]*|\s+`, 'g'), (_, string) => string ?? ' ')
}

const STRING_LIST = new RegExp(String.raw`^&?\[((?: ?${STRING} ?,?)*) ?\]$`)
const LITERAL_CALL = new RegExp(String.raw`^(?:\w+::)*\w+\((?:${STRING}|[\w., ])*\)$`)

// The value of a constant, when it is a flat list of strings or a call with
// literal arguments such as `Duration::from_secs(30)`.
export function initializer(item) {
  const text = / = ?(.*?);?$/s.exec(sourceOf(item))?.[1].trim() ?? ''
  const strings = STRING_LIST.exec(text)
  if (strings) return `[${(strings[1].match(new RegExp(STRING, 'g')) ?? []).join(', ')}]`
  return LITERAL_CALL.test(text) ? text : undefined
}

const VARIANT = String.raw`Self::(\w+)(?: ?\([^)]*\)| ?\{[^}]*\})?`
const RESULT = String.raw`${STRING}|[A-Z]\w*::[A-Z]\w*`
const ARM = String.raw` ?((?:\|? ?${VARIANT} ?)+)=> (?:\{ (${RESULT}) \}|(${RESULT})) ?,?`

// The rows of a method whose whole body is `match self { Self::A => "a", ... }`:
// the strings and codes that a user compares with.
export function matchTable(item) {
  const arms = /\{ match \*?self \{(.*)\} \}$/s.exec(sourceOf(item))?.[1]
  if (!arms || arms.replace(new RegExp(ARM, 'g'), '').trim()) return []
  return [...arms.matchAll(new RegExp(ARM, 'g'))].flatMap(([, patterns, , braced, bare]) =>
    [...patterns.matchAll(new RegExp(VARIANT, 'g'))].map(([, variant]) => [variant, braced ?? bare]),
  )
}
