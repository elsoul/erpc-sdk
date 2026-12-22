import { UNDOCUMENTED_PARAMETERS, snakeName } from "../rpc-method-catalog.mjs";

const RESULTS = Object.freeze({
  hex: "String",
  "nullable-hex": "Option<String>",
  string: "String",
  boolean: "bool",
  integer: "u64",
  "address-list": "Vec<String>",
  json: "Value",
  "nullable-json": "Option<Value>",
});

const EFFECTS = Object.freeze({
  broadcast: "The transaction must already be signed. It is sent once and never retried.",
  "node-signing": "The node signs with an account it holds itself.",
});

const clientType = (stem) => `${stem[0].toUpperCase()}${stem.slice(1)}RpcClient`;
const takesParams = (method) => method.parameterShape !== "none";

function documentation({ wireOperation, parameters, effect }) {
  const lines = [];
  if (parameters === UNDOCUMENTED_PARAMETERS) {
    lines.push(`Creates a pending \`${wireOperation}\` request. The chain documents no parameters for it.`);
  } else if (parameters.length === 0) {
    lines.push(`Creates a pending \`${wireOperation}\` request.`);
  } else {
    const names = parameters.map(({ name, optional }) => `${name}${optional ? "?" : ""}`).join(", ");
    lines.push(`Creates a pending \`${wireOperation}\` request from \`[${names}]\`.`);
    if (parameters.filter(({ optional }) => optional).length > 1) {
      lines.push("Send [`Value::Null`] for a skipped parameter when a later one follows.");
    }
  }
  if (EFFECTS[effect] !== undefined) lines.push(EFFECTS[effect]);
  // A blank line keeps the first sentence as the summary.
  return lines.flatMap((line, index) => (index === 0 ? [`/// ${line}`] : ["///", `/// ${line}`]));
}

function section(name, methods) {
  return [
    `        ${name} {`,
    ...methods.flatMap((method) => [
      ...documentation(method),
      `${method.publicNames.rust} "${method.wireOperation}" ${RESULTS[method.result]};`,
    ].map((line) => `            ${line}`)),
    "        }",
  ];
}

function methodTable(clientTypes, methods) {
  return [
    "",
    "documented_rpc_methods! {",
    ...clientTypes.map((type) => `    ${type}`),
    "    => {",
    ...section("without_params", methods.filter((method) => !takesParams(method))),
    ...section("with_params", methods.filter(takesParams)),
    "    }",
    "}",
  ];
}

function constantList(summary, name, wireOperations) {
  return ["", `/// ${summary}`, `pub const ${name}: &[&str] = &[`, ...wireOperations.map((wireOperation) => `    "${wireOperation}",`), "];"];
}

function clientConstants(stem, wireOperations, batchLimit) {
  const name = stem.toUpperCase();
  return [
    ...constantList(`Wire names of the typed methods on [\`crate::${clientType(stem)}\`].`, `${name}_RPC_METHODS`, wireOperations),
    `pub(crate) const ${name}_BATCH_LIMIT: usize = ${batchLimit};`,
  ];
}

// A named argument: its Rust type, the type once it may be omitted, and the
// expression that is serialized when it is not the argument itself.
const ARGUMENTS = Object.freeze({
  string: { type: "impl Into<String>", optional: "Option<&str>", value: (name) => `${name}.into()` },
  boolean: { type: "bool" },
  integer: { type: "u64" },
  "string-list": { type: "impl IntoIterator<Item = impl Into<String>>", value: (name) => `strings(${name})` },
  body: { type: "impl Serialize" },
  "near-access-keys": { type: "&[NearAccessKeyReference]" },
  "near-block": { type: "NearBlockReference" },
  "near-block-id": { type: "NearBlockId" },
  "near-chunk": { type: "NearChunkReference" },
  "near-epoch": { type: "NearEpochReference" },
  "near-transaction": { type: "NearTransactionReference" },
  "near-wait-until": { type: "NearWaitUntil" },
});

const REFERENCES = Object.freeze(["near-block", "near-chunk", "near-transaction"]);

function argumentType({ type, optional }) {
  const argument = ARGUMENTS[type];
  return optional ? argument.optional ?? `Option<${argument.type}>` : argument.type;
}

function setArgument({ name, type, optional, wireName }) {
  const argument = snakeName(name);
  const wire = wireName ?? argument;
  if (REFERENCES.includes(type)) return `params.select(${argument})?;`;
  // The node reads these two nulls as "the latest".
  if (type === "near-epoch") return `params.select_or_null(${argument}, "latest")?;`;
  if (optional && type !== "near-block-id") return `params.set_optional("${wire}", ${argument})?;`;
  return `params.set("${wire}", ${ARGUMENTS[type].value?.(argument) ?? argument})?;`;
}

