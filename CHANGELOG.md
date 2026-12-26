# Changelog

## Unreleased

## 0.20.0 — 2026-12-26

- Ruby: a thread that calls again at once, after the WebSocket could not be opened or after
  `Timeout.timeout` has ended the call, no longer keeps other threads waiting. They get the error
  of the attempt that they wait for, or connect in the order in which they have called. Until now
  they could wait as long as that thread went on, and longer than the time limit.
- Polygon: `txpool_content` is a method of its own in all five languages. Until now you could
  call it only by its name, with `raw` or in a batch. The call fails with HTTP 502 when the
  answer is over 8 MiB, which is often the case. `txpool_inspect` and `txpool_status` have
  shorter answers.
- WebSocket: when the server closes a connection, the error of its calls and its subscriptions
  says why, for example that the API key is no longer valid. The code and the reason follow the
  text of before, such as `ERPC WebSocket connection closed with code 1008: The API key is no
  longer valid, or no longer allowed from this address or origin`. The code is also a number
  that a program can read: `closeCode` of `ErpcTransportError` in TypeScript, `CloseCode` in Go,
  and `close_code` in Python, Ruby, and Rust. In TypeScript, the `error` of a subscription is
  this error after its connection was lost.
- WebSocket: a large message no longer ends the connection and every subscription on it. Until
  now this happened over 1 MiB in Python, and over 16 MiB in Ruby and Rust. Rust takes up to
  256 MiB, and reads a message of 16 MiB in half the time.
- Go: an HTTP answer over 16 MiB arrives. Until now it failed as malformed JSON, or as an
  invalid response on the chains other than Solana, Ethereum, and Avalanche. Python no longer
  stops at 64 MiB on NEAR, TRON, and the EVM chains other than Ethereum and Avalanche. The
  limits for Bitcoin, 64 MiB, and for Sui, 8 MiB, stay.
- Bridge: the local build of an EURC order works again, in both directions and in all five
  languages. Until now every EURC quote was refused with `BRIDGE_LOCAL_PLAN_INVALID`, because
  Mayan has changed the routes on which it swaps the EURC into USDC. The SDK no longer looks for
  a certain route. It bounds what any route can cost: exactly the amount of the order leaves the
  wallet, nobody else signs, and the least USDC may be below a price from the source chain
  (Chainlink on Ethereum, Pyth on Solana) by the slippage of the quote and one percent. A
  transaction from Solana fails as a whole when the wallet would hold less after it than
  expected. To set the least USDC yourself, pass `minimumSourceUsdcAmount` to the build. In Rust,
  call `build_local_unsigned_with_minimum`. An EURC order from Ethereum must be on chain within
  about five minutes after it was prepared. An EURC order that nobody fills comes back as USDC.
  The build reads more from your node than before: `getMultipleAccounts` with a `dataSlice` on
  Solana, and `eth_call` on Ethereum.
- Bridge: when a local step refuses and you can do something about it, the error says why, for
  example `minimum-too-low` or `insufficient-balance`: `reason` in TypeScript, Python, and Ruby,
  `reason()` in Rust, and `Reason` in Go. The message ends with it. The error codes stay the
  same.
- Bridge: a local step refuses a quote of any route whose deadline is more than a day away, or
  whose refund would take more out of the order than you agreed to lose, beside 10 USDC. The
  quotes of Mayan that we have seen are far from both limits. A quote from Solana with a fee for
  the submission of the order is refused too, because its transaction would always fail.
- Go: a plan of `PrepareSourceSwap` can go through JSON when its route has no address lookup
  tables. Until now the build refused it afterwards, and the other languages could not read it,
  because the JSON left out the empty list.
- Go: `BridgeError`, `Error`, and `MayanSwiftV2LocalBuildRequest` have a new field each. A struct
  literal of these types that does not name its fields no longer compiles.

## 0.19.0 — 2026-12-24

- The five packages move from 0.18.1 to 0.19.0, and so does the Node.js addon
  `@elsoul/erpc-sdk-swqos` with the Rust crate it wraps. Every public name and default value
  of 0.18.1 is still there.

### Speed and size

