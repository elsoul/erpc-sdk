// Cases for what bounds a source swap, whatever its route is: an independent price, the caller's own
// minimum, and what a Solana wallet holds before the swap.

import { NOW_SECONDS } from "./bases.mjs";
import {
  changed, documentOf, MISSING, named, PASSES, UNTYPED, values, withValue,
} from "./changes.mjs";
import { inAnswer, planFor } from "./plan.mjs";

const ETHEREUM = "local-build-eurc-ethereum-to-solana";
const SOLANA = "local-build-eurc-solana-to-ethereum";
const DIRECT = "local-build-usdc-ethereum-to-solana";
const TOO_LOW = { reason: "minimum-too-low" };
const NO_PRICE = { reason: "price-unavailable" };
const NO_FUNDS = { reason: "insufficient-balance" };
const NO_WALLET = { reason: "wallet-not-supported" };
const NO_ROUTE = { reason: "route-not-supported" };

const orderOf = (base) => {
  const { quote: { amountIn, slippageBps }, sourceSwapPlan } = documentOf(base, "request");
  const minimum = BigInt(sourceSwapPlan.minimumIntermediateAmount);
  // The highest price, with 8 decimals, that this minimum is not too far below.
  const highest = (minimum * 10n ** 12n) / (BigInt(amountIn) * BigInt(10_000 - slippageBps - 100));
  return { amountIn: BigInt(amountIn), minimum, highest };
};
const ethereum = orderOf(ETHEREUM);
const solana = orderOf(SOLANA);

// The price on Ethereum: five numbers of 32 bytes. The second is the price, the fourth its time.
const words = documentOf(ETHEREUM, "eth_call").result.slice(2).match(/.{64}/gu);
const hexWord = (value) => BigInt.asUintN(256, BigInt(value)).toString(16).padStart(64, "0");
const feed = (list, options) => Object.entries(list).map(([name, places]) => changed(ETHEREUM, `a price ${name}`, {
  eth_call: { result: `0x${words.map((word, index) => (index in places ? hexWord(places[index]) : word)).join("")}` },
}, options));
const NOT_63_BITS = 2n ** 63n;
/** Another least output of the swap, where the signed quote and the quote around it say it. */
const middle = (number) => ({
  signedQuote: (text) => text.replace(/("minMiddleAmount": ?)[0-9.]+/u, (_, key) => `${key}${number}`),
  request: { "quote.sourceSwap.providerMinimumAmount": number },
});
// 98.5 % of 100 EURC at 1.164962 dollars are 114.748757 USDC, without a rest.
const exact = middle("114.748757");
const onEthereum = [
  changed(ETHEREUM, "a price in capital digits", {
    eth_call: { result: `0x${words.join("").toUpperCase()}` },
  }, PASSES),
  changed(ETHEREUM, "a least output that is exactly the least for the price", {
    ...exact,
    request: { ...exact.request, ...planFor(ETHEREUM, exact.signedQuote, { minimumIntermediateAmount: "114748757" }) },
    eth_call: { result: `0x${words.map((word, index) => (index === 1 ? hexWord(116_496_200) : word)).join("")}` },
  }, PASSES),
  ...feed({
    "that is the highest for this order": { 1: ethereum.highest },
    "from 90000 seconds ago": { 3: NOW_SECONDS - 90_000 },
  }, PASSES),
  ...feed({ "over the highest for this order": { 1: ethereum.highest + 1n } }, TOO_LOW),
  ...feed({
    "from 90001 seconds ago": { 3: NOW_SECONDS - 90_001 },
    "of 0": { 1: 0 },
    "below 0": { 1: -1 },
    "of 64 bits": { 1: NOT_63_BITS },
    "with a time of 64 bits": { 3: NOT_63_BITS },
  }, NO_PRICE),
  ...values(ETHEREUM, "eth_call", {
    result: [
      "0x",
      named("is a number short", `0x${words.slice(0, 4).join("")}`),
      named("is a number longer", `0x${[...words, words[0]].join("")}`),
      named("has no 0x", words.join("")),
      named("starts with 0X", `0X${words.join("")}`),
      named("ends with a line break", `0x${words.join("")}\n`),
      named("has a letter that is no digit", `0x${words.join("").replace(/.$/u, "g")}`),
    ],
  }, NO_PRICE),
];

