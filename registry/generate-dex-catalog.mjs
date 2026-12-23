#!/usr/bin/env node

import { readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

import { CATALOG, compareHistory, dataModel, validateCatalog } from "./dex-catalog.mjs";
import tokenCatalog from "./token-catalog.json" with { type: "json" };

const REGISTRY_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const REPOSITORY_DIRECTORY = path.dirname(REGISTRY_DIRECTORY);

export const OUTPUTS = Object.freeze({
  typescript: "packages/typescript/src/generated/dex_catalog.ts",
  rust: "packages/rust/src/generated/dex_catalog.rs",
  python: "packages/python/src/erpc_sdk/_dex_catalog_data.py",
  go: "packages/go/dex_catalog_generated.go",
  ruby: "packages/ruby/lib/erpc_sdk/generated/dex_catalog.rb",
});
export const LANGUAGES = Object.freeze(Object.keys(OUTPUTS));

function fail(message) {
  throw new Error(message);
}

function q(value) {
  return JSON.stringify(String(value));
}

function jsonLiteral(value) {
  return JSON.stringify(value, null, 2);
}

function snake(value) {
  return value.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
}

function groupedAliases(model, field) {
  const groups = { ethereum: {}, solana: {}, avalancheC: {} };
  for (const alias of model.aliases) if (alias[field] !== null) groups[alias.namespace][alias.name] = alias[field];
  return groups;
}

function aliasGroupName(namespace, language) {
  return (language === "rust" || language === "python" || language === "ruby") && namespace === "avalancheC"
    ? "avalanche_c"
    : namespace;
}

function dexAliasReference(alias, language) {
  const group = aliasGroupName(alias.namespace, language);
  const root = alias.dexDeploymentId === null ? "pools" : "dexes";
  if (language === "typescript") return `${root}.${group}.${alias.name}`;
  if (language === "rust") return `${root}::${group}::${alias.name}`;
  if (language === "python") return `${root}.${group}.${alias.name}`;
  if (language === "go") {
    const prefix = alias.dexDeploymentId === null ? "Pool" : "Dex";
    return `${prefix}${group === "avalancheC" ? "AvalancheC" : group[0].toUpperCase() + group.slice(1)}${alias.name}`;
  }
  const constant = group === "avalanche_c" ? "AvalancheC" : group[0].toUpperCase() + group.slice(1);
  return `ERPC::${alias.dexDeploymentId === null ? "Pools" : "Dexes"}::${constant}[:${alias.name}]`;
}

// Output contract: provenance stays in the canonical source, while generated
// runtime records expose catalog metadata and immutable IDs. Alias rows point
// at the public dex/pool groups so each new alias has one target definition.
function pythonLiteral(value) {
  if (value === null) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "string") return q(value);
  if (Array.isArray(value)) return `[${value.map(pythonLiteral).join(", ")}]`;
  if (typeof value === "object") return `{${Object.entries(value).map(([key, child]) => `${q(snake(key))}: ${pythonLiteral(child)}`).join(", ")}}`;
  return String(value);
}

function rubyLiteral(value) {
  if (value === null) return "nil";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "string") return `'${value.replace(/\\/gu, "\\\\").replace(/'/gu, "\\'")}'`;
  if (Array.isArray(value)) return `[${value.map(rubyLiteral).join(", ")}]`;
  if (typeof value === "object") return `{ ${Object.entries(value).map(([key, child]) => `${snake(key)}: ${rubyLiteral(child)}`).join(", ")} }`;
  return String(value);
}

function rustString(value) {
  return `"${String(value).replace(/\\/gu, "\\\\").replace(/"/gu, "\\\"").replace(/\r/gu, "\\r").replace(/\n/gu, "\\n")}"`;
}

function rustOption(value) {
  return value === null ? "None" : `Some(${rustString(value)})`;
}

// Keep the Rust output formatter-independent. rustfmt wraps long string
// constants at its 100-column width; applying the same deterministic wrapping
// here means a missing local formatter cannot produce a different generated
// file from CI.
function formatRustSource(source) {
  const lines = [];
  for (const line of source.split("\n")) {
    const constant = line.match(/^(\s+)(pub const [A-Za-z_][A-Za-z0-9_]*: &str = )("(?:\\.|[^"\\])*");$/u);
    if (constant && line.length > 100) {
      lines.push(`${constant[1]}${constant[2].trimEnd()}`);
      lines.push(`${constant[1]}    ${constant[3]};`);
      continue;
    }
    lines.push(line);
  }
  return lines.join("\n");
}

