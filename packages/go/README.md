# ERPC SDK for Go

Context-aware Go client for ERPC. It covers 18 chain families: Solana, Ethereum,
Avalanche C/P/X, Bitcoin, Base and ten other EVM chains, NEAR, TRON, and Sui. It
also has indexed data, analytics, WebSocket subscriptions, account information,
usage, and Cloud APIs.

## Install

```bash
go get github.com/elsoul/erpc-sdk/packages/go@v0.20.0
```

This guide describes `v0.20.0`, which requires Go 1.26 or later.

## Quick start

`ERPC_API_KEY` is an RPC key. Create it in the dashboard under
[Settings > RPC keys](https://dashboard.erpc.global/en/user/settings/rpc-keys). A key from
Settings > API keys starts with `erpcat_`. It is for ERPC AI and account data, and the
RPC endpoints refuse it with HTTP 401.

```go
package main

import (
	"context"
	"fmt"
	"os"

	erpc "github.com/elsoul/erpc-sdk/packages/go"
)

func main() {
	client, err := erpc.NewClient(erpc.Config{APIKey: os.Getenv("ERPC_API_KEY")})
	if err != nil {
		panic(err)
	}
	defer client.Close()

	slot, err := client.Solana.RPC.GetSlot(context.Background())
	if err != nil {
		panic(err)
	}
	chainID, err := client.Ethereum.RPC.ChainID(context.Background())
	if err != nil {
		panic(err)
	}
	avalancheChainID, err := client.Avalanche.RPC.ChainID(context.Background())
	if err != nil {
		panic(err)
	}
	fmt.Println(slot, chainID, avalancheChainID) // 434500000 0x1 0xa86a
}
```

A Solana slot is a `uint64`. A number from an EVM chain is a hex string:
`strconv.ParseUint(chainID, 0, 64)` reads it.

Every network method accepts `context.Context`. The SDK does not
retry a call. `net/http` itself sends a request again when an HTTP/2 endpoint closes the
connection before it handles the request, or resets the request. For a `POST` the SDK
stops this after a few times.

## Read known Solana accounts

With the client from the quick start, put your base58 account addresses in
`addresses` and fetch them in one request. The Go snippet uses `fmt`.

```go
accounts, err := client.Solana.RPC.GetMultipleAccounts(context.Background(), addresses,
    map[string]any{"encoding": "base64", "commitment": "confirmed"})
if err != nil {
    panic(err)
}
fmt.Println(accounts.Context.Slot, len(accounts.Value))
```

The result preserves address order, including a null entry for a missing
account. For program or token-account discovery, see the
[Agave v4.5 migration guide](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#solana-account-reads-on-agave-v45).

## Caller-owned RPC endpoints (introduced in 0.8.0)

> **Warning:** For your own node, set `<Chain>RPC`, such as `SolanaRPC`. Do not put its
> URL in `Endpoint` or in a `<Chain>Endpoint` setting. The SDK sends your ERPC API key to
> the URL in those settings, on most chains as `?api-key=` in the URL. They only select
> another ERPC host. A `<Chain>RPC` URL never receives the key.

Supply a complete HTTP request target for any chain. A direct endpoint can be
used without an eRPC API key; its path and query are sent unchanged. The URL
is the final RPC target: direct HTTP requests do not follow redirects.
Direct HTTP also ignores the supplied `http.Client` cookie jar; add any
intentional `Cookie` value to `RPCEndpointConfig.Headers`.

```go
client, err := erpc.NewClient(erpc.Config{
	EthereumRPC: &erpc.RPCEndpointConfig{
		HTTPURL: "https://node.example/customer/path?token=a%2Fb&region=eu",
	},
})
```

Every other chain also accepts a direct endpoint, without an API key. The target
and its headers stay with the selected chain.

```go
client, err := erpc.NewClient(erpc.Config{
	BitcoinRPC: &erpc.RPCEndpointConfig{
		HTTPURL: "https://bitcoin.example/rpc?region=eu",
	},
	BaseRPC: &erpc.RPCEndpointConfig{
		HTTPURL: "https://base.example/rpc",
	},
})
```

Bitcoin numbers are `json.Number`, and `GetBlockCount` returns an unsigned
integer. Bitcoin methods whose answer depends on the arguments return `any`.

Subscriptions require a separate complete WebSocket target. Endpoint-scoped
headers apply only to that chain's direct HTTP requests.

```go
// import "net/http"

client, err := erpc.NewClient(erpc.Config{
	SolanaRPC: &erpc.RPCEndpointConfig{
		HTTPURL:      "https://solana.example/rpc",
		WebSocketURL: "wss://solana.example/socket",
		Headers:      http.Header{"Authorization": {"Bearer node-token"}},
	},
})
```

For Solana transaction v1 options, response fields, and large base64
transaction forwarding, see the [Solana transaction v1 guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/solana-v1.md).

Printing a configuration or a client shows at most the origin of its URLs. Three
forms do show the key of a configuration, so keep them out of your logs: its
JSON encoding, the verbs `%p` and `%w`, and the printed form of a struct of yours
that holds the configuration, or a pointer to it, in an unexported field.

## Errors and timeouts

A call fails when `Config.Timeout` has passed. Without this setting it is 30 seconds. An
earlier deadline of the context ends the call too, so `context.WithTimeout` sets the limit of
a single call. `errors.Is(err, context.DeadlineExceeded)` is true for both, and since
`v0.19.0` also for the time limits of your own `http.Client`.

```go
client, err := erpc.NewClient(erpc.Config{
	APIKey: os.Getenv("ERPC_API_KEY"), Timeout: 10 * time.Second,
})
if err != nil {
	panic(err)
}
defer client.Close()

ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second) // for this call only
defer cancel()
slot, err := client.Solana.RPC.GetSlot(ctx)
var failure *erpc.Error
switch {
case err == nil:
	fmt.Println(slot)
case errors.Is(err, context.DeadlineExceeded):
	fmt.Println("No answer in time")
case !errors.As(err, &failure):
	fmt.Println(err)
case failure.Status != 0: // the kind ErrorHTTP, or a WebSocket that was refused
	fmt.Println("HTTP", failure.Status, failure.Reason)
case failure.Kind == erpc.ErrorTransport:
	fmt.Println("No connection:", failure.Reason)
case failure.Kind == erpc.ErrorRPC:
	fmt.Println(failure.Code, failure.Message, string(failure.Data))
default:
	fmt.Println(err)
}
```

- **HTTP 400:** usually the chain does not serve the method. Do not repeat the call. Check the
  name in the [method list](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md), and
  then the arguments.
- **HTTP 401, 402, or 403:** ERPC refused the call because of the key or the account. Check
  in the [dashboard](https://dashboard.erpc.global) that the key is an RPC key and has not
  expired, that it allows your IP address and origin, and that your account is active and has
  tokens left. The same cause can have a different status, and other words in `Reason`,
  on another chain.
- **WebSocket:** a subscription that cannot connect fails with the kind `erpc.ErrorTransport`.
  If the endpoint refused the connection, `Status` is the HTTP status, such as 401 for a
  wrong key. Otherwise `Reason` says why, if it is known. Both are new in `v0.19.0`. Since
  `v0.19.0`, `errors.Is(err, context.DeadlineExceeded)` is also true if the connection is not
  open in time, and `errors.Is(err, context.Canceled)` if you cancel the call while it
  connects.
- **A WebSocket that the server closes:** since `v0.20.0`, the error of its calls and its
  subscriptions says why. `CloseCode` is the code, and `Message` has the reason, such as
  `ERPC WebSocket connection closed with code 1008: The API key is no longer valid, or no
  longer allowed from this address or origin`. The code 1008 means that the key, the account,
  or a limit does not allow the connection, so read the reason before you subscribe again.
  `CloseCode` is 0 when the connection was cut off.
- **Quotes and swaps:** `*erpc.SwapQuoteError`, `*erpc.SwapExecutionError`, and
  `*erpc.BridgeError` are types of their own, so `errors.As` with `*erpc.Error` does not
  find them. Their `Code` says what is wrong. Since `v0.19.0`, the text names the field of a
  quote request that is not valid.

[Error handling](https://github.com/elsoul/erpc-sdk#error-handling) lists each `Reason` and
says when a request may have arrived.

## Generic, typed, and batch requests

Each chain has typed methods. They take the context first:

```go
block, err := client.Polygon.RPC.EthGetBlockByNumber(ctx, "latest", false)
height, err := client.Bitcoin.RPC.GetBlockCount(ctx) // 929000
final := erpc.NearFinal
account, err := client.Near.RPC.ViewAccount(ctx, "near", erpc.NearBlockReference{Finality: &final})
fmt.Println(account.Amount) // 5000000000000000000000000, a string in yoctoNEAR: 5 NEAR
tronBlock, err := client.Tron.Wallet.GetNowBlock(ctx)
info, err := client.Sui.GRPC.GetServiceInfo(ctx)
```

The calls of `client.Tron.Wallet` return the JSON of the node as `any`. Decode it into a
struct of your own to read a field, such as the number of a block:

```go
// import "encoding/json"

var block struct {
	Header struct {
		RawData struct{ Number uint64 } `json:"raw_data"`
	} `json:"block_header"`
}
encoded, err := json.Marshal(tronBlock)
if err != nil {
	return err
}
if err := json.Unmarshal(encoded, &block); err != nil {
	return err
}
fmt.Println(block.Header.RawData.Number) // 89000000
```

If you only need the number of the latest TRON block, `client.Tron.RPC.EthBlockNumber(ctx)`
returns it as a hex string.

Six calls of `client.Ethereum.RPC` and `client.Avalanche.RPC` have two names, with and
without `Eth`: `ChainID`, `BlockNumber`, `Call`, `GetBalance`, `GetBlockByNumber`, and
`SendRawTransaction`. Both names send the same request. The other EVM chains have only the
name with `Eth`, so use that one in code for more than one chain.

Every method of the public catalog of `client.Solana.RPC` has a typed method. Generic
access takes any method name:

```go
var health string
err := client.Solana.RPC.Raw(ctx, "getHealth", []any{}, &health)

request := erpc.NewRequest[uint64](client.Solana.RPC.RPCNamespace, "getSlot", []any{})
slot, err := request.Send(ctx)
```

On Solana, Ethereum, and Avalanche, a result you decode into `any` or
`map[string]any` holds each number as a `float64`, which rounds an integer over
2^53. Lamports and token amounts can be that large. Decode into a struct with
integer fields, or into `json.RawMessage`. On the other JSON-RPC chains such a
result holds each number as a `json.Number`, which keeps every digit.

```go
var supply struct {
	Value struct{ Total uint64 }
}
err := client.Solana.RPC.Raw(ctx, "getSupply", []any{}, &supply)
```

A batch is sent as one request and its results are in the order of the calls. Each result
is a `json.RawMessage`:

```go
results, err := client.Ethereum.RPC.Batch(ctx, []erpc.BatchCall{
	{Method: "eth_chainId", Params: []any{}},
	{Method: "eth_blockNumber", Params: []any{}},
})
```

If one call fails, `Batch` returns the error of the first call that failed. You do not
get the other answers, and the error does not say which call it was. `BatchSettled`, new in
`v0.19.0`, sends the same request and returns the result or the error of each call:

```go
calls := []erpc.BatchCall{
	{Method: "getSlot", Params: []any{}},
	{Method: "getBalance", Params: []any{address}},
}
results, err := client.Solana.RPC.BatchSettled(ctx, calls)
if err != nil {
	return err // The batch failed as a whole, for example with HTTP 429.
}
for i, result := range results {
	if result.Err != nil {
		fmt.Println(calls[i].Method, "failed:", result.Err)
	} else {
		fmt.Println(calls[i].Method, string(result.Value))
	}
}
```

An `Err` is an `*erpc.Error`, with the code and the message of the endpoint. A call without
an answer fails alone, with the kind `erpc.ErrorInvalidResponse`.

Solana, Ethereum, Avalanche, and Base accept at most 256 calls and the other chains 100.
The SDK refuses a larger batch before it sends anything. It also refuses a Solana batch
that mixes an indexed method, such as `getProgramAccounts`, with a standard one, and a
batch in a namespace without batches, such as `client.Solana.Leaders`. It does not check
the method names in a batch.

A call with wrong arguments fails alone on every chain. A method that does not exist fails
alone on Solana, Ethereum, Avalanche, and Base. On the other chains, ERPC refuses the whole
batch with HTTP 400. It also does so on Ethereum, Avalanche, and Base for a few methods that
it does not serve, such as `eth_sign` on Ethereum.

## Subscriptions

```go
heads, err := client.Ethereum.Subscriptions.Subscribe(ctx, "newHeads")
if err != nil {
	return err
}
var header map[string]any
if err := heads.Next(ctx, &header); err != nil {
	return err
}
_, err = heads.Unsubscribe(ctx)
```

End a subscription that you no longer need. Until `Unsubscribe` or `client.Close`,
notifications keep arriving even when your program does not read them.

On Solana, `Next` decodes a notification into the type of its subscription. These methods
and types are new in `v0.19.0`:

| `client.Solana.Subscriptions` | Notification |
| --- | --- |
| `SlotSubscribe(ctx)` | `erpc.SolanaSlotNotification` |
| `RootSubscribe(ctx)` | `uint64` |
| `LogsSubscribe(ctx, filter, options)` | `erpc.SolanaContextResult[erpc.SolanaTransactionLogs]` |
| `ProgramSubscribe(ctx, program, options)` | `erpc.SolanaContextResult[erpc.SolanaKeyedAccount]` |
| `SignatureSubscribe(ctx, signature, options)` | `erpc.SolanaContextResult[erpc.SolanaSignatureResult]` |

```go
filter := map[string]any{"mentions": []string{address}} // or "all"
logs, err := client.Solana.Subscriptions.LogsSubscribe(ctx, filter, map[string]any{"commitment": "confirmed"})
if err != nil {
	return err
}
for {
	var update erpc.SolanaContextResult[erpc.SolanaTransactionLogs]
	if err := logs.Next(ctx, &update); err != nil {
		return err
	}
	fmt.Println(update.Context.Slot, update.Value.Signature, update.Value.Err == nil)
}
```

`ProgramSubscribe` takes the address of a program and the options of the node. This one gets
the token accounts of one mint:

```go
tokenProgram := "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
accounts, err := client.Solana.Subscriptions.ProgramSubscribe(ctx, tokenProgram, map[string]any{
	"commitment": "confirmed",
	"encoding":   "base64",
	"filters": []any{
		map[string]any{"dataSize": 165},
		map[string]any{"memcmp": map[string]any{"offset": 0, "bytes": mint}},
	},
})
```

`SignatureSubscribe` waits for the result of one transaction, and ends with it. Give the
context of `Next` a deadline, because a transaction that is never processed has no result.

`AccountSubscribe` and `TransactionSubscribe` take a type of your own. For any other Solana
subscription, call `RawSubscribe` with the names of its two methods, such as
`"slotsUpdatesSubscribe"` and `"slotsUpdatesUnsubscribe"`.

The client holds up to 256 notifications of a subscription that `Next` has not returned. It
drops new ones while it holds that many, and `Next` does not say so. So call `Next` again at
once if a subscription is busy, such as `LogsSubscribe` with `"all"`, and do slow work in
another goroutine.

When a subscription has ended, `Next` first returns the notifications that the client still
holds, and then an error. Since `v0.19.0`, `errors.Is(err, io.EOF)` is true for that error
after `Unsubscribe`, after `client.Close`, and after the result of `SignatureSubscribe`. It is
false if the connection was lost, and then the [error](#errors-and-timeouts) says why if the
server has closed it. It is also false if you ended an equal subscription while this one was
starting, because the node can end both. The client does not subscribe again by itself.

HTTP calls still work after `client.Close`. So does a new subscription, which opens a new
connection: call `client.Close` again when you no longer need it.

## Namespaces

| Namespace | Purpose |
| --- | --- |
| `client.Bitcoin.RPC` | Bitcoin JSON-RPC, 29 methods |
| `client.Base.RPC` | Base JSON-RPC, 47 methods |
| `client.Base.Subscriptions` | Base WebSocket subscriptions |
| `client.Arbitrum.RPC` | Arbitrum One JSON-RPC, 31 methods |
| `client.Polygon.RPC` | Polygon PoS JSON-RPC, 36 methods |
| `client.Bsc.RPC` | BNB Smart Chain JSON-RPC, 38 methods |
| `client.Optimism.RPC` | OP Mainnet JSON-RPC, 35 methods |
| `client.Kaia.RPC` | Kaia JSON-RPC, 56 methods |
| `client.Soneium.RPC` | Soneium JSON-RPC, 33 methods |
| `client.Monad.RPC` | Monad JSON-RPC, 29 methods |
| `client.Hyperliquid.RPC` | HyperEVM JSON-RPC, 34 methods |
| `client.Arc.RPC` | Arc JSON-RPC, 35 methods |
| `client.Robinhood.RPC` | Robinhood Chain JSON-RPC, 31 methods |
| `client.Near.RPC` | NEAR JSON-RPC, 19 wire methods as 28 typed calls |
| `client.Tron.RPC` | TRON JSON-RPC, 24 methods |
| `client.Tron.Wallet`, `client.Tron.WalletSolidity` | TRON HTTP API, 14 methods |
| `client.Sui.GRPC` | Sui gRPC-Web methods, with the messages of the package `suirpcv2` |
| `client.Solana.RPC` | Standard Solana JSON-RPC |
| `client.Solana.DAS` | Indexed assets and tokens |
| `client.Solana.History` | Address transactions and transfers |
| `client.Solana.Leaders` | Leader slots and validator information |
| `client.Solana.Analytics` | Epoch, slot, program, and TPS analytics |
| `client.Solana.Subscriptions` | Enhanced WebSocket subscriptions |
| `client.Ethereum.RPC` | Standard Ethereum JSON-RPC |
| `client.Ethereum.Subscriptions` | Ethereum WebSocket subscriptions |
| `client.Avalanche.RPC` | Avalanche C-Chain EVM-compatible JSON-RPC |
| `client.Avalanche.Subscriptions` | Avalanche C-Chain WebSocket subscriptions |
| `client.Avalanche.AVAX` | C-Chain AVAX atomic transaction API |
| `client.Avalanche.XChain` | X-Chain API |
| `client.Avalanche.PChain` | P-Chain API |
| `client.Avalanche.ProposerVM` | P-Chain proposer VM API |
| `client.Avalanche.Info` | Network upgrade information |
| `client.Avalanche.Index` | C/P/X block and X transaction indexes |
| `client.Account` | Token balance |
| `client.Usage` | Masked monthly API-key usage; needs an account key |

The [method reference](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md)
lists the methods of each chain. The counts from Bitcoin to TRON are new in
`v0.15.0`. Methods that submit a transaction take one you have
already signed and send it once.

The package has the method names of each chain, such as `erpc.SolanaRPCMethods` and
`erpc.BaseRPCMethods`, so `slices.Contains(erpc.BaseRPCMethods, "eth_getLogs")` says whether
Base has a method. The lists have the wire names, so look for `eth_getLogs`, and not for
`EthGetLogs`. Ethereum and Avalanche C-Chain have two lists each, so look in both:
`erpc.EthereumRPCMethods`, and `erpc.EthereumExtraRPCMethods` or
`erpc.AvalancheExtraRPCMethods`.
[Find a method](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#find-a-method)
has the names of the lists.

The Sui codec is handwritten and dependency-free. Its adapted source carries
Apache-2.0 and Google BSD-3-Clause provenance in
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt),
[`LICENSES/BSD-3-Clause-Google-Protobuf.txt`](LICENSES/BSD-3-Clause-Google-Protobuf.txt),
and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). The package's existing
MIT license remains applicable to the original SDK source.

`Config.AvalancheEndpoint` defaults to `https://ava-rpc.erpc.global` and can be
overridden independently. C-Chain calls use the HTTP route `/ava/ext/bc/C/rpc`,
native calls `/ava`, and subscriptions the WebSocket route `/ava-ws`.
Native calls use short catalog names with `Request`; the SDK
restores the wire prefix and routes Index calls to explicit chain/container
paths. Native and Index batches are rejected locally. Use `Raw` with an exact
wire method for forward compatibility.

```go
var pHeight json.RawMessage
err := client.Avalanche.PChain.Request(ctx, "getHeight", nil, &pHeight)
var indexedTx json.RawMessage
err = client.Avalanche.Index.XChainTransactions.Request(
	ctx, "getContainerByID", map[string]any{"id": transactionID}, &indexedTx,
)
```

ERPC does not accept an RPC key for account data, so `client.Usage` fails with HTTP 401 on
a client that has one. Create a `CloudClient` with a key from
[Settings > API keys](https://dashboard.erpc.global/en/user/settings/api-keys), which starts with
`erpcat_`, and use its `Usage`. The server does not have the routes of `Catalog`,
`Credit`, and `Resources` yet, so those calls fail. Refresh credentials are not accepted
or retained.

## Offline token catalog

The package includes a generated, offline catalog for the supported Ethereum,
Solana, and Avalanche C-Chain deployments. It contains the complete asset and
deployment records, including native tokens, wrapped tokens, bridged assets,
replacement status, decimals, and chain-specific addresses. Catalog lookups do
not create a client, require an API key, or make a network request.

```go
usdc, ok := erpc.TokenDeploymentByID(erpc.TokenEthereumUSDC)
if !ok {
	panic("Ethereum USDC is not in the catalog")
}

// Address is a *string. It is nil for a native token, such as ETH.
fmt.Println(usdc.Symbol, usdc.Decimals, *usdc.Address)

eur := erpc.ListTokenDeployments(erpc.TokenDeploymentFilter{
	ChainID:        erpc.TokenChainSolanaMainnet,
	StableCurrency: "EUR",
})
fmt.Println(len(eur))
```

The canonical source and update evidence live in the
[token catalog registry README](https://github.com/elsoul/erpc-sdk/blob/main/registry/README.md).

## Offline DEX and pool catalog

The package also has a generated, network-free catalog of DEX deployments, pool
definitions, native-to-wrapped relationships, and chain-qualified aliases. The records
keep opaque IDs, chain IDs, token deployment IDs, pool or program addresses, adapter
kinds, and lifecycle status together. Lookups return independent values, so mutating a
returned record cannot change a later lookup.

```go
pool, ok := erpc.GetPoolDefinition(erpc.PoolEthereumUNISWAP_V2_USDC_WETH)
if !ok {
	panic("Ethereum WETH/USDC pool is not in the catalog")
}

matches := erpc.FindPoolDefinitionsByPair(
	erpc.TokenChainSolanaMainnet,
	erpc.TokenSolanaWSOL,
	erpc.TokenSolanaEURC,
)
fmt.Println(pool.Address, len(matches))
```

Use `GetDexDeployment`, `GetPoolDefinition`, `FindPoolDefinitionByAddress`,
`FindPoolDefinitionsByPair`, `ListPoolDefinitions`, and
`GetNativeWrapDefinition` for the six catalog lookup operations. Solana pool
records are available for deterministic lookup and pair discovery; their CLMM
adapters do not produce quotes in this release.

## Offline token rankings

The package includes a generated ranking snapshot with metadata for the metric,
observation date, digest, source IDs, and per-chain coverage. Ranking reads are
offline and return a copy of the rows for an exact chain ID; empty and unknown
chain IDs return an empty result. A snapshot using
`onchain-total-supply-value-native` ranks total token supply multiplied by a
direct native pool price. It is distinct from circulating market cap, and a
`partial` snapshot reports its unranked deployments in coverage. The bundled
snapshot may be `unconfigured` until reviewed ranking observations are
promoted.

```go
rows := erpc.ListTokenRankings(erpc.TokenChainEthereumMainnet)
metadata := erpc.TokenRankingMetadata()
fmt.Println(len(rows), metadata.Status, metadata.ContentDigest)
```

Catalog growth does not grant quote capability. The quote boundary is a
handwritten reviewed allowlist covering the exact Ethereum Uniswap V2
USDC/WETH pool and Avalanche LFJ legacy WAVAX/USDC pool, including their
factory, token addresses and decimals, ERC-20 standards, adapter, and fee.

## RPC-only swap quotes

`Client.Swap.QuoteExactInput` reads a consistent snapshot from the configured
Ethereum or Avalanche C-Chain RPC and calculates an exact-input quote locally.
It uses the two catalogued EVM constant-product pools and returns decimal
strings for token amounts and block quantities. No hosted routing or market
data API is used.

```go
quote, err := client.Swap.QuoteExactInput(ctx, erpc.ExactInputQuoteRequest{
	ChainID:                 erpc.TokenChainEthereumMainnet,
	PoolDefinitionID:        erpc.PoolEthereumUNISWAP_V2_USDC_WETH,
	InputTokenDeploymentID:  erpc.TokenEthereumWETH,
	OutputTokenDeploymentID: erpc.TokenEthereumUSDC,
	AmountIn:                "1000000000000000000",
})
if err != nil {
	panic(err)
}
fmt.Println(quote.AmountOut, quote.Snapshot.BlockNumber)
```

The quote path validates the reviewed catalog binding, factory and pool
identities, ordered token addresses, EIP-1898 block selectors, ABI widths,
freshness, and uint256 arithmetic before returning. It reads `eth_chainId`, two latest block
headers, two code values, five `eth_call` values, and one snapshot-block
reread. It only returns a quote; transaction building, signing, broadcasting,
native wrapping, routing, and bridging are separate capabilities.

Two pools have quotes: `erpc.PoolEthereumUNISWAP_V2_USDC_WETH` and
`erpc.PoolAvalancheCLFJ_LEGACY_WAVAX_USDC`. The other pools of the catalog are for lookup
only. The catalog has pools on Ethereum, Avalanche, and Solana. On any other chain, such as
Base, a quote fails with the code `SWAP_UNSUPPORTED_CHAIN`. To quote ETH, pass WETH: the
token `erpc.TokenEthereumETH` fails with `SWAP_UNSUPPORTED_TOKEN_STANDARD`.

## Unsigned EVM swap preparation and simulation (introduced in 0.8.0)

`Client.Swap.PrepareExactInputSwap` obtains a fresh quote through the selected
Ethereum or Avalanche RPC, checks the reviewed router, factory, and wrapped
token at the quote block, and returns unsigned
`swapExactTokensForTokens(uint256,uint256,address[],address,uint256)` calldata.
`SimulateExactInputSwap` performs the same preparation, checks the input-token
allowance, and makes one final `eth_call` at the pinned block. Preparation uses
16 RPC requests and successful simulation uses 19. All amounts, the deadline,
and transaction value are canonical decimal strings; calldata is lowercase ABI
hex.

```go
import (
	"strconv"
	"time"
)

preparation, err := client.Swap.PrepareExactInputSwap(ctx, erpc.PrepareExactInputSwapRequest{
	ChainID:                 erpc.TokenChainEthereumMainnet,
	PoolDefinitionID:        erpc.PoolEthereumUNISWAP_V2_USDC_WETH,
	InputTokenDeploymentID:  erpc.TokenEthereumWETH,
	OutputTokenDeploymentID: erpc.TokenEthereumUSDC,
	AmountIn:                "1000000000000000000",
	Sender:                  "0x1111111111111111111111111111111111111111",
	Recipient:               "0x2222222222222222222222222222222222222222",
	SlippageBps:             uint64(50),
	Deadline:                strconv.FormatInt(time.Now().Add(5*time.Minute).Unix(),10),
})
if err != nil {
	panic(err)
}

// Convert the chain-bound envelope to the wallet library's transaction type.
// The SDK does not sign or send it, and it does not produce approval calldata.
walletFrom := preparation.Transaction.From
walletTo := preparation.Transaction.To
walletData := preparation.Transaction.Data
walletValue := preparation.Transaction.Value
_ = walletFrom
_ = walletTo
_ = walletData
_ = walletValue
```

The preparation's `Allowance` identifies the input token, owner, reviewed
router spender, and required amount. The caller decides whether and how to
change that allowance, then controls signing and sending. This capability is
limited to the two reviewed EVM pools; it does not provide hosted Jupiter or
0x routing, native wrapping, bridging, wallet custody, or live-funds effects.

## Wallets and signing

The Go SDK has no wallet, private-key loading, or local signing API. It returns
unsigned swap and bridge data; the caller reviews it, uses an external browser,
hardware, or application signer, and supplies the resulting signed serialized
bytes to `client.Ethereum.RPC.SendRawTransaction(ctx, signedBytes)` or
`client.Solana.RPC.SendTransaction(ctx, signedBase64, map[string]any{"encoding": "base64"})`.
`PendingRequest.Send(ctx)` and these typed send methods only make the configured
RPC request; they do not perform cryptographic signing. Public `sender`, `from`,
`swapperAddress`, and `feePayer` values, eRPC API keys or direct-RPC headers,
and `BuilderAPIKey` are addresses or service credentials, not wallet signing
authority. The `BuilderAPIKey` is sent only to Mayan `/build`.

See the [common wallets and signing boundary](https://github.com/elsoul/erpc-sdk/blob/main/README.md#wallets-and-signing)
and the [TypeScript signing and broadcast guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md)
for the shared transaction handoff and initialized external-signer examples.

## Optional Mayan Swift v2 bridge (EURC in 0.8.1; native USDC and local builders available since 0.9.0)

`NewMayanSwiftV2BridgeClient` creates a standalone, explicit opt-in adapter for
native issued EURC between Ethereum and Solana. It calls the configured Mayan
builder for quotes and unsigned source transactions, and the configured
Explorer endpoint for read-only indexed status. It does not use `Client` or
the ERPC API key, and it never signs, approves, submits, broadcasts, polls,
or claims local signature, transaction-semantics, or settlement verification.
`MayanSwiftV2BridgeConfig.MinimumQuoteValiditySeconds` is a pointer: `nil`
uses the 60-second default, while a pointer to `0` explicitly permits quotes
that are still live without an additional margin. The defaults are
`https://tx-builder.mayan.finance` for quote/build and
`https://explorer-api.mayan.finance/v3` for indexed status; set
`BuilderEndpoint` and `ExplorerEndpoint` to customize them. `BuilderAPIKey` is
a separate Mayan build-only credential; quote and status requests never receive
it or an ERPC credential.

Mayan's [official quote API key documentation](https://docs.mayan.finance/integration/quote-api#api-key)
and the [pinned transaction-builder authentication documentation](https://github.com/mayan-finance/tx-builder/blob/e966f16a155cd9091b02ef5d9b91c3f837c228ad/README.md#authentication)
describe the provider key as optional. The Go SDK's local policy requires a
builder key by default; `AllowUnauthenticatedBuild: true` explicitly permits a
keyless HTTP attempt, including against the default endpoint, while leaving
provider authentication policy unchanged. The flag does not grant server
permission; it only bypasses this local preflight guard. A dated 2026-09-17 11:27Z hosted
recheck observed quote responses with HTTP 200 and `/build` responses with HTTP
401 without a key. That observation does not establish a universal or
permanent provider requirement.

The quote-only example below intentionally supplies no builder key. For a build,
provide `BuilderAPIKey` when the provider requires it, or explicitly opt into a
keyless attempt with `AllowUnauthenticatedBuild: true` and handle the provider's
response.

```go
bridge, err := erpc.NewMayanSwiftV2BridgeClient(erpc.MayanSwiftV2BridgeConfig{
	BuilderEndpoint:           "https://tx-builder.mayan.finance",
	ExplorerEndpoint:          "https://explorer-api.mayan.finance/v3",
})
if err != nil {
	panic(err)
}
defer bridge.Close()

quotes, err := bridge.QuoteExactInput(ctx, erpc.MayanSwiftV2QuoteRequest{
	SourceChainID:                erpc.TokenChainEthereumMainnet,
	DestinationChainID:           erpc.TokenChainSolanaMainnet,
	SourceTokenDeploymentID:      "deployment-0011",
	DestinationTokenDeploymentID: "deployment-0013",
	AmountIn:                     "100000000",
	SlippageBps:                  50,
})
if err != nil {
	panic(err)
}
_ = quotes
```

The package binds both reviewed directions to the issued
EURC catalog records and discloses Mayan's internal source USDC conversion.
Solana source EURC quotes also disclose the provider's Jupiter v6 source-swap
dependency; this is provider output, not a hosted Jupiter route in the normal
swap helpers. The returned `MayanSwiftV2Build` is unsigned and structurally
checked. Ethereum builds expose the caller-owned EURC allowance requirement;
the caller controls approval policy and signing. `GetStatus` reports the
provider-indexed state and does not prove on-chain settlement.

The module also includes native USDC for Ethereum mainnet
(`deployment-0008`) and Solana mainnet (`deployment-0010`). Use the exact
four-field route tuple to select it. Direct USDC quotes set
`sourceSwap.required` to `false`, identify the native source USDC in the input
and intermediate fields, and emit `routerKind` and `routerAddress` as JSON
`null`. They use the direct Swift dependency set without Jupiter or hosted 0x
source-swap dependencies; Ethereum builds use selector `0xe4269fc4` and expose
an allowance for the matched USDC deployment.

Because direct USDC router fields are nullable, Go represents
`MayanSwiftV2SourceSwap.RouterKind` and `.RouterAddress` as `*string`. The JSON
keys remain present with `null` for direct routes; existing EURC values remain
non-null. Consumers using the previous non-null source type must handle nil
pointers before using native USDC routes.

### Local unsigned construction (available since 0.9.0)

The native EURC and USDC local path available since 0.9.0 separates source-swap
preparation from unsigned transaction construction. Configure the matching
source-chain RPC under `LocalBuild`; the RPC URL and its explicit headers stay
caller-owned. `PrepareSourceSwap` makes an anonymous EURC source-swap request
when the route needs one, while direct USDC returns `{kind: "none"}` without
source-swap I/O. `BuildLocalUnsigned` validates the quote, context, plan, and
configured source RPC evidence, then constructs the unsigned EVM or Solana
transaction locally. It never falls back to the hosted `/build` endpoint.

For an EURC order, Mayan first swaps the EURC into USDC on the source chain, by a route that
it chooses. The SDK takes every route whose loss it can bound:

- Exactly `amountIn` leaves your wallet, the USDC goes into the order, and nobody but your
  wallet signs.
- The build compares the least USDC of the swap with a price from the source chain:
  Chainlink on Ethereum, Pyth on Solana. It may be below that price by the slippage of your
  quote and one percent more. To set the limit yourself, set `MinimumSourceUsdcAmount` of
  the request, in base units of USDC (6 decimals). No price is read then.
- A transaction from Solana fails as a whole when your wallet would hold less SOL, EURC, or
  USDC after it than expected. So build again when you have moved funds in between.

An EURC order from Ethereum must be on chain within about five minutes after
`PrepareSourceSwap`, because its route has a deadline of its own. A local step also refuses
a quote of any route that could lock your tokens for more than a day, or whose refund would
take too much out of the order. An EURC order that nobody fills comes back as USDC, not as
EURC, on the source chain.

When a step refuses and you can do something about it, `Reason` of the `BridgeError` says
why, for example `minimum-too-low` or `insufficient-balance`. The
[contract](https://github.com/elsoul/erpc-sdk/blob/main/registry/bridge-local-spec.md#error-and-boundary-contract)
lists all the reasons and what helps.

The caller supplies public source and destination addresses and a fresh public
32-hex-digit nonce for each order. The nonce is order data, never a private
key. The SDK does not load wallets, sign, approve, submit, broadcast, or claim
settlement verification; hand the returned transaction to the caller's
external signer and chain RPC when the caller is ready.

```go
bridge, err := erpc.NewMayanSwiftV2BridgeClient(erpc.MayanSwiftV2BridgeConfig{
	LocalBuild: &erpc.MayanSwiftV2LocalBuildConfig{
		EthereumRPC: &erpc.RPCEndpointConfig{HTTPURL: "https://your-ethereum-rpc.example"},
	},
})
if err != nil {
	panic(err)
}
defer bridge.Close()

quote := quotes[0] // an existing MayanSwiftV2Quote from QuoteExactInput
localContext := erpc.MayanSwiftV2LocalContext{
	Quote:              quote,
	SwapperAddress:     "0x1111111111111111111111111111111111111111",
	DestinationAddress: "11111111111111111111111111111111",
	OrderNonce:         "0x0123456789abcdef0123456789abcdef", // fresh per order
}
plan, err := bridge.PrepareSourceSwap(ctx, localContext)
if err != nil {
	panic(err)
}
unsigned, err := bridge.BuildLocalUnsigned(ctx, erpc.MayanSwiftV2LocalBuildRequest{
	Quote:              quote,
	SwapperAddress:     localContext.SwapperAddress,
	DestinationAddress: localContext.DestinationAddress,
	OrderNonce:         localContext.OrderNonce,
	SourceSwapPlan:     plan,
})
if err != nil {
	panic(err)
}
_ = unsigned // review and pass to an external signer
```

Use an Ethereum RPC and EVM addresses for an Ethereum-source quote, or a
Solana RPC and canonical base58 addresses for a Solana-source quote. The
local build evidence records the selected chain and reviewed code/account
bytes; it does not audit contracts, authenticate the provider signature, or
prove settlement.

## SWQoS Premium over QUIC

The `swqos` package sends Solana transactions you have already signed to SWQoS
Premium entries over QUIC. The `swqos` package is available from v0.14.1. It
is part of the same module as the root package but a separate import, so a
program that only imports the root `erpc` package does not build the QUIC
dependency (`github.com/quic-go/quic-go`).

The client is organised by provider. The default provider, and the only one
today, is `swqos.ErpcSwqos` (`erpc_swqos`): the six ERPC SWQoS Premium entries.
`Config.Provider` and `Client.Provider()` name it explicitly. A region is a
`swqos.Region`, which is also the name the example below takes:

| Constant | Region (and the example's name for it) | `Region.Code()` |
| --- | --- | --- |
| `swqos.Frankfurt` | `frankfurt` | `FRA` |
| `swqos.Amsterdam` | `amsterdam` | `AMS` |
| `swqos.London` | `london` | `LON` |
| `swqos.Ny` | `ny` | `NY` |
| `swqos.Tokyo` | `tokyo` | `TYO` |
| `swqos.Singapore` | `singapore` | `SGP` |

### Install

In a new module (Go 1.26 or later), add the package:

```bash
mkdir swqos-check && cd swqos-check
go mod init swqos-check
go get github.com/elsoul/erpc-sdk/packages/go/swqos@latest
```

After you have written the code that imports it, run `go mod tidy`.

### 1. Create the identity keypair

Create the identity keypair with the Solana CLI ([install
it](https://docs.anza.xyz/cli/install) first); the second command prints the
public key to register for SWQoS Premium:

```sh
solana-keygen new --no-bip39-passphrase --silent --outfile ~/.config/solana/erpc-swqos-identity.json
solana-keygen pubkey ~/.config/solana/erpc-swqos-identity.json
```

Without the CLI, build the identity in code: `swqos.IdentityFromSeed(seed)`
takes a 32-byte seed and `swqos.IdentityFromKeypairBytes(bytes)` takes the 64
bytes of a Solana keypair (seed, then public key). Pass it in `Config.Identity`;
`PublicKey()` returns the base58 key to register.

### 2. Register the public key

Sign in to the dashboard at <https://dashboard.erpc.global/en/user/swqos>,
choose a region, enter the public key, and confirm the contract. Each contract
covers one region, so the examples below use London; use the region you
registered. Closing the connection does not end the contract; see step 5.
The terms are in the [SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/).
Registration takes about 30 seconds to reach the entries.

Until the public key is registered for a region, `Connect` fails before
anything is sent with a `*swqos.ConnectError` of kind `ConnectNotAllowlisted`.
When you name two regions and the contract covers only one, `Connect` returns
the error of the first listed region that was refused and keeps no connection,
including the one that succeeded. With `Config.Nearest` set, a region that
cannot connect is a `Warning` instead, and `Connect` fails only when none
connects.

### 3. Check the connection

This `main.go` only connects: it reads the identity from
`ERPC_SWQOS_IDENTITY`, connects to London, prints what the entry answered, and
closes. A failure prints the error, which reads the SDK's sentence, then the
next step to take (`NextStep()` returns just that sentence), and for a refused
identity last the entry's own text, and exits with status 1.

```sh
export ERPC_SWQOS_IDENTITY="$(cat ~/.config/solana/erpc-swqos-identity.json)"
```

```go
package main

import (
	"cmp"
	"context"
	"fmt"
	"os"

	"github.com/elsoul/erpc-sdk/packages/go/swqos"
)

func main() {
	client, err := swqos.Connect(context.Background(), swqos.Config{
		IdentityEnv: "ERPC_SWQOS_IDENTITY",
		Regions:     []swqos.Region{swqos.London},
	}) // one connection per region, handshake completed
	if err != nil {
		fmt.Fprintln(os.Stderr, err) // the message already carries the next step
		os.Exit(1)
	}
	defer client.Close()

	fmt.Println("identity", client.Identity())
	for _, connection := range client.Connections() {
		fmt.Printf("%s %s handshake %v, server identity %s\n",
			connection.Region, connection.Address, connection.Handshake,
			cmp.Or(connection.ServerIdentity, "unreadable"))
	}
}
```

Run it with `go mod tidy && go run .`.

The six entry addresses bundled with the SDK (`swqos.DataAsOf` is the date they
were last confirmed) are the ones the dashboard shows for your contract, so
choosing a region is enough to connect. Set `Config.Endpoints` only when the
dashboard shows a different address for a region. It takes a `netip.AddrPort`,
which is an IP and a port with no name lookup, so pass the dashboard's
`IP:port` as it is:

```go
config.Endpoints = map[swqos.Region]netip.AddrPort{
	swqos.London: netip.MustParseAddrPort("203.0.113.10:11809"), // an example address
}
```

The example below resolves a host name for its `--endpoint` before it sets
`Config.Endpoints`; the package does not. `ERPC_SWQOS_ENDPOINT` in the example is
that `IP:port` from the dashboard.

### 4. Send a signed transaction and read where it landed

The shortest program that connects, sends one signed transaction, waits for the
entry's QUIC stack to acknowledge it, and reads whether it landed. It reads
three environment variables:

- `ERPC_SWQOS_IDENTITY` is the identity from step 3.
- `SWQOS_SIGNED_TRANSACTION` is the signed transaction as base64. Build and sign
  it with your own wallet or tool; the SDK does not build or sign transactions.
- `ERPC_API_KEY` is your ERPC API key, the one the [Quick start](#quick-start) above reads from
  the same variable. `Confirm` reads the landing through it.

```go
package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"log"
	"os"

	erpc "github.com/elsoul/erpc-sdk/packages/go"
	"github.com/elsoul/erpc-sdk/packages/go/swqos"
)

func main() {
	ctx := context.Background()
	client, err := swqos.Connect(ctx, swqos.Config{
		IdentityEnv: "ERPC_SWQOS_IDENTITY",        // the identity from step 3
		Regions:     []swqos.Region{swqos.London}, // the region your contract covers
	}) // handshake completed
	if err != nil {
		log.Fatal(err) // an identity that is not registered yet ends here
	}
	defer client.Close()

	signed, err := base64.StdEncoding.DecodeString(os.Getenv("SWQOS_SIGNED_TRANSACTION"))
	if err != nil {
		log.Fatal(err)
	}
	receipt, err := client.Send(ctx, signed) // handed to QUIC, sent once
	if err != nil {
		log.Fatal(err)
	}
	if err := receipt.Acknowledged(ctx); err != nil { // whoever answered has the bytes
		log.Fatal(err)
	}
	rpcClient, err := erpc.NewClient(erpc.Config{APIKey: os.Getenv("ERPC_API_KEY")})
	if err != nil {
		log.Fatal(err)
	}
	defer rpcClient.Close()
	landing, err := swqos.Confirm(ctx, rpcClient.Solana, receipt, swqos.ConfirmOptions{})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(receipt.Signature(), landing.Kind)
}
```

To read the identity from a file instead of the environment, set
`Config.IdentityFile` to the path. Go does not expand `~`, so build the path
yourself (for example `filepath.Join(home, ".config/solana/erpc-swqos-identity.json")`
with `home` from `os.UserHomeDir()`).

`Config` takes exactly one of `Identity` (from `swqos.IdentityFromSeed`,
`IdentityFromKeypairBytes`, `IdentityFromJSON`, `IdentityFromEnv`, or
`IdentityFromFile`), `IdentityEnv`, and `IdentityFile`. A mistake in `IdentityEnv`
or `IdentityFile` is reported by that name, and never with the file path, the
variable name, or the secret.

For a stream of independent signed transactions, reuse the client and call
`Send` from several goroutines (a `Client` is safe for concurrent use), keeping
the receipts and waiting on each `Acknowledged` separately. An entry accepts at
most `swqos.MaxConcurrentStreams` streams at once; a `Send` that finds none
free ends with `SendTimeout` after `Config.SendTimeout`. Pace the input to the
contracted rate and verify landing through Solana RPC.

### Add an optional tip

A tip is optional: without one, the transaction is still sent to the leader's
TPU over the staked SWQoS connection. To add one, put a System Program transfer
of at least `swqos.MinTipLamports` (1,000,000 lamports, 0.001 SOL) to one of the
ten `swqos.TipRecipients()` in the same transaction, before you sign it.
`swqos.TipRecipient()` picks one for you and picks again on every call, so
calls spread across the accounts; two calls in a row can return the same one. In a v0 transaction keep the recipient in the
static account list, not in an address lookup table. The SDK does not build
transactions, so create the instruction with the Solana library your application
already uses. This example uses `github.com/gagliardetto/solana-go`, which the
SDK does not depend on; add it to your own module:

```sh
go get github.com/gagliardetto/solana-go@v1.27
```

```go
import (
	"github.com/elsoul/erpc-sdk/packages/go/swqos"
	"github.com/gagliardetto/solana-go"
	"github.com/gagliardetto/solana-go/programs/system"
)

// Optional. payer is the fee payer's solana.PublicKey; sign after adding the tip.
tip, err := system.NewTransferInstruction(
	swqos.MinTipLamports,
	payer,
	solana.MustPublicKeyFromBase58(swqos.TipRecipient()),
).ValidateAndBuild()
if err != nil {
	return err
}
instructions = append(instructions, tip) // instructions is a []solana.Instruction
```

`swqos.TipRecipient()` returns the address as base58 text; a library that takes
bytes or its own address type needs it converted the same way. In a
durable-nonce transaction, keep the nonce advance as the first instruction and
add one tip.

### 5. End the contract when you finish

Close the connection with `client.Close()` (the examples above defer it), then
end the contract in the dashboard. The [guide](https://erpc.global/en/doc/rpc/swqos-premium/#end-the-contract-when-you-finish)
says where. Closing the connection or your program does not end the contract.

### Errors

Every failure is typed by stage. Separate them with `errors.As`; each has a
`Kind`, the fields that kind sets, and `NextStep()`, one sentence on what to do
next. `Error()` already ends with the next step, so print the error once. A
`Kind` has a `String()`, so `%v` prints the name in the last column.

| Stage | Type | Examples of `Kind` | `%v` of the `Kind` |
| --- | --- | --- | --- |
| `Config` is wrong | `*swqos.ConfigError` | `ConfigMissingIdentity`, `ConfigNoRegions`, `ConfigIdentityFormat`, `ConfigIdentityFile` | `missing_identity`, `no_regions`, `identity_format`, `identity_file` |
| The bytes fail the pre-send check | `*swqos.CheckError` | `CheckTooLarge`, `CheckEmptySignature` | `too_large`, `empty_signature` |
| A region cannot be connected | `*swqos.ConnectError` | `ConnectNotAllowlisted`, `ConnectAlpnMismatch`, `ConnectBudgetExhausted` | `not_allowlisted`, `alpn_mismatch`, `connect_budget_exhausted` |
| The bytes were not handed over, or the entry refused them | `*swqos.SendError` | `SendStreamStopped`, `SendConnectionLost`, `SendTimeout` | `stream_stopped`, `connection_lost`, `timeout` |
| The landing could not be read | `*swqos.ConfirmError` | `ConfirmRPC`, `ConfirmUnexpectedResponse` | `rpc`, `unexpected_response` |

```go
var connectError *swqos.ConnectError
if errors.As(err, &connectError) && connectError.Kind == swqos.ConnectNotAllowlisted {
	// err already reads the sentence, the next step and the entry's text.
	fmt.Println("register", connectError.Identity, "for", connectError.Region)
}
```

The message of a refused identity reads the SDK's sentence, then the next step
(register the public key in the dashboard), then `Detail from the entry:` and
the entry's own text, escaped and cut to 256 characters.

### What to know

- The identity authenticates the QUIC connection only. It is not a wallet and
  never signs a transaction; the SDK sends the signed bytes it is given. Its
  `String()`, `%v`, `%+v`, `%#v`, and JSON forms show only the public key, and
  no error carries the secret, the file path, or the variable name.
- Before writing, `Send` checks the bytes against legacy, v0, and v1
  (SIMD-0385): signature count, no all-zero signature, size (1232 bytes for
  legacy and v0, 4096 for v1 and per stream), and no truncated or trailing
  bytes. `swqos.CheckTransaction` runs the same check on its own. The entries
  drop malformed transactions without a reply.
- The SDK accepts signed transactions with or without a tip instruction. A tip
  is optional. Without a tip, the transaction is still sent to the leader's TPU
  over the staked SWQoS connection. If it carries a tip that meets the
  conditions in the [SWQoS Premium
  guide](https://erpc.global/en/doc/rpc/swqos-premium/) and the slot's leader
  runs a block engine that SWQoS Premium is connected to, the transaction is
  also sent to that block engine. In other slots, the tip adds no delivery path.
- `Send` returns when the bytes are handed to QUIC, `receipt.Acknowledged(ctx)`
  when whoever answered the connection has received them, and `swqos.Confirm`
  when the transaction has landed, failed, or expired, or when its timeout
  passes. `Confirm` takes `rpcClient.Solana`, the `Solana` field of the root client
  from step 4, and only reads (`getSignatureStatuses`, `isBlockhashValid`). It
  reports expired only when it has never seen the transaction, has seen the
  blockhash valid, then found it expired in the finalized bank, and then found
  no status with a read that searches transaction history, from banks in that
  order and within 150 slots of the valid read. This assumes the RPC node has
  caught up with the cluster's finalized chain, and that history read needs an
  RPC that keeps transaction history. A send is never retried automatically, to
  the same region or another.
- `Config.Nearest` handshakes with each candidate region and keeps the
  `Nearest` fastest. The candidates are the regions in `Config.Regions`, or all
  six when it is empty. Each region needs its own contract for the identity.
  With `Config.Nearest` set, a region that cannot connect, for example one
  without a contract, is a `Warning` instead, and `Connect` fails only when
  none connects; without it, a refusal from any region you name fails
  `Connect`. Each candidate counts against the connection limit below, so
  `Config.Nearest` with no regions uses 6 of the 8. It measures the round trip
  from your machine to each entry, not how fast an entry reaches the leader.
- The entry operator documents a limit of 8 new connections per minute per
  identity. The SDK counts its own attempts in one process
  (`swqos.ConnectionsPerMinute`), across all regions, and returns
  `ConnectBudgetExhausted` instead of waiting when it reaches 8. It cannot see
  other processes, which count against the same limit when they use the same
  identity. A closed connection is re-opened within that budget when a `Send`
  finds none open.
- The SDK does not authenticate the entry by its key. There is no certificate
  chain to check, and the provider does not keep an entry's certificate key
  stable, so the SDK compares it with nothing. It still requires the entry to
  hold the private key of the certificate it presents, and
  `client.Connections()` reports that key as `ServerIdentity` for diagnostics.
  The SDK sends only transactions you already signed, so whoever answers
  cannot change them, but it could read them before they land, drop them, or
  delay them. `receipt.Acknowledged(ctx)` means only that whoever answered
  received the bytes, not that the provider's entry did; read the landing with
  `swqos.Confirm`.
- Entry addresses ship as dated SDK data (`swqos.DataAsOf`); override an
  address with `Config.Endpoints`. The tip accounts and the minimum are dated
  separately (`swqos.TipDataAsOf`).

How the Go package differs from the Rust `swqos` feature:

- `Identity.Close`, which `Client.Close` calls for an identity it read itself,
  overwrites the secret seed in memory on a best-effort basis; copies the Go
  runtime or the operating system made earlier are not reachable.
- `Config.Nearest` of 0 means it is not set, so it cannot be an invalid count;
  a negative `Nearest` or one above the number of candidate regions is
  `ConfigInvalidNearest`.
- When `ctx` is canceled or expires, `Connect`, `Send`, `Acknowledged`, and
  `Confirm` return `ctx.Err()` rather than a `*swqos.ConnectError`,
  `*swqos.SendError`, or `*swqos.ConfirmError`.
- `Acknowledged` reports `SendStreamStopped` with the stop code only when the
  entry's stop arrives no later than the acknowledgement of the last byte; a
  stop that follows an acknowledgement is not seen by it.
- Two error kinds are not in the Rust SDK, because Go values can be wrong in
  ways Rust types cannot express: `ConfigInvalidOption` (two identity sources,
  an unknown region or provider), which the TypeScript and Python SDKs also have
  as `invalid_option`, and `ConfirmInvalidOption` (a `Commitment` that is not
  one of the three levels), which only the Go SDK has.

The quick start example reads the identity from `ERPC_SWQOS_IDENTITY` and
prints each region's handshake time and server identity (`-h` lists its
options):

```sh
go run github.com/elsoul/erpc-sdk/packages/go/examples/swqos_quickstart@latest --nearest 2
```

To check the endpoint returned for your subscription, use the region you
registered and its `IP:port` (the example also resolves a host name). This form
connects to that address instead of the bundled one.

```sh
go run github.com/elsoul/erpc-sdk/packages/go/examples/swqos_quickstart@latest london --endpoint "$ERPC_SWQOS_ENDPOINT"
```

## License

Original ERPC SDK source remains under [MIT](LICENSE). The modified Sui schema projection carries [Apache-2.0](LICENSES/Apache-2.0.txt), and its Google Timestamp projection carries [BSD-3-Clause](LICENSES/BSD-3-Clause-Google-Protobuf.txt). The aggregate distribution expression is `MIT AND Apache-2.0 AND BSD-3-Clause`. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for component provenance.