- Ruby: a client keeps its connections to the endpoints of ERPC open and uses them again, on
  every chain. Until now every call opened a connection and a TLS session. From a server
  near the endpoint, a call to Solana or Ethereum takes 5 to 7 ms instead of 23 ms. The
  connections to a host that you set as `endpoint` stay open, too. Every other host, such as
  your own node, still gets a connection for each call.
  `ERPC::NetHttpAdapter.new(keep_open: [...])` names the hosts to keep. `close` ends the idle
  connections, and the adapter has a `close` of its own.
- TypeScript, Python, and Ruby: the time for a notification no longer grows with the number
  of open subscriptions. With 2,000 of them, one took 1.6 ms of processor time in Python and
  0.3 ms in Ruby. Now it takes about 0.02 ms.
- Rust and Ruby: a WebSocket sends every request at once. Until now a request right after
  another one could reach the server about 40 ms late.
- Rust and Python: calls that wait for the same WebSocket connection all end within the time
  limit. Until now each of them waited for the one before.
- Ruby: when a WebSocket cannot be opened, all calls that wait for it end with this error. Until
  now one after the other tried again, so the last of three calls could wait for three times the
  time limit.
- TypeScript: with the additions of this version, a minified program is 3 to 4 KB larger.
  `createErpcSolanaClient` takes 30 KB instead of 26 KB, or 11 KB instead of 10 KB after gzip,
  and `createErpcClient` takes 182 KB instead of 179 KB.

### New

- A batch can keep the result of each call. `sendSettled` in TypeScript, `BatchSettled` in Go,
  and `send_settled` in Rust, Python, and Ruby return the value or the error of each call, in
  the order of the calls. They fail only when the request as a whole fails, for example with
  an HTTP error. `send`, and `Batch` in Go, do what they did: they fail with the error of the
  first call that failed.
- Five more Solana subscriptions have a method of their own in all five languages:
  `slotSubscribe`, `rootSubscribe`, `logsSubscribe`, `signatureSubscribe`, and
  `programSubscribe`, written `slot_subscribe` and so on in Rust, Python, and Ruby. Until
  now they needed `rawSubscribe` with two names. TypeScript, Rust, and Go have a type for
  each notification. `signatureSubscribe` gives the result of one transaction and then ends.
- The HTTP status of a refused WebSocket is a number that a program can read: `httpStatus` of
  `ErpcTransportError` in TypeScript, `http_status` of `ErpcTransportError` in Python and of
  `ERPC::TransportError` in Ruby. In Rust `ErpcError::http_status()` returns it, also for a
  refused HTTP call. Go has it in `Status`.
- TypeScript: the client of `createErpcSolanaClient`, `createErpcEthereumClient`, or
  `createErpcAvalancheClient` has a `close`.
- TypeScript: `lost` of a subscription is `true` when it ended because the connection was
  lost. It is `false` when your program ended it, and after the result that
  `signatureSubscribe` waits for.
- TypeScript: `SolanaAccountNotification` is the type of what `accountSubscribe` sends. Name
  it at the parameter of your listener.
- Rust: the new `try_next` of a subscription returns `None` when it ended without a failure.
- Rust: `ErpcError::missed_notifications()` returns how many notifications a subscription has
  missed because the program was too slow. The subscription is still open after this error.
  After any other `ErpcError::Transport`, it has ended.
- Rust: the compiler warns about a request that is never sent, as in
  `erpc.solana.rpc.send_transaction(params)?;`. Until now it did so only for the methods
  without parameters. A program that turns warnings into errors no longer compiles with such a
  call, which sent nothing.
- Rust: `MayanSwiftV2LocalEvmCodeEvidence` is exported.
- Go: 108 public functions, methods, and types that had no comment have one now, so `go doc`
  explains them.
- Ruby: `ERPC::Client.new(api_key: "…")` creates a client without an
  `ERPC::ClientConfig`. The options are the same.
- Ruby: `rpc.request` and `rpc.batch` also take the Ruby name of a method, as in
  `rpc.batch([{ method: "get_slot" }])`. The error for an unknown method names the near one,
  or the namespace that has it: `erpc.solana.get_slot` answers "Did you mean? rpc.get_slot".
- Ruby: the gem accepts a range of versions of the three gems that it needs: `base64` from
  0.1.1 to below 1, `bigdecimal` from 3.1.1 to below 5, and `digest-keccak` from 0.0.7 to
  below 0.1. Until now it asked for exactly one version of each, so a program could not use
  it together with a gem that needs another one.

### Errors that say what to do

