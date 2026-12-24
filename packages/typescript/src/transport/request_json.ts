import { ErpcConfigError } from '../errors'

/** Returns a function that gives each request of one transport its id: 1, 2, and so on. */
export const requestIds = (): (() => number) => {
  let next = 1
  return () => {
    const id = next
    next = id >= Number.MAX_SAFE_INTEGER ? 1 : id + 1
    return id
  }
}

/**
 * Writes a request as `JSON.stringify` does, with a `bigint` as an integer and
 * without `params` when the call has none.
 * Throws, before anything is sent, for a `bigint` over 2^53 - 1, which a JSON
 * reader could round, and for a value that `JSON.stringify` refuses.
 */
export const requestJson = (body: unknown): string => {
  try {
    return JSON.stringify(body, (_key, value: unknown) => {
      if (typeof value !== 'bigint') return value
      if (Number.isSafeInteger(Number(value))) return Number(value)
      throw new ErpcConfigError(
        'A bigint request parameter over 2^53 - 1 cannot be sent as a JSON number; pass the string form the method takes',
      )
    })
  } catch (error) {
    if (error instanceof ErpcConfigError) throw error
    throw new ErpcConfigError('The request parameters cannot be written as JSON')
  }
}
