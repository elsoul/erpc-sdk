import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { REGION_IDS, encodeBase58, parseArguments, readSource, renderRust, validateSwqos } from "./generate-swqos.mjs";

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
    ["no tip section", (copy) => { delete copy.tip; }],
    ["extra tip key", (copy) => { copy.tip.extra = 1; }],
    ["tip recipients listed twice", (copy) => { copy.tip.recipients.value[1] = copy.tip.recipients.value[0]; }],
    ["tip recipient that is not 32 bytes", (copy) => { copy.tip.recipients.value[0] = "J4cL8c22KNLHwheuWxK1SCYBWASWPGhEi6xvc"; }],
    ["tip recipient that is not base58", (copy) => { copy.tip.recipients.value[0] = "0OIl".repeat(11); }],
    ["tip recipient with a spare leading 1", (copy) => { copy.tip.recipients.value[0] = `1${copy.tip.recipients.value[0]}`; }],
    ["no tip recipients", (copy) => { copy.tip.recipients.value = []; }],
    ["minimum tip of zero", (copy) => { copy.tip.minLamports.value = 0; }],
    ["tip from an unknown source", (copy) => { copy.tip.recipients.source = "nowhere"; }],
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

test("the Rust rendering follows the tip recipients and keeps DATA_AS_OF on the entry sources", async () => {
  const data = await readSource();
  const rendered = renderRust(data);
  assert.match(rendered, /pub\(crate\) const DATA_AS_OF: &str = "2026-11-27";/u);
  assert.match(rendered, /pub\(crate\) const TIP_DATA_AS_OF: &str = "2026-12-11";/u);
  const replacement = encodeBase58(Uint8Array.from({ length: 32 }, (_, index) => index + 1));
  const moved = clone(data);
  moved.tip.recipients.value[0] = replacement;
  const movedRendered = renderRust(moved);
  assert.notEqual(movedRendered, rendered);
  assert.ok(movedRendered.includes(`address: "${replacement}",`));
  assert.ok(movedRendered.includes("1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,"));
  assert.ok(!movedRendered.includes(data.tip.recipients.value[0]));
  const later = clone(data);
  later.sources.tipResources.asOf = "2027-01-02";
  assert.match(renderRust(later), /const DATA_AS_OF: &str = "2026-11-27";/u);
  assert.match(renderRust(later), /const TIP_DATA_AS_OF: &str = "2027-01-02";/u);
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
