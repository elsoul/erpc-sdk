import {
  ErpcHttpError,
  ErpcJsonRpcError,
  ErpcTransportError,
  redactJsonRpcError,
  type ErpcTransportReason,
} from '../errors'
import type { JsonRpcErrorObject } from '../rpc/types'
import { isRecord } from '../shared/values'

/** What a request sent that must not appear in an error. */
export interface SentSecrets {
  readonly credential?: string | undefined
  readonly variants: readonly string[]
}

/** Throws the error of a JSON-RPC answer, if it has one. */
export const throwRpcError = (
  answer: unknown,
  { credential, variants }: SentSecrets,
): void => {
  const error = isRecord(answer) ? answer.error : undefined
  if (!isRecord(error)) return
  if (typeof error.code !== 'number' || typeof error.message !== 'string') return
  throw new ErpcJsonRpcError(
    redactJsonRpcError(error as unknown as JsonRpcErrorObject, credential, variants),
  )
}

const BODY_LIMIT = 65_536
const BODY_WAIT_MS = 1_000
const REASON_LIMIT = 300

/** For a `fetch` of the caller whose body is not a web stream. */
const readText = async (response: Response): Promise<string> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<string>((resolve) => { timer = setTimeout(resolve, BODY_WAIT_MS, '') })
  try {
    const text = await Promise.race([response.text(), late])
    return text.length > BODY_LIMIT ? '' : text
  } finally {
    clearTimeout(timer)
  }
}

/** The status is known, so the text that explains it is read only for a moment. */
const readBody = async (response: Response): Promise<string> => {
  const reader = response.body?.getReader?.()
  if (!reader) return readText(response)
  const stop = () => { reader.cancel().catch(() => undefined) }
  const timer = setTimeout(stop, BODY_WAIT_MS)
  try {
    const decoder = new TextDecoder()
    let text = ''
    while (text.length <= BODY_LIMIT) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      text += decoder.decode(value, { stream: true })
    }
    stop()
    return ''
  } finally {
    clearTimeout(timer)
  }
}

/** Reads `{ message }`, `{ error: text }`, and `{ error: { message } }`. */
const reasonIn = (body: string): string | undefined => {
  const { error, message } = JSON.parse(body) as { error?: unknown; message?: unknown }
  const nested = typeof error === 'object' && error !== null && 'message' in error ? error.message : error
  return [nested, message].find((value): value is string => typeof value === 'string')
}

/** What the server says, in one line and without credentials. */
const cleanReason = (message: string, { credential, variants }: SentSecrets): string => {
  const reason = redactJsonRpcError({ code: 0, message }, credential, variants).message
    .replace(/^⚠\uFE0F?/u, '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
  return [...reason].slice(0, REASON_LIMIT).join('')
}

const readReason = async (response: Response, secrets: SentSecrets): Promise<string | undefined> => {
  try {
    return cleanReason(reasonIn(await readBody(response)) ?? '', secrets) || undefined
  } catch {
    return undefined
  }
}

/** Describes an answer whose status is not a success. */
export const httpError = async (
  response: Response,
  secrets: SentSecrets,
  withRpcKey = Boolean(secrets.credential),
): Promise<ErpcHttpError> => {
  const { headers, status } = response
  // Browsers hide the status of a redirect that is not followed: it reads as 0.
  if (status === 0) return new ErpcHttpError(status, 'ERPC answered with a redirect, which is not followed')
  const reason = await readReason(response, secrets)
  const retryAfter = headers?.get('retry-after') ?? ''
  const message = `ERPC request failed with HTTP ${status}${reason === undefined ? '' : `: ${reason}`}`
  return new ErpcHttpError(
    status,
    status === 401 && withRpcKey ? `${message.replace(/\.$/u, '')}; check the RPC key` : message,
    {
      ...(reason === undefined ? {} : { reason }),
      ...(/^\d{1,9}$/u.test(retryAfter) ? { retryAfterMs: Number(retryAfter) * 1_000 } : {}),
    },
  )
}

const REASONS: ReadonlyArray<readonly [ErpcTransportReason, RegExp, string]> = [
  ['dns', /^(ENOTFOUND|EAI_AGAIN)$/u, 'the host name was not found'],
  ['refused', /^(ECONNREFUSED|ConnectionRefused)$/u, 'the connection was refused'],
  ['unreachable', /^(ENETUNREACH|EHOSTUNREACH)$/u, 'the network is unreachable'],
  ['closed', /^(ECONNRESET|ConnectionClosed|EPIPE|UND_ERR_SOCKET)$/u, 'the connection was closed before the answer was complete'],
  ['tls', /CERT|LEAF_SIGNATURE|^(ERR_(SSL|TLS)_.*|EPROTO|HOSTNAME_MISMATCH)$/u, 'the TLS connection failed'],
]

/** Cloudflare Workers gives this text, and no code, for a refused and for a closed connection. */
const WORKERS_CONNECTION_LOST = 'Network connection lost.'

const errorCodes = (error: unknown, depth = 0): readonly string[] => {
  if (typeof error !== 'object' || error === null || depth > 4) return []
  const { cause, code, errors, message } =
    error as { cause?: unknown; code?: unknown; errors?: unknown; message?: unknown }
  return [
    ...(typeof code === 'string' ? [code] : []),
    ...(message === WORKERS_CONNECTION_LOST ? ['ConnectionClosed'] : []),
    ...errorCodes(cause, depth + 1),
    ...(Array.isArray(errors) ? errors.flatMap((item) => errorCodes(item, depth + 1)) : []),
  ]
}

/**
 * Only the reason is kept. The error of `fetch` may name the request URL or a
 * header, which can hold a credential. `hint` is for an error without a known reason.
 */
export const transportError = (
  error: unknown,
  message = 'Unable to reach ERPC',
  hint = '',
): ErpcTransportError => {
  const codes = errorCodes(error)
  const known = REASONS.find(([, pattern]) => codes.some((code) => pattern.test(code)))
  return known === undefined
    ? new ErpcTransportError(message + hint)
    : new ErpcTransportError(`${message}: ${known[2]}`, { reason: known[0] })
}

/** They say how a connection has ended. A server cannot send them. */
const NEVER_SENT = [1005, 1006, 1015]

/** The error of all that ends with a WebSocket connection. `event` says why, if the server did. */
export const connectionClosed = (
  event?: { readonly code?: unknown; readonly reason?: unknown },
  secrets: SentSecrets = { variants: [] },
): ErpcTransportError => {
  const message = 'ERPC WebSocket connection closed'
  const code = event?.code
  if (typeof code !== 'number' || NEVER_SENT.includes(code)) return new ErpcTransportError(message)
  const reason = cleanReason(String(event?.reason ?? ''), secrets)
  const error = new ErpcTransportError(`${message} with code ${code}${reason && `: ${reason}`}`)
  return Object.assign(error, { closeCode: code })
}
