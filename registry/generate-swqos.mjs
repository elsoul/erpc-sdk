#!/usr/bin/env node

import { readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const REGISTRY_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const REPOSITORY_DIRECTORY = path.dirname(REGISTRY_DIRECTORY);

export const SOURCE_PATH = "registry/swqos.json";
export const OUTPUTS = Object.freeze({
  rust: "packages/rust/src/generated/swqos.rs",
  go: "packages/go/swqos/data_generated.go",
  python: "packages/python/src/erpc_sdk/_swqos_data.py",
  typescript: "packages/typescript-swqos/src/generated/swqos.ts",
});
export const LANGUAGES = Object.freeze(Object.keys(OUTPUTS));

export const REGION_IDS = Object.freeze(["frankfurt", "amsterdam", "london", "ny", "tokyo", "singapore"]);
const SOURCE_KINDS = new Set(["provider-dashboard", "provider-reference-client", "provider-documentation", "measurement"]);
const PROVIDER_ID = /^[a-z][a-z0-9_]*$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const IPV4_SOCKET = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/u;

function fail(message) {
  throw new Error(message);
}

function requireObject(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be an object`);
  return value;
}

function requireKeys(value, keys, label) {
  requireObject(value, label);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.join(",") !== expected.join(",")) fail(`${label} must have exactly the keys ${expected.join(", ")}; found ${actual.join(", ")}`);
}

function requireSourced(entry, label, sources, check) {
  requireObject(entry, label);
  const hasNote = Object.prototype.hasOwnProperty.call(entry, "note");
  requireKeys(entry, hasNote ? ["value", "source", "note"] : ["value", "source"], label);
  if (hasNote) requireString(entry.note, `${label}.note`);
  if (!Object.prototype.hasOwnProperty.call(sources, entry.source)) fail(`${label}.source names an unknown source ${entry.source}`);
  check(entry.value, `${label}.value`);
  return entry.value;
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) fail(`${label} must be a non-empty string`);
}

function requirePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) fail(`${label} must be a non-negative integer`);
}

function requireSocketAddress(value, label) {
  requireString(value, label);
  const match = IPV4_SOCKET.exec(value);
  if (match === null) fail(`${label} must be an IPv4 address with a port`);
  for (const octet of match.slice(1, 5)) if (Number(octet) > 255) fail(`${label} has an octet above 255`);
  const port = Number(match[5]);
  if (port < 1 || port > 65535) fail(`${label} has a port outside 1..65535`);
}

/** Validates the SWQoS Premium data file and returns it unchanged. */
export function validateSwqos(data) {
  requireKeys(data, ["schemaVersion", "provider", "product", "sources", "quic", "tip", "regions"], "swqos");
  if (data.schemaVersion !== 1) fail("swqos.schemaVersion must be 1");
  requireString(data.provider, "swqos.provider");
  if (!PROVIDER_ID.test(data.provider)) fail("swqos.provider must be lower-case letters, digits and underscores, starting with a letter");
  requireString(data.product, "swqos.product");
  requireObject(data.sources, "swqos.sources");
  for (const [name, source] of Object.entries(data.sources)) {
    requireKeys(source, ["kind", "evidence", "asOf"], `swqos.sources.${name}`);
    if (!SOURCE_KINDS.has(source.kind)) fail(`swqos.sources.${name}.kind is not a known source kind`);
    requireString(source.evidence, `swqos.sources.${name}.evidence`);
    if (!ISO_DATE.test(source.asOf)) fail(`swqos.sources.${name}.asOf must be YYYY-MM-DD`);
  }
  const sources = data.sources;
  const quic = data.quic;
  requireKeys(quic, ["alpn", "serverName", "limits", "transportParameters"], "swqos.quic");
  requireSourced(quic.alpn, "swqos.quic.alpn", sources, requireString);
  requireSourced(quic.serverName, "swqos.quic.serverName", sources, requireString);
  requireKeys(quic.limits, ["maxStreamBytes", "maxConcurrentUniStreams", "connectionsPerMinutePerIdentity"], "swqos.quic.limits");
  for (const [name, entry] of Object.entries(quic.limits)) requireSourced(entry, `swqos.quic.limits.${name}`, sources, requirePositiveInteger);
  requireKeys(quic.transportParameters, ["maxIdleTimeoutMs", "initialMaxStreamDataUni", "initialMaxStreamsUni", "initialMaxStreamsBidi"], "swqos.quic.transportParameters");
  for (const [name, entry] of Object.entries(quic.transportParameters)) requireSourced(entry, `swqos.quic.transportParameters.${name}`, sources, requirePositiveInteger);
  if (quic.limits.maxStreamBytes.value < 1232) fail("swqos.quic.limits.maxStreamBytes must hold at least one legacy transaction (1232 bytes)");
  if (quic.limits.connectionsPerMinutePerIdentity.value < 1) fail("swqos.quic.limits.connectionsPerMinutePerIdentity must be at least 1");
  requireKeys(data.tip, ["minLamports", "recipients"], "swqos.tip");
  requireSourced(data.tip.minLamports, "swqos.tip.minLamports", sources, requireLamports);
  requireSourced(data.tip.recipients, "swqos.tip.recipients", sources, requireTipRecipients);
  if (!Array.isArray(data.regions)) fail("swqos.regions must be an array");
  const ids = data.regions.map((region) => region?.region);
  if (ids.join(",") !== REGION_IDS.join(",")) fail(`swqos.regions must list exactly ${REGION_IDS.join(", ")} in that order`);
  const codes = new Set();
  data.regions.forEach((region, index) => {
    const label = `swqos.regions[${index}]`;
    requireKeys(region, ["region", "code", "quicAddress"], label);
    if (!/^[A-Z]{2,3}$/u.test(region.code)) fail(`${label}.code must be two or three upper-case letters`);
    if (codes.has(region.code)) fail(`${label}.code ${region.code} is duplicated`);
    codes.add(region.code);
    requireSourced(region.quicAddress, `${label}.quicAddress`, sources, requireSocketAddress);
  });
  return data;
}

/** Decodes base58 text into bytes, or returns null when a character is outside the alphabet. */
export function decodeBase58(text) {
  let value = 0n;
  for (const character of text) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes = [];
  for (; value > 0n; value >>= 8n) bytes.unshift(Number(value & 0xffn));
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros += 1;
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes]);
}

/** Encodes bytes as base58 text. */
export function encodeBase58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let text = "";
  for (; value > 0n; value /= 58n) text = BASE58_ALPHABET[Number(value % 58n)] + text;
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros += 1;
  return "1".repeat(zeros) + text;
}

function requireTipRecipients(value, label) {
  if (!Array.isArray(value) || value.length === 0) fail(`${label} must be a non-empty array`);
  const seen = new Set();
  value.forEach((address, index) => {
    const entry = `${label}[${index}]`;
    requireString(address, entry);
    const bytes = decodeBase58(address);
    if (bytes === null) fail(`${entry} is not base58`);
    if (bytes.length !== 32) fail(`${entry} must decode to exactly 32 bytes`);
    if (encodeBase58(bytes) !== address) fail(`${entry} is not the canonical base58 form`);
    if (seen.has(address)) fail(`${entry} is a duplicate of an earlier recipient`);
    seen.add(address);
  });
}

function requireLamports(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) fail(`${label} must be a positive safe integer`);
}

function newestAsOf(data, names) {
  return [...new Set(names.map((name) => data.sources[name].asOf))].sort().at(-1);
}

// DATA_AS_OF dates the entry addresses and limits, so only the sources they name count.
function entryAsOf(data) {
  const quic = data.quic;
  return newestAsOf(data, [
    quic.alpn,
    quic.serverName,
    ...Object.values(quic.limits),
    ...Object.values(quic.transportParameters),
    ...data.regions.map((region) => region.quicAddress),
  ].map((entry) => entry.source));
}

function tipAsOf(data) {
  return newestAsOf(data, [data.tip.minLamports.source, data.tip.recipients.source]);
}

function pascal(id) {
  return id === "ny" ? "Ny" : id[0].toUpperCase() + id.slice(1);
}

function providerVariant(id) {
  return id.split("_").map((part) => part[0].toUpperCase() + part.slice(1)).join("");
}

function rustString(value) {
  return JSON.stringify(value);
}

function rustInteger(value) {
  return String(value).replace(/\B(?=(\d{3})+$)/gu, "_");
}

/** Lays numbers out the way rustfmt packs a short array: as many per row as fit in the width. */
function rustNumberRows(numbers, indent, width) {
  const rows = [];
  let row = "";
  for (const number of numbers) {
    const item = `${number},`;
    if (row !== "" && indent + row.length + 1 + item.length > width) {
      rows.push(" ".repeat(indent) + row);
      row = item;
    } else {
      row = row === "" ? item : `${row} ${item}`;
    }
  }
  if (row !== "") rows.push(" ".repeat(indent) + row);
  return rows;
}

/** Renders the Rust module that carries the SWQoS Premium data. */
export function renderRust(data) {
  validateSwqos(data);
  const quic = data.quic;
  const variants = data.regions.map((region) => [
    `    /// \`${region.region}\` (entry code \`${region.code}\`).`,
    `    ${pascal(region.region)},`,
  ].join("\n")).join("\n");
  const all = data.regions.map((region) => `        SwqosRegion::${pascal(region.region)},`).join("\n");
  const asStr = data.regions.map((region) => `            Self::${pascal(region.region)} => ${rustString(region.region)},`).join("\n");
  const code = data.regions.map((region) => `            Self::${pascal(region.region)} => ${rustString(region.code)},`).join("\n");
  const address = data.regions.map((region) => `            Self::${pascal(region.region)} => ${rustString(region.quicAddress.value)},`).join("\n");
  const providerName = providerVariant(data.provider);
  const asOf = entryAsOf(data);
  const recipients = data.tip.recipients.value.map((address) => [
    "    TipRecipient {",
    `        address: ${rustString(address)},`,
    "        bytes: [",
    ...rustNumberRows(decodeBase58(address), 12, 99),
    "        ],",
    "    },",
  ].join("\n")).join("\n");
  return `// Generated by registry/generate-swqos.mjs from ${SOURCE_PATH}. Do not edit.

/// An SWQoS provider: the entry network a [\`Swqos\`](crate::swqos::Swqos) client connects to.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[non_exhaustive]
pub enum SwqosProvider {
    /// \`${data.provider}\`: the ERPC SWQoS Premium entries (the default).
    #[default]
    ${providerName},
}

impl SwqosProvider {
    /// The provider name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::${providerName} => ${rustString(data.provider)},
        }
    }
}

/// An SWQoS Premium entry region.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[non_exhaustive]
pub enum SwqosRegion {
${variants}
}

impl SwqosRegion {
    /// Every region in the data, in data order.
    pub const ALL: [SwqosRegion; ${data.regions.length}] = [
${all}
    ];

    /// The ERPC region name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
${asStr}
        }
    }

    /// The entry code for the region.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
${code}
        }
    }

    pub(crate) const fn default_quic_address(self) -> &'static str {
        match self {
${address}
        }
    }
}

/// A tip recipient for the \`${data.provider}\` provider: one Solana account address.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TipRecipient {
    address: &'static str,
    bytes: [u8; 32],
}

impl TipRecipient {
    /// The base58 account address.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        self.address
    }

    /// The 32 address bytes, for \`Pubkey::new_from_array\` and similar constructors.
    #[must_use]
    pub const fn to_bytes(self) -> [u8; 32] {
        self.bytes
    }
}

impl core::fmt::Display for TipRecipient {
    fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        formatter.write_str(self.address)
    }
}

pub(crate) const TIP_RECIPIENTS: [TipRecipient; ${data.tip.recipients.value.length}] = [
${recipients}
];
pub(crate) const MIN_TIP_LAMPORTS: u64 = ${rustInteger(data.tip.minLamports.value)};
pub(crate) const TIP_DATA_AS_OF: &str = ${rustString(tipAsOf(data))};

pub(crate) const DATA_AS_OF: &str = ${rustString(asOf)};
pub(crate) const ALPN: &[u8] = ${"b" + rustString(quic.alpn.value)};
pub(crate) const SERVER_NAME: &str = ${rustString(quic.serverName.value)};
pub(crate) const MAX_STREAM_BYTES: usize = ${quic.limits.maxStreamBytes.value};
pub(crate) const MAX_CONCURRENT_UNI_STREAMS: u32 = ${quic.limits.maxConcurrentUniStreams.value};
pub(crate) const CONNECTIONS_PER_MINUTE_PER_IDENTITY: usize = ${quic.limits.connectionsPerMinutePerIdentity.value};
pub(crate) const ENTRY_MAX_IDLE_TIMEOUT_MS: u64 = ${quic.transportParameters.maxIdleTimeoutMs.value};
`;
}

