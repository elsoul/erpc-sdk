// Cases for the source swap that the provider suggests: its bytes, its accounts and its limits
// before a caller signs any of it.

import {
  changed, documentOf, MISSING, named, PASSES, repeated, texts, TOO_LARGE, values, withKeyTwice,
} from "./changes.mjs";

const ETHEREUM = "prepare-eurc-ethereum-to-solana";
const SOLANA = "prepare-eurc-solana-to-ethereum";
const RAYDIUM = "prepare-eurc-solana-to-ethereum-raydium";
const OTHER = "1".repeat(32);
const SOMEONE = `${"1".repeat(31)}2`;
const INVALID_ANSWER = { expected: "BRIDGE_PROVIDER_INVALID_RESPONSE", requests: 1 };

const ethereum = [
  ...texts(ETHEREUM, "answer", { "is null": () => "null", "has a key twice": withKeyTwice }, INVALID_ANSWER),
  changed(ETHEREUM, "HTTP status 300", {}, { status: 300, expected: "BRIDGE_PROVIDER_HTTP", requests: 1 }),
  ...values(ETHEREUM, "answer", { to: ["0x11"] }),
];
const { swapRouterCalldata } = documentOf(ETHEREUM, "answer");
const ofBytes = (size) => named(`has ${size} bytes`, `${swapRouterCalldata.slice(0, 10)}${repeated("00", size - 4)}`);
const calldata = [
  ...values(ETHEREUM, "answer", { swapRouterCalldata: [ofBytes(16384)] }, PASSES),
  ...values(ETHEREUM, "answer", {
    swapRouterCalldata: [ofBytes(16385), named("is half a byte shorter", swapRouterCalldata.slice(0, -1))],
  }),
];

const swap = documentOf(SOLANA, "answer");
const { amountIn } = documentOf(SOLANA, "request").quote;
const { minimumIntermediateAmount } = documentOf("local-build-eurc-solana-to-ethereum", "request").sourceSwapPlan;
const LEAST = BigInt(minimumIntermediateAmount);
const littleEndian = (value, size) => {
  const bytes = Buffer.alloc(16);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes.subarray(0, size);
};
const base64 = (...parts) => Buffer.concat(parts.map((part) => Buffer.from(part))).toString("base64");

// What the route does: method, input, least output, slippage, fee of the platform, then the pool.
const route = Buffer.from(swap.swapInstruction.data, "base64");
const routeWith = (offset, bytes) => {
  const next = Buffer.from(route);
  Buffer.from(bytes).copy(next, offset);
  return base64(next);
};
const inRoute = (list, options) => Object.entries(list).map(([name, data]) =>
  changed(SOLANA, `a route ${name}`, { answer: { "swapInstruction.data": data } }, options));
const routes = [
  ...inRoute({
    "that gives exactly the least output": routeWith(16, littleEndian(LEAST, 8)),
    "with 100 % slippage": routeWith(24, littleEndian(10_000, 2)),
  }, PASSES),
  ...inRoute({
    "of another method": routeWith(7, [0]),
    "that takes more": routeWith(8, littleEndian(BigInt(amountIn) + 1n, 8)),
    "that gives less than the least output": routeWith(16, littleEndian(LEAST - 1n, 8)),
    "with more than 100 % slippage": routeWith(24, littleEndian(10_001, 2)),
    "with a fee for the platform": routeWith(26, littleEndian(1, 2)),
    "through another kind of pool": routeWith(33, [route[33] + 1]),
    "without its last byte": base64(route.subarray(0, 27)),
    "without bytes": "",
  }),
  ...values(SOLANA, "answer", {
    "swapInstruction.accounts": [named("is one account longer", [...swap.swapInstruction.accounts, swap.swapInstruction.accounts[0]])],
    "swapInstruction.accounts.0.more": [1],
    "swapInstruction.accounts.0.isWritable": [null],
    "swapInstruction.accounts.1.isSigner": [0],
  }),
];

// Every account has its own place in an instruction. With another one there, the swap could take
// from the caller, or pay someone else.
const withSomeoneAt = (baseId, place, { accounts }) => values(baseId, "answer", Object.fromEntries(
  accounts.map((_, index) => [`${place}.accounts.${index}.pubkey`, [SOMEONE]]),
));
const accounts = [
  ...withSomeoneAt(SOLANA, "swapInstruction", swap.swapInstruction),
  ...withSomeoneAt(RAYDIUM, "swapInstruction", documentOf(RAYDIUM, "answer").swapInstruction),
  ...withSomeoneAt(SOLANA, "setupInstructions.0", swap.setupInstructions[0]),
];