- A WebSocket that cannot connect says why. The message has the HTTP status when the
  endpoint refused it, such as `HTTP 401` for a wrong key, and otherwise the reason that a
  failed HTTP call has too. In TypeScript this needs a WebSocket class that says why, such
  as that of the `ws` package. The classes of Node.js and of browsers do not.
- An error for HTTP 401 from an RPC endpoint of ERPC says to check the RPC key. In Rust,
  every HTTP call that fails with HTTP 401 says to check the key for that endpoint. The
  advice follows a semicolon, and replaces a full stop at the end of the message.
- The error for a missing RPC key or access token says where to create one. A quote for ETH
  says to pass WETH, and one for AVAX says to pass WAVAX.
- A quote on a chain that the catalog does not have, such as Base, fails with
  `SWAP_UNSUPPORTED_CHAIN` also when the pool ID is empty, and the message says that quotes
  work on Ethereum and Avalanche C-Chain. Until now it was `SWAP_INVALID_ARGUMENT` then. In
  TypeScript, Python, Go, and Ruby the message for any other invalid request names the field,
  such as `Swap request is invalid: amountIn`, but never its value. A key that no request has
  is still refused first, with `SWAP_INVALID_ARGUMENT`.
- TypeScript, Rust, Python, and Ruby: a request that you print names its method and says how
  to send it, as in `<PendingRpcRequest: await .send() to send 'getSlot'>`.
- Ruby: `batch` says how to write a call when it gets a request. `ERPC::Client.new` and
  `ERPC::CloudClient.new` say how to pass the key when they get it without its name. Until now
  this was a `NoMethodError`, and on Ruby 3.2 or older its text had the key.
  `ERPC::Client.new` without a key raises `ERPC::ConfigError`. Until now it was an
  `ArgumentError`.
- Go: the errors for an empty `APIKey`, `AccessToken`, or `resourceID`, and for a wrong
  `yearMonth`, name it as Go does. Until now it was `api_key`, for example.
- Go: `errors.Is(err, context.DeadlineExceeded)` is true when a WebSocket does not connect in
  time, and when a time limit of your own `http.Client` ends a call. The message says that
  the connection timed out.
- Python: an HTTP call after `close` fails with `ErpcTransportError`, as a subscription does.
  Until now it was a `RuntimeError` of the HTTP library. The error of a call that waits for
  its answer when the client closes now says so.
- TypeScript: the calls that wait for a WebSocket to open when your program calls `close`
  fail with `ERPC WebSocket connection closed`. Until now the text was `Unable to connect to
  ERPC WebSocket`. When a server does not answer the WebSocket handshake in time, the error is
  an `ErpcTimeoutError` with the WebSocket class of Node.js too. Until now it was an
  `ErpcTransportError`.
- TypeScript: a client that is created without settings, or a Cloud client without an
  `accessToken`, throws an `ErpcConfigError` that names the missing key. Until now it was a
  `TypeError`.
- TypeScript: `prepareSourceSwap` gives a `BridgeError` for a wrong
  `localBuild.sourceSwapEndpoint`, as the other languages do. Until now it was a plain
  `Error`.
- Python: a WebSocket that cannot connect raises `ErpcTransportError`, or `ErpcTimeoutError`
  when the time is up. Until now, `websockets` 13.1 to 14.1 let `EOFError` or `ValueError`
  through when the server closed the connection or gave an answer that cannot be read, and
  so did every version for a host name with a mistake in it.
- Python: `ErpcClient` and `ErpcCloudClient` raise `ErpcConfigError` when they are made with
  `headers` that HTTP cannot carry, such as a number as the value, a value with a line
  break, or a name with a space. Until now some of these were an `AttributeError` or a
  `TypeError`, and with the others each call failed. Spaces around a value are not sent any
  more. Until now a call with them failed.
- Python: `ErpcCloudClientConfig(None)`, as with a variable that is not set, raises the
  `ErpcConfigError` that says where to create a key. Until now it was an `AttributeError`.
- Python: every error can be pickled, so a failed call in a worker process raises the same
  error in the parent. Until now most of them broke the pool.

### Subscriptions and WebSockets

- Two subscriptions of one client with the same parameters no longer disturb each other. A
  Solana node may give both the same ID. Until now, when a program unsubscribed from one of
  them, the other one stopped without an error, and in Go the first one stopped as soon as
  the second one started. The client now unsubscribes at the node only for the last one.
