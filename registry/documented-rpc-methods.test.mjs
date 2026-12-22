import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { documentedModel, documentedOutputs } from "./generate-documented-rpc-methods.mjs";
import { CONTRACT, LANGUAGES, computeDigest, validateContract } from "./rpc-network-contract.mjs";

test("every generated method file matches the contract", async () => {
  for (const [relative, expected] of documentedOutputs("all")) {
    assert.equal(await readFile(new URL(`../${relative}`, import.meta.url), "utf8"), expected, `${relative} is stale; run registry/generate-documented-rpc-methods.mjs --write --language all`);
  }
});

test("each language spells a method one way and never twice", () => {
  const names = Object.fromEntries(documentedModel().methods.map((method) => [method.wireOperation, method.publicNames]));
  assert.deepEqual(names.eth_chainId, { typescript: "eth_chainId", rust: "eth_chain_id", python: "eth_chain_id", go: "EthChainID", ruby: "eth_chain_id" });
  assert.equal(names.eth_simulateV1.python, "eth_simulate_v1");
  assert.equal(names.debug_traceBlockByHash.go, "DebugTraceBlockByHash");
  for (const language of LANGUAGES) {
    const spelled = Object.values(names).map((entry) => entry[language]);
    assert.equal(new Set(spelled).size, spelled.length, language);
  }
});

test("a client whose methods, limits or parameters drift is rejected", () => {
  const set = (value, id) => value.methodSets.find((entry) => entry.methodSetId === id);
  const client = (value, id) => value.clientContracts.find((entry) => entry.clientContractId === id);
  for (const [mutate, message] of [
    [(value) => { set(value, "evm-core").methods.pop(); }, /wire methods differ/u],
    [(value) => { set(value, "evm-core").methods[0].effect = "write"; }, /effect is unsupported/u],
    [(value) => { delete set(value, "evm-core").methods[1].parameters[0].name; }, /name/u],
    [(value) => { set(value, "evm-core").methods[1].parameters[0].optional = true; set(value, "evm-core").methods[1].parameters[1].optional = undefined; }, /required parameter after an optional one/u],
    [(value) => { set(value, "documented-monad").memberMethodSetIds.push("evm-peer"); }, /members differ/u],
    [(value) => { client(value, "client-polygon-rpc").batchLimit = 256; }, /batchLimit/u],
    [(value) => { client(value, "client-bitcoin-rpc").batchLimit = 256; }, /batchLimit/u],
    [(value) => { client(value, "client-tron-rpc").httpPathMethodSetIds.pop(); }, /httpPathMethodSetIds/u],
    [(value) => { set(value, "tron-wallet").methods[0].encoding = "named"; }, /must post to a path/u],
    [(value) => { set(value, "near-extended").methods[2].fixedParameters.request_type = 1; }, /fixedParameters/u],
    [(value) => { client(value, "client-polygon-rpc").subscriptionOperations = ["eth_subscribe"]; }, /subscriptionOperations/u],
  ]) {
    const value = structuredClone(CONTRACT);
    mutate(value);
    value.contentDigest = computeDigest(value);
    assert.throws(() => validateContract(value), message);
  }
});

test("resolved methods are in wire-name order without duplicates", () => {
  const { clients, services } = documentedModel();
  for (const [name, wires] of [
    ...clients.map((client) => [client.stem, client.methods.map((method) => method.wireOperation)]),
    ...services.map((service) => [service.methodSetId, service.wireOperations]),
  ]) assert.deepEqual(wires, [...new Set(wires)].sort(), name);
});

test("every method set is used by a client, except the catalog of Ethereum and Avalanche", () => {
  const used = new Set([
    ...CONTRACT.methodSets.flatMap((set) => set.memberMethodSetIds ?? []),
    ...CONTRACT.clientContracts.flatMap((client) => [client.methodSetId, ...(client.extraMethodSetIds ?? []), ...(client.httpPathMethodSetIds ?? [])]),
  ]);
  // Go generates the typed methods of those two chains from it.
  assert.deepEqual(CONTRACT.methodSets.map((set) => set.methodSetId).filter((id) => !used.has(id)), ["evm-ethereum"]);
});
