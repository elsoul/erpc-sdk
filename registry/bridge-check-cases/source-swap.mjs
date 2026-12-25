// Cases for the source swap that the provider suggests: its bytes, its accounts and its limits
// before a caller signs any of it.

import capabilities from "../bridge-capabilities.json" with { type: "json" };
import {
  changed, documentOf, MISSING, named, PASSES, repeated, texts, TOO_LARGE, values, withKeyTwice,
} from "./changes.mjs";

const ETHEREUM = "prepare-eurc-ethereum-to-solana";
const SOLANA = "prepare-eurc-solana-to-ethereum";
const OTHER = "1".repeat(32);
const SOMEONE = `${"1".repeat(31)}2`;
/** How many accounts of a swap have a fixed place. Those of the pools follow them. */
const FIXED = 10;
const INVALID_ANSWER = { expected: "BRIDGE_PROVIDER_INVALID_RESPONSE", requests: 1 };

const ethereum = [
  ...texts(ETHEREUM, "answer", { "is null": () => "null", "has a key twice": withKeyTwice }, INVALID_ANSWER),
  changed(ETHEREUM, "HTTP status 300", {}, { status: 300, expected: "BRIDGE_PROVIDER_HTTP", requests: 1 }),
  ...values(ETHEREUM, "answer", { to: ["0x11"] }),
];
const { swapRouterCalldata } = documentOf(ETHEREUM, "answer");
const ofBytes = (size) => named(`has ${size} bytes`, `0x${repeated("ab", size)}`);
// The router, and what it is called with, are the provider's choice.
const calldata = [
  ...values(ETHEREUM, "answer", { swapRouterCalldata: [ofBytes(4), ofBytes(16384)] }, PASSES),
  ...values(ETHEREUM, "answer", {
    swapRouterCalldata: [ofBytes(3), ofBytes(16385), named("is half a byte shorter", swapRouterCalldata.slice(0, -1))],
  }),
];

/** A router that the signed quote names, and the answer too. */
const withRouter = (name, address, options) => changed(ETHEREUM, `${name} as the router`, {
  request: { "quote.sourceSwap.routerAddress": address },
  signedQuote: { evmSwapRouterAddress: address },
  answer: { swapRouterAddress: address },
}, options);
const { sourceTokenAddress, sourceUsdcAddress } = capabilities.capabilities.find(
  ({ bridgeCapabilityId }) => bridgeCapabilityId === "bridge-mayan-swift-v2-eurc-eth-sol",
);
const routers = [
  withRouter("another contract", `0x${"1".repeat(40)}`, PASSES),
  withRouter("EURC", sourceTokenAddress, { requests: 1 }),
  withRouter("USDC", sourceUsdcAddress, { requests: 1 }),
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

// What the route does: method, input, quoted output, slippage, two fees, then its steps.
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
    "that gives the largest number": routeWith(16, littleEndian(2n ** 64n - 1n, 8)),
    "with 100 % slippage": routeWith(24, littleEndian(10_000, 2)),
    "through another kind of pool": routeWith(33, [route[33] + 1]),
    "of 34 bytes": base64(route.subarray(0, 34)),
  }, PASSES),
  ...inRoute({
    "of another method": routeWith(7, [0]),
    "that takes more": routeWith(8, littleEndian(BigInt(amountIn) + 1n, 8)),
    "that gives less than the least output": routeWith(16, littleEndian(LEAST - 1n, 8)),
    "with more than 100 % slippage": routeWith(24, littleEndian(10_001, 2)),
    // With a sign, this number is -1.
    "with 655.35 % slippage": routeWith(24, littleEndian(65_535, 2)),
    "with a fee for the platform": routeWith(26, littleEndian(1, 2)),
    "with a fee on a better price": routeWith(28, littleEndian(1, 2)),
    "of 33 bytes": base64(route.subarray(0, 33)),
    "without bytes": "",
  }),
  ...values(SOLANA, "answer", {
    "swapInstruction.accounts.0.more": [1],
    "swapInstruction.accounts.0.isWritable": [null],
    "swapInstruction.accounts.1.isSigner": [0],
  }),
];

// Every account has its own place in an instruction, up to the tenth of a swap. With another one
// there, or with other rights, the swap could take from the caller, or pay someone else.
const placesOf = (place, accounts) => values(SOLANA, "answer", Object.fromEntries(
  accounts.flatMap(({ isSigner, isWritable }, index) => [
    [`${place}.accounts.${index}.pubkey`, [SOMEONE]],
    [`${place}.accounts.${index}.isSigner`, [!isSigner]],
    [`${place}.accounts.${index}.isWritable`, [!isWritable]],
  ]),
));
const { accounts: swapAccounts } = swap.swapInstruction;
const [pool] = swapAccounts.slice(FIXED);
/** Where the caller stands a second time: among the accounts of a pool, and there without signing. */
const again = swapAccounts.findLastIndex(({ pubkey }) => pubkey === swapAccounts[0].pubkey);
const poolAccounts = (count) => named(`has ${FIXED + count} accounts`, [...swapAccounts.slice(0, FIXED), ...Array(count).fill(pool)]);
const accounts = [
  ...placesOf("swapInstruction", swapAccounts.slice(0, FIXED)),
  ...placesOf("setupInstructions.0", swap.setupInstructions[0].accounts),
  // The pools, and the words about them, are the provider's choice. None of their accounts signs.
  ...values(SOLANA, "answer", {
    [`swapInstruction.accounts.${FIXED}.pubkey`]: [SOMEONE],
    [`swapInstruction.accounts.${FIXED}.isWritable`]: [!pool.isWritable],
    "swapInstruction.accounts": [poolAccounts(0), poolAccounts(64 - FIXED)],
    quoteResponse: [MISSING],
  }, PASSES),
  ...values(SOLANA, "answer", {
    [`swapInstruction.accounts.${FIXED}.isSigner`]: [true],
    [`swapInstruction.accounts.${again}.isSigner`]: [true],
    [`swapInstruction.accounts.${swapAccounts.length - 1}.isSigner`]: [true],
    "swapInstruction.accounts": [poolAccounts(65 - FIXED), named("has 9 accounts", swapAccounts.slice(0, FIXED - 1))],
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
  ...ethereum, ...calldata, ...routers, ...routes, ...accounts, ...computeBudget, ...setup, ...rest,
];