- A subscription ends when the server has ended it. Until now it could wait forever, or in Go
  until the context of `Next` ended, when the program had stopped waiting for `unsubscribe`, or
  its time limit had passed, and the answer came later. In Go, `Next` also returns the end of a
  Solana subscription that started while your program ended an equal one, if the node ended
  both.
- A subscription whose call timed out or was cancelled before the answer came is now ended on
  the server. It stayed open until the connection closed, and its notifications kept arriving
  although the program got none of them. On Ethereum, Avalanche, and Base, each of them
  counted as usage. TypeScript, Python, and Ruby do not do this on a connection on which your
  program has sent a subscribe request itself, for example with `raw` or in a batch, because the
  server can have given both the same ID.
- Rust: dropping a subscription now also ends it on the server.
- `unsubscribe` returns `true` when the node has already ended the subscription together with
  an equal one. Until now it failed with the error of the node.
- After a lost connection or after `close`, `unsubscribe` sends nothing and returns `true`.
  Until now Rust and Go opened a connection and sent the old ID there, which can belong to
  another subscription, or in Rust the call failed. Ruby could send the old ID to the next
  connection in the moment in which the connection was lost.
- TypeScript and Go: a subscription that starts right after `close` no longer gets
  notifications of the closed connection. Until now it could get one of another subscription
  that had the same ID.
- Rust: `next` of a subscription returns an error when the connection is lost, after
  `unsubscribe`, and after `close`. Until now it waited forever.
- Rust: each subscription keeps its own last 256 notifications. Until now all subscriptions
  of a client shared them, so a busy one cost the others theirs. `next` says how many were
  missed.
- Go: a subscription gets only the notifications that arrive after its own request. Until
  now it could get old ones first, when an equal subscription had been given up before its
  answer.
- Go: `Next` returns the end of a subscription if the connection is lost right after the
  answer to it. Until now it waited until its context ended. `errors.Is(err, io.EOF)` is
  true for its error when the subscription ended without a failure.
- Go: a WebSocket call that is canceled while the client connects returns at once, and
  `errors.Is(err, context.Canceled)` is true for its error. Until now it waited for the
  answer of the endpoint, up to the time limit.
- TypeScript: a notification or an answer that arrives just before the connection ends now
  counts. Until now the last ones were lost with the `ws` package when it compresses messages.
- Ruby: a notification that arrives before the answer to its subscription is no longer lost.
  When `close` ends a subscription while `unsubscribe` waits for its answer, `unsubscribe`
  returns `true`.
- Go and Ruby: a WebSocket request that starts just as the connection is lost fails at once.
  Until now it could wait for its time limit.
- Python: an error in a listener of `on_end` no longer keeps the subscriptions of a lost
  connection open.
- Go and Ruby: the socket of a WebSocket connection that is lost, in Go, or refused, in Ruby, is
  closed at once. Until now it stayed open until the next garbage collection.
- Python: asyncio no longer logs `Future exception was never retrieved` when a WebSocket
  connection ends while a request is still being sent, for example because you call `close()`.
- `close` does not wait for a WebSocket that is being opened, and leaves no connection behind.
  In TypeScript, Rust, Go, and Python the calls that wait for the connection end at once with
  the error of a closed connection, and in Ruby they end when the attempt to connect ends. In
  TypeScript, Rust, and Go the client can be used again at once. Until now such a call went on
  in Rust, Go, and Python until it had connected or its time limit had passed, and in Rust and
  Ruby `close` waited for it. In TypeScript, Go, and Python a connection could stay open. In
  TypeScript the first call after `close` could fail with
  `Unable to send ERPC WebSocket request`, and a subscription could miss the end of its
  connection.
- Go, Python, and Ruby: `Close` and `close` wait at most one second for each connection whose
  endpoint does not read, or in Python does not answer the close, and in Go it then returns an
  error. Until now they waited for the request that was being written: Go without a limit, Python
  for 10 seconds or more, and Ruby up to its time limit, or without a limit with a `wss://` URL.
- TypeScript: a call over a WebSocket that your program aborts while the connection opens is no
  longer sent.
- Python: a subscription that starts on a new connection no longer counts as ended because an
  earlier connection was lost while its call waited, and gets no notification of that one.
- Python and Ruby: when two subscription objects share a transport, `unsubscribe` on one no longer
  stops an equal subscription of the other.
