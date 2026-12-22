import { UNDOCUMENTED_PARAMETERS, snakeName } from "../rpc-method-catalog.mjs";

const moduleName = (id) => id.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("");

const symbol = (value) => `:${value.replaceAll("-", "_")}`;

const signature = (parameters) => {
  const entries = parameters.map(({ name, optional }) => `${snakeName(name)}${optional ? " = nil" : ""}`);
  return entries.length === 0 ? "" : `(${entries.join(", ")})`;
};

function renderMethod({ wireOperation, publicNames, parameters }) {
  if (parameters === UNDOCUMENTED_PARAMETERS) {
    return [`      def ${publicNames.ruby}(*params)`, `        request("${wireOperation}", params)`, "      end"];
  }
  const names = (optional) => parameters.filter((parameter) => (parameter.optional === true) === optional).map(({ name }) => snakeName(name));
  const required = names(false);
  const optional = names(true);
  const params = [
    ...(required.length > 0 || optional.length === 0 ? [`[${required.join(", ")}]`] : []),
    ...(optional.length > 0 ? [`optional(${optional.join(", ")})`] : []),
  ].join(" + ");
  return [
    `      def ${publicNames.ruby}${signature(parameters)}`,
    `        request("${wireOperation}", ${params})`,
    "      end",
  ];
}

const renderCatalog = ({ methodSetId, methods }) => [
  `    module ${moduleName(methodSetId)}`,
  "      METHOD_RESULTS = {",
  methods.map(({ wireOperation, result }) => `        "${wireOperation}" => ${symbol(result)}`).join(",\n"),
  "      }.freeze",
  ...methods.flatMap((method) => ["", ...renderMethod(method)]),
  "    end",
  "",
];

function renderCombined(name, memberMethodSetIds, constants = []) {
  const members = memberMethodSetIds.map(moduleName);
  const [first, ...rest] = members.map((name) => `${name}::METHOD_RESULTS`);
  return [
    `    module ${moduleName(name)}`,
    `      include ${members.join(", ")}`,
    "",
    ...constants,
    `      METHOD_RESULTS = ${first}.merge(`,
    rest.map((name) => `        ${name}`).join(",\n"),
    "      ).sort.to_h.freeze",
    "    end",
    "",
  ];
}

const renderClient = ({ stem, batchLimit, memberMethodSetIds }) =>
  renderCombined(stem, memberMethodSetIds, [`      BATCH_LIMIT = ${batchLimit}`]);

function renderServiceCall({ publicNames, wireOperation, encoding, fixedParameters = {}, parameters, result }) {
  const fixed = Object.entries(fixedParameters).map(([name, value]) => `"${name}" => "${value}"`).join(", ");
  const named = encoding === "positional" ? "nil" : fixed === "" ? "{}" : `{ ${fixed} }`;
  const entries = parameters.map(({ name, type, wireName }) => `["${wireName ?? snakeName(name)}", ${symbol(type)}]`).join(", ");
  return [
    `        ${publicNames.ruby}: {`,
    `          wire: "${wireOperation}", result: ${symbol(result)}, named: ${named},`,
    `          required: ${parameters.filter(({ optional }) => optional !== true).length}, parameters: [${entries}]`,
    "        }",
  ].join("\n");
}

function renderServiceMethod({ publicNames, effect, parameters }) {
  const names = parameters.map(({ name }) => `, ${snakeName(name)}`).join("");
  return [
    "",
    ...(effect === "broadcast" ? ["      # Sends an already signed transaction, exactly once."] : []),
    `      def ${publicNames.ruby}${signature(parameters)}`,
    `        invoke(:${publicNames.ruby}${names})`,
    "      end",
  ];
}

const renderService = ({ methodSetId, batchLimit, wireOperations, methods }) => [
  `    module ${moduleName(methodSetId)}`,
  ...(batchLimit === null ? [] : [
    `      BATCH_LIMIT = ${batchLimit}`,
    "      METHODS = [",
    wireOperations.map((method) => `        "${method}"`).join(",\n"),
    "      ].freeze",
  ]),
  "      CALLS = {",
  methods.map(renderServiceCall).join(",\n"),
  "      }.freeze",
  ...methods.flatMap(renderServiceMethod),
  "    end",
  "",
];

export function renderRuby({ notice, catalogs, clients, extras, services }) {
  const modules = [
    ...catalogs.flatMap(renderCatalog),
    ...clients.flatMap(renderClient),
    ...extras.flatMap((client) => renderCombined(`${client.stem}-extra`, client.memberMethodSetIds)),
    ...services.flatMap(renderService),
  ].slice(0, -1);
  return [
    "# frozen_string_literal: true",
    "",
    `# ${notice}`,
    "",
    "module ERPC",
    "  # One module per method catalog, then one per chain that combines its catalogs.",
    "  # METHOD_RESULTS maps each wire method to the JSON type of its result.",
    "  # The last modules are the methods of Bitcoin, NEAR and the TRON HTTP API. Each entry of",
    "  # CALLS says how `invoke` builds the request; `named` is nil for positional parameters.",
    "  module DocumentedRpcMethods",
    ...modules,
    "  end",
    "  private_constant :DocumentedRpcMethods",
    "end",
    "",
  ].join("\n");
}
