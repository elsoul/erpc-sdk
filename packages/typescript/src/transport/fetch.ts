export const wrapFetch = (
  implementation: typeof globalThis.fetch,
): typeof globalThis.fetch => (input, init) => implementation(input, init)

/** The caller's headers. A hosted endpoint gets the API key as `authorization`, whatever the caller set. */
export const endpointHeaders = (
  direct: boolean,
  headers: Readonly<Record<string, string>>,
  apiKey: string,
): Headers => {
  if (direct) return new Headers(headers)
  const kept = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'authorization')
  return new Headers({ ...Object.fromEntries(kept), authorization: `Bearer ${apiKey}` })
}
