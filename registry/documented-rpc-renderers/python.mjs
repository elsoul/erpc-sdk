import { UNDOCUMENTED_PARAMETERS, snakeName } from "../rpc-method-catalog.mjs";

const LINE_LENGTH = 100;

const PARAMETERS = Object.freeze({
  address: "str",
  hash: "str",
  hex: "str",
  block: "str",
  "block-or-number": "str | int",
  object: "Mapping[str, Any]",
  boolean: "bool",
  number: "float",
  "hex-list": "Sequence[str]",
  "number-list": "Sequence[float]",
  "object-list": "Sequence[Mapping[str, Any]]",
  string: "str",
  integer: "int",
  "string-list": "Sequence[str]",
  "trace-calls": "Sequence[tuple[Mapping[str, Any], Sequence[str]]]",
});

// Each result kind with its Python type and the decoder that checks it.
const RESULTS = Object.freeze({
  hex: ["str", "string_result"],
  "nullable-hex": ["str | None", "nullable_string_result"],
  string: ["str", "string_result"],
  boolean: ["bool", "boolean_result"],
  "address-list": ["list[str]", "string_list_result"],
  json: ["JsonValue", "json_result"],
  "nullable-json": ["JsonValue", "json_result"],
});

// The services: parameter types that differ from the EVM ones, and per chain the
// base class with its pending request and the decoders of its own number types.
const SERVICE_PARAMETERS = Object.freeze({
  string: "str",
  boolean: "bool",
  integer: "int",
  "string-list": "Sequence[str]",
  "string-or-integer": "str | int",
  "string-or-number": "str | float | Decimal",
  body: "Mapping[str, Any]",
  "near-access-keys": "Sequence[NearAccessKeyReference]",
  "near-block": "NearBlockReference",
  "near-block-id": "NearBlockId",
  "near-chunk": "NearChunkReference",
  "near-epoch": "NearEpochReference",
  "near-transaction": "NearTransactionReference",
  "near-wait-until": "NearWaitUntil | str",
});

const SERVICES = Object.freeze({
  bitcoin: {
    base: "BitcoinServiceMethods",
    pending: "BitcoinPendingRequest",
    results: { json: ["BitcoinJsonValue", "as_bitcoin_json"], integer: ["int", "as_bitcoin_block_count"] },
  },
  near: {
    base: "NearServiceMethods",
    pending: "NearPendingRequest",
    results: { json: ["NearJsonValue", "as_near_json"] },
  },
  tron: {
    base: "TronHttpMethods",
    pending: "TronPendingRequest",
    results: { json: ["TronJsonValue", "as_tron_json"] },
  },
});

const capitalized = (word) => word[0].toUpperCase() + word.slice(1);
const mixinName = (methodSetId) => `${methodSetId.split("-").map(capitalized).join("")}Methods`;

// One line when it fits, otherwise one item per line with a trailing comma.
function bracketed(indent, head, items, tail) {
  const line = `${indent}${head}(${items.join(", ")})${tail}`;
  if (line.length <= LINE_LENGTH) return [line];
  return [`${indent}${head}(`, ...items.map((item) => `${indent}    ${item},`), `${indent})${tail}`];
}

function renderMethod({ wireOperation, publicNames, parameters, result }) {
  const [resultType, decoder] = RESULTS[result];
  const documented = parameters !== UNDOCUMENTED_PARAMETERS;
  const entries = documented ? parameters : [];
  const signature = documented
    ? entries.map(({ name, type, optional }) => `${snakeName(name)}: ${PARAMETERS[type]}${optional ? " | None = None" : ""}`)
    : ["*params: JsonValue"];
  const values = documented ? entries.map(({ name }) => snakeName(name)) : ["*params"];
  const optionalCount = entries.filter(({ optional }) => optional).length;
  return [
    "",
    ...bracketed("    ", `def ${publicNames.python}`, ["self", ...signature], ` -> PendingRpcRequest[${resultType}]:`),
    ...bracketed("        ", "return self._call", [
      `"${wireOperation}"`,
      decoder,
      `[${values.join(", ")}]`,
      ...(optionalCount > 0 ? [`optional=${optionalCount}`] : []),
    ], ""),
  ];
}

function renderArguments(parameters) {
  const entries = parameters.map(({ name, type, wireName }) =>
    `("${wireName ?? snakeName(name)}", "${type}", ${snakeName(name)})`);
  const line = `            [${entries.join(", ")}],`;
  if (line.length <= LINE_LENGTH) return [line];
  return ["            [", ...entries.map((entry) => `                ${entry},`), "            ],"];
}

