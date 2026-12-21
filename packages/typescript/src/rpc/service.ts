import { ErpcInvalidResponseError } from '../errors'
import { positionalParams } from './documented'
import type { JsonRpcParams } from './types'

export type ServiceResultKind =
  | 'string'
  | 'boolean'
  | 'integer'
  | 'address-list'
  | 'json'

/** How one typed method becomes a request: its wire name and parameters. */
export interface ServiceCall {
  readonly wire: string
  readonly named?: boolean
  readonly fixed?: Readonly<Record<string, string>>
  readonly parameters: readonly (readonly [wireName: string, type: string])[]
  readonly result: ServiceResultKind
}

export type ServiceCalls<TMethods> = {
  readonly [TMethod in keyof TMethods]: ServiceCall
}

/** Turns one argument, or its absence, into the named parameters it stands for. */
export type ServiceSelectors = Readonly<
  Record<
    string,
    (value: never, wireName: string) => Readonly<Record<string, unknown>>
  >
>

const callParams = (
  call: ServiceCall,
  args: readonly unknown[],
  selectors: ServiceSelectors,
): JsonRpcParams => {
  if (call.parameters[0]?.[1] === 'body') return args[0] as object
  const parts = call.parameters.map(([wireName, type], index) => {
    const select = selectors[type]
    const value = args[index]
    return select === undefined
      ? { [wireName]: value }
      : select(value as never, wireName)
  })
  if (call.named !== true) {
    return positionalParams(parts.flatMap((part) => Object.values(part)))
  }
  if (parts.length === 0) return []
  return Object.fromEntries(
    Object.entries(Object.assign({}, call.fixed, ...parts) as object)
      .filter(([, value]) => value !== undefined),
  )
}

const RESULT_CHECKS = {
  string: (value: unknown) => typeof value === 'string',
  boolean: (value: unknown) => typeof value === 'boolean',
  'address-list': (value: unknown) =>
    Array.isArray(value) && value.every((item) => typeof item === 'string'),
  integer: () => true,
  json: () => true,
} as const satisfies Record<ServiceResultKind, (value: unknown) => boolean>

/** Rejects a result whose JSON type is not the one the method documents. */
export const checkedResult = <TValue>(
  kind: ServiceResultKind,
  value: TValue,
): TValue => {
  if (!RESULT_CHECKS[kind](value)) throw new ErpcInvalidResponseError()
  return value
}

/** One own function per entry of the table, so the surface can be listed. */
export const createServiceMethods = <TMethods>(
  calls: ServiceCalls<TMethods>,
  send: (call: ServiceCall, params: JsonRpcParams) => unknown,
  selectors: ServiceSelectors = {},
): TMethods =>
  Object.fromEntries(
    Object.entries<ServiceCall>(calls).map(([name, call]) => [
      name,
      (...args: readonly unknown[]) =>
        send(call, callParams(call, args, selectors)),
    ]),
  ) as TMethods
