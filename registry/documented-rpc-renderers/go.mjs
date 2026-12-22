import { snakeName, UNDOCUMENTED_PARAMETERS } from "../rpc-method-catalog.mjs";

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
  "trace-calls": "any",
  string: "string",
  integer: "uint64",
  "string-list": "[]string",
  "string-or-integer": "any",
  "string-or-number": "any",
  body: "any",
  "near-access-keys": "[]NearAccessKeyReference",
  "near-block": "NearBlockReference",
  "near-block-id": "NearBlockID",
  "near-chunk": "NearChunkReference",
  "near-epoch": "NearEpochReference",
  "near-transaction": "NearTransactionReference",
  "near-wait-until": "NearWaitUntil",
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

// Bitcoin and NEAR return decoded JSON whose numbers are json.Number.
const SERVICE_RESULTS = Object.freeze({
  ...RESULTS,
  json: ["any", "requestExact"],
  integer: ["uint64", "requestInteger"],
});

// Released with only variadic parameters; a stricter signature would break callers.
const VARIADIC_METHODS = Object.freeze(["eth_call", "eth_getBalance"]);

const EITHER_TYPES = Object.freeze(["block-or-number", "string-or-integer", "string-or-number"]);

const pascal = (value) => value.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
const catalogType = (methodSetId) => (methodSetId.startsWith("evm-") ? `evm${pascal(methodSetId.slice(4))}RPC` : `${methodSetId.split("-")[0]}${pascal(methodSetId.slice(methodSetId.indexOf("-") + 1))}RPC`);
const clientType = (stem) => `${pascal(stem)}RPCClient`;
const serviceType = ({ methodSetId, batchLimit }) => {
  const name = pascal(methodSetId);
  return `${name[0].toLowerCase()}${name.slice(1)}${batchLimit === null ? "HTTP" : "RPC"}`;
};
const argumentName = (name) => name.replace(/Id(s?)$/u, "ID$1");

function documentation({ wireOperation, effect, result, publicNames, fixedParameters = {} }, required, optional, variadic) {
  const kind = Object.entries(fixedParameters).map(([name, value]) => ` with ${name} ${value}`).join("");
  const lines = [`${publicNames.go} calls ${wireOperation}${kind}.`];
  if (effect === "broadcast") lines.push("It is sent exactly once; the SDK never retries it.");
  if (effect === "node-signing") lines.push("The node signs with an account it holds; the SDK never handles a key.");
  if (variadic) lines.push(`Parameters, in order: ${[...required, ...optional].map(({ name }) => argumentName(name)).join(", ")}.`);
  else if (optional.length > 0) lines.push(`Options, in order: ${optional.map(({ name }) => argumentName(name)).join(", ")}.`);
  if (optional.length > 1) lines.push("Pass nil to skip one before a later one.");
  if (!variadic) {
    lines.push(...required.filter(({ type }) => EITHER_TYPES.includes(type)).map(({ name }) => `The ${argumentName(name)} is a string or a number.`));
    lines.push(...required.filter(({ type }) => type === "body").map(({ name }) => `The ${argumentName(name)} is any value that encodes to one JSON object.`));
    lines.push(...optional.filter(({ type }) => type.startsWith("near-")).map(({ name, type }) => `The ${argumentName(name)} is a ${PARAMETERS[type]}.`));
  }
  if (result === "nullable-hex") lines.push("The result is nil when the node returns null.");
  return lines.map((line) => `// ${line}`);
}

function split(parameters) {
  return {
    required: parameters.filter(({ optional }) => optional !== true),
    optional: parameters.filter(({ optional }) => optional === true),
  };
}

const typedArguments = (required) => required.map(({ name, type }) => `${argumentName(name)} ${PARAMETERS[type]}`);

