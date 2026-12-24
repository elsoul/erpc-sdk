import { createServer } from 'node:http'
import { inspect } from 'node:util'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  AVALANCHE_AVAX_METHODS,
  AVALANCHE_INDEX_METHODS,
  AVALANCHE_INFO_METHODS,
  AVALANCHE_P_CHAIN_METHODS,
  AVALANCHE_PROPOSER_VM_METHODS,
  AVALANCHE_X_CHAIN_METHODS,
  createErpcClient,
  createTypedErpcClient,
  createErpcCloudClient,
  ErpcBatchPolicyError,
  ErpcConfigError,
  ErpcHttpError,
  ErpcInvalidResponseError,
  ErpcJsonRpcError,
  ErpcNotConfiguredError,
  ErpcTransportError,
  ETHEREUM_RPC_METHODS,
  ETHEREUM_SUBSCRIPTION_METHODS,
  SOLANA_ANALYTICS_METHODS,
  SOLANA_DAS_METHODS,
  SOLANA_ENHANCED_SUBSCRIPTION_METHODS,
  SOLANA_HISTORY_METHODS,
  SOLANA_LEADER_METHODS,
  SOLANA_RPC_METHODS,
  type AvalancheContainer,
  type AvalanchePChainResults,
  type AvalancheTransaction,
  type AvalancheValidator,
  type BitcoinJsonValue,
  type EthereumBlock,
  type EthereumLog,
  type ExactIntegers,
  type ExactJsonValue,
  type ExactResult,
  type Hex,
  type JsonValue,
  type ErpcClient,
  type PendingRpcRequest,
  type RpcMethodSpec,
  type RpcNamespace,
  type SolanaRpcResults,
  type TypedErpcClient,
} from '../src'
import { WebSocketJsonRpcTransport } from '../src/transport/websocket'

const rpcFetch = (
  requests: Array<{ readonly body: unknown; readonly url: string }>,
): typeof globalThis.fetch =>
  async (input, init) => {
    const url = String(input)
    const body = JSON.parse(String(init?.body)) as
      | Record<string, unknown>[]
      | Record<string, unknown>
    requests.push({ url, body })

    const respond = (request: Record<string, unknown>) => ({
      jsonrpc: '2.0',
      id: request.id,
      result:
        request.method === 'getSlot'
          ? 123
          : request.method === 'getHealth'
            ? 'ok'
            : request.method === 'eth_chainId'
              ? url.includes('ava-rpc')
                ? '0xa86a'
                : '0x1'
              : request.params ?? null,
    })
    const response = Array.isArray(body)
      ? [...body].reverse().map(respond)
      : respond(body)
    return new Response(JSON.stringify(response), {
      headers: { 'content-type': 'application/json' },
    })
  }

const capturedCalls = (
  requests: readonly { readonly body: unknown; readonly url: string }[],
): readonly { readonly method: string; readonly params?: unknown }[] =>
  requests.map(({ body }) => {
    const request = body as {
      readonly method: string
      readonly params?: unknown
    }
    return { method: request.method, params: request.params }
  })

