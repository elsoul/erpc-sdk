import { UNDOCUMENTED_PARAMETERS } from "../rpc-method-catalog.mjs";

const snakeCase = (name) => name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
const moduleName = (id) => id.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("");

function renderMethod({ wireOperation, publicNames, parameters }) {
  if (parameters === UNDOCUMENTED_PARAMETERS) {
    return [`      def ${publicNames.ruby}(*params)`, `        request("${wireOperation}", params)`, "      end"];
  }
  const names = (optional) => parameters.filter((parameter) => (parameter.optional === true) === optional).map(({ name }) => snakeCase(name));
  const required = names(false);
  const optional = names(true);
  const signature = [...required, ...optional.map((name) => `${name} = nil`)].join(", ");
  const params = [
    ...(required.length > 0 || optional.length === 0 ? [`[${required.join(", ")}]`] : []),
    ...(optional.length > 0 ? [`optional(${optional.join(", ")})`] : []),
  ].join(" + ");
  return [
    `      def ${publicNames.ruby}${signature === "" ? "" : `(${signature})`}`,
    `        request("${wireOperation}", ${params})`,
    "      end",
  ];
}

const renderCatalog = ({ methodSetId, methods }) => [
  `    module ${moduleName(methodSetId)}`,
  "      METHOD_RESULTS = {",
  methods.map(({ wireOperation, result }) => `        "${wireOperation}" => :${result.replaceAll("-", "_")}`).join(",\n"),
  "      }.freeze",
  ...methods.flatMap((method) => ["", ...renderMethod(method)]),
  "    end",
  "",
];

function renderClient({ stem, batchLimit, memberMethodSetIds }) {
  const members = memberMethodSetIds.map(moduleName);
  const [first, ...rest] = members.map((name) => `${name}::METHOD_RESULTS`);
  return [
    `    module ${moduleName(stem)}`,
    `      include ${members.join(", ")}`,
    "",
    "      BATCH_LIMIT = " + batchLimit,
    `      METHOD_RESULTS = ${first}.merge(`,
    rest.map((name) => `        ${name}`).join(",\n"),
    "      ).sort.to_h.freeze",
    "    end",
    "",
  ];
}

export function renderRuby({ notice, catalogs, clients }) {
  const modules = [...catalogs.flatMap(renderCatalog), ...clients.flatMap(renderClient)].slice(0, -1);
  return [
    "# frozen_string_literal: true",
    "",
    `# ${notice}`,
    "",
    "module ERPC",
    "  # One module per method catalog, then one per chain that combines its catalogs.",
    "  # METHOD_RESULTS maps each wire method to the JSON type of its result.",
    "  module DocumentedRpcMethods",
    ...modules,
    "  end",
    "  private_constant :DocumentedRpcMethods",
    "end",
    "",
  ].join("\n");
}
