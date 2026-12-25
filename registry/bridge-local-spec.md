# Mayan Swift v2 local unsigned construction contract

Status: approved implementation contract of 2026-09-17, last changed on
2026-12-25. This document is the shared source for the five language ports. It
describes local preparation and unsigned construction; it does not add signing,
custody, submission, broadcast, settlement, or a new bridge route.

Until 2026-12-25 this contract admitted an EURC source swap by its exact route:
one function of one router on Ethereum, and two pinned pools on Solana. The
provider then changed its routes, and every EURC order was refused. Now the
route is the provider's choice, and the client bounds what an order can lose
whatever the route is:

| What is bounded | Where |
| --- | --- |
| Who signs, which account pays how much, and where the USDC arrives | [Source-swap union](#source-swap-union) |
| The least USDC that the order is sure of | [Least USDC of a source swap](#least-usdc-of-a-source-swap) |
| The programs of a Solana route, and what the wallet still holds after it | [The wallet on Solana](#the-wallet-on-solana) |
| What a refund costs, and how long an order can lock the tokens | [Limits of a quote](#limits-of-a-quote) |

The packages have the two native USDC rows and local construction since `0.9.0`.
Hosted `buildUnsigned` and its DTO are unchanged. Local construction is an
explicit pair of operations:

```text
prepareSourceSwap(context) -> sourceSwapPlan
buildLocalUnsigned(context + sourceSwapPlan) -> unsigned build
```

There is no fallback from local construction to the hosted `/build` endpoint.

## Reviewed route bindings

Only these four canonical routes are accepted. Route lookup always matches the
source and destination chain IDs together with both token deployment IDs.

| Capability | Source deployment | Destination deployment | Source token | Destination token | Auction mode |
| --- | --- | --- | --- | --- | --- |
| `bridge-mayan-swift-v2-eurc-eth-sol` | `deployment-0011` | `deployment-0013` | Ethereum EURC `0x1abaea1f7c830bd89acc67ec4af516284b1bc33c` | Solana EURC `HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr` | 2 |
| `bridge-mayan-swift-v2-eurc-sol-eth` | `deployment-0013` | `deployment-0011` | Solana EURC `HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr` | Ethereum EURC `0x1abaea1f7c830bd89acc67ec4af516284b1bc33c` | 2 |
| `bridge-mayan-swift-v2-usdc-eth-sol` | `deployment-0008` | `deployment-0010` | Ethereum USDC `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48` | Solana USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | 3 |
| `bridge-mayan-swift-v2-usdc-sol-eth` | `deployment-0010` | `deployment-0008` | Solana USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | Ethereum USDC `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48` | 3 |

The Ethereum Swift contract is
`0x40ffe85a28dc9993541449464d7529a922142960`; the Solana Swift V2 program is
`mayan34VedncxdK2XobtvWFDXQASUTBXhUVzt2kKgny`. Ethereum uses Forwarder
`0x337685fdab40d39bd02028545a4ffa7d287cc3e2`; EURC uses selector
`0x30dedc57`, and USDC uses `0xe4269fc4`. The provider wire standard for a
Solana token is `spl`; the registry standard is `spl-token`.

## Inputs and normalization

The local context has exactly these keys:

```text
quote, swapperAddress, destinationAddress, orderNonce
```

A local build takes the same context and `sourceSwapPlan`. It can also take
`minimumSourceUsdcAmount`, the least USDC of the source swap that the caller
accepts, as a canonical positive uint64 decimal string of base units. It is not
given when it is absent, null, `None`, `nil`, or, in Go, an empty string. Rust
has a method of its own for it, `build_local_unsigned_with_minimum`.

`orderNonce` is a caller-supplied, fresh, lowercase `0x` plus 32-hex-digit
value. It is 16 public random bytes used for order uniqueness and is never a
private key. EVM addresses are normalized to lowercase non-zero 20-byte hex;
Solana addresses are canonical 32-byte base58. `quote` is the existing hosted
normalized quote, with its exact `rawSignedQuoteJson` retained. Production
parsing rejects any provider `memoHex`; the oracle sets `memoHex` only on a
cloned quote to reproduce `quoteId[16] || orderNonce[16]` as `random32`.

The raw quote must satisfy the existing Swift V2 boundary and these local
construction fields:

- `type` is `SWIFT`, `swiftVersion` is `V2`, `gasless` is false,
  `onlyBridging` is false, and `swiftWrapAndLock` is absent or false.
  `gasDrop`, `referrerBps`, and `protocolBps` are present and zero, as a number
  or as the text `"0"`.
- `swiftAuctionMode` is exactly 2 or 3 and is preserved in all hashes, ABI
  fields, and Solana init bytes. EURC references use 2; native-USDC references
  use 3. Mode 3 requires equal expected and minimum destination output.
- `suggestedPriorityFee`, the price that the caller pays for a compute unit on
  Solana, is absent or an integer from 0 to 100000.
- Custom payload, memo, referrers, custom refund, permits, approval batches,
  Token-2022, Jito, separate swap transactions, extra caller instructions,
  unsupported chains, and unsupported tokens fail before provider or RPC I/O.
  There is no `memoHex` key at all. `customPayload`, `referrer`,
  `referrerAddress`, `swiftRefundAddress`, `permit`, `approval`,
  `approvalBatch`, `separateSwapTx`, `jito`, and `extraInstructions` are absent,
  null, false, or an empty text. Any other value fails, and so does `0`.
- Amounts, minima, and deadlines are canonical positive decimal strings bounded
  to uint64 where the DTO requires base units. Relayer fees are canonical uint64
  decimal strings and may be zero. The original
  quote DTO is not rewritten by local construction.
- `submitRelayerFee64` is 0 for an order from Solana. It pays whoever submits the
  order. Here the wallet is both the relayer and the trader of the Swift init, and
  the program then refuses every other value (error 6037). An order from Ethereum
  does not carry this fee, so any uint64 passes there.

`minimumIntermediateAmount` is exact `effectiveAmountIn64` for direct USDC.
For EURC, parse the raw positive plain-decimal `minMiddleAmount` lexeme and
floor to six decimals. The exact decimal result is the encoded amount. Also
calculate the pinned JS conversion with binary64 mantissa/exponent arithmetic:
correctly rounded IEEE754 conversion, exact multiplication by 10^7, nearest
integer with positive ties upward, then integer division by 10. That is how the
provider's own code converts, and it gives one unit more for about 5 % of all
numbers, such as `1.00000099` (exact floor 1000000, pinned conversion 1000001).
Accept a difference of this one unit, and refuse every other difference. The
order always asks for the exact floor. Exponents, nonfinite values,
underflow-to-zero, overflow, malformed forms, and contradictory direct-USDC
`minMiddleAmount` values are rejected before I/O. Destination minima use the
canonical `minAmountOutBaseUnits` string, and both conversions of
`minAmountOut` must give exactly that amount; never derive it through a
floating-point token amount.
The other decimals, `effectiveAmountIn`, `expectedAmountOut`, and `minReceived`,
are not compared. Their base-unit fields are.

A JSON number counts by its value. One that binary64 cannot hold, such as
`1e400`, makes its whole document invalid. A client may refuse an integer that
is written with a fraction or an exponent, such as `6.0`. JavaScript cannot tell
it from `6`, and no recorded answer of the provider has one.

All raw and normalized quote binding checks run before source-swap or RPC I/O.
The raw `evmSwapRouterAddress`, token, amount, destination-minimum, signature,
and slippage fields must agree with the reviewed route and normalized quote.
`evmSwapRouterCalldata` is a provider hint and need not be byte-equal to a
refreshed source-swap response. For EURC from Ethereum it is absent, null, or
`0x` and 1 to 16384 bytes; anything else fails before I/O. The other routes have
no use for it, and a client does not look at it there. A valid refreshed
response is checked by its own bounded router, token, and amount bindings.

### Limits of a quote

Two limits hold for all four routes, in `prepareSourceSwap` and again in
`buildLocalUnsigned`, before any I/O. The provider signs both values. They cost
the caller something only when nobody fills the order. All numbers are exact
integers.

- Refund fees: a refund pays the source USDC of the order to the trader, also for
  an EURC order, and takes `cancelRelayerFee64` and `refundRelayerFee64` out of
  it. With `fees` as their sum, and `agreed` as
  `amountIn - minimumAmountOut`, or 0 when that is negative:

  ```text
  (fees - 10000000) * amountIn <= minimumIntermediateAmount * agreed
  ```

  Beside 10 USDC, the fees may take no larger share of the order than the caller
  agreed to lose when it is filled. The left side can have 129 bits; one that
  128 bits cannot hold is too large. The reason is `refund-fees-too-high`. The
  check is the last one on the raw quote.
- Deadline: a quote with less than `minimumQuoteValiditySeconds` left is
  `BRIDGE_QUOTE_EXPIRED`, and one with more than 86400 seconds left is refused
  with the reason `deadline-too-far`. The provider's own orders last less than
  an hour.

`buildLocalUnsigned` then refuses a `minimumIntermediateAmount` below
`minimumSourceUsdcAmount`, when that is given, with the reason
`minimum-too-low`. This holds for direct USDC too, where the minimum is
`amountIn`.

## Plan DTO

The plan has this exact key set and stable order:

```text
planKind, providerId, capabilityId, sourceChainId, destinationChainId,
sourceTokenDeploymentId, destinationTokenDeploymentId, quoteId,
rawQuoteSha256, orderNonce, swapperAddress, destinationAddress, orderHash,
quoteBindingHash, minimumIntermediateAmount, sourceSwap, planHash
```

Values are:

- `planKind: "mayan-swift-v2-local-source-swap"` and
  `providerId: "mayan-swift-v2"`;
- route and quote fields copied from the exact four-field capability match;
- `rawQuoteSha256` as lowercase SHA-256 of the exact UTF-8 raw quote bytes;
- `orderHash` as lowercase `0x`-prefixed Keccak-256 of the 272-byte Swift V2
  order preimage below;
- `quoteBindingHash` and `planHash` as lowercase unprefixed SHA-256 values;
- normalized public addresses and the caller nonce;
- `sourceSwap` from the closed union below.

### Source-swap union

Direct USDC uses exactly `{ "kind": "none" }`. It makes no source-swap HTTP
request and does not inherit the EURC source-swap builder or Jupiter dependency.

Ethereum-source EURC uses:

```text
kind, routerAddress, calldata, rawResponseSha256, rawProviderSourceSwapJson
```

`kind` is `evm-router`; the router address and calldata are normalized hex,
`rawResponseSha256` hashes the exact source-swap response body, and
`rawProviderSourceSwapJson` retains that exact body.

The response must name the router that the signed quote names, and give 4 to
16384 bytes of calldata for it. It cannot provide an alternate transaction or
recipient. The router is neither the source token nor USDC: a token in its place
could move what the wallet once allowed the Forwarder to spend. The function
that the calldata calls, and what else is in it, is the provider's choice. The
Forwarder takes exactly the EURC of the order, and reverts when the router gives
back less than `minimumIntermediateAmount` USDC. So the
[least USDC](#least-usdc-of-a-source-swap) bounds what a router can cost.

Solana-source EURC uses:

```text
kind, instructions, addressLookupTableAddresses,
rawResponseSha256, rawProviderSourceSwapJson
```

`kind` is `solana-jupiter-v6`. Each instruction has exactly
`programId, accounts, dataBase64`, and each account has exactly
`pubkey, isSigner, isWritable`. The plan ALT list contains provider ALTs only;
the local builder prepends the fixed Mayan ALT and deduplicates the final list
in first-seen order. The semantic instruction order is compute, setup, direct
Jupiter; Swift init is added by the local builder.

The source response has these parts:

- `computeBudgetInstructions`: at most two instructions, each with zero
  accounts; tag `02` has a four-byte little-endian unit limit no greater than
  `1400000`, and tag `03` has an eight-byte little-endian micro-lamport price
  no greater than `100000`;
- `setupInstructions`: only associated-token-account creation for the state
  USDC ATA and optional trader USDC ATA, with the exact derived accounts,
  swapper payer, and six canonical account metas; idempotent data is `01` and
  legacy creation data is empty;
- `swapInstruction`: one instruction of Jupiter V6, described below;
- `cleanupInstruction`, `tokenLedgerInstruction`, and `otherInstructions`
  are null/empty. `simulationError` is absent or null, and `separateSwapTx` and
  `jito` are absent, null, or false. Every other instruction fails closed.

The swap instruction is `route_v2`, with the discriminator `bb64facc31c4af14`.
Its first ten accounts are fixed:

| Account | Address | Signer | Writable |
| ---: | --- | --- | --- |
| 0 | the swapper | yes | no |
| 1 | the swapper's EURC ATA | no | yes |
| 2 | the swapper's USDC ATA | no | yes |
| 3 | the EURC mint | no | no |
| 4 | the USDC mint | no | no |
| 5, 6 | the SPL Token program | no | no |
| 7 | the USDC ATA of the order's state | no | yes |
| 8 | the event authority `D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf` | no | no |
| 9 | Jupiter V6 | no | no |

No account after them is a signer, and an instruction has at most 64 accounts.
Its data has at least 34 bytes:

| Offset | Bytes | Value |
| ---: | ---: | --- |
| 0 | 8 | the discriminator |
| 8 | 8 | the input: exactly `amountIn` |
| 16 | 8 | the quoted output: at least `minimumIntermediateAmount` |
| 24 | 2 | the slippage in basis points: at most 10000 |
| 26 | 4 | two fees of the route: 0 |
| 30 | | the steps of the route |

Numbers are little-endian. The other accounts, the steps, and `quoteResponse`,
which only describes them, are the provider's choice. `prepareSourceSwap` does
not judge them. `buildLocalUnsigned` reads the accounts and bounds what a route
can do: see [The wallet on Solana](#the-wallet-on-solana). Harmless response
metadata such as timing, simulation slot, and quote reports is never promoted to
the plan; any field that would execute is checked or rejected.

Jupiter's quoted output threshold may be below Swift's `amountInMin`. Preserve
the exact Jupiter route and do not rewrite its slippage to force equality; the
following Swift init in the same atomic transaction protects the exact
intermediate amount. A `simulationError: null` field alone is not proof of that
protection or of settlement.

## Least USDC of a source swap

`minimumIntermediateAmount` is all the USDC that an order is sure of, on both
chains, and the provider chooses it. So `buildLocalUnsigned` compares it with an
independent price from the source chain, for an EURC order whose request has no
`minimumSourceUsdcAmount`. With `price` in US dollars for one euro coin, with
eight decimals, and exact integers:

```text
minimumIntermediateAmount * 10^8 * 10^4 >= amountIn * price * (10^4 - slippageBps - 100)
```

The minimum may be below the price by the slippage that the caller chose, and by
one percent more. Otherwise the reason is `minimum-too-low`. The largest product
has 141 bits.

| Source chain | Price | How it is read | Oldest |
| --- | --- | --- | ---: |
| Ethereum | Chainlink EUR / USD, `0xb49f677943bc038e9857d61e7d053caa2c1734c1` | `eth_call` of `latestRoundData()`, `0xfeaf968c`. The answer is `0x` and exactly 320 hex digits: five words. The second word is the price, the fourth is the time. | 90000 s |
| Solana | Pyth EURC / USD, `HyBsZY1UiGttbQ3ppBmnFVss9rmDAEvEbtYxdfjNAqBZ` | A `PriceUpdateV2` account, below | 3600 s |

The account on Solana belongs to `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`
and has at least 101 bytes. Numbers are little-endian and signed:

| Offset | Bytes | Value |
| ---: | ---: | --- |
| 0 | 8 | `22f123639d7ef4cd`, the kind of the account |
| 40 | 1 | 1: fully verified |
| 41 | 32 | the feed `76fa85158bf14ede77087fe3ae472f66213f6ea2f5b411cb2de472794990fa5c` |
| 73 | 8 | the price |
| 89 | 4 | the exponent, -8 |
| 93 | 8 | the time of the price |

The price is positive, and both the price and its time fit into 63 bits. A price
whose time is before now minus the oldest age is too old. Whenever one of these
conditions does not hold, the reason is `price-unavailable`, and the caller can
pass a minimum of their own. A feed that has moved more than the allowance since
its last value refuses an honest quote, or lets a minimum pass that is as much
too low; so does a euro coin that is not worth a euro, on Ethereum.

## The wallet on Solana

Jupiter V6 and the pool programs of a route get the wallet's signature, with the
right to write to the wallet and to its EURC and USDC accounts. So an EURC build
from Solana reads the accounts of the swap before it, and ends with three
instructions that compare what the wallet then holds.

The accounts to read are, in this order and each once: the swapper, its EURC ATA,
its USDC ATA, the price account, and the accounts of the swap instruction. Of
each, the client reads the first 1024 bytes, `owner`, `executable`, and
`lamports`, a safe non-negative JSON integer. An account that does not exist is
null. Then it checks, in this order:

1. In the order above, every account that exists, except the swapper and its two
   token accounts: an executable one is one of the four programs below, and no
   other one has the 32 bytes of the swapper's address in its data. Otherwise the
   reason is `route-not-supported`. A program can call only programs that its own
   instruction names. So a route cannot reach another program that exists when the
   build reads the accounts, and it cannot touch another token account, stake
   account, or multisig that the wallet has then. The comparisons at the end bound
   a program that appears later.

   ```text
   TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA   SPL Token
   JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4   Jupiter V6
   whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc   Orca Whirlpool
   CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK   Raydium CLMM
   ```

2. The swapper exists; otherwise the reason is `insufficient-balance`. It belongs
   to the System program and has no data; otherwise the reason is
   `wallet-not-supported`.
3. Its EURC account, and then its USDC account: one that does not exist holds 0.
   One that exists belongs to the SPL Token program, has 165 bytes, its mint at
   offset 0, the swapper at 32, the state 1 (not frozen) at 108, and neither a
   delegate (the four bytes at 72 are 0) nor a close authority (the four bytes at
   129 are 0). Otherwise the reason is `wallet-not-supported`. The amount is the
   uint64 at 64.
4. The EURC account holds at least `amountIn`; otherwise the reason is
   `insufficient-balance`.
5. The price, unless the request has its own minimum:
   [Least USDC of a source swap](#least-usdc-of-a-source-swap).

The last three instructions of the transaction, after the Swift init, compare and
write nothing. Each one is an instruction of Lighthouse,
`L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`, a program that nobody can change,
with one account that is neither signer nor writable, wrapped in the CPI proxy
like the init:

| Account | Data |
| --- | --- |
| EURC ATA of the swapper | `0a0004 02 <amount> 04 030000 070000 08` |
| USDC ATA of the swapper | `0a0004 02 <amount> 04 030000 070000 08` |
| the swapper | `060003 00 <lamports> 04 01 0000000000000000 00 030000` |

`<amount>` and `<lamports>` are little-endian uint64 values: what the EURC account
held minus `amountIn`, what the USDC account held, and what the swapper held minus
10000000 lamports, or 0 when that is negative. The first two say that the account
holds this amount or more, has no delegate and no close authority, and belongs to
the owner that its address is made of. The third says that the wallet holds these
lamports or more, has no data, and belongs to the System program.

When one of them does not hold, the whole transaction fails, and only its fee is
lost. That also happens when the wallet spends from these accounts between the
build and the transaction; the caller then builds again. The error is
`Custom(6400 + n)`, where `n` counts the facts of a comparison from 0 in the order
above, or `Custom(6009)` when an account is gone. What arrives in the wallet after
the build is not covered.

## Hash and order preimage contract

Canonical JSON is recursive key-sorted compact UTF-8 JSON. Arrays retain order;
objects sort keys by code-unit order; strings use JSON escaping; numbers are
finite JSON numbers only; SHA-256 digests are lowercase hex.

`quoteBindingHash` hashes this exact object:

```json
{
  "capabilityId": "...",
  "destinationAddress": "...",
  "destinationChainId": "...",
  "destinationTokenDeploymentId": "...",
  "orderNonce": "0x...",
  "quoteId": "0x...",
  "rawQuoteSha256": "...",
  "sourceChainId": "...",
  "sourceTokenDeploymentId": "...",
  "swapperAddress": "..."
}
```

`planHash` hashes the exact object `{ "quoteBindingHash": "...",
"sourceSwap": <normalized sourceSwap> }`. `rawProviderSourceSwapJson` is
excluded from the plan hash, while its `rawResponseSha256` remains included.

The Swift V2 order preimage is exactly 272 bytes, big-endian for uint16/uint64:

| Offset | Size | Field |
| ---: | ---: | --- |
| 0 | 1 | default payload type `1` |
| 1 | 32 | trader, Wormhole-native encoding of refund address or swapper |
| 33 | 2 | source Wormhole chain ID |
| 35 | 32 | source USDC token, Wormhole-native encoding |
| 67 | 32 | destination address, Wormhole-native encoding |
| 99 | 2 | destination Wormhole chain ID |
| 101 | 32 | destination token, Wormhole-native encoding |
| 133 | 8 | canonical destination minimum (`minAmountOutBaseUnits`) |
| 141 | 8 | gas drop, zero |
| 149 | 8 | cancel relayer fee |
| 157 | 8 | refund relayer fee |
| 165 | 8 | deadline |
| 173 | 32 | default referrer bytes, all zero |
| 205 | 1 | referrer BPS, zero |
| 206 | 1 | Mayan protocol BPS, zero |
| 207 | 1 | exact auction mode, 2 or 3 |
| 208 | 32 | `quoteId` 16 bytes followed by `orderNonce` 16 bytes |
| 240 | 32 | default custom-payload hash bytes, all zero |

`orderHash` is Keccak-256 of these exact bytes. No signature or subgroup
validation is implied by this hash.

## Local build DTO

The local build has this exact key set:

```text
buildKind, providerId, capabilityId, quote, sourceChainId,
destinationChainId, sourceSwapPlan, transaction, allowance,
construction, validation
```

`buildKind` is `mayan-swift-v2-local-unsigned`. `quote` is unchanged from the
validated hosted quote. `transaction` uses the existing EVM or Solana unsigned
envelope shape. `allowance` is the exact source-token requirement for
Ethereum-source routes and null for Solana-source routes.

`construction` has exactly:

```text
mode, referenceCommit, orderNonce, orderHash, minimumIntermediateAmount,
effectiveDependencies, sourceRpcEvidence
```

Effective dependencies remove `mayan-hosted-transaction-builder`, retain the
other original dependencies in their original order, and append exactly
`configured-ethereum-rpc` or `configured-solana-rpc` for the source chain. Then
come `chainlink-eur-usd-price` or `pyth-eurc-usd-price` when the build compared
its minimum with that price, and `lighthouse-assertions` for EURC from Solana.
EURC retains its hosted source-swap service and Solana-origin Jupiter only where
applicable. The original quote dependency array remains unchanged.

`validation` has exactly:

```json
{
  "level": "local-structural",
  "quoteSignatureLocallyVerified": false,
  "planBindingLocallyVerified": true,
  "transactionBytesLocallyConstructed": true,
  "settlementLocallyVerified": false
}
```

These are consistency and construction labels. RPC code/address checks are not
a security audit; provider signatures, remote swap semantics, and settlement
remain unverified.

## RPC and source-swap transport

Mayan source-swap HTTP is anonymous, bounded, and read-only. Source RPC calls
use only the explicitly configured endpoint and its explicitly configured
headers; those RPC credentials never flow to Mayan. Neither path uses a public
fallback or ambient redirect, and direct USDC performs no source-swap request.

The deterministic RPC trace uses JSON key order `jsonrpc,id,method,params`,
`jsonrpc: "2.0"`, numeric `id: 1`, and response ID `1`:

Every configured source-RPC request carries lowercase `accept: application/json`
and `content-type: application/json`, followed only by headers explicitly
configured for that source RPC. These headers are part of the frozen trace;
RPC credentials and ERPC authorization never flow to Mayan source-swap HTTP.

1. EVM: `eth_chainId` with `[]`, then `eth_getCode` with `[address,"latest"]`
   in Forwarder, Swift, then EURC-router order. Record
   `rpcChainId: "0x1"` and non-empty code hashes. An EURC build without a minimum
   of its own then sends `eth_call` with
   `[{ "to": "0xb49f677943bc038e9857d61e7d053caa2c1734c1", "data": "0xfeaf968c" }, "latest"]`.
2. Solana: `getGenesisHash` with `[]`, `getLatestBlockhash` with
   `{ "commitment": "confirmed" }`, then `getMultipleAccounts` with the fixed
   Mayan ALT followed by deduplicated provider ALTs and
   `{ "encoding": "base64", "commitment": "confirmed", "minContextSlot": <safe JSON number> }`.
   Require the account context slot to be at least the blockhash context slot.
   An EURC build then sends a second `getMultipleAccounts`, with the addresses of
   [The wallet on Solana](#the-wallet-on-solana) and
   `{ "encoding": "base64", "commitment": "confirmed", "dataSlice": { "offset": 0, "length": 1024 }, "minContextSlot": <the same number> }`.
   It has the same rule for its context slot. An answer of another shape, or with
   another number of accounts, fails with `BRIDGE_SOURCE_RPC_INVALID_RESPONSE`.

Every JSON-RPC request is emitted with the exact prefix
`{"jsonrpc":"2.0","id":1,"method":` and the closed key order
`jsonrpc,id,method,params`. Requests remain fixed in the shared fixture traces.
The local transport validates each selected response envelope before promoting
its result: response `jsonrpc` must be `"2.0"`, response `id` must be numeric
`1`, and malformed, missing, null, string, or wrong IDs fail immediately. An
`error` that is not `null` fails also beside a `result`, and other members do
not count. Like the signed quote and the source-swap response, a response fails
when an object in it has the same key twice. A
response body whose parsed depth exceeds 32 or whose streamed bytes exceed 1 MiB
also fails before the next RPC is issued. The response-envelope mutation
descriptor changes only the selected response envelope or body framing; it
never changes the outgoing request trace or the response `result`.

Blockhash context-slot and last-valid-height failures therefore carry only the
genesis and blockhash request prefix. Account-context-slot failures occur on the
first account request and carry three Solana RPC requests.

Streaming limits apply while reading the body, including timeout and abort
through body completion. Incomplete bodies are disposed before the sanitized
error is returned. Solana slots and block heights are safe non-negative JSON
integers; negative, unsafe, fractional, or string values are rejected.

Frozen configured RPC URLs include an explicit trailing `/` when the endpoint
has an empty path; this preserves the direct transport's canonical URL bytes.

`sourceRpcEvidence` contains no endpoint or header values:

```text
EVM: {kind:"evm", rpcChainId:"0x1", code:[{address,keccak256}]}
Solana: {kind:"solana", genesisHash, blockhashContextSlot,
         accountContextSlot, recentBlockhash, lastValidBlockHeight,
         lookupTables:[{address,dataSha256}]}
```

Slots and heights are canonical decimal strings. EVM code hashes are lowercase
`0x` plus 64 hex digits; ALT data hashes are lowercase 64-hex SHA-256 values.
This evidence records identity and consistency observations and does not imply
contract or account audit.

ALT decoding requires the type discriminator, executable flag, lookup-table
owner, deactivation `u64.MAX`, authority option/layout, and address data
length. If `lastExtendedSlot == accountContextSlot`, only the active prefix
with indexes below `lastExtendedStartIndex` may be used. A same-slot active
prefix is a valid positive boundary. Inactive entries are valid table metadata
but must be omitted from compiled lookups. Future extensions,
malformed metadata, and owner or executable mismatches fail with the sanitized
RPC-invalid error.

The local source-swap GET uses `/get-swap/evm` or `/get-swap/solana` under the
configured source-swap endpoint with the exact allowlisted query order captured
in the local fixture. The raw response body, request trace, and SHA-256 are
frozen. Time and simulation metadata are not included in DTO hashes.

## EVM construction

Build `createOrderWithToken` calldata with discriminator `0xa3a30834`, then
wrap it in Forwarder `forwardERC20` for direct USDC or
`swapAndForwardERC20` for EURC. Use value `0`, Ethereum chain `1`, exact
source amount, exact six-decimal intermediate minimum, Swift target,
destination, deadline, fees, mode, and `random32`. Permit is zero and payload
is empty. The router response cannot supply a transaction, recipient, or
override. Return the exact allowance requirement without approving.

## Solana construction

Derive the Swift state PDA from `["STATE_SOURCE", orderHash, u16LE(2)]` and
derive native Solana ATAs with the ZIP215-compatible public-point predicate.
Direct USDC uses proxy-wrapped state ATA creation, SPL transfer, Swift init,
and an optional bounded compute instruction. EURC uses proxy-wrapped ATA setup,
direct Jupiter route-v2, proxy-wrapped Swift init, then the three comparisons of
[The wallet on Solana](#the-wallet-on-solana). Keep all of them in one atomic v0
transaction.

Swift init is 198 bytes with discriminator `204c290c27a284db`; it carries exact
minimum intermediate amount, amount-out minimum, destination, deadline, fees,
auction mode, and random bytes. The fee payer is the only signer. Compile with
a fresh configured-RPC blockhash and validated ALTs, zero placeholder
signatures, and total serialized size at most 1232 bytes; the reason for a larger
one is `transaction-too-large`. Reject extra signers, separate messages, cleanup,
and unsupported instructions.

The local implementation does not claim that a provider `simulationError:null`
proves success. The exact destination ATA and following init must remain in one
transaction. Underfill safeguards require a separate reviewed proof; they do
not establish end-to-end settlement.

### Final-size boundary vector

The `build-solana-final-size-cap` case is the route with 25 accounts of
`build-eurc-solana-to-ethereum-raydium`, and a node that answers with two valid
but empty lookup tables (56-byte metadata, deactivation `u64::MAX`,
last-extended fields zero). Without address compression the transaction is larger
than 1232 bytes, and the build fails with `BRIDGE_LOCAL_BUILD_INVALID` and the
reason `transaction-too-large`. With its tables it has 973 bytes. The boundary
descriptor denotes this result; it is not a DTO field and does not require an
artificial 1233-byte transaction.

## Shared local fixture and oracle

`fixtures/mayan-swift-v2-local-build-cases.json` is a synthetic, source-backed
fixture. It contains 37 prepare cases and 47 build cases: nine prepare positives
(including two credential-boundary controls), eight build positives, and 67 closed
rejection rows. The fixture has the deterministic digest
`5bfd62dadc404cd39079cb65b782ae74860aaec7ff368140613917907619528c`.
It carries rich raw quotes, exact source-swap response bodies, raw RPC mocks,
deterministic public addresses/nonces, and rejection cases covering route,
quote, nonce, plan replay, source-swap bytes/program/accounts/signers/amounts,
RPC identity/failure/malformed accounts/ALT/blockhash, timeout/abort, size and
fee caps, and direct-USDC zero-I/O.

The quotes and routes of `eurc-ethereum-to-solana-another-router` and
`eurc-solana-to-ethereum-two-pools` are answers of the provider from 2026-12-24.
The wallet of the second one is replaced everywhere in it. The others are from
2026-09-17. The accounts of the routes are as they were on 2026-12-25, with the
first 8 bytes of their data; the accounts of the wallets and the prices are made
up. Transactions of the TypeScript client became the expected ones after a program
without the SDK had decoded them: the swap is the provider's, unchanged, and what
the two older Solana builds gained is the three comparisons.

The existing hosted fixture remains byte-identical and is referenced only by
its frozen SHA-256 `3c414e362b518a3845e365c3c7c6f78e43984aae396be19817ddb53bb0da6283`
and semantic 51-case digest
`843748ff68a12d32b0fee400093b9f25eed0f8100bc4082de5d693a9cd6db53a`.

The [check cases](./BRIDGE.md#fixtures-evidence-and-parity) are for the checks of this
contract that the two fixtures do not reach. All five clients give the same answer to each
of them. For a malformed document without a case, the error code can differ.

`reference-mayan-local-build.mjs` loads only the pinned official
`@mayanfinance/swap-sdk` 15.2.2 from a caller-supplied temporary reference
directory. It may perform bounded anonymous quote/source-swap/read-RPC capture
for fixture creation, or replay frozen responses. It never calls `/build`,
reads keys, signs, simulates, submits, or broadcasts. It sets `memoHex` only on
an oracle quote clone; production quote parsing never sees that field.

`prepare-eurc-credential-forwarding` and
`prepare-eurc-hosted-build-forbidden` are positive boundary controls retained
under their historical IDs. They execute the same valid Ethereum EURC source
GET and return the same plan bytes as the canonical prepare case while carrying
`builderApiKey: "synthetic-builder-api-key"`, unused
`builderEndpoint: "https://unused-builder.invalid"`, and a distinct configured
source-RPC authorization header. The source trace remains anonymous and there
are zero RPC or hosted-build requests.

The oracle output is evidence of the pinned SDK's byte construction, not proof
of the ERPC implementation, provider authorization, or settlement. Native
package captures must call the native public methods and report actual runtime
outputs; a canonical expected snapshot is not a native capture.

The local fixture envelope has exactly these keys:

```text
schemaVersion, fixtureKind, capabilityAsOfDate, capabilityDigest,
hostedFixtureSha256, hostedFixtureSemanticSha256, localFixtureDigest, referenceCommit,
officialSdkVersion, oracle, quotes, sourceSwapMocks, rpcMocks, cases
```

`oracle` contains the test-only `memoHex` clone values and never enters a
production quote. `quotes` contains seven rich raw provider quote records,
including the quote-bound Raydium route used for the size boundary.
Each record has `quoteId`, `capabilityId`, `rawQuoteJson`,
`rawQuoteSha256`, and the normalized hosted quote; the raw quote does not
contain the oracle-only `memoHex`. `sourceSwapMocks` contains exact
anonymous GET request/response bodies for EURC routes. `rpcMocks` contains exact
JSON-RPC request/response bodies for the configured source endpoint. RPC mock
IDs are numeric `1` in the frozen fixture even though a live web3 client may
choose another request ID; replay matching ignores only that transport ID and
returns the checked request ID.

Each case has exactly:

```text
caseId, method, source, capabilityId, quoteId, context,
sourceSwapMockIds, rpcMockIds, sourceSwapPlanRef, expected, httpTrace,
rpcTrace, mutation, config
```

`method` is `prepareSourceSwap` or `buildLocalUnsigned`; `source` is
`synthetic`; `context` has exactly `quoteRef`, `swapperAddress`,
`destinationAddress`, and `orderNonce`. Build cases set `sourceSwapPlanRef` to
the prepare case ID; prepare cases set it to null. Positive cases carry complete
`expected` plans/builds and exact request traces. Negative cases carry an
explicit closed `mutation` or transport descriptor, an expected fixed error
with its reason when it has one, and zero or the specified bounded I/O trace. No package test may select a
mutation by case-name magic.

Rejection cases use a closed, test-only descriptor. The descriptor is either
`{kind:"transport",event:<event>}`, `{kind:"boundary",path:"solana.finalTransactionBytes",value:"1233"}`,
or `{kind:<set-kind>,path:<path>,value:<scalar>}`. Set kinds are
`context-set`, `quote-normalized-set`, `quote-raw-set`,
`source-swap-response-set`, `rpc-response-set`, `rpc-envelope-set`, `plan-set`,
and `config-set`.
The accepted paths are frozen to the corresponding input families: route and
address fields for `context-set`; route, amount, deadline, quote ID, and
source-swap fields for `quote-normalized-set`; raw Swift mode, decimal,
contract, feature, memo, gas, and priority fields for `quote-raw-set`; router
or route-v2 program/account/data fields for `source-swap-response-set`;
`eth_chainId.result`, `eth_getCode.result`, `getGenesisHash.result`,
`getLatestBlockhash.value.blockhash`, safe slot/height fields, ALT owner and
executable flags, or `getMultipleAccounts.value[0]`/`.data[0]` for
`rpc-response-set`, where `getMultipleAccounts` is the request for the lookup
tables, the one without `dataSlice`; `boundary` empties the same tables; response `jsonrpc`, `version`, `id`, `depth`, and `size`
for `rpc-envelope-set`; plan nonce/hash/minimum/source-swap fields
for `plan-set`; and the three local-build endpoint fields for `config-set`.
Transport events are `source-swap-timeout`, `source-swap-abort`,
`rpc-transport-error`, `rpc-timeout`, and `rpc-abort`. A descriptor is data for fixture runners; no
runner may branch on case IDs.

`rpc-envelope-set` is a closed descriptor with exactly
`{kind,path,value}`. `jsonrpc` and `version` target `response.jsonrpc`, `id`
targets `response.id`, and `depth` and `size` describe the bounded response
body mutation. Outgoing request bytes remain canonical; the response `result`
remains the frozen fixture oracle. Envelope and transport regressions use only the
sanitized `BRIDGE_SOURCE_RPC_INVALID_RESPONSE`, `BRIDGE_TIMEOUT`, or
`BRIDGE_ABORTED` codes; no endpoint, header, body, or native cause is exposed.

The rows of 2026-09-24 cover signer and ATA-owner flags; ALT
type/owner/executable/deactivation/authority/layout/start-index and future
extension checks and the inactive-entry size boundary; raw
destination-minimum and normalized quote binding,
signature/router/provider-minimum/slippage mismatches; RPC envelope ID/version,
depth/size and safe slot/height checks; and full response-body transport limits.

ALT diagnostic vector table:

| Case | Valid source buffer | Isolated change | Expected result |
| --- | --- | --- | --- |
| `build-usdc-solana-alt-type-discriminator` | fixed populated ALT | u32 LE offset 0 → tag `2` | RPC-invalid |
| `build-usdc-solana-alt-deactivated` | fixed populated ALT | u64 LE offset 4 → deactivation `0` | RPC-invalid |
| `build-usdc-solana-alt-authority-layout` | fixed populated ALT | option byte offset 21 → invalid tag `2` | RPC-invalid |
| `build-usdc-solana-alt-future-extension` | fixed populated ALT | u64 LE offset 12 → context slot + 1 | RPC-invalid |
| `build-usdc-solana-alt-start-index-out-of-range` | fixed populated ALT | start byte offset 20 → `255` | RPC-invalid |
| `build-eurc-solana-raydium-same-slot-inactive-index` | populated Orca/Raydium ALTs | both extension slots → account context, start byte → `0` | inactive entries omitted; local-build-invalid, `transaction-too-large` |

The local fixture's deterministic content digest is SHA-256 of the canonical
JSON projection `{ "quotes": <quotes>, "sourceSwapMocks": <sourceSwapMocks>,
"rpcMocks": <rpcMocks>, "cases": <cases> }`; it excludes the envelope,
`oracle` metadata, and the digest field itself. Native snapshot envelopes carry
this value as `localFixtureDigest` alongside the frozen hosted fixture digest.

The native parity snapshot keeps `snapshotKind: "bridge-native-runtime"`, moves
to `snapshotVersion: 2`, and adds `hostedFixtureDigest` and
`localFixtureDigest`. Its behavior keys are `quote`, `build`, `status`,
`prepareSourceSwap`, and `buildLocalUnsigned`. All five languages must provide
actual native outputs for all five behavior keys; a canonical expected object or
fixture-driver label is not execution evidence.

The verifier and CI require snapshot version 2 by default. Version 1 contains
only hosted behavior and is rejected unless the caller explicitly opts in with
the CLI `--allow-legacy-v1` flag or the exported `verifySnapshots` option
`{allowLegacyV1: true}`. Legacy opt-in does not establish local parity.

## Error and boundary contract

Local implementations mirror these fixed, secret-free errors:

| Code | Message |
| --- | --- |
| `BRIDGE_LOCAL_RPC_REQUIRED` | `Bridge local source RPC is required` |
| `BRIDGE_SOURCE_RPC_TRANSPORT` | `Bridge source RPC transport failed` |
| `BRIDGE_SOURCE_RPC_INVALID_RESPONSE` | `Bridge source RPC response is invalid` |
| `BRIDGE_LOCAL_PLAN_INVALID` | `Bridge local source-swap plan is invalid` |
| `BRIDGE_LOCAL_BUILD_INVALID` | `Bridge local unsigned build is invalid` |

An error of `BRIDGE_LOCAL_PLAN_INVALID` or `BRIDGE_LOCAL_BUILD_INVALID` can have a
`reason`, for a refusal that the caller can do something about. Then its message
ends with a colon, a space, and the reason, such as
`Bridge local unsigned build is invalid: price-unavailable`. Every other error has
no reason. The reasons are these eight:

| Reason | What it means | What helps |
| --- | --- | --- |
| `refund-fees-too-high` | A refund of the order would take too much out of it. | another quote |
| `deadline-too-far` | The order could lock the tokens for more than a day. | another quote |
| `minimum-too-low` | The least USDC of the swap is below the caller's own minimum, or too far below the price. | another quote |
| `route-not-supported` | The route has a program, or an account of the wallet, that the SDK does not allow. | another plan |
| `insufficient-balance` | The wallet holds less EURC than the order takes, or no SOL at all. | funds |
| `wallet-not-supported` | The wallet is no plain account, or its EURC or USDC account is frozen, or has a delegate or a close authority. | a revoke, or another wallet |
| `price-unavailable` | There is no price, or it is too old. | `minimumSourceUsdcAmount`, or time |
| `transaction-too-large` | The route has more accounts than a transaction can name. | another plan, or a smaller amount |

`prepareSourceSwap` can give the first two, and `buildLocalUnsigned` all of them.

Existing invalid-argument, quote-mismatch, quote-expired, timeout, abort, and
provider error meanings remain unchanged. No error exposes endpoint URLs,
headers, response bodies, keys, or native causes.
