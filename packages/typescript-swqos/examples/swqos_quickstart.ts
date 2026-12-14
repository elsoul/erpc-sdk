// SWQoS Premium quick start.
//
// Connects with the identity in ERPC_SWQOS_IDENTITY (a Solana keypair JSON
// array, the QUIC credential, never a transaction signer) and prints each
// region's handshake time and server identity. It sends nothing unless you
// pass a transaction.
//
//   node examples/swqos_quickstart.ts frankfurt amsterdam
//   node examples/swqos_quickstart.ts --nearest 2
//   node examples/swqos_quickstart.ts london --endpoint "$ERPC_SWQOS_ENDPOINT"
//
// To send one transaction you already signed, pass it as base64 with
// `--transaction <base64>` or SWQOS_SIGNED_TRANSACTION. The example sends it
// once, waits until whoever answered the connection acknowledges the bytes,
// and, when ERPC_API_KEY is set, reads whether it landed.
//
// Node.js 22.18 or later runs the file as it is; older versions need a
// TypeScript runner such as `tsx`.
import { lookup } from 'node:dns/promises'
import { isIPv6 } from 'node:net'
import {
  SWQOS_REGIONS,
  Swqos,
  SwqosError,
  SwqosIdentity,
  swqosConfirm,
  type SwqosRegion,
} from '@elsoul/erpc-sdk-swqos'

interface Options {
  regions: SwqosRegion[]
  nearest: number | undefined
  endpoint: string | undefined
  transaction: string | undefined
}

function parseArguments(argv: readonly string[]): Options {
  const options: Options = {
    regions: [],
    nearest: undefined,
    endpoint: undefined,
    transaction: process.env.SWQOS_SIGNED_TRANSACTION,
  }
  const arguments_ = [...argv]
  for (let argument = arguments_.shift(); argument !== undefined; argument = arguments_.shift()) {
    switch (argument) {
      case '--nearest': {
        const count = Number(arguments_.shift())
        if (!Number.isInteger(count) || count < 0) throw new Error('--nearest needs a count')
        options.nearest = count
        break
      }
      case '--endpoint': {
        if (options.endpoint !== undefined) throw new Error('supply only one subscription endpoint')
        const endpoint = arguments_.shift()
        if (endpoint === undefined) throw new Error('--endpoint needs HOST:PORT')
        options.endpoint = endpoint
        break
      }
      case '--transaction': {
        const transaction = arguments_.shift()
        if (transaction === undefined) throw new Error('--transaction needs base64')
        options.transaction = transaction
        break
      }
      default: {
        const region = SWQOS_REGIONS.find((name) => name === argument)
        if (region === undefined) throw new Error(`unknown region ${argument}`)
        options.regions.push(region)
      }
    }
  }
  return options
}

/** `HOST:PORT` to the `IP:port` the SDK takes; a host name is looked up. */
async function resolveEndpoint(endpoint: string): Promise<string> {
  const split = endpoint.lastIndexOf(':')
  if (split < 1) throw new Error('--endpoint needs HOST:PORT')
  const host = endpoint.slice(0, split).replace(/^\[(.*)\]$/, '$1')
  const port = endpoint.slice(split + 1)
  const { address } = await lookup(host)
  return `${isIPv6(address) ? `[${address}]` : address}:${port}`
}

async function run(): Promise<void> {
  const options = parseArguments(process.argv.slice(2))
  const connect: Parameters<typeof Swqos.connect>[0] = {
    identity: SwqosIdentity.fromEnv('ERPC_SWQOS_IDENTITY'),
  }
  if (options.regions.length > 0) connect.regions = options.regions
  if (options.endpoint !== undefined) {
    const [region, ...others] = options.regions
    if (region === undefined || others.length > 0) {
      throw new Error('--endpoint needs exactly one subscribed region')
    }
    if (options.nearest !== undefined) {
      throw new Error('--endpoint and --nearest cannot be used together')
    }
    connect.endpoints = { [region]: await resolveEndpoint(options.endpoint) }
  }
  if (options.regions.length === 0 || options.nearest !== undefined) {
    connect.nearest = options.nearest ?? 2
  }
  const swqos = await Swqos.connect(connect)

  try {
    console.log(`identity ${swqos.identity}`)
    for (const connection of swqos.connections()) {
      console.log(
        `${connection.region.padEnd(10)} ${connection.address.padEnd(22)} ` +
          `handshake ${connection.handshakeMs.toFixed(1).padStart(7)} ms  ` +
          `server ${connection.serverIdentity ?? '-'}`,
      )
    }
    for (const warning of swqos.warnings()) console.log('warning:', warning)

    if (options.transaction !== undefined) {
      const text = options.transaction.trim()
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw new Error('the transaction is not valid base64')
      const bytes = Buffer.from(text, 'base64')
      const sent = await swqos.send(bytes)
      console.log(`sent ${sent.signature} to ${sent.region} (${sent.size} bytes)`)
      await sent.acknowledged()
      console.log('whoever answered the connection acknowledged every byte')
      const apiKey = process.env.ERPC_API_KEY
      if (apiKey !== undefined) {
        const { createErpcClient } = await import('@elsoul/erpc-sdk')
        const erpc = createErpcClient({ apiKey })
        try {
          console.log('landing:', await swqosConfirm(erpc.solana, sent))
        } finally {
          erpc.close()
        }
      }
    }
  } finally {
    await swqos.close()
  }
}

try {
  await run()
} catch (error) {
  // An SDK error's message already ends with what to do next.
  if (error instanceof SwqosError) console.error(`${error.stage}/${error.kind}: ${error.message}`)
  else console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
