import { headerEntries } from '../shared/values'

export const wrapFetch = (
  implementation: typeof globalThis.fetch,
): typeof globalThis.fetch => (input, init) => implementation(input, init)

type HeaderValues = Readonly<Record<string, string>>

export const JSON_HEADERS = { accept: 'application/json', 'content-type': 'application/json' }

/**
 * The caller's headers with those of the SDK. Of the names that differ only in case, the
 * last is sent. `Headers` would join their values.
 */
export const mergeHeaders = (
  callers: HeaderValues,
  own: HeaderValues = {},
): Record<string, string> => {
  const entries = [...headerEntries(callers), ...Object.entries(own)]
  return Object.fromEntries(
    new Map(entries.map((entry) => [entry[0].toLowerCase(), entry])).values(),
  )
}

/** The caller's headers. A hosted endpoint gets the API key as `authorization`, whatever the caller set. */
export const endpointHeaders = (
  direct: boolean,
  headers: HeaderValues,
  apiKey: string,
): Headers =>
  new Headers(mergeHeaders(headers, direct ? {} : { authorization: `Bearer ${apiKey}` }))