/** Renders the Go package file that carries the SWQoS Premium data. */
export function renderGo(data) {
  validateSwqos(data);
  const quic = data.quic;
  const providerName = providerVariant(data.provider);
  const names = data.regions.map((region) => pascal(region.region));
  const width = Math.max(...names.map((name) => name.length));
  const constants = data.regions.map((region, index) => `\t${names[index].padEnd(width)} Region = ${JSON.stringify(region.region)}`).join("\n");
  const all = names.map((name) => `\t\t${name},`).join("\n");
  const cases = (pick) => data.regions.map((region, index) => `\tcase ${names[index]}:\n\t\treturn ${JSON.stringify(pick(region))}`).join("\n");
  return `// Generated by registry/generate-swqos.mjs from ${SOURCE_PATH}. Do not edit.\n
package swqos

// Provider is an SWQoS provider.
type Provider string

// ${providerName} is the ${data.provider} provider.
const ${providerName} Provider = ${JSON.stringify(data.provider)}

// Region is an SWQoS Premium entry region.
type Region string

// The SWQoS Premium entry regions, in data order.
const (
${constants}
)

// AllRegions returns every region in data order. Each call returns a new slice.
func AllRegions() []Region {
	return []Region{
${all}
	}
}

// Code returns the entry code for the region, or "" for an unknown region.
func (r Region) Code() string {
	switch r {
${cases((region) => region.code)}
	}
	return ""
}

func (r Region) defaultQUICAddress() string {
	switch r {
${cases((region) => region.quicAddress.value)}
	}
	return ""
}

const (
	dataAsOf                        = ${JSON.stringify(entryAsOf(data))}
	tipDataAsOf                     = ${JSON.stringify(tipAsOf(data))}
	alpn                            = ${JSON.stringify(quic.alpn.value)}
	serverName                      = ${JSON.stringify(quic.serverName.value)}
	maxStreamBytes                  = ${quic.limits.maxStreamBytes.value}
	maxConcurrentUniStreams         = ${quic.limits.maxConcurrentUniStreams.value}
	connectionsPerMinutePerIdentity = ${quic.limits.connectionsPerMinutePerIdentity.value}
	entryMaxIdleTimeoutMs           = ${quic.transportParameters.maxIdleTimeoutMs.value}
)

const minTipLamports uint64 = ${data.tip.minLamports.value}

var tipRecipients = [...]string{
${data.tip.recipients.value.map((address) => `\t${JSON.stringify(address)},`).join("\n")}
}
`;
}

