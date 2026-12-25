// Reads what a build needs from the source chain: the code of the contracts, or a
// blockhash and the lookup tables.

import { ETHEREUM_CHAIN_ID, ETHEREUM_FORWARDER } from '../bridge/request'
import type {
  BridgeCapability,
  BridgeRequestOptions,
} from '../bridge/types'
import type { RpcEndpointConfig } from '../config'
import {
  ErpcAbortedError,
  ErpcConfigError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  ErpcTimeoutError,
  ErpcTransportError,
} from '../errors'
import { createErpcEthereumClient } from '../ethereum'
import { base58Encode, HEX_BYTES, UINT64_MAX } from '../shared/encoding'
import { isRecord } from '../shared/values'
import { createErpcSolanaClient } from '../solana'
import { canonicalSolanaAddress, normalizeEvmAddress } from './address'
import { hexToBytes, keccakHex, parseJsonObject, sha256Hex } from './encoding'
import { Refusal, stepError } from './refusal'
import type { LocalLookupTable } from './solana_message'
import { readSourceResponseText, SourceResponseInvalidError } from './source_swap'
import { decodeBase64 } from './source_swap_check'
import {
  readAccountStarts,
  readChainlinkPrice,
  readPythPrice,
  readWallet,
  swapReadAddresses,
  type WalletBefore,
} from './swap_bounds'
import {
  ETHEREUM_EURO_PRICE_FEED,
  MAX_LOOKUP_TABLE_ADDRESSES,
  MAX_LOOKUP_TABLES,
  SOLANA_ACCOUNT_READ_BYTES,
  SOLANA_ADDRESS_LOOKUP_TABLE_OWNER,
  SOLANA_MAINNET_GENESIS_HASH,
  SOLANA_MAYAN_LOOKUP_TABLE,
  type MayanSwiftV2LocalRuntimeConfig,
  type MayanSwiftV2LocalSourceRpcEvidence,
  type MayanSwiftV2SourceSwapPlan,
} from './types'

interface SourceRpcResult {
  readonly evidence: MayanSwiftV2LocalSourceRpcEvidence
  readonly lookupTables: readonly LocalLookupTable[]
  readonly recentBlockhash: string | null
  /** US dollars for one EURC, with eight decimals, when the build has to compare with it. */
  readonly price?: bigint | undefined
  /** What the wallet holds before a swap on Solana. */
  readonly wallet?: WalletBefore | undefined
}

const sourceRpcError = (
  runtime: MayanSwiftV2LocalRuntimeConfig,
  error: unknown,
): never => {
  if (error instanceof Error && error.name === 'BridgeError') throw error
  if (error instanceof Refusal) throw stepError(error, 'BRIDGE_LOCAL_BUILD_INVALID')
  if (error instanceof ErpcInvalidResponseError || error instanceof ErpcJsonRpcError) {
    return runtime.fail('BRIDGE_SOURCE_RPC_INVALID_RESPONSE')
  }
  if (error instanceof ErpcAbortedError) return runtime.fail('BRIDGE_ABORTED')
  if (error instanceof ErpcTimeoutError) return runtime.fail('BRIDGE_TIMEOUT')
  if (error instanceof ErpcHttpError || error instanceof ErpcTransportError) {
    return runtime.fail('BRIDGE_SOURCE_RPC_TRANSPORT')
  }
  if (error instanceof ErpcConfigError) return runtime.fail('BRIDGE_LOCAL_BUILD_INVALID')
  return runtime.fail('BRIDGE_SOURCE_RPC_INVALID_RESPONSE')
}

/**
 * The settings of a client that reads the source chain at the caller's own endpoint. Its
 * `fetch` limits the size of an answer, and sends every call with the id 1.
 */
