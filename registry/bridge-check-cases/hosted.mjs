// Cases for the hosted service: its quotes and its unsigned transactions for Ethereum, and the
// quote that a caller passes back for a build.

import {
  changed, documentOf, MISSING, named, PASSES, repeated, texts, TOO_LARGE, UNTYPED, values,
} from "./changes.mjs";

const EVM = `0x${"1".repeat(40)}`;
const ZERO_EVM = `0x${"0".repeat(40)}`;
const UINT64_MAX = String(2n ** 64n - 1n);
const OVER_UINT64 = String(2n ** 64n);
const BUILD = "hosted-build-eurc-ethereum-to-solana";

const inQuote = (places) =>
  Object.fromEntries(Object.entries(places).map(([place, list]) => [`quotes.0.${place}`, list]));
const amountIn = (amount) => ({
  request: { amountIn: amount },
  answer: { "quotes.0.effectiveAmountIn64": amount },
});
const slippage = (bps) => ({
  request: { slippageBps: bps },
  answer: { "quotes.0.slippageBps": bps },
});
const otherQuotes = (times) => (text) => text.replace("[", `[${repeated('{"type":"OTHER"},', times)}`);
const beforeEnd = (tail) => (text) => `${text.slice(0, -1)}${tail}`;
const withFirst = (part) => (text) => `{${part},${text.slice(1)}`;
const nested = (depth) => withFirst(`"more":${"[".repeat(depth)}${"]".repeat(depth)}`);

const quoteRequest = [
  ...values("quote", "request", {
    sourceChainId: [MISSING],
    slippageBps: [-1, 0.5, true],
    more: [1],
  }, UNTYPED),
  changed("quote", "request is null", { request: () => "null" }, UNTYPED),
  changed("quote", "the largest amount", amountIn(UINT64_MAX), PASSES),
  changed("quote", "an amount over the largest", amountIn(OVER_UINT64)),
  changed("quote", "the most slippage", slippage(500), PASSES),
  changed("quote", "too much slippage", slippage(501)),
];

const quoteAnswer = [
  ...values("quote", "answer", {
    success: [false],
    quotes: [MISSING, null],
  }),
  ...values("quote", "answer", { "quotes.0.type": ["OTHER"] }, {
    expected: "BRIDGE_QUOTE_UNAVAILABLE",
    requests: 1,
  }),
  changed("quote", "16 quotes", { answer: otherQuotes(15) }, PASSES),
  changed("quote", "17 quotes", { answer: otherQuotes(16) }),
  ...values("quote", "answer", inQuote({
    fromChain: ["solana"],
    toChain: ["ethereum"],
    slippageBps: [51, null],
    onlyBridging: [true, MISSING],
    expectedAmountOutBaseUnits: ["1"],
    minReceivedBaseUnits: ["99059245", "99059244 "],
    deadline64: [1893456000],
    "fromToken.chainId": [true],
    "fromToken.mint": ["other", null],
    "toToken.name": ["USD Coin"],
    "toToken.standard": ["erc20"],
    "toToken.chainId": [1, 0.5, MISSING],
    "toToken.wChainId": [2],
    "toToken.decimals": [9],
    "toToken.realOriginContractAddress": ["1".repeat(32)],
    "toToken.realOriginChainId": [2],
    swiftInputContractStandard: ["spl"],
    swiftInputDecimals: [9],
    swiftMayanContract: [null],
    minMiddleAmount: [0],
    evmSwapRouterAddress: [ZERO_EVM],
    quoteId: [`0x${"1".repeat(32)} `],
  })),
  changed("quote", "a signed quote of over 256 KiB", {
    answer: { "quotes.0.unknownSignedField": repeated("x", 256 * 1024) },
  }),
];

const strictJson = [
  ...texts("quote", "answer", {
    "with more after its end": (text) => `${text}{}`,
    "without its end": (text) => text.slice(0, -1),
    "that ends after a comma": beforeEnd(","),
    "that ends in a list": beforeEnd(',"more":[1'),
    "that ends after a minus": beforeEnd(',"more":-'),
    "that ends after a backslash": beforeEnd(',"more":"\\'),
    "that ends in an escape": beforeEnd(',"more":"\\u00'),
    "with a comma at the end of a list": withFirst('"more":[1,]'),
    "with a number that ends after its point": withFirst('"more":1.'),
  }),
  ...values("quote", "answer", { more: [TOO_LARGE] }),
  ...texts(BUILD, "signedQuote", { "with 32 lists inside each other": nested(32) }, PASSES),
  ...texts(BUILD, "signedQuote", { "with 33 lists inside each other": nested(33) }),
];

const INVALID = { expected: "BRIDGE_INVALID_ARGUMENT" };
const buildRequest = [
  ...values(BUILD, "request", {
    quote: [null],
    swapperAddress: [MISSING],
    destinationAddress: [MISSING],
    more: [1],
  }, { ...INVALID, ...UNTYPED }),
  ...values(BUILD, "request", { refundAddress: [""] }, INVALID),
  ...values(BUILD, "request", {
    "quote.quoteKind": ["other"],
    "quote.providerId": ["other"],
    "quote.quoteVerification": ["other"],
    "quote.dependencies.4": ["other"],
    "quote.sourceSwap.providerMinimumAmount": ["114.6"],
    "quote.sourceSwap.routerKind": ["jupiter-v6"],
  }),
  ...values(BUILD, "request", { "quote.sourceSwap.routerAddress": [null] }, UNTYPED),
  ...values(BUILD, "signedQuote", {
    type: ["OTHER"],
    swiftVersion: ["V1"],
    gasless: [true, MISSING],
  }),
  ...values("hosted-build-eurc-solana-to-ethereum", "signedQuote", { evmSwapRouterAddress: [EVM] }),
  ...values("hosted-build-usdc-solana-to-ethereum", "request", {
    "quote.destinationTokenDeploymentId": ["other"],
    "quote.sourceSwap.routerKind": ["jupiter-v6"],
    "quote.sourceSwap.routerAddress": ["1".repeat(32)],
  }),
  ...texts(BUILD, "signedQuote", { "after a space": (text) => ` ${text}` }),
];

const { data } = documentOf(BUILD, "answer").transaction.transaction;
const buildAnswer = values(BUILD, "answer", {
  success: [false],
  "transaction.chainCategory": ["svm"],
  "transaction.quoteType": ["OTHER"],
  "transaction.gasless": [true, null],
  "transaction.transaction": [MISSING],
  "transaction.transaction.chainId": [2],
  "transaction.transaction.value": [false],
  "transaction.transaction.data": [
    named("is half a byte longer", `${data}0`),
    named("is a word too short", data.slice(0, -64)),
  ],
});

export const hostedCases = [
  ...quoteRequest, ...quoteAnswer, ...strictJson, ...buildRequest, ...buildAnswer,
];
