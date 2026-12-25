# ERPC SDK for Ruby

Synchronous Ruby client for ERPC. It covers 18 chain families:
Solana, Ethereum, Avalanche C/P/X, Bitcoin, Base and ten other EVM chains, NEAR,
TRON, and Sui. It also has indexed data, analytics, WebSocket subscriptions,
account usage, and scoped Cloud reads.

```bash
gem install erpc-sdk -v 0.20.0
```

Ruby 3.1 or newer is required. From 0.19.0 on, the gem takes a range of versions of
`base64` and `bigdecimal`, and the ones that Ruby 3.1 brings are enough. Local Mayan
unsigned construction uses the native gem `digest-keccak`. From 0.18.1 on, Ruby 3.4 or
newer loads it with the first `prepare_source_swap` or `build_local_unsigned`, and a
missing or broken copy raises `LoadError` there.

This guide describes version `0.20.0`.

## Quick start

`ERPC_API_KEY` is an RPC key. Create it in the dashboard under
[Settings > RPC keys](https://dashboard.erpc.global/en/user/settings/rpc-keys). A key from
Settings > API keys starts with `erpcat_`. It is for ERPC AI and account data, and the
RPC endpoints refuse it with HTTP 401.

```ruby
require "erpc_sdk"

begin
  erpc = ERPC::Client.new(api_key: ENV.fetch("ERPC_API_KEY"))

  slot = erpc.solana.rpc.get_slot.send
  chain_id = erpc.ethereum.rpc.eth_chain_id.send
  avalanche_chain_id = erpc.avalanche.rpc.eth_chain_id.send
  p [slot, chain_id, avalanche_chain_id] # [434500000, "0x1", "0xa86a"]
ensure
  erpc&.close
end
```

A method call creates a request, and `send` sends it. From 0.19.0 on, a request that you print
says so. A Solana slot is an `Integer`. A number from an EVM chain is a hex string:
`Integer(chain_id)` reads it.

From 0.19.0 on, `ERPC::Client.new` takes every option of `ERPC::ClientConfig`, such as
`timeout: 10`. Every version takes a configuration:
`ERPC::Client.new(ERPC::ClientConfig.new(api_key: "…"))`.

Each method has a snake_case name, such as `get_slot` and `eth_chain_id`. On Solana,
Ethereum, and Avalanche, the wire names (`getSlot`, `eth_chainId`) are methods too. On every
chain with JSON-RPC, `rpc.request("eth_chainId")` takes either name (before 0.19.0, only the
wire name) and refuses one that is not in the list of the chain, and `rpc.raw(...)` sends any
name as it is.

## Read known Solana accounts

With the client from the quick start, put your base58 account addresses in
`addresses` and fetch them in one request.

```ruby
accounts = erpc.solana.rpc.get_multiple_accounts(
  addresses, { "encoding" => "base64", "commitment" => "confirmed" }
).send
puts accounts.fetch("context").fetch("slot")
p accounts.fetch("value")
```

The result preserves address order, including a null entry for a missing
account. For program or token-account discovery, see the
[Agave v4.5 migration guide](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#solana-account-reads-on-agave-v45).

## Bitcoin, Base, the other EVM chains, NEAR, TRON, and Sui

```ruby
erpc = ERPC::Client.new(api_key: ENV.fetch("ERPC_API_KEY"))

block = erpc.polygon.rpc.eth_get_block_by_number("latest", false).send
height = erpc.bitcoin.rpc.get_block_count.send # 929000
account = erpc.near.rpc.view_account("alice.near", ERPC::NearBlockReference.final).send
puts account.amount # 5000000000000000000000000, a String in yoctoNEAR: 5 NEAR
tron_block = erpc.tron.wallet.get_now_block.send
info = erpc.sui.grpc.get_service_info.send
```

| Namespace | Methods |
| --- | --- |
| `erpc.base.rpc`, `erpc.base.subscriptions` | [47 of the 53 Ethereum methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#base-and-other-evm-chains) and WebSocket subscriptions |
| `erpc.arbitrum.rpc`, `.polygon`, `.bsc`, `.optimism`, `.kaia`, `.soneium`, `.monad`, `.hyperliquid`, `.arc`, `.robinhood` | [29 to 56 methods for each chain](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#base-and-other-evm-chains) |
| `erpc.bitcoin.rpc` | [29 methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#bitcoin-near-and-tron) |
| `erpc.near.rpc` | [19 wire methods as 28 typed calls](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#bitcoin-near-and-tron) |
| `erpc.tron.rpc`, `.wallet`, `.wallet_solidity` | [24 JSON-RPC methods and 14 HTTP API methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#bitcoin-near-and-tron) |
| `erpc.sui.grpc` | [19 gRPC-Web methods](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#sui) |

These lists are new in `0.15.0`. Earlier releases have three to
twelve reads for each of these chains.

- A call is sent when you call `.send`. The JSON-RPC namespaces also have
  `request`, `raw`, and `batch`. A batch holds at most 100 calls, or 256 on Base.
- Methods that submit a transaction take one you have already signed and send it
  once.
- Bitcoin and NEAR numbers are exact: an `Integer`, or a `BigDecimal` when the
  number has a fraction.
- `NearBlockReference` is one of `.final`, `.optimistic`, `.height(value)`, and
  `.from_hash(value)`.
- To use your own node, set `<chain>_rpc`, `tron_http` for the TRON HTTP API, or
  `sui_grpc_web`.

The Sui client has no dependency. Its source attribution and license texts are in
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md), `LICENSES/Apache-2.0.txt`, and
`LICENSES/BSD-3-Clause-Google-Protobuf.txt`. The original MIT license remains
unchanged.

## Dedicated RPC endpoints (introduced in 0.8.0)

> **Warning:** For your own node, set `<chain>_rpc`, such as `solana_rpc`. Do not put its
> URL in `endpoint` or in a `<chain>_endpoint` setting. The SDK sends your ERPC API key to
> the URL in those settings, on most chains as `?api-key=` in the URL. They only select
> another ERPC host. A `<chain>_rpc` URL never receives the key.

Supply a full HTTP(S) JSON-RPC URL to use a customer-owned node without an
eRPC API key. The URL path and query are sent exactly as provided. Direct URLs
are final HTTP request targets; the Ruby adapter does not follow redirects.

```ruby
config = ERPC::ClientConfig.new(
  ethereum_rpc: ERPC::RpcEndpointConfig.new(
    http_url: "https://node.example/rpc/customer?token=..."
  )
)
erpc = ERPC::Client.new(config)
```

An independent WebSocket URL enables subscriptions. Scoped headers apply to
direct HTTP requests for that RPC endpoint.

```ruby
config = ERPC::ClientConfig.new(
  ethereum_rpc: ERPC::RpcEndpointConfig.new(
    http_url: "https://node.example/rpc",
    websocket_url: "wss://ws.example/socket?token=...",
    headers: { "authorization" => "Bearer node-token" }
  )
)
```

## Errors and timeouts

`timeout` is the longest time in seconds that a call waits for the network: to connect, to
send, and for each part of the answer. Without this setting it is 30.

```ruby
erpc = ERPC::Client.new(api_key: ENV.fetch("ERPC_API_KEY"), timeout: 10)
begin
  puts erpc.solana.rpc.get_slot.send
rescue ERPC::HttpError => e
  warn "HTTP #{e.status} #{e.reason}"
rescue ERPC::TimeoutError => e # before TransportError, which is its parent class
  warn "No answer in #{e.timeout} seconds"
rescue ERPC::TransportError => e
  warn "No connection: #{e.reason}"
rescue ERPC::JsonRpcError => e
  warn "#{e.code} #{e.message} #{e.data}"
end
```

To limit the time of one call as a whole, use `Timeout.timeout`. It raises `Timeout::Error`:

```ruby
slot = Timeout.timeout(2) { erpc.solana.rpc.get_slot.send }
```

A method has no option for this. `get_slot(timeout: 2)` sends `timeout` to the node as a
parameter, and the node may ignore it.

- **HTTP 400:** usually the chain does not serve the method. Do not repeat the call. Check the
  name in the [method list](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md), and
  then the arguments.
- **HTTP 401, 402, or 403:** ERPC refused the call because of the key or the account. Check
  in the [dashboard](https://dashboard.erpc.global) that the key is an RPC key and has not
  expired, that it allows your IP address and origin, and that your account is active and has
  tokens left. The same cause can have a different status, and other words in `reason`,
  on another chain.
- **WebSocket:** a subscription that cannot connect fails with `ERPC::TransportError`. From
  0.19.0 on, its `http_status` is the HTTP status when the endpoint refused the connection,
  such as 401 for a wrong key. When there was no answer, `http_status` is `nil` and `reason`
  says why, if it is known.
- **A WebSocket that the server closes:** from 0.20.0 on, the error of its calls and its
  subscriptions says why. `close_code` is the code, and the message has the reason, such as
  `ERPC WebSocket connection closed with code 1008: The API key is no longer valid, or no
  longer allowed from this address or origin`. The code 1008 means that the key, the account,
  or a limit does not allow the connection, so read the reason before you subscribe again.
  `close_code` is `nil` when the connection was cut off.
- **Quotes and swaps:** `SwapQuoteError`, `SwapExecutionError`, and `BridgeError` are
  subclasses of `ERPC::Error`, like the errors above. Their `code` says what is wrong. From
  0.19.0 on, the message names the field of a quote request that is not valid.

[Error handling](https://github.com/elsoul/erpc-sdk#error-handling) lists each `reason` and
says when a request may have arrived.

## Connections

From 0.19.0 on, a client keeps its connections to ERPC open and uses them again. This includes
the host that you set as `endpoint`. Create one client and share it between threads: calls at the
same time use separate connections. A connection is not used again after 30 idle seconds, and at
most 20 idle ones are kept for each host. A forked process opens its own. `close` ends the idle
connections and the subscriptions. After it, an HTTP call still works and opens a connection of
its own, but a new subscription fails with `ERPC::TransportError`. In a signal handler, close the
client in a thread, because Ruby does not allow a lock there:
`trap("INT") { Thread.new { erpc.close } }`.

A call to your own node, which you set with `<chain>_rpc`, opens a connection each time. To keep
those open too, name every such host in `keep_open:`, which is new in 0.19.0. The scheme, the
host, and the port of a URL count. An adapter that you pass keeps nothing else open, so name the
hosts of ERPC too:

```ruby
# All hosts of ERPC. `edge` serves Solana, Ethereum, and Bitcoin, `ava-rpc` Avalanche,
# `solana-rpc` erpc.account, and `user-api` erpc.usage.
hosts = %w[
  edge ava-rpc solana-rpc user-api base arbitrum polygon bsc optimism kaia soneium monad
  hyperliquid arc robinhood tron near sui
].map { |name| "https://#{name}.erpc.global" }

adapter = ERPC::NetHttpAdapter.new(keep_open: [*hosts, "https://node.example"])
erpc = ERPC::Client.new(config, http_adapter: adapter)
```

If a node closes a kept connection in the moment of a call, that call fails with the reason
`closed`, and the SDK does not send it again. So name only nodes that keep idle connections for
more than 30 seconds. `erpc.close` leaves your adapter alone; `adapter.close` ends its idle
connections.

## Offline token catalog

The gem bundles a generated token catalog for Ethereum, Solana, and Avalanche
C-Chain. Lookups are synchronous and offline: they do not need a client, API
key, registry checkout, JSON parsing, or network access.

```ruby
require "erpc_sdk"

ethereum_usdc = ERPC::TokenCatalog.find_token_deployments_by_symbol(
  ERPC::TokenChainIDs::ETHEREUM_MAINNET,
  "USDC"
).first
native_sol = ERPC::TokenCatalog.get_native_token_deployment(
  ERPC::TokenChainIDs::SOLANA_MAINNET
)

puts ethereum_usdc.fetch(:decimals) # 6
puts native_sol.fetch(:symbol)      # SOL
puts ERPC::Tokens::Ethereum.fetch(:USDC) # opaque deployment ID
```

Deployment records include their flattened asset identity, chain ID, symbol,
decimals, standard, address, lifecycle status, and replacement reference. Use
`list_token_deployments(chain_id: ..., stable_currency: ...)` to filter while
keeping legacy, winding-down, and retired records visible. The canonical
registry and its evidence are documented in the [token catalog registry
README](https://github.com/elsoul/erpc-sdk/blob/main/registry/README.md).

## Offline token rankings

The gem also bundles the generated token-ranking snapshot. Ranking metadata
uses the exact `schema_version`, `metric`, `as_of`, `content_digest`,
`status`, `coverage`, and `source_ids` fields from the registry, and all
nested values are frozen. Read the bundled metadata for the current `status`,
`metric`, `as_of`, `content_digest`, and `coverage` before presenting a result
as current; the metadata is the source of truth for whether rows are available
and how much coverage they represent.

```ruby
rankings = ERPC::TokenRankings.list_token_rankings(
  ERPC::TokenChainIDs::ETHEREUM_MAINNET
)
puts ERPC::TokenRankings::TOKEN_RANKINGS_METADATA.fetch(:status)
puts rankings.length
```

`list_token_rankings` matches the complete chain ID exactly. Empty, unknown,
and special strings return the same frozen empty array. It never performs
network I/O, reads the current clock, or filters by observation time.

When a reviewed snapshot is populated, the approved native metric represents
total supply multiplied by the direct native-pool price. It does not represent
circulating market capitalization. Coverage remains explicit in metadata and
may be `partial`; unavailable observations stay out of ranked rows rather than
being treated as zero.

## Offline DEX and pool catalog

The gem has a generated DEX deployment, pool, and native/wrapped
token catalog. These lookups are synchronous and offline, and the returned
records are frozen.

```ruby
pool = ERPC::DexCatalog.get_pool_definition("pool-0001")
puts pool.fetch(:address)
puts ERPC::Dexes::Ethereum.fetch(:UNISWAP_V2)
puts ERPC::Pools::AvalancheC.fetch(:LFJ_LEGACY_WAVAX_USDC)

matches = ERPC::DexCatalog.find_pool_definitions_by_pair(
  ERPC::DexChainIDs::SOLANA_MAINNET,
  "deployment-0013",
  "deployment-0006"
)
```

The catalog currently contains Uniswap V2 on Ethereum and LFJ legacy
constant-product on Avalanche C-Chain, plus lookup-only Orca Whirlpools and
Raydium CLMM records on Solana. Pair lookup is unordered and returns stable
pool-ID order. `get_native_wrap_definition` accepts a native token deployment
ID and returns its chain-bound wrapped deployment.

## RPC-only swap quotes

`erpc.swap.quote_exact_input` performs an exact-input quote for the two EVM
constant-product pools through the client's configured RPC transports. It
reads the factory, pool, reserves, and block snapshot using the EIP-1898 block
hash selector, validates the final headers, and computes the result locally.
Amounts and block quantities are decimal strings; no hosted aggregator or
additional API is required.

```ruby
quote = erpc.swap.quote_exact_input(
  chainId: ERPC::DexChainIDs::ETHEREUM_MAINNET,
  poolDefinitionId: ERPC::Pools::Ethereum.fetch(:UNISWAP_V2_USDC_WETH),
  inputTokenDeploymentId: ERPC::Tokens::Ethereum.fetch(:WETH),
  outputTokenDeploymentId: ERPC::Tokens::Ethereum.fetch(:USDC),
  amountIn: "1000000000000000000"
)

puts quote.fetch("amountOut")
```

Two pools have quotes: `ERPC::Pools::Ethereum.fetch(:UNISWAP_V2_USDC_WETH)` and
`ERPC::Pools::AvalancheC.fetch(:LFJ_LEGACY_WAVAX_USDC)`. The other pools of the catalog are
for lookup only. `ERPC::DexChainIDs` is not a list of the chains with quotes: it has the chains
of the catalog, and the Solana pools there have no quotes. On any other chain, such as Base, a
quote fails with `SwapQuoteError` and the code `SWAP_UNSUPPORTED_CHAIN`. To quote ETH, pass
WETH: the token `ERPC::Tokens::Ethereum.fetch(:ETH)` fails with
`SWAP_UNSUPPORTED_TOKEN_STANDARD`. Transport, timeout, and JSON-RPC errors keep their own
class.
Transaction building, signing, sending, route search, native wrapping, and
cross-chain bridging are outside this quote API.

## Unsigned swap preparation and simulation

For the reviewed Ethereum Uniswap V2 and Avalanche LFJ V1 pools, the client
can prepare an unsigned ERC-20-to-ERC-20 router call and simulate it against a
fresh RPC snapshot. The methods use the selected dedicated chain transport
when one is configured.

```ruby
request = {
  chainId: ERPC::DexChainIDs::ETHEREUM_MAINNET,
  poolDefinitionId: ERPC::Pools::Ethereum.fetch(:UNISWAP_V2_USDC_WETH),
  inputTokenDeploymentId: ERPC::Tokens::Ethereum.fetch(:WETH),
  outputTokenDeploymentId: ERPC::Tokens::Ethereum.fetch(:USDC),
  amountIn: "1000000000000000000",
  sender: "0x1111111111111111111111111111111111111111",
  recipient: "0x2222222222222222222222222222222222222222",
  slippageBps: 50,
  deadline: (Time.now.to_i+300).to_s
}

preparation = erpc.swap.prepare_exact_input_swap(request)
simulation = erpc.swap.simulate_exact_input_swap(request)
puts preparation.fetch("minimumAmountOut")
puts simulation.fetch("amountOut")
```

The preparation contains a chain-bound transaction envelope. Convert its
fields to the wallet library's native request type and convert the CAIP-2
`chainId` separately when that library expects a numeric network ID:

```ruby
envelope = preparation.fetch("transaction")
wallet_request = {
  chain_id: Integer(envelope.fetch("chainId").delete_prefix("eip155:")),
  from: envelope.fetch("from"),
  to: envelope.fetch("to"),
  data: envelope.fetch("data"),
  value: envelope.fetch("value")
}
```

The SDK never creates approval calldata, changes allowances, signs, or sends
the envelope. Simulation checks the input-token allowance before calling the
router and validates the returned amounts. `SwapExecutionError#code` exposes
stable execution codes such as `SWAP_INSUFFICIENT_ALLOWANCE`,
`SWAP_SIMULATION_REVERTED`, and `SWAP_INVALID_SIMULATION`; transport and
non-revert JSON-RPC errors retain their native classes.

For Solana v1 transactions, pass numeric `maxSupportedTransactionVersion` in
the request options for `get_transaction` and `get_block`. Responses remain
opaque Ruby hashes: v1 values include `transaction.message.transactionConfig`,
legacy and v0 values omit that field, and unrelated response fields are
preserved. For serialized transactions larger than 1232 bytes, pass the exact
base64 payload with `"encoding" => "base64"` to `send_transaction` or
`simulate_transaction`; the SDK forwards the request and response unchanged.
See the [Solana v1 guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/solana-v1.md).

## Optional Mayan Swift v2 bridge (introduced in 0.8.0)

`MayanSwiftV2BridgeClient` is an explicit standalone adapter for the reviewed issued EURC
routes between Ethereum mainnet and Solana mainnet. Native USDC and the local builder need
version `0.9.0` or later.

From 0.18.1 on, `require "erpc_sdk"` does not load the adapter on Ruby 3.4 or newer. Ruby
loads it when your program first uses it. Add `require "erpc_sdk/bridge_local"` to load it
at the start in these cases:

- A server forks, and its processes should share the code.
- The first use is in a signal handler, where Ruby cannot load it.
- The program cannot load files later, for example after `chroot`, or it freezes `ERPC`.

The adapter does not
attach to `ERPC::Client`, inherit eRPC credentials or headers, or make any
request during construction. Configure the Mayan builder and Explorer
endpoints separately when needed:

```ruby
bridge = ERPC::MayanSwiftV2BridgeClient.new(
  builder_endpoint: "https://tx-builder.mayan.finance",
  explorer_endpoint: "https://explorer-api.mayan.finance/v3",
  http_adapter: ERPC::NetHttpAdapter.new
)

quotes = bridge.quote_exact_input(
  {
    "sourceChainId" => ERPC::TokenChainIDs::ETHEREUM_MAINNET,
    "destinationChainId" => ERPC::TokenChainIDs::SOLANA_MAINNET,
    "sourceTokenDeploymentId" => "deployment-0011",
    "destinationTokenDeploymentId" => "deployment-0013",
    "amountIn" => "100000000",
    "slippageBps" => 50
  }
)
```

The adapter exposes `quote_exact_input`, `build_unsigned`, and `get_status`.
Builds return unsigned, structurally checked provider transactions and an
Ethereum allowance description; the SDK does not approve, sign, broadcast,
submit, cancel, refund, or claim settlement verification. Provider source
swaps use Mayan's disclosed internal USDC path (and Jupiter v6 for Solana
source EURC orders), while native USDC uses direct forwarding with no source
swap or Jupiter dependency. This optional adapter is separate from the SDK's configured
RPC-only swap helpers. Native USDC Ethereum builds use the reviewed
`0xe4269fc4` selector. The defaults are `https://tx-builder.mayan.finance` for
quote/build and `https://explorer-api.mayan.finance/v3` for indexed status; set
`builder_endpoint` and `explorer_endpoint` to customize them. The
`builder_api_key` is build-only and is never sent to quote or Explorer. The
local default guard can be bypassed with `allow_unauthenticated_build: true` at
any configured endpoint, including the default endpoint; this only permits a
request and does not change provider authentication. It is never an eRPC
credential.
`BridgeError#code` provides stable secret-free errors.

Select native USDC with its exact deployment IDs:

```ruby
quotes = bridge.quote_exact_input(
  {
    "sourceChainId" => ERPC::TokenChainIDs::ETHEREUM_MAINNET,
    "destinationChainId" => ERPC::TokenChainIDs::SOLANA_MAINNET,
    "sourceTokenDeploymentId" => "deployment-0008",
    "destinationTokenDeploymentId" => "deployment-0010",
    "amountIn" => "100000000",
    "slippageBps" => 50
  }
)
```

### Local unsigned Mayan construction

The gem also has explicit keyless local construction for the
four reviewed native EURC and USDC routes. It keeps the hosted quote unchanged,
fetches the EURC source-swap instructions when required, reads only the
matching caller-configured source RPC, and returns an unsigned EVM or Solana
transaction. It never loads keys, signs, approves, submits, or falls back to
the hosted `/build` endpoint.

```ruby
bridge = ERPC::MayanSwiftV2BridgeClient.new(
  local_build: {
    source_swap_endpoint: "https://price-api.mayan.finance/v3",
    ethereum_rpc: ERPC::RpcEndpointConfig.new(
      http_url: "https://ethereum.example/rpc",
      headers: { "authorization" => "Bearer node-token" }
    )
  }
)

context = {
  "quote" => quote,
  "swapperAddress" => "0x1111111111111111111111111111111111111111",
  "destinationAddress" => "HQhyrHjgq5ftgsibxdUwLvDZ5HT4c9bNuBWJMmZvTd5b",
  "orderNonce" => "0x00112233445566778899aabbccddeeff"
}
plan = bridge.prepare_source_swap(context)
unsigned = bridge.build_local_unsigned(context.merge("sourceSwapPlan" => plan))
```

`orderNonce` is caller-supplied public entropy and must be a fresh lowercase
`0x` plus 32 hexadecimal digits. A local build requires the configured RPC for
the source chain; RPC headers stay on that RPC request and are never forwarded
to Mayan. The returned validation fields describe structural construction and
do not claim provider-signature verification, signing, or settlement.

For an EURC order, Mayan first swaps the EURC into USDC on the source chain, by a route that
it chooses. The SDK takes every route whose loss it can bound:

- Exactly `amountIn` leaves your wallet, the USDC goes into the order, and nobody but your
  wallet signs.
- The build compares the least USDC of the swap with a price from the source chain:
  Chainlink on Ethereum, Pyth on Solana. It may be below that price by the slippage of your
  quote and one percent more. To set the limit yourself, give the build the key
  `minimumSourceUsdcAmount`, in base units of USDC (6 decimals). No price is read then.
- A transaction from Solana fails as a whole when your wallet would hold less SOL, EURC, or
  USDC after it than expected. So build again when you have moved funds in between.

An EURC order from Ethereum must be on chain within about five minutes after
`prepare_source_swap`, because its route has a deadline of its own. A local step also
refuses a quote of any route that could lock your tokens for more than a day, or whose
refund would take too much out of the order. An EURC order that nobody fills comes back as
USDC, not as EURC, on the source chain.

When a step refuses and you can do something about it, `error.reason` says why, for example
`minimum-too-low` or `insufficient-balance`. The
[contract](https://github.com/elsoul/erpc-sdk/blob/main/registry/bridge-local-spec.md#error-and-boundary-contract)
lists all the reasons and what helps.

## Wallets, signing, and Mayan authentication

The Ruby SDK does not load wallet or private-key material and does not sign
transactions. `sender`, `from`, `swapperAddress`, and `feePayer` are public
addresses; ERPC API keys, direct-RPC headers, and Mayan service keys authenticate
services and are not signer keys. Swap preparation and Mayan builds return
unsigned data. After an application-owned wallet signs it, submit the
serialized bytes through the selected ERPC RPC method; the SDK performs that
RPC request and does not perform cryptographic signing. Approval policy, fees,
nonces or blockhashes, review, and confirmation remain in the caller's wallet
flow.

See the [common wallet and signing responsibilities](https://github.com/elsoul/erpc-sdk/blob/main/README.md#wallets-and-signing)
and the [TypeScript examples for signing and broadcast](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md)
for worked external-wallet flows. The TypeScript examples are consumer
integrations and do not add runtime dependencies to this Ruby gem.

Mayan's [official quote API documentation](https://docs.mayan.finance/integration/quote-api#api-key)
and the [pinned transaction-builder authentication guidance](https://github.com/mayan-finance/tx-builder/blob/e966f16a155cd9091b02ef5d9b91c3f837c228ad/README.md#authentication)
describe the provider key as optional. Ruby applies a local safety guard:
`build_unsigned` requires a separate `builder_api_key` unless the caller
explicitly sets `allow_unauthenticated_build: true`. That option permits a
keyless request to the configured or default builder endpoint; it grants no
permission at the provider. The builder key is sent only to `/build`, never to
`/quote` or Explorer, and is never reused as an ERPC credential.

In the anonymous recheck at 2026-09-17 11:27 UTC, four EURC/USDC quotes returned
HTTP 200 and four hosted builder requests returned HTTP 401. This dated
observation records the current provider discrepancy and does not establish a
universal or permanent key requirement; the deployed provider revision is
unknown, and no authenticated build or funds evidence was collected.

## Namespaces

| Namespace | Purpose |
| --- | --- |
| `erpc.solana.rpc` | Standard Solana JSON-RPC |
| `erpc.solana.das` | Indexed assets and tokens |
| `erpc.solana.history` | Address transactions and transfers |
| `erpc.solana.leaders` | Leader slots and validator information |
| `erpc.solana.analytics` | Epoch, slot, program, and TPS analytics |
| `erpc.solana.subscriptions` | Enhanced WebSocket subscriptions |
| `erpc.ethereum.rpc` | Standard Ethereum JSON-RPC |
| `erpc.ethereum.subscriptions` | Ethereum WebSocket subscriptions |
| `erpc.avalanche.rpc` | Avalanche C-Chain EVM-compatible JSON-RPC |
| `erpc.avalanche.subscriptions` | Avalanche C-Chain WebSocket subscriptions |
| `erpc.avalanche.avax` | C-Chain AVAX atomic transaction API |
| `erpc.avalanche.x_chain` | X-Chain API |
| `erpc.avalanche.p_chain` | P-Chain API |
| `erpc.avalanche.proposer_vm` | P-Chain proposer VM API |
| `erpc.avalanche.info` | Network upgrade information |
| `erpc.avalanche.index` | C/P/X block and X transaction indexes |
| `erpc.account` | Token balance |
| `erpc.usage` | Masked monthly API-key usage; needs an account key |

The gem has the method names of each chain, such as `ERPC::SOLANA_RPC_METHODS` and
`ERPC::BASE_RPC_METHODS`, so `ERPC::BASE_RPC_METHODS.include?("eth_getLogs")` says whether
Base has a method. The lists have the wire names: look for `eth_getLogs`, not for
`eth_get_logs`. Ethereum and Avalanche C-Chain have two lists each, so look in both:
`ERPC::ETHEREUM_RPC_METHODS`, and `ERPC::ETHEREUM_EXTRA_RPC_METHODS` or
`ERPC::AVALANCHE_EXTRA_RPC_METHODS`.
[Find a method](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#find-a-method)
has the names of the lists.

`avalanche_endpoint` defaults to `https://ava-rpc.erpc.global` and can be
overridden independently. C-Chain calls use the HTTP route `/ava/ext/bc/C/rpc`,
native calls `/ava`, and subscriptions the WebSocket route `/ava-ws`.
Native methods use named Hash parameters and Index calls use
explicit chain/container paths. Native and Index batches are rejected locally;
use `raw` with an exact wire method name for forward compatibility.

```ruby
p_height = erpc.avalanche.p_chain.get_height.send
indexed_tx = erpc.avalanche.index.x_chain_transactions
  .get_container_by_id(id: transaction_id)
  .send
```

## Batch requests

```ruby
results = erpc.solana.rpc.batch([
  { method: "getSlot", params: [] },
  { method: "getBlockHeight", params: [] }
]).send
```

A call in a batch is a Hash with the name of the method and its parameters. The name may be
`getSlot` or `get_slot` (before 0.19.0, only `getSlot`). The SDK sends the batch as one request
and returns the results in the order of the calls.

If one call fails, `send` raises the error of the first call that failed. You do not get the
other answers, and the error does not say which call it was. `send_settled` (introduced in
0.19.0) returns the result or the error of each call instead, in the order of the calls:

```ruby
slot, balance = erpc.solana.rpc.batch([
  { method: "getSlot", params: [] },
  { method: "getBalance", params: ["not an address"] }
]).send_settled

puts "Slot #{slot}" unless slot.is_a?(ERPC::Error)
puts "No balance: #{balance.message}" if balance.is_a?(ERPC::Error)
```

An error in the array is an `ERPC::JsonRpcError` when the node refused that call, and an
`ERPC::InvalidResponseError` when the answer has no result for it. `send_settled` itself raises
only when the request as a whole fails, for example with an HTTP error or a time-out.

Solana, Ethereum, Avalanche, and Base accept at most 256 calls and the other chains 100.
The SDK refuses a larger batch before it sends anything. It also refuses a Solana batch
that mixes an indexed method, such as `getProgramAccounts`, with a standard one, and a
batch in a namespace without batches, such as `erpc.solana.leaders`. It does not check the
method names in a batch.

A call with wrong arguments fails alone on every chain. A method that does not exist fails
alone on Solana, Ethereum, Avalanche, and Base. On the other chains, ERPC refuses the whole
batch with HTTP 400. It also does so on Ethereum, Avalanche, and Base for a few methods that
it does not serve, such as `eth_sign` on Ethereum.

## Subscriptions

```ruby
heads = erpc.ethereum.subscriptions.subscribe("newHeads")
header = heads.next
heads.unsubscribe
```

Solana has `account_subscribe` and `transaction_subscribe`, and from 0.19.0 on
`program_subscribe`, `logs_subscribe`, `signature_subscribe`, `slot_subscribe`, and
`root_subscribe`:

```ruby
slots = erpc.solana.subscriptions.slot_subscribe
p slots.next(timeout: 10) # {"slot" => 434500002, "parent" => 434500001, "root" => 434499970}
slots.unsubscribe
```

`logs_subscribe` takes `"all"`, `"allWithVotes"`, or `{ "mentions" => [address] }` for the
transactions that mention an address. `program_subscribe` takes the address of the program.
Its filters are optional:

```ruby
subscriptions = erpc.solana.subscriptions
logs = subscriptions.logs_subscribe({ "mentions" => [address] }, { "commitment" => "confirmed" })
token_accounts = subscriptions.program_subscribe(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  { "encoding" => "base64",
    "filters" => [{ "dataSize" => 165 }, { "memcmp" => { "offset" => 0, "bytes" => mint } }] }
)
```

`signature_subscribe` gives the result of one transaction, and then ends by itself. A
transaction that is never processed has no result, so set a limit:

```ruby
results = erpc.solana.subscriptions.signature_subscribe(signature)
p results.next(timeout: 60) # {"context" => {"slot" => 434500002}, "value" => {"err" => nil}}
```

For any other Solana subscription, call `raw_subscribe` with the names of its two methods,
such as `raw_subscribe("slotsUpdatesSubscribe", [], "slotsUpdatesUnsubscribe")`.

Subscriptions use a lazy persistent WebSocket connection. `unsubscribe` is
idempotent, and `close` closes all network subscription transports. End a subscription that
you no longer need: until `unsubscribe` or `close`, notifications keep arriving even when your
program does not read them.

A block given to `subscribe` runs on the thread that reads the connection, and may run
before `subscribe` returns. It does not run any more when `unsubscribe` has returned.
`close` waits for it too, but at most a second. The block itself may call `close`, and from
0.19.0 on also `unsubscribe`. A `subscribe` in it fails with `ERPC::TimeoutError`, because
nothing reads the answer while the block runs.

A subscription ends with its connection, and the client does not subscribe again by
itself. `next` and `each` raise `ERPC::TransportError` when the connection is lost, and
[Errors and timeouts](#errors-and-timeouts) says how this error names the reason. After
`unsubscribe` or `close`, and after the result of `signature_subscribe`, `each` returns and
`next` raises `StopIteration`.

## Cloud reads

ERPC does not accept an RPC key for account data, so `erpc.usage` fails with HTTP 401 on
a client that has one. Use a key from
[Settings > API keys](https://dashboard.erpc.global/en/user/settings/api-keys), which starts with
`erpcat_`, in a Cloud client:

```ruby
cloud = ERPC::CloudClient.new(
  ERPC::CloudClientConfig.new(access_token: ENV.fetch("ERPC_ACCOUNT_KEY"))
)

usage = cloud.usage.get_monthly_api_key_usage
```

The server does not have the routes of `catalog`, `credit`, and `resources` yet, so those
calls fail.

Cloud configuration accepts HTTPS endpoints and localhost HTTP endpoints for
testing. It retains only the access token supplied by the caller and does not
implement interactive authorization or refresh-credential storage.

## Safety boundaries

- Credentials are redacted from configuration inspection, public endpoints,
  transport errors, and JSON-RPC error data.
- Requests are attempted once. State-changing calls are never retried.
- REST, JSON-RPC, and caller batch boundaries remain explicit.
- Unknown methods remain available through `raw` without being included in the
  compatibility catalog.
