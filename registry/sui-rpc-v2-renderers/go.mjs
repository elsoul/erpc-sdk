const SCALARS = Object.freeze({ bool: "bool", bytes: "[]byte", double: "float64", int32: "int32", int64: "int64", string: "string", uint32: "uint32", uint64: "uint64" });
const INITIALISMS = Object.freeze(["ID", "JSON", "URL", "VM"]);

const pascal = (name) => name.split("_").map((word) => {
  const upper = word.toUpperCase();
  return INITIALISMS.includes(upper) ? upper : upper[0] + word.slice(1).toLowerCase();
}).join("");
const typeName = (name) => name.replace(/Id(?=[A-Z]|$)/gu, "ID");
const screaming = (name) => name.replace(/(?<=[a-z0-9])(?=[A-Z])/gu, "_").toUpperCase();

// Drops the part of a value name that repeats the enum name.
function constantName(entry, value) {
  const words = screaming(entry.name).split("_");
  const prefixes = words.map((_, index) => `${words.slice(index).join("_")}_`);
  const repeated = (value.number === 0 ? prefixes : prefixes.slice(0, 1)).find((prefix) => value.name.startsWith(prefix)) ?? "";
  return typeName(entry.name) + pascal(value.name.slice(repeated.length));
}

function fieldType(field) {
  const base = SCALARS[field.type] ?? typeName(field.ref);
  if (field.map || field.repeated) return `${field.map ? "map[string]" : "[]"}${field.type === "message" ? "*" : ""}${base}`;
  return field.implicit || field.type === "bytes" ? base : `*${base}`;
}

// gofmt lines up every column but the last.
function columns(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => `\t${row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column]))).join(" ")}`);
}

function enumeration(entry) {
  const name = typeName(entry.name);
  const names = `${name[0].toLowerCase()}${name.slice(1)}Names`;
  return [
    "",
    `type ${name} int32`,
    "",
    "const (",
    ...columns(entry.values.map((value) => [constantName(entry, value), name, `= ${value.number}`])),
    ")",
    "",
    `var ${names} = map[${name}]string{`,
    ...columns(entry.values.map((value) => [`${value.number}:`, `"${value.name}",`])),
    "}",
    "",
    "// String returns the name in the schema, or the number of an unknown value.",
    `func (value ${name}) String() string {`,
    `\treturn enumName(value, ${names})`,
    "}",
  ];
}

function structure(message) {
  const name = typeName(message.name);
  const oneofs = Map.groupBy(message.fields.filter((field) => field.oneof), (field) => field.oneof);
  return [
    "",
    ...[...oneofs.values()].map((fields) => `// ${name} may set at most one of ${fields.map((field) => pascal(field.name)).join(", ").replace(/, (?=[^,]*$)/u, " and ")}.`),
    `type ${name} struct {`,
    ...columns(message.fields.map((field) => [pascal(field.name), fieldType(field), `\`sui:"${field.number}"${field.oneof ? ` oneof:"${field.oneof}"` : ""}\``])),
    "}",
  ];
}

export function renderGo({ notice, messages, enums }) {
  return `${[
    ...notice.map((line) => `// ${line}`.trimEnd()),
    "",
    "package suirpcv2",
    ...enums.flatMap(enumeration),
    ...messages.flatMap(structure),
  ].join("\n")}\n`;
}
