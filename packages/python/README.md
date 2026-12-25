# ERPC SDK for Python

Async Python client for ERPC. It covers 18 chain families: Solana,
Ethereum, Avalanche C/P/X, Bitcoin, Base and ten other EVM chains, NEAR, TRON, and
Sui. It also has indexed assets, history, leader and analytics RPC, WebSocket
subscriptions, account usage, and scoped Cloud reads.

```bash
python -m pip install erpc-sdk==0.20.0
```

Python 3.11 or newer is required. This guide describes version `0.20.0`.

## Quick start

`ERPC_API_KEY` is an RPC key. Create it in the dashboard under
[Settings > RPC keys](https://dashboard.erpc.global/en/user/settings/rpc-keys). A key from
Settings > API keys starts with `erpcat_`. It is for ERPC AI and account data, and the
RPC endpoints refuse it with HTTP 401.

```python
import asyncio
import os

from erpc_sdk import ErpcClient, ErpcClientConfig


async def main() -> None:
    async with ErpcClient(ErpcClientConfig(os.environ["ERPC_API_KEY"])) as erpc:
        slot = await erpc.solana.rpc.get_slot().send()
        chain_id = await erpc.ethereum.rpc.eth_chain_id().send()
        avalanche_chain_id = await erpc.avalanche.rpc.eth_chain_id().send()
        print(slot, chain_id, avalanche_chain_id)  # 434500000 0x1 0xa86a


asyncio.run(main())
```

A method call creates a request, and the request is sent when you await `send()`. A Solana
slot is an `int`. A number from an EVM chain is a hex string: `int(chain_id, 16)` reads it.
For a type checker such as mypy, the result of most calls is a `JsonValue`, which is any value
that JSON can hold. Say what you expect with `isinstance` or `typing.cast`, as in
`int(cast(str, chain_id), 16)`.

Each method has a snake_case name, such as `get_slot` and `eth_chain_id`. On Solana,
Ethereum, and Avalanche, the wire names (`getSlot`, `eth_chainId`) are methods too. On every
chain with JSON-RPC, `rpc.request("eth_chainId")` takes a wire name and refuses one that is
not in the list of the chain, and `rpc.raw(...)` takes any name.

`async with` closes the client at the end of the block. If you keep a client for longer, call
`await erpc.close()` when you no longer need it. A closed client cannot be used again: from
0.19.0 on, every call and every new subscription fails with `ErpcTransportError`. The SDK does
not close an `http_client` that you pass to `ErpcClient`, and HTTP calls with it still work.
`create_erpc_client(...)` does the same as `ErpcClient(...)`.

For Solana transaction-version options and response handling, see the
[Solana v1 guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/solana-v1.md).

## Read known Solana accounts

With the client from the quick start, put your base58 account addresses in
`addresses` and fetch them in one request.

```python
accounts = await erpc.solana.rpc.get_multiple_accounts(
    addresses, {"encoding": "base64", "commitment": "confirmed"}
).send()
print(accounts["context"]["slot"], accounts["value"])
```

The result preserves address order, including a null entry for a missing
account. For a type checker, read it as `cast(dict[str, Any], accounts)`. For
program or token-account discovery, see the
[Agave v4.5 migration guide](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#solana-account-reads-on-agave-v45).

## Bitcoin, Base, the other EVM chains, NEAR, TRON, and Sui

```python
from erpc_sdk import ErpcClient, ErpcClientConfig, NearBlockReference

async with ErpcClient(ErpcClientConfig(api_key="erpc-key")) as erpc:
    block = await erpc.polygon.rpc.eth_get_block_by_number("latest", False).send()
    height = await erpc.bitcoin.rpc.get_block_count().send()  # 929000
    account = await erpc.near.rpc.view_account(
        "alice.near", NearBlockReference.final()
    ).send()
    print(account.amount)  # "5000000000000000000000000", in yoctoNEAR: 5 NEAR
    tron_block = await erpc.tron.wallet.get_now_block().send()
    info = await erpc.sui.grpc.get_service_info().send()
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

- The JSON-RPC namespaces also have `request`, `raw`, and `batch`. A batch holds
  at most 100 calls, or 256 on Base.
- Methods that submit a transaction take one you have already signed and send it
  once.
- Bitcoin and NEAR numbers are exact: an `int`, or a `Decimal` when the number has
  a fraction.
- Sui: `get_service_info`, `get_object`, and `get_balance` take plain arguments.
  The other methods take and return the messages of `erpc_sdk.sui_rpc_v2`. A
  request holds at most 1 MiB, a response 8 MiB, and a trailer 8 KiB.
- To use your own node, set `<chain>_rpc=RpcEndpointConfig(...)`, `tron_http` for
  the TRON HTTP API, or `sui_grpc_web`.

The Sui source projection carries Apache-2.0 and Google's BSD-3-Clause terms
alongside the original MIT package source. See
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md),
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt), and
[`LICENSES/BSD-3-Clause-Google-Protobuf.txt`](LICENSES/BSD-3-Clause-Google-Protobuf.txt).

## Direct RPC endpoints (introduced in 0.8.0)

> **Warning:** For your own node, set `<chain>_rpc`, such as `solana_rpc`. Do not put its
> URL in `endpoint` or in a `<chain>_endpoint` setting. The SDK sends your ERPC API key to
> the URL in those settings, on most chains as `?api-key=` in the URL. They only select
> another ERPC host. A `<chain>_rpc` URL never receives the key.

Supply a complete HTTP(S) request target for any chain. Its path and query are
sent as provided, without adding an eRPC route or API-key parameter:

Direct requests use that final URL exactly and do not follow redirects.

```python
from erpc_sdk import ErpcClient, ErpcClientConfig, RpcEndpointConfig

config = ErpcClientConfig(
    solana_rpc=RpcEndpointConfig(
        http_url="https://solana.example.test/customer/path?region=eu",
    ),
)
```

Subscriptions use an independent WS(S) target. HTTP headers are scoped to that
chain's direct HTTP endpoint:

```python
config = ErpcClientConfig(
    ethereum_rpc=RpcEndpointConfig(
        http_url="https://ethereum.example.test/rpc",
        websocket_url="wss://ethereum.example.test/stream",
        headers={"Authorization": "Bearer provider-token"},
    ),
)
```

An API key remains optional when at least one direct endpoint is configured;
non-overridden chains and REST services continue to use eRPC when a key is
provided.

## Errors and timeouts

A call fails when `timeout` seconds have passed. Without this setting it is 30. To give one
call less time, use `asyncio.timeout`, which raises the `TimeoutError` of Python and not an
`ErpcTimeoutError`:

```python
async with asyncio.timeout(2):
    slot = await erpc.solana.rpc.get_slot().send()
```

This is how to catch the errors of a call:

```python
import os

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcHttpError,
    ErpcJsonRpcError,
    ErpcTimeoutError,
    ErpcTransportError,
)

async with ErpcClient(ErpcClientConfig(os.environ["ERPC_API_KEY"], timeout=10)) as erpc:
    try:
        print(await erpc.solana.rpc.get_slot().send())
    except ErpcHttpError as error:
        print("HTTP", error.status, error.reason)
    except ErpcTimeoutError as error:
        print("No answer in", error.timeout, "seconds")
    except ErpcTransportError as error:
        print("No connection:", error.reason)
    except ErpcJsonRpcError as error:
        print(error.rpc_code, error, error.data)
```

- **HTTP 400:** usually the chain does not serve the method. Do not repeat the call: check the
  name in the [method list](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md), and
  then the arguments.
- **HTTP 401, 402, or 403:** ERPC refused the call because of the key or the account. Check
  in the [dashboard](https://dashboard.erpc.global) that the key is an RPC key and has not
  expired, that it allows your IP address and origin, and that your account is active and has
  tokens left. The same cause can have a different status, and other words in `reason`,
  on another chain.
- **WebSocket:** a subscription that cannot connect fails with `ErpcTransportError`. From
  0.19.0 on, its `http_status` is the HTTP status when the endpoint refused the connection,
  such as 401 for a wrong key. When there was no answer, `http_status` is `None`, and `reason`
  says why if it is known.
- **A WebSocket that the server closes:** from 0.20.0 on, the error of its calls and its
  subscriptions says why. `close_code` is the code, and the text has the reason, such as
  `ERPC WebSocket connection closed with code 1008: The API key is no longer valid, or no
  longer allowed from this address or origin`. The code 1008 means that the key, the account,
  or a limit does not allow the connection, so read the reason before you subscribe again.
  `close_code` is `None` when the connection was cut off.
- **Before a request is sent:** `ErpcConfigError` says that a setting or an argument is not
  valid. `ErpcNotConfiguredError` says that there is no endpoint for its `namespace`: the
  client has no API key, or a chain with your own `http_url` has no `websocket_url` for its
  subscriptions.
- **Quotes and swaps:** `SwapQuoteError`, `SwapExecutionError`, and `BridgeError` are not
  subclasses of `ErpcError`. Catch them too. Their `code` says what is wrong. From 0.19.0 on,
  the text names the field of a quote request that is not valid.

[Error handling](https://github.com/elsoul/erpc-sdk#error-handling) lists each `reason` and
says when a request may have arrived.

## Offline token catalog

The token catalog is bundled with the package, so lookups need no client, API
key, or network request. Deployment IDs are opaque and aliases expose stable
uppercase names:

```python
from erpc_sdk import (
    TokenChainIds,
    find_token_deployments_by_symbol,
    list_token_deployments,
    tokens,
)

ethereum_usdc = find_token_deployments_by_symbol(
    TokenChainIds.ETHEREUM_MAINNET,
    "USDC",
)
canonical_ethereum_usdc_id = tokens.ethereum.USDC
usd_deployments = list_token_deployments(stable_currency="USD")
```

Results include every matching deployment and its status, decimals, standard,
address, and flattened asset metadata. See the [canonical token registry](https://github.com/elsoul/erpc-sdk/blob/main/registry/README.md)
for source records, evidence, and the generation workflow.

## Offline token rankings

Rankings use the same immutable, offline snapshot model:

```python
from erpc_sdk import TokenChainIds, list_token_rankings

ethereum_rankings = list_token_rankings(TokenChainIds.ETHEREUM_MAINNET)
```

The current snapshot is `unconfigured`, so it contains no ranking rows yet.
The schema supports on-chain total-supply value quoted in atomic native units
as a rational value, and licensed global circulating market cap quoted in USD.
The native quote deployment is the chain's native deployment (`deployment-0001`
on Ethereum, `deployment-0003` on Avalanche C, and `deployment-0005` on
Solana); these values are not circulating market caps. Unknown or empty chain
IDs return an immutable empty tuple. Ranking collection automation is not
active yet.

## Offline DEX catalog and RPC quotes

DEX deployments, pools, native-to-wrapped relationships, and chain-qualified
aliases are bundled in the package as immutable generated data. The six
lookups are network-free:

```python
from erpc_sdk import (
    DexChainIds,
    find_pool_definitions_by_pair,
    get_native_wrap_definition,
    list_pool_definitions,
    pools,
)

eth_pools = list_pool_definitions({"chainId": DexChainIds.ETHEREUM_MAINNET})
pair = find_pool_definitions_by_pair(
    DexChainIds.ETHEREUM_MAINNET,
    "deployment-0002",  # WETH
    "deployment-0008",  # USDC
)
weth = get_native_wrap_definition("deployment-0001")
pool_id = pools.ethereum.UNISWAP_V2_USDC_WETH
```

The quote client reads the selected EVM V2 pool directly through the
configured ERPC JSON-RPC transport. It performs an exact-input quote from a
single canonical block snapshot, with no hosted router or market-data API:

```python
quote = await erpc.swap.quote_exact_input({
    "chainId": DexChainIds.ETHEREUM_MAINNET,
    "poolDefinitionId": pool_id,
    "inputTokenDeploymentId": "deployment-0002",  # WETH
    "outputTokenDeploymentId": "deployment-0008",  # USDC
    "amountIn": "1000000000000000000",
})
print(quote["amountOut"])
```

Two pools have quotes: `pools.ethereum.UNISWAP_V2_USDC_WETH` and
`pools.avalanche_c.LFJ_LEGACY_WAVAX_USDC`. The other pools of the catalog are for lookup
only. `DexChainIds` has the chains of the catalog, not the chains with quotes: a quote on
Solana fails, usually with the code `SWAP_UNSUPPORTED_ADAPTER`. On a chain that the catalog
does not have, such as Base, it fails with `SWAP_UNSUPPORTED_CHAIN`. To quote ETH, pass WETH:
the token `tokens.ethereum.ETH` fails with `SWAP_UNSUPPORTED_TOKEN_STANDARD`.

The two reviewed EVM pools also support unsigned ERC-20 exact-input
preparation and read-only RPC simulation:

```python
import time

request = {
    "chainId": DexChainIds.ETHEREUM_MAINNET,
    "poolDefinitionId": "pool-0001",
    "inputTokenDeploymentId": "deployment-0002",  # WETH
    "outputTokenDeploymentId": "deployment-0008",  # USDC
    "amountIn": "1000000000000000000",
    "sender": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "recipient": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "slippageBps": 50,
    "deadline": str(int(time.time())+300),
}

prepared = await erpc.swap.prepare_exact_input_swap(request)
simulation = await erpc.swap.simulate_exact_input_swap(request)
```

Preparation performs a fresh quote and validates the reviewed router at the
same canonical block. It returns an unsigned transaction envelope and an
allowance description; it does not create approval calldata, sign, send, or
fill wallet-specific nonce and fee fields. The envelope uses the canonical
CAIP-2 chain ID, so convert it explicitly when passing fields to a wallet API:

```python
transaction = prepared["transaction"]
wallet_transaction = {
    key: transaction[key] for key in ("from", "to", "data", "value")
}
```

The simulation result reports the canonical allowance and router amounts. The
caller wallet controls allowance changes, signing, and broadcasting.

## Wallets and signing

The Python SDK has no `wallet`, `private_key`, or `signer` configuration and
never loads wallet keys or signs locally. `sender`, `from`, `swapperAddress`,
and `feePayer` are public addresses; ERPC API keys, direct-RPC headers, and
the Mayan `builder_api_key` authenticate services and are not signing keys.
Swap preparation and `build_unsigned` return unsigned envelopes. The
application-owned wallet or hardware signer signs them, then the caller sends
serialized signed bytes through
`erpc.ethereum.rpc.eth_send_raw_transaction(...).send()` or
`erpc.solana.rpc.send_transaction(...).send()`. Approval policy, chain and
fee selection, transaction review, and confirmation remain with the caller.

See the [common wallets and signing guidance](https://github.com/elsoul/erpc-sdk/blob/main/README.md#wallets-and-signing)
and the [TypeScript signing and broadcast guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md)
for initialized external-signer examples.

## Optional Mayan Swift v2 bridge (EURC in 0.8.1)

The package includes the standalone bridge adapter for the reviewed
native EURC routes between Ethereum and Solana. It uses Mayan's configured quote, transaction-builder,
source-swap, solver, relayer, Wormhole, and Explorer services; normal ERPC
configuration, keys, and headers are never forwarded to those services.

```python
from erpc_sdk import MayanSwiftV2BridgeConfig, create_mayan_swift_v2_bridge_client

quote_bridge = create_mayan_swift_v2_bridge_client(
    MayanSwiftV2BridgeConfig(
        builder_endpoint="https://tx-builder.mayan.finance",
        explorer_endpoint="https://explorer-api.mayan.finance/v3",
    )
)
quote = (
    await quote_bridge.quote_exact_input(
        {
            "sourceChainId": "eip155:1",
            "destinationChainId": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
            "sourceTokenDeploymentId": "deployment-0011",
            "destinationTokenDeploymentId": "deployment-0013",
            "amountIn": "100000000",
            "slippageBps": 50,
        }
    )
)[0]
await quote_bridge.close()

build_bridge = create_mayan_swift_v2_bridge_client(
    MayanSwiftV2BridgeConfig(
        builder_endpoint="https://tx-builder.mayan.finance",
        explorer_endpoint="https://explorer-api.mayan.finance/v3",
        builder_api_key="provider-key",
    )
)
unsigned = await build_bridge.build_unsigned(
    {
        "quote": quote,
        "swapperAddress": "0x2222222222222222222222222222222222222222",
        "destinationAddress": "So11111111111111111111111111111111111111112",
    }
)
await build_bridge.close()
```

Builds are unsigned and structurally checked. The adapter does not sign,
approve, broadcast, submit, cancel, refund, or locally verify provider
signatures, transaction semantics, or settlement. Builds without a provider
key require the explicit `allow_unauthenticated_build=True` configuration.
The default builder endpoint is `https://tx-builder.mayan.finance` for
quote/build and the default Explorer endpoint is
`https://explorer-api.mayan.finance/v3` for indexed status; set
`builder_endpoint` and `explorer_endpoint` to customize them. The
`builder_api_key` is a separate Mayan build-only key and is never an ERPC
credential. Mayan's [official quote API documentation](https://docs.mayan.finance/integration/quote-api#api-key)
and the pinned [transaction-builder authentication documentation](https://github.com/mayan-finance/tx-builder/blob/e966f16a155cd9091b02ef5d9b91c3f837c228ad/README.md#authentication)
describe the provider key as optional. The Python SDK has a separate local
guard: `build_unsigned` requires `builder_api_key` by default, while
`allow_unauthenticated_build=True` explicitly permits a keyless HTTP attempt
at the configured endpoint, including the default endpoint. That opt-in does
not guarantee provider permission. Quote and Explorer calls do not receive
the Mayan key or an ERPC credential.

A bounded recheck at `2026-09-17T11:27:34Z` observed HTTP 200 for all four
EURC/USDC quote directions. Default builds made no network call because the
local guard stopped them; explicit anonymous builds reached `/build` and each
returned HTTP 401 `UNAUTHORIZED`. The provider deployment revision was
unknown, so this observation does not establish a universal or permanent key
requirement. No authenticated build or settlement evidence was captured.

The package includes native USDC Ethereum mainnet and Solana
mainnet directions. They use direct Swift bridging with `sourceSwap.required`
set to `False`, null router fields, and no Jupiter or 0x source-swap
dependency. Its wheel contains the local-construction types and methods
described below, including `prepare_source_swap` and `build_local_unsigned`.
The bridge adapter remains separate from the RPC-only swap helpers.

### Local unsigned construction

The package has `prepare_source_swap` and
`build_local_unsigned` as explicit local operations for the same four reviewed
routes. Preparation returns a hash-bound source swap plan; direct USDC returns
`{ "kind": "none" }` without source-swap I/O.
Local builds require a matching caller-configured `ethereum_rpc` or
`solana_rpc` endpoint under `local_build` and use read-only chain/code or
blockhash/lookup-table checks. There is no public-RPC fallback and no fallback
to Mayan `/build`; configured RPC headers stay on that RPC and never flow to
Mayan source-swap requests.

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

Local builds return unsigned transaction bytes with structural construction
evidence. The SDK does not create keys, load wallet secrets, sign, approve,
submit, broadcast, or claim provider-signature or settlement verification.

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

The package exports the method names of each chain, such as `SOLANA_RPC_METHODS` and
`BASE_RPC_METHODS`, so `"eth_getLogs" in BASE_RPC_METHODS` says whether Base has a method.
The lists have the wire names: look for `getSlot`, not for `get_slot`. Ethereum and Avalanche
C-Chain have two lists each, so look in both: `ETHEREUM_RPC_METHODS`, and
`ETHEREUM_EXTRA_RPC_METHODS` or `AVALANCHE_EXTRA_RPC_METHODS`.
[Find a method](https://github.com/elsoul/erpc-sdk/blob/main/docs/METHODS.md#find-a-method)
has the names of the lists.

`avalanche_endpoint` defaults to `https://ava-rpc.erpc.global` and can be
overridden independently. C-Chain calls use the HTTP route `/ava/ext/bc/C/rpc`,
native calls `/ava`, and subscriptions the WebSocket route `/ava-ws`.
Native methods use named mappings and Index calls use explicit
chain/container paths. Native and Index batches are rejected locally; use
`raw()` with an exact wire method name for forward compatibility.

```python
p_height = await erpc.avalanche.p_chain.get_height().send()
indexed_tx = await erpc.avalanche.index.x_chain_transactions.get_container_by_id(
    {"id": transaction_id}
).send()
```

## Batch requests

```python
results = await erpc.solana.rpc.batch([
    {"method": "getSlot", "params": []},
    {"method": "getBlockHeight", "params": []},
]).send()
```

A call in a batch is a mapping with the wire name of the method (`getSlot`, not
`get_slot`) and its parameters. The SDK sends the batch as one request and returns the
results in the order of the calls. For a type checker, a variable with the calls needs the
type `list[RpcBatchCall]`.

If one call fails, `send` raises the error of the first call that failed. You do not get the
other answers, and the error does not say which call it was. `send_settled` (introduced in
0.19.0) returns the value or the error of each call instead, in the order of the calls:

```python
from erpc_sdk import ErpcError

slot, balance = await erpc.solana.rpc.batch([
    {"method": "getSlot", "params": []},
    {"method": "getBalance", "params": ["not an address"]},
]).send_settled()

if not isinstance(slot, ErpcError):
    print("Slot", slot)
if isinstance(balance, ErpcError):
    print("No balance:", balance)
```

An error in the list is an `ErpcJsonRpcError` when the node refused that call, and an
`ErpcInvalidResponseError` when the answer has no result for it. `send_settled` itself raises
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

```python
subscription = await erpc.ethereum.subscriptions.subscribe("newHeads")
async for header in subscription:
    print(header)
    await subscription.unsubscribe()
    break
```

A subscription ends with its connection, and the client does not subscribe again by
itself. The iteration raises `ErpcTransportError` when the connection is lost, and
ends normally after `unsubscribe` or `close`. [Errors and timeouts](#errors-and-timeouts)
says how this error names the reason.

End a subscription that you no longer need. Until `unsubscribe` or `close`, notifications
keep arriving even when your program does not read them.

Solana has `account_subscribe` and `transaction_subscribe`, and from 0.19.0 on
`program_subscribe`, `logs_subscribe`, `signature_subscribe`, `slot_subscribe`, and
`root_subscribe`:

```python
slots = await erpc.solana.subscriptions.slot_subscribe()
async for update in slots:
    print(update)  # {'slot': 434500002, 'parent': 434500001, 'root': 434499970}
    await slots.unsubscribe()
    break
```

`logs_subscribe` takes `"all"`, `"allWithVotes"`, or `{"mentions": [address]}` for the
transactions that mention an address. `program_subscribe` takes the address of a program. Its
options have the filters of `getProgramAccounts`:

```python
logs = await erpc.solana.subscriptions.logs_subscribe(
    {"mentions": [address]}, {"commitment": "confirmed"}
)
accounts = await erpc.solana.subscriptions.program_subscribe(
    program, {"encoding": "base64", "filters": [{"dataSize": 165}]}
)
```

`signature_subscribe` gives the result of one transaction, and then the iteration ends by
itself. A transaction that is never processed has no result, so set a limit:

```python
import asyncio

results = await erpc.solana.subscriptions.signature_subscribe(signature)
async with asyncio.timeout(60):
    async for update in results:
        print(update)  # {'context': {'slot': 434500002}, 'value': {'err': None}}
```

For any other Solana subscription, call `raw_subscribe` with the names of its two methods,
such as `raw_subscribe("slotsUpdatesSubscribe", [], "slotsUpdatesUnsubscribe")`.

HTTP requests accept a `RequestOptions(cancel_event=...)`;
normal asyncio task cancellation is also preserved.

## Cloud reads

ERPC does not accept an RPC key for account data, so `erpc.usage` fails with HTTP 401 on
a client that has one. Use a key from
[Settings > API keys](https://dashboard.erpc.global/en/user/settings/api-keys), which starts with
`erpcat_`, in a Cloud client:

```python
import os

from erpc_sdk import ErpcCloudClient, ErpcCloudClientConfig

config = ErpcCloudClientConfig(os.environ["ERPC_ACCOUNT_KEY"])
async with ErpcCloudClient(config) as cloud:
    usage = await cloud.usage.get_monthly_api_key_usage()
```

The server does not have the routes of `catalog`, `credit`, and `resources` yet, so those
calls fail.

Cloud configuration accepts HTTPS endpoints and localhost HTTP endpoints for
testing. It retains only the access token supplied by the caller and does not
implement interactive authorization or refresh-credential storage.

## SWQoS Premium over QUIC

The optional `swqos` extra sends Solana transactions you have already signed to
SWQoS Premium entries over QUIC. It adds `aioquic` and `cryptography`; without
them `import erpc_sdk.swqos` still works for the identity, the pre-send check,
`swqos_confirm`, and the errors, and `Swqos.connect` raises a `quic_unavailable`
error that says how to install the extra. It needs Python 3.11 or newer
(the client uses `asyncio.timeout`) and version `0.14.1` or later, which is
the first that lists the `swqos` extra.

The client is organised by provider. The default provider, and the only one in
this release, is `erpc_swqos`: the six ERPC SWQoS Premium entries (Frankfurt,
Amsterdam, London, New York, Tokyo, Singapore). `Swqos.connect(provider=...)`
takes a `SwqosProvider` and names it explicitly: `SwqosProvider.ERPC_SWQOS`.

### 1. Install

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install "erpc-sdk[swqos]>=0.14.1"
```

### 2. Create the identity keypair

Create the identity keypair with the Solana CLI ([install
it](https://docs.anza.xyz/cli/install) first); the second command prints the
public key to register for SWQoS Premium:

```sh
solana-keygen new --no-bip39-passphrase --silent --outfile ~/.config/solana/erpc-swqos-identity.json
solana-keygen pubkey ~/.config/solana/erpc-swqos-identity.json
```

Without the CLI, build the identity in code: `SwqosIdentity.from_seed(seed)`
takes a 32-byte seed, `SwqosIdentity.from_keypair_bytes(data)` takes the 64
bytes of a Solana keypair (seed, then public key), and `from_json`, `from_file`
and `from_env` read the `solana-keygen` JSON. Pass it with `identity=...`;
`identity.public_key` is the base58 key to register.

### 3. Register the public key

Sign in to the dashboard at <https://dashboard.erpc.global/en/user/swqos>,
choose a region, enter the public key, and confirm the contract. Each contract
covers one region, so the examples below use London; use the region you
registered. Closing the connection does not end the contract; see step 6.
The terms are in the [SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/).
Registration takes about 30 seconds to reach the entries.

### 4. Check the connection

Put the identity in the environment (the value is the keypair JSON, 64
numbers):

```sh
export ERPC_SWQOS_IDENTITY="$(cat ~/.config/solana/erpc-swqos-identity.json)"
```

Save this as `check_connection.py`. It only connects: it reads the identity
from `ERPC_SWQOS_IDENTITY`, connects to London, prints what the entry answered,
and closes. A failure prints the error kind and message, which carries the next
step to take (`error.next_step()` returns just that sentence), and exits with
status 1.

```python
import asyncio

from erpc_sdk.swqos import Swqos, SwqosError, SwqosRegion


async def main() -> None:
    async with await Swqos.connect(
        identity_env="ERPC_SWQOS_IDENTITY",
        regions=[SwqosRegion.LONDON],
    ) as swqos:
        print("identity", swqos.identity)
        for connection in swqos.connections:
            print(
                connection.region.value,
                connection.address,
                f"handshake {connection.handshake * 1000:.1f} ms,",
                "server identity",
                connection.server_identity or "unreadable",
            )


try:
    asyncio.run(main())
except SwqosError as error:
    raise SystemExit(f"{error.kind.value}: {error}")
```

Run it with `python check_connection.py`.

Run it before step 3 is done, and the entry refuses the key. That is the
expected first result: the kind is `not_allowlisted`, and the message names the
region and the identity's public key (here `<public key>`), gives the next step,
and ends with the entry's own text:

```text
not_allowlisted: region london rejected identity <public key>: this public key is not registered for SWQoS Premium in that region. Register this identity's public key for the region at https://dashboard.erpc.global/en/user/swqos; registration takes about 30 seconds to reach the entries. Detail from the entry: unexpected error: Pubkey is not present in whitelist
```

Register the key (step 3), wait about 30 seconds, and run it again: it prints
the identity and one line for London.

The six entry addresses bundled with the SDK are the ones the dashboard shows
for your contract as of `erpc_sdk.swqos.DATA_AS_OF`, so choosing a region is
enough to connect. Pass `endpoints` only when the dashboard shows a different
address for a region, as an IP address and port exactly as the dashboard shows
them:

```python
import asyncio

from erpc_sdk.swqos import Swqos, SwqosRegion


async def main() -> None:
    async with await Swqos.connect(
        identity_env="ERPC_SWQOS_IDENTITY",
        regions=[SwqosRegion.LONDON],
        endpoints={SwqosRegion.LONDON: "203.0.113.10:11809"},  # an example address
    ) as swqos:
        print(swqos.connections[0].address)


asyncio.run(main())
```

### Run the example

The repository has an example that connects to the regions you name and prints
each handshake time and server identity. It is not part of the pip package, so
clone the repository and run it from `packages/python`, with the virtual
environment of step 1 active and `ERPC_SWQOS_IDENTITY` set as in step 4:

```sh
git clone https://github.com/elsoul/erpc-sdk
cd erpc-sdk/packages/python
python examples/swqos_quickstart.py london
```

- `python examples/swqos_quickstart.py -h` lists the options.
- `--nearest N` handshakes with every candidate region, so a region you have
  no contract for is refused and shown as a warning.
- `--endpoint "$ERPC_SWQOS_ENDPOINT"` connects to the `IP:port` the dashboard
  shows for the one region you registered, instead of the bundled address.
- `--transaction <base64>` (or `SWQOS_SIGNED_TRANSACTION`) also sends one
  transaction you signed; see step 5.

### 5. Send a signed transaction and read where it landed

`SWQOS_SIGNED_TRANSACTION` is a transaction you built and signed yourself,
serialized and base64-encoded. With `solders`, for example,
`base64.b64encode(bytes(transaction)).decode()` gives it. The SDK never builds
or signs a transaction. The fee payer needs SOL for the fee, and the
transaction needs a recent blockhash fetched just before you sign (for example
with `await erpc.solana.rpc.get_latest_blockhash().send()`).

`ERPC_API_KEY` is your ERPC API key, which `swqos_confirm` uses to read the
landing through the Solana RPC. Create one in the ERPC dashboard at
<https://dashboard.erpc.global>; the [quick start](#quick-start) uses the same
variable. Save this as `send_one.py`:

```python
import asyncio
import base64
import os

from erpc_sdk import ErpcClient, ErpcClientConfig
from erpc_sdk.swqos import Swqos, SwqosRegion, swqos_confirm


async def main() -> None:
    signed = base64.b64decode(os.environ["SWQOS_SIGNED_TRANSACTION"])
    async with await Swqos.connect(
        identity_env="ERPC_SWQOS_IDENTITY",  # the identity from step 2
        regions=[SwqosRegion.LONDON],  # the region your contract covers
    ) as swqos:  # handshake completed
        sent = await swqos.send(signed)  # handed to QUIC, sent once
        async with asyncio.timeout(5):
            await sent.acknowledged()  # whoever answered the connection has every byte
        async with ErpcClient(ErpcClientConfig(os.environ["ERPC_API_KEY"])) as erpc:
            landing = await swqos_confirm(erpc.solana, sent)
    print(sent.signature, landing)


asyncio.run(main())
```

Run it with `python send_one.py`.

`swqos_confirm` returns one of four results, all in `erpc_sdk.swqos`:

| Result | Meaning |
| --- | --- |
| `Landed(slot, commitment)` | The transaction landed and succeeded. |
| `Failed(slot, commitment, error)` | It landed and failed; its fee was charged. `error` is the transaction error as the RPC returned it. |
| `BlockhashExpired()` | Its blockhash expired and it never landed; it can no longer land. |
| `TimedOut(seen_in_slot)` | Time ran out first. `seen_in_slot` is the slot it was seen in below the requested commitment, if any. |

`swqos_confirm(solana, receipt, options=None)` takes the `SendReceipt` that
`send` returned, the `CheckedTransaction` that `check_transaction(bytes)`
returns, or a `LandingQuery` built with `LandingQuery.from_receipt(receipt)` or
`LandingQuery.from_transaction(checked)`. `ConfirmOptions` sets the
`commitment` the landing must reach (`SwqosCommitment.CONFIRMED` by default),
the `timeout` (90 seconds), the `poll_interval` between reads (0.4 seconds), and the
`initial_timeout` (5 seconds) during which a blockhash the RPC does not know is
not taken as expired, because the RPC node can trail the node the blockhash was
fetched from. All times are seconds. An expired blockhash can be proven only
once the finalized bank is more than 150 blocks past the blockhash's block, so a
short `timeout` usually ends in `TimedOut` before expiry can be shown. An RPC
error or an answer of an unexpected shape ends the read as `SwqosConfirmError`.

For a stream of independent signed transactions, reuse the connection and
observe several receipts concurrently with `asyncio.gather`, limiting the
outstanding ones. Pace the input to the contracted rate and verify landing
through Solana RPC.

### Add an optional tip

A tip is optional: without one, the transaction is still sent to the leader's
TPU over the staked SWQoS connection. To add one, put a System Program transfer
of at least `MIN_TIP_LAMPORTS` (1,000,000 lamports, 0.001 SOL) to one of the ten
`TIP_RECIPIENTS` in the same transaction, before you sign it. `tip_recipient()`
picks one for you and picks again on every call, so calls spread across the
accounts; two calls in a row can return the same one. In a v0 transaction keep
the recipient in the static account list,
not in an address lookup table. The SDK does not build transactions, so create
the instruction with the Solana library your application already uses. This
example uses `solders`, which the SDK does not depend on:

```sh
python -m pip install solders
```

```python
from solders.pubkey import Pubkey
from solders.system_program import TransferParams, transfer

from erpc_sdk.swqos import MIN_TIP_LAMPORTS, tip_recipient

# Optional. `payer` is the fee payer's `Pubkey`; sign after adding the tip.
tip = transfer(
    TransferParams(
        from_pubkey=payer,
        to_pubkey=Pubkey.from_string(tip_recipient()),
        lamports=MIN_TIP_LAMPORTS,
    )
)
instructions.append(tip)
```

`TIP_RECIPIENTS` is a tuple of base58 addresses; index it to choose one yourself.
In a durable-nonce transaction, keep the nonce advance as the first instruction
and add one tip.

### 6. End the contract when you finish

Close the connection with `await swqos.close()` (or leave the `async with`
block), then end the contract in the dashboard. The
[guide](https://erpc.global/en/doc/rpc/swqos-premium/#end-the-contract-when-you-finish)
says where. Closing the connection or your program does not end the contract.

### Regions and `Swqos.connect` options

| Region | `SwqosRegion` |
| --- | --- |
| Frankfurt | `FRANKFURT` (`"frankfurt"`) |
| Amsterdam | `AMSTERDAM` (`"amsterdam"`) |
| London | `LONDON` (`"london"`) |
| New York | `NY` (`"ny"`) |
| Tokyo | `TOKYO` (`"tokyo"`) |
| Singapore | `SINGAPORE` (`"singapore"`) |

| Option | Meaning |
| --- | --- |
| `identity`, `identity_env`, `identity_file` | The identity: a `SwqosIdentity`, the name of an environment variable holding the keypair JSON, or the path of a keypair file. Pass exactly one. |
| `regions` | The regions to connect to, once each. `send` uses the first live one in this order. |
| `nearest` | Handshake with every candidate (`regions`, or every region when none are given) and keep this many with the shortest handshake. Each region needs its own contract for the identity; a region that cannot connect, for example one without a contract, is a `region_unavailable` warning in `swqos.warnings` instead, and `connect` fails only when none connects. Without `nearest`, a refusal from any region you pass fails `connect`. Each candidate counts against the connection limit, so `nearest` with no `regions` uses 6 of the 8. It measures the round trip from your machine to each entry, not how fast an entry reaches the leader. |
| `endpoints` | A mapping from region to the `ip:port` the dashboard shows, instead of the bundled address. |
| `connect_timeout` | Seconds one handshake may take (default 5). |
| `send_timeout` | Seconds one send may take to hand its bytes to QUIC (default 2). |
| `provider` | A `SwqosProvider` (default `SwqosProvider.ERPC_SWQOS`, `"erpc_swqos"`). |

A wrong option raises `SwqosConfigError` of kind `invalid_option`, which names
the option and never repeats its value.

### Errors by stage

Every error is a `SwqosError` with a `kind` and a `next_step()`; its message
carries the next step (a `not_allowlisted` refusal then adds the entry's own
text after it), and none carries the identity's secret key, or the
file path or variable name an identity was read from.

| Stage | Exception | Kinds |
| --- | --- | --- |
| Configuration | `SwqosConfigError` | `identity_env_missing`, `identity_format`, `identity_mismatch`, `identity_file`, `missing_identity`, `no_regions`, `duplicate_region`, `invalid_nearest`, `invalid_option`, `invalid_address`, `quic_unavailable`, `transport` |
| Pre-send check (nothing was sent) | `SwqosCheckError` | `truncated`, `trailing_bytes`, `too_large`, `signature_count_mismatch`, `empty_signature`, `unsupported_format`, `malformed` |
| Connect | `SwqosConnectError` | `not_allowlisted`, `rejected`, `alpn_mismatch`, `timeout`, `unreachable`, `connect_budget_exhausted`, `server_authentication_failed`, `reopen_cancelled` |
| Send | `SwqosSendError` | `connection_lost`, `stream_stopped`, `timeout` |
| Confirm | `SwqosConfirmError` | `rpc`, `unexpected_response` |

```python
import asyncio

from erpc_sdk.swqos import ConnectErrorKind, Swqos, SwqosConnectError, SwqosRegion


async def main() -> None:
    try:
        swqos = await Swqos.connect(
            identity_env="ERPC_SWQOS_IDENTITY", regions=[SwqosRegion.LONDON]
        )
    except SwqosConnectError as error:
        if error.kind is ConnectErrorKind.NOT_ALLOWLISTED:
            print("register", error.identity)  # the public key to register
        raise
    async with swqos:
        print("connected", swqos.identity)


asyncio.run(main())
```

### What to know

- The identity authenticates the QUIC connection only. It is not a wallet and
  never signs a transaction; the SDK sends the signed bytes it is given.
- Before writing, `send` checks the bytes against legacy, v0, and v1
  (SIMD-0385): signature count, no all-zero signature, size (1232 bytes for
  legacy and v0, 4096 for v1 and per stream), and no truncated or trailing
  bytes. The entries drop malformed transactions without a reply. Run the same
  check yourself with `check_transaction(bytes)`, which returns a
  `CheckedTransaction` or raises `SwqosCheckError`.
- The SDK accepts signed transactions with or without a tip instruction.
  Without a tip, the transaction is still sent to the leader's TPU over the
  staked SWQoS connection. If it carries a tip that meets the conditions in
  the [SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/)
  and the slot's leader runs a block engine that SWQoS Premium is connected
  to, the transaction is also sent to that block engine. In other slots, the
  tip adds no delivery path.
- `send` returns when the bytes are handed to QUIC, `sent.acknowledged()`
  when whoever answered the connection has received them, and
  `swqos_confirm` when the transaction has landed, failed, or expired, or
  when its timeout passes. It reports expired only when it has never seen the
  transaction, has seen the blockhash valid, then found it expired in the
  finalized bank, and then found no status with a read that searches
  transaction history, from banks in that order and within 150 slots of the
  valid read. This assumes the RPC node has caught up with the cluster's
  finalized chain, and that history read needs an RPC that keeps transaction
  history. A transaction that uses a durable nonce is never reported expired.
  A send is never retried automatically.
- `nearest` handshakes with each candidate region and keeps the fastest. The
  candidates are the regions you pass in `regions`, or all six when you pass
  none. Each region needs its own contract for the identity. With `nearest`,
  a region that cannot connect, for example one without a contract, is a
  `region_unavailable` warning in `swqos.warnings` instead, and `connect`
  fails only when none connects; without it, a refusal from any region you
  pass fails `connect`. Each candidate counts against the connection limit
  below, so `nearest` with no `regions` uses 6 of the 8. It measures the
  round trip from your machine to each entry, not how fast an entry reaches
  the leader.
- The entry operator documents a limit of 8 new connections per minute per
  identity. The SDK counts its own attempts in one process, across all
  regions, and raises `connect_budget_exhausted` instead of waiting when it
  reaches 8. It cannot see other processes, which count against the same
  limit when they use the same identity.
- The SDK does not authenticate the entry by its key. There is no
  certificate chain to check, and the provider does not keep an entry's
  certificate key stable, so the SDK compares it with nothing. It still
  requires the entry to hold the private key of the certificate it presents,
  and `swqos.connections` reports that key as `server_identity` for
  diagnostics. The SDK sends only transactions you already signed, so whoever
  answers cannot change them, but it could read them before they land, drop
  them, or delay them. `sent.acknowledged()` means only that whoever answered
  received the bytes, not that the provider's entry did; read the landing with
  `swqos_confirm`.
- Entry addresses ship as dated SDK data (`erpc_sdk.swqos.DATA_AS_OF`);
  override an address with `endpoints`. The tip accounts and the minimum
  are dated separately (`erpc_sdk.swqos.TIP_DATA_AS_OF`).

### Differences from the Rust client

- Python cannot wipe `bytes` or `str`, so the identity's secret stays in memory
  until the interpreter frees it; the Rust client erases it when the identity is
  dropped.
- The client is `asyncio` only. Cancel a wait with `asyncio.timeout` or task
  cancellation; `acknowledged()` is shielded, so cancelling a wait does not
  cancel the stream.
- Times are seconds as `float`, in `connect_timeout`, `send_timeout`,
  `ConfirmOptions`, and the `after` and `retry_after` fields of errors.
  `ConfirmOptions` raises `ValueError` for a negative or non-finite time.
- Errors are exceptions: one class per stage, with the variant as `kind`.
- `TIP_RECIPIENTS` and `tip_recipient()` hold base58 `str` addresses; the Rust client
  uses its `TipRecipient` type.

## Safety boundaries

- Credentials are redacted from configuration representations, public
  endpoints, transport errors, and JSON-RPC error data.
- The log records that `httpx`, `httpcore` and `websockets` write for the SDK's own
  requests show the origin only. If the SDK shares an HTTP/2 client of yours, keep
  the `hpack` logger above `DEBUG`: while your own requests run, its records can
  show headers of earlier SDK requests.
- State-changing calls, including transaction submission, are never retried.
- REST, JSON-RPC, and caller batch boundaries remain explicit.
- Unknown methods remain available through `raw()` without being included in
  the typed compatibility catalog.
