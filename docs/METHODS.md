# Method availability

Solana migration guidance reviewed 2026-12-02.

The TypeScript, Rust, Python, Go, and Ruby packages share the ordered wire
catalogs below. Each package exposes idiomatic helpers or generic requests.
Availability depends on the configured endpoint, its indexes and its RPC
configuration. Check the [ERPC API reference](https://erpc.global/en/api-doc/)
for the service you use.

## How a method is named in each language

The name follows the wire name, in the style of the language. A wire name that is
one word, such as `getbestblockhash`, is split into its words.

| Language | `eth_getLogs` on Base | `getbestblockhash` on Bitcoin |
| --- | --- | --- |
| TypeScript | `erpc.base.rpc.eth_getLogs(filter).send()` | `erpc.bitcoin.rpc.getBestBlockHash().send()` |
| Rust | `erpc.base.rpc.eth_get_logs(json!([filter]))?.send().await?` | `erpc.bitcoin.rpc.get_best_block_hash().send().await?` |
| Python | `await erpc.base.rpc.eth_get_logs(filter).send()` | `await erpc.bitcoin.rpc.get_best_block_hash().send()` |
| Go | `client.Base.RPC.EthGetLogs(ctx, filter)` | `client.Bitcoin.RPC.GetBestBlockHash(ctx)` |
| Ruby | `erpc.base.rpc.eth_get_logs(filter).send` | `erpc.bitcoin.rpc.get_best_block_hash.send` |

In Rust, a Solana or EVM method that can take arguments takes them as one JSON
array. Pass `json!([])` to leave them all out. A method that never takes any, such as
`eth_block_number()`, has no parameter and needs no `?`.

## Find a method and its cost

Each package has lists of the wire names, so a program can check whether a chain has a
method. Look for the wire name, such as `getSlot`, and not for the name in your language,
such as `get_slot`. The TRON HTTP API has no such list:

| Chain | TypeScript, Rust, Python, Ruby (in `ERPC::`) | Go |
| --- | --- | --- |
| Solana | `SOLANA_RPC_METHODS`, and `SOLANA_DAS_METHODS`, `SOLANA_HISTORY_METHODS`, `SOLANA_LEADER_METHODS`, `SOLANA_ANALYTICS_METHODS` | `SolanaRPCMethods`, and `SolanaDASMethods` and so on |
| Ethereum | `ETHEREUM_RPC_METHODS` and `ETHEREUM_EXTRA_RPC_METHODS` | `EthereumRPCMethods` and `EthereumExtraRPCMethods` |
| Avalanche C-Chain | `ETHEREUM_RPC_METHODS` and `AVALANCHE_EXTRA_RPC_METHODS` | `EthereumRPCMethods` and `AvalancheExtraRPCMethods` |
| Avalanche X-Chain, P-Chain, and the other native APIs | `AVALANCHE_X_CHAIN_METHODS`, `AVALANCHE_P_CHAIN_METHODS`, `AVALANCHE_AVAX_METHODS`, `AVALANCHE_INDEX_METHODS`, `AVALANCHE_INFO_METHODS`, `AVALANCHE_PROPOSER_VM_METHODS` | `AvalancheXChainMethods` and so on |
| Base, the other EVM chains, Bitcoin, NEAR, TRON | `BASE_RPC_METHODS`, `BITCOIN_RPC_METHODS`, and so on | `BaseRPCMethods`, `BitcoinRPCMethods`, and so on |
| Sui | `SUI_GRPC_WEB_METHODS` | `SuiGRPCWebMethods` |

A call uses tokens of your plan, and the number depends on the chain and the method. The FAQ
lists the tokens per call of every chain under
[How many tokens does each method consume?](https://erpc.global/en/faq/how-to-start/general/#q-how-many-tokens-does-each-method-consume)
Three chains also have a page that lists the tokens by method name:
[Ethereum](https://erpc.global/en/doc/ethereum-rpc/general/#usage-metering),
[Avalanche](https://erpc.global/en/doc/avalanche-rpc/general/#usage-metering), and
[Base](https://erpc.global/en/doc/base-rpc/general/#usage-metering). No package has these
numbers. The [API Usage](https://dashboard.erpc.global/en/user/api-usage) page of the
dashboard shows what your calls used. It shows each token as one credit.

## Solana account reads on Agave v4.5

If you already know the addresses, use `getAccountInfo` for one or
`getMultipleAccounts` for several. Both work on Agave v4.5 nodes running
without `--full-rpc-api`. A single `getMultipleAccounts` call returns the
accounts in input order under one context slot. A missing account occupies
its position with `null`. The usual per-call limit is 100 keys; a provider
may set a lower limit. Separate calls can observe different slots.
[Solana RPC reference](https://solana.com/docs/rpc/http/getmultipleaccounts)

Agave v4.5 deprecates six validator-side scans and plans to remove them in
v5.0. Existing SDK calls remain available during the transition. A provider
can serve a method from its own index, independently of the validator version.

| Current call | What to use for a new integration |
| --- | --- |
| `getProgramAccounts` | To discover accounts owned by a program, use a provider that indexes your program and supports the filters you need. On endpoints offering `getProgramAccountsV2`, consume every page using its `paginationKey`. For subsequent reads of known addresses, use `getMultipleAccounts`. |
| `getTokenAccountsByOwner`, `getTokenAccountsByDelegate` | Use an owner or delegate token index when you need discovery. Verify the mint or token-program filter (including Token-2022), pagination, response fields and indexed slot. Fetch raw account data by address when your application needs it. |
| `getLargestAccounts`, `getTokenLargestAccounts` | Use a ranked snapshot at the required slot. SOL account rankings and token-account rankings for one mint are different datasets. Reading balances for a known subset cannot establish a global ranking. |
| `getSupply` | Use an indexed SOL supply snapshot that exposes the total, circulating and non-circulating fields your application needs. `getTokenSupply` answers a different question about a single token mint. |

The HTTP route `/v0/circulating-supply` is also deprecated upstream. It is
separate from JSON-RPC. Applications that maintain a live view can seed it
from a snapshot, apply account subscription updates, and refresh after a
disconnect. Confirm index freshness and commitment before combining results.
[Anza’s v4.5 activation update](https://www.anza.xyz/blog/solana-mainnet-activation-update-agave-v4-5)

### Block reads, simulation and fees

- Pass a configuration object such as `{ commitment: 'finalized', minContextSlot: 120 }` to block-range reads. In v4.5 `getBlocksWithLimit` can return `-32016` if the finalized context has not reached that slot, including when historical storage is available. The minimum applies to the node's context, not the first block in the requested range.
- For `simulateTransaction`, request `innerInstructions: true` and set `innerInstructionsEncoding: "json"` to consume compiled instruction indices and data. The default encoding is `"jsonParsed"`.
- `getFeeForMessage` computes a fee from the message alone on v4.5. A fee estimate does not establish blockhash freshness, nonce validity or lookup-table availability. Older endpoints can return a null fee.
- If block revenue sharing is active for an epoch, `getInflationReward.amount` includes the block component, which is also reported as `blockRewardAmount`. Older endpoints may omit that field. In a block, one stake account can receive separate reward entries.
- Transaction readers that support v1 can already pass `maxSupportedTransactionVersion: 1`. No endpoint upgrade implies a cluster feature is active. See the [five-language transaction v1 guide](../packages/typescript/docs/solana-v1.md) and [Agave v4.5 changelog](https://github.com/anza-xyz/agave/blob/v4.5/CHANGELOG.md).

## Available now

### Solana JSON-RPC

Solana RPC wire methods (`erpc.solana.rpc`, 55):

```text
getAccountInfo
getBalance
getBlock
getBlockCommitment
getBlockHeight
getBlockProduction
getBlockTime
getBlocks
getBlocksWithLimit
getClusterNodes
getEpochInfo
getEpochSchedule
getFeeForMessage
getFirstAvailableBlock
getGenesisHash
getHealth
getHighestSnapshotSlot
getIdentity
getInflationGovernor
getInflationRate
getInflationReward
getLargestAccounts
getLatestBlockhash
getLeaderSchedule
getMaxRetransmitSlot
getMaxShredInsertSlot
getMinimumBalanceForRentExemption
getMultipleAccounts
getParsedTransaction
getPriorityFeeEstimate
getProgramAccounts
getProgramAccountsV2
getRecentPerformanceSamples
getRecentPrioritizationFees
getSignatureStatuses
getSignaturesForAddress
getSlot
getSlotLeader
getSlotLeaders
getStakeMinimumDelegation
getSupply
getTokenAccountBalance
getTokenAccountsByDelegate
getTokenAccountsByOwner
getTokenLargestAccounts
getTokenSupply
getTransaction
getTransactionCount
getVersion
getVoteAccounts
isBlockhashValid
minimumLedgerSlot
requestAirdrop
sendTransaction
simulateTransaction
```

Indexed asset methods (`erpc.solana.das`, 14):

```text
getAsset
getAssetBatch
getAssetProof
getAssetProofBatch
getAssetsByAuthority
getAssetsByCreator
getAssetsByGroup
getAssetsByOwner
getNftEditions
getSignaturesForAsset
getTokenAccounts
getTokensByDelegate
getTokensByOwner
searchAssets
```

Indexed history methods (`erpc.solana.history`, 2):

```text
getTransactionsForAddress
getTransfersByAddress
```

Leader and validator methods (`erpc.solana.leaders`, 2):

```text
getLeaderSlots
getValidatorsInformation
```

Analytics methods (`erpc.solana.analytics`, 5):

```text
jetEpochSummary
jetProgramStats
jetSlotStats
jetTopPrograms
jetTpsTimeseries
```

Enhanced subscription methods (`erpc.solana.subscriptions`, 4):

```text
accountSubscribe
accountUnsubscribe
transactionSubscribe
transactionUnsubscribe
```

From 0.19.0 on, five more subscriptions have a method of their own: `logsSubscribe`,
`programSubscribe`, `rootSubscribe`, `signatureSubscribe`, and `slotSubscribe`. For
any other, such as `slotsUpdatesSubscribe`, call `rawSubscribe` with the names of its
two methods. The "Subscriptions" section of each package guide has examples.

### Ethereum JSON-RPC

HTTP methods (`erpc.ethereum.rpc`, 71). These 53 are in `ETHEREUM_RPC_METHODS`:

```text
eth_accounts
eth_baseFee
eth_blobBaseFee
eth_blockNumber
eth_call
eth_callMany
eth_capabilities
eth_chainId
eth_createAccessList
eth_estimateGas
eth_feeHistory
eth_gasPrice
eth_getAccount
eth_getBalance
eth_getBlockByHash
eth_getBlockByNumber
eth_getBlockReceipts
eth_getBlockTransactionCountByHash
eth_getBlockTransactionCountByNumber
eth_getCode
eth_getFilterChanges
eth_getFilterLogs
eth_getLogs
eth_getProof
eth_getRawTransactionByHash
eth_getStorageAt
eth_getTransactionByBlockHashAndIndex
eth_getTransactionByBlockNumberAndIndex
eth_getTransactionByHash
eth_getTransactionBySenderAndNonce
eth_getTransactionCount
eth_getTransactionReceipt
eth_getUncleCountByBlockHash
eth_getUncleCountByBlockNumber
eth_maxPriorityFeePerGas
eth_newBlockFilter
eth_newFilter
eth_newPendingTransactionFilter
eth_sendRawTransaction
eth_signTransaction
eth_simulateV1
eth_submitWork
eth_syncing
eth_uninstallFilter
net_listening
net_peerCount
net_version
txpool_content
txpool_contentFrom
txpool_inspect
txpool_status
web3_clientVersion
web3_sha3
```

Create a log filter without `fromBlock`, and read earlier logs with `eth_getLogs`.
On some Ethereum nodes `eth_getFilterChanges` returns all logs since a numeric
`fromBlock` on every read after a new block, and with `latest` it skips the blocks
between two reads. A node drops a filter that nobody reads for some minutes. If a
read fails with `filter not found`, create the filter again and read the logs since
your last read with `eth_getLogs`.

`0.15.0` adds 18 debug and trace methods, which are in `ETHEREUM_EXTRA_RPC_METHODS`:

```text
debug_getBadBlocks
debug_getRawReceipts
debug_storageRangeAt
debug_traceBlock
debug_traceBlockByHash
debug_traceBlockByNumber
debug_traceCall
debug_traceCallMany
debug_traceTransaction
trace_block
trace_call
trace_callMany
trace_filter
trace_get
trace_rawTransaction
trace_replayBlockTransactions
trace_replayTransaction
trace_transaction
```

The ERPC endpoint does not serve two of the 71 methods: `debug_traceBlock` and
`eth_submitWork`. On your own node you can still call them. To trace a block, use
`debug_traceBlockByHash` or `debug_traceBlockByNumber`.

The `trace_*` methods belong to particular execution clients. A node that lacks one answers with a JSON-RPC error.

WebSocket methods (`erpc.ethereum.subscriptions`, 2):

```text
eth_subscribe
eth_unsubscribe
```

### Base and other EVM chains

These methods are new in `0.15.0`.
Earlier releases offer `eth_chainId`, `eth_getBalance` and `eth_call` on these
chains.

Base (`erpc.base.rpc`) exposes 47 of the 53 methods in `ETHEREUM_RPC_METHODS`. The
six it leaves out are `eth_newPendingTransactionFilter`, `eth_submitWork` and the
four `txpool_*` methods. ERPC refuses all six with HTTP 400. Base nodes have more
methods than the 47, such as `optimism_syncStatus`. `raw` can call them, except
`eth_mining`, which ERPC also refuses. `erpc.base.subscriptions`
(`erpc.base.subscriptions()` in Rust) exposes `eth_subscribe` and `eth_unsubscribe`.

The ten chains below combine these groups. A chain leaves out a method that its
ERPC endpoint does not serve, and ERPC refuses such a method with HTTP 400. On your
own node, `raw` can still call it. The one exception is `txpool_content` on Polygon.
ERPC serves it, and `raw` can call it, but the call fails with HTTP 502 when the
answer is over 8 MiB.

| Chain | Namespace | Methods | Groups |
| --- | --- | ---: | --- |
| Arbitrum One | `erpc.arbitrum.rpc` | 31 | Core, Debug trace |
| Arc | `erpc.arc.rpc` | 35 | Core, Block trace, Debug trace, Network |
| BNB Smart Chain | `erpc.bsc.rpc` | 38 | Core, Block trace, Debug trace, Network, Transaction pool |
| Hyperliquid HyperEVM | `erpc.hyperliquid.rpc` | 34 | Core without `eth_getProof`, Block trace, Debug trace, Network |
| Kaia | `erpc.kaia.rpc` | 56 | Core without `web3_clientVersion` and `web3_sha3`, Debug trace, Kaia, Network, Transaction pool |
| Monad | `erpc.monad.rpc` | 29 | Core without `eth_getProof` and `web3_sha3`, Debug trace |
| OP Mainnet | `erpc.optimism.rpc` | 35 | Core, Block trace, Debug trace, Network |
| Polygon PoS | `erpc.polygon.rpc` | 35 | Core, Debug trace, Network, Transaction pool without `txpool_content` |
| Robinhood Chain | `erpc.robinhood.rpc` | 31 | Core, Debug trace |
| Soneium | `erpc.soneium.rpc` | 33 | Core, Debug trace, Network |

Core (27):

```text
eth_blockNumber
eth_call
eth_chainId
eth_estimateGas
eth_feeHistory
eth_gasPrice
eth_getBalance
eth_getBlockByHash
eth_getBlockByNumber
eth_getBlockReceipts
eth_getBlockTransactionCountByHash
eth_getBlockTransactionCountByNumber
eth_getCode
eth_getLogs
eth_getProof
eth_getStorageAt
eth_getTransactionByBlockHashAndIndex
eth_getTransactionByBlockNumberAndIndex
eth_getTransactionByHash
eth_getTransactionCount
eth_getTransactionReceipt
eth_maxPriorityFeePerGas
eth_sendRawTransaction
eth_syncing
net_version
web3_clientVersion
web3_sha3
```

Debug trace (4):

```text
debug_traceBlockByHash
debug_traceBlockByNumber
debug_traceCall
debug_traceTransaction
```

Block trace (2):

```text
trace_block
trace_transaction
```

Network (2):

```text
net_listening
net_peerCount
```

Transaction pool (3):

```text
txpool_content
txpool_inspect
txpool_status
```

Kaia (22):

```text
kaia_blockNumber
kaia_call
kaia_chainId
kaia_estimateGas
kaia_feeHistory
kaia_gasPrice
kaia_getBalance
kaia_getBlockByHash
kaia_getBlockByNumber
kaia_getBlockTransactionCountByHash
kaia_getBlockTransactionCountByNumber
kaia_getCode
kaia_getProof
kaia_getStorageAt
kaia_getTransactionByBlockHashAndIndex
kaia_getTransactionByBlockNumberAndIndex
kaia_getTransactionByHash
kaia_getTransactionCount
kaia_getTransactionReceipt
kaia_maxPriorityFeePerGas
kaia_sendRawTransaction
kaia_syncing
```

Every namespace also has `request`, `raw` and `batch`. A batch holds at most 100
calls, or 256 on Base, and is sent as one HTTP request. A larger one is refused
before anything is sent. From 0.19.0 on, a batch can return the value or the error of
each call. The guide of each package has an example.

- Omitted trailing arguments are left out. An optional argument skipped in the
  middle is sent as `null`, so the ones after it keep their position.
- `eth_sendRawTransaction` and `kaia_sendRawTransaction` take a transaction you
  have already signed and send it once. The SDK never asks for a wallet key.
- `eth_signTransaction` on Base asks the node to sign with an account the node
  holds. It does not use a key of yours.

### Bitcoin, NEAR and TRON

These methods are new in `0.15.0`.
Earlier releases offer 12 Bitcoin reads, three NEAR reads and three TRON reads.

Bitcoin (`erpc.bitcoin.rpc`, 29):

```text
decoderawtransaction
decodescript
estimatesmartfee
getbestblockhash
getblock
getblockchaininfo
getblockcount
getblockhash
getblockheader
getblockstats
getchaintips
getchaintxstats
getconnectioncount
getdifficulty
getmempoolancestors
getmempooldescendants
getmempoolinfo
getmininginfo
getnetworkinfo
getrawmempool
getrawtransaction
gettxout
gettxoutproof
gettxoutsetinfo
sendrawtransaction
testmempoolaccept
validateaddress
verifymessage
verifytxoutproof
```

Bitcoin results keep every digit of a number. `getConnectionCount` and
`getBlockCount` return integers.

NEAR (`erpc.near.rpc`, 19 wire methods: these 17, `query` and
`EXPERIMENTAL_changes`):

```text
EXPERIMENTAL_changes_in_block
EXPERIMENTAL_genesis_config
EXPERIMENTAL_protocol_config
EXPERIMENTAL_receipt
EXPERIMENTAL_receipt_to_tx
EXPERIMENTAL_tx_status
EXPERIMENTAL_validators_ordered
block
broadcast_tx_async
broadcast_tx_commit
chunk
gas_price
network_info
send_tx
status
tx
validators
```

`query` and `EXPERIMENTAL_changes` answer different questions depending on one
field, so each question has its own typed method. Rust, Python and Ruby spell the
names in snake_case, Go in PascalCase.

| Wire method | Fixed field | TypeScript method |
| --- | --- | --- |
| `query` | `request_type: call_function` | `callFunction` |
| `query` | `request_type: view_access_key` | `viewAccessKey` |
| `query` | `request_type: view_access_key_list` | `viewAccessKeyList` |
| `query` | `request_type: view_account` | `viewAccount` |
| `query` | `request_type: view_code` | `viewCode` |
| `query` | `request_type: view_state` | `viewState` |
| `EXPERIMENTAL_changes` | `changes_type: account_changes` | `experimentalAccountChanges` |
| `EXPERIMENTAL_changes` | `changes_type: all_access_key_changes` | `experimentalAllAccessKeyChanges` |
| `EXPERIMENTAL_changes` | `changes_type: contract_code_changes` | `experimentalContractCodeChanges` |
| `EXPERIMENTAL_changes` | `changes_type: data_changes` | `experimentalDataChanges` |
| `EXPERIMENTAL_changes` | `changes_type: single_access_key_changes` | `experimentalSingleAccessKeyChanges` |

- A block reference is one of a finality (`final` or `optimistic`), a height or a
  hash. Send other forms with `raw`.
- `gasPrice` without a block and `validators` without an epoch ask for the latest.
- `viewAccount`, `block` and `status` return objects in every language, so read
  `account.amount` in Python and Ruby too. Every other result is plain JSON. A number
  in it is a `NearJsonNumber` in TypeScript and a `json.Number` in Go, which keep
  every digit.

TRON JSON-RPC (`erpc.tron.rpc`, 24):

```text
eth_blockNumber
eth_call
eth_chainId
eth_estimateGas
eth_gasPrice
eth_getBalance
eth_getBlockByHash
eth_getBlockByNumber
eth_getBlockReceipts
eth_getBlockTransactionCountByHash
eth_getBlockTransactionCountByNumber
eth_getCode
eth_getLogs
eth_getStorageAt
eth_getTransactionByBlockHashAndIndex
eth_getTransactionByBlockNumberAndIndex
eth_getTransactionByHash
eth_getTransactionReceipt
eth_syncing
net_listening
net_peerCount
net_version
web3_clientVersion
web3_sha3
```

TRON HTTP API (`erpc.tron.wallet`, 9, and `erpc.tron.walletSolidity`, 5):

```text
/wallet/broadcasthex
/wallet/broadcasttransaction
/wallet/estimateenergy
/wallet/getaccount
/wallet/getblockbynum
/wallet/getnowblock
/wallet/gettransactionbyid
/wallet/gettransactioninfobyid
/wallet/triggerconstantcontract
/walletsolidity/getaccount
/walletsolidity/getblockbynum
/walletsolidity/getnowblock
/walletsolidity/gettransactionbyid
/walletsolidity/gettransactioninfobyid
```

- Each call posts one JSON object to that path and returns the JSON the node
  answers. A node can report a failure inside an HTTP 200 answer, for example in
  an `Error` or `code` field. The SDK returns that answer as it is, so check it.
- Integers keep every digit in both directions.
- To use your own node, set a direct endpoint for the HTTP API as well as the one
  for JSON-RPC (`tronHttp` and `tronRpc` in TypeScript). With only the JSON-RPC
  one, the HTTP API methods fail before anything is sent.

`erpc.bitcoin.rpc`, `erpc.near.rpc` and `erpc.tron.rpc` also have `request`, `raw`
and `batch`. A batch holds at most 100 calls. Methods that submit a transaction
take one you have already signed and send it once. The SDK never asks for a
wallet key.

### Sui

These methods are new in `0.15.0`.
Earlier releases offer `getServiceInfo`, `getObject` and `getBalance`.

Sui (`erpc.sui.grpc`, 19 paths) speaks gRPC-Web with protobuf messages:

```text
/sui.rpc.v2.LedgerService/GetCheckpoint
/sui.rpc.v2.LedgerService/GetEpoch
/sui.rpc.v2.LedgerService/GetObject
/sui.rpc.v2.LedgerService/GetServiceInfo
/sui.rpc.v2.LedgerService/GetTransaction
/sui.rpc.v2.MovePackageService/GetDatatype
/sui.rpc.v2.MovePackageService/GetFunction
/sui.rpc.v2.MovePackageService/GetPackage
/sui.rpc.v2.MovePackageService/ListPackageVersions
/sui.rpc.v2.NameService/LookupName
/sui.rpc.v2.NameService/ReverseLookupName
/sui.rpc.v2.SignatureVerificationService/VerifySignature
/sui.rpc.v2.StateService/GetBalance
/sui.rpc.v2.StateService/GetCoinInfo
/sui.rpc.v2.StateService/ListBalances
/sui.rpc.v2.StateService/ListDynamicFields
/sui.rpc.v2.StateService/ListOwnedObjects
/sui.rpc.v2.TransactionExecutionService/ExecuteTransaction
/sui.rpc.v2.TransactionExecutionService/SimulateTransaction
```

- `getServiceInfo`, `getObject` and `getBalance` take plain arguments and return
  a short summary. Every other method takes one request message and returns the
  whole response message, for example
  `erpc.sui.grpc.getTransaction({ digest, readMask: { paths: ['effects'] } }).send()`.
  `getObjectWithReadMask` is the same for `GetObject`.
- The request and response types follow the public
  [Sui RPC v2 schema](https://github.com/MystenLabs/sui-apis). Each package
  exports them: `SuiRpcV2` in TypeScript, `sui_rpc_v2` in Rust and Python and the
  package `suirpcv2` in Go. In Python a message is a dict with
  snake_case keys, and in Ruby a Hash with string keys. In Go, pass a pointer to
  the request, whose optional fields are pointers too.
- A field the server did not send is absent. Many methods return only a few
  fields unless the request has a read mask.
- When the server refuses a call, every method raises the error that JSON-RPC
  errors raise, with the gRPC status number as its code.
- `executeTransaction` takes a transaction you have already signed and sends it
  once.

### Avalanche JSON-RPC

[Avalanche C-Chain](https://build.avax.network/docs/rpcs/c-chain/api)
(`erpc.avalanche.rpc`) exposes the same 53 typed EVM-compatible HTTP methods
listed for Ethereum above. `0.15.0` adds 4, which are in `AVALANCHE_EXTRA_RPC_METHODS`:

```text
debug_traceBlockByHash
debug_traceBlockByNumber
debug_traceCall
debug_traceTransaction
```

The ERPC endpoint does not serve seven of the 53 methods: `eth_blobBaseFee`,
`eth_callMany`, `eth_capabilities`, `eth_getAccount`,
`eth_getTransactionBySenderAndNonce`, `eth_simulateV1` and `eth_submitWork`. On
your own node you can still call them.

These calls go to the C-Chain path `/ava/ext/bc/C/rpc`. The WebSocket namespace
(`erpc.avalanche.subscriptions`) exposes `eth_subscribe` and `eth_unsubscribe`.
Avalanche-specific subscription names such as `newAcceptedTransactions` can be
passed to `subscribe`, and additional C-Chain methods remain available through
the namespace's raw request API.

The native-chain namespaces expose 44 methods through `/ava`; calls with
parameters use named objects. The SDK-facing method omits the prefix shown
below; for example,
`erpc.avalanche.pChain.getHeight()` sends `platform.getHeight`.

C-Chain AVAX API (`erpc.avalanche.avax`, 4):

```text
avax.getAtomicTx
avax.getAtomicTxStatus
avax.getUTXOs
avax.issueTx
```

X-Chain API (`erpc.avalanche.xChain`, 11):

```text
avm.buildGenesis
avm.getAllBalances
avm.getAssetDescription
avm.getBalance
avm.getBlockByHeight
avm.getHeight
avm.getTx
avm.getTxFee
avm.getTxStatus
avm.getUTXOs
avm.issueTx
```

The ERPC endpoint does not serve `avm.buildGenesis`. On your own node you can still
call it.

P-Chain API (`erpc.avalanche.pChain`, 26):

```text
platform.getAllValidatorsAt
platform.getBalance
platform.getBlockchainStatus
platform.getBlockchains
platform.getCurrentSupply
platform.getCurrentValidators
platform.getFeeConfig
platform.getFeeState
platform.getHeight
platform.getMinStake
platform.getRewardUTXOs
platform.getStake
platform.getStakingAssetID
platform.getSubnets
platform.getTimestamp
platform.getTotalStake
platform.getTx
platform.getTxStatus
platform.getUTXOs
platform.getValidatorFeeConfig
platform.getValidatorFeeState
platform.getValidatorsAt
platform.issueTx
platform.sampleValidators
platform.validatedBy
platform.validates
```

P-Chain proposer VM and network information APIs (3):

```text
proposervm.getCurrentEpoch
proposervm.getProposedHeight
info.upgrades
```

The [Index API](https://build.avax.network/docs/rpcs/other/index-rpc) exposes the
same six methods on four explicit routes:

| SDK namespace | HTTP route |
| --- | --- |
| `erpc.avalanche.index.cChainBlocks` | `/ava/ext/index/C/block` |
| `erpc.avalanche.index.pChainBlocks` | `/ava/ext/index/P/block` |
| `erpc.avalanche.index.xChainBlocks` | `/ava/ext/index/X/block` |
| `erpc.avalanche.index.xChainTransactions` | `/ava/ext/index/X/tx` |

```text
index.getContainerByID
index.getContainerByIndex
index.getContainerRange
index.getIndex
index.getLastAccepted
index.isAccepted
```

Rust, Python, and Ruby use snake_case member names; Go uses exported PascalCase
members and `Request`. Native-chain and Index API batches are rejected locally.
The C-Chain EVM namespace continues to preserve and send valid batches intact.

### ERPC account

```text
getTokenBalance
getMonthlyApiKeyUsage
```

`getMonthlyApiKeyUsage` is exposed as `erpc.usage.getMonthlyApiKeyUsage` and
`cloud.usage.getMonthlyApiKeyUsage`, and returns masked API-key identifiers. ERPC does not
accept an RPC key for it. Use the Cloud client with an account key, which starts with
`erpcat_`.

## Planned after server availability

The SDK will add typed entries after ERPC exposes and verifies each capability:

- paginated token-account-by-owner V2 queries;
- compressed-state and zero-knowledge RPC namespaces;
- preconfirmation subscriptions;
- Ethereum consensus-layer APIs;
- optional add-on namespaces.

The planned protocol entries above are deliberately not represented as working
SDK methods today. This keeps compile-time availability aligned with production
behavior.

The scoped OAuth Cloud read client is already typed as
`createErpcCloudClient`. Its read-only entries are:

```text
cloud.catalog.list
cloud.credit.get
cloud.resources.list
cloud.resources.get
cloud.resources.getStatus
cloud.usage.getMonthlyApiKeyUsage
```

`cloud.usage` works today. The other entries become production-available with the
coordinated Cloud OAuth and user API rollout.