/** Renders the Python module that carries the SWQoS Premium data. */
export function renderPython(data) {
  validateSwqos(data);
  const quic = data.quic;
  const member = (id) => id.toUpperCase();
  const members = data.regions.map((region) => `    ${member(region.region)} = ${JSON.stringify(region.region)}`).join("\n");
  const table = (pick) => data.regions.map((region) => `        SwqosRegion.${member(region.region)}: ${JSON.stringify(pick(region))},`).join("\n");
  return `# Generated by registry/generate-swqos.mjs from ${SOURCE_PATH}. Do not edit.
from collections.abc import Mapping
from enum import StrEnum
from types import MappingProxyType


class SwqosProvider(StrEnum):
    ${member(data.provider)} = ${JSON.stringify(data.provider)}


class SwqosRegion(StrEnum):
${members}


REGION_CODES: Mapping[SwqosRegion, str] = MappingProxyType(
    {
${table((region) => region.code)}
    }
)

DEFAULT_QUIC_ADDRESSES: Mapping[SwqosRegion, str] = MappingProxyType(
    {
${table((region) => region.quicAddress.value)}
    }
)

DATA_AS_OF = ${JSON.stringify(entryAsOf(data))}
ALPN = ${JSON.stringify(quic.alpn.value)}
SERVER_NAME = ${JSON.stringify(quic.serverName.value)}
MAX_STREAM_BYTES = ${quic.limits.maxStreamBytes.value}
MAX_CONCURRENT_UNI_STREAMS = ${quic.limits.maxConcurrentUniStreams.value}
CONNECTIONS_PER_MINUTE_PER_IDENTITY = ${quic.limits.connectionsPerMinutePerIdentity.value}
ENTRY_MAX_IDLE_TIMEOUT_MS = ${quic.transportParameters.maxIdleTimeoutMs.value}
TIP_DATA_AS_OF = ${JSON.stringify(tipAsOf(data))}
MIN_TIP_LAMPORTS = ${data.tip.minLamports.value}
TIP_RECIPIENTS: tuple[str, ...] = (
${data.tip.recipients.value.map((address) => `    ${JSON.stringify(address)},`).join("\n")}
)
`;
}