// The quote behind the route must name the same tokens, amounts and pool.
const [step] = swap.quoteResponse.raw.routePlan;
const plans = [
  ...values(SOLANA, "answer", {
    "quoteResponse.raw.routePlan.0.swapInfo.outAmount": [String(LEAST)],
  }, PASSES),
  ...values(SOLANA, "answer", {
    quoteResponse: [MISSING],
    "quoteResponse.raw": [MISSING],
    "quoteResponse.inputMint": [OTHER],
    "quoteResponse.outputMint": [OTHER],
    "quoteResponse.raw.inputMint": [OTHER],
    "quoteResponse.raw.outputMint": [OTHER],
    "quoteResponse.raw.routePlan": [MISSING, named("has two steps", [step, step])],
    "quoteResponse.raw.routePlan.0.swapInfo": [MISSING],
    "quoteResponse.raw.routePlan.0.swapInfo.inputMint": [OTHER],
    "quoteResponse.raw.routePlan.0.swapInfo.outputMint": [OTHER],
    "quoteResponse.raw.routePlan.0.swapInfo.ammKey": [OTHER],
    "quoteResponse.raw.routePlan.0.swapInfo.outAmount": [String(LEAST - 1n)],
  }),
];

const [budget] = swap.computeBudgetInstructions;
const budgets = (list, options) => Object.entries(list).map(([name, instructions]) =>
  changed(SOLANA, `a compute budget ${name}`, { answer: { computeBudgetInstructions: instructions } }, options));
const units = (count, size = 4) => ({ ...budget, data: base64([2], littleEndian(count, size)) });
const price = (amount, size = 8) => ({ ...budget, data: base64([3], littleEndian(amount, size)) });
const computeBudget = [
  ...budgets({
    "of 1,400,000 units for the highest price": [units(1_400_000), price(100_000)],
  }, PASSES),
  ...budgets({
    "of 1,400,001 units": [units(1_400_001)],
    "for a price over the highest": [price(100_001)],
    "with two prices": [price(1), price(1)],
    "with a limit of 5 bytes": [units(1, 5)],
    "with a price of 9 bytes": [price(1, 9)],
    "with another method": [{ ...budget, data: base64([4], littleEndian(1, 8)) }],
    "without a method": [{ ...budget, data: "" }],
    "with an account": [{ ...budget, accounts: swap.swapInstruction.accounts.slice(0, 1) }],
    "of another program": [{ ...budget, programId: OTHER }],
  }),
  ...values(SOLANA, "answer", {
    computeBudgetInstructions: [{}],
    "computeBudgetInstructions.0.accounts": [{}],
  }),
];

// The accounts that the swap opens: that of the order, and at most that of the caller.
const [forOrder, forCaller] = swap.setupInstructions;
const accountOf = (at, change) => ({
  ...forOrder,
  accounts: forOrder.accounts.map((account, index) => (index === at ? { ...account, ...change } : account)),
});
const setups = (list, options) => Object.entries(list).map(([name, instructions]) =>
  changed(SOLANA, `a setup ${name}`, { answer: { setupInstructions: instructions } }, options));
const setup = [
  ...setups({ "for the order alone": [forOrder] }, PASSES),
  ...setups({
    "for the caller alone": [forCaller],
    "for the order twice": [forOrder, forOrder],
    "of another program": [{ ...forOrder, programId: OTHER }],
    "with another method": [{ ...forOrder, data: base64([2]) }],
    "whose payer does not sign": [accountOf(0, { isSigner: false })],
    "with an account more": [{ ...forOrder, accounts: [...forOrder.accounts, forOrder.accounts[0]] }],
  }),
  ...values(SOLANA, "answer", {
    "setupInstructions.0.more": [1],
    "setupInstructions.0.data": [null, "no base64"],
  }),
];

const table = (index) => `${"1".repeat(31)}${"23456789A"[index]}`;
const tables = (count) => named(`has ${count} tables`, Array.from({ length: count }, (_, index) => table(index)));
const rest = [
  ...values(SOLANA, "answer", {
    addressLookupTableAddresses: [tables(8)], separateSwapTx: [null, false], jito: [null, false],
  }, PASSES),
  ...values(SOLANA, "answer", {
    addressLookupTableAddresses: [tables(9), MISSING, {}],
    "addressLookupTableAddresses.0": [null],
    tokenLedgerInstruction: [{}],
    cleanupInstruction: [{}],
    simulationError: [{}],
    otherInstructions: [MISSING, null, named("is a transfer", [budget])],
    separateSwapTx: [true, 0],
    jito: [true, 0],
    computeUnitLimit: [1_400_001, -1, "1"],
    prioritizationFeeLamports: [-1, "1"],
  }),
  ...values(SOLANA, "answer", { more: [TOO_LARGE] }, INVALID_ANSWER),
  changed(SOLANA, "an answer of over a MiB", {
    answer: { more: repeated("x", 1024 * 1024) },
  }, INVALID_ANSWER),
];

export const sourceSwapCases = [
  ...ethereum, ...calldata, ...routes, ...accounts, ...plans, ...computeBudget, ...setup, ...rest,
];
