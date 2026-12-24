// Cases for the unsigned Solana transaction of the hosted service, down to its bytes, and for the
// status of a bridge.

import { changed, documentOf, MISSING, named, PASSES, repeated, UNTYPED, values } from "./changes.mjs";

const BASE = "hosted-build-eurc-solana-to-ethereum";

const hex = (text) => Buffer.from(text, "hex");
const encoded = documentOf(BASE, "answer").transaction.transaction;
const KEY = Buffer.alloc(32, 7);
const PARTS = {
  signatureCount: hex("01"),
  signature: Buffer.alloc(64),
  version: hex("80"),
  header: hex("010001"),
  keyCount: hex("02"),
  payer: Buffer.from(encoded, "base64").subarray(70, 102),
  key: KEY,
  blockhash: KEY,
  instructions: hex("00"),
  lookupTables: hex("00"),
};
const bytesWith = (parts) => Buffer.concat(Object.values({ ...PARTS, ...parts }));

const several = (items) => Buffer.concat([Buffer.from([items.length]), ...items]);
const instructions = (count) => several(Array(count).fill(hex("010000")));
/** As many zeros, after their number. */
const zeros = (count) =>
  Buffer.concat([Buffer.from(count < 128 ? [count] : [(count & 0x7f) | 0x80, count >> 7]), Buffer.alloc(count)]);
const instruction = (accounts, size) => Buffer.concat([hex("01"), zeros(accounts), zeros(size)]);
const withOne = (accounts, size) => bytesWith({ instructions: several([instruction(accounts, size)]) });
const ofSize = (total) => {
  const rest = total - bytesWith({ instructions: several([instruction(0, 600), instruction(0, 128)]) }).length;
  return bytesWith({ instructions: several([instruction(0, 600), instruction(0, 128 + rest)]) });
};
/** A lookup table, and how many of its accounts are to write and only to read. */
const lookupTable = (toWrite, toRead) => Buffer.concat([KEY, zeros(toWrite), zeros(toRead)]);

const inTable = (counts) => several([Buffer.concat([KEY, hex(counts)])]);

const transactions = (list, options) =>
  Object.entries(list).map(([name, bytes]) => changed(BASE, `a transaction ${name}`, {
    answer: { "transaction.transaction": bytes.toString("base64") },
  }, options));

const wrapper = values(BASE, "answer", {
  "transaction.chainCategory": ["evm"],
  "transaction.quoteType": ["OTHER"],
  "transaction.gasless": [true, null],
  "transaction.signers": ["other"],
  "transaction.transaction": [
    MISSING,
    named("is base64 with a bit in its padding", encoded.replace("A==", "B==")),
  ],
});

const inside = [
  ...transactions({
    "of 1232 bytes": ofSize(1232),
    "with 64 instructions": bytesWith({ instructions: instructions(64) }),
    "with 64 accounts in an instruction": withOne(64, 0),
    "with 1024 bytes in an instruction": withOne(0, 1024),
    "that loads 256 accounts": bytesWith({ lookupTables: several([lookupTable(64, 64), lookupTable(64, 64)]) }),
  }, PASSES),
  ...transactions({
    "of 1233 bytes": ofSize(1233),
    "with 65 instructions": bytesWith({ instructions: instructions(65) }),
    "with 65 accounts in an instruction": withOne(65, 0),
    "with 1025 bytes in an instruction": withOne(0, 1025),
    "that loads 65 accounts to write from a table": bytesWith({ lookupTables: several([lookupTable(65, 0)]) }),
    "that loads 65 accounts to read from a table": bytesWith({ lookupTables: several([lookupTable(0, 65)]) }),
    "that loads 257 accounts": bytesWith({
      lookupTables: several([lookupTable(64, 64), lookupTable(64, 64), lookupTable(0, 1)]),
    }),
    "without a signature": bytesWith({ signatureCount: hex("00") }),
    "with a signature in it": bytesWith({ signature: Buffer.alloc(64, 1) }),
    "without a version": bytesWith({ version: hex("") }),
    "of version 1": bytesWith({ version: hex("81") }),
    "with two signers": bytesWith({ header: hex("020000") }),
    "whose payer cannot pay": bytesWith({ header: hex("010100") }),
    "with only accounts to read": bytesWith({ header: hex("010002") }),
    "that calls an account that is not there": bytesWith({ instructions: hex("01020000") }),
    "with a length in one byte too many": bytesWith({ lookupTables: hex("8000") }),
    "with a byte after its end": bytesWith({ lookupTables: hex("0000") }),
    "that ends after its signature": bytesWith({}).subarray(0, 65),
    "that ends after its version": bytesWith({}).subarray(0, 66),
    "that ends after its header": bytesWith({}).subarray(0, 69),
    "that ends after the number of its keys": bytesWith({}).subarray(0, 70),
    "that ends inside its blockhash": bytesWith({ keyCount: hex("03") }),
    "that ends before its first instruction": bytesWith({ instructions: hex("01"), lookupTables: hex("") }),
  }),
  // Each of these counts something that does not follow, and would be a whole transaction without it.
  ...transactions({
    "that counts 64 accounts of an instruction and has none": bytesWith({ instructions: hex("01014000") }),
    "that counts 64 bytes of an instruction and has none": bytesWith({ instructions: hex("01010040") }),
    "with a lookup table without its address": bytesWith({ lookupTables: hex("010000") }),
    "that counts 64 accounts to write and has none": bytesWith({ lookupTables: inTable("4000") }),
    "that counts 64 accounts to read and has none": bytesWith({ lookupTables: inTable("0040") }),
  }),
];

const letters = (place, count) => ({ answer: { [place]: repeated("x", count) } });
const status = [
  ...values("status", "request", { more: [1] }, UNTYPED),
  ...values("status", "request", { sourceTransactionHash: [`0X${"a".repeat(64)}`] }),
  changed("status", "an address for a transaction of Solana", {
    request: {
      sourceChainId: documentOf(BASE, "request").quote.sourceChainId,
      sourceTransactionHash: "1".repeat(32),
    },
  }),
  ...values("status", "answer", { clientStatus: [""], status: [5] }),
  changed("status", "a client status of 128 letters", letters("clientStatus", 128), PASSES),
  changed("status", "a client status of 129 letters", letters("clientStatus", 129)),
  changed("status", "a status of 1024 letters", letters("status", 1024), PASSES),
  changed("status", "a status of 1025 letters", letters("status", 1025)),
];

export const hostedTransactionCases = [...wrapper, ...inside, ...status];