function renderTypeScript(model) {
  const dexGroups = groupedAliases(model, "dexDeploymentId");
  const poolGroups = groupedAliases(model, "poolDefinitionId");
  const aliases = model.aliases.map((entry) => `  { namespace: ${q(entry.namespace)}, name: ${q(entry.name)}, dexDeploymentId: ${entry.dexDeploymentId === null ? "null" : dexAliasReference(entry, "typescript")}, poolDefinitionId: ${entry.poolDefinitionId === null ? "null" : dexAliasReference(entry, "typescript")} },`);
  return [
    "/* Generated by registry/generate-dex-catalog.mjs. Do not edit. */",
    "",
    "export type DexStatus = 'active' | 'legacy' | 'winding-down' | 'retired';",
    "export type DexChainId = string;",
    "export interface DexDeployment { readonly dexDeploymentId: string; readonly protocolId: string; readonly name: string; readonly chainId: DexChainId; readonly programAddress: string; readonly adapterKind: string; readonly status: DexStatus; readonly replacedByDexDeploymentId: string | null; }",
    "export interface PoolAdapter { readonly kind: string; readonly feeNumerator: string | null; readonly feeDenominator: string | null; }",
    "export interface PoolDefinition { readonly poolDefinitionId: string; readonly dexDeploymentId: string; readonly chainId: DexChainId; readonly address: string; readonly token0DeploymentId: string; readonly token1DeploymentId: string; readonly adapter: Readonly<PoolAdapter>; readonly status: DexStatus; readonly replacedByPoolDefinitionId: string | null; }",
    "export interface NativeWrapDefinition { readonly nativeWrapDefinitionId: string; readonly chainId: DexChainId; readonly nativeTokenDeploymentId: string; readonly wrappedTokenDeploymentId: string; readonly status: DexStatus; }",
    "export interface DexAlias { readonly namespace: string; readonly name: string; readonly dexDeploymentId: string | null; readonly poolDefinitionId: string | null; }",
    "function deepFreeze<T>(value: T): T { if (value && typeof value === 'object') { Object.freeze(value); for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child); } return value; }",
    `export const DEX_CATALOG_VERSION = ${q(model.version)} as const;`,
    `export const DEX_CATALOG_AS_OF_DATE = ${q(model.asOfDate)} as const;`,
    `export const DEX_CATALOG_CONTENT_DIGEST = ${q(model.contentDigest)} as const;`,
    `export const DEX_CHAIN_IDS = /* @__PURE__ */ deepFreeze(${jsonLiteral(model.chainIds)} as const);`,
    `export const dexes = /* @__PURE__ */ deepFreeze(${jsonLiteral(dexGroups)} as const);`,
    `export const pools = /* @__PURE__ */ deepFreeze(${jsonLiteral(poolGroups)} as const);`,
    `export const DEX_DEPLOYMENTS: ReadonlyArray<Readonly<DexDeployment>> = /* @__PURE__ */ deepFreeze(${jsonLiteral(model.dexDeployments)});`,
    `export const POOL_DEFINITIONS: ReadonlyArray<Readonly<PoolDefinition>> = /* @__PURE__ */ deepFreeze(${jsonLiteral(model.poolDefinitions)});`,
    `export const NATIVE_WRAP_DEFINITIONS: ReadonlyArray<Readonly<NativeWrapDefinition>> = /* @__PURE__ */ deepFreeze(${jsonLiteral(model.nativeWrapDefinitions)});`,
    "export const DEX_ALIASES: ReadonlyArray<Readonly<DexAlias>> = /* @__PURE__ */ (() => deepFreeze([",
    ...aliases,
    "]) as ReadonlyArray<Readonly<DexAlias>>)();",
    "",
  ].join("\n");
}

