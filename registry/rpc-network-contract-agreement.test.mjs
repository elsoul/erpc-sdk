// The contract agrees with the files beside it: its schema and the shared fixture.

import assert from "node:assert/strict";
import test from "node:test";

import contract from "./rpc-network-contract.json" with { type: "json" };
import schema from "./rpc-network-contract.schema.json" with { type: "json" };
import fixture from "./fixtures/rpc-chain-contract-cases.json" with { type: "json" };

test("the schema and the contract have the same number of entries in every list", () => {
  const lists = Object.entries(contract).filter(([, entries]) => Array.isArray(entries));
  for (const [name, { length }] of lists) {
    const { minItems, maxItems } = schema.properties[name];
    assert.deepEqual({ minItems, maxItems }, { minItems: length, maxItems: length }, name);
  }
});

test("the evidence of an exception names a case that has it", () => {
  for (const { exceptionId, evidence } of contract.compatibilityExceptions) {
    const cases = fixture.cases.filter((entry) => entry.exceptionIds.includes(exceptionId));
    assert.ok(cases.some(({ caseId }) => evidence.join(" ").includes(caseId)), `${exceptionId} names no case that has it`);
  }
});
