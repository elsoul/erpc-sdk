import { UNDOCUMENTED_PARAMETERS, snakeName } from "../rpc-method-catalog.mjs";

const PARAMETERS = Object.freeze({
  address: "EthereumAddress",
  hash: "Hex",
  hex: "Hex",
  block: "EthereumBlockTag",
  "block-or-number": "EthereumBlockTag | number",
  object: "EthereumObject",
  boolean: "boolean",
  number: "number",
  "hex-list": "readonly Hex[]",
  "number-list": "readonly number[]",
  "object-list": "readonly EthereumObject[]",
  string: "string",
  integer: "number",
  "string-list": "readonly string[]",
  "trace-calls": "readonly (readonly [transaction: EthereumObject, traceTypes: readonly string[]])[]",
});

const RESULTS = Object.freeze({
  hex: "Hex",
  "nullable-hex": "Hex | null",
  string: "string",
  boolean: "boolean",
  "address-list": "readonly EthereumAddress[]",
  json: "JsonValue",
  "nullable-json": "JsonValue | null",
});

// What these methods return, from the Ethereum JSON-RPC specification. The other
// `json` results depend on the node or on a tracer the caller names.
const TYPED_RESULTS = Object.freeze({
  eth_createAccessList: "EthereumAccessListResult",
  eth_feeHistory: "EthereumFeeHistory",
  eth_getBlockByHash: "EthereumBlock | null",
  eth_getBlockByNumber: "EthereumBlock | null",
  eth_getBlockReceipts: "readonly EthereumReceipt[] | null",
  eth_getFilterChanges: "readonly EthereumLog[] | readonly Hex[]",
  eth_getFilterLogs: "readonly EthereumLog[]",
  eth_getLogs: "readonly EthereumLog[]",
  eth_getProof: "EthereumProof",
  eth_getTransactionByBlockHashAndIndex: "EthereumTransaction | null",
  eth_getTransactionByBlockNumberAndIndex: "EthereumTransaction | null",
  eth_getTransactionByHash: "EthereumTransaction | null",
  eth_getTransactionBySenderAndNonce: "EthereumTransaction | null",
  eth_getTransactionReceipt: "EthereumReceipt | null",
  eth_syncing: "boolean | EthereumSyncStatus",
  trace_block: "readonly EthereumTrace[] | null",
  trace_filter: "readonly EthereumTrace[]",
  trace_get: "EthereumTrace | null",
  trace_transaction: "readonly EthereumTrace[] | null",
  txpool_content: "EthereumTxpoolContent",
  txpool_inspect: "EthereumTxpoolSummary",
  txpool_status: "EthereumTxpoolStatus",
});

// The parameter types of the services, whose integers may pass 2^53 except on
// Bitcoin, and the JSON type each one returns.
const SERVICE_PARAMETERS = Object.freeze({
  string: "string",
  boolean: "boolean",
  "string-list": "readonly string[]",
  "string-or-integer": "string | number",
  "string-or-number": "string | number",
  body: "TronRequestBody",
  "near-access-keys": "readonly NearAccessKeyReference[]",
  "near-block": "NearBlockReference",
  "near-block-id": "NearBlockId",
  "near-chunk": "NearChunkReference",
  "near-epoch": "NearEpochReference",
  "near-transaction": "NearTransactionReference",
  "near-wait-until": "NearWaitUntil",
});
const SERVICE_INTEGERS = Object.freeze({ bitcoin: "number", near: "number | bigint", tron: "number | bigint" });
const SERVICE_JSON = Object.freeze({ bitcoin: "BitcoinJsonValue", near: "NearJsonValue", tron: "TronJsonValue" });
const SERVICE_RESULTS = Object.freeze({ string: "string", boolean: "boolean", integer: "bigint", "address-list": "readonly string[]" });

const pascal = (value) => value.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
const constant = (value) => value.replaceAll("-", "_").toUpperCase();

function serviceMethod(stem, { publicOperation, wireOperation, effect, parameters, result }) {
  const signature = parameters.map(({ name, type, optional }) => `${name}${optional ? "?" : ""}: ${type === "integer" ? SERVICE_INTEGERS[stem] : SERVICE_PARAMETERS[type]}`);
  return [
    `  /** Calls ${wireOperation}.${effect === "broadcast" ? " The transaction is already signed and is sent exactly once." : ""} */`,
    `  ${publicOperation}(`,
    ...signature.map((entry) => `    ${entry},`),
    `  ): PendingRpcRequest<${SERVICE_RESULTS[result] ?? SERVICE_JSON[stem]}>`,
  ];
}

