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
const UINT64_MAX = 2n ** 64n - 1n;
const OVER_UINT64 = String(UINT64_MAX + 1n);
const TOO_HIGH = { reason: "refund-fees-too-high" };

const { orderNonce, swapperAddress } = documentOf(ETHEREUM, "request");
const request = [
  // The caller's own minimum is for a build. Here it would have no effect.
  ...values(ETHEREUM, "request", { more: [1], minimumSourceUsdcAmount: ["1"] }, UNTYPED),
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

// The wallet submits an order from Solana itself, and the program on chain then allows no fee for it.
// An order from Ethereum does not carry this fee.
const submission = [
  ...values(SOLANA, "signedQuote", { submitRelayerFee64: ["1"] }),
  ...values(ETHEREUM, "signedQuote", { submitRelayerFee64: [String(UINT64_MAX)] }, PASSES),
];

/** The middle amount stands in the signed quote as a number, and in the quote as its text. */
const middle = (base, number, options) => changed(base, `a middle amount of ${number}`, {
  signedQuote: { minMiddleAmount: lexeme(number) },
  request: { "quote.sourceSwap.providerMinimumAmount": number },
}, options);
const least = (number, options) =>
  changed(ETHEREUM, `a least output of ${number}`, { signedQuote: { minAmountOut: lexeme(number) } }, options);

// An exact decimal number that stays the same through a binary one, down to 6 digits. The least
// output of the source swap may gain one unit that way, but not lose one, and not gain two.
const amounts = [
  middle(ETHEREUM, "114.1234567", PASSES),
  middle(ETHEREUM, "1.00000099", PASSES),
  middle(ETHEREUM, "9007199254.031676"),
  middle(ETHEREUM, "34359738368.000005"),
  middle(ETHEREUM, "1e2"),
  middle(DIRECT, "100.5"),
  least("99.0868069", PASSES),
  least("99.08680699"),
  least("0"),
  ...values(ETHEREUM, "signedQuote", { expectedAmountOut: [TOO_LARGE] }),
];

// A refund takes two fees out of an order. Beside 10 USDC, they may take the share of the order
// that the caller agreed to lose: here, what is missing in the least output.
const refundCases = [ETHEREUM, DIRECT].flatMap((base) => {
  const { amountIn, minimumAmountOut } = documentOf(base, "request").quote;
  const { cancelRelayerFee64, minMiddleAmount, refundRelayerFee64 } = documentOf(base, "signedQuote");
  const leastUsdc = BigInt(Math.floor(minMiddleAmount * 1e6));
  const most = 10_000_000n + (leastUsdc * BigInt(amountIn - minimumAmountOut)) / BigInt(amountIn);
  const fees = (name, signedQuote, options) => changed(base, `fees of a refund ${name}`, { signedQuote }, options);
  return [
    fees("that are the highest", { cancelRelayerFee64: String(most - BigInt(refundRelayerFee64)) }, PASSES),
    fees("over the highest", { refundRelayerFee64: String(most - BigInt(cancelRelayerFee64) + 1n) }, TOO_HIGH),
    // No sum of theirs fits into 64 bits, and the lowest 64 bits of it are 0.
    fees("of 2^63 each", { cancelRelayerFee64: String(2n ** 63n), refundRelayerFee64: String(2n ** 63n) }, TOO_HIGH),
  ];
});
/** An order whose least output is one unit more than what goes in: the caller agreed to lose nothing. */
const withMoreOut = (name, cancel, options) => changed(ETHEREUM, `a gain, and ${name}`, {
  signedQuote: {
    ...Object.fromEntries(["expectedAmountOut", "minAmountOut", "minReceived"].flatMap((key) =>
      [[key, 100.000001], [`${key}BaseUnits`, "100000001"]])),
    cancelRelayerFee64: String(cancel),
    refundRelayerFee64: "0",
  },
  request: Object.fromEntries(["expectedAmountOut", "minimumAmountOut", "minimumReceived"].map((key) =>
    [`quote.${key}`, "100000001"])),
}, options);
/** The refund is the last check of a signed quote. What is wrong with the quote itself comes first. */
const withTooHighFees = (base, name, other) => changed(base, `fees of a refund over the highest, and ${name}`, {
  signedQuote: { cancelRelayerFee64: String(UINT64_MAX), ...other },
});
const refunds = [
  ...refundCases,
  withTooHighFees(ETHEREUM, "a third fee of 65 bits", { submitRelayerFee64: OVER_UINT64 }),
  withTooHighFees(SOLANA, "a fee for the submission", { submitRelayerFee64: "1" }),
  withTooHighFees(ETHEREUM, "another least output", { minAmountOut: lexeme("99.08680699") }),
  withMoreOut("fees of 10 USDC", 10_000_000, PASSES),
  withMoreOut("fees of more than 10 USDC", 10_000_001, TOO_HIGH),
  // Here the fees times the amount are 2^128 + 2^64 - 2: far too high, unless a client loses 2^128.
  changed(ETHEREUM, "the largest amount, and fees of a refund over the highest", {
    signedQuote: {
      effectiveAmountIn64: String(UINT64_MAX),
      cancelRelayerFee64: String(UINT64_MAX),
      refundRelayerFee64: String(10_000_000n + 3n),
    },
    request: { "quote.amountIn": String(UINT64_MAX) },
  }, TOO_HIGH),
];

// A direct route promises its output, so all three amounts are the same.
const direct = [
  ...values(DIRECT, "signedQuote", { swiftAuctionMode: [2] }),
  changed(DIRECT, "less to receive than the least output", {
    signedQuote: { minReceivedBaseUnits: "99538418", minReceived: 99.538418 },
    request: { "quote.minimumReceived": "99538418" },
  }),
];

export const orderCases = [
  ...request, ...extras, ...signedQuote, ...submission, ...amounts, ...refunds, ...direct,
];
