const SCALARS = Object.freeze({ bool: "boolean", bytes: "Uint8Array", double: "number", int32: "number", int64: "bigint", string: "string", uint32: "number", uint64: "bigint" });
const camel = (name) => name.replace(/_([a-z0-9])/gu, (_, letter) => letter.toUpperCase());
const quote = (value) => `'${value}'`;

const fieldType = (field) => {
  const base = SCALARS[field.type] ?? field.ref;
  if (field.map) return `Readonly<Record<string, ${base}>>`;
  return field.repeated ? `readonly ${base}[]` : base;
};
const fieldKind = (field) => field.map ? "map" : field.repeated ? "repeated" : field.implicit ? "implicit" : field.oneof ? `oneof ${field.oneof}` : undefined;
const fieldRow = (field) => {
  const kind = fieldKind(field);
  const cells = [field.number, quote(camel(field.name)), quote(field.type)];
  if (field.ref || kind) cells.push(field.ref ? quote(field.ref) : "undefined");
  if (kind) cells.push(quote(kind));
  return `[${cells.join(", ")}]`;
};

export function renderTypescript({ notice, methods, messages, enums }) {
  return `${[
    ...notice.map((line) => `// ${line}`.trimEnd()),
    "",
    "import type { SuiField } from '../transport/sui-codec'",
    "import type { PendingSuiGrpcWebRequest } from '../rpc/sui'",
    "",
    ...enums.flatMap((entry) => [`export type ${entry.name} =`, ...entry.values.map((value) => `  | ${quote(value.name)}`), "  | number", ""]),
    ...messages.flatMap((message) => message.fields.length === 0
      ? [`export type ${message.name} = Readonly<Record<string, never>>`, ""]
      : [`export interface ${message.name} {`, ...message.fields.map((field) => `  readonly ${camel(field.name)}?: ${fieldType(field)} | undefined`), "}", ""]),
    "export interface SuiRpcV2Methods {",
    ...methods.map((method) => `  ${method.publicOperation}(request: ${method.request}): PendingSuiGrpcWebRequest<${method.response}>`),
    "}",
    "",
    "export const SUI_RPC_V2_METHODS = [",
    ...methods.map((method) => `  [${[method.publicOperation, method.wireOperation, method.request, method.response].map(quote).join(", ")}],`),
    "] as const satisfies readonly (readonly [keyof SuiRpcV2Methods, string, string, string])[]",
    "",
    "export const SUI_MESSAGES = {",
    ...messages.map((message) => `  ${message.name}: [${message.fields.map(fieldRow).join(", ")}],`),
    "} as const satisfies Readonly<Record<string, readonly SuiField[]>>",
    "",
    "export const SUI_ENUMS = {",
    ...enums.map((entry) => `  ${entry.name}: { ${entry.values.map((value) => `${value.name}: ${value.number}`).join(", ")} },`),
    "} as const satisfies Readonly<Record<string, Readonly<Record<string, number>>>>",
  ].join("\n")}\n`;
}
