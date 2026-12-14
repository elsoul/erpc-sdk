# `@elsoul/erpc-sdk-swqos`

Send Solana transactions you have already signed to
[ERPC](https://erpc.global) SWQoS Premium entries over QUIC from Node.js. The
package is a thin layer over the Rust client in `erpc-sdk`: every connection,
check, and send runs in a native addon, and this package gives it TypeScript
types, error classes, and `swqosConfirm`, which reads whether the transaction
landed.

This guide describes version `0.14.0-rc.1`. Check the
[npm registry versions](https://registry.npmjs.org/%40elsoul%2Ferpc-sdk-swqos)
for published package availability before installing.

## Install

```sh
npm install @elsoul/erpc-sdk-swqos@next
```

Node.js 20 or later, on one of the [platforms](#supported-platforms) below. The
package carries its ESM, CommonJS, and TypeScript declarations (for both module
systems). You also need an ERPC SWQoS Premium subscription (the contract and
the price are in the [SWQoS Premium
guide](https://erpc.global/en/doc/rpc/swqos-premium/); you subscribe in the
[dashboard](https://dashboard.erpc.global/en/user/swqos)) and the Solana CLI
(`solana-keygen`; [install it](https://docs.anza.xyz/cli/install)).

## Create and register an identity

The identity is an Ed25519 keypair that authenticates your QUIC connection. It
is not a wallet and never signs a transaction. Create it with the Solana CLI;
the second command prints the public key to register for SWQoS Premium:

```sh
solana-keygen new --no-bip39-passphrase --silent --outfile ~/.config/solana/erpc-swqos-identity.json
solana-keygen pubkey ~/.config/solana/erpc-swqos-identity.json
```

Sign in to the dashboard at <https://dashboard.erpc.global/en/user/swqos>,
choose a region, enter the public key, and confirm the hourly contract. Each
contract covers one region, so the examples below use Frankfurt; use the region
you registered. The hourly price is shown before you confirm and listed at
<https://erpc.global/en/price/>. It is paid from your ERPC Credit balance, and a
contract starts only when the balance covers one hour of all your hourly
billing, including this contract. If the balance runs out, the contract ends
and does not resume when you top up. If the key is not accepted for
registration, the contract ends without a refund of the credit already paid.
Closing the connection does not end the contract; see [End the contract when
you finish](#end-the-contract-when-you-finish). The full terms are in the
[SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/).

Registration takes about 30 seconds to reach the entries. Until the key is
registered, connecting fails with `not_allowlisted`. That is also the quickest
way to check your setup, as below.

## First connection

Save this as `first-connection.mjs` in a project where the package is
installed, and run `node first-connection.mjs`. The examples use top-level
`await`, so they are ES modules: in a `.ts` file, set `"type": "module"` in the
project's `package.json` (or name the file `.mts`), or TypeScript reports
TS1309.

```js
import { Swqos, SwqosConnectError, SwqosIdentity } from '@elsoul/erpc-sdk-swqos'

const identity = SwqosIdentity.fromFile('~/.config/solana/erpc-swqos-identity.json')
console.log('identity', identity.publicKey)

// Optional: the IP:port your subscription names, instead of the bundled address.
const endpoint = process.env.ERPC_SWQOS_ENDPOINT

try {
  const swqos = await Swqos.connect({
    identity,
    regions: ['frankfurt'],
    ...(endpoint ? { endpoints: { frankfurt: endpoint } } : {}),
  })
  console.log(swqos.connections())
  await swqos.close()
} catch (error) {
  if (!(error instanceof SwqosConnectError)) throw error
  console.error(error.kind, error.region, error.identity)
  console.error(error.nextStep)
  process.exitCode = 1
}
```

With a key that is not registered, `error.kind` is `not_allowlisted`,
`error.identity` is the public key the entry refused, and `error.nextStep` tells
you to register it. After you register the key, the same script prints the
connection: region, address, handshake time, and the `serverIdentity` the entry
presented.

## Send a transaction

Save this as `send.mjs`. It reads the landing through `@elsoul/erpc-sdk`, so
install that too (`npm install @elsoul/erpc-sdk@^0.14.0`) and set `ERPC_API_KEY`
to an API key from the [ERPC dashboard](https://dashboard.erpc.global/). Set
`SWQOS_SIGNED_TRANSACTION` to a transaction you signed, as base64: the wire
bytes your library serialises after signing, for example
`Buffer.from(serialized).toString('base64')`.

```js
import { createErpcClient } from '@elsoul/erpc-sdk'
import { Swqos, SwqosIdentity, swqosConfirm } from '@elsoul/erpc-sdk-swqos'

// The bytes of a transaction you signed elsewhere, here as base64.
for (const name of ['SWQOS_SIGNED_TRANSACTION', 'ERPC_API_KEY']) {
  if (!process.env[name]) {
    console.error(`Set ${name} first; see the text above this example.`)
    process.exit(1)
  }
}
const signedTransaction = Buffer.from(process.env.SWQOS_SIGNED_TRANSACTION, 'base64')

const swqos = await Swqos.connect({
  identity: SwqosIdentity.fromFile('~/.config/solana/erpc-swqos-identity.json'),
  regions: ['frankfurt'], // one region per contract; list more only if you have a contract for each
})
try {
  const sent = await swqos.send(signedTransaction) // handed to QUIC, sent once
  console.log('sent', sent.signature, 'to', sent.region)
  await sent.acknowledged() // whoever answered the connection received every byte
  console.log('acknowledged')

  const erpc = createErpcClient({ apiKey: process.env.ERPC_API_KEY })
  try {
    const landing = await swqosConfirm(erpc.solana, sent)
    console.log(landing) // switch on landing.kind, as below
  } finally {
    erpc.close()
  }
} finally {
  await swqos.close()
}
```

`swqosConfirm` reads through a Solana JSON-RPC client. This example uses
`@elsoul/erpc-sdk`, but any client with `rpc.getSignatureStatuses` and
`rpc.isBlockhashValid` works. Its result is one
of `landed` (with `slot` and `commitment`), `failed` (it landed and its fee was
charged), `blockhash_expired` (it can no longer land), or `timed_out`. Tell
them apart by `kind`:

```js
// landing.kind: 'landed' | 'failed' | 'blockhash_expired' | 'timed_out'
// 'landed': slot, commitment    'failed': slot, commitment, error
// 'timed_out': seenInSlot (a number, or undefined)    'blockhash_expired': no more fields
```

Options:
`commitment` (default `confirmed`), `timeoutMs` (90000), `pollIntervalMs`
(400), and `initialTimeoutMs` (5000).

A runnable version that takes regions on the command line is in the
repository, at
[`packages/typescript-swqos/examples/swqos_quickstart.ts`](https://github.com/elsoul/erpc-sdk/blob/main/packages/typescript-swqos/examples/swqos_quickstart.ts).
The npm package does not contain `examples/`: run it from a clone of the
repository, after `build` and `build:addon` (Rust 1.85 or later). It connects,
prints each region's handshake time and server identity, and sends only when
you pass `--transaction <base64>` or set `SWQOS_SIGNED_TRANSACTION`:

```sh
git clone https://github.com/elsoul/erpc-sdk.git
cd erpc-sdk
corepack pnpm install
corepack pnpm --filter @elsoul/erpc-sdk build
corepack pnpm --filter @elsoul/erpc-sdk-swqos build
corepack pnpm --filter @elsoul/erpc-sdk-swqos build:addon
cd packages/typescript-swqos
export ERPC_SWQOS_IDENTITY="$(cat ~/.config/solana/erpc-swqos-identity.json)"
node examples/swqos_quickstart.ts frankfurt amsterdam
node examples/swqos_quickstart.ts --nearest 2
node examples/swqos_quickstart.ts london --endpoint "$ERPC_SWQOS_ENDPOINT"
```

Each contract covers one region. A connect with `regions` and no `nearest`
fails with the first refused region's `SwqosConnectError` and keeps no
connection, so list two regions only if you have a contract for each.
`--nearest N` handshakes with every candidate region and keeps the `N` fastest.
A region you have no contract for is not an error there: it is recorded in
`swqos.warnings()` as `region_unavailable` (the example prints it), and the
connection goes on with the regions that connected. The connect fails only when
no region connected.

Node.js 22.18 or later runs the file as it is; older versions need a
TypeScript runner such as `tsx`.

## Add an optional tip

`SWQOS_TIP_RECIPIENTS`, `SWQOS_MIN_TIP_LAMPORTS`, `SWQOS_TIP_DATA_AS_OF`, and
`tipRecipient()` are available from 0.13.2. A tip is optional: without one, the
transaction is still sent to the leader's TPU over the staked SWQoS connection.
To add one, put a System Program transfer of at least `SWQOS_MIN_TIP_LAMPORTS`
(a `bigint`: 1,000,000 lamports, 0.001 SOL) to one of the ten
`SWQOS_TIP_RECIPIENTS` in the same transaction, before you sign it.
`tipRecipient()` picks one for you and picks again on every call, so calls
spread across the accounts; two calls in a row can return the same one. `SWQOS_TIP_RECIPIENTS` is frozen; to choose one yourself,
index it. In a v0 transaction keep the recipient in the static account list,
not in an address lookup table. The SDK does not build transactions, so create
the instruction with the Solana library your application already uses. This
example uses `@solana/kit` and `@solana-program/system`:

```sh
npm install @solana/kit @solana-program/system
```

```ts
import { SWQOS_MIN_TIP_LAMPORTS, tipRecipient } from '@elsoul/erpc-sdk-swqos'
import { getTransferSolInstruction } from '@solana-program/system'
import { address, type TransactionSigner } from '@solana/kit'

// Optional. `payer` is the fee payer's signer. Append the instruction to your
// transaction message, then sign.
export function swqosTipInstruction(payer: TransactionSigner) {
  return getTransferSolInstruction({
    source: payer,
    destination: address(tipRecipient()),
    amount: SWQOS_MIN_TIP_LAMPORTS,
  })
}
```

In a durable-nonce transaction, keep the nonce advance as the first instruction
and add one tip.

## End the contract when you finish

Close the connection with `await swqos.close()`, then end the hourly contract
with **Cancel now** in the dashboard. Closing the connection or your program
does not end the contract, and hourly billing continues until you end it. Each
hour is billed in advance, and unused minutes are not refunded.

## Pass the identity through the environment

```sh
export ERPC_SWQOS_IDENTITY="$(cat ~/.config/solana/erpc-swqos-identity.json)"
```

```js
const identity = SwqosIdentity.fromEnv('ERPC_SWQOS_IDENTITY')
```

`SwqosIdentity` also has `fromFile(path)`, `fromJson(text)`,
`fromKeypairBytes(bytes)` (the 64-byte Solana layout), and `fromSeed(seed)`
(32 bytes). `fromEnv` and `fromFile` read the key in Rust, so it does not pass
through JavaScript. `fromJson`, `fromKeypairBytes`, and `fromSeed` take a string
or bytes you already hold: that value stays in your process's memory and the
SDK does not erase it (clear bytes with `fill(0)` once the call returns). The
identity itself is held in Rust: printing, `String(...)`, and
`JSON.stringify(...)` of it give the public key only, and an error never
carries the key, a file path, or a variable name.

## Regions and options

The six regions, as `SWQOS_REGIONS` lists them (with the codes of
`SWQOS_REGION_CODES`): `frankfurt` (FRA), `amsterdam` (AMS), `london` (LON),
`ny` (NY), `tokyo` (TYO), and `singapore` (SGP). A contract covers one region.

`Swqos.connect(options)` takes:

| Option | Meaning |
| --- | --- |
| `identity` | The QUIC identity (a `SwqosIdentity`). Required. |
| `regions` | Regions to connect to, one connection each; a send goes through the first live one in this order. |
| `nearest` | Handshake with each candidate region (`regions`, or every region) and keep this many, fastest first. Each contract covers one region, but a candidate that could not connect, such as one with no contract, is recorded in `swqos.warnings()` and the connection goes on with the rest; it fails only when none connected. Without `nearest`, a refusal from any region in `regions` fails the connect. |
| `endpoints` | Overrides the entry address of a region, as `"IP:port"`, by region name. |
| `connectTimeoutMs` | Time allowed for one handshake, in milliseconds (default 5000). |
| `sendTimeoutMs` | Time allowed for one send to hand its bytes to QUIC, in milliseconds (default 2000). |
| `provider` | The provider (default `erpc_swqos`, the only one). |

## Errors

Every failure is a `SwqosError` subclass, and the class follows the stage the
failure happened in. Each carries `stage`, `kind`, and `nextStep` (one sentence
on what to do; the `message` ends with it too), and some add fields such as
`region`, `identity`, `retryAfterMs`, or `handedOff`.

| Stage | Class | `kind` values |
| --- | --- | --- |
| `config` | `SwqosConfigError` | `identity_env_missing`, `identity_format`, `identity_mismatch`, `identity_file`, `missing_identity`, `no_regions`, `duplicate_region`, `invalid_nearest`, `invalid_address`, `invalid_option`, `transport`, `unsupported_platform` |
| `check` | `SwqosCheckError` | `truncated`, `trailing_bytes`, `too_large`, `signature_count_mismatch`, `empty_signature`, `unsupported_format`, `malformed` |
| `connect` | `SwqosConnectError` | `not_allowlisted`, `rejected`, `alpn_mismatch`, `timeout`, `unreachable`, `connect_budget_exhausted`, `server_authentication_failed`, `reopen_cancelled` |
| `send` | `SwqosSendError` | `connection_lost`, `stream_stopped`, `timeout` |
| `confirm` | `SwqosConfirmError` | `rpc`, `unexpected_response` |

A failure the addon reports with a kind this version does not know has the
`kind` `unknown`.

This continues the Send a transaction example above (`swqos` and
`signedTransaction` are defined there):

```js
import { SwqosCheckError, SwqosConnectError, SwqosSendError } from '@elsoul/erpc-sdk-swqos'

try {
  const sent = await swqos.send(signedTransaction)
  await sent.acknowledged()
} catch (error) {
  if (error instanceof SwqosCheckError) {
    // Nothing was sent: the bytes are not a valid signed transaction.
  } else if (error instanceof SwqosSendError && error.handedOff === true) {
    // The bytes may have arrived: read the landing status before sending again.
  } else if (error instanceof SwqosConnectError && error.kind === 'connect_budget_exhausted') {
    // Wait error.retryAfterMs milliseconds.
  }
  throw error
}
```

A send is never retried automatically. When `kind` is `connection_lost` or
`stream_stopped` after the bytes were handed to QUIC (`handedOff: true`), the
transaction may still land, so read its status with `swqosConfirm` before
sending it again.

## What to know

- The identity authenticates the QUIC connection only. It is not a wallet and
  never signs a transaction; the SDK sends the signed bytes it is given.
- Before writing, `send` checks the bytes against legacy, v0, and v1
  (SIMD-0385): signature count, no all-zero signature, size (1232 bytes for
  legacy and v0, 4096 for v1 and per stream), and no truncated or trailing
  bytes. The entries drop malformed transactions without a reply.
- The SDK accepts signed transactions with or without a tip instruction.
  Without a tip, the transaction is still sent to the leader's TPU over the
  staked SWQoS connection. If it carries a tip that meets the conditions in
  the [SWQoS Premium guide](https://erpc.global/en/doc/rpc/swqos-premium/)
  and the slot's leader runs a block engine that SWQoS Premium is connected
  to, the transaction is also sent to that block engine. In other slots, the
  tip adds no delivery path.
- `send` returns when the bytes are handed to QUIC, `sent.acknowledged()` when
  whoever answered the connection has received them, and `swqosConfirm` when
  the transaction has landed, failed, or expired, or when its timeout passes.
  It reports `blockhash_expired` only when it has never seen the transaction,
  has seen the blockhash valid, then found it expired in the finalized bank, and
  then found no status with a read that searches transaction history, from
  banks in that order and within 150 slots of the valid read. This assumes the
  RPC node has caught up with the cluster's finalized chain, and that history
  read needs an RPC that keeps transaction history. For a durable-nonce
  transaction it never reports `blockhash_expired`; the read ends in
  `timed_out`.
- `nearest: n` handshakes with each candidate region (`regions`, or every
  region) and keeps the `n` fastest, fastest first. It measures the round trip
  from your machine to each entry, not how fast an entry reaches the leader.
  Each contract covers one region, so a candidate you have no contract for
  cannot connect. It is recorded in `swqos.warnings()` as `region_unavailable`
  and the connection goes on with the others; the connect fails only when no
  candidate connected. With `regions` alone, one refused region fails the
  connect. Each candidate counts against the connection limit below, so
  `nearest` with no `regions` uses 6 of the 8.
- The entry operator documents a limit of 8 new connections per minute per
  identity. The SDK counts its own attempts in one process, across all
  regions, and rejects with `connect_budget_exhausted` instead of waiting when
  it reaches 8. It cannot see other processes, which count against the same
  limit when they use the same identity.
- The SDK does not authenticate the entry by its key. There is no certificate
  chain to check, and the provider does not keep an entry's certificate key
  stable, so the SDK compares it with nothing. It still requires the entry to
  hold the private key of the certificate it presents, and
  `swqos.connections()` reports that key as `serverIdentity` for diagnostics.
  The SDK sends only transactions you already signed, so whoever answers cannot
  change them, but it could read them before they land, drop them, or delay
  them. `sent.acknowledged()` means only that whoever answered received the
  bytes, not that the provider's entry did; read the landing with
  `swqosConfirm`.
- Entry addresses ship as dated SDK data (`SWQOS_DATA_AS_OF`); override an
  address with `endpoints`, as `"IP:port"`. The tip accounts and the minimum are
  dated separately (`SWQOS_TIP_DATA_AS_OF`).
- To send a stream of independent transactions, keep the connection and pace
  the sends to your contracted rate; verify landing through Solana RPC.
- Use one module system in one program. The ESM entry (`import`) and the
  CommonJS entry (`require`) are separate copies of the package: an identity
  made by one cannot be passed to the other's `Swqos.connect`, and `instanceof`
  on an error class of one does not match an error thrown by the other.

## Supported platforms

The package carries one addon per platform. It loads the one for the platform
it runs on, and only that one.

| Platform | Architecture | Key |
| --- | --- | --- |
| macOS | arm64 | `darwin-arm64` |
| macOS | x64 | `darwin-x64` |
| Linux (glibc) | arm64 | `linux-arm64` |
| Linux (musl) | arm64 | `linux-arm64-musl` |
| Linux (glibc) | x64 | `linux-x64` |
| Linux (musl) | x64 | `linux-x64-musl` |
| Windows | x64 | `win32-x64` |

On another platform, or when the addon file is missing or cannot be loaded, the
first call that needs the addon throws a `SwqosConfigError` with the kind
`unsupported_platform`. Importing the package does not load the addon, so the
types, the `SWQOS_*` constants, and `tipRecipient()` work anywhere.

To build the addon from a source checkout (Rust 1.85 or later):
`corepack pnpm --filter @elsoul/erpc-sdk-swqos build:addon`.

## Differences from the Rust crate

The Rust guide is in the `erpc-sdk` crate's README, section "SWQoS Premium over
QUIC". This package behaves the same, with these differences:

- `SwqosIdentity.fromFile` expands a leading `~/` to the home directory. The
  Rust crate does not expand `~`.
- The addon is loaded at the first call that needs it, not when the package is
  imported.
- The tip constants are `SWQOS_TIP_RECIPIENTS` (a frozen array of base58
  strings), `SWQOS_MIN_TIP_LAMPORTS` (a `bigint`), and `SWQOS_TIP_DATA_AS_OF`;
  `tipRecipient()` returns a base58 string, not a `TipRecipient`.
- Failures are error classes with `stage`, `kind`, and `nextStep`, not Rust
  enums, and durations are numbers of milliseconds (`handshakeMs`,
  `connectTimeoutMs`, `sendTimeoutMs`).

## Licence

The package's own code is MIT (`LICENSE`). The addon also contains Apache-2.0
and other open-source code; see `THIRD_PARTY_NOTICES.md` and `LICENSES/`.
