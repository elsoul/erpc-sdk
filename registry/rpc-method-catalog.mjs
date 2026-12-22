// The method catalogs of the documented JSON-RPC clients. A catalog lists each
// wire method once with its parameters and result; a composite names the
// catalogs one client offers. Names per language are derived here, so the five
// packages cannot spell the same method differently.

export const CATALOG_METHOD_KEYS = Object.freeze(["wireOperation", "effect", "parameters", "result"]);
// `publicOperation` names a method whose wire name is not its public one, and
// `fixedParameters` are the named parameters the method itself settles.
export const CATALOG_METHOD_OPTIONAL_KEYS = Object.freeze(["publicOperation", "encoding", "fixedParameters"]);
export const CATALOG_PARAMETER_KEYS = Object.freeze(["name", "type", "optional", "wireName"]);

// "positional" sends a JSON-RPC parameter array and is the default, "named"
// sends a JSON-RPC parameter object, "http-path" posts a JSON object to the path
// the wire name gives, and "grpc-web" posts the protobuf message of that path.
export const PARAMETER_ENCODINGS = Object.freeze(["positional", "named", "http-path", "grpc-web"]);
const PATH_ENCODINGS = Object.freeze(["http-path", "grpc-web"]);

// "broadcast" hands an already signed transaction to the network, "node-state"
// changes state kept by the node (filters, submitted work) and "node-signing"
// asks the node to sign with an account the node itself holds.
export const METHOD_EFFECTS = Object.freeze(["read", "broadcast", "node-state", "node-signing"]);

export const PARAMETER_TYPES = Object.freeze([
  "address", "hash", "hex", "block", "block-or-number", "object", "boolean", "number", "hex-list", "number-list", "object-list",
  "string", "integer", "string-list", "string-or-integer", "string-or-number",
  // "trace-calls" is a list of [transaction, trace types] pairs.
  "trace-calls",
  // A "body" is the whole parameter object. A "near-*" selector adds the one
  // or two named parameters of the alternative the caller picked.
  "body", "near-access-keys", "near-block", "near-block-id", "near-chunk", "near-epoch", "near-transaction", "near-wait-until",
  // The request message `sui-rpc-v2.json` names for the path.
  "message",
]);

export const RESULT_TYPES = Object.freeze(["hex", "nullable-hex", "string", "boolean", "integer", "address-list", "json", "nullable-json", "message"]);

// The chain publishes no parameter list for these methods, so the catalog does
// not invent one.
export const UNDOCUMENTED_PARAMETERS = "undocumented";

