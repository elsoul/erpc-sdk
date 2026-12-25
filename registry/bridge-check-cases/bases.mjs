// The documents that the check cases start from, taken from the two frozen bridge fixtures. Every
// base passes in every language as it is, and a case changes one thing in it.

import hosted from "../fixtures/mayan-swift-v2-cases.json" with { type: "json" };
import local from "../fixtures/mayan-swift-v2-local-build-cases.json" with { type: "json" };

export const NOW_SECONDS = 1_789_600_000;

const json = JSON.stringify;
const compact = (text) => json(JSON.parse(text));
const byId = (rows, key) => Object.fromEntries(rows.map((row) => [row[key], row]));
const hostedCases = byId(hosted.cases, "caseId");
const localCases = byId(local.cases, "caseId");
const quotes = byId(local.quotes, "quoteId");
const mocks = byId([...local.sourceSwapMocks, ...local.rpcMocks], "mockId");

// No test calls this address: every language puts its own answers behind it.
const NODE = { httpUrl: "https://node.example" };

/** A quote as a base keeps it: the text that the provider signed is a document of its own. */
const withoutSignedText = ({ rawSignedQuoteJson: _, ...quote }) => quote;

/** The same, with the signed text without spaces, so that a case can change one value in it. */
const compactQuote = (quote) => {
  const signedQuote = compact(quote.rawSignedQuoteJson);
  const { sourceSwap, ...rest } = withoutSignedText(quote);
  const providerMinimumAmount = String(JSON.parse(signedQuote).minMiddleAmount);
  return { signedQuote, quote: { ...rest, sourceSwap: { ...sourceSwap, providerMinimumAmount } } };
};

const quoteBase = (baseId, { request, providerBody }) => ({
  baseId,
  method: "quote",
  answers: ["answer"],
  texts: { config: "{}", request: json(request), answer: compact(providerBody) },
});

const hostedBuildBase = (baseId, { request, providerBody, quoteCaseId }) => {
  const { quote, signedQuote } = compactQuote(hostedCases[quoteCaseId].expected.value[0]);
  return {
    baseId,
    method: "build",
    answers: ["answer"],
    texts: {
      config: json({ allowUnauthenticatedBuild: true }),
      request: json({ quote, ...request }),
      signedQuote,
      answer: compact(providerBody),
    },
  };
};

const statusBase = (baseId, { request, providerBody }) => ({
  baseId,
  method: "status",
  answers: ["answer"],
  texts: { config: "{}", request: json(request), answer: compact(providerBody) },
});

const orderOf = ({ quoteRef: _, ...order }) => order;

const prepareBase = (route) => {
  const { context, sourceSwapMockIds } = localCases[`prepare-${route}`];
  const { quote, signedQuote } = compactQuote(quotes[context.quoteRef].normalizedQuote);
  const answers = sourceSwapMockIds.map((id) => ["answer", compact(mocks[id].response.body)]);
  return {
    baseId: `prepare-${route}`,
    method: "prepareSourceSwap",
    answers: answers.map(([name]) => name),
    texts: {
      config: json({ localBuild: {} }),
      request: json({ quote, ...orderOf(context) }),
      signedQuote,
      ...Object.fromEntries(answers),
    },
  };
};

/** The document of a call to a node: its method, or `swapAccounts` for the second read of accounts. */
const documentFor = (call) => {
  const { method, params } = JSON.parse(call);
  return method === "getMultipleAccounts" && "dataSlice" in params[1] ? "swapAccounts" : method;
};

/** Answers of a node, by document, and a short answer for the code of a contract. */
const nodeAnswer = ({ request, response }) => {
  const document = documentFor(request.body);
  const body = JSON.parse(response.body);
  return [document, json(document === "eth_getCode" ? { ...body, result: "0x6001" } : body)];
};

const localBuildBase = (route) => {
  const { context, rpcMockIds, rpcTrace, sourceSwapPlanRef } = localCases[`build-${route}`];
  const { normalizedQuote } = quotes[context.quoteRef];
  const answers = rpcTrace.map(({ body }) => documentFor(body));
  const node = answers[0].startsWith("eth_") ? "ethereumRpc" : "solanaRpc";
  return {
    baseId: `local-build-${route}`,
    method: "buildLocalUnsigned",
    answers,
    texts: {
      config: json({ localBuild: { [node]: NODE } }),
      request: json({
        quote: withoutSignedText(normalizedQuote),
        ...orderOf(context),
        sourceSwapPlan: localCases[sourceSwapPlanRef].expected.value,
      }),
      // The plan binds these exact bytes, spaces and all.
      signedQuote: normalizedQuote.rawSignedQuoteJson,
      ...Object.fromEntries(rpcMockIds.map((id) => nodeAnswer(mocks[id]))),
    },
  };
};

export const BASES = byId([
  quoteBase("quote", hostedCases["quote-eth-sol-synthetic"]),
  hostedBuildBase("hosted-build-eurc-ethereum-to-solana", hostedCases["build-eth-sol-synthetic"]),
  hostedBuildBase("hosted-build-eurc-solana-to-ethereum", hostedCases["build-sol-eth-synthetic"]),
  hostedBuildBase("hosted-build-usdc-solana-to-ethereum", hostedCases["build-usdc-sol-eth-synthetic"]),
  statusBase("status", hostedCases["status-eth-completed-synthetic"]),
  prepareBase("eurc-ethereum-to-solana"),
  prepareBase("eurc-solana-to-ethereum"),
  prepareBase("usdc-ethereum-to-solana"),
  localBuildBase("eurc-ethereum-to-solana"),
  localBuildBase("eurc-solana-to-ethereum"),
  localBuildBase("usdc-ethereum-to-solana"),
  localBuildBase("usdc-solana-to-ethereum"),
], "baseId");