/** What the node says about one account: the wallet, its EURC, its USDC, the price, then the route. */
const [WALLET, EURC, USDC, PRICE] = [0, 1, 2, 3];
const accounts = documentOf(SOLANA, "swapAccounts").result.value;
const at = (index, place = "") => `result.value.${index}${place}`;
const bytesOf = (index) => Buffer.from(accounts[index].data[0], "base64");
const inAccount = (index, offset, bytes) => {
  const next = bytesOf(index);
  Buffer.from(bytes).copy(next, offset);
  return next;
};
const account = (index, name, bytes, options) =>
  changed(SOLANA, name, { swapAccounts: { [at(index, ".data.0")]: bytes.toString("base64") } }, options);
const int64 = (value) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64LE(BigInt(value));
  return bytes;
};
const publishedAt = (secondsAgo) => inAccount(PRICE, 93, int64(NOW_SECONDS - secondsAgo));

// The price on Solana: 134 bytes. Its kind, who wrote it, how well it was checked, the feed, the
// price, how sure it is, the exponent, and its time.
const onSolana = [
  account(PRICE, "a price that is the highest for this order", inAccount(PRICE, 73, int64(solana.highest)), PASSES),
  account(PRICE, "a price from 3600 seconds ago", publishedAt(3600), PASSES),
  account(PRICE, "a price in 101 bytes", bytesOf(PRICE).subarray(0, 101), PASSES),
  account(PRICE, "a price over the highest for this order", inAccount(PRICE, 73, int64(solana.highest + 1n)), TOO_LOW),
  account(PRICE, "a price from 3601 seconds ago", publishedAt(3601), NO_PRICE),
  // Without a sign, its time would be far in the future.
  account(PRICE, "a price from before 1970", publishedAt(NOW_SECONDS + 1), NO_PRICE),
  account(PRICE, "a price in 100 bytes", bytesOf(PRICE).subarray(0, 100), NO_PRICE),
  account(PRICE, "a price of 0", inAccount(PRICE, 73, int64(0)), NO_PRICE),
  account(PRICE, "a price below 0", inAccount(PRICE, 73, int64(-1)), NO_PRICE),
  account(PRICE, "a price in another kind of account", inAccount(PRICE, 7, [0]), NO_PRICE),
  account(PRICE, "a price that was checked in part", inAccount(PRICE, 40, [0]), NO_PRICE),
  account(PRICE, "a price of another feed", inAccount(PRICE, 72, [0]), NO_PRICE),
  account(PRICE, "a price with 7 decimals", inAccount(PRICE, 89, [0xf9]), NO_PRICE),
  // The first of the four bytes of its exponent is that of -8.
  account(PRICE, "a price with 248 zeros", inAccount(PRICE, 90, [0, 0, 0]), NO_PRICE),
  ...values(SOLANA, "swapAccounts", { [at(PRICE)]: [null], [at(PRICE, ".owner")]: ["1".repeat(32)] }, NO_PRICE),
];

// With a minimum of their own, a caller needs no price.
const own = (base, minimum, options) =>
  values(base, "request", { minimumSourceUsdcAmount: [String(minimum)] }, options);
