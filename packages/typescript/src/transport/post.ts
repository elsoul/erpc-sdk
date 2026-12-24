import {
  ErpcAbortedError,
  ErpcHttpError,
  ErpcTimeoutError,
} from '../errors'
import type { RpcSendOptions } from '../rpc/types'
import { httpError, transportError, type SentSecrets } from './failure'
import { JSON_HEADERS, mergeHeaders } from './fetch'
import { controlledSignal } from './signal'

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
  const controlled = controlledSignal(timeoutMs, options.signal)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: new Headers(mergeHeaders(headers, JSON_HEADERS)),
      body,
      signal: controlled.signal,
      credentials: 'omit',
      redirect: 'manual',
    })
    if (!response.ok) throw await httpError(response, secrets)
    return await response.text()
  } catch (error) {
    if (error instanceof ErpcHttpError) throw error
    if (controlled.timedOut()) throw new ErpcTimeoutError(timeoutMs)
    if (options.signal?.aborted) throw new ErpcAbortedError()
    throw transportError(error)
  } finally {
    controlled.cleanup()
  }
}
