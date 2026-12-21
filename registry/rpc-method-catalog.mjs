// The method catalogs of the documented JSON-RPC clients. A catalog lists each
// wire method once with its parameters and result; a composite names the
// catalogs one client offers. Names per language are derived here, so the five
// packages cannot spell the same method differently.

export const CATALOG_METHOD_KEYS = Object.freeze(["wireOperation", "effect", "parameters", "result"]);
export const CATALOG_PARAMETER_KEYS = Object.freeze(["name", "type", "optional"]);

// "broadcast" hands an already signed transaction to the network, "node-state"
// changes state kept by the node (filters, submitted work) and "node-signing"
// asks the node to sign with an account the node itself holds.
export const METHOD_EFFECTS = Object.freeze(["read", "broadcast", "node-state", "node-signing"]);

export const PARAMETER_TYPES = Object.freeze([
  "address", "hash", "hex", "block", "block-or-number", "object", "boolean", "number", "hex-list", "number-list", "object-list",
]);

export const RESULT_TYPES = Object.freeze(["hex", "nullable-hex", "string", "boolean", "address-list", "json", "nullable-json"]);

// The chain publishes no parameter list for these methods, so the catalog does
// not invent one.
export const UNDOCUMENTED_PARAMETERS = "undocumented";

export const APPROVED_CATALOGS = Object.freeze({
  "evm-core": [
    "eth_blockNumber", "eth_call", "eth_chainId", "eth_estimateGas", "eth_feeHistory", "eth_gasPrice", "eth_getBalance",
    "eth_getBlockByHash", "eth_getBlockByNumber", "eth_getBlockReceipts", "eth_getBlockTransactionCountByHash",
    "eth_getBlockTransactionCountByNumber", "eth_getCode", "eth_getLogs", "eth_getProof", "eth_getStorageAt",
    "eth_getTransactionByBlockHashAndIndex", "eth_getTransactionByBlockNumberAndIndex", "eth_getTransactionByHash",
    "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_maxPriorityFeePerGas", "eth_sendRawTransaction",
    "eth_syncing", "net_version", "web3_clientVersion", "web3_sha3",
  ],
  "evm-block-trace": ["trace_block", "trace_transaction"],
  "evm-debug-trace": ["debug_traceBlockByHash", "debug_traceBlockByNumber", "debug_traceCall", "debug_traceTransaction"],
  "evm-extended": [
    "eth_accounts", "eth_baseFee", "eth_blobBaseFee", "eth_callMany", "eth_capabilities", "eth_createAccessList",
    "eth_getAccount", "eth_getFilterChanges", "eth_getFilterLogs", "eth_getRawTransactionByHash",
    "eth_getTransactionBySenderAndNonce", "eth_getUncleCountByBlockHash", "eth_getUncleCountByBlockNumber",
    "eth_newBlockFilter", "eth_newFilter", "eth_newPendingTransactionFilter", "eth_signTransaction", "eth_simulateV1",
    "eth_submitWork", "eth_uninstallFilter", "txpool_contentFrom",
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
  "evm-txpool": ["txpool_content", "txpool_inspect", "txpool_status"],
});

export const APPROVED_COMPOSITES = Object.freeze({
  "documented-arbitrum": ["evm-core", "evm-block-trace", "evm-debug-trace", "evm-peer"],
  "documented-arc": ["evm-core", "evm-block-trace", "evm-debug-trace", "evm-peer", "evm-txpool"],
  "documented-base": ["evm-core", "evm-extended", "evm-peer", "evm-txpool"],
  "documented-bsc": ["evm-core", "evm-block-trace", "evm-debug-trace", "evm-peer", "evm-txpool"],
  "documented-hyperliquid": ["evm-core", "evm-block-trace", "evm-debug-trace", "evm-hyperliquid", "evm-peer"],
  "documented-kaia": ["evm-core", "evm-block-trace", "evm-debug-trace", "evm-kaia", "evm-peer", "evm-txpool"],
  "documented-monad": ["evm-core", "evm-debug-trace", "evm-txpool"],
  "documented-optimism": ["evm-core", "evm-block-trace", "evm-debug-trace", "evm-peer"],
  "documented-polygon": ["evm-core", "evm-block-trace", "evm-debug-trace", "evm-peer", "evm-txpool"],
  "documented-robinhood": ["evm-core", "evm-block-trace", "evm-debug-trace"],
  "documented-soneium": ["evm-core", "evm-debug-trace", "evm-peer"],
});

const byWireName = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function splitWireName(wireOperation) {
  const separator = wireOperation.indexOf("_");
  return [wireOperation.slice(0, separator), wireOperation.slice(separator + 1)];
}

export function snakeName(wireOperation) {
  return wireOperation.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
}

export function goName(wireOperation) {
  const pascal = splitWireName(wireOperation).map((part) => part[0].toUpperCase() + part.slice(1)).join("");
  return pascal.replace(/Id(?=[A-Z]|$)/gu, "ID");
}

export function publicNames(wireOperation) {
  const snake = snakeName(wireOperation);
  return { typescript: wireOperation, rust: snake, python: snake, go: goName(wireOperation), ruby: snake };
}

export function validateCatalogSet(entry, { fail, exactKeys }) {
  const label = entry.methodSetId;
  exactKeys(entry, ["methodSetId", "kind", "methods"], `methodSets.${label}`);
  const approved = APPROVED_CATALOGS[label];
  if (approved === undefined) fail(`${label} is not an approved method catalog`);
  if (!Array.isArray(entry.methods)) fail(`${label}.methods must be an array`);
  if (JSON.stringify(entry.methods.map((method) => method?.wireOperation)) !== JSON.stringify(approved)) fail(`${label} wire methods differ from the approved catalog`);
  for (const method of entry.methods) {
    const name = `${label}.${method.wireOperation}`;
    exactKeys(method, CATALOG_METHOD_KEYS, name);
    if (!METHOD_EFFECTS.includes(method.effect)) fail(`${name}.effect is unsupported`);
    if (!RESULT_TYPES.includes(method.result)) fail(`${name}.result is unsupported`);
    if (method.parameters === UNDOCUMENTED_PARAMETERS) continue;
    if (!Array.isArray(method.parameters)) fail(`${name}.parameters must be a list or "${UNDOCUMENTED_PARAMETERS}"`);
    let optionalSeen = false;
    const names = new Set();
    for (const parameter of method.parameters) {
      exactKeys(parameter, CATALOG_PARAMETER_KEYS.slice(0, 2), `${name}.parameters`, CATALOG_PARAMETER_KEYS.slice(2));
      if (typeof parameter.name !== "string" || !/^[a-z][A-Za-z0-9]*$/u.test(parameter.name) || names.has(parameter.name)) fail(`${name} parameter names must be unique lower camel case`);
      names.add(parameter.name);
      if (!PARAMETER_TYPES.includes(parameter.type)) fail(`${name}.${parameter.name} type is unsupported`);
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
export function resolveMethodSet(contract, methodSetId) {
  const byId = new Map(contract.methodSets.map((entry) => [entry.methodSetId, entry]));
  const entry = byId.get(methodSetId);
  if (entry === undefined || entry.kind === "legacy-reference") return null;
  if (entry.kind === "expanded") return entry.capabilities;
  const members = entry.kind === "catalog" ? [entry] : entry.memberMethodSetIds.map((id) => byId.get(id));
  return members
    .flatMap((member) => member.methods.map((method) => ({
      ...method,
      methodSetId: member.methodSetId,
      publicOperation: method.wireOperation,
      requestEncoding: "json-rpc",
      parameterShape: Array.isArray(method.parameters) && method.parameters.length === 0 ? "none" : "positional",
      publicNames: publicNames(method.wireOperation),
    })))
    .sort((left, right) => byWireName(left.wireOperation, right.wireOperation));
}
