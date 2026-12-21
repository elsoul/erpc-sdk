import { UNDOCUMENTED_PARAMETERS } from "../rpc-method-catalog.mjs";

const RESULTS = Object.freeze({
  hex: "String",
  "nullable-hex": "Option<String>",
  string: "String",
  boolean: "bool",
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

export function renderRust({ notice, catalogs, clients }) {
  return [
    `// ${notice}`,
    "",
    "use serde_json::Value;",
    "",
    "use crate::documented::documented_rpc_methods;",
    ...clients.flatMap((client) => {
      const name = client.stem.toUpperCase();
      return [
        "",
        `/// Wire names of the typed methods on [\`crate::${clientType(client.stem)}\`].`,
        `pub const ${name}_RPC_METHODS: &[&str] = &[`,
        ...client.methods.map((method) => `    "${method.wireOperation}",`),
        "];",
        `pub(crate) const ${name}_BATCH_LIMIT: usize = ${client.batchLimit};`,
      ];
    }),
    ...catalogs.flatMap(({ methodSetId, methods }) => [
      "",
      "documented_rpc_methods! {",
      ...clients.filter((client) => client.memberMethodSetIds.includes(methodSetId)).map((client) => `    ${clientType(client.stem)}`),
      "    => {",
      ...section("without_params", methods.filter((method) => !takesParams(method))),
      ...section("with_params", methods.filter(takesParams)),
      "    }",
      "}",
    ]),
    "",
  ].join("\n");
}