describe('ERPC client', () => {
  it('sends block range configs and preserves the order of known-account reads', async () => {
    const calls: { method: string; params: unknown }[] = []
    const account = { lamports: 42, data: ['', 'base64'] }
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: async (_input, init) => {
        const { method, params, id } = JSON.parse(String(init?.body))
        calls.push({ method, params })
        const result = method === 'getMultipleAccounts'
          ? { context: { slot: 120 }, value: [null, account] }
          : [100, 103]
        return Response.json({ jsonrpc: '2.0', id, result })
      },
    })
    const config = { commitment: 'confirmed', minContextSlot: 120 } as const
    try {
      await client.solana.rpc.getBlocks(100, config).send()
      await client.solana.rpc.getBlocks(100, 110, config).send()
      await client.solana.rpc.getBlocksWithLimit(100, 2, config).send()
      const addresses = ['missing', 'present']
      const result = await client.solana.rpc.getMultipleAccounts(addresses, config).send()
      expect(result.value.map(entry => entry?.lamports ?? null)).toEqual([null, 42])
      expect(calls).toEqual([
        { method: 'getBlocks', params: [100, config] },
        { method: 'getBlocks', params: [100, 110, config] },
        { method: 'getBlocksWithLimit', params: [100, 2, config] },
        { method: 'getMultipleAccounts', params: [addresses, config] },
      ])
    } finally {
      client.close()
    }
  })

  it('routes Solana, Ethereum, and Avalanche calls from one client', async () => {
    const requests: Array<{ readonly body: unknown; readonly url: string }> = []
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch(requests),
    })

    await expect(client.solana.rpc.getSlot().send()).resolves.toBe(123)
    await expect(
      client.solana.das.getAsset({ id: 'asset-id' }).send(),
    ).resolves.toEqual({ id: 'asset-id' })
    await expect(client.ethereum.rpc.eth_chainId().send()).resolves.toBe('0x1')
    await expect(client.avalanche.rpc.eth_chainId().send()).resolves.toBe(
      '0xa86a',
    )

    expect(requests).toHaveLength(4)
    expect(requests[0]?.url).toBe(
      'https://edge.erpc.global/?api-key=test-secret',
    )
    expect(requests[1]?.body).toMatchObject({
      method: 'getAsset',
      params: { id: 'asset-id' },
    })
    expect(requests[2]?.url).toBe(
      'https://edge.erpc.global/eth?api-key=test-secret',
    )
    expect(requests[3]?.url).toBe(
      'https://ava-rpc.erpc.global/ava/ext/bc/C/rpc?api-key=test-secret',
    )
    expect(client.solana.rpc.endpoint).not.toContain('test-secret')
    expect(client.ethereum.rpc.endpoint).not.toContain('test-secret')
    expect(client.avalanche.rpc.endpoint).not.toContain('test-secret')
  })

  it('forwards every getTransaction and getBlock option with integer v1 opt-in', async () => {
    const requests: Array<{ readonly body: unknown; readonly url: string }> = []
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch(requests),
    })
    const transactionOptions = {
      commitment: 'finalized',
      encoding: 'jsonParsed',
      maxSupportedTransactionVersion: 1,
    }
    const blockOptions = {
      commitment: 'confirmed',
      encoding: 'jsonParsed',
      maxSupportedTransactionVersion: 1,
      rewards: true,
      transactionDetails: 'full',
    }

    await client.solana.rpc
      .getTransaction('signature-v1', transactionOptions)
      .send()
    await client.solana.rpc.getBlock(1035, blockOptions).send()

    expect(capturedCalls(requests)).toEqual([
      {
        method: 'getTransaction',
        params: ['signature-v1', transactionOptions],
      },
      {
        method: 'getBlock',
        params: [1035, blockOptions],
      },
    ])
    expect(transactionOptions.maxSupportedTransactionVersion).toBe(1)
    expect(typeof transactionOptions.maxSupportedTransactionVersion).toBe(
      'number',
    )
    expect(blockOptions.maxSupportedTransactionVersion).toBe(1)
    expect(typeof blockOptions.maxSupportedTransactionVersion).toBe('number')
  })

  it('preserves explicit zero and omitted transaction-version options', async () => {
    const requests: Array<{ readonly body: unknown; readonly url: string }> = []
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch(requests),
    })

    await client.solana.rpc
      .getTransaction('signature-v0', { maxSupportedTransactionVersion: 0 })
      .send()
    await client.solana.rpc.getTransaction('signature-legacy').send()
    await client.solana.rpc
      .getBlock(1034, { maxSupportedTransactionVersion: 0 })
      .send()
    await client.solana.rpc.getBlock(1033).send()

    expect(capturedCalls(requests)).toEqual([
      {
        method: 'getTransaction',
        params: ['signature-v0', { maxSupportedTransactionVersion: 0 }],
      },
      { method: 'getTransaction', params: ['signature-legacy'] },
      {
        method: 'getBlock',
        params: [1034, { maxSupportedTransactionVersion: 0 }],
      },
      { method: 'getBlock', params: [1033] },
    ])
  })

  it('preserves complete v1 responses and absent legacy/v0 transaction config', async () => {
    const version1Transaction = {
      slot: 1035,
      transaction: {
        signatures: ['signature-v1'],
        message: {
          accountKeys: ['payer', 'program'],
          header: {
            numReadonlySignedAccounts: 0,
            numReadonlyUnsignedAccounts: 1,
            numRequiredSignatures: 1,
          },
          instructions: [{ accounts: [1], data: 'AQI=', programIdIndex: 1 }],
          recentBlockhash: 'blockhash-v1',
          transactionConfig: {
            computeUnitLimit: 30000,
            loadedAccountsDataSizeLimit: 200000,
            heapSize: null,
            priorityFee: null,
          },
          unrelatedMessageField: { keep: true },
        },
        unrelatedTransactionField: 'preserved',
      },
      meta: { err: null, fee: 5000, unrelatedMetaField: ['preserved'] },
      version: 1,
      blockTime: null,
      unrelatedRootField: { keep: true },
    }
    const legacyTransaction = {
      transaction: {
        message: {
          accountKeys: ['legacy-payer'],
          instructions: [],
          recentBlockhash: 'blockhash-legacy',
        },
        signatures: ['signature-legacy'],
      },
      meta: null,
      version: 'legacy',
    }
    const v0Transaction = {
      transaction: {
        message: {
          accountKeys: ['v0-payer'],
          addressTableLookups: [],
          instructions: [],
          recentBlockhash: 'blockhash-v0',
        },
        signatures: ['signature-v0'],
      },
      meta: null,
      version: 0,
    }
    const version1BlockTransaction = {
      ...version1Transaction,
      transaction: {
        ...version1Transaction.transaction,
        message: {
          ...version1Transaction.transaction.message,
          transactionConfig: {
            ...version1Transaction.transaction.message.transactionConfig,
            priorityFee: 5000,
          },
        },
      },
    }
    const block = {
      blockhash: 'blockhash-v1',
      previousBlockhash: 'blockhash-parent',
      parentSlot: 1034,
      transactions: [
        version1BlockTransaction,
        legacyTransaction,
        v0Transaction,
      ],
      rewards: [],
      unrelatedBlockField: 'preserved',
    }
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as {
          readonly id: number
          readonly method: string
        }
        const result =
          request.method === 'getBlock' ? block : version1Transaction
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: request.id, result }),
          { headers: { 'content-type': 'application/json' } },
        )
      },
    })

    const transaction = await client.solana.rpc
      .getTransaction('signature-v1', { maxSupportedTransactionVersion: 1 })
      .send()
    const confirmedBlock = await client.solana.rpc
      .getBlock(1035, { maxSupportedTransactionVersion: 1 })
      .send()

    expect(transaction).toEqual(version1Transaction)
    expect(confirmedBlock).toEqual(block)
    expect(version1Transaction.transaction.message.transactionConfig).toEqual({
      computeUnitLimit: 30000,
      loadedAccountsDataSizeLimit: 200000,
      heapSize: null,
      priorityFee: null,
    })
    expect(
      version1BlockTransaction.transaction.message.transactionConfig.priorityFee,
    ).toBe(5000)
    expect(legacyTransaction.transaction.message).not.toHaveProperty(
      'transactionConfig',
    )
    expect(v0Transaction.transaction.message).not.toHaveProperty(
      'transactionConfig',
    )
  })

  it('forwards one identical 4096-byte base64 fixture to send and simulate', async () => {
    const requests: Array<{ readonly body: unknown; readonly url: string }> = []
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch(requests),
    })
    // Synthetic opaque fixture: it is an invalid signed transaction and only
    // proves that the SDK forwards the exact bytes and encoding option.
    const invalidSignedTransactionFixture = 'A'.repeat(5462) + '=='
    expect(invalidSignedTransactionFixture).toBe(
      Buffer.alloc(4096).toString('base64'),
    )
    expect(Buffer.from(invalidSignedTransactionFixture, 'base64')).toHaveLength(
      4096,
    )
    const options = { encoding: 'base64' }

    await client.solana.rpc
      .sendTransaction(invalidSignedTransactionFixture, options)
      .send()
    await client.solana.rpc
      .simulateTransaction(invalidSignedTransactionFixture, options)
      .send()

    expect(requests).toHaveLength(2)
    expect(capturedCalls(requests)).toEqual([
      {
        method: 'sendTransaction',
        params: [invalidSignedTransactionFixture, options],
      },
      {
        method: 'simulateTransaction',
        params: [invalidSignedTransactionFixture, options],
      },
    ])
  })

  it('surfaces one -32015 error with data without retry or fallback', async () => {
    let requestCount = 0
    const errorData = {
      maxSupportedTransactionVersion: 0,
      transactionVersion: 1,
      detail: 'decoder capability is too old',
    }
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: async (_input, init) => {
        requestCount += 1
        const request = JSON.parse(String(init?.body)) as {
          readonly id: number
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            error: {
              code: -32015,
              message: 'Transaction version is not supported',
              data: errorData,
            },
          }),
        )
      },
    })

    const error = await client.solana.rpc
      .getTransaction('signature-v1', { maxSupportedTransactionVersion: 0 })
      .send()
      .catch((value: unknown) => value)

    expect(error).toBeInstanceOf(ErpcJsonRpcError)
    expect(error).toMatchObject({ rpcCode: -32015, data: errorData })
    expect(requestCount).toBe(1)
  })

  it('routes Avalanche native and index namespaces with wire-compatible names', async () => {
    const requests: Array<{ readonly body: unknown; readonly url: string }> = []
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch(requests),
    })

    await client.avalanche.avax
      .getAtomicTxStatus({ txID: 'tx-id' })
      .send()
    await client.avalanche.xChain.request('getHeight').send()
    await client.avalanche.pChain.getCurrentValidators({}).send()
    await client.avalanche.proposerVm.getCurrentEpoch().send()
    await client.avalanche.info.upgrades().send()
    await client.avalanche.index.xChainTransactions
      .getContainerByID({ id: 'tx-id' })
      .send()
    await client.avalanche.pChain.raw('platform.futureMethod', {}).send()
    await client.avalanche.index.xChainTransactions.getIndex({ id: 'tx-id' }).send()
    await client.avalanche.index.xChainTransactions.isAccepted({ id: 'tx-id' }).send()

    expect(requests.map(({ body }) => body)).toEqual([
      expect.objectContaining({
        method: 'avax.getAtomicTxStatus',
        params: { txID: 'tx-id' },
      }),
      expect.objectContaining({ method: 'avm.getHeight' }),
      expect.objectContaining({
        method: 'platform.getCurrentValidators',
        params: {},
      }),
      expect.objectContaining({ method: 'proposervm.getCurrentEpoch' }),
      expect.objectContaining({ method: 'info.upgrades' }),
      expect.objectContaining({
        method: 'index.getContainerByID',
        params: { id: 'tx-id' },
      }),
      expect.objectContaining({ method: 'platform.futureMethod', params: {} }),
      expect.objectContaining({ method: 'index.getIndex', params: { id: 'tx-id' } }),
      expect.objectContaining({ method: 'index.isAccepted', params: { id: 'tx-id' } }),
    ])
    expect(requests[5]?.url).toBe(
      'https://ava-rpc.erpc.global/ava/ext/index/X/tx?api-key=test-secret',
    )
  })

  it('rejects Avalanche native batches before transport', () => {
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch([]),
    })

    expect(() =>
      client.avalanche.xChain.batch([
        { method: 'getHeight' },
      ] as const),
    ).toThrowError(ErpcBatchPolicyError)
  })

  it('exports the complete Avalanche native method catalogs', () => {
    expect([
      ...AVALANCHE_AVAX_METHODS,
      ...AVALANCHE_X_CHAIN_METHODS,
      ...AVALANCHE_P_CHAIN_METHODS,
      ...AVALANCHE_PROPOSER_VM_METHODS,
      ...AVALANCHE_INFO_METHODS,
      ...AVALANCHE_INDEX_METHODS,
    ]).toHaveLength(50)
  })

  it('restores batch results to request order', async () => {
    const requests: Array<{ readonly body: unknown; readonly url: string }> = []
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch(requests),
    })

    const result = await client.solana.rpc
      .batch([
        { method: 'getSlot', params: [] },
        { method: 'getHealth', params: [] },
      ] as const)
      .send()

    expect(result).toEqual([123, 'ok'])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.body).toHaveLength(2)
  })

  it.each([
    {
      name: 'duplicate',
      alter: (responses: readonly Record<string, unknown>[]) => [
        responses[0],
        responses[0],
      ],
      message: 'ERPC returned duplicate batch response id',
    },
    {
      name: 'missing',
      alter: (responses: readonly Record<string, unknown>[]) => [responses[0]],
      message: 'ERPC omitted batch response id',
    },
    {
      name: 'unexpected',
      alter: (responses: readonly Record<string, unknown>[]) => [
        ...responses,
        { jsonrpc: '2.0', id: 'test-secret', result: null },
      ],
      message: 'ERPC returned an unexpected batch response id',
    },
  ])('rejects $name batch response ids', async ({ alter, message }) => {
    let fetchCount = 0
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: async (_input, init) => {
        fetchCount += 1
        const requests = JSON.parse(String(init?.body)) as readonly Record<
          string,
          unknown
        >[]
        const responses = requests.map((request) => ({
          jsonrpc: '2.0',
          id: request.id,
          result: request.method,
        }))
        return new Response(JSON.stringify(alter(responses)))
      },
    })

    const error = await client.solana.rpc
      .batch([
        { method: 'getSlot', params: [] },
        { method: 'getHealth', params: [] },
      ] as const)
      .send()
      .catch((value: unknown) => value)

    expect(error).toBeInstanceOf(ErpcInvalidResponseError)
    expect(error).toMatchObject({ code: 'ERPC_INVALID_RESPONSE' })
    expect(String(error)).toContain(message)
    expect(String(error)).not.toContain('test-secret')
    expect(fetchCount).toBe(1)
  })

  it('returns integers over 2^53 - 1 as bigint from sendExact and leaves send unchanged', async () => {
    const supply = '{"context":{"slot":1},"value":{"total":600000000123456789,"circulating":9007199254740991,"nonCirculating":-9007199254740993,"nonCirculatingAccounts":["600000000123456789"],"ratio":0.25,"large":1e20}}'
    const answer = (text: string): string => {
      const body = JSON.parse(text) as { id: number } | { id: number }[]
      const answers = [body].flat().map(({ id }) => `{"jsonrpc":"2.0","id":${id},"result":${supply}}`)
      return Array.isArray(body) ? `[${answers.join(',')}]` : answers[0]!
    }
    class AnsweringWebSocket extends EventTarget {
      readyState = 0
      constructor() {
        super()
        queueMicrotask(() => {
          this.readyState = 1
          this.dispatchEvent(new Event('open'))
        })
      }
      send(text: string) {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: answer(text) })))
      }
      close() {}
    }
    const client = createErpcClient({
      apiKey: 'test-key',
      fetch: async (_input, init) => new Response(answer(String(init?.body))),
      webSocket: AnsweringWebSocket as unknown as typeof WebSocket,
    })
    const exact = {
      context: { slot: 1 },
      value: {
        total: 600000000123456789n,
        circulating: 9007199254740991,
        nonCirculating: -9007199254740993n,
        nonCirculatingAccounts: ['600000000123456789'],
        ratio: 0.25,
        large: 1e20,
      },
    }
    await expect(client.solana.rpc.getSupply().sendExact()).resolves.toEqual(exact)
    await expect(client.solana.rpc.getSupply().send()).resolves.toEqual(JSON.parse(supply))
    const overWebSocket = client.solana.subscriptions.rpc as unknown as typeof client.solana.rpc
    for (const rpc of [client.solana.rpc, overWebSocket]) {
      const batch = [{ method: 'getSupply', params: [] }] as const
      await expect(rpc.raw('getSupply').sendExact()).resolves.toEqual(exact)
      await expect(rpc.raw('getSupply').send()).resolves.toEqual(JSON.parse(supply))
      await expect(rpc.batch(batch).sendExact()).resolves.toEqual([exact])
      await expect(rpc.batch(batch).send()).resolves.toEqual([JSON.parse(supply)])
    }
    client.close()
  })

  it('names common results in TypedErpcClient and leaves the types of ErpcClient unchanged', () => {
    const client = createErpcClient({ apiKey: 'test-key' })
    const typed = createTypedErpcClient({ apiKey: 'test-key' })
    expectTypeOf(typed).toEqualTypeOf<TypedErpcClient>()
    expectTypeOf(typed).toExtend<ErpcClient>()
    expect(Object.keys(typed)).toEqual(Object.keys(client))
    const supply = typed.solana.rpc.getSupply()
    expectTypeOf(supply.send).returns.resolves.toEqualTypeOf<SolanaRpcResults['getSupply']>()
    expectTypeOf<ExactResult<typeof supply>['value']['total']>().toEqualTypeOf<bigint | number>()
    const block = typed.ethereum.rpc.eth_getBlockByNumber('latest', false)
    expectTypeOf(block.send).returns.resolves.toEqualTypeOf<EthereumBlock | null>()
    expectTypeOf<EthereumBlock['number']>().toEqualTypeOf<Hex | null>()
    expectTypeOf<EthereumBlock['l1BlockNumber']>().toEqualTypeOf<JsonValue>()
    expectTypeOf(typed.avalanche.rpc.eth_getLogs().send).returns.resolves.toEqualTypeOf<readonly EthereumLog[]>()
    const { index, pChain } = typed.avalanche
    const validators = pChain.getCurrentValidators({ nodeIDs: ['NodeID-1'] })
    expectTypeOf(validators.send).returns.resolves.toEqualTypeOf<AvalanchePChainResults['getCurrentValidators']>()
    expectTypeOf<AvalancheValidator['weight']>().toEqualTypeOf<string>()
    expectTypeOf<AvalancheValidator['txID']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<AvalanchePChainResults['getSubnets']['subnets']>().toBeNullable()
    expectTypeOf<AvalancheTransaction['credentials']>().toBeNullable()
    expectTypeOf(index.xChainTransactions.getContainerByID({ id: 'tx-id' }).send).returns.resolves.toEqualTypeOf<AvalancheContainer>()
    expectTypeOf<ExactResult<ReturnType<typeof pChain.getFeeState>>['excess']>().toEqualTypeOf<bigint | number>()

    type Chain = 'avalanche' | 'ethereum' | 'solana'
    expectTypeOf<Pick<TypedErpcClient, Chain>>().toExtend<Record<Chain, Record<string, unknown>>>()

    // Code written against `ErpcClient` compiles as before.
    const { avalanche, ethereum, solana } = client
    expectTypeOf(avalanche.pChain.getHeight().send).returns.resolves.toEqualTypeOf<JsonValue>()
    expectTypeOf(ethereum.rpc.eth_getLogs().send).returns.resolves.toEqualTypeOf<JsonValue>()
    expectTypeOf(solana.rpc.getSlot()).toExtend<PendingRpcRequest<unknown>>()
    let call = solana.rpc.getSupply()
    call = solana.rpc.getEpochInfo()
    expectTypeOf<ExactResult<typeof call>>().toEqualTypeOf<ExactJsonValue>()
    expectTypeOf<ExactIntegers<readonly JsonValue[]>>().toEqualTypeOf<readonly ExactJsonValue[]>()
    expectTypeOf<ExactIntegers<BitcoinJsonValue>>().toEqualTypeOf<BitcoinJsonValue>()
    type Schema = { optional?: RpcMethodSpec<readonly [], string> }
    expectTypeOf<RpcNamespace<Schema>['optional']>().toBeFunction()
  })

  it('returns an empty batch without making a request', async () => {
    let fetchCount = 0
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: async () => {
        fetchCount += 1
        return new Response('[]')
      },
    })

    await expect(client.solana.rpc.batch([]).send()).resolves.toEqual([])
    expect(fetchCount).toBe(0)
  })

  it('rejects batches larger than 256 calls without making a request', async () => {
    let fetchCount = 0
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: async () => {
        fetchCount += 1
        return new Response('[]')
      },
    })
    const calls = Array.from({ length: 257 }, () => ({
      method: 'getSlot' as const,
      params: [] as const,
    }))

    await expect(client.solana.rpc.batch(calls).send()).rejects.toBeInstanceOf(
      ErpcInvalidResponseError,
    )
    expect(fetchCount).toBe(0)
  })

  it('rejects mixed indexed and standard Solana batches locally', () => {
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch([]),
    })

    expect(() =>
      client.solana.rpc.batch([
        { method: 'getProgramAccounts', params: ['program'] },
        { method: 'getSlot', params: [] },
      ] as const),
    ).toThrow(ErpcBatchPolicyError)
  })

  it('rejects leader batches locally', () => {
    const client = createErpcClient({
      apiKey: 'test-secret',
      fetch: rpcFetch([]),
    })

    expect(() =>
      client.solana.leaders.batch([
        { method: 'getLeaderSlots', params: [0] },
      ] as const),
    ).toThrow(ErpcBatchPolicyError)
  })

  it('surfaces JSON-RPC errors without exposing the credential', async () => {
    const client = createErpcClient({
      apiKey: 'never-show-this',
      fetch: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as { readonly id: number }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            error: {
              code: -32601,
              message: 'Method not found for never-show-this',
              data: {
                url: 'https://edge.erpc.global/?api-key=never-show-this',
              },
            },
          }),
        )
      },
    })

    const error = await client.solana.rpc.getSlot().send().catch((value) => value)
    expect(error).toBeInstanceOf(ErpcJsonRpcError)
    expect(String(error)).not.toContain('never-show-this')
    expect(JSON.stringify(error.data)).not.toContain('never-show-this')
  })

  it('does not retain credential-bearing fetch errors as a cause', async () => {
    const client = createErpcClient({
      apiKey: 'never-retain-this',
      fetch: async (input) => {
        throw new Error(`Unable to fetch ${String(input)}`)
      },
    })

    const error = await client.solana.rpc.getSlot().send().catch((value) => value)
    expect(error).toBeInstanceOf(ErpcTransportError)
    expect(error.cause).toBeUndefined()
    expect(String(error)).not.toContain('never-retain-this')
  })

  it('publishes the complete current method catalogs', () => {
    expect(SOLANA_RPC_METHODS).toHaveLength(55)
    expect(SOLANA_DAS_METHODS).toHaveLength(14)
    expect(SOLANA_HISTORY_METHODS).toHaveLength(2)
    expect(SOLANA_LEADER_METHODS).toHaveLength(2)
    expect(SOLANA_ANALYTICS_METHODS).toHaveLength(5)
    expect(SOLANA_ENHANCED_SUBSCRIPTION_METHODS).toHaveLength(4)
    expect(ETHEREUM_RPC_METHODS).toHaveLength(53)
    expect(ETHEREUM_SUBSCRIPTION_METHODS).toHaveLength(2)

    const all = [
      ...SOLANA_RPC_METHODS,
      ...SOLANA_DAS_METHODS,
      ...SOLANA_HISTORY_METHODS,
      ...SOLANA_LEADER_METHODS,
      ...SOLANA_ANALYTICS_METHODS,
    ]
    expect(new Set(all)).toHaveLength(all.length)
  })

  it('supports a keyless direct Solana endpoint with an intact target and scoped headers', async () => {
    const directUrl = 'https://customer.example/customer/path?token=a%2Fb&region=eu'
    let capturedUrl = ''
    let capturedHeaders: Headers | undefined
    let capturedCredentials: RequestCredentials | undefined
    const client = createErpcClient({
      solanaRpc: {
        httpUrl: directUrl,
        headers: {
          Accept: 'text/plain',
          'Content-Type': 'text/plain',
          authorization: 'Bearer direct-secret',
          'x-node-scope': 'solana-only',
        },
      },
      headers: {
        authorization: 'Bearer global-secret',
        'x-global': 'must-not-be-forwarded',
      },
      fetch: async (input, init) => {
        capturedUrl = String(input)
        capturedHeaders = new Headers(init?.headers)
        capturedCredentials = init?.credentials
        const request = JSON.parse(String(init?.body)) as { readonly id: number }
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: 'ok',
        }))
      },
    })

    await expect(client.solana.rpc.getHealth().send()).resolves.toBe('ok')
    expect(capturedUrl).toBe(directUrl)
    expect(capturedHeaders?.get('authorization')).toBe('Bearer direct-secret')
    expect(capturedHeaders?.get('x-node-scope')).toBe('solana-only')
    expect(capturedHeaders?.get('accept')).toBe('application/json')
    expect(capturedHeaders?.get('content-type')).toBe('application/json')
    expect(capturedHeaders?.get('x-global')).toBeNull()
    expect(capturedCredentials).toBe('omit')
    expect(client.solana.rpc.endpoint).toBe('https://customer.example/')
    client.close()
  })

  it('routes the integrated Bitcoin, Arbitrum, and preserved Base facades', async () => {
    const requests: Array<{
      readonly body: { readonly id: number; readonly method: string; readonly params?: unknown }
      readonly headers: Headers
      readonly redirect: RequestRedirect | undefined
      readonly url: string
    }> = []
    const client = createErpcClient({
      apiKey: 'integration-key',
      headers: { authorization: 'Bearer global-secret', 'x-global': 'global' },
      fetch: async (input, init) => {
        const body = JSON.parse(String(init?.body)) as {
          readonly id: number
          readonly method: string
          readonly params?: unknown
        }
        requests.push({
          body,
          headers: new Headers(init?.headers),
          redirect: init?.redirect,
          url: String(input),
        })
        const result = body.method === 'getblockcount'
          ? null
          : body.method === 'eth_chainId'
            ? String(input).includes('arbitrum') ? '0xa4b1' : '0x2105'
            : '0x0'
        const response = body.method === 'getblockcount'
          ? `{"jsonrpc":"2.0","id":${body.id},"result":18446744073709551615}`
          : JSON.stringify({ jsonrpc: '2.0', id: body.id, result })
        return new Response(response, { headers: { 'content-type': 'application/json' } })
      },
    })

    expect(client.bitcoin.rpc.endpoint).toBe('https://edge.erpc.global/')
    expect(client.arbitrum.rpc.endpoint).toBe('https://arbitrum.erpc.global/')
    expect(client.base.rpc.endpoint).toBe('https://base.erpc.global/')

    await expect(client.bitcoin.rpc.getBlockCount().send()).resolves.toBe(
      18_446_744_073_709_551_615n,
    )
    await expect(client.arbitrum.rpc.eth_chainId().send()).resolves.toBe('0xa4b1')
    await expect(client.base.rpc.eth_chainId().send()).resolves.toBe('0x2105')

    expect(requests.map(({ url }) => url)).toEqual([
      'https://edge.erpc.global/bitcoin',
      'https://arbitrum.erpc.global/?api-key=integration-key',
      'https://base.erpc.global/?api-key=integration-key',
    ])
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer integration-key')
    expect(requests[0]?.headers.get('x-global')).toBe('global')
    expect(requests[0]?.url).not.toContain('api-key')
    expect(requests[1]?.redirect).toBe('manual')
    expect(requests[2]?.redirect).toBe('manual')
    client.close()
  })

  it('supports keyless direct Bitcoin and Arbitrum endpoints with scoped headers', async () => {
    const requests: Array<{ readonly headers: Headers; readonly url: string }> = []
    const client = createErpcClient({
      bitcoinRpc: {
        httpUrl: 'https://btc.example/customer/path?region=eu',
        headers: { authorization: 'Bearer btc-secret', 'x-btc': 'btc-only' },
      },
      arbitrumRpc: {
        httpUrl: 'https://arb.example/customer/path?region=us',
        headers: { authorization: 'Bearer arb-secret', 'x-arb': 'arb-only' },
      },
      headers: { authorization: 'Bearer global-secret', 'x-global': 'must-not-forward' },
      fetch: async (input, init) => {
        requests.push({ headers: new Headers(init?.headers), url: String(input) })
        const body = JSON.parse(String(init?.body)) as { readonly id: number }
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: '0xa4b1',
        }))
      },
    })

    await client.bitcoin.rpc.getBestBlockHash().send()
    await client.arbitrum.rpc.eth_chainId().send()
    expect(requests.map(({ url }) => url)).toEqual([
      'https://btc.example/customer/path?region=eu',
      'https://arb.example/customer/path?region=us',
    ])
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer btc-secret')
    expect(requests[0]?.headers.get('x-btc')).toBe('btc-only')
    expect(requests[0]?.headers.get('x-global')).toBeNull()
    expect(requests[1]?.headers.get('authorization')).toBe('Bearer arb-secret')
    expect(requests[1]?.headers.get('x-arb')).toBe('arb-only')
    expect(requests[1]?.headers.get('x-global')).toBeNull()
    client.close()
  })

  it('rejects WebSocket fields on sealed Bitcoin and Arbitrum overrides', () => {
    expect(() => createErpcClient({
      bitcoinRpc: {
        httpUrl: 'https://btc.example/rpc',
        webSocketUrl: 'wss://btc.example/socket',
      } as never,
      fetch: async () => new Response('{}'),
    })).toThrow(ErpcConfigError)
    expect(() => createErpcClient({
      arbitrumRpc: {
        httpUrl: 'https://arb.example/rpc',
        webSocketUrl: 'wss://arb.example/socket',
      } as never,
      fetch: async () => new Response('{}'),
    })).toThrow(ErpcConfigError)
  })

  it('fails an unconfigured Arbitrum namespace locally with an empty diagnostic', async () => {
    let fetchCount = 0
    const client = createErpcClient({
      bitcoinRpc: { httpUrl: 'https://btc.example/rpc' },
      fetch: async () => {
        fetchCount += 1
        return new Response('{}')
      },
    })
    expect(client.arbitrum.rpc.endpoint).toBe('')
    expect(client.polygon.rpc.endpoint).toBe('')
    expect(client.near.rpc.endpoint).toBe('')
    expect(client.sui.grpc.endpoint).toBe('')
    await expect(client.arbitrum.rpc.eth_chainId().send()).rejects.toMatchObject({
      code: 'ERPC_NOT_CONFIGURED',
      namespace: 'arbitrum.rpc',
    })
    expect(fetchCount).toBe(0)
    client.close()
  })

  it('sends a bigint parameter as an integer and rejects one that JSON cannot hold', async () => {
    const requests: { body: unknown; url: string }[] = []
    let refuse = false
    class Socket extends EventTarget {
      readyState = 1
      constructor() { super(); queueMicrotask(() => this.dispatchEvent(new Event('open'))) }
      close(): void {}
      send(data: string): void {
        const body = JSON.parse(data) as { id: number } | { id: number }[]
        requests.push({ body, url: 'socket' })
        if (refuse) throw new Error('socket is closing')
        const answer = ({ id }: { id: number }) => ({ jsonrpc: '2.0', id, result: 1 })
        this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)) }))
      }
    }
    const erpc = createErpcClient({ apiKey: 'key', fetch: rpcFetch(requests), webSocket: Socket as unknown as typeof WebSocket })
    const socket = new WebSocketJsonRpcTransport({ endpoint: new URL('wss://socket.example/'), timeoutMs: 1_000, webSocket: Socket as unknown as typeof WebSocket })
    const loop: Record<string, unknown> = {}
    loop.self = loop
    const calls: ((param: never) => Promise<unknown>)[] = [
      (param) => erpc.solana.rpc.request('getBlockTime', [param]).send(),
      (param) => erpc.solana.rpc.batch([{ method: 'getBlockTime', params: [param] }]).send(),
      (param) => erpc.base.rpc.request('eth_call', [param]).send(),
      (param) => erpc.bitcoin.rpc.getBlockHash(param).send(),
      (param) => erpc.ethereum.subscriptions.subscribe('logs', () => {}, param),
      (param) => socket.batch([{ method: 'getSlot' }, { method: 'getBlockTime', params: [param] }]),
    ]
    for (const call of calls) {
      requests.length = 0
      await call((2n ** 53n - 1n) as never).catch(() => undefined)
      expect(JSON.stringify(requests)).toMatch(/[[,]9007199254740991\]/u)
      requests.length = 0
      for (const param of [2n ** 53n, loop]) await expect(call(param as never)).rejects.toBeInstanceOf(ErpcConfigError)
      expect(requests).toEqual([])
    }
    refuse = true
    await expect(socket.batch([{ method: 'getSlot' }, { method: 'getHealth' }])).rejects.toBeInstanceOf(ErpcTransportError)
    expect(requests).toHaveLength(1)
    socket.close()
    erpc.close()
  })

  it('does not follow redirects from hosted endpoints', async () => {
    const paths: string[] = []
    const server = createServer((request, response) => {
      paths.push(request.url ?? '')
      response.writeHead(302, { location: '/redirected' }).end()
    })
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    try {
      const { port } = server.address() as { readonly port: number }
      const endpoint = `http://127.0.0.1:${port}`
      const erpc = createErpcClient({
        apiKey: 'key',
        endpoint,
        avalancheEndpoint: endpoint,
        accountEndpoint: endpoint,
        userEndpoint: endpoint,
      })
      const cloud = createErpcCloudClient({ accessToken: 'token', endpoint })
      const calls = [
        () => erpc.solana.rpc.getHealth().send(),
        () => erpc.ethereum.rpc.eth_chainId().send(),
        () => erpc.avalanche.rpc.eth_chainId().send(),
        () => erpc.account.getTokenBalance(),
        () => erpc.usage.getMonthlyApiKeyUsage(),
        () => cloud.usage.getMonthlyApiKeyUsage(),
      ]
      for (const call of calls) {
        await expect(call()).rejects.toMatchObject({ code: 'ERPC_HTTP', status: 302 })
      }
      expect(paths).toHaveLength(calls.length)
      expect(paths).not.toContain('/redirected')
    } finally {
      await new Promise((resolve) => { server.close(resolve) })
    }
  })

  it('reports a redirect that the runtime hides as a clear HTTP error', async () => {
    // Browsers answer `redirect: 'manual'` with this opaque response.
    const opaque = { type: 'opaqueredirect', status: 0, ok: false, body: null, text: async () => '' }
    const fetch = async () => opaque as unknown as Response
    const erpc = createErpcClient({ apiKey: 'key', fetch })
    const calls = [
      () => erpc.solana.rpc.getHealth().send(),
      () => erpc.bitcoin.rpc.getBlockCount().send(),
      () => erpc.near.rpc.status().send(),
      () => erpc.sui.grpc.getServiceInfo().send(),
      () => erpc.account.getTokenBalance(),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({
        code: 'ERPC_HTTP',
        message: 'ERPC answered with a redirect, which is not followed',
        status: 0,
      })
    }
  })

  it('redacts global header values and the endpoint path from hosted RPC errors', async () => {
    const endpoint = 'https://gateway.example/path-secret'
    const erpc = createErpcClient({
      apiKey: 'key',
      endpoint,
      baseEndpoint: endpoint,
      nearEndpoint: endpoint,
      headers: { 'x-global': 'header-secret' },
      fetch: async (_input, init) => {
        const { id } = JSON.parse(String(init?.body)) as { readonly id: number }
        const error = { code: -32000, message: 'bad header-secret', data: ['path-secret'] }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id, error }))
      },
    })
    const calls = [
      () => erpc.solana.rpc.getHealth().send(),
      () => erpc.base.rpc.eth_chainId().send(),
      () => erpc.bitcoin.rpc.getBlockCount().send(),
      () => erpc.near.rpc.status().send(),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({ message: 'bad [REDACTED]', data: ['[REDACTED]'] })
    }
  })

  it('prints clients without credentials', () => {
    const node = {
      httpUrl: 'https://node.example/path-secret?key=query-secret',
      webSocketUrl: 'wss://node.example/path-secret?key=query-secret',
      headers: { 'x-node': 'header-secret' },
    }
    const http = { httpUrl: node.httpUrl, headers: node.headers }
    const direct = createErpcClient({
      solanaRpc: node, ethereumRpc: node, avalancheCRpc: node,
      baseRpc: node, bitcoinRpc: http, nearRpc: http, tronRpc: http, tronHttp: http,
      suiGrpcWeb: { baseUrl: node.httpUrl, headers: node.headers },
    })
    const endpoint = 'https://gateway.example/path-secret'
    const hosted = createErpcClient({
      apiKey: 'key-secret',
      headers: { 'x-global': 'header-secret' },
      endpoint,
      avalancheEndpoint: endpoint,
      baseEndpoint: endpoint,
      nearEndpoint: endpoint,
      tronEndpoint: endpoint,
      suiEndpoint: endpoint,
      accountEndpoint: endpoint,
      userEndpoint: endpoint,
    })
    const cloud = createErpcCloudClient({ accessToken: 'token-secret', endpoint })
    expect(hosted.solana.rpc.endpoint).toContain('/path-secret')
    expect(hosted.base.rpc.endpoint).toContain('/path-secret')
    expect(direct.ethereum.subscriptions.rpc.endpoint).toContain('/path-secret')
    for (const value of [direct, hosted, cloud]) {
      expect(inspect(value, { depth: null, showHidden: true })).not.toContain('-secret')
      expect(JSON.stringify(value)).not.toContain('-secret')
    }
  })

  it('does not follow redirects from direct HTTP endpoints', async () => {
    let firstCalls = 0
    let secondCalls = 0
    let firstSecret: string | undefined
    let secondSecret: string | undefined
    let redirectTarget = ''
    const serverB = createServer((request, response) => {
      secondCalls += 1
      secondSecret = request.headers['x-node-secret']?.toString()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'unexpected' }))
    })
    const serverA = createServer((request, response) => {
      firstCalls += 1
      firstSecret = request.headers['x-node-secret']?.toString()
      response.writeHead(307, { location: redirectTarget })
      response.end()
    })
    const listen = (server: ReturnType<typeof createServer>): Promise<number> =>
      new Promise((resolve, reject) => {
        const onError = (error: Error) => reject(error)
        server.once('error', onError)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', onError)
          const address = server.address()
          if (typeof address !== 'object' || address === null) {
            reject(new Error('local test server did not expose an address'))
            return
          }
          resolve(address.port)
        })
      })
    const close = (server: ReturnType<typeof createServer>): Promise<void> =>
      new Promise((resolve) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close(() => resolve())
      })

    let client: ReturnType<typeof createErpcClient> | undefined
    try {
      const secondPort = await listen(serverB)
      redirectTarget = `http://127.0.0.1:${secondPort}/final`
      const firstPort = await listen(serverA)
      const directUrl =
        `http://127.0.0.1:${firstPort}/customer/path?token=a%2Fb&region=eu`
      client = createErpcClient({
        solanaRpc: {
          httpUrl: directUrl,
          headers: { 'x-node-secret': 'local-direct-secret' },
        },
        fetch: globalThis.fetch,
      })

      const error = await client.solana.rpc.getHealth().send().catch((value) => value)
      expect(error).toBeInstanceOf(ErpcHttpError)
      expect(error).toMatchObject({ status: 307 })
      expect(String(error)).not.toContain('local-direct-secret')
      expect(firstCalls).toBe(1)
      expect(firstSecret).toBe('local-direct-secret')
      expect(secondCalls).toBe(0)
      expect(secondSecret).toBeUndefined()
    } finally {
      client?.close()
      await close(serverA)
      await close(serverB)
    }
  })

  it('requires either an API key or a direct RPC override', () => {
    expect(() => createErpcClient({
      fetch: async () => new Response('{}'),
    })).toThrow(ErpcConfigError)
  })

  it('rejects unconfigured RPC and REST namespaces locally in keyless mode', async () => {
    let fetchCount = 0
    const client = createErpcClient({
      solanaRpc: { httpUrl: 'https://customer.example/rpc' },
      fetch: async () => {
        fetchCount += 1
        return new Response('{}')
      },
    })

    await expect(client.ethereum.rpc.eth_chainId().send()).rejects.toMatchObject({
      code: 'ERPC_NOT_CONFIGURED',
      namespace: 'ethereum.rpc',
    })
    await expect(client.avalanche.xChain.getHeight().send()).rejects.toBeInstanceOf(
      ErpcNotConfiguredError,
    )
    await expect(client.account.getTokenBalance()).rejects.toMatchObject({
      code: 'ERPC_NOT_CONFIGURED',
      namespace: 'account',
    })
    expect(fetchCount).toBe(0)
    client.close()
  })

  it.each([
    'https:customer.example/rpc',
    'https://customer.example/rpc#',
    'https://user:password@customer.example/rpc',
    'https://@customer.example/rpc',
  ])('rejects unsafe direct URL %s without echoing it', (httpUrl) => {
    expect(() => createErpcClient({
      ethereumRpc: { httpUrl },
      fetch: async () => new Response('{}'),
    })).toThrowError(ErpcConfigError)
  })

  it('redacts direct query and scoped authorization values in JSON-RPC errors', async () => {
    const client = createErpcClient({
      ethereumRpc: {
        httpUrl: 'https://customer.example/rpc?token=a%2Fb',
        headers: { authorization: 'Bearer direct-secret' },
      },
      fetch: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as { readonly id: number }
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: -32000,
            message: 'a%2fb direct-secret',
            data: { 'a/b': 'direct-secret' },
          },
        }))
      },
    })

    const error = await client.ethereum.rpc.eth_chainId().send().catch((value) => value)
    expect(error).toBeInstanceOf(ErpcJsonRpcError)
    expect(String(error)).not.toContain('a%2fb')
    expect(String(error)).not.toContain('direct-secret')
    expect(JSON.stringify(error)).not.toContain('a/b')
    expect(JSON.stringify(error)).not.toContain('direct-secret')
    client.close()
  })

  it('redacts percent-triplet hex case without folding ordinary plaintext case', async () => {
    const rawSecret = 'MiXeD/Secret?A'
    const upperEncoded = 'MiXeD%2FSecret%3FA'
    const lowerEncoded = 'MiXeD%2fSecret%3fA'
    const mixedEncoded = 'MiXeD%2FSecret%3fA'
    const distinctLowercase = 'mixed/secret?a'
    const client = createErpcClient({
      ethereumRpc: {
        httpUrl: `https://customer.example/rpc?token=${upperEncoded}`,
      },
      fetch: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as { readonly id: number }
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: -32000,
            message: [
              rawSecret,
              upperEncoded,
              lowerEncoded,
              mixedEncoded,
              distinctLowercase,
            ].join(' | '),
            data: {
              [rawSecret]: upperEncoded,
              [lowerEncoded]: mixedEncoded,
              distinctLowercase,
            },
          },
        }))
      },
    })

    const error = await client.ethereum.rpc.eth_chainId().send().catch((value) => value)
    expect(error).toBeInstanceOf(ErpcJsonRpcError)
    expect((error as ErpcJsonRpcError).message).not.toContain(rawSecret)
    expect((error as ErpcJsonRpcError).message).not.toContain(upperEncoded)
    expect((error as ErpcJsonRpcError).message).not.toContain(lowerEncoded)
    expect((error as ErpcJsonRpcError).message).not.toContain(mixedEncoded)
    expect((error as ErpcJsonRpcError).message).toContain(distinctLowercase)
    const data = JSON.stringify((error as ErpcJsonRpcError).data)
    expect(data).not.toContain(rawSecret)
    expect(data).not.toContain(upperEncoded)
    expect(data).not.toContain(lowerEncoded)
    expect(data).not.toContain(mixedEncoded)
    expect(data).toContain(distinctLowercase)
    client.close()
  })

  it('constructs all remaining hosted facades from generated root defaults', async () => {
    const requests: Array<{ readonly url: string; readonly method: string }> = []
    const client = createErpcClient({
      apiKey: 'remaining-chain-key',
      fetch: async (input, init) => {
        const body = JSON.parse(String(init?.body)) as { readonly id: number; readonly method: string }
        requests.push({ url: String(input), method: body.method })
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: body.method === 'eth_chainId' ? '0x1' : '0x0',
        }), { headers: { 'content-type': 'application/json' } })
      },
    })

    await client.polygon.rpc.eth_chainId().send()
    await client.bsc.rpc.eth_chainId().send()
    await client.optimism.rpc.eth_chainId().send()
    await client.kaia.rpc.eth_chainId().send()
    await client.soneium.rpc.eth_chainId().send()
    await client.monad.rpc.eth_chainId().send()
    await client.hyperliquid.rpc.eth_chainId().send()
    await client.arc.rpc.eth_chainId().send()
    await client.robinhood.rpc.eth_chainId().send()
    await client.tron.rpc.eth_chainId().send()

    expect(requests.map(({ url }) => url)).toEqual([
      'https://polygon.erpc.global/?api-key=remaining-chain-key',
      'https://bsc.erpc.global/?api-key=remaining-chain-key',
      'https://optimism.erpc.global/?api-key=remaining-chain-key',
      'https://kaia.erpc.global/?api-key=remaining-chain-key',
      'https://soneium.erpc.global/?api-key=remaining-chain-key',
      'https://monad.erpc.global/?api-key=remaining-chain-key',
      'https://hyperliquid.erpc.global/?api-key=remaining-chain-key',
      'https://arc.erpc.global/?api-key=remaining-chain-key',
      'https://robinhood.erpc.global/?api-key=remaining-chain-key',
      'https://tron.erpc.global/?api-key=remaining-chain-key',
    ])
    expect(client.near.rpc.endpoint).toBe('https://near.erpc.global/')
    expect(client.sui.grpc.endpoint).toBe('https://sui.erpc.global/')
    client.close()
  })

  it('strictly validates sealed EVM envelopes while preserving Base compatibility', async () => {
    let mode: 'wrong-result' | 'malformed-error' = 'wrong-result'
    const client = createErpcClient({
      polygonRpc: { httpUrl: 'https://polygon.example/rpc' },
      baseRpc: { httpUrl: 'https://base.example/rpc' },
      fetch: async (_input, init) => {
        const request = JSON.parse(String(init?.body)) as { readonly id: number }
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          ...(mode === 'wrong-result'
            ? { result: 123 }
            : { result: '0x1', error: 'malformed' }),
        }))
      },
    })

    await expect(client.polygon.rpc.eth_chainId().send())
      .rejects.toBeInstanceOf(ErpcInvalidResponseError)
    mode = 'malformed-error'
    await expect(client.polygon.rpc.eth_chainId().send())
      .rejects.toBeInstanceOf(ErpcInvalidResponseError)

    mode = 'wrong-result'
    await expect(client.base.rpc.eth_chainId().send()).resolves.toBe(123 as never)
    client.close()
  })
})