const ownMinimum = [
  ...own(ETHEREUM, ethereum.minimum, { ...PASSES, requests: 4 }),
  ...own(ETHEREUM, ethereum.minimum + 1n, TOO_LOW),
  // The provider's own code makes 1000001 of this number. The order asks for 1000000.
  changed(ETHEREUM, "a middle amount of 1.00000099, and the caller's own minimum of 1000001", {
    ...middle("1.00000099"),
    request: { ...middle("1.00000099").request, minimumSourceUsdcAmount: "1000001" },
  }, TOO_LOW),
  changed(SOLANA, "no price, and the caller's own minimum", {
    swapAccounts: { [at(PRICE)]: null },
    request: { minimumSourceUsdcAmount: String(solana.minimum) },
  }, PASSES),
  ...own(SOLANA, solana.minimum + 1n, TOO_LOW),
  ...own(DIRECT, orderOf(DIRECT).amountIn, PASSES),
  ...own(DIRECT, orderOf(DIRECT).amountIn + 1n, TOO_LOW),
  ...values(ETHEREUM, "request", { minimumSourceUsdcAmount: [null] }, PASSES),
  ...values(ETHEREUM, "request", { minimumSourceUsdcAmount: ["0", "01", "1.5", " 1", String(2n ** 64n)] }),
  // Whoever misspells the key must not believe that the build has their minimum.
  ...values(ETHEREUM, "request", { minimumSourceUsdcAmount: [1, ""], minimumSourceUSDCAmount: ["1"] }, UNTYPED),
];

// The wallet, and its two accounts for tokens: mint, owner, amount, delegate, state, and more.
const withAmount = (index, amount) => inAccount(index, 64, int64(amount));
const wallet = [
  account(EURC, "exactly the EURC of the order", withAmount(EURC, solana.amountIn), PASSES),
  account(EURC, "EURC of 2^63 units", withAmount(EURC, BigInt.asIntN(64, 2n ** 63n)), PASSES),
  account(EURC, "less EURC than the order takes", withAmount(EURC, solana.amountIn - 1n), NO_FUNDS),
  ...values(SOLANA, "swapAccounts", { [at(EURC)]: [null], [at(WALLET)]: [null] }, NO_FUNDS),
  ...values(SOLANA, "swapAccounts", {
    [at(USDC)]: [null],
    [at(WALLET, ".lamports")]: [0, Number.MAX_SAFE_INTEGER],
  }, PASSES),
  ...values(SOLANA, "swapAccounts", {
    [at(WALLET, ".owner")]: [accounts[EURC].owner],
    [at(WALLET, ".data.0")]: ["AA=="],
    [at(EURC, ".owner")]: ["TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"],
  }, NO_WALLET),
  ...Object.entries({ EURC, USDC }).flatMap(([name, index]) => [
    account(index, `an account for ${name} of another mint`, inAccount(index, 0, [0]), NO_WALLET),
    account(index, `an account for ${name} of another owner`, inAccount(index, 63, [0]), NO_WALLET),
    account(index, `an account for ${name} with a delegate`, inAccount(index, 72, [1]), NO_WALLET),
    account(index, `an account for ${name} that is frozen`, inAccount(index, 108, [2]), NO_WALLET),
    account(index, `an account for ${name} that another key may close`, inAccount(index, 129, [1]), NO_WALLET),
    // A flag has four bytes.
    account(index, `an account for ${name} with a delegate in the last byte`, inAccount(index, 75, [1]), NO_WALLET),
    account(index, `an account for ${name} that another key may close, in the last byte`, inAccount(index, 132, [1]), NO_WALLET),
    account(index, `an account for ${name} of 164 bytes`, bytesOf(index).subarray(0, 164), NO_WALLET),
    account(index, `an account for ${name} of 166 bytes`, Buffer.concat([bytesOf(index), Buffer.alloc(1)]), NO_WALLET),
  ]),
  // The first refusal counts: the price comes after the wallet.
  changed(SOLANA, "less EURC than the order takes, and no price", {
    swapAccounts: { [at(EURC, ".data.0")]: withAmount(EURC, solana.amountIn - 1n).toString("base64"), [at(PRICE)]: null },
  }, NO_FUNDS),
  changed(SOLANA, "less EURC than the order takes, and a delegate for the USDC", {
    swapAccounts: {
      [at(EURC, ".data.0")]: withAmount(EURC, solana.amountIn - 1n).toString("base64"),
      [at(USDC, ".data.0")]: inAccount(USDC, 72, [1]).toString("base64"),
    },
  }, NO_WALLET),
];