- Ruby: a `WebSocketJsonRpcTransport` that your program makes with a time limit of `nil` or `0` has
  no limit. Until now each request with `0` timed out at once, and with `nil`, `close` left the
  thread that reads.
- Python: with `asyncio.eager_task_factory`, a call whose WebSocket connection is lost as soon as
  it opens raises `ErpcTransportError`. Until now it was an `AttributeError`.
- TypeScript: a listener that throws no longer takes the notification from the listeners after
  it. Its error is still an unhandled rejection.
- TypeScript and Python: the listener of a subscription is not called any more after your
  program has called `close`, or after `unsubscribe` has returned. Until now it could get the
  notifications that had come together with the answer to the subscription.
- Ruby: when your program interrupts a call, as `Timeout.timeout` does, the later calls and
  those of the other threads go on. Until now, in rare cases, one of another thread waited for
  ever, or all later calls timed out. On Ruby 3.1, nothing follows an interrupted WebSocket call
  any more. Until now, in rare cases, `Timeout::Error` was raised in your program when the time
  limit of that call had passed.
- Ruby: when your program interrupts `close`, the connection and its subscriptions still end.
  Until now, in rare cases, they stayed, and `next` waited for ever.
- Ruby: when a request over a `ws://` URL is cut off, because the endpoint does not read or your
  program interrupts the call, the rest of it goes before the next request, as over `wss://`.
  Until now the endpoint took the next request for that rest, and as long as notifications
  arrived, every later call timed out.
- Ruby: `unsubscribe` in the block of its own subscription returns at once. Until now it
  waited for its time limit and raised `ERPC::TimeoutError`.

### Headers and logins

- The user name and the password of a URL such as `https://name:password@host/` no longer
  appear in `endpoint`, in a printed client, or in the text of an error. In Rust `account`,
  `usage`, and the Cloud client no longer send them beside your key, and a local bridge build
  no longer sends them beside your own `Authorization`.
- Rust and Go: when the endpoint has a login, as in `https://name:password@host/`, a
  WebSocket sends it, or your own `Authorization` header in its place, as the requests over
  HTTP do. Until now Go could not connect, and Rust left the login out.
- Each request has one header of each name. The `Accept`, `Content-Type`, and
  `Authorization` that the SDK sets replace yours, also when you write their names in
  another case. Until now ERPC, or the source RPC of a local bridge build, could get both.
  Of two headers of yours whose names differ only in case, the last is sent. In Go, where a
  map has no order, that is the usual spelling, such as `Authorization`, or else the last of
  the sorted names. A name without a value does not count there. The one exception is
  `accept-encoding` in Go: written in another case, it goes out beside that of Go.
- Go: a `User-Agent` or `Authorization` that you write in another case, such as `user-agent`,
  replaces the one that Go adds. Until now an endpoint could get both. A `host`,
  `content-length`, `transfer-encoding`, or `cookie` works like its usual spelling too. Until
  now an endpoint without HTTP/2 refused the call, let it wait until its time limit, or got
  two `Cookie` headers.
- Go: a `Cookie` header with several values is sent as a whole when the cookie jar of your HTTP
  client has a cookie for the endpoint. Until now only its first value was sent then.
- TypeScript: every chain gets the headers of a `Headers` object, which a JavaScript
  program may pass as `headers`. Until now only NEAR and TRON got them, and the others
  dropped them without an error.

### Local bridge builds

- TypeScript and Rust: a local bridge build refuses a signed quote whose `gasDrop`,
  `referrerBps`, or `protocolBps` is missing or not zero, as the other languages do. Until now
  it built an order without the gas or the fees that the quote named.
- Rust, Python, and Ruby: a local bridge build refuses a signed quote that has a
  `swiftWrapAndLock` other than `false`, as TypeScript and Go do. Until now Rust did not look at
  it, Python took `0`, and Ruby took everything except `true`.
- A local bridge build takes and refuses the same signed quotes in every language. All refuse a
  `memoHex`, also an empty one, as Ruby did. They refuse a `suggestedPriorityFee` that is not an
  integer from 0 to 100,000, which TypeScript noticed late or not at all and Rust took as a text,
  and `0` in a field that must be empty, such as `referrer`, which Python took. All take a quote
  whose `evmSwapRouterCalldata` is missing, which Rust refused, or `null`, which TypeScript and
  Rust refused, and none takes one without `0x`, as Rust did. All take the text `"0"` for
  `referrerBps` and `protocolBps`, which Python and Ruby refused. None looks at
  `evmSwapRouterCalldata` on a route that has no use for it, where Go, Python, and Ruby refused
  some values. Of the decimal amounts, only `minAmountOut` and `minMiddleAmount` still have to
  agree with the quote. Until now, Go and Rust also compared others.
