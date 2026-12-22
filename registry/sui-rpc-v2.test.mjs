import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { SUI_OUTPUTS, SUI_SCHEMA, renderSui, suiVectors, validateSuiSchema } from "./generate-sui-rpc-v2.mjs";
import { CONTRACT } from "./rpc-network-contract.mjs";

test("every generated Sui file matches the schema", async () => {
  for (const [output, relative] of Object.entries(SUI_OUTPUTS)) {
    assert.equal(await readFile(new URL(`../${relative}`, import.meta.url), "utf8"), renderSui(output), `${relative} is stale; run registry/generate-sui-rpc-v2.mjs --write --language all`);
  }
});

test("the schema and the contract name the same Sui methods", () => {
  const named = ({ publicOperation, wireOperation, effect }) => ({ publicOperation, wireOperation, effect });
  const { methods } = CONTRACT.methodSets.find((entry) => entry.methodSetId === "sui-rpc-v2");
  assert.deepEqual(SUI_SCHEMA.methods.map(named), methods.map(named));
});

test("the vectors set every field of every message", () => {
  const fields = SUI_SCHEMA.messages.flatMap((message) => message.fields.map((field) => `${message.name}.${field.name}`));
  assert.deepEqual([...suiVectors().covered].sort(), fields.sort());
});

test("a schema that contradicts itself is rejected", () => {
  const message = (schema, name) => schema.messages.find((entry) => entry.name === name);
  for (const [mutate, expected] of [
    [(schema) => { schema.messages.push({ name: "Unused", fields: [] }); }, /Unused is not used/u],
    [(schema) => { schema.messages = schema.messages.filter((entry) => entry.name !== "Balance"); }, /Balance is not defined/u],
    [(schema) => { message(schema, "Balance").fields[1].number = message(schema, "Balance").fields[0].number; }, /Balance repeats a field/u],
    [(schema) => { message(schema, "Balance").fields[0].type = "fixed64"; }, /unknown type/u],
    [(schema) => { schema.methods[0].wireOperation = "/other.v1.Service/GetCheckpoint"; }, /not a Sui RPC v2 path/u],
    [(schema) => { schema.methods[0].request = "GetEpochRequest"; }, /wrong request message/u],
  ]) {
    const schema = structuredClone(SUI_SCHEMA);
    mutate(schema);
    assert.throws(() => validateSuiSchema(schema), expected);
  }
});