function serviceCall({ publicOperation, wireOperation, encoding, fixedParameters, parameters, result }) {
  const quoted = (value) => `'${value}'`;
  return [
    `  ${publicOperation}: {`,
    `    wire: '${wireOperation}',`,
    ...(encoding === "positional" ? [] : ["    named: true,"]),
    ...(fixedParameters === undefined ? [] : [`    fixed: { ${Object.entries(fixedParameters).map(([name, value]) => `${name}: ${quoted(value)}`).join(", ")} },`]),
    `    parameters: [${parameters.map(({ name, type, wireName }) => `[${quoted(wireName ?? snakeName(name))}, ${quoted(type)}]`).join(", ")}],`,
    `    result: '${result}',`,
    "  },",
  ];
}

function renderService({ stem, methodSetId, batchLimit, wireOperations, methods }) {
  return [
    "",
    `export interface ${pascal(methodSetId)}Methods {`,
    ...methods.flatMap((method) => serviceMethod(stem, method)),
    "}",
    "",
    `export const ${constant(methodSetId)}_CALLS = {`,
    ...methods.flatMap(serviceCall),
    `} as const satisfies ServiceCalls<${pascal(methodSetId)}Methods>`,
    ...(batchLimit === null ? [] : [
      "",
      `export const ${stem.toUpperCase()}_DOCUMENTED_METHODS = [`,
      ...wireOperations.map((method) => `  '${method}',`),
      "] as const",
      `export const ${stem.toUpperCase()}_BATCH_LIMIT = ${batchLimit}`,
    ]),
  ];
}

function parameterTuple(parameters) {
  if (parameters === UNDOCUMENTED_PARAMETERS) return "readonly unknown[]";
  return `readonly [${parameters.map(({ name, type, optional }) => `${name}${optional ? "?" : ""}: ${PARAMETERS[type]}`).join(", ")}]`;
}

export function renderTypescript({ notice, clients, extras, methods, services }) {
  return [
    `/* ${notice} */`,
    "import type {",
    "  EthereumAddress,",
    "  EthereumBlockTag,",
    "  EthereumObject,",
    "  Hex,",
    "} from '../rpc/ethereum'",
    "import type {",
    ...[...new Set(Object.values(TYPED_RESULTS).join(" ").match(/Ethereum\w+/gu))].sort().map((name) => `  ${name},`),
    "} from '../rpc/ethereum_results'",
    "import type { BitcoinJsonValue } from '../rpc/bitcoin_codec'",
    "import type { PendingRpcRequest } from '../rpc/client'",
    "import type {",
    "  NearAccessKeyReference,",
    "  NearBlockId,",
    "  NearBlockReference,",
    "  NearChunkReference,",
    "  NearEpochReference,",
    "  NearJsonValue,",
    "  NearTransactionReference,",
    "  NearWaitUntil,",
    "} from '../rpc/near'",
    "import type { ServiceCalls } from '../rpc/service'",
    "import type { TronJsonValue, TronRequestBody } from '../rpc/tron'",
    "import type { JsonValue, RpcMethodSpec } from '../rpc/types'",
    "",
    "/** Every method the documented EVM chains offer, with its parameters and result. */",
    "export interface DocumentedRpcSchema {",
    ...methods.flatMap((method) => [
      `  readonly ${method.wireOperation}: RpcMethodSpec<`,
      `    ${parameterTuple(method.parameters)},`,
      `    ${TYPED_RESULTS[method.wireOperation] ?? RESULTS[method.result]}`,
      "  >",
    ]),
    "}",
    "",
    "export type DocumentedResultKind =",
    ...Object.keys(RESULTS).map((kind) => `  | '${kind}'`),
    "",
    "/** The JSON type each method's result must have. */",
    "export const DOCUMENTED_RPC_RESULTS: Readonly<",
    "  Record<keyof DocumentedRpcSchema, DocumentedResultKind>",
    "> = {",
    ...methods.map((method) => `  ${method.wireOperation}: '${method.result}',`),
    "}",
    ...clients.flatMap((client) => {
      const name = client.stem.toUpperCase();
      return [
        "",
        `export const ${name}_DOCUMENTED_METHODS = [`,
        ...client.methods.map((method) => `  '${method.wireOperation}',`),
        "] as const satisfies readonly (keyof DocumentedRpcSchema)[]",
        `export const ${name}_BATCH_LIMIT = ${client.batchLimit}`,
      ];
    }),
    ...extras.flatMap(({ stem, methods: offered }) => [
      "",
      `/** What \`client.${stem}.rpc\` offers besides the methods of \`ETHEREUM_RPC_METHODS\`. */`,
      `export const ${stem.toUpperCase()}_EXTRA_RPC_METHODS = [`,
      ...offered.map((method) => `  '${method.wireOperation}',`),
      "] as const satisfies readonly (keyof DocumentedRpcSchema)[]",
    ]),
    ...services.flatMap(renderService),
    "",
  ].join("\n");
}