function renderRust(model) {
  const chains = Object.entries(model.chainIds).map(([key, value]) => `    (${rustString(key)}, ${rustString(value)}),`).join("\n");
  const dexGroups = groupedAliases(model, "dexDeploymentId");
  const poolGroups = groupedAliases(model, "poolDefinitionId");
  const dexes = model.dexDeployments.map((entry) => [
    "    DexDeployment {",
    `        dex_deployment_id: ${rustString(entry.dexDeploymentId)},`,
    `        protocol_id: ${rustString(entry.protocolId)},`,
    `        name: ${rustString(entry.name)},`,
    `        chain_id: ${rustString(entry.chainId)},`,
    `        program_address: ${rustString(entry.programAddress)},`,
    `        adapter_kind: ${rustString(entry.adapterKind)},`,
    `        status: ${rustString(entry.status)},`,
    `        replaced_by_dex_deployment_id: ${rustOption(entry.replacedByDexDeploymentId)},`,
    "    },",
  ].join("\n")).join("\n");
  const pools = model.poolDefinitions.map((entry) => [
    "    PoolDefinition {",
    `        pool_definition_id: ${rustString(entry.poolDefinitionId)},`,
    `        dex_deployment_id: ${rustString(entry.dexDeploymentId)},`,
    `        chain_id: ${rustString(entry.chainId)},`,
    `        address: ${rustString(entry.address)},`,
    `        token0_deployment_id: ${rustString(entry.token0DeploymentId)},`,
    `        token1_deployment_id: ${rustString(entry.token1DeploymentId)},`,
    "        adapter: PoolAdapter {",
    `            kind: ${rustString(entry.adapter.kind)},`,
    `            fee_numerator: ${rustOption(entry.adapter.feeNumerator)},`,
    `            fee_denominator: ${rustOption(entry.adapter.feeDenominator)},`,
    "        },",
    `        status: ${rustString(entry.status)},`,
    `        replaced_by_pool_definition_id: ${rustOption(entry.replacedByPoolDefinitionId)},`,
    "    },",
  ].join("\n")).join("\n");
  const wraps = model.nativeWrapDefinitions.map((entry) => [
    "    NativeWrapDefinition {",
    `        native_wrap_definition_id: ${rustString(entry.nativeWrapDefinitionId)},`,
    `        chain_id: ${rustString(entry.chainId)},`,
    `        native_token_deployment_id: ${rustString(entry.nativeTokenDeploymentId)},`,
    `        wrapped_token_deployment_id: ${rustString(entry.wrappedTokenDeploymentId)},`,
    `        status: ${rustString(entry.status)},`,
    "    },",
  ].join("\n")).join("\n");
  const aliases = model.aliases.map((entry) => [
    "    DexAlias {",
    `        namespace: ${rustString(entry.namespace)},`,
    `        name: ${rustString(entry.name)},`,
    `        dex_deployment_id: ${entry.dexDeploymentId === null ? "None" : `Some(${dexAliasReference(entry, "rust")})`},`,
    `        pool_definition_id: ${entry.poolDefinitionId === null ? "None" : `Some(${dexAliasReference(entry, "rust")})`},`,
    "    },",
  ].join("\n")).join("\n");
  const dexModules = Object.entries(dexGroups).flatMap(([namespace, entries]) => [
    `    pub mod ${namespace === "avalancheC" ? "avalanche_c" : namespace} {`,
    ...Object.entries(entries).map(([name, id]) => `        pub const ${name}: &str = ${rustString(id)};`),
    "    }",
  ]);
  const poolModules = Object.entries(poolGroups).flatMap(([namespace, entries]) => [
    `    pub mod ${namespace === "avalancheC" ? "avalanche_c" : namespace} {`,
    ...Object.entries(entries).map(([name, id]) => `        pub const ${name}: &str = ${rustString(id)};`),
    "    }",
  ]);
  return formatRustSource([
    "// Generated by registry/generate-dex-catalog.mjs. Do not edit.",
    "",
    "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
    "pub struct DexDeployment {",
    "    pub dex_deployment_id: &'static str,",
    "    pub protocol_id: &'static str,",
    "    pub name: &'static str,",
    "    pub chain_id: &'static str,",
    "    pub program_address: &'static str,",
    "    pub adapter_kind: &'static str,",
    "    pub status: &'static str,",
    "    pub replaced_by_dex_deployment_id: Option<&'static str>,",
    "}",
    "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
    "pub struct PoolAdapter {",
    "    pub kind: &'static str,",
    "    pub fee_numerator: Option<&'static str>,",
    "    pub fee_denominator: Option<&'static str>,",
    "}",
    "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
    "pub struct PoolDefinition {",
    "    pub pool_definition_id: &'static str,",
    "    pub dex_deployment_id: &'static str,",
    "    pub chain_id: &'static str,",
    "    pub address: &'static str,",
    "    pub token0_deployment_id: &'static str,",
    "    pub token1_deployment_id: &'static str,",
    "    pub adapter: PoolAdapter,",
    "    pub status: &'static str,",
    "    pub replaced_by_pool_definition_id: Option<&'static str>,",
    "}",
    "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
    "pub struct NativeWrapDefinition {",
    "    pub native_wrap_definition_id: &'static str,",
    "    pub chain_id: &'static str,",
    "    pub native_token_deployment_id: &'static str,",
    "    pub wrapped_token_deployment_id: &'static str,",
    "    pub status: &'static str,",
    "}",
    "#[derive(Debug, Clone, Copy, PartialEq, Eq)]",
    "pub struct DexAlias {",
    "    pub namespace: &'static str,",
    "    pub name: &'static str,",
    "    pub dex_deployment_id: Option<&'static str>,",
    "    pub pool_definition_id: Option<&'static str>,",
    "}",
    "",
    `pub const DEX_CATALOG_VERSION: &str = ${rustString(model.version)};`,
    `pub const DEX_CATALOG_AS_OF_DATE: &str = ${rustString(model.asOfDate)};`,
    `pub const DEX_CATALOG_CONTENT_DIGEST: &str =\n    ${rustString(model.contentDigest)};`,
    `pub const DEX_CHAIN_IDS: &[(&str, &str)] = &[\n${chains}\n];`,
    "pub mod dexes {",
    ...dexModules,
    "}",
    "",
    "pub mod pools {",
    ...poolModules,
    "}",
    `pub const DEX_DEPLOYMENTS: &[DexDeployment] = &[\n${dexes}\n];`,
    `pub const POOL_DEFINITIONS: &[PoolDefinition] = &[\n${pools}\n];`,
    `pub const NATIVE_WRAP_DEFINITIONS: &[NativeWrapDefinition] = &[\n${wraps}\n];`,
    `pub const DEX_ALIASES: &[DexAlias] = &[\n${aliases}\n];`,
    "",
  ].join("\n"));
}

