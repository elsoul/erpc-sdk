# Changelog

## Unreleased

## 0.18.1

- The five packages move from 0.18.0 to 0.18.1, and so does the Node.js addon
  `@elsoul/erpc-sdk-swqos` with the Rust crate it wraps. They do the same work with less
  time and memory. Every public name, type, and default value is as before, and so is the
  API of the addon.
- The long source files of the five packages are split into smaller ones, one for each
  topic. The files to download are larger for it: 19 % for Python, 6 % for Rust, 4 % for
  Ruby, and 2 % for Go. The one for TypeScript is 3 % smaller.
- TypeScript: the package no longer depends on `@noble/curves`. With its dependencies it
  takes 5.9 MB on disk, not 8.1 MB. If your own code imports `@noble/curves`, add it to
  your `package.json`.
- TypeScript: a program that uses only the bridge carries less than half as much. Minified
  with esbuild and compressed with gzip, it is 40 KB instead of 88 KB. One that uses only
  `createErpcClient` is 48 KB instead of 50 KB.
- TypeScript: the package loads faster. On Node.js 24, one `import` takes 35 ms instead of
  44 ms, and a program has its first client after 67 ms instead of 83 ms.
- TypeScript: the local build of a bridge transfer that starts on Solana also works where
  Node's `Buffer` does not exist, such as in a browser. Until now it failed there.
- Rust: creating a client takes less than half the time, 38 µs instead of 90 µs. A call
  with an answer of 942 KB takes about half the time and about 30 % less memory.
- Rust: the calls that one local build of a bridge transfer makes to your node share a
  connection. Until now each call opened its own. If the node closes it between two calls
  without `connection: close`, the build can fail. The next build opens a new one.
- Python: `import erpc_sdk` takes 6 ms instead of 260 ms, and a program has its first
  client after 250 ms instead of 342 ms. A part of the package is loaded when a program
  first uses a name of it. If `httpx` or another dependency is missing or broken, the
  error comes then, not at the import.
- Python: the first subscription and the first local build of a bridge transfer load their
  part inside the event loop, once, in about 10 ms and 30 ms. A program that starts with
  `import erpc_sdk.bridge_local` loads the part of the bridge there.
- Python: `dir(erpc_sdk)` lists every name as before, and `vars(erpc_sdk)` no longer holds
  them.
- Python: if a program calls `logging.config.dictConfig` after the import and before its
  first client, the logger of `httpx` stays on. At the INFO level it writes one line for
  each request, with the origin of the endpoint and never with your API key. To turn it
  off, call `logging.getLogger("httpx").setLevel(logging.WARNING)` after `dictConfig`.
- Python: a JSON-RPC or account API call whose cancel event is already set returns when
  the request that it canceled has ended, as the other calls do.
- Python: a module such as `erpc_sdk.client` still offers every public name that it had in
  0.18.0. It no longer offers names that are not the SDK's, such as `httpx` or `json`, and
  28 helpers that no guide names.
- Python: a test that patches a name in `erpc_sdk.client` has to change. A patch of
  `erpc_sdk.client.httpx.AsyncClient` fails. One of `erpc_sdk.client.HttpJsonRpcTransport`
  no longer has an effect, so the test can send real requests. Patch `httpx.AsyncClient`,
  which works with both versions.
- Python: a pickle that this version writes may not load in 0.18.0. One that 0.18.0 wrote
  loads in this version.
- Python: some errors no longer hold the error of the HTTP library in `__context__`, and
  `accept` stands before `content-type` in a Sui request.
- Go: a program starts with less work and is smaller. Its first client takes 0.1 ms
  instead of 0.9 ms. A program that only creates a client is 6.2 MB instead of 7.0 MB.
- Go: an answer needs less memory on every chain except Solana, Ethereum, and Avalanche,
  which read it as before. A call to Base with a small answer allocates 10 KB instead of
  43 KB. Reading the body of an answer of 10 MB takes 11 MB instead of 21 MB if the server
  announces its length.
- Go: `TokenDeploymentByID` and the other lookups in the catalogs no longer build a whole
  list for each call.
- Ruby: the answers of Bitcoin, NEAR, and the bridge are read faster. With a character
  outside ASCII, the time for a bridge answer grew with the square of its length: 128 KB
  took more than two seconds, and now take less than 0.1 seconds.
- Ruby: creating a client takes less than half the time, 1.3 ms instead of 2.9 ms.
- Ruby 3.4 or newer: the bridge is loaded when a program first uses it. From the start of
  `require "erpc_sdk"` to the first client it takes 88 ms instead of 96 ms. Ruby 3.1 to
  3.3 load the bridge at the start, as before.
- Ruby 3.4 or newer: if `digest-keccak` is missing or broken, the `LoadError` comes with
  the first `prepare_source_swap` or `build_local_unsigned`, not with
  `require "erpc_sdk"`. Write `require "erpc_sdk/bridge_local"` at the start if your
  program first uses the bridge in a signal handler, uses `Digest::Keccak` itself, freezes
  `ERPC`, or cannot load files later, such as after `chroot`.
