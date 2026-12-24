import { ErpcInvalidResponseError } from '../errors'
import {
  DOCUMENTED_RPC_RESULTS,
  type DocumentedResultKind,
  type DocumentedRpcSchema,
} from '../generated/documented_rpc_methods'
import {
  createRpcNamespace,
  PendingRpcRequest,
  type JsonRpcTransport,
  type RpcNamespace,
  withEndpoint,
} from './client'

export type DocumentedRpcMethod = keyof DocumentedRpcSchema

/** `endpoint`, `raw`, `request`, `batch` and one typed function per method. */
export type DocumentedRpcClient<TMethod extends DocumentedRpcMethod> =
  RpcNamespace<Pick<DocumentedRpcSchema, TMethod>>

const RESULT_CHECKS: Readonly<
  Record<DocumentedResultKind, (result: unknown) => boolean>
> = {
  hex: (result) => typeof result === 'string',
  'nullable-hex': (result) => result === null || typeof result === 'string',
  string: (result) => typeof result === 'string',
  boolean: (result) => typeof result === 'boolean',
  'address-list': (result) =>
    Array.isArray(result) && result.every((item) => typeof item === 'string'),
  json: () => true,
  'nullable-json': () => true,
}

/** The public list of a chain's method names. */
export const listMethods = (methods: readonly string[]): readonly string[] =>
  Object.freeze([...methods])

/** Drops omitted trailing arguments; an omitted middle one is sent as null. */
export const positionalParams = (args: readonly unknown[]): readonly unknown[] => {
  let length = args.length
  while (length > 0 && args[length - 1] === undefined) length -= 1
  return args.slice(0, length).map((value) => value === undefined ? null : value)
}

/**
 * Builds the client of one documented chain. Every method is an own property,
 * so the surface can be listed and a misspelled name is undefined instead of a
 * request. `checkResults` rejects a typed result of the wrong JSON type; `raw`
 * and `batch` return what the endpoint sent.
 */
export const createDocumentedRpc = <TMethod extends DocumentedRpcMethod>(
  transport: JsonRpcTransport,
  methods: readonly TMethod[],
  checkResults = true,
): DocumentedRpcClient<TMethod> => {
  const { batch, raw } = createRpcNamespace<
    Pick<DocumentedRpcSchema, TMethod>
  >({ parameterMode: 'positional', transport })

  const request = (method: TMethod, params: readonly unknown[] = []) =>
    new PendingRpcRequest(async (options) => {
      const result = await transport.request<unknown>(
        method,
        positionalParams(params),
        options,
      )
      // Only an untyped caller can pass a name the table does not hold, and its
      // call has been sent by now: hand back the result unchecked, as `raw` does.
      const check = (RESULT_CHECKS as Partial<typeof RESULT_CHECKS>)[
        DOCUMENTED_RPC_RESULTS[method]
      ]
      if (checkResults && check?.(result) === false) {
        throw new ErpcInvalidResponseError()
      }
      return result
    }, method)

  return withEndpoint({
    batch,
    raw,
    request,
    ...Object.fromEntries(methods.map((method) => [
      method,
      (...params: readonly unknown[]) => request(method, params),
    ])),
  }, transport.endpoint) as unknown as DocumentedRpcClient<TMethod>
}
