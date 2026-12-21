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

export function renderPython({ notice, catalogs, clients }) {
  const decoders = [...new Set(Object.values(RESULTS).map(([, decoder]) => decoder))];
  return [
    `"""${notice}"""`,
    "",
    "from __future__ import annotations",
    "",
    "from collections.abc import Mapping, Sequence",
    "from typing import Any",
    "",
    "from ._documented_rpc import (",
    ...["DocumentedRpcClient", ...decoders.sort()].map((name) => `    ${name},`),
    ")",
    "from .rpc import PendingRpcRequest",
    "from .types import JsonValue",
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
        `    _wire_methods = ${constant}_RPC_METHODS`,
      ];
    }),
    "",
  ].join("\n");
}
