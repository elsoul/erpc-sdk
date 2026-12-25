// Cases for the plan that a caller passes back for a local build: it must be the very plan that
// was prepared for this quote. A plan with a changed value here has the right hash all the same,
// so that the value itself is what a check has to notice.

import { createHash } from "node:crypto";

import { BASES, NOW_SECONDS } from "./bases.mjs";
import { changed, documentOf, named, PASSES, UNTYPED, values, withValue } from "./changes.mjs";

const BASE = "local-build-eurc-ethereum-to-solana";
const SOLANA = "local-build-eurc-solana-to-ethereum";
const DIRECT = "local-build-usdc-solana-to-ethereum";
const OTHER = "1".repeat(64);

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
};

const hashOf = ({ quoteBindingHash, sourceSwap: { rawProviderSourceSwapJson: _, ...sourceSwap } }) =>
  sha256(JSON.stringify(sorted({ quoteBindingHash, sourceSwap })));

/** Other values in the plan of a request, by their place, and the hash that belongs to them. */
const inPlan = (baseId, places) => {
  const { sourceSwapPlan: plan } = documentOf(baseId, "request");
  if (hashOf(plan) !== plan.planHash) throw new Error("the hash of a plan is made in another way");
  const planHash = hashOf(Object.entries(places).reduce((value, [place, other]) => withValue(value, place, other), plan));
  const all = planHash === plan.planHash ? places : { ...places, planHash };
  return Object.fromEntries(Object.entries(all).map(([place, value]) => [`sourceSwapPlan.${place}`, value]));
};
const withPlan = (name, places) => changed(BASE, `a plan ${name}`, { request: inPlan(BASE, places) });

const { orderNonce, sourceSwapPlan: plan } = documentOf(BASE, "request");
const bound = [
  withPlan("of another kind", { planKind: "other" }),
  withPlan("of another provider", { providerId: "other" }),
  withPlan("for another direction", { capabilityId: "other" }),
  withPlan("for another quote", { quoteId: `0x${"1".repeat(32)}` }),
  withPlan("for another signed text", { rawQuoteSha256: OTHER }),
  withPlan("for another order", { orderHash: `0x${OTHER}` }),
  withPlan("for another middle amount", { minimumIntermediateAmount: "1" }),
  withPlan("from another chain", { sourceChainId: plan.destinationChainId }),
  withPlan("to another chain", { destinationChainId: plan.sourceChainId }),
  withPlan("from another token", { sourceTokenDeploymentId: plan.destinationTokenDeploymentId }),
  withPlan("to another token", { destinationTokenDeploymentId: plan.sourceTokenDeploymentId }),
  withPlan("of another caller", { swapperAddress: `0x${"1".repeat(40)}` }),
  withPlan("to another address", { destinationAddress: "1".repeat(32) }),
  withPlan("with other bytes for the router", {
    "sourceSwap.calldata": `${plan.sourceSwap.calldata.slice(0, -2)}11`,
  }),
  withPlan("with the hash of another answer", { "sourceSwap.rawResponseSha256": OTHER }),
  ...values(BASE, "request", {
    "sourceSwapPlan.quoteBindingHash": [OTHER],
    orderNonce: [`${orderNonce} `],
    "quote.sourceSwap.routerAddress": [
      named("is in capitals", `0x${plan.sourceSwap.routerAddress.slice(2).toUpperCase()}`),
    ],
  }),
];

// Whoever changes the quote or the swap can also make the plan again, with every hash right. So the
// local build, the last step before a signature, looks at what is in them once more.
const BOUND = [
  "capabilityId", "destinationAddress", "destinationChainId", "destinationTokenDeploymentId", "orderNonce",
  "quoteId", "rawQuoteSha256", "sourceChainId", "sourceTokenDeploymentId", "swapperAddress",
];
const bindingOf = (value) => sha256(JSON.stringify(Object.fromEntries(BOUND.map((key) => [key, value[key]]))));
/** The plan of a request, made again for another signed text, and other values in it. */
export const planFor = (baseId, change, places = {}) => {
  const { sourceSwapPlan } = documentOf(baseId, "request");
  if (bindingOf(sourceSwapPlan) !== sourceSwapPlan.quoteBindingHash) throw new Error("the binding of a plan is made in another way");
  const rawQuoteSha256 = sha256(change(BASES[baseId].texts.signedQuote));
  const quoteBindingHash = bindingOf({ ...sourceSwapPlan, rawQuoteSha256 });
  return inPlan(baseId, { rawQuoteSha256, quoteBindingHash, ...places });
};
const withPlanFor = (baseId, name, change, options) => changed(baseId, `${name}, and a plan for it`, {
  signedQuote: change,
  request: planFor(baseId, change),
}, options);
/** What the caller pays for each compute unit, in a quote that the provider signed. */
const withFee = (fee, options) => withPlanFor(DIRECT, `a priority fee of ${fee}`, (text) =>
  text.replace(/"suggestedPriorityFee": [0-9]+/u, `"suggestedPriorityFee": ${fee}`), options);

/** Another answer of the provider in the plan of a request, and what the plan reads from it. */
export const inAnswer = (baseId, change, read) => {
  const { rawProviderSourceSwapJson } = documentOf(baseId, "request").sourceSwapPlan.sourceSwap;
  const answer = JSON.stringify(change(JSON.parse(rawProviderSourceSwapJson)));
  return inPlan(baseId, Object.fromEntries(Object.entries({
    ...read, rawProviderSourceSwapJson: answer, rawResponseSha256: sha256(answer),
  }).map(([place, value]) => [`sourceSwap.${place}`, value])));
};
const SOMEONE = `${"1".repeat(31)}2`;
const { instructions } = documentOf(SOLANA, "request").sourceSwapPlan.sourceSwap;
const madeAgain = [
  withPlanFor(BASE, "a signed quote with 59 seconds left", (text) =>
    text.replace(/"deadline64": "[0-9]+"/u, `"deadline64": "${NOW_SECONDS + 59}"`), { expected: "BRIDGE_QUOTE_EXPIRED" }),
  withPlanFor(BASE, "less to receive in the signed quote", (text) =>
    text.replace(/"minReceivedBaseUnits": "[0-9]+"/u, '"minReceivedBaseUnits": "1"')),
  withFee(100_000, PASSES),
  withFee(100_001),
  withPlanFor(DIRECT, "a fee for the submission", (text) =>
    text.replace('"submitRelayerFee64": "0"', '"submitRelayerFee64": "1"')),
  changed(SOLANA, "a swap that pays someone else, and a plan for it", {
    request: inAnswer(
      SOLANA,
      (answer) => withValue(answer, "swapInstruction.accounts.7.pubkey", SOMEONE),
      { [`instructions.${instructions.length - 1}.accounts.7.pubkey`]: SOMEONE },
    ),
  }),
];

const shape = [
  ...values(BASE, "request", { more: [1], "sourceSwapPlan.more": [1] }, UNTYPED),
  ...values(DIRECT, "request", {
    "sourceSwapPlan.sourceSwap.more": [1],
    "sourceSwapPlan.sourceSwap.kind": [null],
  }, UNTYPED),
];

export const planCases = [...bound, ...madeAgain, ...shape];