// An entry is the wire name, or "publicOperation=wireOperation" where they differ.
export const APPROVED_CATALOGS = Object.freeze({
  "avalanche-asset": ["eth_getAssetBalance"],
  "bitcoin-extended": [
    "decodeRawTransaction=decoderawtransaction", "decodeScript=decodescript", "getBlockFilter=getblockfilter",
    "getBlockStats=getblockstats", "getChainTips=getchaintips", "getChainTxStats=getchaintxstats",
    "getConnectionCount=getconnectioncount", "getDifficulty=getdifficulty", "getMempoolAncestors=getmempoolancestors",
    "getMempoolDescendants=getmempooldescendants", "getMiningInfo=getmininginfo", "getTransaction=gettransaction",
    "getTxOutProof=gettxoutproof", "getTxOutSetInfo=gettxoutsetinfo", "sendRawTransaction=sendrawtransaction",
    "testMempoolAccept=testmempoolaccept", "validateAddress=validateaddress", "verifyChain=verifychain",
    "verifyMessage=verifymessage", "verifyTxOutProof=verifytxoutproof",
  ],
  "evm-account": ["eth_feeHistory", "eth_getProof", "eth_getTransactionCount", "eth_maxPriorityFeePerGas", "eth_sendRawTransaction"],
  "evm-core": [
    "eth_blockNumber", "eth_call", "eth_chainId", "eth_estimateGas", "eth_gasPrice", "eth_getBalance",
    "eth_getBlockByHash", "eth_getBlockByNumber", "eth_getBlockReceipts", "eth_getBlockTransactionCountByHash",
    "eth_getBlockTransactionCountByNumber", "eth_getCode", "eth_getLogs", "eth_getStorageAt",
    "eth_getTransactionByBlockHashAndIndex", "eth_getTransactionByBlockNumberAndIndex", "eth_getTransactionByHash",
    "eth_getTransactionReceipt", "eth_syncing", "net_version", "web3_clientVersion", "web3_sha3",
  ],
  "evm-block-trace": ["trace_block", "trace_transaction"],
  "evm-debug-bundle": ["debug_traceCallMany"],
  "evm-debug-node": [
    "debug_gcStats", "debug_getBadBlocks", "debug_getBlockReceipts", "debug_getRawReceipts", "debug_getTrieFlushInterval",
    "debug_storageRangeAt", "debug_traceBlock",
  ],
  "evm-debug-trace": ["debug_traceBlockByHash", "debug_traceBlockByNumber", "debug_traceCall", "debug_traceTransaction"],
  "evm-extended": [
    "eth_accounts", "eth_baseFee", "eth_blobBaseFee", "eth_callMany", "eth_capabilities", "eth_createAccessList",
    "eth_getAccount", "eth_getFilterChanges", "eth_getFilterLogs", "eth_getRawTransactionByHash",
    "eth_getTransactionBySenderAndNonce", "eth_getUncleCountByBlockHash", "eth_getUncleCountByBlockNumber",
    "eth_newBlockFilter", "eth_newFilter", "eth_newPendingTransactionFilter", "eth_signTransaction", "eth_simulateV1",
    "eth_submitWork", "eth_uninstallFilter",
  ],
  "evm-hyperliquid": ["hl_getBlock", "hl_getLatestBlockNumber", "hl_portfolioState"],
  "evm-kaia": [
    "kaia_blockNumber", "kaia_call", "kaia_chainId", "kaia_estimateGas", "kaia_feeHistory", "kaia_gasPrice",
    "kaia_getBalance", "kaia_getBlockByHash", "kaia_getBlockByNumber", "kaia_getBlockTransactionCountByHash",
    "kaia_getBlockTransactionCountByNumber", "kaia_getCode", "kaia_getProof", "kaia_getStorageAt",
    "kaia_getTransactionByBlockHashAndIndex", "kaia_getTransactionByBlockNumberAndIndex", "kaia_getTransactionByHash",
    "kaia_getTransactionCount", "kaia_getTransactionReceipt", "kaia_maxPriorityFeePerGas", "kaia_sendRawTransaction",
    "kaia_syncing",
  ],
  "evm-peer": ["net_listening", "net_peerCount"],
  "evm-trace": [
    "trace_call", "trace_callMany", "trace_filter", "trace_get", "trace_rawTransaction", "trace_replayBlockTransactions",
    "trace_replayTransaction",
  ],
  "evm-txpool": ["txpool_content", "txpool_inspect", "txpool_status"],
  "evm-txpool-sender": ["txpool_contentFrom"],
  "near-extended": [
    "broadcastTxAsync=broadcast_tx_async", "broadcastTxCommit=broadcast_tx_commit", "callFunction=query", "chunk",
    "experimentalAccountChanges=EXPERIMENTAL_changes", "experimentalAllAccessKeyChanges=EXPERIMENTAL_changes",
    "experimentalChangesInBlock=EXPERIMENTAL_changes_in_block", "experimentalContractCodeChanges=EXPERIMENTAL_changes",
    "experimentalDataChanges=EXPERIMENTAL_changes", "experimentalGenesisConfig=EXPERIMENTAL_genesis_config",
    "experimentalProtocolConfig=EXPERIMENTAL_protocol_config", "experimentalReceipt=EXPERIMENTAL_receipt",
    "experimentalReceiptToTx=EXPERIMENTAL_receipt_to_tx", "experimentalSingleAccessKeyChanges=EXPERIMENTAL_changes",
    "experimentalTxStatus=EXPERIMENTAL_tx_status", "experimentalValidatorsOrdered=EXPERIMENTAL_validators_ordered",
    "gasPrice=gas_price", "networkInfo=network_info", "sendTx=send_tx", "tx", "validators", "viewAccessKey=query",
    "viewAccessKeyList=query", "viewCode=query", "viewState=query",
  ],
  "sui-rpc-v2": [
    "getCheckpoint=/sui.rpc.v2.LedgerService/GetCheckpoint",
    "getEpoch=/sui.rpc.v2.LedgerService/GetEpoch",
    "getObjectWithReadMask=/sui.rpc.v2.LedgerService/GetObject",
    "getTransaction=/sui.rpc.v2.LedgerService/GetTransaction",
    "getDatatype=/sui.rpc.v2.MovePackageService/GetDatatype",
    "getFunction=/sui.rpc.v2.MovePackageService/GetFunction",
    "getPackage=/sui.rpc.v2.MovePackageService/GetPackage",
    "listPackageVersions=/sui.rpc.v2.MovePackageService/ListPackageVersions",
    "lookupName=/sui.rpc.v2.NameService/LookupName",
    "reverseLookupName=/sui.rpc.v2.NameService/ReverseLookupName",
    "verifySignature=/sui.rpc.v2.SignatureVerificationService/VerifySignature",
    "getCoinInfo=/sui.rpc.v2.StateService/GetCoinInfo",
    "listBalances=/sui.rpc.v2.StateService/ListBalances",
    "listDynamicFields=/sui.rpc.v2.StateService/ListDynamicFields",
    "listOwnedObjects=/sui.rpc.v2.StateService/ListOwnedObjects",
    "executeTransaction=/sui.rpc.v2.TransactionExecutionService/ExecuteTransaction",
    "simulateTransaction=/sui.rpc.v2.TransactionExecutionService/SimulateTransaction",
  ],
  "tron-wallet": [
    "broadcastHex=/wallet/broadcasthex", "broadcastTransaction=/wallet/broadcasttransaction",
    "estimateEnergy=/wallet/estimateenergy", "getAccount=/wallet/getaccount", "getBlockByNum=/wallet/getblockbynum",
    "getNowBlock=/wallet/getnowblock", "getTransactionById=/wallet/gettransactionbyid",
    "getTransactionInfoById=/wallet/gettransactioninfobyid", "triggerConstantContract=/wallet/triggerconstantcontract",
  ],
  "tron-wallet-solidity": [
    "getAccount=/walletsolidity/getaccount", "getBlockByNum=/walletsolidity/getblockbynum",
    "getNowBlock=/walletsolidity/getnowblock", "getTransactionById=/walletsolidity/gettransactionbyid",
    "getTransactionInfoById=/walletsolidity/gettransactioninfobyid",
  ],
});

