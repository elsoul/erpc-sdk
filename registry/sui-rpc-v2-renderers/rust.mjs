import { snakeName } from "../rpc-method-catalog.mjs";

// These come from the `prost-types` crate.
const WELL_KNOWN = Object.freeze(["Duration", "FieldMask", "ListValue", "NullValue", "Struct", "Timestamp", "Value"]);
const SCALARS = Object.freeze({ bool: "bool", bytes: "Vec<u8>", double: "f64", enum: "i32", int32: "i32", int64: "i64", string: "String", uint32: "u32", uint64: "u64" });
const RELEASED_PATHS = Object.freeze([
  "/sui.rpc.v2.LedgerService/GetServiceInfo",
  "/sui.rpc.v2.LedgerService/GetObject",
  "/sui.rpc.v2.StateService/GetBalance",
]);

const quote = (value) => `"${value}"`;
const generated = ({ name }) => !WELL_KNOWN.includes(name);
const pascal = (name) => name.replace(/(?:^|_)([a-z0-9])([a-z0-9]*)/giu, (_match, first, rest) => first.toUpperCase() + rest.toLowerCase());
const moduleName = (message) => snakeName(message.name[0].toLowerCase() + message.name.slice(1));
const fieldName = (name) => name === "type" ? "r#type" : name;

// `INPUT_OBJECT_STATE_EXISTS` of `InputObjectState` is `Exists`.
const variantName = (entry, { name, number }) => {
  const prefix = `${moduleName(entry).toUpperCase()}_`;
  if (number === 0 && name.endsWith("_UNKNOWN")) return "Unknown";
  return pascal(name.startsWith(prefix) ? name.slice(prefix.length) : name);
};

const attribute = (field, label) => {
  const kind = field.map ? `btree_map = ${quote(`${field.key}, ${field.type}`)}`
    : field.type === "bytes" ? 'bytes = "vec"'
      : field.type === "enum" ? `enumeration = ${quote(field.ref)}` : field.type;
  return `#[prost(${[kind, ...(label ? [label] : []), `tag = ${quote(field.number)}`].join(", ")})]`;
};

const messageField = (field) => {
  const type = SCALARS[field.type] ?? field.ref;
  const [label, rust] = field.map
    ? [undefined, `BTreeMap<String, ${type}>`]
    : field.repeated ? ["repeated", `Vec<${type}>`] : ["optional", `Option<${type}>`];
  return [`    ${attribute(field, label)}`, `    pub ${fieldName(field.name)}: ${rust},`];
};

const members = (message, name) => message.fields.filter((field) => field.oneof === name);

const structure = (message) => {
  if (message.fields.length === 0) return ["", "#[derive(Clone, PartialEq, ::prost::Message)]", `pub struct ${message.name} {}`];
  return [
    "",
    "#[derive(Clone, PartialEq, ::prost::Message)]",
    `pub struct ${message.name} {`,
    ...message.fields.flatMap((field) => {
      if (!field.oneof) return messageField(field);
      const choice = members(message, field.oneof);
      if (choice[0] !== field) return [];
      const path = `${moduleName(message)}::${pascal(field.oneof)}`;
      const cells = [`oneof = ${quote(path)}`, `tags = ${quote(choice.map(({ number }) => number).join(", "))}`];
      // rustfmt breaks an attribute whose arguments are longer than this.
      const prost = cells.join(", ").length > 70 ? ["#[prost(", ...cells.map((cell, index) => `    ${cell}${index === 0 ? "," : ""}`), ")]"] : [`#[prost(${cells.join(", ")})]`];
      return [...prost, `pub ${field.oneof}: Option<${path}>,`].map((line) => `    ${line}`);
    }),
    "}",
  ];
};

const oneofs = (message) => {
  const names = [...new Set(message.fields.flatMap((field) => field.oneof ?? []))];
  if (names.length === 0) return [];
  return [
    "",
    `pub mod ${moduleName(message)} {`,
    ...names.flatMap((name, index) => [
      ...(index === 0 ? [] : [""]),
      "    #[derive(Clone, PartialEq, ::prost::Oneof)]",
      `    pub enum ${pascal(name)} {`,
      ...members(message, name).flatMap((field) => [
        `        ${attribute(field)}`,
        `        ${pascal(field.name)}(${SCALARS[field.type] ?? `super::${field.ref}`}),`,
      ]),
      "    }",
    ]),
    "}",
  ];
};

const enumeration = (entry) => [
  "",
  "#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, ::prost::Enumeration)]",
  "#[repr(i32)]",
  `pub enum ${entry.name} {`,
  ...entry.values.map((value) => `    ${variantName(entry, value)} = ${value.number},`),
  "}",
];

const methodRow = ({ publicOperation, wireOperation, effect, request, response }) => [
  `    /// Creates a pending \`${wireOperation}\` request.`,
  ...(effect === "broadcast" ? ["    ///", "    /// The transaction must already be signed. It is sent once and never retried."] : []),
  `    ${snakeName(publicOperation)} ${quote(wireOperation)} ${request} ${response};`,
];

// Which fields allocate, for `sui_measure`: messages, and lists and maps of
// anything but numbers. A map entry is measured as the pair it becomes.
const measured = (messages) => {
  const row = (name, fields) => `    ${name} ${fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`}`;
  const value = ({ map, ref, type }) => map ? `(String, ${SCALARS[type] ?? ref})` : SCALARS[type] ?? ref;
  const allocates = ({ map, repeated, type }) => type === "message" || map || (repeated && ["bytes", "string"].includes(type));
  const holder = ({ map, repeated }) => map ? "Map" : repeated ? "List" : "One";
  const entries = [...new Set(messages.flatMap(({ fields }) => fields.filter(({ map, type }) => map && type === "message").map(({ ref }) => ref)))];
  return [
    "",
    "measured! {",
    ...messages.map(({ name, fields }) => row(name, fields.filter(allocates).map((field) => `${holder(field)} ${field.number} ${value(field)}`))),
    ...entries.map((ref) => row(`(String, ${ref})`, [`One 2 ${ref}`])),
    "}",
  ];
};

export function renderRust({ notice, methods, messages, enums }) {
  const paths = [...new Set([...RELEASED_PATHS, ...methods.map(({ wireOperation }) => wireOperation)])];
  return `${[
    ...notice.map((line) => `// ${line}`.trimEnd()),
    "",
    "use std::collections::BTreeMap;",
    "",
    `pub use prost_types::{${WELL_KNOWN.join(", ")}, value};`,
    "",
    "use crate::{sui::sui_message_methods, sui_measure::measured};",
    "",
    "pub(crate) const SUI_GRPC_WEB_METHODS: &[&str] = &[",
    ...paths.map((path) => `    ${quote(path)},`),
    "];",
    "",
    "sui_message_methods! {",
    ...methods.flatMap(methodRow),
    "}",
    ...measured(messages),
    ...enums.filter(generated).flatMap(enumeration),
    ...messages.filter(generated).flatMap((message) => [...structure(message), ...oneofs(message)]),
  ].join("\n")}\n`;
}
