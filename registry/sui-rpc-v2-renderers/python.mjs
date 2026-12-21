const LINE_LENGTH = 100;
const SCALARS = Object.freeze({ bool: "bool", bytes: "bytes", double: "float", int32: "int", int64: "int", string: "str", uint32: "int", uint64: "int" });

const fieldType = (field) => {
  const base = SCALARS[field.type] ?? field.ref;
  if (field.map) return `dict[str, ${base}]`;
  return field.repeated ? `list[${base}]` : base;
};
const fieldKind = (field) => field.map ? "map" : field.repeated ? "repeated" : field.implicit ? "implicit" : field.oneof ? `oneof ${field.oneof}` : "";

function renderEnum({ name, values }) {
  if (values.length === 1) return [`${name}: TypeAlias = Literal["${values[0].name}"] | int`];
  return [
    `${name}: TypeAlias = (`,
    "    Literal[",
    ...values.map((value) => `        "${value.name}",`),
    "    ]",
    "    | int",
    ")",
  ];
}

// The comment lines of one line of the notice.
const comment = (line) => (line.match(/.{1,98}(?: |$)/gu) ?? [""]).map((part) => `# ${part}`.trimEnd());

// One line when it fits, otherwise one item per line with a trailing comma.
function bracketed(indent, head, items, tail) {
  const line = `${indent}${head}(${items.join(", ")})${tail}`;
  if (line.length <= LINE_LENGTH) return [line];
  return [`${indent}${head}(`, ...items.map((item) => `${indent}    ${item},`), `${indent})${tail}`];
}

const fieldRow = (field) =>
  bracketed("        ", `"${field.name}": `, [field.number, `"${field.type}"`, `"${field.ref ?? ""}"`, `"${fieldKind(field)}"`], ",");

export function renderPython({ notice, messages, enums }) {
  return `${[
    ...notice.flatMap(comment),
    "",
    '"""The messages of the Sui RPC v2 methods, as typed dictionaries.',
    "",
    "A field that is absent has no key. An enum value is its name, or its number when",
    "this version of the schema does not name it.",
    '"""',
    "",
    "from __future__ import annotations",
    "",
    "from typing import Literal, TypeAlias, TypedDict",
    "",
    ...enums.flatMap(renderEnum),
    ...messages.flatMap((message) => [
      "",
      "",
      `class ${message.name}(TypedDict, total=False):`,
      ...message.fields.map((field) => `    ${field.name}: ${fieldType(field)}`),
    ]),
    "",
    "",
    "# Per message and field: number, type, the message or enum it refers to, how it appears.",
    "_MESSAGES: dict[str, dict[str, tuple[int, str, str, str]]] = {",
    ...messages.flatMap((message) => [`    "${message.name}": {`, ...message.fields.flatMap(fieldRow), "    },"]),
    "}",
    "",
    "_ENUMS: dict[str, dict[str, int]] = {",
    ...enums.flatMap((entry) => [`    "${entry.name}": {`, ...entry.values.map((value) => `        "${value.name}": ${value.number},`), "    },"]),
    "}",
  ].join("\n")}\n`;
}