function renderPython(model) {
  const dexGroups = groupedAliases(model, "dexDeploymentId");
  const poolGroups = groupedAliases(model, "poolDefinitionId");
  const dexes = model.dexDeployments.map((entry) => [
    "    DexDeployment(",
    `        dex_deployment_id=${q(entry.dexDeploymentId)},`,
    `        protocol_id=${q(entry.protocolId)},`,
    `        name=${q(entry.name)},`,
    `        chain_id=${q(entry.chainId)},`,
    `        program_address=${q(entry.programAddress)},`,
    `        adapter_kind=${q(entry.adapterKind)},`,
    `        status=${q(entry.status)},`,
    `        replaced_by_dex_deployment_id=${pythonLiteral(entry.replacedByDexDeploymentId)},`,
    "    ),",
  ].join("\n")).join("\n");
  const pools = model.poolDefinitions.map((entry) => [
    "    PoolDefinition(",
    `        pool_definition_id=${q(entry.poolDefinitionId)},`,
    `        dex_deployment_id=${q(entry.dexDeploymentId)},`,
    `        chain_id=${q(entry.chainId)},`,
    `        address=${q(entry.address)},`,
    `        token0_deployment_id=${q(entry.token0DeploymentId)},`,
    `        token1_deployment_id=${q(entry.token1DeploymentId)},`,
    "        adapter=PoolAdapter(",
    `            kind=${q(entry.adapter.kind)},`,
    `            fee_numerator=${pythonLiteral(entry.adapter.feeNumerator)},`,
    `            fee_denominator=${pythonLiteral(entry.adapter.feeDenominator)},`,
    "        ),",
    `        status=${q(entry.status)},`,
    `        replaced_by_pool_definition_id=${pythonLiteral(entry.replacedByPoolDefinitionId)},`,
    "    ),",
  ].join("\n")).join("\n");
  const wraps = model.nativeWrapDefinitions.map((entry) => [
    "    NativeWrapDefinition(",
    `        native_wrap_definition_id=${q(entry.nativeWrapDefinitionId)},`,
    `        chain_id=${q(entry.chainId)},`,
    `        native_token_deployment_id=${q(entry.nativeTokenDeploymentId)},`,
    `        wrapped_token_deployment_id=${q(entry.wrappedTokenDeploymentId)},`,
    `        status=${q(entry.status)},`,
    "    ),",
  ].join("\n")).join("\n");
  const aliases = model.aliases.map((entry) => [
    "    DexAlias(",
    `        namespace=${q(entry.namespace)},`,
    `        name=${q(entry.name)},`,
    `        dex_deployment_id=${entry.dexDeploymentId === null ? "None" : dexAliasReference(entry, "python")},`,
    `        pool_definition_id=${entry.poolDefinitionId === null ? "None" : dexAliasReference(entry, "python")},`,
    "    ),",
  ].join("\n")).join("\n");
  const aliasModels = (groups, rootName, itemName) => {
    const lines = [];
    for (const [namespace, entries] of Object.entries(groups)) {
      const className = `_${namespace === "avalancheC" ? "AvalancheC" : namespace[0].toUpperCase() + namespace.slice(1)}${itemName}`;
      lines.push(`class ${className}(NamedTuple):`);
      for (const name of Object.keys(entries)) lines.push(`    ${name}: str`);
      lines.push("");
    }
    const rootClass = `_${rootName}`;
    lines.push(`class ${rootClass}(NamedTuple):`);
    for (const namespace of Object.keys(groups)) lines.push(`    ${namespace === "avalancheC" ? "avalanche_c" : namespace}: _${namespace === "avalancheC" ? "AvalancheC" : namespace[0].toUpperCase() + namespace.slice(1)}${itemName}`);
    lines.push("", `${rootName.toLowerCase()} = ${rootClass}(`);
    for (const [namespace, entries] of Object.entries(groups)) {
      const className = `_${namespace === "avalancheC" ? "AvalancheC" : namespace[0].toUpperCase() + namespace.slice(1)}${itemName}`;
      lines.push(`    ${namespace === "avalancheC" ? "avalanche_c" : namespace}=${className}(`);
      for (const [name, id] of Object.entries(entries)) lines.push(`        ${name}=${q(id)},`);
      lines.push("    ),");
    }
    lines.push(")", `${rootName.toUpperCase()} = ${rootName.toLowerCase()}`, "");
    return lines;
  };
  return [
    "# Generated by registry/generate-dex-catalog.mjs. Do not edit.",
    "from __future__ import annotations",
    "",
    "from types import MappingProxyType",
    "from typing import NamedTuple",
    "",
    "",
    "class DexDeployment(NamedTuple):\n    dex_deployment_id: str\n    protocol_id: str\n    name: str\n    chain_id: str\n    program_address: str\n    adapter_kind: str\n    status: str\n    replaced_by_dex_deployment_id: str | None",
    "",
    "class PoolAdapter(NamedTuple):\n    kind: str\n    fee_numerator: str | None\n    fee_denominator: str | None",
    "",
    "class PoolDefinition(NamedTuple):\n    pool_definition_id: str\n    dex_deployment_id: str\n    chain_id: str\n    address: str\n    token0_deployment_id: str\n    token1_deployment_id: str\n    adapter: PoolAdapter\n    status: str\n    replaced_by_pool_definition_id: str | None",
    "",
    "class NativeWrapDefinition(NamedTuple):\n    native_wrap_definition_id: str\n    chain_id: str\n    native_token_deployment_id: str\n    wrapped_token_deployment_id: str\n    status: str",
    "",
    "class DexAlias(NamedTuple):\n    namespace: str\n    name: str\n    dex_deployment_id: str | None\n    pool_definition_id: str | None",
    "",
    `DEX_CATALOG_VERSION = ${q(model.version)}`,
    `DEX_CATALOG_AS_OF_DATE = ${q(model.asOfDate)}`,
    `DEX_CATALOG_CONTENT_DIGEST = ${q(model.contentDigest)}`,
    "DEX_CHAIN_IDS = MappingProxyType({",
    `    "ethereum": ${q(model.chainIds.ethereum)},`,
    `    "solana": ${q(model.chainIds.solana)},`,
    `    "avalancheC": ${q(model.chainIds.avalancheC)},`,
    "})",
    ...aliasModels(dexGroups, "Dexes", "Dexes"),
    ...aliasModels(poolGroups, "Pools", "Pools"),
    `DEX_DEPLOYMENTS = (\n${dexes}\n)`,
    `POOL_DEFINITIONS = (\n${pools}\n)`,
    `NATIVE_WRAP_DEFINITIONS = (\n${wraps}\n)`,
    `DEX_ALIASES = (\n${aliases}\n)`,
    "",
  ].join("\n");
}