function renderServiceMethod(service, { wireOperation, publicNames, encoding, parameters, fixedParameters, result }) {
  const [resultType, decoder] = service.results[result] ?? RESULTS[result];
  const signature = parameters.map(({ name, type, optional }) =>
    `${snakeName(name)}: ${SERVICE_PARAMETERS[type]}${optional ? " | None = None" : ""}`);
  const fixed = Object.entries(fixedParameters ?? {}).map(([name, value]) => `"${name}": "${value}"`);
  const head = ["", ...bracketed("    ", `def ${publicNames.python}`, ["self", ...signature], ` -> ${service.pending}[${resultType}]:`)];
  if (parameters.length === 0) return [...head, `        return self._call("${wireOperation}", ${decoder})`];
  return [
    ...head,
    "        return self._call(",
    `            "${wireOperation}",`,
    `            ${decoder},`,
    ...renderArguments(parameters),
    ...(encoding === "named" ? ["            named=True,"] : []),
    ...(fixed.length > 0 ? [`            fixed={${fixed.join(", ")}},`] : []),
    "        )",
  ];
}

function renderService({ stem, methodSetId, batchLimit, methods }) {
  const service = SERVICES[stem];
  return [
    "",
    "",
    ...(batchLimit === null ? [] : [`${stem.toUpperCase()}_BATCH_LIMIT = ${batchLimit}`, "", ""]),
    `class ${mixinName(methodSetId)}(${service.base}):`,
    "    __slots__ = ()",
    ...methods.flatMap((method) => renderServiceMethod(service, method)),
  ];
}

// The checked results of `request`, which knows a method only by its wire name.
function renderResults(methods) {
  const checked = methods.filter(({ result }) => RESULTS[result][1] !== "json_result");
  return [
    "",
    "_RESULTS: dict[str, Callable[[JsonValue], object]] = {",
    ...checked.map(({ wireOperation, result }) => `    "${wireOperation}": ${RESULTS[result][1]},`),
    "}",
  ];
}

export function renderPython({ notice, catalogs, clients, extras, methods, services }) {
  const decoders = [...new Set(Object.values(RESULTS).map(([, decoder]) => decoder))];
  return [
    `"""${notice}"""`,
    "",
    "from __future__ import annotations",
    "",
    "from collections.abc import Callable, Mapping, Sequence",
    "from decimal import Decimal",
    "from typing import Any",
    "",
    "from ._documented_rpc import (",
    ...["DocumentedRpcClient", ...decoders.sort()].map((name) => `    ${name},`),
    ")",
    "from .bitcoin_codec import BitcoinJsonValue, as_bitcoin_block_count, as_bitcoin_json",
    "from .bitcoin_transport import BitcoinPendingRequest, BitcoinServiceMethods",
    "from .near_references import (",
    "    NearAccessKeyReference,",
    "    NearBlockId,",
    "    NearBlockReference,",
    "    NearChunkReference,",
    "    NearEpochReference,",
    "    NearTransactionReference,",
    "    NearWaitUntil,",
    ")",
    "from .near_transport import NearJsonValue, NearPendingRequest, NearServiceMethods, as_near_json",
    "from .rpc import PendingRpcRequest",
    "from .tron_transport import TronHttpMethods, TronJsonValue, TronPendingRequest, as_tron_json",
    "from .types import JsonValue",
    ...renderResults(methods),
    ...catalogs.flatMap((catalog) => [
      "",
      "",
      `class ${mixinName(catalog.methodSetId)}(DocumentedRpcClient):`,
      "    __slots__ = ()",
      ...catalog.methods.flatMap(renderMethod),
    ]),
    ...clients.flatMap((client) => {
      const constant = client.stem.toUpperCase();
      const name = capitalized(client.stem);
      return [
        "",
        "",
        `${constant}_BATCH_LIMIT = ${client.batchLimit}`,
        `${constant}_RPC_METHODS: tuple[str, ...] = (`,
        ...client.methods.map((method) => `    "${method.wireOperation}",`),
        ")",
        "",
        "",
        ...bracketed("", `class ${name}RpcClient`, client.memberMethodSetIds.map(mixinName), ":"),
        `    """Every documented ${name} method, plus \`\`request\`\`, \`\`raw\`\`, and \`\`batch\`\`."""`,
        "",
        "    __slots__ = ()",
        `    _catalog = ${constant}_RPC_METHODS`,
        "    _results = _RESULTS",
      ];
    }),
    ...extras.flatMap(({ stem, memberMethodSetIds, methods: offered }) => [
      "",
      "",
      `${stem.toUpperCase()}_EXTRA_RPC_METHODS: tuple[str, ...] = (`,
      ...offered.map((method) => `    "${method.wireOperation}",`),
      ")",
      "",
      "",
      ...bracketed("", `class ${capitalized(stem)}ExtraMethods`, memberMethodSetIds.map(mixinName), ":"),
      `    """What \`\`client.${stem}.rpc\`\` offers besides \`\`ETHEREUM_RPC_METHODS\`\`."""`,
      "",
      "    __slots__ = ()",
    ]),
    ...services.flatMap(renderService),
    "",
  ].join("\n");
}