- Ruby: a NEAR answer that is nested more than about 2,000 levels deep fails with
  `ERPC::InvalidResponseError`. Until now it failed with `SystemStackError`.
- Docs: the guides say that the URL in `endpoint` or in a `<chain>Endpoint` setting
  receives your ERPC API key. For your own node, set `<chain>Rpc`. They also say how to
  tell the errors apart, that one failed call fails its whole batch, which pools have
  quotes, and how to subscribe to the slots of Solana.

## 0.18.0 — 2026-12-23

- The five packages move from 0.17.0 to 0.18.0, and so does the Node.js addon
  `@elsoul/erpc-sdk-swqos` with the Rust crate it wraps. Only the TypeScript package has
  other changes. The Rust, Python, Go, and Ruby packages and the addon work as before.
- TypeScript: a bundler leaves out the parts of the package that a program does not use.
  Minified with esbuild, one error class is 3 KB instead of 136 KB, and `createErpcClient`
  is 185 KB instead of 262 KB. Until now the network contract, the token, DEX, and
  ranking catalogs, and the method lists of 15 chains were in every program.
- TypeScript: `createErpcSolanaClient`, `createErpcEthereumClient`, and
  `createErpcAvalancheClient` create the client of one chain, about 26 KB. Each is the
  same as that part of `createTypedErpcClient`, with the same settings and errors.
- TypeScript: new exported types name the clients of one chain, their settings, and the
  Avalanche results, such as `ErpcSolanaClientConfig` and `AvalanchePChainResults`.
- TypeScript: `createTypedErpcClient` and `createErpcAvalancheClient` name the fields
  in the results of Avalanche's own APIs too: the P-Chain, the X-Chain, the atomic
  transactions of the C-Chain, Info, the proposer VM, and the indexes. Until now each
  result was a `JsonValue`, so a cast of it to a type of your own, a check of its fields,
  or a test double that returns a `JsonValue` may no longer compile. Use the named fields
  then. What the calls send and return is the same.
- TypeScript: `getIndex` and `isAccepted` of `erpc.avalanche.index` take `id`, the name
  that AvalancheGo reads. Until now their types asked for `containerID`, which
  AvalancheGo ignores: `isAccepted` answered `false` for every container, and
  `getIndex` failed with `not found`. Code that passes `containerID` no longer compiles.
- TypeScript: an editor strikes out the seven Avalanche methods that newer versions of
  AvalancheGo do not have, and names the method to use instead if there is one. They
  are still sent.
- TypeScript: in Cloudflare Workers, the error of an HTTP call whose connection was
  refused or closed has the reason `closed`. Until now it had no reason there, because
  Workers gives a text and no code. A host name that is not found still has none.
- Docs: the TypeScript guide shows how to limit the rate of requests.

## 0.17.0 — 2026-12-23

- The five packages move from 0.16.1 to 0.17.0, and so does the Node.js addon
  `@elsoul/erpc-sdk-swqos` with the Rust crate it wraps. The addon's API is the same.
- TypeScript, Python, Go, and Ruby: the error of an HTTP refusal says why. Its
  `reason` is what the endpoint said, such as `Unauthorized API KEY`, with
  credentials redacted, and the message ends with it. `retryAfterMs` in TypeScript,
  `retry_after` in Python and Ruby, and `RetryAfter` in Go are how long the endpoint
  asks to wait before another request. Until now the error had only the status.
- TypeScript, Python, Go, and Ruby: the error of a request without an answer has a
  `reason`: `dns`, `refused`, `unreachable`, `closed`, or `tls`. After `dns` and
  `refused` the request was not sent. After `closed` the endpoint may have received
  it. The message says the same in words, in Rust too.
- TypeScript: two new exported types, `ErpcTransportReason` and `ErpcHttpErrorDetail`,
  describe these values.
- Python: a TLS failure under an older httpcore fails with `ErpcTransportError`. Until
  now its `ssl.SSLError` reached the caller.
- Go and Ruby: an answer that is cut fails with a transport error whose reason is
  `closed`, on every chain and the account APIs. Until now some of them failed with an
  invalid-response error, such as `ERPC returned malformed JSON`. On Ruby 3.1.0 to
  3.1.2, a compressed answer that is cut still does.
- Go: when an HTTP/2 endpoint resets a `POST` with `PROTOCOL_ERROR`, `net/http` sends it
  again a few times at most, and the call then fails with a transport error whose reason
  is `closed`. Until now it was sent again without a limit until the time ended, and the
  call failed with `context.DeadlineExceeded`.
- Go: after `net/http` sent a `POST` again, a failed connection has the reason `closed`,
  not `dns` or `refused`, because the endpoint may have received the first request.
