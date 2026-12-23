// Constants, and the checks that turn a request into its normalized form.

import { DEX_CHAIN_IDS, getDexDeployment, getPoolDefinition } from '../dex_catalog'
import { getTokenDeployment } from '../token_catalog'
import { matchesSupportedQuoteCapability, SUPPORTED_QUOTE_ADAPTER } from './capabilities'
import { executionFail, swapFail, SwapQuoteError } from './errors'
import type {
  ExactInputQuoteRequest,
  ExecutionRequestSnapshot,
  NormalizedExecutionRequest,
  NormalizedFreshness,
  NormalizedRequest,
} from './types'

const DEFAULT_FRESHNESS: NormalizedFreshness = /* @__PURE__ */ Object.freeze({
  maxBlockAgeSeconds: 120,
  maxBlockLag: 3,
  maxClockSkewSeconds: 5,
})
export const UINT256_MAX = (1n << 256n) - 1n
export const UINT112_MAX = (1n << 112n) - 1n
export const UINT32_MAX = (1n << 32n) - 1n
const UINT256_DECIMAL = /^[1-9][0-9]*$/u
export const NONNEGATIVE_DECIMAL = /^(0|[1-9][0-9]*)$/u
export const HEX_BYTES = /^0x[0-9a-fA-F]*$/u
export const HEX_QUANTITY = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/u
export const EVM_ADDRESS = /^0x[0-9a-f]{40}$/u

export const FACTORY_GET_PAIR_SELECTOR = '0xe6a43905'
export const PAIR_FACTORY_SELECTOR = '0xc45a0155'
export const PAIR_TOKEN0_SELECTOR = '0x0dfe1681'
export const PAIR_TOKEN1_SELECTOR = '0xd21220a7'
export const PAIR_GET_RESERVES_SELECTOR = '0x0902f1ac'

export const ROUTER_FACTORY_SELECTOR = '0xc45a0155'
export const ROUTER_GET_AMOUNTS_OUT_SELECTOR = '0xd06ca61f'
export const ERC20_ALLOWANCE_SELECTOR = '0xdd62ed3e'

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isKnownChain = (value: unknown): value is string =>
  value === DEX_CHAIN_IDS.ethereum ||
  value === DEX_CHAIN_IDS.solana ||
  value === DEX_CHAIN_IDS.avalancheC

const isOpaqueId = (value: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)

function assertRequestShape(
  request: unknown,
): asserts request is ExactInputQuoteRequest {
  if (!isRecord(request)) swapFail('SWAP_INVALID_ARGUMENT')
  const allowed = new Set([
    'chainId',
    'poolDefinitionId',
    'inputTokenDeploymentId',
    'outputTokenDeploymentId',
    'amountIn',
    'freshness',
  ])
  if (Object.keys(request).some((key) => !allowed.has(key))) {
    swapFail('SWAP_INVALID_ARGUMENT')
  }

  for (const key of [
    'chainId',
    'poolDefinitionId',
    'inputTokenDeploymentId',
    'outputTokenDeploymentId',
    'amountIn',
  ] as const) {
    const value = request[key]
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.trim() !== value
    ) {
      swapFail('SWAP_INVALID_ARGUMENT')
    }
  }

  for (const key of [
    'poolDefinitionId',
    'inputTokenDeploymentId',
    'outputTokenDeploymentId',
  ] as const) {
    const value = request[key]
    if (typeof value !== 'string' || !isOpaqueId(value)) {
      swapFail('SWAP_INVALID_ARGUMENT')
    }
  }
}

const normalizeFreshness = (value: unknown): NormalizedFreshness => {
  if (value === undefined) return DEFAULT_FRESHNESS
  if (!isRecord(value)) swapFail('SWAP_INVALID_ARGUMENT')
  const keys = [
    'maxBlockAgeSeconds',
    'maxBlockLag',
    'maxClockSkewSeconds',
  ] as const
  if (Object.keys(value).some((key) => !keys.includes(key as (typeof keys)[number]))) {
    swapFail('SWAP_INVALID_ARGUMENT')
  }
  const ranges = {
    maxBlockAgeSeconds: [0, 86400],
    maxBlockLag: [0, 1024],
    maxClockSkewSeconds: [0, 300],
  } as const
  const result: Record<(typeof keys)[number], number> = {
    maxBlockAgeSeconds: DEFAULT_FRESHNESS.maxBlockAgeSeconds,
    maxBlockLag: DEFAULT_FRESHNESS.maxBlockLag,
    maxClockSkewSeconds: DEFAULT_FRESHNESS.maxClockSkewSeconds,
  }
  for (const key of keys) {
    const current = Object.hasOwn(value, key)
      ? value[key]
      : DEFAULT_FRESHNESS[key]
    const [minimum, maximum] = ranges[key]
    if (
      typeof current !== 'number' ||
      !Number.isSafeInteger(current) ||
      current < minimum ||
      current > maximum
    ) {
      swapFail('SWAP_INVALID_ARGUMENT')
    }
    result[key] = current
  }
  return Object.freeze(result)
}

