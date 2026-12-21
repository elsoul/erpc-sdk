import { UNDOCUMENTED_PARAMETERS } from "../rpc-method-catalog.mjs";

const PARAMETERS = Object.freeze({
  address: "string",
  hash: "string",
  hex: "string",
  block: "string",
  "block-or-number": "any",
  object: "any",
  boolean: "bool",
  number: "uint64",
  "hex-list": "[]string",
  "number-list": "[]float64",
  "object-list": "any",
});

const RESULTS = Object.freeze({
  hex: ["string", "requestValue[string]"],
  "nullable-hex": ["*string", "requestNullable[string]"],
  string: ["string", "requestValue[string]"],
  boolean: ["bool", "requestValue[bool]"],
  "address-list": ["[]string", "requestStrings"],
  json: ["json.RawMessage", "requestJSON"],
  "nullable-json": ["json.RawMessage", "requestJSON"],
});

// Released with only variadic parameters; a stricter signature would break callers.
const VARIADIC_METHODS = Object.freeze(["eth_call", "eth_getBalance"]);

const pascal = (value) => value.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
const catalogType = (methodSetId) => `evm${pascal(methodSetId.replace(/^evm-/u, ""))}RPC`;
const clientType = (stem) => `${pascal(stem)}RPCClient`;
const argumentName = (name) => name.replace(/Id$/u, "ID");

function documentation({ wireOperation, effect, result, publicNames }, required, optional, variadic) {
  const lines = [`${publicNames.go} calls ${wireOperation}.`];
  if (effect === "broadcast") lines.push("It is sent exactly once; the SDK never retries it.");
  if (effect === "node-signing") lines.push("The node signs with an account it holds; the SDK never handles a key.");
  if (variadic) lines.push(`Parameters, in order: ${[...required, ...optional].map(({ name }) => argumentName(name)).join(", ")}.`);
  else if (optional.length > 0) lines.push(`Options, in order: ${optional.map(({ name }) => argumentName(name)).join(", ")}.`);
  if (optional.length > 1) lines.push("Pass nil to skip one before a later one.");
  if (!variadic) lines.push(...required.filter(({ type }) => type === "block-or-number").map(({ name }) => `The ${argumentName(name)} is a string or a number.`));
  if (result === "nullable-hex") lines.push("The result is nil when the node returns null.");
  return lines.map((line) => `// ${line}`);
}

function method(type, entry) {
  const documented = entry.parameters !== UNDOCUMENTED_PARAMETERS;
  const parameters = documented ? entry.parameters : [];
  const required = parameters.filter(({ optional }) => optional !== true);
  const optional = parameters.filter((parameter) => parameter.optional === true);
  const variadic = !documented || VARIADIC_METHODS.includes(entry.wireOperation);
  const [result, request] = RESULTS[entry.result];

  const signature = ["ctx context.Context"];
  let sent = "[]any{}";
  if (variadic) {
    signature.push("params ...any");
    sent = "positional(params)";
  } else {
    const names = required.map(({ name, type: kind }) => {
      signature.push(`${argumentName(name)} ${PARAMETERS[kind]}`);
      return PARAMETERS[kind].startsWith("[]") ? `listOrEmpty(${argumentName(name)})` : argumentName(name);
    });
    sent = `[]any{${names.join(", ")}}`;
    if (optional.length > 0) {
      signature.push("options ...any");
      sent = required.length > 0 ? `append(${sent}, options...)` : "positional(options)";
    }
  }
  return [
    "",
    ...documentation(entry, required, optional, documented && variadic),
    `func (c ${type}) ${entry.publicNames.go}(${signature.join(", ")}) (${result}, error) {`,
    `\treturn ${request}(ctx, c.namespace, "${entry.wireOperation}", ${sent})`,
    "}",
  ];
}

export function renderGo({ notice, catalogs, clients }) {
  return [
    `// ${notice}`,
    "",
    "package erpc",
    "",
    "import (",
    '\t"context"',
    '\t"encoding/json"',
    ")",
    ...catalogs.flatMap(({ methodSetId, methods }) => {
      const type = catalogType(methodSetId);
      return [
        "",
        `// ${type} is the ${methodSetId} part of a chain's RPC client.`,
        `type ${type} struct{ namespace *RPCNamespace }`,
        ...methods.flatMap((entry) => method(type, entry)),
      ];
    }),
    ...clients.flatMap(({ stem, batchLimit, memberMethodSetIds }) => {
      const type = clientType(stem);
      const members = memberMethodSetIds.map(catalogType);
      return [
        "",
        `// ${type} offers every documented ${pascal(stem)} JSON-RPC method, plus`,
        `// Request, Raw and Batch. One batch holds at most ${batchLimit} calls.`,
        `type ${type} struct {`,
        "\t*RPCNamespace",
        ...members.map((member) => `\t${member}`),
        "}",
        "",
        `func new${type}(transport *c1HTTPTransport) *${type} {`,
        `\tnamespace := newDocumentedNamespace(transport, ${batchLimit})`,
        `\treturn &${type}{`,
        "\t\tnamespace,",
        ...members.map((member) => `\t\t${member}{namespace},`),
        "\t}",
        "}",
      ];
    }),
    "",
  ].join("\n");
}
