import { ErpcConfigError } from '../errors'

/**
 * Writes a request as `JSON.stringify` does, with a `bigint` as an integer.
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
