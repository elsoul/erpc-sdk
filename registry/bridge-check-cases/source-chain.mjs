// Cases for the answers of the node of the source chain: the chain, the code of the contracts, the
// blockhash and the lookup tables that a local build is made with.

import {
  changed, documentOf, MISSING, named, PASSES, texts, TOO_LARGE, values, withKeyTwice, withValue,
} from "./changes.mjs";
import { inAnswer } from "./plan.mjs";

const ETHEREUM = "local-build-usdc-ethereum-to-solana";
const SOLANA = "local-build-usdc-solana-to-ethereum";
const EURC = "local-build-eurc-solana-to-ethereum";
const LARGEST = Number.MAX_SAFE_INTEGER;

const envelope = [
  ...values(ETHEREUM, "eth_chainId", { id: [MISSING] }),
  ...values(SOLANA, "getGenesisHash", {
    error: [{ code: -32000, message: "no" }, {}],
    id: [true],
    result: ["1".repeat(32)],
    more: [TOO_LARGE],
  }),
  ...values(SOLANA, "getGenesisHash", { error: [null], version: ["1.1"] }, PASSES),
  ...texts(SOLANA, "getLatestBlockhash", {
    "has a key twice": withKeyTwice,
    "with a key without a colon": (text) => text.replace('"lastValidBlockHeight":', '"lastValidBlockHeight" '),
  }),
  ...[[ETHEREUM, 2], [SOLANA, 2], [SOLANA, 3]].map(([base, requests]) =>
    changed(base, `HTTP status 300 for request ${requests}`, {}, {
      status: 300,
      expected: "BRIDGE_SOURCE_RPC_TRANSPORT",
      requests,
    })),
];

const contracts = values(ETHEREUM, "eth_getCode", { result: ["6001"] });

const { slot } = documentOf(SOLANA, "getLatestBlockhash").result.context;
const slots = [
  ...values(SOLANA, "getLatestBlockhash", { "result.value.lastValidBlockHeight": [LARGEST] }, PASSES),
  ...values(SOLANA, "getMultipleAccounts", { "result.context.slot": [LARGEST] }, PASSES),
  ...values(SOLANA, "getLatestBlockhash", {
    "result.context.slot": [1.5, true],
    "result.value.lastValidBlockHeight": [-1, 1.5, true],
  }),
  ...values(SOLANA, "getMultipleAccounts", {
    "result.context.slot": [slot + 0.5, LARGEST + 1, named("is one before that of the blockhash", slot - 1)],
  }),
];

const account = documentOf(SOLANA, "getMultipleAccounts").result.value[0];
const table = Buffer.from(account.data[0], "base64");
const HEADER = 56;
const KEY = Buffer.alloc(32, 7);
const tableWith = (offset, bytes) => {
  const next = Buffer.from(table);
  Buffer.from(bytes).copy(next, offset);
  return next;
};
/** The account of a table without addresses. */
const emptyTable = withValue(account, "data.0", tableWith(20, [0]).subarray(0, HEADER).toString("base64"));
const tableOf = (addresses) => Buffer.concat([
  table,
  ...Array(addresses - (table.length - HEADER) / KEY.length).fill(KEY),
]);
const tables = (list, options) => Object.entries(list).map(([name, bytes]) =>
  changed(SOLANA, `a lookup table ${name}`, {
    getMultipleAccounts: { "result.value.0.data.0": bytes.toString("base64") },
  }, options));

// A table: 56 bytes about it (kind, slots, authority, padding), then 32 bytes for every address.
const lookupTables = [
  ...tables({ "of 256 addresses": tableOf(256) }, PASSES),
  ...tables({
    "of 257 addresses": tableOf(257),
    "that ends inside what is said about it": table.subarray(0, 24),
    "with half an address": Buffer.concat([table, KEY.subarray(0, 16)]),
    "without the authority that it names": tableWith(21, [0]),
    "with something in the first byte of its padding": tableWith(54, [1]),
    "with something in the last byte of its padding": tableWith(55, [1]),
  }),
  ...texts(SOLANA, "getMultipleAccounts", {
    "without its accounts": (text) => text.replace('"value":', '"other":'),
    "without the bytes of its account": (text) => text.replace('"data":', '"other":'),
  }),
  ...values(SOLANA, "getMultipleAccounts", {
    "result.value": [named("is one account longer", [account, emptyTable])],
    "result.value.0.data": [named("is one text longer", [...account.data, "base64"])],
    "result.value.0.data.1": ["base58"],
  }),
];

// A transaction loads at most 8 tables: that of the bridge, and up to 7 of the provider.
const withTables = (count, options) => {
  const addressLookupTableAddresses = Array.from({ length: count }, (_, index) => `${"1".repeat(31)}${"23456789"[index]}`);
  const accounts = documentOf(EURC, "getMultipleAccounts").result.value;
  return changed(EURC, `${count} lookup tables of the provider`, {
    request: inAnswer(EURC, (answer) => ({ ...answer, addressLookupTableAddresses }), { addressLookupTableAddresses }),
    getMultipleAccounts: { "result.value": [...accounts, ...Array(count - 1).fill(emptyTable)] },
  }, options);
};
const manyTables = [
  withTables(7, PASSES),
  withTables(8, { expected: "BRIDGE_SOURCE_RPC_INVALID_RESPONSE", requests: 2 }),
];

export const sourceChainCases = [
  ...envelope, ...contracts, ...slots, ...lookupTables, ...manyTables,
];
