// Cases for an order that is prepared here: what a caller asks for, and what the signed quote may
// ask for in return.

import {
  changed, documentOf, lexeme, MISSING, named, PASSES, repeated, texts, TOO_LARGE, UNTYPED, values,
  withKeyTwice,
} from "./changes.mjs";

const ETHEREUM = "prepare-eurc-ethereum-to-solana";
const SOLANA = "prepare-eurc-solana-to-ethereum";
const DIRECT = "prepare-usdc-ethereum-to-solana";
const EVM = `0x${"1".repeat(40)}`;
const UINT64_MAX = String(2n ** 64n - 1n);
const OVER_UINT64 = String(2n ** 64n);

const { orderNonce, swapperAddress } = documentOf(ETHEREUM, "request");
const request = [
  ...values(ETHEREUM, "request", { more: [1] }, UNTYPED),
  ...values(ETHEREUM, "request", {
    swapperAddress: [swapperAddress.slice(2), `0x${"0".repeat(40)}`],
    orderNonce: [orderNonce.slice(2), orderNonce.toUpperCase().replace("0X", "0x")],
  }),
  ...values(SOLANA, "request", {
    "quote.sourceSwap.routerKind": ["provider-selected-evm"],
    "quote.sourceSwap.routerAddress": [EVM],
  }),
];

// What would change the order, or let another party change it: an order of this kind has none.
const EXTRAS = {
  customPayload: "0x11",
  referrer: EVM,
  referrerAddress: EVM,
  swiftRefundAddress: EVM,
  permit: {},
  approval: {},
  approvalBatch: [],
  separateSwapTx: true,
  jito: {},
  extraInstructions: [],
};
const extras = [
  ...values(ETHEREUM, "signedQuote",
    Object.fromEntries(Object.entries(EXTRAS).map(([key, value]) => [key, [value]]))),
  // Only these three say that there is none. `0` does not, though it equals `false` in Python.
  ...values(ETHEREUM, "signedQuote", { referrer: [null, false, ""] }, PASSES),
  ...values(ETHEREUM, "signedQuote", { referrer: [0], memoHex: [null, false, ""] }),
];

const signedQuote = [
  ...values(ETHEREUM, "signedQuote", {
    swiftWrapAndLock: [MISSING],
    suggestedPriorityFee: [MISSING, 100_000],
    evmSwapRouterCalldata: [named("has 16384 bytes", `0x${repeated("00", 16384)}`), MISSING, null],
    cancelRelayerFee64: [UINT64_MAX],
    gasDrop: ["0"],
    referrerBps: ["0"],
    protocolBps: ["0"],
    // Only to show. The same amounts stand next to them in base units, and those count.
    effectiveAmountIn: [1],
    expectedAmountOut: [1],
    minReceived: [1],
  }, PASSES),
  // The same names inside another object do not count.
  ...values(ETHEREUM, "signedQuote", { meta: [{ minMiddleAmount: 1, minAmountOut: 1 }] }, PASSES),
  ...texts(ETHEREUM, "signedQuote", { "has a key twice": withKeyTwice }),
  // Only the order for EURC from Ethereum has a use for this.
  ...[SOLANA, DIRECT].flatMap((base) =>
    values(base, "signedQuote", { evmSwapRouterCalldata: ["0x", "0x00", 0] }, PASSES)),
  ...values(ETHEREUM, "signedQuote", {
    suggestedPriorityFee: [100_001, -1, 0.5, null, "1"],
    evmSwapRouterCalldata: [named("has 16385 bytes", `0x${repeated("00", 16385)}`), "0x", "", "00"],
    cancelRelayerFee64: [OVER_UINT64, "1161 "],
    refundRelayerFee64: [OVER_UINT64],
    submitRelayerFee64: [OVER_UINT64],
    // An order of this kind brings no gas along, pays no fee to a third party, and is not locked.
    gasDrop: [1, MISSING],
    referrerBps: [1, MISSING],
    protocolBps: [1, MISSING],
    swiftWrapAndLock: [true, null, "true", 0],
  }),
];

/** The middle amount stands in the signed quote as a number, and in the quote as its text. */
const middle = (base, number, options) => changed(base, `a middle amount of ${number}`, {
  signedQuote: { minMiddleAmount: lexeme(number) },
  request: { "quote.sourceSwap.providerMinimumAmount": number },
}, options);
const least = (number, options) =>
  changed(ETHEREUM, `a least output of ${number}`, { signedQuote: { minAmountOut: lexeme(number) } }, options);

// An exact decimal number that also stays the same through a binary one, down to 6 digits.
const amounts = [
  middle(ETHEREUM, "114.1234567", PASSES),
  middle(ETHEREUM, "1.00000099"),
  middle(ETHEREUM, "1e2"),
  middle(DIRECT, "100.5"),
  least("99.0868069", PASSES),
  least("99.08680699"),
  least("0"),
  ...values(ETHEREUM, "signedQuote", { expectedAmountOut: [TOO_LARGE] }),
];

// A direct route promises its output, so all three amounts are the same.
const direct = [
  ...values(DIRECT, "signedQuote", { swiftAuctionMode: [2] }),
  changed(DIRECT, "less to receive than the least output", {
    signedQuote: { minReceivedBaseUnits: "99538418", minReceived: 99.538418 },
    request: { "quote.minimumReceived": "99538418" },
  }),
];

export const orderCases = [...request, ...extras, ...signedQuote, ...amounts, ...direct];
