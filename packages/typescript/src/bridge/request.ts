// Constants, and the checks of the values a caller passes in.

import { EVM_ADDRESS, parseNonzeroEvmAddress, parseUint64 } from '../shared/encoding'
import { isRecord } from '../shared/values'
import { TOKEN_CHAIN_IDS, type TokenDeployment } from '../token_catalog'
import { fail, type BridgeErrorCode } from './errors'
import type { JsonRecord } from './types'

export const ETHEREUM_CHAIN_ID = TOKEN_CHAIN_IDS.ethereumMainnet
export const SOLANA_CHAIN_ID = TOKEN_CHAIN_IDS.solanaMainnet
export const ETHEREUM_NAME = 'ethereum'
export const SOLANA_NAME = 'solana'
export const ETHEREUM_PROVIDER_CHAIN_ID = 1
export const SOLANA_PROVIDER_CHAIN_ID = 0
export const ETHEREUM_WORMHOLE_CHAIN_ID = 2
export const SOLANA_WORMHOLE_CHAIN_ID = 1
export const ETHEREUM_EURC_DEPLOYMENT_ID = 'deployment-0011'
export const SOLANA_EURC_DEPLOYMENT_ID = 'deployment-0013'
export const ETHEREUM_USDC_DEPLOYMENT_ID = 'deployment-0008'
export const SOLANA_USDC_DEPLOYMENT_ID = 'deployment-0010'
export const ETHEREUM_EURC_ADDRESS =
  '0x1abaea1f7c830bd89acc67ec4af516284b1bc33c'
export const SOLANA_EURC_ADDRESS =
  'HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr'
export const ETHEREUM_USDC_ADDRESS =
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
export const SOLANA_USDC_ADDRESS =
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const ETHEREUM_SWIFT_CONTRACT =
  '0x40ffe85a28dc9993541449464d7529a922142960'
export const SOLANA_SWIFT_PROGRAM = 'mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny'
export const ETHEREUM_FORWARDER = '0x337685fdab40d39bd02028545a4ffa7d287cc3e2'
export const SOLANA_JUPITER_V6 = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
export const ETHEREUM_EURC_FORWARDER_SELECTOR = '0x30dedc57'
export const ETHEREUM_USDC_FORWARDER_SELECTOR = '0xe4269fc4'
export const MAYAN_USDC_MINT = 'A9mUU4qviSctJVPJdBJWkb28deg915LYJKrzQ19ji3FM'
export const DEFAULT_BUILDER_ENDPOINT = 'https://tx-builder.mayan.finance'
export const DEFAULT_EXPLORER_ENDPOINT = 'https://explorer-api.mayan.finance/v3'
export const DEFAULT_TIMEOUT_MS = 30_000
export const MAX_RESPONSE_BYTES = 1024 * 1024
export const MAX_RAW_QUOTE_BYTES = 256 * 1024
export const MAX_JSON_DEPTH = 32
export const MAX_QUOTES = 16
export const EVM_HASH = /^0x[0-9a-fA-F]{64}$/u
export const EVM_SIGNATURE = /^0x[0-9a-fA-F]{130}$/u
export const DEPENDENCIES = /* @__PURE__ */ Object.freeze([
  'mayan-hosted-quote-api',
  'mayan-hosted-transaction-builder',
  'mayan-hosted-source-swap-builder',
  'swift-auction-solvers',
  'relayers',
  'wormhole-guardian-messaging',
  'mayan-explorer-indexer',
])
export const DIRECT_USDC_DEPENDENCIES = /* @__PURE__ */ Object.freeze([
  'mayan-hosted-quote-api',
  'mayan-hosted-transaction-builder',
  'swift-auction-solvers',
  'relayers',
  'wormhole-guardian-messaging',
  'mayan-explorer-indexer',
])

export const requireRecord = (value: unknown, code: BridgeErrorCode): JsonRecord => {
  if (!isRecord(value)) fail(code)
  return value as JsonRecord
}

export const requireString = (
  value: unknown,
  code: BridgeErrorCode,
  nonempty = true,
): string => {
  if (typeof value !== 'string' || (nonempty && value.length === 0)) fail(code)
  return value as string
}

export const normalizeEvmAddress = (value: unknown, code: BridgeErrorCode): string =>
  parseNonzeroEvmAddress(value) ?? fail(code)

export const normalizePositiveUint64 = (
  value: unknown,
  code: BridgeErrorCode,
): { readonly source: string; readonly value: bigint } => {
  const parsed = normalizeCanonicalUint64(value, code)
  return parsed.value === 0n ? fail(code) : parsed
}

export const normalizeCanonicalUint64 = (
  value: unknown,
  code: BridgeErrorCode,
): { readonly source: string; readonly value: bigint } => {
  const parsed = parseUint64(value)
  return parsed === undefined ? fail(code) : { source: value as string, value: parsed }
}

export const normalizeSlippage = (value: unknown, code: BridgeErrorCode): number => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 500
  ) {
    fail(code)
  }
  return value as number
}

export const providerAddressEquals = (value: unknown, expected: string): boolean =>
  typeof value === 'string' &&
  (EVM_ADDRESS.test(value) ? value.toLowerCase() === expected.toLowerCase() : value === expected)

/** What the provider calls the token standard of a chain. */
export const providerStandard = (chainId: string): 'erc20' | 'spl' =>
  chainId === ETHEREUM_CHAIN_ID ? 'erc20' : 'spl'

export const catalogTokenMatches = (
  token: TokenDeployment | undefined,
  expected: {
    readonly deploymentId: string
    readonly chainId: string
    readonly address: string
    readonly standard: string
    readonly decimals: number
  },
): boolean =>
  token?.deploymentId === expected.deploymentId &&
  token.chainId === expected.chainId &&
  token.address !== null &&
  (expected.chainId === ETHEREUM_CHAIN_ID
    ? token.address.toLowerCase() === expected.address.toLowerCase()
    : token.address === expected.address) &&
  token.standard === expected.standard &&
  token.decimals === expected.decimals &&
  token.status === 'active'