function positionalMethod(type, entry, results) {
  const documented = entry.parameters !== UNDOCUMENTED_PARAMETERS;
  const { required, optional } = split(documented ? entry.parameters : []);
  const variadic = !documented || VARIADIC_METHODS.includes(entry.wireOperation);
  const [result, request] = results[entry.result];

  const signature = ["ctx context.Context"];
  let sent = "[]any{}";
  if (variadic) {
    signature.push("params ...any");
    sent = "positional(params)";
  } else {
    signature.push(...typedArguments(required));
    const names = required.map(({ name, type: kind }) =>
      PARAMETERS[kind].startsWith("[]") ? `listOrEmpty(${argumentName(name)})` : argumentName(name));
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

// A method whose arguments are checked and named by serviceCall.
function checkedMethod(type, service, entry) {
  if (entry.result !== "json") throw new Error(`${entry.wireOperation}: unsupported result ${entry.result}`);
  const { required, optional } = split(entry.parameters);
  const signature = ["ctx context.Context", ...typedArguments(required), ...(optional.length > 0 ? ["options ...any"] : [])];
  const given = `[]any{${required.map(({ name }) => argumentName(name)).join(", ")}}`;
  const sent = optional.length === 0 ? given : required.length > 0 ? `append(${given}, options...)` : "options";
  const send = service.batchLimit === null
    ? ["postTo", `c.http, "${entry.wireOperation}"`]
    : [entry.encoding === "named" ? "requestNamed" : "requestPositional", `c.namespace, "${entry.wireOperation}"`];
  const fixed = Object.entries(entry.fixedParameters ?? {});
  return [
    "",
    ...documentation(entry, required, optional, false),
    `func (c ${type}) ${entry.publicNames.go}(${signature.join(", ")}) (any, error) {`,
    "\treturn serviceCall{",
    ...(fixed.length > 0 ? [`\t\tfixed:      map[string]any{${fixed.map(([name, value]) => `${JSON.stringify(name)}: ${JSON.stringify(value)}`).join(", ")}},`] : []),
    `\t\tparameters: []serviceParameter{${entry.parameters.map((parameter) => `{"${parameter.wireName ?? snakeName(parameter.name)}", "${parameter.type}"}`).join(", ")}},`,
    `\t}.${send[0]}(ctx, ${send[1]}, ${sent})`,
    "}",
  ];
}

function renderService(service) {
  const type = serviceType(service);
  const http = service.batchLimit === null;
  const plain = (entry) => !http && (entry.parameters.length === 0
    || (entry.encoding === "positional" && !entry.parameters.some((parameter) => parameter.type.startsWith("near-"))));
  return [
    ...(http ? [] : ["", `const ${service.stem}BatchLimit = ${service.batchLimit}`]),
    "",
    `// ${type} is the ${service.methodSetId} part of the ${pascal(service.stem)} client.`,
    http ? `type ${type} struct{ http *tronHTTPTransport }` : `type ${type} struct{ namespace *RPCNamespace }`,
    ...service.methods.flatMap((entry) => (plain(entry) ? positionalMethod(type, entry, SERVICE_RESULTS) : checkedMethod(type, service, entry))),
  ];
}

export function renderGo({ notice, catalogs, clients, ethereumCatalogs, extras, services }) {
  return [
    `// ${notice}`,
    "",
    "package erpc",
    "",
    "import (",
    '\t"context"',
    '\t"encoding/json"',
    ")",
    ...[...catalogs, ...ethereumCatalogs].flatMap(({ methodSetId, methods }) => {
      const type = catalogType(methodSetId);
      return [
        "",
        `// ${type} is the ${methodSetId} part of a chain's RPC client.`,
        `type ${type} struct{ namespace *RPCNamespace }`,
        ...methods.flatMap((entry) => positionalMethod(type, entry, RESULTS)),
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
    ...extras.flatMap(({ stem, methods }) => [
      "",
      `// ${pascal(stem)}ExtraRPCMethods is what the ${pascal(stem)} RPC client offers besides`,
      "// EthereumRPCMethods.",
      `var ${pascal(stem)}ExtraRPCMethods = []string{`,
      ...methods.map((method) => `\t"${method.wireOperation}",`),
      "}",
    ]),
    ...services.flatMap(renderService),
    "",
  ].join("\n");
}
