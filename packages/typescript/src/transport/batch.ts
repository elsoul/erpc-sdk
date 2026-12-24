import { ErpcInvalidResponseError } from '../errors'
import type { JsonRpcParams, RpcBatchCall, RpcTransportOptions } from '../rpc/types'

export interface BatchCodec<TValue> {
  /** Sends every call in one request and returns the decoded answer. */
  readonly post: (
    calls: readonly {
      readonly jsonrpc: '2.0'
      readonly id: number
      readonly method: string
      readonly params: JsonRpcParams
    }[],
  ) => Promise<TValue>
  readonly idMatches: (response: TValue, id: number) => boolean
  /** Throws the JSON-RPC error of a batch the server refused as a whole. */
  readonly throwError: (response: TValue) => void
  readonly unwrap: (response: TValue, id: number) => TValue
}

/** Throws, before anything is sent, when a batch has more calls than the endpoint takes. */
export const checkBatchSize = (calls: readonly RpcBatchCall[], maxBatchSize: number): void => {
  if (calls.length > maxBatchSize) {
    throw new ErpcInvalidResponseError(`A batch may contain at most ${maxBatchSize} calls`)
  }
}

/**
 * Reads the answer to one call of a batch. For `sendSettled`, a failure becomes the
 * result of this call; for `send`, it ends the batch.
 */
export const readAnswer = (
  { settled }: RpcTransportOptions,
  read: () => unknown,
): unknown => {
  if (!settled) return read()
  try {
    return { status: 'fulfilled', value: read() }
  } catch (reason) {
    return { status: 'rejected', reason }
  }
}

/** Sends one batch and returns its results in call order. */
export const sendBatch = async <TValue>(
  calls: readonly RpcBatchCall[],
  maxBatchSize: number,
  nextId: () => number,
  codec: BatchCodec<TValue>,
  options: RpcTransportOptions,
): Promise<readonly TValue[]> => {
  if (calls.length === 0) return []
  checkBatchSize(calls, maxBatchSize)
  const requests = calls.map(({ method, params }) => ({
    jsonrpc: '2.0' as const,
    id: nextId(),
    method,
    params: params ?? [],
  }))
  const responses = await codec.post(requests)
  if (!Array.isArray(responses)) {
    codec.throwError(responses)
    throw new ErpcInvalidResponseError('ERPC returned a non-array batch response')
  }
  const answersTo = (id: number): readonly TValue[] =>
    (responses as readonly TValue[]).filter((response) => codec.idMatches(response, id))
  // `sendSettled` accepts a call without an answer, but no answer without its own call.
  const expected = options.settled
    ? requests.filter(({ id }) => answersTo(id).length > 0)
    : requests
  if (responses.length !== expected.length) {
    throw new ErpcInvalidResponseError('ERPC returned an incomplete batch response')
  }
  return requests.map(({ id }) => readAnswer(options, () => {
    const matches = answersTo(id)
    const [response] = matches
    if (response === undefined || matches.length !== 1) {
      throw new ErpcInvalidResponseError(
        `ERPC did not answer batch request id ${id} exactly once`,
      )
    }
    return codec.unwrap(response, id)
  }) as TValue)
}
