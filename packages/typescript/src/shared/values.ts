// Checks and copies of plain values, for every part of the package.

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The names and the values of a caller's headers. The types ask for a record. A JavaScript
 * program may pass what `fetch` takes, such as a `Headers` object.
 */
export const headerEntries = <TValue>(
  headers: Readonly<Record<string, TValue>>,
): Iterable<readonly [name: string, value: TValue]> => {
  const pairs = headers as unknown as Iterable<readonly [string, TValue]>
  // A text has an iterator too.
  return typeof headers === 'object' && pairs[Symbol.iterator] ? pairs : Object.entries(headers)
}

/** `value` when it is an object, or else null. An array counts as an object here. */
export const objectValue = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null
    ? value as Record<string, unknown>
    : null

export const isDateTime = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))

export const isJsonWhitespace = (character: string | undefined): boolean =>
  character === ' ' || character === '\n' || character === '\r' || character === '\t'

/** Freezes `value` and everything in it, and returns it. */
export const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child)
    }
  }
  return value
}

/** JSON with the keys of each object sorted, so that equal values give equal text. */
export const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}