export const APPROVED_COMPOSITES = Object.freeze({
  "documented-arbitrum": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace", "evm-peer"],
  "documented-arc": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace", "evm-peer", "evm-txpool"],
  "documented-base": ["evm-core", "evm-account", "evm-extended", "evm-peer"],
  "documented-bitcoin": ["bitcoin-read12", "bitcoin-extended"],
  "documented-bsc": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace", "evm-peer", "evm-txpool"],
  "documented-hyperliquid": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace", "evm-hyperliquid", "evm-peer"],
  "documented-kaia": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace", "evm-kaia", "evm-peer", "evm-txpool"],
  "documented-monad": ["evm-core", "evm-account", "evm-debug-trace", "evm-txpool"],
  "documented-near": ["near-read3", "near-extended"],
  "documented-optimism": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace", "evm-peer"],
  "documented-polygon": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace", "evm-peer", "evm-txpool"],
  "documented-robinhood": ["evm-core", "evm-account", "evm-block-trace", "evm-debug-trace"],
  "documented-soneium": ["evm-core", "evm-account", "evm-debug-trace", "evm-peer"],
  "documented-sui": ["sui-unary3", "sui-rpc-v2"],
  "documented-tron": ["evm-core", "evm-peer"],
});

// What two clients of a legacy reference offer beyond the methods of their verifier.
export const APPROVED_EXTRA_SETS = Object.freeze({
  "client-ethereum-rpc": ["evm-block-trace", "evm-debug-bundle", "evm-debug-node", "evm-debug-trace", "evm-trace"],
  "client-avalanche-rpc": ["avalanche-asset", "evm-debug-bundle", "evm-debug-trace"],
});

const byWireName = (left, right) => (left < right ? -1 : left > right ? 1 : 0);


export function snakeName(wireOperation) {
  return wireOperation.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
}

export function goName(wireOperation) {
  const separator = wireOperation.indexOf("_");
  const parts = separator < 0 ? [wireOperation] : [wireOperation.slice(0, separator), wireOperation.slice(separator + 1)];
  const pascal = parts.map((part) => part[0].toUpperCase() + part.slice(1)).join("");
  return pascal.replace(/Id(?=[A-Z]|$)/gu, "ID");
}

export function publicNames(operation) {
  const snake = snakeName(operation);
  return { typescript: operation, rust: snake, python: snake, go: goName(operation), ruby: snake };
}

const approvedEntry = (method) => (method?.publicOperation === undefined ? method?.wireOperation : `${method.publicOperation}=${method.wireOperation}`);

