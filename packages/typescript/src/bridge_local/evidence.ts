// Reads what a build needs from the source chain: the code of the contracts, or a
// blockhash and the lookup tables.

import type { BridgeErrorCode } from '../bridge/errors'
import type { BridgeRequestOptions, MayanSwiftV2BridgeConfig } from '../bridge/types'
import { createErpcClient, type ErpcClient } from '../client'
import {
  ErpcAbortedError,
  ErpcConfigError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  ErpcTimeoutError,
  ErpcTransportError,
} from '../errors'
import { base58Encode, canonicalSolanaAddress, normalizeEvmAddress } from './address'
import { hexToBytes, keccakHex, parseJsonObject, sha256Hex } from './encoding'
import type { LocalLookupTable } from './solana_message'
import { readSourceResponseText, SourceResponseInvalidError } from './source_swap'
import { base64Decode } from './source_swap_check'
import {
  ETHEREUM_CHAIN_ID,
  ETHEREUM_FORWARDER,
  HEX_BYTES,
  MAX_LOOKUP_TABLE_ADDRESSES,
  MAX_LOOKUP_TABLES,
  SOLANA_ADDRESS_LOOKUP_TABLE_OWNER,
  SOLANA_MAINNET_GENESIS_HASH,
  SOLANA_MAYAN_LOOKUP_TABLE,
  UINT64_MAX,
  type LocalCapability,
  type MayanSwiftV2LocalRuntimeConfig,
  type MayanSwiftV2LocalSourceRpcEvidence,
  type MayanSwiftV2SourceSwapPlan,
} from './types'

interface SourceRpcResult {
  readonly erpc: ErpcClient
  readonly evidence: MayanSwiftV2LocalSourceRpcEvidence
  readonly lookupTables: readonly LocalLookupTable[]
  readonly recentBlockhash: string | null
}