/** Renders the TypeScript module that carries the SWQoS Premium data. Addresses, ALPN and the server name stay out of it. */
export function renderTypeScript(data) {
  validateSwqos(data);
  const quic = data.quic;
  const regions = data.regions.map((region) => JSON.stringify(region.region)).join(", ");
  const codes = data.regions.map((region) => `  ${JSON.stringify(region.region)}: ${JSON.stringify(region.code)},`).join("\n");
  return `/* Generated by registry/generate-swqos.mjs from ${SOURCE_PATH}. Do not edit. */

export const SWQOS_PROVIDERS = Object.freeze([${JSON.stringify(data.provider)}] as const);
export type SwqosProvider = (typeof SWQOS_PROVIDERS)[number];
export const SWQOS_DEFAULT_PROVIDER: SwqosProvider = ${JSON.stringify(data.provider)};
export const SWQOS_REGIONS = Object.freeze([${regions}] as const);
export type SwqosRegion = (typeof SWQOS_REGIONS)[number];
export const SWQOS_REGION_CODES: Readonly<Record<SwqosRegion, string>> = Object.freeze({
${codes}
});
export const SWQOS_DATA_AS_OF = ${JSON.stringify(entryAsOf(data))} as const;
export const SWQOS_MAX_STREAM_BYTES = ${quic.limits.maxStreamBytes.value} as const;
export const SWQOS_MAX_CONCURRENT_STREAMS = ${quic.limits.maxConcurrentUniStreams.value} as const;
export const SWQOS_CONNECTIONS_PER_MINUTE = ${quic.limits.connectionsPerMinutePerIdentity.value} as const;
export const SWQOS_TIP_DATA_AS_OF = ${JSON.stringify(tipAsOf(data))} as const;
export const SWQOS_MIN_TIP_LAMPORTS = ${data.tip.minLamports.value}n;
export const SWQOS_TIP_RECIPIENTS = Object.freeze([
${data.tip.recipients.value.map((address) => `  ${JSON.stringify(address)},`).join("\n")}
] as const);
`;
}