export function validateCatalogSet(entry, { fail, exactKeys }) {
  const label = entry.methodSetId;
  exactKeys(entry, ["methodSetId", "kind", "methods"], `methodSets.${label}`);
  const approved = APPROVED_CATALOGS[label];
  if (approved === undefined) fail(`${label} is not an approved method catalog`);
  if (!Array.isArray(entry.methods)) fail(`${label}.methods must be an array`);
  if (JSON.stringify(entry.methods.map(approvedEntry)) !== JSON.stringify(approved)) fail(`${label} wire methods differ from the approved catalog`);
  for (const method of entry.methods) {
    const name = `${label}.${method.publicOperation ?? method.wireOperation}`;
    exactKeys(method, CATALOG_METHOD_KEYS, name, CATALOG_METHOD_OPTIONAL_KEYS);
    const encoding = method.encoding ?? "positional";
    if (!PARAMETER_ENCODINGS.includes(encoding)) fail(`${name}.encoding is unsupported`);
    if (PATH_ENCODINGS.includes(encoding) !== method.wireOperation.startsWith("/")) fail(`${name} must post to a path exactly when its wire name is one`);
    if (method.fixedParameters !== undefined && (encoding !== "named" || Object.values(method.fixedParameters).some((value) => typeof value !== "string"))) fail(`${name}.fixedParameters must be strings of a named call`);
    if (!METHOD_EFFECTS.includes(method.effect)) fail(`${name}.effect is unsupported`);
    if (!RESULT_TYPES.includes(method.result)) fail(`${name}.result is unsupported`);
    if ((encoding === "grpc-web") !== (method.result === "message")) fail(`${name} must return a message exactly when it posts one`);
    if (method.parameters === UNDOCUMENTED_PARAMETERS) continue;
    if (!Array.isArray(method.parameters)) fail(`${name}.parameters must be a list or "${UNDOCUMENTED_PARAMETERS}"`);
    let optionalSeen = false;
    const names = new Set();
    for (const parameter of method.parameters) {
      exactKeys(parameter, CATALOG_PARAMETER_KEYS.slice(0, 2), `${name}.parameters`, CATALOG_PARAMETER_KEYS.slice(2));
      if (typeof parameter.name !== "string" || !/^[a-z][A-Za-z0-9]*$/u.test(parameter.name) || names.has(parameter.name)) fail(`${name} parameter names must be unique lower camel case`);
      names.add(parameter.name);
      if (!PARAMETER_TYPES.includes(parameter.type)) fail(`${name}.${parameter.name} type is unsupported`);
      if (parameter.wireName !== undefined && (encoding === "positional" || !/^[a-z_]+$/u.test(parameter.wireName))) fail(`${name}.${parameter.name}.wireName is only for a named parameter`);
      if (parameter.optional !== undefined && parameter.optional !== true) fail(`${name}.${parameter.name}.optional may only be true`);
      if (optionalSeen && parameter.optional !== true) fail(`${name} has a required parameter after an optional one`);
      optionalSeen ||= parameter.optional === true;
    }
  }
}

export function validateCompositeSet(entry, { fail, exactKeys }) {
  const label = entry.methodSetId;
  exactKeys(entry, ["methodSetId", "kind", "memberMethodSetIds"], `methodSets.${label}`);
  const approved = APPROVED_COMPOSITES[label];
  if (approved === undefined) fail(`${label} is not an approved method composite`);
  if (JSON.stringify(entry.memberMethodSetIds) !== JSON.stringify(approved)) fail(`${label} members differ from the approved composite`);
}

// Every method one client offers, in one shape and in wire-name order. Legacy
// references live outside the contract and resolve to null.
const PARAMETER_SHAPES = Object.freeze({ positional: "positional", named: "fixed-named", "http-path": "fixed-named", "grpc-web": "fixed-named" });
const REQUEST_ENCODINGS = Object.freeze({ "http-path": "http-json-post", "grpc-web": "grpc-web-unary" });

function resolveCatalogMethod(member, method) {
  const publicOperation = method.publicOperation ?? method.wireOperation;
  const encoding = method.encoding ?? "positional";
  const empty = Array.isArray(method.parameters) && method.parameters.length === 0 && method.fixedParameters === undefined;
  return {
    ...method,
    methodSetId: member.methodSetId,
    publicOperation,
    encoding,
    requestEncoding: REQUEST_ENCODINGS[encoding] ?? "json-rpc",
    parameterShape: empty ? "none" : PARAMETER_SHAPES[encoding],
    publicNames: publicNames(publicOperation),
  };
}

export function resolveMethodSet(contract, methodSetId) {
  const byId = new Map(contract.methodSets.map((entry) => [entry.methodSetId, entry]));
  const entry = byId.get(methodSetId);
  if (entry === undefined || entry.kind === "legacy-reference") return null;
  if (entry.kind === "expanded") return entry.capabilities;
  const members = entry.kind === "catalog" ? [entry] : entry.memberMethodSetIds.map((id) => byId.get(id));
  return members
    .flatMap((member) => (member.kind === "expanded" ? member.capabilities : member.methods.map((method) => resolveCatalogMethod(member, method))))
    .sort((left, right) => byWireName(left.wireOperation, right.wireOperation) || byWireName(left.publicOperation, right.publicOperation));
}

// Several public methods can share one wire name ("query"), so the public name
// decides between them.
export function findMethod(methods, { wireOperation, publicOperation }) {
  const matches = methods.filter((method) => method.wireOperation === wireOperation);
  return matches.find((method) => [method.publicOperation, ...Object.values(method.publicNames ?? {})].includes(publicOperation)) ?? matches[0];
}