// The accounts of the route. One of the caller there is one that no comparison would see, and a
// program that is not on the list could reach what the caller has in it.
const { swapperAddress, sourceSwapPlan: { sourceSwap: { instructions } } } = documentOf(SOLANA, "request");
const KEY = bytesOf(EURC).subarray(32, 64);
const POOL = accounts.findIndex((one, index) => index > PRICE && one !== null && !one.executable);
const keyAt = (offset) => Buffer.concat([Buffer.alloc(offset, 1), KEY]);
/** One account more at the end of the swap, and what the node says about it. */
const withAccount = (name, pubkey, answer, options) => {
  const { programId, accounts: before, dataBase64: data } = instructions.at(-1);
  const more = [...before, { pubkey, isSigner: false, isWritable: true }];
  return changed(SOLANA, `a route with ${name}`, {
    request: inAnswer(SOLANA, (raw) => withValue(raw, "swapInstruction", { programId, accounts: more, data }), {
      [`instructions.${instructions.length - 1}.accounts`]: more,
    }),
    swapAccounts: { "result.value": [...accounts, answer] },
  }, options);
};
const SOMEONE = `${"1".repeat(31)}2`;
const program = accounts.find((one) => one?.executable);
const route = [
  account(POOL, "an account of the route with 1024 bytes", Buffer.alloc(1024, 1), PASSES),
  account(POOL, "an account of the route that starts with the wallet", keyAt(0), NO_ROUTE),
  account(POOL, "an account of the route that ends with the wallet", keyAt(1024 - 32), NO_ROUTE),
  account(POOL, "an account of the route with the wallet at an odd place", keyAt(33), NO_ROUTE),
  // It is no account of the route, but it is read and checked like one.
  account(PRICE, "a price account that names the wallet", Buffer.concat([bytesOf(PRICE), KEY]), NO_ROUTE),
  account(POOL, "an account of the route with the wallet half a byte off", Buffer.from(`0${KEY.toString("hex")}0`, "hex"), PASSES),
  ...values(SOLANA, "swapAccounts", { [at(POOL, ".executable")]: [true] }, NO_ROUTE),
  ...values(SOLANA, "swapAccounts", { [at(POOL)]: [null] }, PASSES),
  withAccount("one more account", SOMEONE, accounts[POOL], { ...PASSES, requests: 4 }),
  withAccount("another program", SOMEONE, program, { ...NO_ROUTE, requests: 4 }),
  withAccount("an account of the caller", SOMEONE, accounts[USDC], { ...NO_ROUTE, requests: 4 }),
  // The wallet comes after the route.
  changed(SOLANA, "a route with a program that is not on the list, and no wallet", {
    swapAccounts: { [at(POOL, ".executable")]: true, [at(WALLET)]: null },
  }, NO_ROUTE),
];

// An answer of another shape than the one that the client asks for.
const { slot } = documentOf(SOLANA, "getLatestBlockhash").result.context;
const shape = [
  account(POOL, "an account of the route with 1025 bytes", Buffer.alloc(1025, 1)),
  ...values(SOLANA, "swapAccounts", {
    "result.context.slot": [named("is one before that of the blockhash", slot - 1)],
    "result.value": [
      named("is one account shorter", accounts.slice(0, -1)),
      named("is one account longer", [...accounts, null]),
    ],
    [at(POOL)]: [0],
    [at(POOL, ".data")]: [named("is one text longer", [...accounts[POOL].data, "base64"]), MISSING],
    [at(POOL, ".data.0")]: ["no base64", null],
    [at(POOL, ".data.1")]: ["base58"],
    [at(POOL, ".executable")]: [MISSING, 0],
    [at(POOL, ".owner")]: [MISSING, `${swapperAddress} `],
    [at(POOL, ".lamports")]: [MISSING, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "1"],
  }),
];

export const swapBoundsCases = [
  ...onEthereum, ...onSolana, ...ownMinimum, ...wallet, ...route, ...shape,
];
