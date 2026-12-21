import { UNDOCUMENTED_PARAMETERS } from "../rpc-method-catalog.mjs";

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

function parameterTuple(parameters) {
  if (parameters === UNDOCUMENTED_PARAMETERS) return "readonly unknown[]";
  return `readonly [${parameters.map(({ name, type, optional }) => `${name}${optional ? "?" : ""}: ${PARAMETERS[type]}`).join(", ")}]`;
}

export function renderTypescript({ notice, clients, methods }) {
  return [
    `/* ${notice} */`,
    "import type {",
    "  EthereumAddress,",
    "  EthereumBlockTag,",
    "  EthereumObject,",
    "  Hex,",
    "} from '../rpc/ethereum'",
    "import type { JsonValue, RpcMethodSpec } from '../rpc/types'",
    "",
    "/** Every method the documented EVM chains offer, with its parameters and result. */",
    "export interface DocumentedRpcSchema {",
    ...methods.flatMap((method) => [
      `  readonly ${method.wireOperation}: RpcMethodSpec<`,
      `    ${parameterTuple(method.parameters)},`,
      `    ${RESULTS[method.result]}`,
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
    "",
  ].join("\n");
}