- A local bridge build also takes and refuses the same answers of your own node in every
  language. All take one with `"error": null` beside its result, which Rust, Python, and Ruby
  refused, and refuse one with any other `error`, which TypeScript took. Rust and Ruby no longer
  refuse one that has a `version`. In the answer about the source swap, all take
  `"separateSwapTx": null`, as Rust did, and refuse `"jito": 0`, which Python took.
- TypeScript: a local bridge build refuses an answer in which an object has the same key twice, as
  the other languages do. It no longer refuses a signed quote that has the name `minMiddleAmount`
  or `minAmountOut` inside another object too.
- Go: `BuildLocalUnsigned` returns the code `BridgeQuoteExpired` when the quote has expired, or
  has less time left than `MinimumQuoteValiditySeconds`, as the other languages do. Until now
  the code was `BridgeLocalBuildInvalid`. If your program gets a new quote after this error, it
  must look for the new code.
- Python: `build_local_unsigned` raises a `BridgeError` with the code
  `BRIDGE_SOURCE_RPC_INVALID_RESPONSE` when it cannot use the URL of your node, such as one
  without a scheme. Until now it was an internal error without a text.
- Ruby: a `timeout_ms` of the bridge client that is not a number, such as `true`, raises a
  `BridgeError`. Until now it was a `NoMethodError`.

### Other repairs

- Python and Ruby: an answer with a result and `"error": null` is a result on every chain.
  Until now Solana, Ethereum, and Avalanche raised an error for an invalid response.
- TypeScript: a CommonJS project with `module: node16` or `node18` can import the package.
  Until now TypeScript stopped with the error TS1479.
- Node.js addon: a program compiles in which a `.cts` file creates a `Swqos` client and a
  `.mts` file uses it. Until now TypeScript stopped with the error TS2322.
- Rust: the crate no longer depends on `async-stream`. That one turned on the feature
  `visit-mut` of `syn`. A macro crate of yours that uses it without asking for it must ask
  for it now.
- Python: cancelling the task of a call that has a `cancel_event` ends its HTTP request too.
  Until now the request went on after the call had ended.
- Python: an answer that is nested too deeply raises `ErpcInvalidResponseError` on every
  chain, not `RecursionError`, and on a WebSocket it no longer ends the subscriptions.
- Go: `BuildUnsigned` refuses an Ethereum address that contains a letter such as "š" with
  `BridgeInvalidArgument`. Until now it sent it to the bridge provider.
- Go: every call of a nil `MayanSwiftV2BridgeClient`, or of one that
  `NewMayanSwiftV2BridgeClient` did not make, returns a `BridgeError`. Until now most of
  them panicked.
- The bridge client refuses some more answers that no provider is known to give: in TypeScript and
  Rust a number that is too large, such as `1e400`, in TypeScript, Python, and Ruby a negative
  `computeUnitLimit`, and in Rust a number that is written as a text, or a `gasless` that is
  `null`.
- Ruby: when a call cannot connect within its time limit, no second error follows its own.
  Until now `Net::OpenTimeout` or `Timeout::Error` could be raised later, at an unrelated line
  of your program. On Ruby 3.1 this happened nearly every time with Bitcoin, NEAR, TRON, Sui,
  and the EVM chains other than Ethereum and Avalanche, and with every service when your
  program had a `Timeout.timeout` of the same length around the call.

## 0.18.1 — 2026-12-24

- The five packages move from 0.18.0 to 0.18.1, and so does the Node.js addon
  `@elsoul/erpc-sdk-swqos` with the Rust crate it wraps. The five packages do the same
  work in less time, and all but TypeScript with less memory. Every public name, type, and
  default value is as before, and so is the API of the addon.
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
- Rust: creating a client takes less than half the time, 38 µs instead of 90 µs. A
  JSON-RPC call with an answer of 942 KB takes about half the time and about 30 % less
  memory.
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
- Python: a test that patches a name in `erpc_sdk.client` may have to change. A patch of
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