const parseAmountIn = (value: string): bigint => {
  if (!UINT256_DECIMAL.test(value) || value.length > 78) {
    swapFail('SWAP_INVALID_ARGUMENT')
  }
  let parsed: bigint
  try {
    parsed = BigInt(value)
  } catch {
    swapFail('SWAP_INVALID_ARGUMENT')
  }
  if (parsed <= 0n || parsed > UINT256_MAX) {
    swapFail('SWAP_INVALID_ARGUMENT')
  }
  return parsed
}

export const normalizeQuoteRequest = (request: unknown): NormalizedRequest => {
  assertRequestShape(request)
  const freshness = normalizeFreshness(request.freshness)
  const amountIn = parseAmountIn(request.amountIn)

  if (!isKnownChain(request.chainId)) swapFail('SWAP_UNSUPPORTED_CHAIN')
  const pool = getPoolDefinition(request.poolDefinitionId)
  if (!pool) swapFail('SWAP_UNKNOWN_POOL')
  if (pool.chainId !== request.chainId) swapFail('SWAP_CHAIN_MISMATCH')
  if (pool.status !== 'active') swapFail('SWAP_INVALID_POOL_STATE')
  const dex = getDexDeployment(pool.dexDeploymentId)
  if (!dex || dex.status !== 'active') swapFail('SWAP_INVALID_POOL_STATE')

  const input = getTokenDeployment(request.inputTokenDeploymentId)
  if (!input) swapFail('SWAP_UNKNOWN_TOKEN')
  const output = getTokenDeployment(request.outputTokenDeploymentId)
  if (!output) swapFail('SWAP_UNKNOWN_TOKEN')
  if (input.chainId !== request.chainId || output.chainId !== request.chainId) {
    swapFail('SWAP_CHAIN_MISMATCH')
  }
  for (const token of [input, output]) {
    if (token.status !== 'active') swapFail('SWAP_TOKEN_NOT_ACTIVE')
  }
  // Native and Token-2022 records are rejected before any address/pool RPC.
  // Classic SPL records continue to the adapter gate so their failure is
  // deterministic and costs zero RPC calls.
  for (const token of [input, output]) {
    if (token.standard !== 'erc20' && token.standard !== 'spl-token') {
      swapFail('SWAP_UNSUPPORTED_TOKEN_STANDARD')
    }
  }
  if (request.inputTokenDeploymentId === request.outputTokenDeploymentId) {
    swapFail('SWAP_POOL_TOKEN_MISMATCH')
  }
  const wanted = [request.inputTokenDeploymentId, request.outputTokenDeploymentId]
    .sort()
    .join('\u0000')
  const actual = [pool.token0DeploymentId, pool.token1DeploymentId]
    .sort()
    .join('\u0000')
  if (wanted !== actual) swapFail('SWAP_POOL_TOKEN_MISMATCH')
  if (pool.adapter.kind !== SUPPORTED_QUOTE_ADAPTER || dex.adapterKind !== SUPPORTED_QUOTE_ADAPTER) {
    swapFail('SWAP_UNSUPPORTED_ADAPTER')
  }
  if (input.standard !== 'erc20' || output.standard !== 'erc20') {
    swapFail('SWAP_UNSUPPORTED_TOKEN_STANDARD')
  }
  if (!matchesSupportedQuoteCapability(pool, dex, input, output)) {
    swapFail('SWAP_UNSUPPORTED_TOKEN')
  }

  const snapshot = Object.freeze({
    chainId: request.chainId,
    poolDefinitionId: request.poolDefinitionId,
    inputTokenDeploymentId: request.inputTokenDeploymentId,
    outputTokenDeploymentId: request.outputTokenDeploymentId,
    amountIn: request.amountIn,
    freshness,
  })
  return {
    request: snapshot,
    amountIn,
    pool,
    dex,
    input,
    output,
    freshness,
  }
}