function goString(value) {
  return JSON.stringify(String(value));
}

function goPointer(value) {
  return value === null ? "nil" : `dexString(${goString(value)})`;
}

function formatGoSource(source) {
  const lines = source.split("\n").map((line) => {
    const spaces = line.match(/^ */u)?.[0].length ?? 0;
    return spaces > 0 && spaces % 4 === 0 ? `${"\t".repeat(spaces / 4)}${line.slice(spaces)}` : line;
  });
  let index = 0;
  while (index < lines.length) {
    if (/^type [A-Za-z_][A-Za-z0-9_]* struct \{$/u.test(lines[index])) {
      const end = lines.indexOf("}", index + 1);
      if (end > index) {
        const fields = lines.slice(index + 1, end).map((line, offset) => {
          const match = line.match(/^(\t+)([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/u);
          return match ? { line: index + 1 + offset, indent: match[1], name: match[2], type: match[3] } : null;
        });
        if (fields.every(Boolean)) {
          const max = Math.max(...fields.map((field) => field.name.length));
          for (const field of fields) lines[field.line] = `${field.indent}${field.name}${" ".repeat(max - field.name.length + 1)}${field.type}`;
        }
      }
    }
    index += 1;
  }
  const mapStart = lines.findIndex((line) => line === "\treturn map[string]string{");
  if (mapStart !== -1) {
    const mapEnd = lines.findIndex((line, lineIndex) => lineIndex > mapStart && line === "\t}");
    const entries = lines.slice(mapStart + 1, mapEnd).map((line, offset) => {
      const match = line.match(/^(\t+)"([^"]+)":\s+(.+),$/u);
      return match ? { line: mapStart + 1 + offset, indent: match[1], key: match[2], value: match[3] } : null;
    });
    if (mapEnd > mapStart && entries.every(Boolean)) {
      const max = Math.max(...entries.map((entry) => entry.key.length));
      for (const entry of entries) lines[entry.line] = `${entry.indent}"${entry.key}":${" ".repeat(max - entry.key.length + 1)}${entry.value},`;
    }
  }
  return lines.join("\n");
}

function renderGo(model) {
  const dexes = model.dexDeployments.map((entry) => `\t\t{DexDeploymentID: ${goString(entry.dexDeploymentId)}, ProtocolID: ${goString(entry.protocolId)}, Name: ${goString(entry.name)}, ChainID: ${goString(entry.chainId)}, ProgramAddress: ${goString(entry.programAddress)}, AdapterKind: ${goString(entry.adapterKind)}, Status: ${goString(entry.status)}, ReplacedByDexDeploymentID: ${goPointer(entry.replacedByDexDeploymentId)}},`).join("\n");
  const pools = model.poolDefinitions.map((entry) => `\t\t{PoolDefinitionID: ${goString(entry.poolDefinitionId)}, DexDeploymentID: ${goString(entry.dexDeploymentId)}, ChainID: ${goString(entry.chainId)}, Address: ${goString(entry.address)}, Token0DeploymentID: ${goString(entry.token0DeploymentId)}, Token1DeploymentID: ${goString(entry.token1DeploymentId)}, Adapter: PoolAdapter{Kind: ${goString(entry.adapter.kind)}, FeeNumerator: ${goPointer(entry.adapter.feeNumerator)}, FeeDenominator: ${goPointer(entry.adapter.feeDenominator)}}, Status: ${goString(entry.status)}, ReplacedByPoolDefinitionID: ${goPointer(entry.replacedByPoolDefinitionId)}},`).join("\n");
  const wraps = model.nativeWrapDefinitions.map((entry) => `\t\t{NativeWrapDefinitionID: ${goString(entry.nativeWrapDefinitionId)}, ChainID: ${goString(entry.chainId)}, NativeTokenDeploymentID: ${goString(entry.nativeTokenDeploymentId)}, WrappedTokenDeploymentID: ${goString(entry.wrappedTokenDeploymentId)}, Status: ${goString(entry.status)}},`).join("\n");
  const aliases = model.aliases.map((entry) => `\t\t{Namespace: ${goString(entry.namespace)}, Name: ${goString(entry.name)}, DexDeploymentID: ${entry.dexDeploymentId === null ? "nil" : `dexString(${dexAliasReference(entry, "go")})`}, PoolDefinitionID: ${entry.poolDefinitionId === null ? "nil" : `dexString(${dexAliasReference(entry, "go")})`}},`).join("\n");
  const chains = Object.entries(model.chainIds).map(([key, value]) => `\t\t${goString(key)}: ${goString(value)},`).join("\n");
  const aliasConstants = model.aliases.map((entry) => {
    const namespace = entry.namespace === "avalancheC" ? "AvalancheC" : entry.namespace[0].toUpperCase() + entry.namespace.slice(1);
    const prefix = entry.dexDeploymentId === null ? "Pool" : "Dex";
    const value = entry.dexDeploymentId ?? entry.poolDefinitionId;
    return `const ${prefix}${namespace}${entry.name} = ${goString(value)}`;
  });
  return formatGoSource([
    "// Generated by registry/generate-dex-catalog.mjs. Do not edit.",
    "",
    "package erpc",
    "",
    "func dexString(value string) *string { return &value }",
    "",
    "type DexDeployment struct {",
    "    DexDeploymentID string",
    "    ProtocolID string",
    "    Name string",
    "    ChainID string",
    "    ProgramAddress string",
    "    AdapterKind string",
    "    Status string",
    "    ReplacedByDexDeploymentID *string",
    "}",
    "type PoolAdapter struct {",
    "    Kind string",
    "    FeeNumerator *string",
    "    FeeDenominator *string",
    "}",
    "type PoolDefinition struct {",
    "    PoolDefinitionID string",
    "    DexDeploymentID string",
    "    ChainID string",
    "    Address string",
    "    Token0DeploymentID string",
    "    Token1DeploymentID string",
    "    Adapter PoolAdapter",
    "    Status string",
    "    ReplacedByPoolDefinitionID *string",
    "}",
    "type NativeWrapDefinition struct {",
    "    NativeWrapDefinitionID string",
    "    ChainID string",
    "    NativeTokenDeploymentID string",
    "    WrappedTokenDeploymentID string",
    "    Status string",
    "}",
    "type DexAlias struct {",
    "    Namespace string",
    "    Name string",
    "    DexDeploymentID *string",
    "    PoolDefinitionID *string",
    "}",
    "",
    `const DexCatalogVersion = ${goString(model.version)}`,
    `const DexCatalogAsOfDate = ${goString(model.asOfDate)}`,
    `const DexCatalogContentDigest = ${goString(model.contentDigest)}`,
    "",
    `func DexChainIDs() map[string]string {\n\treturn map[string]string{\n${chains}\n\t}\n}`,
    `func DexDeployments() []DexDeployment {\n\treturn []DexDeployment{\n${dexes}\n\t}\n}`,
    `func PoolDefinitions() []PoolDefinition {\n\treturn []PoolDefinition{\n${pools}\n\t}\n}`,
    `func NativeWrapDefinitions() []NativeWrapDefinition {\n\treturn []NativeWrapDefinition{\n${wraps}\n\t}\n}`,
    `func DexAliases() []DexAlias {\n\treturn []DexAlias{\n${aliases}\n\t}\n}`,
    "",
    ...aliasConstants,
    "",
  ].join("\n"));
}

function renderRuby(model) {
  const dexGroups = groupedAliases(model, "dexDeploymentId");
  const poolGroups = groupedAliases(model, "poolDefinitionId");
  const frozenRecord = (value) => `${rubyLiteral(value)}.freeze`;
  const frozenPool = (value) => `{ ${Object.entries(value).map(([key, child]) => key === "adapter"
    ? `adapter: ${rubyLiteral(child)}.freeze`
    : `${snake(key)}: ${rubyLiteral(child)}`).join(", ")} }.freeze`;
  const rubyAliasHash = (entries) => `{ ${Object.entries(entries).map(([name, id]) => `:${name} => ${rubyLiteral(id)}`).join(", ")} }.freeze`;
  const dexModules = ["ethereum", "solana", "avalancheC"].map((namespace) => {
    const constant = namespace === "avalancheC" ? "AvalancheC" : namespace[0].toUpperCase() + namespace.slice(1);
    return `    ${constant} = ${rubyAliasHash(dexGroups[namespace])}`;
  });
  const poolModules = ["ethereum", "solana", "avalancheC"].map((namespace) => {
    const constant = namespace === "avalancheC" ? "AvalancheC" : namespace[0].toUpperCase() + namespace.slice(1);
    return `    ${constant} = ${rubyAliasHash(poolGroups[namespace])}`;
  });
  const aliases = model.aliases.map((entry) => `{ namespace: ${rubyLiteral(entry.namespace)}, name: ${rubyLiteral(entry.name)}, dex_deployment_id: ${entry.dexDeploymentId === null ? "nil" : dexAliasReference(entry, "ruby")}, pool_definition_id: ${entry.poolDefinitionId === null ? "nil" : dexAliasReference(entry, "ruby")} }.freeze`).join(", ");
  return [
    "# frozen_string_literal: true",
    "",
    "# Generated by registry/generate-dex-catalog.mjs. Do not edit.",
    "",
    "module ERPC",
    "  module Dexes",
    ...dexModules,
    "  end",
    "",
    "  module Pools",
    ...poolModules,
    "  end",
    "",
    "  module DexCatalogData",
    `    DEX_CATALOG_VERSION = ${rubyLiteral(model.version)}`,
    `    DEX_CATALOG_AS_OF_DATE = ${rubyLiteral(model.asOfDate)}`,
    `    DEX_CATALOG_CONTENT_DIGEST = ${rubyLiteral(model.contentDigest)}`,
    `    DEX_CHAIN_IDS = ${rubyLiteral(model.chainIds)}.freeze`,
    `    DEX_DEPLOYMENTS = [${model.dexDeployments.map(frozenRecord).join(", ")}].freeze`,
    `    POOL_DEFINITIONS = [${model.poolDefinitions.map(frozenPool).join(", ")}].freeze`,
    `    NATIVE_WRAP_DEFINITIONS = [${model.nativeWrapDefinitions.map(frozenRecord).join(", ")}].freeze`,
    `    DEX_ALIASES = [${aliases}].freeze`,
    "  end",
    "end",
    "",
  ].join("\n");
}

export const RENDERERS = Object.freeze({
  typescript: renderTypeScript,
  rust: renderRust,
  python: renderPython,
  go: renderGo,
  ruby: renderRuby,
});

export function renderLanguage(language, catalog = CATALOG, options = {}) {
  if (!Object.hasOwn(RENDERERS, language)) fail(`unknown language ${language}; expected ${LANGUAGES.join(", ")}`);
  const referencedTokenCatalog = options?.tokenCatalog ?? (options?.deployments && options?.assets ? options : tokenCatalog);
  validateCatalog(catalog, { tokenCatalog: referencedTokenCatalog });
  return RENDERERS[language](dataModel(catalog, { tokenCatalog: referencedTokenCatalog }));
}

function outputPath(language) {
  const relativePath = OUTPUTS[language];
  if (typeof relativePath !== "string" || path.isAbsolute(relativePath)) fail(`output path for ${language} must be repository-relative`);
  const absolutePath = path.resolve(REPOSITORY_DIRECTORY, relativePath);
  const prefix = `${REPOSITORY_DIRECTORY}${path.sep}`;
  if (!absolutePath.startsWith(prefix)) fail(`output path for ${language} escapes the repository`);
  return absolutePath;
}

function usage() {
  return [
    "Usage:",
    "  node registry/generate-dex-catalog.mjs --language <typescript|rust|python|go|ruby>",
    "  node registry/generate-dex-catalog.mjs --check --language <all|typescript|rust|python|go|ruby>",
    "",
    "Options:",
    "  --language <language>  select exactly one generated data file, or all with --check",
    "  --check                compare generated bytes without writing",
    "  --previous <file>      validate immutable IDs and alias history against a snapshot",
    "  --help                 show this help",
  ].join("\n");
}

function parseArguments(argumentsList) {
  const options = { check: false, help: false, language: null, previous: null };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--check") {
      if (options.check) fail("--check may be provided only once");
      options.check = true;
      continue;
    }
    if (argument === "--help") {
      if (options.help) fail("--help may be provided only once");
      options.help = true;
      continue;
    }
    if (argument === "--language") {
      if (options.language !== null) fail("--language may be provided only once");
      const language = argumentsList[index + 1];
      if (language === undefined || language.startsWith("--")) fail("--language requires a value");
      options.language = language;
      index += 1;
      continue;
    }
    if (argument === "--previous") {
      if (options.previous !== null) fail("--previous may be provided only once");
      const previous = argumentsList[index + 1];
      if (previous === undefined || previous.startsWith("--")) fail("--previous requires a file path");
      options.previous = previous;
      index += 1;
      continue;
    }
    if (argument.startsWith("--")) fail(`unknown option ${argument}`);
    fail(`unexpected argument ${argument}`);
  }
  if (options.help) {
    if (options.check || options.language !== null || options.previous !== null) fail("--help cannot be combined with other options");
    return options;
  }
  if (options.language === null) fail("--language is required");
  if (!options.check && options.language === "all") fail("--language all is supported only with --check; generation writes one language at a time");
  if (!options.check && !LANGUAGES.includes(options.language)) fail(`unknown language ${options.language}; expected ${LANGUAGES.join(", ")}`);
  if (options.check && options.language !== "all" && !LANGUAGES.includes(options.language)) fail(`unknown language ${options.language}; expected all or ${LANGUAGES.join(", ")}`);
  return options;
}

