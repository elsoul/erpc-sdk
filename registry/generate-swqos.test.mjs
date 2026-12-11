import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { REGION_IDS, parseArguments, readSource, renderRust, validateSwqos } from "./generate-swqos.mjs";

const vectorsUrl = new URL("./swqos-check-vectors.json", import.meta.url);
const clone = (value) => structuredClone(value);

test("the SWQoS data is valid and every value names a declared source", async () => {
  const data = await readSource();
  assert.deepEqual(data.regions.map((region) => region.region), REGION_IDS);
  const mutations = [
    ["unknown source", (copy) => { copy.regions[0].quicAddress.source = "nowhere"; }],
    ["missing source", (copy) => { delete copy.quic.alpn.source; }],
    ["region order", (copy) => { copy.regions.reverse(); }],
    ["bad address", (copy) => { copy.regions[1].quicAddress.value = "198.13.134.300:11809"; }],
    ["server identity in the data", (copy) => { copy.regions[2].serverIdentity = { value: "AfBSu7sXKVM9nbMAJXWqcJdRZWPTXkuWxxrbEByrrBfS", source: "dashboard" }; }],
    ["undated source", (copy) => { copy.sources.dashboard.asOf = "27 November"; }],
    ["missing provider", (copy) => { delete copy.provider; }],
    ["provider that is not an id", (copy) => { copy.provider = "Erpc-Swqos"; }],
    ["stream limit below a legacy transaction", (copy) => { copy.quic.limits.maxStreamBytes.value = 1000; }],
  ];
  for (const [name, mutate] of mutations) {
    const copy = clone(data);
    mutate(copy);
    assert.throws(() => validateSwqos(copy), undefined, name);
  }
});

test("the Rust rendering follows the data", async () => {
  const data = await readSource();
  const rendered = renderRust(data);
  assert.match(rendered, /Self::Frankfurt => "64\.130\.57\.62:11809"/u);
  const moved = clone(data);
  moved.regions[0].quicAddress.value = "192.0.2.1:11809";
  assert.notEqual(renderRust(moved), rendered);
  assert.match(renderRust(moved), /Self::Frankfurt => "192\.0\.2\.1:11809"/u);
});

test("the generator defaults to checking all languages and writing Rust", () => {
  assert.equal(parseArguments(["--check"]).language, "all");
  assert.equal(parseArguments([]).language, "rust");
  assert.throws(() => parseArguments(["--language", "all"]));
  assert.throws(() => parseArguments(["--language", "python"]));
});

test("every shared check vector has bytes and one expected result", async () => {
  const document = JSON.parse(await readFile(vectorsUrl, "utf8"));
  assert.equal(document.schemaVersion, 1);
  const names = new Set();
  for (const vector of document.vectors) {
    assert.ok(!names.has(vector.name), `duplicate ${vector.name}`);
    names.add(vector.name);
    assert.match(vector.hex, /^(?:[0-9a-f]{2})*$/u, vector.name);
    const sides = Object.keys(vector.expected);
    assert.equal(sides.length, 1, vector.name);
    if (sides[0] === "ok") {
      assert.equal(vector.expected.ok.size, vector.hex.length / 2, vector.name);
      assert.ok(["legacy", "v0", "v1"].includes(vector.expected.ok.format), vector.name);
    } else {
      assert.equal(sides[0], "error", vector.name);
      assert.equal(typeof vector.expected.error.kind, "string", vector.name);
    }
  }
  for (const format of ["legacy", "v0", "v1"]) {
    assert.ok(document.vectors.some((vector) => vector.expected.ok?.format === format), `no valid ${format}`);
  }
});