export const currentClockSeconds = (
  clock: (() => number) | undefined,
): number => {
  const value = clock === undefined ? Math.floor(Date.now() / 1000) : clock()
  if (!Number.isSafeInteger(value)) swapFail('SWAP_INVALID_ARGUMENT')
  return value
}

const EXECUTION_REQUEST_KEYS = new Set([
  'chainId',
  'poolDefinitionId',
  'inputTokenDeploymentId',
  'outputTokenDeploymentId',
  'amountIn',
  'freshness',
  'sender',
  'recipient',
  'slippageBps',
  'deadline',
])

const snapshotExecutionRequest = (
  request: unknown,
): ExecutionRequestSnapshot => {
  if (!isRecord(request)) executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  if (Object.keys(request).some((key) => !EXECUTION_REQUEST_KEYS.has(key))) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }

  // Copy every scalar and the shallow freshness record synchronously. The
  // resulting quote request is independent of mutations made while RPC is in
  // flight, while quote-field errors still come from normalizeQuoteRequest.
  const freshness = request.freshness
  const freshnessSnapshot = isRecord(freshness)
    ? { ...freshness }
    : freshness
  const quoteRequest = {
    chainId: request.chainId as string,
    poolDefinitionId: request.poolDefinitionId as string,
    inputTokenDeploymentId: request.inputTokenDeploymentId as string,
    outputTokenDeploymentId: request.outputTokenDeploymentId as string,
    amountIn: request.amountIn as string,
    ...(freshnessSnapshot === undefined
      ? {}
      : { freshness: freshnessSnapshot }),
  } as ExactInputQuoteRequest
  return {
    quoteRequest,
    sender: request.sender,
    recipient: request.recipient,
    slippageBps: request.slippageBps,
    deadline: request.deadline,
  }
}

const normalizeExecutionAddress = (value: unknown): string => {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/u.test(value)) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }
  const normalized = value.toLowerCase()
  if (normalized === `0x${'0'.repeat(40)}`) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }
  return normalized
}

const normalizeExecutionSlippage = (value: unknown): number => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 9999
  ) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }
  return value
}

const parseExecutionDeadline = (
  value: unknown,
): { readonly source: string; readonly value: bigint } => {
  if (typeof value !== 'string' || !UINT256_DECIMAL.test(value) || value.length > 78) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }
  let parsed: bigint
  try {
    parsed = BigInt(value)
  } catch {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }
  if (parsed <= 0n || parsed > UINT256_MAX) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }
  return { source: value, value: parsed }
}

export const normalizeExecutionRequest = (
  request: unknown,
  clock: (() => number) | undefined,
): NormalizedExecutionRequest => {
  const snapshot = snapshotExecutionRequest(request)
  const sender = normalizeExecutionAddress(snapshot.sender)
  const recipient = normalizeExecutionAddress(snapshot.recipient)
  const slippageBps = normalizeExecutionSlippage(snapshot.slippageBps)
  const deadline = parseExecutionDeadline(snapshot.deadline)

  // A deadline that has already elapsed is rejected before the first RPC.
  // The quote snapshot and completion clock are checked again after I/O.
  const initialClock = BigInt(currentClockSeconds(clock))
  if (deadline.value <= initialClock) {
    executionFail('SWAP_EXECUTION_INVALID_ARGUMENT')
  }

  let normalized: NormalizedRequest
  try {
    normalized = normalizeQuoteRequest(snapshot.quoteRequest)
  } catch (error) {
    if (
      error instanceof SwapQuoteError &&
      (error.code === 'SWAP_UNKNOWN_POOL' ||
        error.code === 'SWAP_UNSUPPORTED_ADAPTER' ||
        error.code === 'SWAP_UNSUPPORTED_TOKEN' ||
        error.code === 'SWAP_UNSUPPORTED_TOKEN_STANDARD')
    ) {
      executionFail('SWAP_UNSUPPORTED_EXECUTION')
    }
    throw error
  }
  return {
    normalized,
    sender,
    recipient,
    slippageBps,
    deadline: deadline.source,
    deadlineValue: deadline.value,
  }
}