- Go: on Solana, the EVM chains, and the account APIs, a call whose time ends while its
  answer arrives fails with `context.DeadlineExceeded`, and one that is canceled then
  with `context.Canceled`, as on the other chains. Until now it failed with
  `ERPC returned malformed JSON`.
- Go: a local bridge quote whose answer is cut fails with a transport code of
  `BridgeError`. Until now it failed with an invalid-response code.
- Ruby: WebSocket subscriptions work on Ruby 3.1.2, the version of Debian 12. Until now
  they failed there with `NoMethodError`.
- Ruby: a `GET` request that fails, such as a call of the account APIs, is sent once.
  Until now Net::HTTP sent it a second time, so a timeout took twice as long. The SDK
  only reads with `GET`.
- Ruby: `ERPC::HttpResponse` has an optional `headers`. An HTTP adapter of your own
  that does not set it still works, and its errors have no `retry_after`.
- Docs: the guides say which key goes where. The client takes an RPC key, and an account
  key, which starts with `erpcat_`, reads the monthly usage with the Cloud client. Until
  now they showed `erpc.usage` with an RPC key, which ERPC refuses with HTTP 401.

## 0.16.1 — 2026-12-23

- The five packages move from 0.16.0 to 0.16.1, and so does the Node.js addon
  `@elsoul/erpc-sdk-swqos` with the Rust crate it wraps. The addon's API is the same.
- Sui: `getBalance` now works for an address whose balance is only in coins, only
  in the address balance, or zero. Sui leaves out a part that is zero, and the
  five packages rejected that answer with the invalid-response error. A part that
  is left out is now `0`.
- TypeScript: on Bitcoin, Solana, Avalanche, the EVM chains, and TRON JSON-RPC, a
  request sends a `bigint` up to 2^53 - 1 as an integer. A larger one fails with
  `ErpcConfigError`. Until now every `bigint` failed with a transport error, such as
  `Unable to reach ERPC`, although nothing was sent. NEAR already sent a `bigint` up
  to 2^64 - 1, and the TRON HTTP API one of any size.
- TypeScript: `getBlockHash`, `getBlockStats`, `getChainTxStats` and
  `getTxOutSetInfo` on Bitcoin accept a `bigint` for a height or a count, so
  `getBlockHash` takes the result of `getBlockCount`.
- TypeScript: on the same chains, a parameter that JSON cannot hold, such as an
  object that contains itself, fails with `ErpcConfigError` instead of a transport
  error.
- Docs: `llms.txt` at the root of the repository tells an AI agent how to write code
  with the SDK. `docs/METHODS.md` says how a method is named in each language, how to
  call `rawSubscribe` for another Solana subscription, which types the NEAR results
  have, and which form a Sui message has in Python and Go. The Rust guide names the
  two other crates that its first example uses.

## 0.16.0 — 2026-12-22

- The five packages move from 0.15.0 to 0.16.0, and so does the Node.js addon
  `@elsoul/erpc-sdk-swqos` with the Rust crate it wraps. The addon's API is the same.
- Go: all 55 methods of `SolanaRPCMethods` now have a typed method on `Solana.RPC`,
  such as `GetMultipleAccounts` and `GetSignaturesForAddress`. Until now 7 had one.
- TypeScript: add `createTypedErpcClient(config)`. It returns the `TypedErpcClient`
  that needed a type assertion before.
- Sui: `getServiceInfo`, `getObject` and `getBalance` now raise the server's error
  when it refuses a call, such as code 5 for an object that does not exist, as the
  other 17 methods do. Until now they raised the invalid-response error. If you
  catch that error to detect a refusal, catch the JSON-RPC error instead.
- Docs: the filter methods on Base and all 34 Hyperliquid methods work on the
  default endpoints, so the two notes in `docs/METHODS.md` are gone. The README
  says where an RPC error carries its reason (`error.data.reason`).
- Docs: the TypeScript guide of 0.15.0 said that `send()` returns the large integers of
  TRON exactly. On `erpc.tron.rpc` it rounds an integer over 2^53 - 1, so use
  `sendExact()` there.
- Docs: `docs/METHODS.md` says how to create a log filter that returns only new logs,
  and what to do when a read fails with `filter not found`.

## 0.15.0 — 2026-12-22

- The TypeScript, Python, Go and Ruby packages move from 0.14.1 and the Rust crate
  from 0.14.0 to 0.15.0, so the five packages are at the same version again.
- The Node.js addon `@elsoul/erpc-sdk-swqos` moves from 0.14.0 to 0.15.0 with the
  Rust crate it wraps. Its API is the same.