const sourceRpcSettings = (
  endpoint: RpcEndpointConfig | null | undefined,
  runtime: MayanSwiftV2LocalRuntimeConfig,
) => {
  if (endpoint === undefined || endpoint === null) return runtime.fail('BRIDGE_LOCAL_RPC_REQUIRED')
  if (!isRecord(endpoint)) return runtime.fail('BRIDGE_LOCAL_BUILD_INVALID')
  const rpcFetch: typeof globalThis.fetch = async (input, init) => {
    const requestBody = init?.body
    if (typeof requestBody !== 'string') return runtime.fetch(input, init)
    let request: Record<string, unknown>
    try {
      const parsed = JSON.parse(requestBody) as unknown
      if (!isRecord(parsed)) return runtime.fetch(input, init)
      request = parsed
    } catch {
      return runtime.fetch(input, init)
    }
    const requestId = request.id
    request.id = 1
    const response = await runtime.fetch(input, { ...init, body: JSON.stringify(request) })
    let responseBody: string
    try {
      const signal = init?.signal ?? new AbortController().signal
      responseBody = await readSourceResponseText(response, signal)
    } catch (error) {
      if (error instanceof SourceResponseInvalidError) {
        return new Response('null', {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        })
      }
      throw error
    }
    if (!response.ok) {
      return new Response(responseBody, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }
    let parsed: Record<string, unknown>
    try {
      parsed = parseJsonObject(responseBody)
    } catch {
      return new Response('null', {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }
    if (parsed.jsonrpc !== '2.0' || parsed.id !== 1 || (parsed.error ?? null) !== null) {
      return new Response('null', {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    }
    parsed.id = requestId
    responseBody = JSON.stringify(parsed)
    return new Response(responseBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
  return { endpoint, fetch: rpcFetch, timeoutMs: runtime.timeoutMs }
}

const parseRpcAccount = (account: unknown): { readonly data: Uint8Array; readonly owner: string } => {
  if (!isRecord(account)) throw new Error('account')
  if (
    !Array.isArray(account.data) ||
    account.data.length !== 2 ||
    typeof account.data[0] !== 'string' ||
    account.data[1] !== 'base64' ||
    typeof account.owner !== 'string' ||
    account.executable !== false
  ) throw new Error('account')
  const data = decodeBase64(account.data[0], 16_384)
  return { data, owner: canonicalSolanaAddress(account.owner) }
}

const decodeLookupTable = (
  address: string,
  account: { readonly data: Uint8Array; readonly owner: string },
  accountContextSlot: number,
): LocalLookupTable => {
  if (
    account.owner !== SOLANA_ADDRESS_LOOKUP_TABLE_OWNER ||
    account.data.length < 56 ||
    (account.data.length - 56) % 32 !== 0
  ) throw new Error('ALT')
  const view = new DataView(account.data.buffer, account.data.byteOffset, account.data.byteLength)
  if (view.getUint32(0, true) !== 1) throw new Error('ALT')
  const deactivationSlot = view.getBigUint64(4, true)
  if (deactivationSlot !== UINT64_MAX) throw new Error('ALT')
  const lastExtendedSlot = view.getBigUint64(12, true)
  if (lastExtendedSlot > BigInt(accountContextSlot)) throw new Error('ALT')
  const lastExtendedStartIndex = account.data[20]
  const authorityOption = account.data[21]
  if (lastExtendedStartIndex === undefined || authorityOption === undefined || (authorityOption !== 0 && authorityOption !== 1)) throw new Error('ALT')
  for (let index = 54; index < 56; index += 1) {
    if (account.data[index] !== 0) throw new Error('ALT')
  }
  if (authorityOption === 0) {
    for (let index = 22; index < 54; index += 1) {
      if (account.data[index] !== 0) throw new Error('ALT')
    }
  }
  const addresses: string[] = []
  for (let offset = 56; offset < account.data.length; offset += 32) addresses.push(base58Encode(account.data.slice(offset, offset + 32)))
  if (addresses.length > MAX_LOOKUP_TABLE_ADDRESSES || lastExtendedStartIndex > addresses.length) throw new Error('ALT')
  const activeCount = lastExtendedSlot === BigInt(accountContextSlot)
    ? lastExtendedStartIndex
    : addresses.length
  return { address, addresses: addresses.slice(0, activeCount) }
}

/** The values of `getMultipleAccounts`, one for each address, and the slot they are from. */
const accountValues = (
  result: unknown,
  addresses: readonly string[],
  minimumSlot: number,
): { readonly slot: number; readonly values: readonly unknown[] } => {
  if (!isRecord(result) || !isRecord(result.context) || !Array.isArray(result.value)) throw new Error('accounts')
  const { slot } = result.context
  if (
    typeof slot !== 'number' ||
    !Number.isSafeInteger(slot) ||
    slot < minimumSlot ||
    result.value.length !== addresses.length
  ) throw new Error('accounts')
  return { slot, values: result.value }
}

export const fetchSourceRpc = async (
  route: BridgeCapability,
  plan: MayanSwiftV2SourceSwapPlan,
  amountIn: bigint,
  withPrice: boolean,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  options: BridgeRequestOptions | undefined,
): Promise<SourceRpcResult> => {
  const rpcOptions = options?.signal === undefined ? undefined : { signal: options.signal }
  try {
    if (route.sourceChainId === ETHEREUM_CHAIN_ID) {
      const { endpoint, ...settings } = sourceRpcSettings(runtime.localBuild?.ethereumRpc, runtime)
      const { rpc } = createErpcEthereumClient({ ...settings, ethereumRpc: endpoint })
      const rpcChainId = await rpc.eth_chainId().send(rpcOptions)
      if (rpcChainId.toLowerCase() !== '0x1') throw new Error('chain')
      const codeAddresses = [ETHEREUM_FORWARDER, route.swiftContract]
      if (plan.sourceSwap.kind === 'evm-router') codeAddresses.push(plan.sourceSwap.routerAddress)
      const code: { address: string; keccak256: string }[] = []
      for (const address of codeAddresses) {
        const bytecode = await rpc.eth_getCode(address as `0x${string}`, 'latest').send(rpcOptions)
        if (typeof bytecode !== 'string' || !HEX_BYTES.test(bytecode) || bytecode === '0x') throw new Error('code')
        code.push({ address: normalizeEvmAddress(address), keccak256: `0x${keccakHex(hexToBytes(bytecode))}` })
      }
      const price = withPrice && plan.sourceSwap.kind === 'evm-router'
        ? readChainlinkPrice(await rpc.eth_call({ to: ETHEREUM_EURO_PRICE_FEED, data: '0xfeaf968c' }, 'latest').send(rpcOptions))
        : undefined
      return {
        price,
        evidence: { kind: 'evm', rpcChainId: '0x1', code },
        lookupTables: [],
        recentBlockhash: null,
      }
    }
    const { endpoint, ...settings } = sourceRpcSettings(runtime.localBuild?.solanaRpc, runtime)
    const { rpc } = createErpcSolanaClient({ ...settings, solanaRpc: endpoint })
    const genesisHash = await rpc.getGenesisHash().send(rpcOptions)
    if (genesisHash !== SOLANA_MAINNET_GENESIS_HASH) throw new Error('genesis')
    const blockhashResult: unknown = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(rpcOptions)
    if (!isRecord(blockhashResult)) throw new Error('blockhash')
    const blockhashContext = blockhashResult.context
    const blockhashValue = blockhashResult.value
    if (!isRecord(blockhashContext) || !isRecord(blockhashValue)) throw new Error('blockhash')
    const blockhashSlot = blockhashContext.slot
    const recentBlockhash = blockhashValue.blockhash
    const lastValidBlockHeight = blockhashValue.lastValidBlockHeight
    if (
      typeof blockhashSlot !== 'number' ||
      !Number.isSafeInteger(blockhashSlot) ||
      blockhashSlot < 0 ||
      typeof recentBlockhash !== 'string' ||
      typeof lastValidBlockHeight !== 'number' ||
      !Number.isSafeInteger(lastValidBlockHeight) ||
      lastValidBlockHeight < 0 ||
      !canonicalSolanaAddress(recentBlockhash)
    ) throw new Error('blockhash')
    const providerAlts = plan.sourceSwap.kind === 'solana-jupiter-v6' ? plan.sourceSwap.addressLookupTableAddresses : []
    const altAddresses = [...new Set([SOLANA_MAYAN_LOOKUP_TABLE, ...providerAlts])]
    if (altAddresses.length > MAX_LOOKUP_TABLES) throw new Error('ALT')
    const accountsResult: unknown = await rpc.getMultipleAccounts(
      altAddresses,
      { encoding: 'base64', commitment: 'confirmed', minContextSlot: blockhashSlot },
    ).send(rpcOptions)
    const { slot: accountSlot, values: tableAccounts } = accountValues(accountsResult, altAddresses, blockhashSlot)
    const lookupTables = altAddresses.map((address, index) => decodeLookupTable(address, parseRpcAccount(tableAccounts[index]), accountSlot))
    let price: bigint | undefined
    let wallet: WalletBefore | undefined
    const swap = plan.sourceSwap.kind === 'solana-jupiter-v6' ? plan.sourceSwap.instructions.at(-1) : undefined
    if (swap !== undefined) {
      const addresses = swapReadAddresses(route, plan.swapperAddress, swap)
      const swapResult: unknown = await rpc.getMultipleAccounts(
        addresses,
        {
          encoding: 'base64',
          commitment: 'confirmed',
          dataSlice: { offset: 0, length: SOLANA_ACCOUNT_READ_BYTES },
          minContextSlot: blockhashSlot,
        },
      ).send(rpcOptions)
      const accounts = readAccountStarts(addresses, accountValues(swapResult, addresses, blockhashSlot).values)
      wallet = readWallet(route, plan.swapperAddress, amountIn, accounts)
      if (withPrice) price = readPythPrice(accounts)
    }
    return {
      price,
      wallet,
      evidence: {
        kind: 'solana',
        genesisHash,
        blockhashContextSlot: String(blockhashSlot),
        accountContextSlot: String(accountSlot),
        recentBlockhash,
        lastValidBlockHeight: String(lastValidBlockHeight),
        lookupTables: lookupTables.map((table) => ({ address: table.address, dataSha256: sha256Hex(parseRpcAccount(tableAccounts[altAddresses.indexOf(table.address)]).data) })),
      },
      lookupTables,
      recentBlockhash,
    }
  } catch (error) {
    return sourceRpcError(runtime, error)
  }
}
