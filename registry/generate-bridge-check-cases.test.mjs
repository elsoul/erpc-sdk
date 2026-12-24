import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { FIXTURE, OUTPUT, render } from "./generate-bridge-check-cases.mjs";

test("the fixture of the bridge checks is what its generator writes", async () => {
  const current = await readFile(OUTPUT, "utf8") === render(FIXTURE);
  assert.ok(current, "run node registry/generate-bridge-check-cases.mjs");
});

test("every check case of the bridge has an ID of its own", () => {
  const ids = FIXTURE.cases.map(({ caseId }) => caseId);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), []);
});
