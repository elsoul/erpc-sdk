import type { ErpcError } from '../errors'

export type JsonPrimitive = boolean | null | number | string

export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

export type JsonObject = { readonly [key: string]: JsonValue }

/**
 * A JSON object with some fields known by type. Every other field stays
 * readable as JSON, and the whole value is still a `JsonValue`.
 */
export type JsonShape<TFields> = JsonObject & TFields

/** `JsonValue` as `sendExact` returns it. */
export type ExactJsonValue =
  | JsonPrimitive
  | bigint
  | readonly ExactJsonValue[]
  | { readonly [key: string]: ExactJsonValue }

/**
 * `TResult` as `sendExact` returns it: an integer over 2^53 - 1 is a `bigint`.
 * The JSON types of Bitcoin, NEAR and the TRON HTTP API hold no `number` and stay as
 * they are.
 */
export type ExactIntegers<TResult> = unknown extends TResult
  ? TResult
  : JsonValue extends TResult
    ? Exclude<TResult, JsonValue> | ExactJsonValue
    : JsonObject extends TResult
      ? ExactParts<TResult>
      : readonly TResult[] | { readonly [key: string]: TResult } extends TResult
        ? TResult
        : ExactParts<TResult>

type ExactParts<TResult> = TResult extends number
  ? TResult | bigint
  : TResult extends object
    ? TResult extends (...args: never[]) => unknown
      ? TResult
      : { [TKey in keyof TResult]: ExactIntegers<TResult[TKey]> }
    : TResult

/** `TSchema` with the results that `TResults` names by method. */
export type WithResults<TSchema, TResults> = {
  readonly [TMethod in keyof TSchema]: TMethod extends keyof TResults
    ? RpcMethodSpec<
        TSchema[TMethod] extends RpcMethodSpec<infer TParams, unknown> ? TParams : never,
        TResults[TMethod]
      >
    : TSchema[TMethod]
}

export type JsonRpcId = number | string

export type JsonRpcParams = object | readonly unknown[]

export type RpcMethodSpec<
  TParams extends JsonRpcParams | undefined,
  TResult,
> = {
  readonly params: TParams
  readonly result: TResult
}

export type RpcParams<TSpec> = TSpec extends RpcMethodSpec<infer TParams, unknown>
  ? TParams
  : never

export type RpcResult<TSpec> = TSpec extends RpcMethodSpec<
  JsonRpcParams | undefined,
  infer TResult
>
  ? TResult
  : never

export interface JsonRpcRequest<TParams extends JsonRpcParams | undefined> {
  readonly jsonrpc: '2.0'
  readonly id: JsonRpcId
  readonly method: string
  readonly params?: TParams
}

export interface JsonRpcSuccess<TResult> {
  readonly jsonrpc: '2.0'
  readonly id: JsonRpcId
  readonly result: TResult
}

export interface JsonRpcErrorObject {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

export interface JsonRpcFailure {
  readonly jsonrpc: '2.0'
  readonly id: JsonRpcId | null
  readonly error: JsonRpcErrorObject
}

export type JsonRpcResponse<TResult> =
  | JsonRpcFailure
  | JsonRpcSuccess<TResult>

export interface RpcSendOptions {
  /**
   * Ends this call alone, which then fails with `ErpcAbortedError`. A limit of two seconds is
   * `AbortSignal.timeout(2_000)`. The `timeoutMs` of the client counts too.
   */
  readonly signal?: AbortSignal
}

/** What a transport receives. `sendExact` sets `exactIntegers`, and `sendSettled` sets `settled`. */
export interface RpcTransportOptions extends RpcSendOptions {
  readonly exactIntegers?: boolean
  /** A batch then returns an `RpcSettledResult` for each call, and fails only as a whole. */
  readonly settled?: boolean
  /**
   * @internal Gets the result of a WebSocket call before the next message is read, and also
   * when the answer comes after the time-out.
   */
  readonly onResult?: (result: unknown) => void
}

/** The result of one call in a batch, in the shape of `Promise.allSettled`. */
export type RpcSettledResult<TResult> =
  | { readonly status: 'fulfilled'; readonly value: TResult }
  | { readonly status: 'rejected'; readonly reason: ErpcError }

export interface RpcBatchCall {
  readonly method: string
  readonly params?: JsonRpcParams
}