function serviceBody({ wireOperation, encoding, fixedParameters, parameters }) {
  const http = encoding === "http-path";
  const finish = http ? `Ok(self.post("${wireOperation}", params))` : `self.request("${wireOperation}", params)`;
  if (parameters.length === 0) {
    const inputs = [`"${wireOperation}"`, "Some(Value::Array(Vec::new()))"];
    // rustfmt puts arguments wider than 60 columns on their own lines.
    return inputs.join(", ").length <= 60 ? [`self.raw(${inputs.join(", ")})`] : ["self.raw(", ...inputs.map((input) => `    ${input},`), ")"];
  }
  if (parameters[0].type === "body") return [`let params = ServiceParams::body(${snakeName(parameters[0].name)})?;`, finish];
  if (encoding === "positional") {
    if (parameters.length > 1) throw new Error(`${wireOperation}: several positional parameters are not supported`);
    const name = snakeName(parameters[0].name);
    return [`self.request("${wireOperation}", [${ARGUMENTS[parameters[0].type].value?.(name) ?? name}])`];
  }
  const fixed = Object.entries(fixedParameters ?? {});
  if (fixed.length > 1) throw new Error(`${wireOperation}: several fixed parameters are not supported`);
  return [
    `let mut params = ServiceParams::${fixed.length === 0 ? "new()" : `with("${fixed[0].join('", "')}")`};`,
    ...parameters.map(setArgument),
    finish,
  ];
}

function serviceDocumentation({ wireOperation, encoding, fixedParameters, parameters, effect }) {
  const fixed = Object.values(fixedParameters ?? {}).map((value) => ` for \`${value}\``).join("");
  const lines = [`Creates a pending \`${wireOperation}\` ${encoding === "http-path" ? "call" : "request"}${fixed}.`];
  if (parameters.some(({ type }) => type === "near-epoch" || type === "near-block-id")) lines.push("`None` asks for the latest one.");
  if (EFFECTS[effect] !== undefined) lines.push(EFFECTS[effect]);
  return lines.flatMap((line, index) => (index === 0 ? [`/// ${line}`] : ["///", `/// ${line}`]));
}

function serviceMethod(method) {
  const { publicNames, encoding, parameters, result } = method;
  const pending = encoding === "http-path" ? "PendingTronHttpRequest" : `PendingRpcRequest<${RESULTS[result]}>`;
  const returns = parameters.length === 0 ? pending : `Result<${pending}>`;
  const inputs = ["&self", ...parameters.map((parameter) => `${snakeName(parameter.name)}: ${argumentType(parameter)}`)];
  const oneLine = `pub fn ${publicNames.rust}(${inputs.join(", ")}) -> ${returns} {`;
  return [
    ...serviceDocumentation(method),
    ...(parameters.length === 0 ? ["#[must_use]"] : []),
    ...(oneLine.length <= 96 ? [oneLine] : [`pub fn ${publicNames.rust}(`, ...inputs.map((input) => `    ${input},`), `) -> ${returns} {`]),
    ...serviceBody(method).map((line) => `    ${line}`),
    "}",
  ].map((line) => (line === "" ? line : `    ${line}`));
}

const SERVICE_CLIENTS = Object.freeze({
  "near-extended": "NearRpcClient",
  "tron-wallet": "TronWalletClient",
  "tron-wallet-solidity": "TronWalletSolidityClient",
});

function renderService({ stem, methodSetId, methods }) {
  // Bitcoin methods take the positional array, as the released ones do.
  if (stem === "bitcoin") return methodTable([clientType(stem)], methods);
  return [
    "",
    `impl crate::${SERVICE_CLIENTS[methodSetId]} {`,
    ...methods.flatMap((method, index) => [...(index === 0 ? [] : [""]), ...serviceMethod(method)]),
    "}",
  ];
}

export function renderRust({ notice, catalogs, clients, extras, services }) {
  return [
    `// ${notice}`,
    "",
    "use serde::Serialize;",
    "use serde_json::Value;",
    "",
    "use crate::{",
    "    NearAccessKeyReference, NearBlockId, NearBlockReference, NearChunkReference,",
    "    NearEpochReference, NearTransactionReference, NearWaitUntil, PendingRpcRequest,",
    "    PendingTronHttpRequest, Result,",
    "    documented::documented_rpc_methods,",
    "    service::{ServiceParams, strings},",
    "};",
    ...clients.flatMap((client) => clientConstants(client.stem, client.methods.map((method) => method.wireOperation), client.batchLimit)),
    ...services.filter((service) => service.batchLimit !== null).flatMap((service) => clientConstants(service.stem, service.wireOperations, service.batchLimit)),
    ...extras.flatMap(({ stem, methods }) => constantList(
      `What \`client.${stem}.rpc\` offers besides [\`crate::ETHEREUM_RPC_METHODS\`].`,
      `${stem.toUpperCase()}_EXTRA_RPC_METHODS`,
      methods.map((method) => method.wireOperation),
    )),
    ...catalogs.flatMap(({ methodSetId, methods }) => methodTable(
      [
        ...clients.filter((client) => client.memberMethodSetIds.includes(methodSetId)).map((client) => clientType(client.stem)),
        // Ethereum and Avalanche share one client type.
        ...(extras.some((client) => client.memberMethodSetIds.includes(methodSetId)) ? ["EthereumRpcClient"] : []),
      ],
      methods,
    )),
    ...services.flatMap(renderService),
    "",
  ].join("\n");
}