async function readPrevious(previousPath) {
  const absolutePath = path.resolve(process.cwd(), previousPath);
  let source;
  try { source = await readFile(absolutePath, "utf8"); } catch (error) { fail(`cannot read --previous ${previousPath}: ${error.message}`); }
  let previous;
  try { previous = JSON.parse(source); } catch (error) { fail(`cannot parse --previous ${previousPath} as JSON: ${error.message}`); }
  try { compareHistory(CATALOG, previous); } catch (error) { fail(`--previous ${previousPath} is not an immutable catalog history: ${error.message}`); }
}

async function ensureParentDirectoryExists(targetPath, language) {
  try {
    const parent = await stat(path.dirname(targetPath));
    if (!parent.isDirectory()) fail(`target parent for ${language} is not a directory`);
  } catch (error) {
    if (error?.code === "ENOENT") fail(`target parent for ${language} does not exist: ${path.dirname(targetPath)}`);
    throw error;
  }
}

async function checkLanguage(language) {
  const targetPath = outputPath(language);
  let actual;
  try { actual = await readFile(targetPath); } catch (error) {
    if (error?.code === "ENOENT") fail(`generated ${language} file is missing: ${path.relative(REPOSITORY_DIRECTORY, targetPath)}`);
    fail(`cannot read generated ${language} file: ${error.message}`);
  }
  const expected = Buffer.from(renderLanguage(language), "utf8");
  if (!actual.equals(expected)) fail(`generated ${language} file differs from the canonical renderer`);
  return `${language}: OK (${expected.length} bytes)`;
}