- Add the documented JSON-RPC methods of eleven EVM chains to all five
  packages: Base (47 methods), Kaia (56), BNB Smart Chain (38), Polygon, Arc and
  OP Mainnet (35 each), Hyperliquid (34), Soneium (33), Arbitrum and Robinhood
  Chain (31 each) and Monad (29). Until now each offered `eth_chainId`,
  `eth_getBalance` and `eth_call`. `docs/METHODS.md` lists every method.
  - Each of these namespaces also gets `request`, `raw` and `batch`, as the
    Ethereum namespace has. A batch holds at most 100 calls (256 on Base).
  - Base gets `subscriptions` with `eth_subscribe` and `eth_unsubscribe`, over
    the configured Base endpoint or the WebSocket URL of a direct endpoint. In
    Rust it is a method, `subscriptions()`.
  - The names, parameters and return types of the three existing methods are
    unchanged. A transaction is sent once and never retried.
- Add the documented Bitcoin, NEAR and TRON methods to all five packages.
  - Bitcoin: 29 methods, 12 before. NEAR: 19 methods, 3 before. `query` and
    `EXPERIMENTAL_changes` have one typed call for each kind of question.
  - TRON: 24 JSON-RPC methods, 3 before, and 14 methods of the TRON HTTP API in
    the new `wallet` and `walletSolidity` namespaces. To use your own node for
    them, set the new `tronHttp` endpoint.
  - Bitcoin, NEAR and TRON JSON-RPC get `request`, `raw` and `batch`, with at
    most 100 calls in a batch.
- Add the documented Sui methods to all five packages: 19 gRPC-Web paths, 3
  before. The new methods take a request message and return the whole response
  message, typed from the public Sui RPC v2 schema. When the server refuses such
  a call, the error carries its gRPC status and message.
  - `SUI_GRPC_WEB_METHODS` lists all 19 paths. The three released ones stay first.
  - Rust: the message types in `sui_rpc_v2` implement `prost::Message`, so `prost`
    and `prost-types` 0.14 are part of the public API.
- Add 18 debug and trace methods to Ethereum and 4 methods to Avalanche:
  `debug_traceCall`, `debug_traceTransaction`, `debug_traceBlockByHash` and
  `debug_traceBlockByNumber`. `ETHEREUM_EXTRA_RPC_METHODS` and
  `AVALANCHE_EXTRA_RPC_METHODS` list them. In Rust and Go both chains share one
  client type, so read the list of the chain you call.
  - Go: all 53 methods of `EthereumRPCMethods` now have a typed method on
    `Ethereum.RPC` and `Avalanche.RPC`. Until now 6 had one.
- TypeScript: add `sendExact()` to every JSON-RPC call and batch. It returns an integer
  over 2^53 - 1 as a `bigint`, for example `total` of `getSupply`. `send()` is
  unchanged and rounds such an integer, as `JSON.parse` does.
- TypeScript: add `TypedErpcClient`, the type of the same client with the documented
  fields of the common results: 32 Solana methods, such as `getTransaction` and
  `getProgramAccounts`, and the blocks, transactions, receipts, logs, proofs and
  transaction pool of Ethereum and Avalanche C-Chain. Write
  `createErpcClient(config) as TypedErpcClient`. `ErpcClient` keeps the types it had.
  The result types are exported, for example `SolanaTransaction`. The methods that are
  new in this release have them in both clients.
- Fix Avalanche C-Chain calls that ERPC refused on the path the SDK used:
  `eth_accounts`, `eth_createAccessList`, `eth_feeHistory`, `eth_getProof` and
  `eth_getRawTransactionByHash`. C-Chain calls now go to `/ava/ext/bc/C/rpc`.
  A single call of a native method such as `platform.getHeight` is sent to `/ava`
  as before. A batch goes to the C-Chain path.
- Fix `eth_call` on these EVM chains and TRON when the block is omitted and a
  state override is given: the override was sent in the position of the block.
  The block is now sent as `null`.
- Python: a WebSocket connection no longer follows a redirect during the
  handshake, on any chain. A redirected connection could have delivered a
  subscription request or a transaction to a host you had not configured.
- Errors of calls to a direct endpoint leave out the values of its URL path, its
  query and its headers the same way in all five packages, on every chain. A
  value under eight characters, such as a chain ID in the path, stays where it
  is part of a longer word, so revert data is no longer damaged.
- All packages: API keys and other endpoint credentials stay out of redirects,
  errors, printed values and logs.
  - No request of any client follows a redirect. The redirect answer is the HTTP
    error with its status. A browser hides the status, so there the status is 0.
  - Errors of hosted calls leave out the values of the global `headers` and the
    path of your own hosted endpoint, as well as the API key.
  - An SDK error replaces an error of the HTTP library, which may quote a header or
    the answer of the server.
  - A printed configuration or client shows at most the origin of its URLs, because
    many providers put the key in the path. The value of an `endpoint` property is
    unchanged. In TypeScript, `console.log`, `JSON.stringify` and object spread
    leave the `endpoint` of an RPC client out.
  - Python: the log records that `httpx`, `httpcore` and `websockets` write for the
    SDK's own requests hold no path, query, header, reason phrase or message. Your
    own use of these libraries logs as before.
- TypeScript, Python and Ruby: a subscription delivers the notifications that arrive
  together with the answer to its subscribe call. They were lost, on every chain.