const sourceRpcError = (
  runtime: MayanSwiftV2LocalRuntimeConfig,
  error: unknown,
): never => {
  if (error instanceof Error && error.name === 'BridgeError') throw error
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

const directRpc = (
  endpoint: NonNullable<MayanSwiftV2BridgeConfig['localBuild']>['ethereumRpc'] | NonNullable<MayanSwiftV2BridgeConfig['localBuild']>['solanaRpc'] | undefined,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  code: BridgeErrorCode,
  chain: 'ethereum' | 'solana',
): ErpcClient => {
  if (endpoint === undefined || endpoint === null) runtime.fail(code)
  if (endpoint === null || typeof endpoint !== 'object' || Array.isArray(endpoint)) runtime.fail('BRIDGE_LOCAL_BUILD_INVALID')
  const rpcFetch: typeof globalThis.fetch = async (input, init) => {
    const requestBody = init?.body
    if (typeof requestBody !== 'string') return runtime.fetch(input, init)
    let request: Record<string, unknown>
    try {
      const parsed = JSON.parse(requestBody) as unknown
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return runtime.fetch(input, init)
      request = parsed as Record<string, unknown>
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
    if (
      parsed.jsonrpc !== '2.0' ||
      typeof parsed.id !== 'number' ||
      !Number.isSafeInteger(parsed.id) ||
      parsed.id !== 1
    ) {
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
  return createErpcClient({
    ...(chain === 'ethereum' ? { ethereumRpc: endpoint } : { solanaRpc: endpoint }),
    fetch: rpcFetch,
    timeoutMs: runtime.timeoutMs,
  })
}

const parseRpcAccount = (value: unknown): { readonly data: Uint8Array; readonly owner: string } => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('account')
  const account = value as Record<string, unknown>
  if (
    !Array.isArray(account.data) ||
    account.data.length !== 2 ||
    typeof account.data[0] !== 'string' ||
    account.data[1] !== 'base64' ||
    typeof account.owner !== 'string' ||
    account.executable !== false
  ) throw new Error('account')
  const data = base64Decode(account.data[0], 16_384)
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

export const fetchSourceRpc = async (
  route: LocalCapability,
  plan: MayanSwiftV2SourceSwapPlan,
  runtime: MayanSwiftV2LocalRuntimeConfig,
  options: BridgeRequestOptions | undefined,
): Promise<SourceRpcResult> => {
  const endpoint = route.sourceChainId === ETHEREUM_CHAIN_ID
    ? runtime.localBuild?.ethereumRpc
    : runtime.localBuild?.solanaRpc
  let erpc: ErpcClient
  try {
    erpc = directRpc(endpoint, runtime, 'BRIDGE_LOCAL_RPC_REQUIRED', route.sourceChainId === ETHEREUM_CHAIN_ID ? 'ethereum' : 'solana')
  } catch (error) {
    return sourceRpcError(runtime, error)
  }
  const rpcOptions = options?.signal === undefined ? undefined : { signal: options.signal }
  try {
    if (route.sourceChainId === ETHEREUM_CHAIN_ID) {
      const rpcChainId = await erpc.ethereum.rpc.eth_chainId().send(rpcOptions)
      if (rpcChainId.toLowerCase() !== '0x1') throw new Error('chain')
      const codeAddresses = [ETHEREUM_FORWARDER, route.swiftContract]
      if (plan.sourceSwap.kind === 'evm-router') codeAddresses.push(plan.sourceSwap.routerAddress)
      const code: { address: string; keccak256: string }[] = []
      for (const address of codeAddresses) {
        const bytecode = await erpc.ethereum.rpc.eth_getCode(address as `0x${string}`, 'latest').send(rpcOptions)
        if (typeof bytecode !== 'string' || !HEX_BYTES.test(bytecode) || bytecode === '0x') throw new Error('code')
        code.push({ address: normalizeEvmAddress(address), keccak256: `0x${keccakHex(hexToBytes(bytecode))}` })
      }
      return {
        erpc,
        evidence: { kind: 'evm', rpcChainId: '0x1', code },
        lookupTables: [],
        recentBlockhash: null,
      }
    }
    const genesisHash = await erpc.solana.rpc.getGenesisHash().send(rpcOptions)
    if (genesisHash !== SOLANA_MAINNET_GENESIS_HASH) throw new Error('genesis')
    const blockhashResult = await erpc.solana.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(rpcOptions)
    if (blockhashResult === null || typeof blockhashResult !== 'object' || Array.isArray(blockhashResult)) throw new Error('blockhash')
    const blockhashWrapper = blockhashResult as unknown as Record<string, unknown>
    const blockhashContext = blockhashWrapper.context
    const blockhashValue = blockhashWrapper.value
    if (blockhashContext === null || typeof blockhashContext !== 'object' || Array.isArray(blockhashContext) || blockhashValue === null || typeof blockhashValue !== 'object' || Array.isArray(blockhashValue)) throw new Error('blockhash')
    const blockhashSlot = (blockhashContext as Record<string, unknown>).slot
    const recentBlockhash = (blockhashValue as Record<string, unknown>).blockhash
    const lastValidBlockHeight = (blockhashValue as Record<string, unknown>).lastValidBlockHeight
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
    const accountsResult = await erpc.solana.rpc.getMultipleAccounts(
      altAddresses,
      { encoding: 'base64', commitment: 'confirmed', minContextSlot: blockhashSlot },
    ).send(rpcOptions)
    if (accountsResult === null || typeof accountsResult !== 'object' || Array.isArray(accountsResult)) throw new Error('accounts')
    const accountsWrapper = accountsResult as unknown as Record<string, unknown>
    const accountContext = accountsWrapper.context
    const accountValues = accountsWrapper.value
    if (accountContext === null || typeof accountContext !== 'object' || Array.isArray(accountContext) || !Array.isArray(accountValues)) throw new Error('accounts')
    const accountSlot = (accountContext as Record<string, unknown>).slot
    if (
      typeof accountSlot !== 'number' ||
      !Number.isSafeInteger(accountSlot) ||
      accountSlot < 0 ||
      typeof blockhashSlot !== 'number' ||
      accountSlot < blockhashSlot ||
      accountValues.length !== altAddresses.length
    ) throw new Error('accounts')
    const lookupTables = altAddresses.map((address, index) => decodeLookupTable(address, parseRpcAccount(accountValues[index]), accountSlot))
    return {
      erpc,
      evidence: {
        kind: 'solana',
        genesisHash,
        blockhashContextSlot: String(blockhashSlot),
        accountContextSlot: String(accountSlot),
        recentBlockhash,
        lastValidBlockHeight: String(lastValidBlockHeight),
        lookupTables: lookupTables.map((table) => ({ address: table.address, dataSha256: sha256Hex(parseRpcAccount(accountValues[altAddresses.indexOf(table.address)]).data) })),
      },
      lookupTables,
      recentBlockhash,
    }
  } catch (error) {
    erpc.close()
    return sourceRpcError(runtime, error)
  }
}