export function outputPath(language) {
  if (!LANGUAGES.includes(language)) fail(`unknown language ${language}; expected ${LANGUAGES.join(", ")}`);
  return path.join(REPOSITORY_DIRECTORY, OUTPUTS[language]);
}

export async function readSource() {
  const source = await readFile(path.join(REPOSITORY_DIRECTORY, SOURCE_PATH), "utf8");
  return validateSwqos(JSON.parse(source));
}

export function renderLanguage(language, data) {
  if (language === "rust") return renderRust(data);
  if (language === "go") return renderGo(data);
  if (language === "python") return renderPython(data);
  if (language === "typescript") return renderTypeScript(data);
  return fail(`unknown language ${language}`);
}

function usage() {
  return [
    "Usage: node registry/generate-swqos.mjs [--language rust|go|python|typescript]",
    "       node registry/generate-swqos.mjs --check [--language all|rust|go|python|typescript]",
    "",
    `Validates ${SOURCE_PATH} and writes or checks the generated SDK data.`,
  ].join("\n");
}

export function parseArguments(argumentsList) {
  const options = { check: false, help: false, language: null };
  for (let index = 0; index < argumentsList.length; index += 1) {
    const argument = argumentsList[index];
    if (argument === "--check") {
      if (options.check) fail("--check may be provided only once");
      options.check = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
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
    if (argument.startsWith("--")) fail(`unknown option ${argument}`);
    fail(`unexpected argument ${argument}`);
  }
  if (options.help) {
    if (options.check || options.language !== null) fail("--help cannot be combined with other options");
    return options;
  }
  if (options.language === null) options.language = options.check ? "all" : "rust";
  if (options.language === "all" && !options.check) fail("--language all is supported only with --check");
  if (options.language !== "all" && !LANGUAGES.includes(options.language)) fail(`unknown language ${options.language}; expected ${options.check ? "all or " : ""}${LANGUAGES.join(", ")}`);
  return options;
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

async function checkLanguage(language, data) {
  const targetPath = outputPath(language);
  let actual;
  try { actual = await readFile(targetPath); } catch (error) {
    if (error?.code === "ENOENT") fail(`generated ${language} file is missing: ${path.relative(REPOSITORY_DIRECTORY, targetPath)}`);
    fail(`cannot read generated ${language} file: ${error.message}`);
  }
  const expected = Buffer.from(renderLanguage(language, data), "utf8");
  if (!actual.equals(expected)) fail(`generated ${language} file differs from the canonical renderer`);
  return `${language}: OK (${expected.length} bytes)`;
}

async function writeLanguage(language, data) {
  const targetPath = outputPath(language);
  await ensureParentDirectoryExists(targetPath, language);
  const expected = Buffer.from(renderLanguage(language, data), "utf8");
  let actual = null;
  try { actual = await readFile(targetPath); } catch (error) { if (error?.code !== "ENOENT") fail(`cannot read existing ${language} file: ${error.message}`); }
  if (actual?.equals(expected)) return `${language}: unchanged (${expected.length} bytes)`;
  try { await writeFile(targetPath, expected); } catch (error) { fail(`cannot write generated ${language} file: ${error.message}`); }
  return `${language}: wrote ${expected.length} bytes`;
}

export async function run(argumentsList = process.argv.slice(2)) {
  const options = parseArguments(argumentsList);
  if (options.help) { process.stdout.write(`${usage()}\n`); return; }
  const data = await readSource();
  if (options.check) {
    const languages = options.language === "all" ? LANGUAGES : [options.language];
    const results = [];
    for (const language of languages) results.push(await checkLanguage(language, data));
    process.stdout.write(`${results.join("\n")}\n`);
    return;
  }
  process.stdout.write(`${await writeLanguage(options.language, data)}\n`);
}

const invokedPath = process.argv[1] === undefined ? null : pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedPath !== null && import.meta.url === invokedPath) {
  run().catch((error) => {
    process.stderr.write(`generate-swqos: ${error.message}\n`);
    process.exitCode = 1;
  });
}
