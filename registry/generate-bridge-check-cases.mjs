#!/usr/bin/env node
// Writes the cases that the five languages share to prove that each check of the bridge is there.

import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { BASES, NOW_SECONDS } from "./bridge-check-cases/bases.mjs";
import { hostedCases } from "./bridge-check-cases/hosted.mjs";
import { hostedTransactionCases } from "./bridge-check-cases/hosted-transaction.mjs";
import { orderCases } from "./bridge-check-cases/order.mjs";
import { planCases } from "./bridge-check-cases/plan.mjs";
import { settingsCases } from "./bridge-check-cases/settings.mjs";
import { sourceChainCases } from "./bridge-check-cases/source-chain.mjs";
import { sourceSwapCases } from "./bridge-check-cases/source-swap.mjs";
import { swapBoundsCases } from "./bridge-check-cases/swap-bounds.mjs";

export const OUTPUT = fileURLToPath(new URL("fixtures/mayan-swift-v2-check-cases.json", import.meta.url));

const unchanged = Object.values(BASES).map(({ baseId, answers }) => ({
  caseId: `${baseId}: nothing changes`,
  base: baseId,
  replace: [],
  expected: "success",
  requests: answers.length,
}));

export const FIXTURE = {
  nowSeconds: NOW_SECONDS,
  bases: Object.values(BASES),
  cases: [
    ...unchanged,
    ...hostedCases,
    ...hostedTransactionCases,
    ...settingsCases,
    ...orderCases,
    ...sourceSwapCases,
    ...planCases,
    ...sourceChainCases,
    ...swapBoundsCases,
  ],
};

/** One line for every base and every case, so that a change of one of them is a change of one line. */
export const render = ({ nowSeconds, bases, cases }) => {
  const lines = (rows) => rows.map((row) => `    ${JSON.stringify(row)}`).join(",\n");
  return `{\n  "nowSeconds": ${nowSeconds},\n  "bases": [\n${lines(bases)}\n  ],\n  "cases": [\n${lines(cases)}\n  ]\n}\n`;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await writeFile(OUTPUT, render(FIXTURE));
}