- Python and Ruby: a subscribe call that you cancel or interrupt leaves no listener
  behind.
- Ruby: subscriptions work on a `wss` URL, which every hosted endpoint uses. The
  subscribe call timed out.
- Ruby: a subscription without a notification for the length of `timeout` stays open.
  It stopped without an error. The client now sends a ping, and closes the connection
  only when the server does not answer.
- TypeScript, Python and Ruby: a subscription ends when its connection is lost, as in
  Go and Rust. Until now it stayed without an error, and after the next connection it
  could deliver the notifications of another subscription with the same id.
  - TypeScript: `closed`, a new property of a subscription, resolves when it ends.
  - Python: the iteration raises `ErpcTransportError`.
  - Ruby: `next` and `each` raise `ERPC::TransportError`.
  - Python and Ruby: after `close`, the iteration ends. It never returned.
- Ruby: the block of a subscription may close the client. It raised `ThreadError`.
- TypeScript: after `close`, the end of the old connection no longer drops a
  connection that the client has opened since.
- Go: a Solana, Ethereum or Avalanche batch that the node answers with one error
  object returns that RPC error instead of `malformed JSON`.
- Go: a header that cannot be sent is a configuration error instead of `unable to
  reach ERPC`, for Solana, Ethereum, Avalanche, account, usage and cloud calls.
- Go: every `fmt` verb but `%p` and `%w` prints a configuration as the text of its
  `String` method. A struct of yours that embeds a configuration prints that text
  too, unless it has its own `Format`.
- Go: printing a configuration and creating a client no longer read the whole
  contract of the package several times.
- Ruby: a NEAR or Bitcoin answer is read in linear time. A NEAR `status` with 4,000
  validators took over 30 seconds.
- Go: an account, usage or cloud call that cannot reach the server returns the
  transport error instead of `context canceled`.
- Rewrite the README files for the full method lists. They no longer describe the
  chains above as read-only with three methods.

## 0.14.0 (Node.js addon `@elsoul/erpc-sdk-swqos`)

- The Node.js addon moves from the release candidate `0.14.0-rc.1` to `0.14.0`
  and to the `latest` tag: `npm install @elsoul/erpc-sdk-swqos`. The API and the
  Rust client it wraps are the same as in the release candidate.

## 0.14.1

- Add SWQoS Premium over QUIC to the non-Rust packages: send Solana
  transactions you have already signed to SWQoS Premium entries, with the
  identity, pre-send check, send and `swqos_confirm` calls the Rust `swqos`
  feature has. A tip is optional.
  - Go: the `swqos` sub-package of `github.com/elsoul/erpc-sdk/packages/go`,
    available from `v0.14.1`. A program that imports only the root package
    does not build the QUIC dependency.
  - Python: the optional extra `erpc-sdk[swqos]`, available from `0.14.1`.
  - Node.js: the new npm package `@elsoul/erpc-sdk-swqos`, which carries a
    prebuilt native addon. It was published as `0.14.0-rc.1` under the `next`
    tag; `0.14.0` above replaces it.
- The TypeScript, Python, Go and Ruby packages move from 0.14.0 to 0.14.1. The
  Rust crate stays at 0.14.0. The TypeScript and Ruby packages have no other
  change.

## 0.14.0 — 2026-12-12

- The TypeScript, Python, Go and Ruby packages move from 0.12.0 and the Rust
  crate from 0.13.2 to 0.14.0, so the five packages are at the same version
  again. There is no non-Rust 0.13.
- Breaking: remove the `price` namespace from the TypeScript, Python, Go, Ruby
  and Rust SDKs. The Price API is no longer offered. `client.price`
  (`client.Price` in Go) is gone with its price-feed metadata, latest-update,
  update-at-timestamp, publisher stake cap and server-sent-event stream calls,
  their option, response and event types, and the REST transport's stream path
  that only they used (the Python `stream` context manager, the Ruby adapter
  `stream` method, and the TypeScript `stream` method and its response type).
  In the Rust crate this removes the price client, the `price` field of the
  client and the price option, response and event types. The account, usage
  and Cloud REST clients, JSON-RPC and subscriptions are unchanged.

## 0.13.2 (Rust crate)

- Add `erpc_sdk::swqos::TIP_RECIPIENTS`, `TipRecipient`, `MIN_TIP_LAMPORTS`,
  `TIP_DATA_AS_OF` and `tip_recipient()`: the accounts a tip can be paid to,
  the smallest tip, the date they were read, and one recipient picked per
  call. A tip is optional; without one the transaction is still sent over the
  staked connection. The values are generated from `registry/swqos.json`. The
  values used to reach the six entries and the existing API are unchanged.
