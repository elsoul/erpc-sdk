import {
  ErpcAbortedError,
  ErpcHttpError,
  ErpcTimeoutError,
} from '../errors'
import type { RpcSendOptions } from '../rpc/types'
import { httpError, transportError, type SentSecrets } from './failure'

export interface JsonPost {
  readonly body: string
  readonly fetch: typeof globalThis.fetch
  readonly headers: Readonly<Record<string, string>>
  readonly options: RpcSendOptions
  readonly secrets: SentSecrets
  readonly timeoutMs: number
  readonly url: URL
}

/** Sends one JSON body once, without following a redirect, and returns the answer's text. */
export const postJson = async (
  { body, fetch, headers, options, secrets, timeoutMs, url }: JsonPost,
): Promise<string> => {
  if (options.signal?.aborted) throw new ErpcAbortedError()
  const controller = new AbortController()
  let didTimeOut = false
  const timeout = setTimeout(() => {
    didTimeOut = true
    controller.abort()
  }, timeoutMs)
  const abort = () => controller.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    const requestHeaders = new Headers(headers)
    requestHeaders.set('accept', 'application/json')
    requestHeaders.set('content-type', 'application/json')
    const response = await fetch(url, {
      method: 'POST',
      headers: requestHeaders,
      body,
      signal: controller.signal,
      credentials: 'omit',
      redirect: 'manual',
    })
    if (!response.ok) throw await httpError(response, secrets)
    return await response.text()
  } catch (error) {
    if (error instanceof ErpcHttpError) throw error
    if (didTimeOut) throw new ErpcTimeoutError(timeoutMs)
    if (options.signal?.aborted) throw new ErpcAbortedError()
    throw transportError(error)
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener('abort', abort)
  }
}
