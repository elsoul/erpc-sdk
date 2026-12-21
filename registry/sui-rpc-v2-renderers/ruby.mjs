const quote = (value) => `"${value}"`;
const snake = (name) => name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);

const fieldRow = (field) => {
  const kind = field.map ? ":map" : field.repeated ? ":repeated" : field.implicit ? ":implicit" : field.oneof && quote(field.oneof);
  const cells = [quote(field.name), `:${field.type}`];
  if (field.ref || kind) cells.push(field.ref ? quote(field.ref) : "nil");
  if (kind) cells.push(kind);
  return `${field.number} => [${cells.join(", ")}]`;
};
const table = (entries) => entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;

export function renderRuby({ notice, methods, messages, enums }) {
  return `${[
    "# frozen_string_literal: true",
    "",
    ...notice.map((line) => `# ${line}`.trimEnd()),
    "",
    "module ERPC",
    "  module SuiRpcV2",
    "    # Wire path, request message and response message of each method.",
    "    CALLS = {",
    methods.map((method) => `      ${snake(method.publicOperation)}: [${[method.wireOperation, method.request, method.response].map(quote).join(", ")}]`).join(",\n"),
    "    }.freeze",
    "",
    "    # Fields by number: name, type, the message or enum it refers to, and how it appears.",
    "    # A String in the last place names the oneof the field belongs to.",
    "    MESSAGES = {",
    messages.map((message) => `      ${quote(message.name)} => ${table(message.fields.map(fieldRow))}`).join(",\n"),
    "    }.freeze",
    "",
    "    ENUMS = {",
    enums.map((entry) => `      ${quote(entry.name)} => ${table(entry.values.map((value) => `${quote(value.name)} => ${value.number}`))}`).join(",\n"),
    "    }.freeze",
    "",
    "    # Messages are Hashes: a request takes String or Symbol keys, a response has String keys.",
    "    module Methods",
    methods.map((method) => [
      `      # Takes a ${method.request}, returns a ${method.response}.`,
      `      def ${snake(method.publicOperation)}(request)`,
      `        invoke(:${snake(method.publicOperation)}, request)`,
      "      end",
    ].join("\n")).join("\n\n"),
    "    end",
    "  end",
    "",
    "  private_constant :SuiRpcV2",
    "end",
  ].join("\n")}\n`;
}
