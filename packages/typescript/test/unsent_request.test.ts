// A call without `send` returns a request. When it is printed, it says how to send it.
import { inspect } from 'node:util'

import { expect, it } from 'vitest'

import { createErpcClient, PendingRpcRequest } from '../src'

const VALUE = 'a-value-of-the-caller'
const { avalanche, base, bitcoin, near, solana, sui, tron } = createErpcClient({ apiKey: 'the-api-key' })
const calls = ['a', 'b', 'a', 'c', 'd'].map((method) => ({ method, params: [VALUE] }))

it.each([
  ['PendingRpcRequest', "'getBalance'", solana.rpc.getBalance(VALUE)],
  ['PendingRpcRequest', "'new'", solana.rpc.raw('new', [VALUE])],
  ['PendingRpcRequest', "'eth_getCode'", base.rpc.eth_getCode(`0x${VALUE}`, 'latest')],
  ['PendingRpcRequest', "'platform.getHeight'", avalanche.pChain.getHeight()],
  ['PendingRpcBatchRequest', "'a', 'b', 'c', ...", base.rpc.batch(calls as never)],
  ['PendingRpcBatchRequest', "'a', 'b'", base.rpc.batch(calls.slice(0, 3) as never)],
  ['PendingRpcRequest', "'getblock'", bitcoin.rpc.getBlock(VALUE)],
  ['PendingRpcRequest', "'decodescript'", bitcoin.rpc.decodeScript(VALUE)],
  ['PendingRpcBatchRequest', "'a', 'b', 'c', ...", bitcoin.rpc.batch(calls)],
  ['PendingRpcRequest', "'new'", near.rpc.raw('new', [VALUE])],
  ['PendingRpcRequest', "'query'", near.rpc.viewAccount(VALUE, { finality: 'final' })],
  ['PendingRpcRequest', "'gas_price'", near.rpc.gasPrice(VALUE)],
  ['PendingRpcBatchRequest', "'a', 'b', 'c', ...", near.rpc.batch(calls)],
  ['PendingRpcRequest', "'/wallet/getaccount'", tron.wallet.getAccount(VALUE)],
  ['PendingSuiGrpcWebRequest', "'/sui.rpc.v2.StateService/GetBalance'", sui.grpc.getBalance('0x2', VALUE)],
  // A request that the caller makes, and a batch of something else.
  ['PendingRpcRequest', 'it', new PendingRpcRequest(async () => VALUE)],
  ['PendingRpcBatchRequest', 'it', near.rpc.batch(null as never)],
  ['PendingRpcBatchRequest', 'it', near.rpc.batch([null] as never)],
])('prints <%s: await .send() to send %s>', (name, methods, request) => {
  expect(inspect(request)).toBe(`<${name}: await .send() to send ${methods}>`)
})
