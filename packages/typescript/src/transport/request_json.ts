import { ErpcConfigError } from '../errors'

/**
 * Writes a request as `JSON.stringify` does, with a `bigint` as a plain integer.
 * Fails before anything is sent when a parameter has no exact JSON form.
 */
export const requestJson = (body: unknown): string => {
  try {
    return JSON.stringify(body, (_key, value: unknown) => {
      if (typeof value !== 'bigint') return value
      if (Number.isSafeInteger(Number(value))) return Number(value)
      throw new ErpcConfigError(
        'A bigint request parameter is too large for a JSON number; pass it as a string',
      )
    })
  } catch (error) {
    if (error instanceof ErpcConfigError) throw error
    throw new ErpcConfigError('The request parameters cannot be written as JSON')
  }
}