async function writeLanguage(language) {
  const targetPath = outputPath(language);
  await ensureParentDirectoryExists(targetPath, language);
  const expected = Buffer.from(renderLanguage(language), "utf8");
  let actual = null;
  try { actual = await readFile(targetPath); } catch (error) { if (error?.code !== "ENOENT") fail(`cannot read existing ${language} file: ${error.message}`); }
  if (actual?.equals(expected)) return `${language}: unchanged (${expected.length} bytes)`;
  try { await writeFile(targetPath, expected); } catch (error) { fail(`cannot write generated ${language} file: ${error.message}`); }
  return `${language}: wrote ${expected.length} bytes`;
}

export async function run(argumentsList = process.argv.slice(2)) {
  const options = parseArguments(argumentsList);
  if (options.help) { process.stdout.write(`${usage()}\n`); return; }
  validateCatalog(CATALOG);
  if (options.previous !== null) await readPrevious(options.previous);
  if (options.check) {
    const languages = options.language === "all" ? LANGUAGES : [options.language];
    const results = [];
    for (const language of languages) results.push(await checkLanguage(language));
    process.stdout.write(`${results.join("\n")}\n`);
    return;
  }
  process.stdout.write(`${await writeLanguage(options.language)}\n`);
}

const invokedPath = process.argv[1] === undefined ? null : pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedPath !== null && import.meta.url === invokedPath) {
  run().catch((error) => {
    process.stderr.write(`generate-dex-catalog: ${error.message}\n`);
    process.exitCode = 1;
  });
}