- The connect error for an identity that is not registered now says where to
  register it (`https://dashboard.erpc.global/en/user/swqos`) and prints the
  entry's own text last, after the next step; `ConnectError::NotAllowlisted`
  keeps the same fields, and its message alone no longer includes `reason`. A
  `nearest` warning keeps the entry's text. The missing-identity-variable
  error says which `identity_from_env` argument to set, without carrying the
  variable's name. The Rust guide for the `swqos` feature now runs from creating
  the key to checking the connection, with a complete `main.rs`, links to the
  SWQoS Premium guide, the dashboard and the price page, the contract terms a
  first user meets (ERPC Credit, one region per contract, no refund when the
  key is not accepted, ending the contract with Cancel now), a tip example that builds with current Solana crates,
  and a corrected statement of the dependencies the feature adds.

## 0.13.1 (Rust crate)

- Add `erpc_sdk::swqos::SwqosProvider` and name the default provider
  `erpc_swqos` (`SwqosBuilder::provider`, `Swqos::provider`). Existing code
  that calls `Swqos::builder()` is unchanged, and the values used to reach the
  six entries (addresses, ALPN, TLS server name, limits) are the same as in
  0.13.0.

## 0.13.0 — 2026-12-11 (Rust crate)

- Add the optional Rust `swqos` feature: `erpc_sdk::swqos::Swqos` sends signed
  Solana transactions to SWQoS Premium entries over QUIC, one stream per
  transaction and never retried automatically. It checks legacy, v0, and v1
  transactions before sending, reports handed-off, acknowledged, and landed
  separately (`SendReceipt::acknowledged`, `SolanaClient::swqos_confirm`),
  classifies rejected identities, and counts the per-identity connection
  budget. Entry addresses come from the dated `registry/swqos.json`. The SDK
  does not compare an entry's certificate key with an expected one, because
  the provider does not keep it stable; it still requires the entry to hold
  the key of the certificate it presents. The shared pre-send vectors are in
  `registry/swqos-check-vectors.json`. Builds without the feature do not add
  `quinn` or the crates QUIC needs; `bytes`, `rustls` and `zeroize` are in
  the dependency tree through the HTTP client either way.
- Pin `prost` and `prost-types` exactly at `=0.14.6` (0.12.0 pinned `=0.14.4`)
  so the crate can be used in the same application as the Solana Stream SDK
  5.2.1, and update the Prost versions named in `THIRD_PARTY_NOTICES.md`.
- Record the provenance of the Agave client certificate layout in
  `THIRD_PARTY_NOTICES.md`: the byte values in `src/swqos/cert.rs` are adapted
  from `new_dummy_x509_certificate` in `solana-tls-utils` (Apache-2.0).
- Build docs.rs documentation with the `swqos` feature enabled.

## 0.12.0 — 2026-12-03 (public SDK release)

- Document migration paths for the six account scans deprecated in Agave v4.5,
  including grouped reads for known addresses and indexed discovery.
- TypeScript block-range calls accept configuration objects with `minContextSlot`.
  The `getMultipleAccounts` declaration exposes the ordered list and null entries.
- Restore Ruby response parsing with JSON 3.1 while preserving exact decimal values
  and the documented handling of duplicate keys in Bitcoin and NEAR responses.
- Refresh the Rust curve, URL and async networking dependencies and the
  TypeScript lossless JSON parser and development-tool lockfile.

- Raise the Go module's minimum Go version from 1.22 to 1.26 and update
  `golang.org/x/crypto` from v0.31.0 to v0.59.0 (with `golang.org/x/sys`
  v0.50.0). This clears the open Dependabot alerts for `golang.org/x/crypto`,
  all of which are in the `ssh`, `ssh/agent`, and `ssh/knownhosts` packages;
  the SDK only imports `golang.org/x/crypto/sha3`. Go 1.22 through 1.25 no
  longer receive upstream security fixes, and current `golang.org/x/crypto`
  releases require Go 1.26. CI, release, and dependency-maintenance workflows
  now run Go 1.26.

## 0.11.0 — 2026-10-24 (public SDK release)

