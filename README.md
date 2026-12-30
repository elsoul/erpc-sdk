# ERPC SDK

[![ERPC SDK: a crystal core in a gunmetal developer module](assets/erpc-sdk-hero.png)][erpc-sdk-home]

**The Multichain SDK for Developers and AI Agents.**

Each chain you add to an app brings another endpoint, another client, and another set
of types. When an AI agent writes the code, the same parts tend to be written again and
again. ERPC SDK puts 18 chains behind one client, with the same RPC methods in
TypeScript, Rust, Python, Go, and Ruby.

- **One API key for 18 chains.** Solana, Ethereum, Base, Bitcoin, and 14 more. Your own
  RPC URLs work too.
- **Your wallet keys stay with you.** No package takes a wallet's private key or signs a
  transaction.
- **Ready for your AI agent.** [`llms.txt`](llms.txt) gives it the rules, the method names,
  and a first call in each language.
- **More than calls.** Token and DEX catalogs, swaps on Ethereum and Avalanche, and a
  stablecoin bridge between Ethereum and Solana. Your own wallet signs.

[Quick start](#quick-start) · [Choose your language](#choose-your-language) ·
[Usage guide](#complete-usage-guide) · [Method reference](docs/METHODS.md)

[Documentation](https://erpc.global/en/doc/erpc-sdk/overview/) ·
[Common tasks](https://erpc.global/en/doc/erpc-sdk/common-tasks/) ·
[FAQ](https://erpc.global/en/faq/erpc-sdk/general/) ·
[`llms.txt` for AI agents](llms.txt)

<p>
  <a href="https://github.com/elsoul/erpc-sdk/actions/workflows/ci.yml"><img src="https://github.com/elsoul/erpc-sdk/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/@elsoul/erpc-sdk"><img src="https://img.shields.io/npm/v/%40elsoul%2Ferpc-sdk.svg" alt="npm" /></a>
  <a href="https://crates.io/crates/erpc-sdk"><img src="https://img.shields.io/crates/v/erpc-sdk.svg" alt="crates.io" /></a>
  <a href="https://pypi.org/project/erpc-sdk/"><img src="https://img.shields.io/pypi/v/erpc-sdk.svg" alt="PyPI" /></a>
  <a href="https://pkg.go.dev/github.com/elsoul/erpc-sdk/packages/go"><img src="https://pkg.go.dev/badge/github.com/elsoul/erpc-sdk/packages/go.svg" alt="Go Reference" /></a>
  <a href="https://rubygems.org/gems/erpc-sdk"><img src="https://img.shields.io/gem/v/erpc-sdk.svg" alt="RubyGems" /></a>
</p>

## Quick start

For TypeScript or JavaScript on Node.js 20 or later:

```bash
npm install @elsoul/erpc-sdk@0.20.0
```

Set `ERPC_API_KEY` in your environment to an RPC key. Create it in the dashboard under
[Settings > RPC keys](https://dashboard.erpc.global/en/user/settings/rpc-keys). A key from
Settings > API keys starts with `erpcat_`. It is for ERPC AI and account data, and the
RPC endpoints refuse it with HTTP 401.

Save this as `quickstart.mjs` and run `node quickstart.mjs`, or use it in your
TypeScript project:

```js
import { createErpcClient } from '@elsoul/erpc-sdk'

const apiKey = process.env.ERPC_API_KEY
if (!apiKey) throw new Error('ERPC_API_KEY is required')

const erpc = createErpcClient({ apiKey })
try {
  const slot = await erpc.solana.rpc.getSlot().send()
  const chainId = await erpc.ethereum.rpc.eth_chainId().send()
  console.log({ slot, chainId }) // { slot: 434500000, chainId: '0x1' }
} finally {
  erpc.close()
}
```

A Solana slot is a number. A number from an EVM chain is a hex string: `BigInt(chainId)`
reads it.

Calling `.send()` performs the RPC request. To use a caller-owned endpoint
without an ERPC key, follow the [direct RPC guide](#direct-rpc-endpoints).

If an AI agent writes the code, give it [`llms.txt`](llms.txt). It has the rules,
the first call in each language, and links to the method list and the guides.

## Choose your language

These commands select version `0.20.0`. Each guide includes
installation, configuration, examples, and that package's exact API surface.

| Language | Install | Guide |
| --- | --- | --- |
| TypeScript / JavaScript | `npm install @elsoul/erpc-sdk@0.20.0` | [TypeScript guide](packages/typescript/README.md) |
| Rust | `cargo add erpc-sdk@0.20.0` | [Rust guide](packages/rust/README.md) |
| Python | `python -m pip install erpc-sdk==0.20.0` | [Python guide](packages/python/README.md) |
| Go | `go get github.com/elsoul/erpc-sdk/packages/go@v0.20.0` | [Go guide](packages/go/README.md) |
| Ruby | `gem install erpc-sdk -v 0.20.0` | [Ruby guide](packages/ruby/README.md) |

Minimum runtimes for 0.20.0 are Node.js 20, Rust 1.85, Python 3.11, Go 1.26,
and Ruby 3.1. The package badges link to the registries. For Solana accounts, see the
[Agave v4.5 guide to direct reads, batching and indexed discovery](docs/METHODS.md#solana-account-reads-on-agave-v45). See the
[release details](#packages) for the recorded five-language publication history.

To send signed Solana transactions to SWQoS Premium over QUIC, see
[SWQoS Premium over QUIC](packages/rust/README.md#swqos-premium-over-quic) in
the Rust guide.

## What you can build

| Area | Available scope |
| --- | --- |
| RPC applications | Solana, Ethereum, and Avalanche chain APIs, with subscriptions and service APIs where documented by each package. |
| Multichain RPC | **18 chain families**: Bitcoin, Base and ten other EVM chains, NEAR, TRON, and Sui over gRPC-Web, besides the three above. The [method reference](docs/METHODS.md) lists the methods of each chain. |
| Token and DEX tools | Shared offline token, DEX, pool, and ranking catalogs. |
| Swap workflows | Reviewed Ethereum Uniswap V2 and Avalanche LFJ exact-input routes, using configured RPC reads and local quote, preparation, and simulation logic where supported. |
| Bridge workflows | Reviewed Mayan Swift v2 native EURC and native USDC routes, with explicit provider and unsigned-build boundaries. |

Methods differ by chain, and not every chain has subscriptions, swaps, or bridges.
Use the [method reference](docs/METHODS.md) and
[capability details](#availability) to choose a supported flow.

Wallets remain under your application's control. Supported preparation and
bridge builds return unsigned data; an external wallet signs it before you
submit it through a supported RPC method. See
[signing and broadcast](packages/typescript/docs/signing-and-broadcast.md).

## Explore the SDK

| Task | Start here |
| --- | --- |
| Run examples in your language | [Five-language quick starts](#quick-starts) |
| Connect a dedicated or self-hosted RPC | [Direct RPC endpoints](#direct-rpc-endpoints) |
| Read Solana accounts efficiently or migrate an Agave v4.5 scan | [Account reads and migration by use case](docs/METHODS.md#solana-account-reads-on-agave-v45) |
| Find tokens, pools, and supported DEX routes | [Token catalog](#offline-token-catalog) · [DEX catalog](registry/DEX.md) |
| Check bridge routes and provider requirements | [Bridge capability registry](registry/BRIDGE.md) · [Mayan authentication](#mayan-authentication-layers) |
| Subscribe to data or handle request failures | [Subscriptions](#websocket-subscriptions) · [Errors](#error-handling) |
| Find a specific API or configuration option | [Method reference](docs/METHODS.md) · [Usage guide](#complete-usage-guide) |
| Follow releases and planned work | [Changelog](CHANGELOG.md) · [Roadmap](ROADMAP.md) |

## Contributing and security

See [Contributing](CONTRIBUTING.md) for the development environment and checks.
Report security issues through the [Security policy](SECURITY.md).
[Governance](GOVERNANCE.md) and the [compliance evidence index](docs/compliance/README.md)
describe how the project is maintained.

Merging a change does not publish a package. Releases follow the reviewed
[release process](docs/RELEASING.md).

## Complete usage guide

<details>
<summary>Complete usage guide and API examples</summary>

The five packages are published at `0.20.0` (2026-12-26; see the
[changelog](CHANGELOG.md#0200--2026-12-26) and the
[GitHub release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.20.0)).

All five packages cover the same 18 chain families. Solana, Ethereum, and Avalanche
also have the catalog and service APIs described in the package guides. The full
method lists of Bitcoin, Base, the other EVM chains, NEAR, TRON, and Sui are new in
`0.15.0`. Swaps and bridges are separate
features with their own limits, described below.

## Packages

| Language | Package | Published version | Status |
| --- | --- | --- | --- |
| TypeScript | [`@elsoul/erpc-sdk`](https://www.npmjs.com/package/@elsoul/erpc-sdk) | `0.20.0` | Published |
| Rust | [`erpc-sdk`](https://crates.io/crates/erpc-sdk) | `0.20.0` | Published |
| Python | [`erpc-sdk`](https://pypi.org/project/erpc-sdk/) | `0.20.0` | Published |
| Go | [`github.com/elsoul/erpc-sdk/packages/go`](https://pkg.go.dev/github.com/elsoul/erpc-sdk/packages/go) | `v0.20.0` | Published |
| Ruby | [`erpc-sdk`](https://rubygems.org/gems/erpc-sdk) | `0.20.0` | Published |

The package links and live badges point to registry or module status. The four
non-Rust packages and the Rust crate are published at `0.20.0`. The Rust crate
has its own API surface.

## Install

TypeScript:

```bash
npm install @elsoul/erpc-sdk@0.20.0
# or: pnpm add @elsoul/erpc-sdk@0.20.0
# or: yarn add @elsoul/erpc-sdk@0.20.0
# or: bun add @elsoul/erpc-sdk@0.20.0
```

The TypeScript package includes ESM, CommonJS, and TypeScript declarations. It uses
`@noble/hashes`, and `lossless-json@4.3.4` for its bounded numeric JSON path.

Rust:

```bash
cargo add erpc-sdk@0.20.0 serde_json
cargo add tokio --features macros,rt-multi-thread
```

Python:

```bash
python -m pip install erpc-sdk==0.20.0
```

Go:

```bash
go get github.com/elsoul/erpc-sdk/packages/go@v0.20.0
```

Ruby:

```bash
gem install erpc-sdk -v 0.20.0
```

See the package guides for [TypeScript](packages/typescript/README.md),
[Rust](packages/rust/README.md), [Python](packages/python/README.md),
[Go](packages/go/README.md), and [Ruby](packages/ruby/README.md). Minimum
versions for 0.20.0 are Node.js 20, Rust 1.85, Python 3.11, Go 1.26, and Ruby 3.1.

## Availability

The matrix below combines the version history with concrete user-visible scope.
Published entries remain package-specific; the Rust column describes
the published `0.20.0` crate.

| Capability/history | Published non-Rust `0.20.0` packages | Rust `0.20.0` published crate |
| --- | --- | --- |
| Offline token, DEX, pool, and ranking catalogs | Bounded catalogs are published; exact exports remain package-specific | Local catalog and ranking reads are included in the crate |
| Reviewed EVM exact-input quotes | Published API history covers Ethereum Uniswap V2 and Avalanche LFJ legacy; confirm the exact package surface | Preserves the reviewed tuples with configured-RPC reads and local calculation |
| Caller-owned direct RPC overrides | Introduced in `0.8.0`; exact field names and package availability vary by language | `RpcEndpointConfig` builders preserve the caller URL, scoped headers, and no-redirect behavior |
| EVM exact-input preparation and simulation | Introduced in `0.8.0` for the reviewed tuples; confirm the exact package surface | Uses a fresh configured-RPC quote and local unsigned preparation/simulation |
| Mayan Swift v2 bridge | The published packages include the reviewed native EURC/native-USDC routes and local unsigned construction; provider boundaries remain explicit | The separate adapter/local construction keeps bridge provider boundaries; ordinary swaps remain configured-RPC and local |
| Sending signed Solana transactions to SWQoS Premium over QUIC | Go `swqos` sub-package and Python `swqos` extra from `0.14.1`; Node.js addon `@elsoul/erpc-sdk-swqos` from `0.14.0` | Optional `swqos` feature, introduced in `0.13.0` |
| Solana CLMM, multi-hop, signing, and sending | Future work | Future work |

## Rust chain coverage

The published Rust API contains 18 chain families/mainnets. The
Solana client can also target devnet or testnet only through an explicit
caller-owned direct endpoint; those selections do not create additional
namespaces or hosted presets. Avalanche C/P/X are capabilities within the one
Avalanche family.

| Chain family or network | Rust namespace | Scope |
| --- | --- | --- |
| Solana mainnet | `erpc.solana.rpc`, `.das`, `.history`, `.leaders`, `.analytics`, `.subscriptions` | Standard JSON-RPC, indexed/history/leader/analytics reads, and the existing subscription surfaces; devnet/testnet use explicit direct `with_solana_rpc` configuration |
| Ethereum mainnet | `erpc.ethereum.rpc`, `.subscriptions` | Standard Ethereum JSON-RPC and WebSocket subscriptions |
| Avalanche mainnet | `erpc.avalanche.rpc`, `.subscriptions`, `.avax`, `.x_chain`, `.p_chain`, `.proposer_vm`, `.info`, `.index` | C-Chain EVM JSON-RPC plus native C/P/X, proposer VM, info, and index APIs |
| Bitcoin mainnet | `erpc.bitcoin.rpc` | 29 methods, `request`, `raw`, and `batch` |
| Base mainnet | `erpc.base.rpc` | 47 methods and `.subscriptions`, `request`, `raw`, and `batch` |
| Arbitrum One mainnet | `erpc.arbitrum.rpc` | 31 methods, `request`, `raw`, and `batch` |
| Polygon PoS mainnet | `erpc.polygon.rpc` | 36 methods, `request`, `raw`, and `batch` |
| BNB Smart Chain mainnet | `erpc.bsc.rpc` | 38 methods, `request`, `raw`, and `batch` |
| OP Mainnet | `erpc.optimism.rpc` | 35 methods, `request`, `raw`, and `batch` |
| Kaia mainnet | `erpc.kaia.rpc` | 56 methods, `request`, `raw`, and `batch` |
| Soneium mainnet | `erpc.soneium.rpc` | 33 methods, `request`, `raw`, and `batch` |
| Monad mainnet | `erpc.monad.rpc` | 29 methods, `request`, `raw`, and `batch` |
| Hyperliquid HyperEVM mainnet | `erpc.hyperliquid.rpc` | 34 methods, `request`, `raw`, and `batch` |
| Arc mainnet | `erpc.arc.rpc` | 35 methods, `request`, `raw`, and `batch` |
| Robinhood Chain Public Mainnet | `erpc.robinhood.rpc` | 31 methods, `request`, `raw`, and `batch` |
| NEAR mainnet | `erpc.near.rpc` | 19 wire methods as 28 typed calls, `request`, `raw`, and `batch` |
| TRON mainnet | `erpc.tron.rpc`, `.wallet()`, `.wallet_solidity()` | 24 JSON-RPC methods with `request`, `raw`, and `batch`, and 14 HTTP API methods |
| Sui mainnet | `erpc.sui.grpc` | 19 gRPC-Web methods as 20 typed calls |

The method lists behind the counts, Bitcoin to Sui, are new in
`0.15.0`. Earlier releases offer `eth_chainId`,
`eth_getBalance`, and `eth_call` on the EVM chains and TRON, 12 Bitcoin reads,
and three reads each on NEAR and Sui. [The method
reference](docs/METHODS.md#base-and-other-evm-chains) lists every method. In
Rust, Base subscriptions are `erpc.base.subscriptions()`.

Sui requests are binary `application/grpc-web+proto`, one per call. Existing Solana, Ethereum, and
Avalanche subscription and standard-chain behavior remains as described in the
[Rust package guide](packages/rust/README.md). Caller-owned direct RPC endpoints
preserve their path and query, use scoped headers, and follow no redirects.
Sui has no call by name, batch, stream, or signing: `executeTransaction` sends a
transaction you have already signed.

### Rust example

This no-run example uses actual Rust APIs and placeholder caller-owned
endpoints, so it requires no credential or live request to read. It exercises
two EVM chains and Sui.

```rust,no_run
use erpc_sdk::{
    ErpcClient, ErpcClientConfig, RpcEndpointConfig, SuiGrpcWebEndpointConfig,
};

#[tokio::main]
async fn main() -> erpc_sdk::Result<()> {
    let erpc = ErpcClient::new(
        ErpcClientConfig::for_rpc()
            .with_base_rpc(RpcEndpointConfig::new("https://base-node.example/rpc"))
            .with_arbitrum_rpc(RpcEndpointConfig::new("https://arbitrum-node.example/rpc"))
            .with_sui_grpc_web(SuiGrpcWebEndpointConfig::new("https://sui-node.example")),
    )?;

    let base_chain_id = erpc.base.rpc.eth_chain_id().send().await?;
    let arbitrum_chain_id = erpc.arbitrum.rpc.eth_chain_id().send().await?;
    let sui_info = erpc.sui.grpc.get_service_info().send().await?;
    println!("{base_chain_id} {arbitrum_chain_id} {}", sui_info.chain);

    erpc.close().await;
    Ok(())
}
```

See the [Rust package guide](packages/rust/README.md) for endpoints, Sui messages,
Bitcoin numbers, and more examples.

## Direct RPC endpoints

> **Warning:** For your own node, set `<chain>Rpc`, such as `solanaRpc`. Do not put its URL
> in `endpoint` or in a `<chain>Endpoint` setting. The SDK sends your ERPC API key to the URL
> in those settings, on most chains as `?api-key=` in the URL. They only select another
> ERPC host. A `<chain>Rpc` URL never receives the key.

The direct RPC configuration introduced in `0.8.0` lets a caller route selected
chain JSON-RPC traffic to a dedicated node without an eRPC API key. Every chain has
a setting. The field names follow the style of each language.

### TypeScript direct RPC configuration

The table and example below use TypeScript's camelCase configuration fields.
The Rust API uses snake_case builders such as `with_solana_rpc`,
`with_base_rpc`, and `with_arbitrum_rpc`; see the [Rust package guide](packages/rust/README.md)
for its complete endpoint mapping.

| TypeScript config field | TypeScript direct namespace(s) |
| --- | --- |
| `solanaRpc` | `erpc.solana.rpc`, `erpc.solana.das`, `erpc.solana.history`, `erpc.solana.leaders`, `erpc.solana.analytics`, and `erpc.solana.subscriptions` |
| `ethereumRpc` | `erpc.ethereum.rpc`, `erpc.ethereum.subscriptions`, and Ethereum EVM quote reads |
| `avalancheCRpc` | `erpc.avalanche.rpc`, `erpc.avalanche.subscriptions`, and C-Chain EVM quote reads |
| `baseRpc` | `erpc.base.rpc` and `erpc.base.subscriptions` |
| `<chain>Rpc` | `erpc.<chain>.rpc` of the other EVM chains, Bitcoin, NEAR, and TRON |
| `tronHttp` | `erpc.tron.wallet` and `erpc.tron.walletSolidity` |
| `suiGrpcWeb` | `erpc.sui.grpc` |

Extended Solana methods depend on the methods and limits supported by the
chosen dedicated RPC provider.

```ts
import { createErpcClient } from '@elsoul/erpc-sdk'

const erpc = createErpcClient({
  solanaRpc: {
    httpUrl: 'https://solana.example/customer/path?region=eu',
  },
  ethereumRpc: {
    httpUrl: 'https://ethereum.example/rpc',
  },
  avalancheCRpc: {
    httpUrl: 'https://avalanche.example/rpc',
  },
})

const slot = await erpc.solana.rpc.getSlot().send()
const chainId = await erpc.ethereum.rpc.eth_chainId().send()
const avalancheChainId = await erpc.avalanche.rpc.eth_chainId().send()
console.log({ slot, chainId, avalancheChainId })
erpc.close()
```

Each supplied `httpUrl` is the complete final HTTP request target: its path and
query are preserved exactly, no eRPC route or `api-key` is appended, and direct
HTTP requests do not follow redirects.

An optional independent `webSocketUrl` enables subscriptions; it is never
derived from `httpUrl`, and a missing URL does not fall back to eRPC. Scoped
`headers` apply only to direct HTTP JSON-RPC requests and are not sent over WSS:

```ts
const subscribed = createErpcClient({
  ethereumRpc: {
    httpUrl: 'https://ethereum.example/rpc',
    webSocketUrl: 'wss://ethereum.example/socket',
    headers: { authorization: 'Bearer node-token' },
  },
})
```

In keyless mode, non-overridden chains and eRPC REST, native, and index services
fail locally with `ERPC_NOT_CONFIGURED` before network I/O. A direct
subscription without `webSocketUrl` also fails locally, even when an eRPC key
is supplied. Add an eRPC API key when those non-overridden eRPC services are
needed. Native AVAX, P/X, proposer VM, Info, and index services remain
eRPC-backed when `avalancheCRpc` is used.

See the language-specific direct RPC guides for [TypeScript](packages/typescript/README.md),
[Rust](packages/rust/README.md), [Python](packages/python/README.md),
[Go](packages/go/README.md), and [Ruby](packages/ruby/README.md).

## Wallets and signing

The ERPC client has no `wallet`, `privateKey`, or `signer` configuration. It
does not import keys or sign locally. `sender`, `from`, `swapperAddress`, and
`feePayer` are public transaction addresses; they do not grant signing
authority. Browser and hardware-wallet integrations keep keys inside the
external signer. There is no `walletSigner` API in this SDK.

| Item | Owner and purpose | Where it is sent |
| --- | --- | --- |
| Wallet private key or signer | The application and its external wallet; signs only after the caller reviews the unsigned envelope | External wallet/signer only |
| ERPC API key | Authentication for configured ERPC transports | ERPC only |
| Direct-RPC headers | Headers explicitly configured for a direct RPC override | That caller-selected direct RPC endpoint only; no ERPC API key is inherited |
| Mayan `builderApiKey` | Separate provider authentication for bridge builds | Mayan `/build` only; never quote, Explorer, or ERPC |
| Public transaction addresses | Route and transaction metadata | The configured RPC or provider request as required |

### External signing and ERPC broadcast

The caller owns approval policy, chain selection, nonce and fee selection, fresh
Solana blockhash handling, transaction review, signing, and confirmation. The
SDK's `prepareExactInputSwap` and Mayan `buildUnsigned` operations return
unsigned data. The handoff is:

```text
unsigned envelope -> external wallet/signer -> signed serialized bytes -> configured ERPC RPC
```

| Chain and unsigned source | Caller-supplied signed bytes | ERPC broadcast method |
| --- | --- | --- |
| EVM: `prepareExactInputSwap` or Mayan `buildUnsigned` | `0x`-prefixed signed transaction hex | `erpc.ethereum.rpc.eth_sendRawTransaction(signedHex).send()` |
| Solana v0: Mayan `buildUnsigned` | Base64 serialized signed v0 transaction | `erpc.solana.rpc.sendTransaction(signedBase64, { encoding: 'base64' }).send()` |

The external signer must be initialized by the application; no wallet signing
helper is supplied by the ERPC SDK. The ERPC `.send()` call makes the RPC
request and does not perform cryptographic signing. An
`eth_signTransaction` call, when exposed by an upstream RPC, is also an upstream
RPC operation and does not prove that the node manages a wallet. A sign-only
integration is required when the caller must retain ERPC broadcast routing; a
sign-and-send integration may use the wallet's own RPC instead.

See the [TypeScript signing and broadcast guide](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/docs/signing-and-broadcast.md)
for fully initialized external-signer helpers and the language package guides for
their corresponding unsigned envelopes. The optional `ethers` and
`@solana/web3.js` examples are consumer integrations and are not ERPC runtime
dependencies.

### Mayan authentication layers

Mayan authentication has three separate layers. Official Mayan quote and swap
documentation says the provider key is optional, and the pinned transaction
builder README also describes `x-api-key` as optional for quote/build:
[Mayan API-key documentation](https://docs.mayan.finance/integration/quote-api#api-key)
and [the pinned transaction-builder authentication section](https://github.com/mayan-finance/tx-builder/blob/e966f16a155cd9091b02ef5d9b91c3f837c228ad/README.md#authentication).

| Layer | SDK/documented behavior | Bounded observation |
| --- | --- | --- |
| Official Mayan provider contract | Key optional according to the linked Mayan docs; provider policy can change | No universal key-required claim is made |
| ERPC SDK local policy | Default `buildUnsigned` without `builderApiKey` fails locally; `allowUnauthenticatedBuild: true` permits a keyless HTTP attempt at the configured endpoint, including the default endpoint | Local default guard is separate from provider authorization |
| Current hosted service check | Quotes remain keyless; provider build authorization is decided by Mayan | At `2026-09-17T11:27:34.223Z`, four EURC/USDC quotes returned HTTP 200, default builds made zero network requests, and explicit anonymous builds reached `/build` and returned HTTP 401 `UNAUTHORIZED`; no authenticated build or settlement evidence was captured |

`builderApiKey` is a Mayan service key and is separate from wallet keys and the
ERPC API key; it is sent only to Mayan `/build`.

## Offline token catalog

The packages include a bounded, source-backed token catalog across
Ethereum, Solana, Avalanche C-Chain, and Base Mainnet. Catalog reads are local:
they do not create a client, need an API key, or access a network.

The public TypeScript names use the chain-qualified constants below. Alias
values are opaque deployment IDs; returned deployments keep their lifecycle
status (`active`, `legacy`, `winding-down`, or `retired`) and native
deployments use `address: null`.

```ts
import {
  findTokenDeploymentsBySymbol,
  getTokenDeployment,
  TOKEN_CHAIN_IDS,
  tokens,
} from '@elsoul/erpc-sdk'

const ethereumUsdc = getTokenDeployment(tokens.ethereum.USDC)
const solanaUsdc = getTokenDeployment(tokens.solana.USDC)
const avalancheUsdc = getTokenDeployment(tokens.avalancheC.USDC)
const baseEurc = getTokenDeployment(tokens.base.EURC)

const usdOnEthereum = findTokenDeploymentsBySymbol(
  TOKEN_CHAIN_IDS.ethereumMainnet,
  'USDC',
)
const eurOnSolana = findTokenDeploymentsBySymbol(
  TOKEN_CHAIN_IDS.solanaMainnet,
  'EURC',
)
const jpyOnAvalanche = findTokenDeploymentsBySymbol(
  TOKEN_CHAIN_IDS.avalancheCMainnet,
  'JPYC',
)

console.log({ ethereumUsdc, solanaUsdc, avalancheUsdc })
console.log({ baseEurc })
console.log({ usdOnEthereum, eurOnSolana, jpyOnAvalanche })
```

The `stableCurrency` filter maps `USD` to U.S. dollar, `EUR` to euro, and
`JPY` to Japanese yen. These are straightforward catalog labels; the bounded
catalog makes no claim of complete coverage, ranking, or market data. See the
[canonical registry guide](registry/README.md) and its
[source notes](registry/SOURCES.md) for fields, evidence, and lookup rules.
All five SDKs expose the corresponding offline list/lookup APIs and catalog
metadata; they do not call a runtime vendor service, RPC endpoint, or current
clock for these reads.

## DEX catalog and RPC-only quotes

The packages include generated DEX, pool, native/wrapped, and
alias records across the five SDKs. The reviewed seed quote tuples are Ethereum
Uniswap V2 (WETH/USDC) and Avalanche LFJ legacy (WAVAX/USDC). Solana Orca
Whirlpools and Raydium CLMM records use classic WSOL/EURC for lookup and pair
discovery; they are not quote-enabled.

`amountIn` is a positive decimal string in the input token's base units.

```ts
import {
  createErpcClient,
  DEX_CHAIN_IDS,
  pools,
  tokens,
} from '@elsoul/erpc-sdk'

const apiKey = process.env.ERPC_API_KEY
if (!apiKey) throw new Error('ERPC_API_KEY is required')

const erpc = createErpcClient({ apiKey })
const quote = await erpc.swap.quoteExactInput({
  chainId: DEX_CHAIN_IDS.ethereum,
  poolDefinitionId: pools.ethereum.UNISWAP_V2_USDC_WETH,
  inputTokenDeploymentId: tokens.ethereum.WETH,
  outputTokenDeploymentId: tokens.ethereum.USDC,
  amountIn: '1000000000000000000',
})

console.log(quote.amountOut)
erpc.close()
```

`quoteExactInput` is a composite async operation and is awaited directly; it
does not have a `.send()` step. Quotes work only on the two seed pools above.
`DEX_CHAIN_IDS` is not a list of the chains with quotes: it names the chains of the pool
catalog, and the Solana pools there have no quotes. On a chain
without pools, such as Base, a quote fails with the code `SWAP_UNSUPPORTED_CHAIN`. To quote
ETH, pass WETH. Low-level JSON-RPC methods remain pending
requests and still use `.send()`. The quote reads the configured EVM RPC and
calculates locally from one block snapshot. Native-to-wrapped definitions are
metadata only; no automatic wrapping is performed. Reviewed unsigned
preparation and RPC simulation for these two EVM routes are introduced in
`0.8.0`; Solana CLMM quotes, multi-hop routing, SDK signing, and SDK sending
remain future work. Low-level JSON-RPC methods remain available through the
chain clients.

Only the reviewed seed pool/token tuples receive quote capability. Discovery
can record new pool and token facts for review, but it does not enable new swap
execution or bridge support.

### Reviewed EVM swap preparation and simulation (introduced in 0.8.0)

The SDK has `prepareExactInputSwap` and `simulateExactInputSwap` for
both directions of the reviewed Ethereum Uniswap
V2 WETH/USDC and Avalanche LFJ WAVAX/USDC tuples. A fresh configured-RPC quote
drives local calldata construction, and the result is an unsigned neutral EVM
envelope with an explicit allowance requirement. The SDK does not approve,
sign, or send it; it does not wrap native assets, execute Solana CLMM routes,
or select a multi-hop route.

Use separate client instances when read and execution preparation should use
different dedicated RPC endpoints:

```ts
const readClient = createErpcClient({
  ethereumRpc: { httpUrl: 'https://read-node.example/rpc' },
})
const executionClient = createErpcClient({
  ethereumRpc: { httpUrl: 'https://execution-node.example/rpc' },
})

const quoteRequest = {
  chainId: DEX_CHAIN_IDS.ethereum,
  poolDefinitionId: pools.ethereum.UNISWAP_V2_USDC_WETH,
  inputTokenDeploymentId: tokens.ethereum.WETH,
  outputTokenDeploymentId: tokens.ethereum.USDC,
  amountIn: '1000000000000000000',
}
const quote = await readClient.swap.quoteExactInput(quoteRequest)

const preparationRequest = {
  ...quoteRequest,
  sender: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  recipient: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  slippageBps: 50,
  deadline: String(Math.floor(Date.now()/1000)+300),
}
const prepared = await executionClient.swap.prepareExactInputSwap(preparationRequest)
const simulation = await executionClient.swap.simulateExactInputSwap(preparationRequest)
console.log({ quote, prepared, simulation })
readClient.close()
executionClient.close()
```

Simulation is read-only and can fail when the caller's wallet has no balance or
allowance. The caller's wallet owns allowance changes, fee and nonce fields,
signing, and broadcasting. See the [DEX and pool registry](registry/DEX.md)
for the reviewed bindings and the five package guides for language-specific
method names. The shared swap fixtures and parity verifier define the
cross-language behavior contract; root's read-only preparation observations are
recorded in the [swap execution evidence packet](registry/evidence/swap-execution-capabilities-2026-09-16.json).

### Mayan Swift v2 bridge introduced in 0.8.0

The SDK has a standalone `createMayanSwiftV2BridgeClient` for native
issued EURC between Ethereum and Solana. It exposes `quoteExactInput`,
`buildUnsigned`, and `getStatus` for the two exact catalog directions. By
default, quotes and builds use `https://tx-builder.mayan.finance` and indexed
status uses `https://explorer-api.mayan.finance/v3`; set `builderEndpoint` and
`explorerEndpoint` to customize those provider endpoints. The adapter uses Mayan's hosted quote,
transaction-builder, source-swap, solver, relayer, Wormhole, and Explorer
services. Its source-side USDC conversion and Solana-origin Jupiter v6
dependency are visible in returned data. This is the explicit bridge-only
external-provider exception; normal SDK swaps remain configured RPC and local
calculation.

The packages include reviewed native-USDC directions with
deployment IDs `deployment-0008` (Ethereum) and `deployment-0010` (Solana).
They use a direct source route with nullable router fields and no
Jupiter/source-swap dependency. The runnable example below uses EURC.

The packages also provide additive local unsigned
construction for all four reviewed routes. `prepareSourceSwap` accepts a
normalized quote, public source and destination addresses, and a caller-supplied
16-byte order nonce; `buildLocalUnsigned` then requires the matching explicitly
configured source RPC. EURC source swaps use the bounded Mayan source route,
while direct USDC uses no source-swap request. Local construction never falls
back to hosted `/build`, reads provider keys, signs, approves, or broadcasts.
See the
[local construction contract](registry/bridge-local-spec.md), [local fixture](registry/fixtures/mayan-swift-v2-local-build-cases.json),
and [reference evidence](registry/evidence/mayan-swift-v2-local-build-2026-09-17.json).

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
[contract](registry/bridge-local-spec.md#error-and-boundary-contract) lists all the reasons
and what helps.

```ts
import { createMayanSwiftV2BridgeClient, TOKEN_CHAIN_IDS } from '@elsoul/erpc-sdk'

const mayanQuoteClient = createMayanSwiftV2BridgeClient({
  builderEndpoint: 'https://tx-builder.mayan.finance',
  explorerEndpoint: 'https://explorer-api.mayan.finance/v3',
})
const quotes = await mayanQuoteClient.quoteExactInput({
  sourceChainId: TOKEN_CHAIN_IDS.ethereumMainnet,
  destinationChainId: TOKEN_CHAIN_IDS.solanaMainnet,
  sourceTokenDeploymentId: 'deployment-0011',
  destinationTokenDeploymentId: 'deployment-0013',
  amountIn: '1000000',
  slippageBps: 50,
})
mayanQuoteClient.close()
const mayanBuilderApiKey = process.env.MAYAN_BUILDER_API_KEY
if (!mayanBuilderApiKey) throw new Error('MAYAN_BUILDER_API_KEY is required for a keyed build')
const mayanBuildClient = createMayanSwiftV2BridgeClient({
  builderEndpoint: 'https://tx-builder.mayan.finance',
  explorerEndpoint: 'https://explorer-api.mayan.finance/v3',
  builderApiKey: mayanBuilderApiKey,
})
const built = await mayanBuildClient.buildUnsigned({
  quote: quotes[0],
  swapperAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  destinationAddress: 'So11111111111111111111111111111111111111112',
})
const sourceTransactionHash = process.env.MAYAN_SOURCE_TRANSACTION_HASH
if (!sourceTransactionHash) throw new Error('MAYAN_SOURCE_TRANSACTION_HASH is required for status')
const status = await mayanBuildClient.getStatus({
  sourceChainId: TOKEN_CHAIN_IDS.ethereumMainnet,
  sourceTransactionHash: sourceTransactionHash,
})
console.log({ built, status })
mayanBuildClient.close()
```

`builderApiKey` is sent only to `/build`; quote and status calls work without
it and never receive an eRPC key or ambient credentials. A keyless build
attempt at any configured endpoint, including the default endpoint, requires
the explicit `allowUnauthenticatedBuild` opt-in; this does not override Mayan's
provider authorization policy. Provider
signatures, transaction semantics, and settlement are structurally checked and
remain locally unverified. The returned transaction is unsigned; the consumer
wallet decides whether to approve, sign, and send. Do not vendor or self-host
the upstream transaction-builder repository, whose licensing is unresolved.
See the [bridge registry](registry/BRIDGE.md) and the package guides for
language-specific constructors and error names. Cross-language bridge behavior
is captured by the [shared fixture registry](registry/fixtures/mayan-swift-v2-cases.json)
and [parity verifier](registry/verify-bridge-parity.mjs); CI and independent
review records remain the source of gate status.

## Offline token rankings

The packages have an offline ranking snapshot and its
metadata. The ranking metric is total supply multiplied by the direct native
pool price, in exact rational native atomic units. It is not circulating market
capitalization. Coverage is explicit; partial coverage and unranked reasons
remain visible in the snapshot. The optional global USD market-cap metric is
rights-gated and disabled by default.

Ranking lookups use exact chain IDs and read no network, vendor API, current
time, or client configuration. Generated records and metadata are immutable in
each SDK. The canonical [ranking artifact](registry/token-rankings.json) and
[ranking configuration](registry/ranking-config.json) carry the current metric,
observation time, status, coverage, digest, and unranked reasons. See the
[ranking implementation](registry/token-rankings.mjs) and the package
entry-point documentation for the language-specific `list` API.

## Source-checkout maintenance

The source checkout has bounded, read-only RPC discovery for Ethereum factory
pairs, Avalanche factory pairs, and Solana program accounts. Verified address
facts are replayed from the configured endpoints in
[`registry/discovery.mjs`](registry/discovery.mjs) using
[`registry/discovery-config.json`](registry/discovery-config.json). Newly
observed tokens use unclassified address-only names and symbols, with
`stableCurrency`, `underlyingAssetId`, and `economicReferenceAssetId` set to
`null` until reviewed.

Admission is capped at 8 tokens and 8 pools per run. Current catalog records,
source evidence, and metadata are maintained in the canonical
[token catalog](registry/token-catalog.json), [DEX and pool catalog](registry/dex-catalog.json),
and [ranking artifact](registry/token-rankings.json).
Direct reviewed native pools use WETH, WAVAX, or classic WSOL and native liquidity floors of 10 ETH,
100 AVAX, or 100 SOL in chain-native atomic units. Discovery state is bounded
and resumable; cap- or dependency-deferred candidates are revalidated from
fresh verified receipts before they can be reconsidered. IDs and aliases are
append-only, and an RPC outage does not retire an existing record.

The daily discovery/ranking maintenance, the hourly read-only pool monitor
with a persisted rotating batch of 32, and the Thursday release preparation
are switched off on GitHub; the
[maintenance runbook](registry/weekly-maintenance.md) says how to use one
again. They prepare reviewable work. Automatic data merge is opt-in through
`ERPC_ENABLE_AUTOMATIC_DATA_MERGE`, which is currently `OFF`: eligible
additive data can merge only after exact CI and applicable branch protection.
Source, schema, adapter, and API changes require manual review, and a person
always starts a release. The local integration evidence is not Actions
promotion provenance.

## Quick starts

### TypeScript

```ts
import { createErpcClient } from '@elsoul/erpc-sdk'

const apiKey = process.env.ERPC_API_KEY
if (!apiKey) throw new Error('ERPC_API_KEY is required')

const erpc = createErpcClient({ apiKey })

const slot = await erpc.solana.rpc.getSlot().send()
const chainId = await erpc.ethereum.rpc.eth_chainId().send()
const avalancheChainId = await erpc.avalanche.rpc.eth_chainId().send()

console.log({ slot, chainId, avalancheChainId })
erpc.close()
```

HTTP JSON-RPC methods return a pending request. Calling `.send()` performs the
request, so request construction stays explicit and future middleware can be
added without changing method signatures.

### Rust

```rust
use erpc_sdk::{ErpcClient, ErpcClientConfig};
use serde_json::json;

let erpc = ErpcClient::new(ErpcClientConfig::new(api_key))?;
let slot = erpc.solana.rpc.get_slot(json!([]))?.send().await?;
let chain_id = erpc.ethereum.rpc.eth_chain_id().send().await?;
let avalanche_chain_id = erpc.avalanche.rpc.eth_chain_id().send().await?;
```

### Python

```python
from erpc_sdk import ErpcClient, ErpcClientConfig

async with ErpcClient(ErpcClientConfig(api_key)) as erpc:
    slot = await erpc.solana.rpc.get_slot().send()
    chain_id = await erpc.ethereum.rpc.eth_chain_id().send()
    avalanche_chain_id = await erpc.avalanche.rpc.eth_chain_id().send()
```

### Go

```go
import erpc "github.com/elsoul/erpc-sdk/packages/go"

client, err := erpc.NewClient(erpc.Config{APIKey: apiKey})
if err != nil {
	return err
}
defer client.Close()

slot, err := client.Solana.RPC.GetSlot(ctx)
chainID, err := client.Ethereum.RPC.ChainID(ctx)
avalancheChainID, err := client.Avalanche.RPC.ChainID(ctx)
```

### Ruby

```ruby
require "erpc_sdk"

begin
  erpc = ERPC::Client.new(ERPC::ClientConfig.new(api_key: api_key))
  slot = erpc.solana.rpc.get_slot.send
  chain_id = erpc.ethereum.rpc.eth_chain_id.send
  avalanche_chain_id = erpc.avalanche.rpc.eth_chain_id.send
ensure
  erpc&.close
end
```

## API overview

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
| `erpc.avalanche.xChain` | X-Chain (`avm.*`) API |
| `erpc.avalanche.pChain` | P-Chain (`platform.*`) API |
| `erpc.avalanche.proposerVm` | P-Chain proposer VM API |
| `erpc.avalanche.info` | Avalanche network upgrade information |
| `erpc.avalanche.index` | C/P/X block and X transaction indexes |
| `erpc.base.rpc`, `erpc.base.subscriptions` | Base JSON-RPC and WebSocket subscriptions |
| `erpc.arbitrum.rpc`, `.polygon`, `.bsc`, `.optimism`, `.kaia`, `.soneium`, `.monad`, `.hyperliquid`, `.arc`, `.robinhood` | JSON-RPC of the other EVM chains |
| `erpc.bitcoin.rpc`, `erpc.near.rpc` | Bitcoin and NEAR JSON-RPC |
| `erpc.tron.rpc`, `erpc.tron.wallet`, `erpc.tron.walletSolidity` | TRON JSON-RPC and HTTP API |
| `erpc.sui.grpc` | Sui gRPC-Web |
| `erpc.account` | ERPC token balance |
| `erpc.usage` | Masked monthly API-key usage; [needs an account key](#monthly-api-key-usage) |
| `cloud.catalog` | Provider-neutral Cloud capabilities |
| `cloud.credit` | Read-only credit snapshot |
| `cloud.resources` | Credential-free Cloud resource inventory |

See [method availability](docs/METHODS.md) for the complete supported catalog
and the server-dependent capabilities planned for later releases.

## Multichain examples

```ts
const block = await erpc.base.rpc.eth_getBlockByNumber('latest', false).send()
const trace = await erpc.arbitrum.rpc
  .debug_traceTransaction(hash, { tracer: 'callTracer' })
  .send()
const height = await erpc.bitcoin.rpc.getBlockCount().send() // 929000n
const account = await erpc.near.rpc.viewAccount('near', { finality: 'final' }).send()
console.log(account.amount) // '5000000000000000000000000', in yoctoNEAR: 5 NEAR
const tronBlock = await erpc.tron.wallet.getNowBlock().send()
const object = await erpc.sui.grpc.getObject('0x6').send()
```

[`examples/typescript/chains.ts`](examples/typescript/chains.ts) is a complete
program. It needs `0.15.0` or later. Each package guide has an example in
its language.

## Solana examples

```ts
const balance = await erpc.solana.rpc.getBalance(address).send()
const asset = await erpc.solana.das.getAsset({ id: assetId }).send()
const leaders = await erpc.solana.leaders.getLeaderSlots(slot).send()

const transactions = await erpc.solana.history
  .getTransactionsForAddress(address, { limit: 20 })
  .send()

const programs = await erpc.solana.analytics
  .jetTopPrograms({ limit: 10 })
  .send()
```

## Solana transaction v1

Solana v1 and its 4096-byte transaction-size support were activated on the
network on 2026-09-15; v0 and legacy transactions remain unchanged. See the
[official larger transaction sizes note](https://solana.com/upgrades/larger-transaction-sizes).
For generic RPC pass-through, pass `maxSupportedTransactionVersion: 1` when
the caller supports v1, and pass a serialized payload with `encoding: 'base64'`
when sending or simulating a larger transaction. The SDK forwards these
options and payloads unchanged; the caller supplies the signed transaction,
and the SDK does not build, sign, or decode it. A server JSON-RPC error such as
`-32015` remains an `ErpcJsonRpcError` with its numeric code and optional data
preserved. The Mayan bridge adapter has a separate provider envelope contract:
it accepts only v0 framing at or below 1232 bytes and rejects v1 until a
provider-specific v1 contract is reviewed. See the [Solana transaction v1
guide](packages/typescript/docs/solana-v1.md).

```ts
const transaction = await erpc.solana.rpc
  .getTransaction(signature, { maxSupportedTransactionVersion: 1 })
  .send()
const sent = await erpc.solana.rpc
  .sendTransaction(serializedBase64, { encoding: 'base64' })
  .send()
```

## Ethereum examples

```ts
const block = await erpc.ethereum.rpc
  .eth_getBlockByNumber('latest', false)
  .send()

const balance = await erpc.ethereum.rpc
  .eth_getBalance(address, 'latest')
  .send()
```

## Avalanche examples

Avalanche C-Chain EVM calls continue to use the Ethereum-compatible catalog, on
`/ava/ext/bc/C/rpc`. Native AVAX, X-Chain, P-Chain, proposer VM, and information methods use named
parameters on `/ava`. Index calls use their required explicit C/P/X routes.

```ts
const chainId = await erpc.avalanche.rpc.eth_chainId().send()
const block = await erpc.avalanche.rpc
  .eth_getBlockByNumber('latest', false)
  .send()

const pHeight = await erpc.avalanche.pChain.getHeight().send()
const xHeight = await erpc.avalanche.xChain.getHeight().send()
const validators = await erpc.avalanche.pChain
  .getCurrentValidators({})
  .send()
const indexedTransaction = await erpc.avalanche.index.xChainTransactions
  .getContainerByID({ id: transactionId })
  .send()

const accepted = await erpc.avalanche.subscriptions.subscribe(
  'newAcceptedTransactions',
  (transaction) => console.log(transaction),
)

await accepted.unsubscribe()
```

Native and Index API namespaces do not support JSON-RPC batches; the SDK rejects
non-empty batches before network I/O. Every namespace retains `raw` access for
forward-compatible exact wire method names.

## Account balance

```ts
const tokenBalance = await erpc.account.getTokenBalance()
console.log(tokenBalance.remaining_tokens)
```

## Monthly API-key usage

ERPC does not accept an RPC key for account data, so `erpc.usage` fails with HTTP 401 on
a client that has one. Create a key under
[Settings > API keys](https://dashboard.erpc.global/en/user/settings/api-keys), which starts with
`erpcat_`, and read the current month or a specific calendar month with a Cloud client.
Results contain only the key length and last four characters; the SDK also projects the
response onto the documented fields so unexpected credential fields are never returned to
application code.

```ts
import { createErpcCloudClient } from '@elsoul/erpc-sdk'

const cloud = createErpcCloudClient({ accessToken: process.env.ERPC_ACCOUNT_KEY! })
const usage = await cloud.usage.getMonthlyApiKeyUsage()
const august = await cloud.usage.getMonthlyApiKeyUsage({
  yearMonth: '2026-08',
})

console.log(usage.totalCredits, august.apiKeys[0]?.apiKeyLast4)
```

## Cloud read client

The Cloud client reads account data with an account key, as above. It does not accept or
retain a refresh credential. Only `cloud.usage` works today. The server does not have the
routes of `cloud.catalog`, `cloud.credit`, and `cloud.resources` yet, so those calls fail.

Cloud resource responses deliberately exclude usernames, passwords, hosts, and
internal product or subscription identifiers. The Cloud OAuth and resource
routes are enabled as a coordinated server rollout; see the roadmap for rollout
status. The CLI owns interactive Device Authorization and keychain storage.

## Batch requests

```ts
const [slot, balance] = await erpc.solana.rpc
  .batch([
    { method: 'getSlot', params: [] },
    { method: 'getBalance', params: [address] },
  ])
  .sendSettled()

if (slot.status === 'fulfilled') console.log(slot.value)
if (balance.status === 'rejected') console.error(balance.reason.message)
```

The SDK sends a batch as one request and never splits it. `sendSettled`, new in 0.19.0, returns
the value or the error of each call, and fails only when the request as a whole fails, for
example with an HTTP error. `send` returns the values, and fails with the error of the first
call that failed, without the other answers. Go has `BatchSettled` next to `Batch`, and Rust,
Python, and Ruby have `send_settled` next to `send`.

Solana, Ethereum, Avalanche, and Base accept at most 256 calls and the other chains 100.
The SDK refuses a larger batch before it sends anything. It also refuses a Solana batch
that mixes an indexed method, such as `getProgramAccounts`, with a standard one, and a
batch in a namespace without batches, such as `erpc.solana.leaders`. At run time it does
not check the method names in a batch; the TypeScript types do.

A call with wrong arguments fails alone on every chain. For a method that does not exist, it
depends on the chain. On Solana, Ethereum, Avalanche, and Base, that call fails alone. On the
other chains, ERPC refuses the whole batch with HTTP 400. It also does so on Ethereum,
Avalanche, and Base for a few methods that it does not serve, such as `eth_sign` on Ethereum.
Use the names in the [method list](docs/METHODS.md).

## WebSocket subscriptions

```ts
const heads = await erpc.ethereum.subscriptions.subscribe(
  'newHeads',
  (header) => console.log(header),
)

const accounts = await erpc.solana.subscriptions.accountSubscribe(
  address,
  (account) => console.log(account),
)

const slots = await erpc.solana.subscriptions.slotSubscribe(
  (update) => console.log(update.slot),
)

await heads.unsubscribe()
await accounts.unsubscribe()
await slots.unsubscribe()
erpc.close()
```

Solana has `accountSubscribe` and `transactionSubscribe`, and from 0.19.0 on
`programSubscribe`, `logsSubscribe`, `signatureSubscribe`, `slotSubscribe`, and
`rootSubscribe`. `signatureSubscribe` gives the result of one transaction and then ends.
`rawSubscribe` starts any other Solana subscription, such as `slotsUpdatesSubscribe`.

A subscription ends with its connection, and the client does not subscribe again by itself.
The guide of each package says how your program sees the end.

Browsers and modern Node.js releases can use their global WebSocket
implementation. Other runtimes can pass a compatible constructor with the
`webSocket` client option.

## Error handling

```ts
import {
  ErpcHttpError,
  ErpcJsonRpcError,
  ErpcTimeoutError,
} from '@elsoul/erpc-sdk'

try {
  await erpc.solana.rpc.getSlot().send()
} catch (error) {
  if (error instanceof ErpcJsonRpcError) {
    console.error(error.rpcCode, error.message, error.data)
  }
  else if (error instanceof ErpcHttpError) console.error(error.status)
  else if (error instanceof ErpcTimeoutError) console.error('Timed out')
  else throw error
}
```

When ERPC recognizes why a call failed on an EVM chain, NEAR or Bitcoin,
`error.message` says so and `error.data.reason` names it, such as
`INSUFFICIENT_FUNDS` or `BLOCK_RANGE_TOO_LARGE`. For a reverted call `rpcCode` is
`3` and `error.data` is the revert data as a hex string. If the node did not return revert
data, `error.data` is an object and its `reason` is `EXECUTION_REVERTED`. When the message is
`ERPC upstream error` or `ERPC request failed`, the reason is not known.

A response with an HTTP error status raises `ErpcHttpError` instead. From 0.17.0
on, its `reason` is what the endpoint said, and its `retryAfterMs` is how long the
endpoint asks to wait, from the seconds of its `Retry-After` header. Both are absent when the
endpoint did not send them, and a browser may hide `retryAfterMs`.

HTTP 400 usually means that the chain does not serve the method. Do not repeat the call:
check the name in the [method list](docs/METHODS.md), and then the arguments.

HTTP 401, 402, or 403 means that ERPC refused the call because of the key or the account.
Check in the [dashboard](https://dashboard.erpc.global) that the key is an RPC key and has not
expired, that it allows your IP address and origin, and that your account is active and has
tokens left. The same cause can have a different status, and other words in `reason`, on
another chain.

When no answer arrives, the call fails with `ErpcTransportError`. From 0.17.0
on, its `reason` is `dns`, `refused`, `unreachable`, `closed`, or `tls`, and it is
absent when it is not known, as in a browser. After `dns` and `refused` the request
was not sent. After `closed` the endpoint may have received it, so check whether a
transaction landed before you send it again. From 0.19.0 on, a WebSocket that cannot
connect gives the same reasons, and `httpStatus` is the HTTP status when the endpoint
refused it. In TypeScript, the WebSocket class of Node.js and of browsers hides both, so
check the key with an HTTP call there.

When a WebSocket connection is lost, the calls that wait for an answer fail with
`ErpcTransportError`, and a subscription gives your program the same error. From 0.20.0 on, it
says why, if the server has closed the connection: `closeCode` is the code, and the message has
the reason, such as `ERPC WebSocket connection closed with code 1008: The API key is no longer
valid, or no longer allowed from this address or origin`. The code 1008 means that the key, the
account, or a limit does not allow the connection, so read the reason before you connect again.
`closeCode` is absent when the connection was cut off.

`SwapQuoteError`, `SwapExecutionError`, and `BridgeError` are not subclasses of `ErpcError`.
Only in Ruby do they share a parent class, `ERPC::Error`, with the errors above.

Python and Ruby name the time to wait `retry_after`, in seconds, the status of a refused
WebSocket `http_status`, and the code of a closed one `close_code`. Go has `RetryAfter`,
`Reason`, `Status`, and `CloseCode` on `*erpc.Error`. Rust says why a connection failed in the
message of `ErpcError::Transport`. From 0.19.0 on, `http_status()` returns the status of this
error and of `ErpcError::Http`, and from 0.20.0 on, `close_code()` returns the code.

Error URLs redact the API key. Requests are not retried automatically, which
avoids unexpectedly repeating state-changing calls. In Go, `net/http` itself sends a
request again when an HTTP/2 endpoint closes the connection before it handles the
request, or resets the request. For a `POST` the SDK stops this after a few times. A
`GET`, which only reads, is also sent again when its connection fails.

## Raw methods

Typed catalogs cover every method currently exposed by ERPC. New server methods
can be called before the next SDK release through the raw escape hatch:

```ts
const result = await erpc.solana.rpc
  .raw<MyResult>('futureMethod', [{ enabled: true }])
  .send()
```

## Configuration

```ts
const erpc = createErpcClient({
  apiKey,
  endpoint: 'https://edge.erpc.global',
  avalancheEndpoint: 'https://ava-rpc.erpc.global',
  accountEndpoint: 'https://solana-rpc.erpc.global',
  userEndpoint: 'https://user-api.erpc.global',
  timeoutMs: 30_000,
  fetch: customFetch,
  webSocket: CustomWebSocket,
})
```

`apiKey` is required for default eRPC connections. The direct settings of each
chain, such as `solanaRpc`, `baseRpc`, `bitcoinRpc`, `tronHttp`, or `suiGrpcWeb`,
need no key. `endpoint` and the `<chain>Endpoint` settings, such as
`avalancheEndpoint`, select another ERPC host and [receive your API key](#direct-rpc-endpoints),
so never put the URL of your own node there.
Default endpoints and timeout values are exported for applications that need to
inspect them.

From 0.18.0 on, a program that reads only Solana, Ethereum, or Avalanche can
create [the client of that chain
alone](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript/README.md#a-program-that-reads-one-chain),
which is about a seventh of the size.

</details>

## Development

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
corepack pnpm test
corepack pnpm build
corepack pnpm pack:check
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
cargo package --package erpc-sdk
cd packages/ruby
bundle install
bundle exec rake
bundle exec rake package
```

Live smoke tests are opt-in and require a real ERPC key:

```bash
ERPC_API_KEY=your_key corepack pnpm --filter @elsoul/erpc-sdk test:live
```

Prefer loading the key from a protected local environment file so it does not
enter shell history. Never commit credentials.

## Documentation

- [Method availability](docs/METHODS.md)
- [DEX and pool catalog](registry/DEX.md)
- [Bridge capability registry](registry/BRIDGE.md)
- [Registry roadmap](registry/ROADMAP.md)
- [Maintenance runbook](registry/weekly-maintenance.md)
- [Solana transaction v1 guide](packages/typescript/docs/solana-v1.md)
- [Changelog](CHANGELOG.md)
- [Roadmap](ROADMAP.md)
- [Release process](docs/RELEASING.md)

### Security, governance, and compliance

- [Security policy](SECURITY.md)
- [Governance](GOVERNANCE.md)
- [Contributing](CONTRIBUTING.md)
- [Compliance evidence index](docs/compliance/README.md)
- [Secret exposure response](docs/secret-exposure-response.md)
- [Release verification](docs/verify-release.md)

## Release model

A human manually dispatches release preparation from `main`. After reviewed
preparation and publish steps pass all package proofs, the workflow creates the
exact version tags and GitHub Release automatically. Merging a change never
publishes a package. See the
[release process](docs/RELEASING.md) for initial setup and release steps.

## License

The repository's original SDK source remains under [MIT](LICENSE). The
published Rust `0.20.0` package uses `MIT AND Apache-2.0`: original Rust SDK
source is covered by [`packages/rust/LICENSE`](packages/rust/LICENSE), while
the adapted Sui projection and the `swqos` feature's adapted Agave certificate layout carry
[`packages/rust/LICENSES/Apache-2.0.txt`](packages/rust/LICENSES/Apache-2.0.txt)
and the provenance recorded in
[`packages/rust/THIRD_PARTY_NOTICES.md`](packages/rust/THIRD_PARTY_NOTICES.md).

The four published non-Rust `0.20.0` packages use the aggregate expression
`MIT AND Apache-2.0 AND BSD-3-Clause` for the original SDK, the adapted
Mysten Sui schema projection, and Google's Timestamp projection. In the Go
and Python packages, the adapted Agave client certificate layout of the
`swqos` code is also under Apache-2.0. Their
component notices and exact license texts are included in:

- [TypeScript third-party notices](packages/typescript/THIRD_PARTY_NOTICES.md), [Apache-2.0 text](packages/typescript/LICENSES/Apache-2.0.txt), and [Google BSD-3-Clause text](packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt)
- [Python third-party notices](packages/python/THIRD_PARTY_NOTICES.md), [Apache-2.0 text](packages/python/LICENSES/Apache-2.0.txt), and [Google BSD-3-Clause text](packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt)
- [Go third-party notices](packages/go/THIRD_PARTY_NOTICES.md), [Apache-2.0 text](packages/go/LICENSES/Apache-2.0.txt), and [Google BSD-3-Clause text](packages/go/LICENSES/BSD-3-Clause-Google-Protobuf.txt)
- [Ruby third-party notices](packages/ruby/THIRD_PARTY_NOTICES.md), [Apache-2.0 text](packages/ruby/LICENSES/Apache-2.0.txt), and [Google BSD-3-Clause text](packages/ruby/LICENSES/BSD-3-Clause-Google-Protobuf.txt)

The five artifacts are publicly available at `0.20.0`. These notices
describe source and component provenance; they do not certify legal compliance
or CE conformity.

[erpc-sdk-home]: https://erpc.global/en/doc/erpc-sdk/overview/

