// Cases for the settings of a client: its endpoints, its key and the time that a quote must have
// left. A setting that a language accepts makes it call that address, so no endpoint here passes.

import { NOW_SECONDS } from "./bases.mjs";
import { changed, PASSES, UNTYPED, values } from "./changes.mjs";

const PREPARE = "prepare-eurc-ethereum-to-solana";
const BUILD = "hosted-build-eurc-ethereum-to-solana";

// Every address breaks another rule: https (or this machine), a host, no user, no query, no part
// behind `#`, a port that exists, and no space.
const endpoints = [
  ...values("quote", "config", {
    builderEndpoint: [
      "ws://localhost",
      "https:bridge.example",
      "https://:443",
      "https://[::1",
      "https://bridge.example:70000",
      "https://name@bridge.example",
      "https://bridge.example#",
      "https://bridge.example ",
    ],
  }),
  ...values("status", "config", { explorerEndpoint: ["https://bridge.example?"] }),
  ...values(PREPARE, "config", {
    "localBuild.sourceSwapEndpoint": [
      "ws://localhost",
      "https://",
      "https://[::1",
      "https://name@bridge.example",
      "https://bridge.example?a=1",
      "https://bridge.example#a",
      " https://bridge.example",
    ],
  }),
];

const others = [
  ...values("quote", "config", {
    builderEndpoint: [1],
    builderApiKey: [[]],
    timeoutMs: [0, "text", true],
    minimumQuoteValiditySeconds: [-1, 60.5, true],
    localBuild: [[], { other: 1 }],
    other: [1],
  }, UNTYPED),
  ...values("quote", "config", { minimumQuoteValiditySeconds: [300] }, PASSES),
  ...values("quote", "config", { minimumQuoteValiditySeconds: [301] }),
  ...values(BUILD, "config", { allowUnauthenticatedBuild: [1] }, UNTYPED),
  ...values(BUILD, "config", { builderApiKey: ["key\n", "key\u007f"] }),
  changed(BUILD, "an empty key, and a build without one is not allowed", {
    config: () => '{"builderApiKey":""}',
  }, { expected: "BRIDGE_PROVIDER_AUTH_REQUIRED" }),
  changed("local-build-usdc-solana-to-ethereum", "no node of the source chain", {
    config: () => "{}",
  }, { expected: "BRIDGE_LOCAL_RPC_REQUIRED" }),
];

const deadline = (seconds) => String(NOW_SECONDS + seconds);
const secondsLeft = (seconds, request = {}) => ({
  signedQuote: (text) => text.replace(/("deadline64": ?)"[0-9]+"/u, `$1"${deadline(seconds)}"`),
  request: { "quote.deadline": deadline(seconds), ...request },
});
const withSecondsLeft = (base, seconds, options) =>
  changed(base, `a quote with ${seconds} seconds left`, secondsLeft(seconds), options);
const TOO_FAR = { reason: "deadline-too-far" };
const deadlines = [
  withSecondsLeft(PREPARE, 60, PASSES),
  // An order can lock the tokens until its deadline: at most a day.
  withSecondsLeft(PREPARE, 86_400, PASSES),
  withSecondsLeft(PREPARE, 86_401, TOO_FAR),
  withSecondsLeft("local-build-usdc-solana-to-ethereum", 86_401, TOO_FAR),
  // The quote itself comes before what the caller wants of it.
  changed("local-build-usdc-solana-to-ethereum", "a quote with 86401 seconds left, and a minimum over it",
    secondsLeft(86_401, { minimumSourceUsdcAmount: String(2n ** 64n - 1n) }), TOO_FAR),
  // The quote around it still says that there is time.
  changed(PREPARE, "a signed quote with 59 seconds left", {
    signedQuote: { deadline64: deadline(59) },
  }, { expected: "BRIDGE_QUOTE_EXPIRED" }),
];

export const settingsCases = [...endpoints, ...others, ...deadlines];