- Publish the TypeScript, Python, Go, and Ruby packages at the reviewed
  `0.11.0` boundary, alongside the already-published immutable Rust `0.11.0`
  package, covering 18 chain families and 20 networks through
  bounded read-only APIs. Public packages: [npm](https://www.npmjs.com/package/@elsoul/erpc-sdk/v/0.11.0),
  [PyPI](https://pypi.org/project/erpc-sdk/0.11.0/),
  [RubyGems](https://rubygems.org/gems/erpc-sdk/versions/0.11.0),
  [Go](https://pkg.go.dev/github.com/elsoul/erpc-sdk/packages/go@v0.11.0),
  and [crates.io](https://crates.io/crates/erpc-sdk/0.11.0).
- Keep Rust `0.11.0` as the immutable reuse published on 2026-10-23; it was
  not rebuilt or republished. The original Rust API, numeric, UTF-8, and
  source exceptions remain explicit.
- Preserve configured-RPC and local logic for swaps, routes, simulation, and
  calldata construction. The 18-family/20-network surface does not promise
  universal transaction, subscription, swap, or bridge parity, and no hosted
  Jupiter or 0x dependency is introduced.
- Publish the approved aggregate release at
  [non-rust-v0.11.0](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.11.0)
  with the exact reviewed package files and Go verification records.

## 0.9.1 — 2026-10-23 (non-Rust)

- Add a main-only, manually dispatched release foundation for the first
  non-Rust `0.9.1` cohort. Preparation builds and hashes exact npm, PyPI, and
  RubyGems artifacts, freezes the Go inventory, verifies the existing Rust
  `0.10.0` receipt, and produces a content-addressed approval plan. Publication
  uses short-lived trusted publishing, create-only cohort tags, public Go
  proof, and an exact GitHub Release body after every artifact proof succeeds.
- Keep Rust-only Bitcoin HTTP JSON-RPC boundaries explicit; this release
  foundation adds no chain, swap, or bridge behavior and does not claim
  cross-language Bitcoin parity.

## 0.11.0 — 2026-10-23 (Rust crate)

- Expand the Rust client to 18 chain families: Solana, Ethereum, Avalanche,
  Bitcoin, Base, Arbitrum One, Polygon PoS, BNB Smart Chain, OP Mainnet, Kaia,
  Soneium, Monad, Hyperliquid HyperEVM, Arc, Robinhood Chain, NEAR, TRON, and
  Sui. Newly added EVM families, NEAR, and TRON expose sealed read-only
  namespaces, while Sui provides three unary binary gRPC-Web reads. The
  18-family count does not promise transactions, subscriptions, swaps, bridges,
  or identical methods on every chain; Avalanche C/P/X remain capabilities
  within Avalanche, and Solana devnet/testnet remain caller-selected
  direct-RPC configurations.
- Package the Rust crate as `MIT AND Apache-2.0`: original SDK source remains
  MIT, while the adapted Sui schema projection retains its Apache-2.0
  attribution. The crate carries the third-party notice and selected
  source/module/example/test members; the historical Rust `0.10.0` MIT receipt
  remains separate.
- Keep Rust `0.11.0` publication manual and protected: validate the exact
  archive hash and member evidence before OIDC, invoke Cargo publish at most
  once, and require matching public metadata and downloaded bytes for closure.
  Aggregate and weekly release automation remain out of scope.

## 0.10.0 — 2026-10-22 (Rust crate)

- Add the reviewed Rust Bitcoin Core HTTP JSON-RPC namespace, including the
  focused convenience methods, caller-owned direct RPC configuration, exact
  batch behavior, and arbitrary-precision JSON number preservation described in
  the Rust package documentation.
- Keep the Rust crate at `0.10.0` while the TypeScript, Python, and Ruby
  packages remain at `0.9.0`; Go remains unchanged. This mixed-version state
  is released only through the manual, human-approved Rust workflow with an
  exact commit and reviewed crate SHA-256.
- The legacy aggregate release check intentionally remains strict and cannot
  publish this split-version snapshot. No weekly release automation is enabled.

## 0.9.0 — 2026-09-26

- Add a read-only TypeScript Base Mainnet facade at `erpc.base.rpc` with only `eth_chainId`, `eth_getBalance`, `eth_call`, and the resolved endpoint. API-key clients default to `https://base.erpc.global`; `baseEndpoint` replaces that authenticated eRPC-compatible host, while `baseRpc` is the exact direct override and receives only its explicitly scoped credentials. No Base raw request, batch, subscription, send, signing, wallet, approval, or broadcast API is added.
- Extend the shared offline token catalog and all five deterministic language projections with exactly three append-only Base deployments: native ETH (`eip155:8453`, 18 decimals, null address), Circle-native USDC (`0x833589fcd6edb6e08f4c7c32d4f71b54bda02913`, 6 decimals), and Circle-issued EURC (`0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42`, 6 decimals). This does not enable a Base DEX, pool, swap, or bridge capability.
- Read Base native ETH with `eth_getBalance` and Base USDC/EURC with `eth_call` using deterministic `balanceOf(address)` calldata. Return raw hex/atomic-unit values and keep decimal presentation caller-owned.
- Include the already-merged, previously unreleased Mayan Swift v2 native-USDC directions between Ethereum and Solana and caller-driven local unsigned construction for the four exact EURC/USDC directions as candidate release content. These existing mainline additions are separate from the Base-balance demo; they do not add a Base bridge and still do not approve, sign, submit, broadcast, or claim settlement.
- Preserve configured-RPC and local logic for normal swap quotes, routes, simulation, and calldata construction with no hosted Jupiter or 0x dependency. The narrowed Base work changes none of those paths.

## 0.8.1 — 2026-09-24

- Fix TypeScript Fetch API invocation in receiver-sensitive runtimes such as Cloudflare Workers for default and provided fetch implementations across JSON-RPC, REST, Cloud, and the existing Mayan client.

## 0.8.0 — 2026-09-17

- Add caller-owned direct JSON-RPC endpoint overrides for Solana, Ethereum, and Avalanche C-Chain across TypeScript, Rust, Python, Go, and Ruby, with exact URL preservation, scoped HTTP headers, explicit WebSocket endpoints, and keyless operation for overridden chains.
- Add unsigned exact-input EVM swap preparation and read-only simulation for both directions of the reviewed Ethereum Uniswap V2 WETH/USDC and Avalanche C-Chain LFJ Joe V1 WAVAX/USDC routes. Normal SDK swaps use configured RPC endpoints and local quote, route-validation, and calldata logic; the SDK does not approve, sign, send, wrap native assets, select multi-hop routes, or call hosted Jupiter or 0x services.
- Add an optional standalone Mayan Swift v2 adapter for native issued EURC between Ethereum mainnet (`0x1abaea1f7c830bd89acc67ec4af516284b1bc33c`) and Solana mainnet (`HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr`). It exposes provider-backed quotes, unsigned builds, and indexed status for those two exact directions while disclosing source-USDC conversion and the external Mayan solver and relayer, Wormhole, Explorer, and Solana-origin Jupiter v6 dependencies.
- Keep bridge verification bounded to structural checks: provider signatures, transaction semantics, indexed status, and settlement are not locally verified, and the adapter performs no wallet approval, signing, submission, broadcast, polling, or live-funds action.
- Update release-availability documentation and make swap examples compute future five-minute deadlines instead of copying dated fixture deadlines.

## 0.7.0 — 2026-09-16

- Initial reviewed 2026-09-16 local snapshot: Add an offline token catalog to all five SDKs, covering 44 assets and 65 deployments across Ethereum, Solana, and Avalanche C-Chain, including five address-only unclassified tokens.
- Add shared asset and deployment lookups, chain and currency filters, address and symbol searches, alias constants, and lifecycle metadata backed by deterministic generated data.
- Keep RPC-only, local exact-input quotes for the two reviewed seed EVM pairs: Ethereum Uniswap V2 WETH/USDC and Avalanche C-Chain LFJ Joe V1 WAVAX/USDC; newly discovered pools do not enable quote support.
- Initial reviewed 2026-09-16 local snapshot: Add a shared offline ranking snapshot with 11 rows and partial onchain-total-supply-value-native coverage, using total supply times direct native pool price rather than circulating market cap; add bounded RPC-only discovery with eight-token/eight-pool caps and fresh revalidation.
- Run daily maintenance PRs, hourly 32-pool rotation, and weekly guarded release preparation with opt-in exact-CI/protected-main gates; preserve Rust num-bigint 0.5.1 and rustls 0.23.45 as approved changes.

## 0.6.0 — 2026-09-07

- Add first-class AVAX, X-Chain, P-Chain, proposer VM, network information, and
  C/P/X Index API namespaces to the TypeScript, Rust, Python, Go, and Ruby SDKs.
- Keep native method names wire-compatible, route Index calls through their
  explicit chain/container paths, and reject unsupported native batches before
  network I/O.

## 0.5.0 — 2026-09-04

- Add Avalanche C-Chain JSON-RPC and WebSocket namespaces to all five SDKs,
  backed by the dedicated `ava-rpc.erpc.global` endpoint and the shared
  Ethereum-compatible typed method catalog.
- Add an independently configurable Avalanche endpoint while preserving API-key
  redaction, intact batch behavior, and no-retry transport rules.
- Align Python's runtime `__version__` with its package manifest and enforce the
  match during release validation.

## 0.4.0 — 2026-08-29

- Add the dependency-free `erpc-sdk` Ruby gem with synchronous JSON-RPC,
  REST, SSE, WebSocket subscription, account usage, and Cloud read clients.
- Extend ordered method-catalog parity, CI, package inspection, and the
  Trusted Publishing release workflow to Ruby and RubyGems.

## 0.3.0 — 2026-08-28

- Add the `erpc-sdk` Python distribution with asynchronous JSON-RPC, REST,
  streaming, and subscription clients.
- Add the context-aware Go module at
  `github.com/elsoul/erpc-sdk/packages/go`.
- Verify all four language implementations against the same ordered RPC
  method catalogs and transport safety rules.
- Extend CI and the tag-driven release process to Python and Go.

## 0.2.0 — 2026-08-28

- Add `usage.getMonthlyApiKeyUsage` with masked, projected API-key data.
- Add a scoped OAuth Cloud client with capability catalog, credit snapshot, and
  credential-free resource inventory.
- Add user API endpoint configuration, tests, and Cloud documentation.
- Add the async `erpc-sdk` Rust crate with TypeScript namespace and method
  parity, JSON-RPC batching, subscriptions, price streaming, and Cloud reads.
- Add tag-driven, human-approved npm and crates.io release automation.

## 0.1.0

- Publish the initial type-safe TypeScript SDK for ERPC.
