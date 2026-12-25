// Reads one value from each of six chains. Needs @elsoul/erpc-sdk 0.15.0 or later.
import { createErpcClient } from '@elsoul/erpc-sdk'

const apiKey = process.env.ERPC_API_KEY
if (!apiKey) throw new Error('ERPC_API_KEY is required')

// Some accounts are limited to one request per 10 seconds on these chains, counted together.
// https://erpc.global/llms.txt says which. Without this limit, set this to 0.
const PAUSE_MS = 10_000
const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS))

const erpc = createErpcClient({ apiKey })
try {
  const block = await erpc.base.rpc.eth_getBlockByNumber('latest', false).send()
  console.log('Base block', block?.number)
  await pause()
  console.log('Polygon gas price', await erpc.polygon.rpc.eth_gasPrice().send())
  await pause()
  console.log('Bitcoin height', await erpc.bitcoin.rpc.getBlockCount().send())
  await pause()
  const account = await erpc.near.rpc.viewAccount('near', { finality: 'final' }).send()
  console.log('NEAR balance', account.amount)
  await pause()
  console.log('TRON block', await erpc.tron.rpc.eth_blockNumber().send())
  await pause()
  console.log('Sui object', await erpc.sui.grpc.getObject('0x6').send())
} finally {
  erpc.close()
}
