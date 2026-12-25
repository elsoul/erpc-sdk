# `@elsoul/erpc-sdk`

Official type-safe TypeScript client for [ERPC](https://erpc.global). One client
and one API key cover 18 chain families: Solana, Ethereum, Avalanche C/P/X,
Bitcoin, Base and ten other EVM chains, NEAR, TRON, and Sui. It also has indexed
data, leader and validator data, analytics, subscriptions, and account
information. The [method reference](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md)
lists the methods of each chain. You can also point a chain at your own node.

This guide describes version `0.20.0`.

## Install

```bash
npm install @elsoul/erpc-sdk@0.20.0
# or: pnpm add @elsoul/erpc-sdk@0.20.0
```

The package includes its ESM, CommonJS, and TypeScript declarations. Node.js 20
or later is supported.

## Quick start

`ERPC_API_KEY` is an RPC key. Create it in the dashboard under
[Settings > RPC keys](https://dashboard.erpc.global/en/user/settings/rpc-keys). A key from
Settings > API keys starts with `erpcat_`. It is for ERPC AI and account data, and the
RPC endpoints refuse it with HTTP 401.

```ts
import { createErpcClient } from '@elsoul/erpc-sdk'

const apiKey = process.env.ERPC_API_KEY
if (!apiKey) throw new Error('ERPC_API_KEY is required')

const erpc = createErpcClient({ apiKey })

const slot = await erpc.solana.rpc.getSlot().send()
const chainId = await erpc.ethereum.rpc.eth_chainId().send()
const avalancheChainId = await erpc.avalanche.rpc.eth_chainId().send()
const baseChainId = await erpc.base.rpc.eth_chainId().send()

console.log({ slot, chainId, avalancheChainId, baseChainId })
// { slot: 434500000, chainId: '0x1', avalancheChainId: '0xa86a', baseChainId: '0x2105' }
erpc.close()
```

JSON-RPC method calls return pending requests. Call `.send()` to perform the
network request.

A Solana slot is a number. A number from an EVM chain is a hex string: `BigInt(chainId)`
reads it.

On Solana, Ethereum, and Avalanche, the types of this client leave most results as
`JsonValue`, so TypeScript does not know that a block has a `number`. The client of
`createTypedErpcClient` does the same, and its types name the fields. See
[Named result types](#named-result-types-and-exact-integers).

## Read known Solana accounts

With the client from the quick start, put your base58 account addresses in
`addresses` and fetch them in one request.

```ts
const accounts = await erpc.solana.rpc.getMultipleAccounts(
  addresses, { encoding: 'base64', commitment: 'confirmed' },
).send()
console.log(accounts.context.slot, accounts.value)
```

The result preserves address order, including a null entry for a missing
account. For program or token-account discovery, see the
[Agave v4.5 migration guide](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#solana-account-reads-on-agave-v45).

## Direct RPC endpoints (introduced in 0.8.0)

> **Warning:** For your own node, set `<chain>Rpc`, such as `solanaRpc`. Do not put its
> URL in `endpoint` or in a `<chain>Endpoint` setting. The SDK sends your ERPC API key to
> the URL in those settings, on most chains as `?api-key=` in the URL. They only select
> another ERPC host. A `<chain>Rpc` URL never receives the key.

Use a caller-owned endpoint without an eRPC API key by supplying at least one
chain override. The HTTP URL is the complete JSON-RPC request target, so its
path and query are preserved:

```ts
const erpc = createErpcClient({
  ethereumRpc: {
    httpUrl: 'https://node.example/customer/path?region=eu',
  },
})

const chainId = await erpc.ethereum.rpc.eth_chainId().send()
```

The configured HTTP URL is treated as the final target. Redirect responses are
returned as HTTP errors, and no redirected request is made.

For direct HTTP transports, the public `endpoint` property is diagnostic
metadata containing only the origin/root. The private request target still
preserves the configured path, query order, and percent encoding exactly.

Direct HTTP requests use `credentials: 'omit'`, so ambient browser cookies and
authentication are not sent implicitly. Add authentication explicitly through
the endpoint's scoped headers when needed.

Provide an independent WebSocket URL and headers when the node requires them:

```ts
import type { RpcEndpointConfig } from '@elsoul/erpc-sdk'

const ethereumRpc: RpcEndpointConfig = {
  httpUrl: 'https://node.example/rpc',
  webSocketUrl: 'wss://node.example/socket',
  headers: {
    authorization: 'Bearer node-token',
  },
}

const erpc = createErpcClient({
  ethereumRpc,
})
```

Every chain has its own setting: `solanaRpc`, `ethereumRpc`, `avalancheCRpc`,
`bitcoinRpc`, `baseRpc`, `arbitrumRpc`, `polygonRpc`, `bscRpc`, `optimismRpc`,
`kaiaRpc`, `soneiumRpc`, `monadRpc`, `hyperliquidRpc`, `arcRpc`, `robinhoodRpc`,
`nearRpc`, `tronRpc` with `tronHttp` for the TRON HTTP API, and `suiGrpcWeb`. Only
Solana, Ethereum, Avalanche, and Base have subscriptions, so only their settings
take a WebSocket URL. If you leave out `webSocketUrl`, a subscription on that chain fails
locally with `ErpcNotConfiguredError`. Without an API key, chains you did not set and
ERPC REST, native, and index services fail in the same way. The
`RpcEndpointConfig.headers` field applies to direct HTTP requests only; those
headers are never sent on WSS connections.

Bitcoin uses the resolved shared ERPC endpoint plus `/bitcoin` with Bearer
authentication and no `api-key` query. Its results keep every digit of a number
through the `BitcoinJsonNumber` type, and `getBlockCount()` returns `bigint`.

## Errors and timeouts

A call fails when `timeoutMs` has passed. Without this setting it is `30_000`, which is
30 seconds.

```ts
import {
  createErpcClient,
  ErpcHttpError,
  ErpcJsonRpcError,
  ErpcTimeoutError,
  ErpcTransportError,
} from '@elsoul/erpc-sdk'

const erpc = createErpcClient({ apiKey: process.env.ERPC_API_KEY!, timeoutMs: 10_000 })
try {
  console.log(await erpc.solana.rpc.getSlot().send())
} catch (error) {
  if (error instanceof ErpcHttpError) console.error('HTTP', error.status, error.reason)
  else if (error instanceof ErpcTimeoutError) console.error('No answer in', error.timeoutMs, 'ms')
  else if (error instanceof ErpcTransportError) console.error('No connection:', error.reason)
  else if (error instanceof ErpcJsonRpcError) console.error(error.rpcCode, error.message, error.data)
  else throw error
} finally {
  erpc.close()
}
```

To give one call less time than `timeoutMs`, pass a signal. When its time ends first, the
call fails with `ErpcAbortedError`:

```ts
const slot = await erpc.solana.rpc.getSlot().send({ signal: AbortSignal.timeout(2_000) })
```

- **HTTP 400:** usually the chain does not serve the method. Do not repeat the call. Check the
  name in the [method list](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md),
  and then the arguments.
- **HTTP 401, 402, or 403:** ERPC refused the call because of the key or the account. Check
  in the [dashboard](https://dashboard.erpc.global) that the key is an RPC key and has not
  expired, that it allows your IP address and origin, and that your account is active and has
  tokens left. The same cause can have a different status, and other words in `reason`,
  on another chain.
- **WebSocket:** a subscription that cannot connect fails with `ErpcTransportError`. The
  WebSocket class of Node.js and of browsers does not say why, also when the key is wrong.
  To check the key, make an HTTP call with it, such as `getSlot`. The class of the `ws`
  package does say why, and [Subscriptions](#subscriptions) shows how to pass it. With it,
  from 0.19.0 on, the `httpStatus` of the error is the HTTP status when the endpoint refused
  the connection, such as 401 for a wrong key. When there was no answer, its `reason` says why.
- **A WebSocket that the server closes:** from 0.20.0 on, the error of its calls and its
  subscriptions says why, with every WebSocket class. `closeCode` is the code, and the message
  has the reason, such as `ERPC WebSocket connection closed with code 1008: The API key is no
  longer valid, or no longer allowed from this address or origin`. The code 1008 means that the
  key, the account, or a limit does not allow the connection, so read the reason before you
  subscribe again. `closeCode` is absent when the connection was cut off.
- **Quotes and swaps:** `SwapQuoteError`, `SwapExecutionError`, and `BridgeError` are not
  subclasses of `ErpcError`. Check for them too. Their `code` says what is wrong. From 0.19.0
  on, the text names the field of a quote request that is not valid.

[Error handling](https://github.com/elsoul/erpc-sdk#error-handling) lists each `reason` and
says when a request may have arrived.

## Batch requests

```ts
const [slot, blockHeight] = await erpc.solana.rpc.batch([
  { method: 'getSlot', params: [] },
  { method: 'getBlockHeight', params: [] },
]).send()
```

A call in a batch is an object with the wire name of the method and its parameters, not a
request such as `getSlot()`. The results are in the order of the calls.

For calls in a variable, add `as const`. Without it, TypeScript takes the names of the
methods for any text, and refuses them:

```ts
const calls = [
  { method: 'getSlot', params: [] },
  { method: 'getBlockHeight', params: [] },
] as const
const [slot, blockHeight] = await erpc.solana.rpc.batch(calls).send()
```

If one call fails, `send` fails with the error of the first call that failed. You do not
get the other answers, and the error does not say which call it was. `sendSettled`
(introduced in 0.19.0) returns the value or the error of each call instead, in the shape of
`Promise.allSettled`:

```ts
const [slot, balance] = await erpc.solana.rpc.batch([
  { method: 'getSlot', params: [] },
  { method: 'getBalance', params: ['not an address'] },
]).sendSettled()

if (slot.status === 'fulfilled') console.log('Slot', slot.value)
if (balance.status === 'rejected') console.error('No balance:', balance.reason.message)
```

`reason` is the `ErpcError` of that call. `sendSettled` itself fails only when the request
as a whole fails, for example with an HTTP error or a time-out.

Solana, Ethereum, Avalanche, and Base accept at most 256 calls and the other chains 100.
The SDK refuses a larger batch before it sends anything. It also refuses a Solana batch
that mixes an indexed method, such as `getProgramAccounts`, with a standard one, and a
batch in a namespace without batches, such as `erpc.solana.leaders`. At run time it does
not check the method names in a batch; the TypeScript types do.

A call with wrong arguments fails alone on every chain. A method that does not exist fails
alone on Solana, Ethereum, Avalanche, and Base. On the other chains, ERPC refuses the whole
batch with HTTP 400. It also does so on Ethereum, Avalanche, and Base for a few methods that
it does not serve, such as `eth_sign` on Ethereum.

## A program that reads one chain

`createErpcClient` holds every chain. When a program reads only Solana, Ethereum, or
Avalanche and its size matters, as in a browser or an edge worker, create the client
of that chain alone. This needs version `0.18.0` or later:

```ts
import { createErpcSolanaClient } from '@elsoul/erpc-sdk'

const solana = createErpcSolanaClient({ apiKey: process.env.ERPC_API_KEY! })
const slot = await solana.rpc.getSlot().send()
solana.close() // from 0.19.0 on; before that, solana.subscriptions.close()
```

The client is the `solana` part of `createTypedErpcClient`, with a `close` of its own: the
settings, the methods, and the errors are the same. `createErpcEthereumClient` and
`createErpcAvalancheClient` are the other two. In a minified program each of them is about
11 KB after gzip, and `createErpcClient` is about 50 KB.

Create a client once and use it for every call. It opens a WebSocket only at the first
subscription.

## Limit the rate of requests

The SDK sends each call at once. To stay below your rate limit, pass a `fetch` that
waits for its turn:

```ts
import { createErpcClient } from '@elsoul/erpc-sdk'

/** Spaces out the requests: one starts every `1 / perSecond` seconds. */
const paced = (perSecond: number): typeof fetch => {
  let next = 0
  return async (input, init) => {
    const now = Date.now()
    const start = Math.max(now, next)
    next = start + 1_000 / perSecond
    if (start > now) await new Promise((resolve) => setTimeout(resolve, start - now))
    return fetch(input, init)
  }
}

// For a limit of 20 requests in a second.
const erpc = createErpcClient({ apiKey: process.env.ERPC_API_KEY!, fetch: paced(18) })
```

Timers and the network are not exact, so stay about a tenth below the limit. The wait
counts toward `timeoutMs`: a call whose time ends while it waits is not sent, and fails
with `ErpcTimeoutError` when its turn comes.

The SDK does not repeat a call that failed. [Common
tasks](https://erpc.global/en/doc/erpc-sdk/common-tasks/) has an example that repeats a
read. When the error has a `retryAfterMs`, wait at least that long.

## Bitcoin, Base, the other EVM chains, NEAR, TRON, and Sui

```ts
const erpc = createErpcClient({ apiKey: process.env.ERPC_API_KEY! })

const block = await erpc.polygon.rpc.eth_getBlockByNumber('latest', false).send()
const height = await erpc.bitcoin.rpc.getBlockCount().send() // 929000n
const account = await erpc.near.rpc.viewAccount('near', { finality: 'final' }).send()
console.log(account.amount) // '5000000000000000000000000', in yoctoNEAR: 5 NEAR
const tronBlock = await erpc.tron.wallet.getNowBlock().send()
const info = await erpc.sui.grpc.getServiceInfo().send()
erpc.close()
```

| Namespace | Methods |
| --- | --- |
| `erpc.base.rpc`, `erpc.base.subscriptions` | [47 of the 53 Ethereum methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#base-and-other-evm-chains) and WebSocket subscriptions |
| `erpc.arbitrum.rpc`, `.polygon`, `.bsc`, `.optimism`, `.kaia`, `.soneium`, `.monad`, `.hyperliquid`, `.arc`, `.robinhood` | [29 to 56 methods for each chain](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#base-and-other-evm-chains) |
| `erpc.bitcoin.rpc` | [29 methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#bitcoin-near-and-tron) |
| `erpc.near.rpc` | [19 wire methods as 28 typed calls](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#bitcoin-near-and-tron) |
| `erpc.tron.rpc`, `.wallet`, `.walletSolidity` | [24 JSON-RPC methods and 14 HTTP API methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#bitcoin-near-and-tron) |
| `erpc.sui.grpc` | [19 gRPC-Web methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#sui) |

These lists are new in `0.15.0`. Earlier releases have three to
twelve reads for each of these chains.

- The JSON-RPC namespaces also have `request`, `raw`, and `batch`. A batch holds
  at most 100 calls, or 256 on Base.
- Methods that submit a transaction take one you have already signed and send it
  once.
- Hosted calls go to the host of the chain, such as `https://base.erpc.global/`.
  `baseEndpoint`, and the same setting of each chain, selects another hosted
  root. That host receives your API key and the global headers, so use only a
  host you trust.
- NEAR u64 fields are `bigint`, and other numbers the SDK does not know keep every
  digit in the `NearJsonNumber` type. Amounts are the strings the node sent.
- Sui u64 and i64 values are `bigint`. `getServiceInfo`, `getObject`, and
  `getBalance` take plain arguments. The other methods take and return the
  messages in the `SuiRpcV2` namespace. For your own node, set
  `suiGrpcWeb: { baseUrl, headers }`. The SDK appends the service path.

Check `eth_chainId()` before you trust an endpoint of your own. Base mainnet
returns `0x2105`. The following uses the catalog's Base EURC record and
formats the raw response with integer arithmetic:

```ts
import {
  createErpcClient,
  getTokenDeployment,
  tokens,
} from '@elsoul/erpc-sdk'

const erpc = createErpcClient({ apiKey: process.env.ERPC_API_KEY! })
const wallet = '0x7A5837f5bB52C53e08fcFf214c2Cd11daa8EF9EE'
const eurc = getTokenDeployment(tokens.base.EURC)
if (eurc?.address === null || eurc === undefined) {
  throw new Error('Base EURC is missing from the catalog')
}

const chainId = await erpc.base.rpc.eth_chainId().send()
if (chainId !== '0x2105') throw new Error(`Unexpected Base chain: ${chainId}`)

const nativeWei = BigInt(
  await erpc.base.rpc.eth_getBalance(wallet, '0x3167564').send(),
)
const calldata = `0x70a08231${wallet.slice(2).padStart(64, '0')}`
const eurcAtomic = BigInt(
  await erpc.base.rpc.eth_call(
    { to: eurc.address, data: calldata },
    '0x3167564',
  ).send(),
)

const formatUnits = (value: bigint, decimals: number): string => {
  const scale = 10n ** BigInt(decimals)
  const whole = value / scale
  const fraction = (value % scale).toString().padStart(decimals, '0').replace(/0+$/u, '')
  return fraction.length === 0 ? whole.toString() : `${whole}.${fraction}`
}

const eurcDisplay = formatUnits(eurcAtomic, eurc.decimals)
// Pinned review read: eurcAtomic === 5_500_000n and eurcDisplay === '5.5'.
console.log({ chainId, nativeWei, eurcAtomic, eurcDecimals: eurc.decimals, eurcDisplay })
erpc.close()
```

For a keyless caller-owned endpoint, use `baseRpc`. Its URL path and query are
sent exactly as configured, and its headers stay scoped to Base:

```ts
const erpc = createErpcClient({
  baseRpc: {
    httpUrl: process.env.ERPC_BASE_RPC_URL!,
    headers: { authorization: 'Bearer node-token' },
  },
})

const chainId = await erpc.base.rpc.eth_chainId().send()
```

## Wallets, signing, and broadcast

`ErpcClient` has no wallet, private-key, or signer configuration. Swap
preparation and Mayan `buildUnsigned` return unsigned transaction envelopes;
the caller owns account selection, allowance changes, nonce and fee policy,
transaction review, key custody, signing, broadcast, and confirmation. The
`from`, `sender`, `swapperAddress`, and `feePayer` fields are public identity
checks, not signing authority. A pending RPC request's `.send()` performs the
network request and does not sign bytes.

| Concern | Owner |
| --- | --- |
| Key or hardware-wallet custody | Caller application or wallet provider |
| Transaction and allowance review | Caller application and user |
| Cryptographic signing | External wallet or signer |
| Signed-byte broadcast | Caller-selected ERPC RPC method |
| Confirmation and settlement interpretation | Caller application |

See the [shared wallet and signing model](https://github.com/elsoul/erpc-sdk/blob/main/README.md#wallets-and-signing)
and the [TypeScript signing and broadcast guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md)
for initialized ethers 6 and `@solana/web3.js` 1.x examples. The guide keeps
the selected RPC URL identical for network checks and sends signed bytes only
through ERPC.

## Offline token catalog

The token catalog is bundled with the package, so lookups do not need an
`ErpcClient`, API key, or network request. Deployment IDs are opaque and the
chain aliases expose those IDs directly:

```ts
import {
  TOKEN_CHAIN_IDS,
  findTokenDeploymentsBySymbol,
  listTokenDeployments,
  tokens,
} from '@elsoul/erpc-sdk'

const usdcByChain = {
  ethereum: findTokenDeploymentsBySymbol(
    TOKEN_CHAIN_IDS.ethereumMainnet,
    'USDC',
  ),
  solana: findTokenDeploymentsBySymbol(TOKEN_CHAIN_IDS.solanaMainnet, 'USDC'),
  avalancheC: findTokenDeploymentsBySymbol(
    TOKEN_CHAIN_IDS.avalancheCMainnet,
    'USDC',
  ),
}

const canonicalEthereumUsdcId = tokens.ethereum.USDC
const usdDeployments = listTokenDeployments({ stableCurrency: 'USD' })
```

The result includes every matching deployment and its status, decimals,
standard, address, and flattened asset metadata. See the
[canonical registry guide](https://github.com/elsoul/erpc-sdk/blob/main/registry/README.md)
for the source data and ID policy.

## Offline token rankings

Ranking data is bundled as an immutable snapshot and is available without an
API key or network request:

```ts
import {
  TOKEN_CHAIN_IDS,
  TOKEN_RANKINGS_METADATA,
  listTokenRankings,
} from '@elsoul/erpc-sdk'

const ethereumRankings = listTokenRankings(TOKEN_CHAIN_IDS.ethereumMainnet)
console.log({ status: TOKEN_RANKINGS_METADATA.status, ethereumRankings })
```

Rows use the reviewed ranking metric recorded in
`TOKEN_RANKINGS_METADATA`. For the native total-supply-value metric, values are
exact rational values in atomic native units. The snapshot can be unconfigured
or partial, has no current-time filtering, and does not fetch live prices or
supply data; check its metadata before presenting a ranking as current.

## Offline DEX and pool catalog

DEX deployments, pool addresses, native/wrapped relationships, and
chain-qualified aliases are bundled as generated data. These lookups are
offline and use opaque IDs, so an Ethereum USDC address cannot be confused
with an Avalanche or Solana deployment:

The reviewed DEX catalog and swap exports were introduced in `0.7.0`.
Unsigned EVM preparation and simulation below were introduced in `0.8.0` and
require that package.

```ts
import {
  DEX_CHAIN_IDS,
  dexes,
  findPoolDefinitionsByPair,
  getNativeWrapDefinition,
  pools,
  tokens,
} from '@elsoul/erpc-sdk'

const ethereumPools = findPoolDefinitionsByPair(
  DEX_CHAIN_IDS.ethereum,
  tokens.ethereum.WETH,
  tokens.ethereum.USDC,
)
const uniswap = dexes.ethereum.UNISWAP_V2
const weth = getNativeWrapDefinition(tokens.ethereum.ETH)
const pool = pools.ethereum.UNISWAP_V2_USDC_WETH
```

Two pools have quotes: `pools.ethereum.UNISWAP_V2_USDC_WETH` and
`pools.avalancheC.LFJ_LEGACY_WAVAX_USDC`. The other pools of the catalog are for lookup
only. `DEX_CHAIN_IDS` names the chains of the catalog. It is not a list of the chains with
quotes: the Solana pools there have none. On a chain that it does not name, such as Base, a
quote fails with the code `SWAP_UNSUPPORTED_CHAIN`. To quote ETH, pass WETH: the token
`tokens.ethereum.ETH` fails with `SWAP_UNSUPPORTED_TOKEN_STANDARD`.

```ts
const quote = await erpc.swap.quoteExactInput({
  chainId: DEX_CHAIN_IDS.ethereum,
  poolDefinitionId: pool,
  inputTokenDeploymentId: tokens.ethereum.WETH,
  outputTokenDeploymentId: tokens.ethereum.USDC,
  amountIn: '1000000000000000000',
})

console.log(quote.amountOut)
```

Quotes read the configured EVM RPC at one EIP-1898 block snapshot and apply
the constant-product formula locally. The request does not build, sign,
simulate, or broadcast a transaction; route selection, slippage, bridging,
and Solana CLMM execution are separate capabilities.

The two reviewed EVM pools also support unsigned ERC-20 exact-input
preparation and RPC simulation:

```ts
const request = {
  chainId: DEX_CHAIN_IDS.ethereum,
  poolDefinitionId: 'pool-0001',
  inputTokenDeploymentId: tokens.ethereum.WETH,
  outputTokenDeploymentId: tokens.ethereum.USDC,
  amountIn: '1000000000000000000',
  sender: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  recipient: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  slippageBps: 50,
  deadline: String(Math.floor(Date.now()/1000)+300),
}

const prepared = await erpc.swap.prepareExactInputSwap(request)

const simulation = await erpc.swap.simulateExactInputSwap(request)
```

Preparation performs a fresh quote, validates the reviewed router and wrapped
native deployment, and returns an immutable chain-bound unsigned transaction
envelope. It does not create approval calldata, sign, send, or fill wallet
fields. Review `prepared.transaction`, then pass the typed envelope to an
external signer and the ERPC-only broadcast helper in the
[TypeScript signing and broadcast guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md).

Use the `simulation` result to inspect the canonical allowance and router
amounts before asking the caller's wallet to manage allowance, signing, or
broadcasting. The simulation call itself is read-only and uses only the
configured RPC transport.

## Optional Mayan Swift v2 bridge

The package provides the Mayan Swift v2 client as an explicit
standalone adapter for the reviewed issued EURC routes between Ethereum and
Solana. It is not attached to the default `ErpcClient`; construct it separately
when the external provider and its solver, relayer, and explorer dependencies
are acceptable:

```ts
import {
  createMayanSwiftV2BridgeClient,
  TOKEN_CHAIN_IDS,
} from '@elsoul/erpc-sdk'

const mayan = createMayanSwiftV2BridgeClient({
  builderEndpoint: 'https://tx-builder.mayan.finance',
  explorerEndpoint: 'https://explorer-api.mayan.finance/v3',
})
const quotes = await mayan.quoteExactInput({
  sourceChainId: TOKEN_CHAIN_IDS.ethereumMainnet,
  destinationChainId: TOKEN_CHAIN_IDS.solanaMainnet,
  sourceTokenDeploymentId: 'deployment-0011',
  destinationTokenDeploymentId: 'deployment-0013',
  amountIn: '1000000',
  slippageBps: 50,
})
```

This keyless quote example reflects the provider's documented optional-key
policy. `buildUnsigned` has a separate SDK guard: supply a caller-managed
`builderApiKey` in a build client, or explicitly set
`allowUnauthenticatedBuild: true` to permit a keyless attempt. The opt-in does
not override provider authentication.

The adapter posts the exact route request to Mayan's `/quote`, preserves the
provider-signed quote text, and can build a structurally checked unsigned
source transaction with `buildUnsigned`. It does not verify the provider
signature locally or prove settlement, and it does not sign, approve, submit,
refund, or broadcast transactions. Pass its typed unsigned envelope to an
external signer only after review; the signing and ERPC-only broadcast flow is
shown in the [TypeScript signing and broadcast guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md).

`builderEndpoint` and `explorerEndpoint` default to
`https://tx-builder.mayan.finance` and `https://explorer-api.mayan.finance/v3`;
set them to caller-approved base URLs to customize the provider endpoints.
`getStatus` reads the indexed status endpoint and reports the provider assertion
as unverified local settlement state. `builderApiKey` is a separate Mayan
build-only key sent only to `/build`; quote and status calls do not receive it,
and no eRPC credential is forwarded.

Mayan authentication has three separate layers:

| Layer | Behavior |
| --- | --- |
| Mayan documentation | The quote and transaction-builder documents describe the service key as optional. |
| SDK policy | `buildUnsigned` requires `builderApiKey` by default; `allowUnauthenticatedBuild: true` only permits the caller's keyless HTTP attempt. |
| Dated hosted observation | On 2026-09-17, four EURC/USDC quotes returned HTTP 200 without keys; default builds made no request, while explicit keyless `/build` attempts returned HTTP 401. This is bounded evidence, not a permanent provider requirement. |

The package supports the reviewed issued EURC directions and
native USDC direct routes. Native USDC uses Mayan's direct SWIFT route and does
not add Jupiter or another hosted source-swap dependency.

### Local unsigned construction

The package has an explicit keyless construction path for
the reviewed EURC and native USDC directions. Pass a hosted normalized quote
and a fresh public 16-byte `orderNonce` to `prepareSourceSwap`, then pass its
plan to `buildLocalUnsigned`:

```ts
const localClient = createMayanSwiftV2BridgeClient({
  localBuild: {
    sourceSwapEndpoint: 'https://price-api.mayan.finance/v3',
    ethereumRpc: { httpUrl: 'https://your-ethereum-rpc.example' },
    solanaRpc: { httpUrl: 'https://your-solana-rpc.example' },
  },
})

const context = {
  quote: quotes[0],
  swapperAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  destinationAddress: 'HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b',
  orderNonce: '0x00112233445566778899aabbccddeeff',
}
const sourceSwapPlan = await localClient.prepareSourceSwap(context)
const unsigned = await localClient.buildLocalUnsigned({
  ...context,
  sourceSwapPlan,
})
```

`buildLocalUnsigned` requires the explicitly configured source RPC matching the
source chain. It performs bounded read-only identity and byte preflight, keeps
the original quote unchanged, and returns an unsigned EVM or Solana envelope.
Local source-swap requests are anonymous and use no Mayan builder key; direct
USDC uses `{ kind: 'none' }` and makes no source-swap request. There is no
fallback to hosted `/build`, and the local path never creates keys, approves,
signs, submits, broadcasts, or claims settlement. The caller owns wallet
custody and all signing and ERPC broadcast steps described in the
[TypeScript signing and broadcast guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md).

These local methods and native USDC routes were introduced in `0.9.0`.
The bridge API remains
an explicit standalone EURC/native-USDC adapter with optional external provider
dependencies and configured source-RPC requirements, while normal swaps
continue to use configured RPC and local logic.

For an EURC order, Mayan first swaps the EURC into USDC on the source chain, by a route that
it chooses. The SDK takes every route whose loss it can bound:

- Exactly `amountIn` leaves your wallet, the USDC goes into the order, and nobody but your
  wallet signs.
- The build compares the least USDC of the swap with a price from the source chain:
  Chainlink on Ethereum, Pyth on Solana. It may be below that price by the slippage of your
  quote and one percent more. To set the limit yourself, pass `minimumSourceUsdcAmount` to
  the build, in base units of USDC (6 decimals). No price is read then.
- A transaction from Solana fails as a whole when your wallet would hold less SOL, EURC, or
  USDC after it than expected. So build again when you have moved funds in between.

An EURC order from Ethereum must be on chain within about five minutes after
`prepareSourceSwap`, because its route has a deadline of its own. A local step also refuses
a quote of any route that could lock your tokens for more than a day, or whose refund would
take too much out of the order. An EURC order that nobody fills comes back as USDC, not as
EURC, on the source chain.

When a step refuses and you can do something about it, `error.reason` says why, for example
`minimum-too-low` or `insufficient-balance`. The
[contract](https://github.com/elsoul/erpc-sdk/blob/main/registry/bridge-local-spec.md#error-and-boundary-contract)
lists all the reasons and what helps.

## Namespaces

| Namespace | Purpose |
| --- | --- |
| `erpc.solana.rpc` | Solana JSON-RPC |
| `erpc.solana.das` | Indexed assets and tokens |
| `erpc.solana.history` | Address transactions and transfers |
| `erpc.solana.leaders` | Leader slots and validator information |
| `erpc.solana.analytics` | Epoch, slot, program, and TPS analytics |
| `erpc.solana.subscriptions` | Enhanced WebSocket subscriptions |
| `erpc.ethereum.rpc` | Ethereum JSON-RPC |
| `erpc.ethereum.subscriptions` | Ethereum WebSocket subscriptions |
| `erpc.avalanche.rpc` | Avalanche C-Chain EVM-compatible JSON-RPC |
| `erpc.avalanche.subscriptions` | Avalanche C-Chain WebSocket subscriptions |
| `erpc.avalanche.avax` | C-Chain AVAX atomic transaction API |
| `erpc.avalanche.xChain` | X-Chain API |
| `erpc.avalanche.pChain` | P-Chain API |
| `erpc.avalanche.proposerVm` | P-Chain proposer VM API |
| `erpc.avalanche.info` | Network upgrade information |
| `erpc.avalanche.index` | C/P/X block and X transaction indexes |
| `erpc.base.rpc`, `erpc.base.subscriptions` | Base JSON-RPC and WebSocket subscriptions |
| `erpc.<chain>.rpc` | JSON-RPC of the other EVM chains, Bitcoin, NEAR, and TRON |
| `erpc.tron.wallet`, `erpc.tron.walletSolidity` | TRON HTTP API |
| `erpc.sui.grpc` | Sui gRPC-Web |
| `erpc.account` | ERPC token balance |
| `erpc.usage` | Masked monthly API-key usage; needs an account key |

The package exports the method names of each chain, such as `SOLANA_RPC_METHODS` and
`BASE_RPC_METHODS`, so `BASE_RPC_METHODS.includes('eth_getLogs')` says whether Base has a
method. The lists have the wire names. The client has names of its own for Bitcoin, NEAR, Sui,
and the native APIs of Avalanche: its `getBlockCount` for Bitcoin is `getblockcount` in the list.
Ethereum and Avalanche C-Chain have two lists each, so look in both: `ETHEREUM_RPC_METHODS`,
and `ETHEREUM_EXTRA_RPC_METHODS` or `AVALANCHE_EXTRA_RPC_METHODS`.
[Find a method](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#find-a-method)
has the names of the lists.

`avalancheEndpoint` defaults to `https://ava-rpc.erpc.global` and can be
overridden independently from the shared `endpoint` option. C-Chain calls
use the HTTP route `/ava/ext/bc/C/rpc`, native calls `/ava`, and subscriptions the
WebSocket route `/ava-ws`. Native C/P/X methods use named
parameters; Index calls are routed to the required explicit chain/container
path. Native and Index batches are rejected locally. Use `raw` with an exact
wire method name for forward compatibility.

## Examples

```ts
const asset = await erpc.solana.das.getAsset({ id: assetId }).send()

const block = await erpc.ethereum.rpc
  .eth_getBlockByNumber('latest', false)
  .send()

const avalancheBlock = await erpc.avalanche.rpc
  .eth_getBlockByNumber('latest', false)
  .send()

const pChainHeight = await erpc.avalanche.pChain.getHeight().send()
const xChainHeight = await erpc.avalanche.xChain.getHeight().send()
const indexedTransaction = await erpc.avalanche.index.xChainTransactions
  .getContainerByID({ id: transactionId })
  .send()
```

## Subscriptions

```ts
const heads = await erpc.ethereum.subscriptions.subscribe(
  'newHeads',
  (header) => console.log(header),
)
const slots = await erpc.solana.subscriptions.slotSubscribe(
  (update) => console.log(update), // { slot: 434500002, parent: 434500001, root: 434499970 }
)

await new Promise((resolve) => setTimeout(resolve, 10_000))
await heads.unsubscribe()
await slots.unsubscribe()
erpc.close()
```

`erpc.close()` ends the WebSocket connections and every subscription. HTTP calls still work
after it. So does a new subscription, which opens a new connection: call `close` again when
you no longer need it.

End a subscription that you no longer need. Until `unsubscribe` or `close`, notifications
keep arriving even when your program does not read them.

Subscriptions need Node.js 22 or later, or a WebSocket class in the `webSocket` setting, such
as that of the `ws` package. The class of `ws` works as it is, but its types name events of
their own, so it needs a cast:

```ts
import { createErpcClient } from '@elsoul/erpc-sdk'
import WebSocket from 'ws' // npm install ws @types/ws

const erpc = createErpcClient({
  apiKey: process.env.ERPC_API_KEY!,
  webSocket: WebSocket as never,
})
```

A subscription ends with its connection, and the client does not subscribe again by
itself. `heads.closed` is a promise that resolves when the subscription ends: after
`unsubscribe`, after `close`, or when the connection is lost. From 0.19.0 on, `heads.lost` is
then `true` only if the connection was lost, so that you know whether to subscribe again. From
0.20.0 on, `heads.error` is then the `ErpcTransportError` that says why. Otherwise it is
absent.

To wait for one notification, wait for `closed` too. If the subscription ends first, no
notification comes:

```ts
let next = (_slot: number) => {}
const updates = await erpc.solana.subscriptions.slotSubscribe(({ slot }) => next(slot))

const slot = await Promise.race([
  new Promise<number>((resolve) => { next = resolve }),
  updates.closed,
])
if (slot !== undefined) console.log('Slot', slot)
else console.error(updates.error?.message ?? 'The subscription has ended')
await updates.unsubscribe()
```

Solana has `accountSubscribe` and `transactionSubscribe`, and from 0.19.0 on
`programSubscribe`, `logsSubscribe`, `signatureSubscribe`, `slotSubscribe`, and
`rootSubscribe`.

`logsSubscribe` takes `'all'`, `'allWithVotes'`, or `{ mentions: [address] }` for the
transactions that mention an address. `programSubscribe` takes the address of a program. Its
options have the filters of `getProgramAccounts`, such as these for the token accounts of one
mint:

```ts
const logs = await erpc.solana.subscriptions.logsSubscribe(
  { mentions: [address] },
  ({ value }) => console.log(value.signature, value.logs),
  { commitment: 'confirmed' },
)
const tokenAccounts = await erpc.solana.subscriptions.programSubscribe(
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  ({ value }) => console.log(value.pubkey, value.account.lamports),
  {
    commitment: 'confirmed',
    encoding: 'base64',
    filters: [{ dataSize: 165 }, { memcmp: { offset: 0, bytes: mint } }],
  },
)
```

`signatureSubscribe` gives the result of one transaction, and then the subscription ends by
itself. A transaction that is never processed has no result, so set a limit:

```ts
const confirmation = await erpc.solana.subscriptions.signatureSubscribe(
  signature,
  ({ value }) => console.log(value.err === null ? 'Succeeded' : value.err),
)
const limit = setTimeout(() => erpc.close(), 60_000)
await confirmation.closed
clearTimeout(limit)
```

The listeners of `accountSubscribe` and `transactionSubscribe` get `unknown` until you name a
type. From 0.19.0 on, the package has one for accounts:

```ts
import type { SolanaAccountNotification } from '@elsoul/erpc-sdk'

const account = await erpc.solana.subscriptions.accountSubscribe(
  address,
  ({ value }: SolanaAccountNotification) => console.log(value.lamports),
  { commitment: 'confirmed', encoding: 'base64' },
)
```

For any other Solana subscription, call `rawSubscribe` with the names of its two methods,
such as `rawSubscribe('slotsUpdatesSubscribe', [], 'slotsUpdatesUnsubscribe', listener)`.

## Account data

ERPC does not accept an RPC key for account data, so `erpc.usage` fails with HTTP 401 on a
client that has one. Use a key from [Settings > API keys](https://dashboard.erpc.global/en/user/settings/api-keys),
which starts with `erpcat_`, in a Cloud client. It cannot receive or retain refresh
credentials:

```ts
import { createErpcCloudClient } from '@elsoul/erpc-sdk'

const cloud = createErpcCloudClient({ accessToken: process.env.ERPC_ACCOUNT_KEY! })
const usage = await cloud.usage.getMonthlyApiKeyUsage({ yearMonth: '2026-08' })
```

The server does not have the routes of `cloud.catalog`, `cloud.credit`, and
`cloud.resources` yet, so those calls fail.

Catalog, credit, and resource results are projected onto documented public
fields. Interactive login and operating-system keychain storage belong to
the ERPC command-line client.

## Named result types and exact integers

On Solana, Ethereum and Avalanche, most results have the type `JsonValue`.
`createTypedErpcClient` returns the same client with the documented fields named:

```ts
import { createTypedErpcClient } from '@elsoul/erpc-sdk'

const erpc = createTypedErpcClient({ apiKey })

const transaction = await erpc.solana.rpc.getTransaction(signature).send()
console.log(transaction?.meta?.fee)
```

A field the type does not name stays readable as `JsonValue`. The other EVM chains
have these result types in both clients.

AvalancheGo writes most integers of its own APIs, such as the P-Chain API, as text.
From `0.18.0` on, their results are named too, so the types say which ones:

```ts
const { validators } = await erpc.avalanche.pChain.getCurrentValidators({}).send()
const stake = validators.reduce((sum, { weight }) => sum + BigInt(weight), 0n)
```

`send()` reads JSON as `JSON.parse` does, so an integer over 2^53 - 1 is rounded.
`sendExact()` returns it as a `bigint` and every other number as a `number`:

```ts
const { value } = await erpc.solana.rpc.getSupply().sendExact()
const total = BigInt(value.total) // exact
```

Every JSON-RPC call and batch has it, over HTTP and WebSocket. Bitcoin, NEAR, Sui
and the TRON HTTP API (`erpc.tron.wallet` and `erpc.tron.walletSolidity`, whose
numbers are `TronJsonNumber`) are exact from `send()` already. `erpc.tron.rpc` is
not: use `sendExact()` there too. The notifications of a subscription round as
`send()` does.

## Raw methods

The typed catalogs track methods available from ERPC. The raw API provides
forward compatibility with newly introduced server methods:

```ts
const result = await erpc.solana.rpc
  .raw<MyResult>('futureMethod', [{ enabled: true }])
  .send()
```

## Documentation

- [Complete guide](https://github.com/elsoul/erpc-sdk#readme)
- [Solana transaction v1 guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/solana-v1.md)
- [Method availability](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md)
- [Roadmap](https://github.com/elsoul/erpc-sdk/blob/main/ROADMAP.md)
- [Security policy](https://github.com/elsoul/erpc-sdk/blob/main/SECURITY.md)

## License

The package combines original ERPC SDK source under [MIT](https://github.com/elsoul/erpc-sdk/blob/main/LICENSE)
with the adapted Sui projection under [Apache-2.0](./LICENSES/Apache-2.0.txt)
and the private Timestamp projection under
[BSD-3-Clause](./LICENSES/BSD-3-Clause-Google-Protobuf.txt). The aggregate
package expression is `MIT AND Apache-2.0 AND BSD-3-Clause`; see
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for source pins and the
component mapping.
