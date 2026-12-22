// Needs the release of @elsoul/erpc-sdk after 0.14.1.
import { createErpcClient } from '@elsoul/erpc-sdk'

const apiKey = process.env.ERPC_API_KEY
if (!apiKey) throw new Error('ERPC_API_KEY is required')

const erpc = createErpcClient({ apiKey })

const [baseBlock, polygonGasPrice, bitcoinHeight, nearAccount, tronBlock, suiObject] =
  await Promise.all([
    erpc.base.rpc.eth_getBlockByNumber('latest', false).send(),
    erpc.polygon.rpc.eth_gasPrice().send(),
    erpc.bitcoin.rpc.getBlockCount().send(),
    erpc.near.rpc.viewAccount('near', { finality: 'final' }).send(),
    erpc.tron.wallet.getNowBlock().send(),
    erpc.sui.grpc.getObject('0x6').send(),
  ])

console.log({
  baseBlock: baseBlock?.number,
  polygonGasPrice,
  bitcoinHeight,
  nearBalance: nearAccount.amount,
  tronBlock,
  suiObject,
})
erpc.close()
