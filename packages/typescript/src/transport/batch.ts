import { ErpcInvalidResponseError } from '../errors'
import type { JsonRpcParams, RpcBatchCall } from '../rpc/types'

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

/** Sends one batch and returns its results in call order. */
export const sendBatch = async <TValue>(
  calls: readonly RpcBatchCall[],
  maxBatchSize: number,
  nextId: () => number,
  codec: BatchCodec<TValue>,
): Promise<readonly TValue[]> => {
  if (calls.length === 0) return []
  if (calls.length > maxBatchSize) {
    throw new ErpcInvalidResponseError(
      `A batch may contain at most ${maxBatchSize} calls`,
    )
  }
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
  if (responses.length !== requests.length) {
    throw new ErpcInvalidResponseError('ERPC returned an incomplete batch response')
  }
  return requests.map(({ id }) => {
    const matches = (responses as readonly TValue[])
      .filter((response) => codec.idMatches(response, id))
    const [response] = matches
    if (response === undefined || matches.length !== 1) {
      throw new ErpcInvalidResponseError(
        `ERPC did not answer batch request id ${id} exactly once`,
      )
    }
    return codec.unwrap(response, id)
  })
}
