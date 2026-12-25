import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const PACKAGES = ["typescript", "python", "ruby", "go", "rust"];
const ERRORS = {
  typescript: "packages/typescript/src/bridge/errors.ts",
  python: "packages/python/src/erpc_sdk/bridge/_errors.py",
  ruby: "packages/ruby/lib/erpc_sdk/bridge/errors.rb",
  go: "packages/go/bridge_errors.go",
  rust: "packages/rust/src/bridge/errors.rs",
};

/** The words of a document on one line, without the marks of a comment. */
const words = async (path) => {
  const text = await readFile(new URL(`../${path}`, import.meta.url), "utf8");
  return text.replace(/^\s*(?:\/\/\/?|\/\*\*|\*|#)/gmu, " ").replace(/\s+/gu, " ");
};

test("every README names the token in which an unfilled EURC order comes back", async () => {
  for (const path of ["README.md", ...PACKAGES.map((name) => `packages/${name}/README.md`)]) {
    const text = await words(path);
    assert.ok(text.includes("An EURC order that nobody fills comes back as USDC, not as EURC"), path);
  }
});

test("every package explains the reasons about the wallet in the words of the contract", async () => {
  const contract = await words("registry/bridge-local-spec.md");
  for (const reason of ["insufficient-balance", "wallet-not-supported"]) {
    const row = contract.match(new RegExp(`\\| \`${reason}\` \\| The (wallet [^|]+)\\. \\|`, "u"));
    assert.ok(row, `${reason}: the contract has no row that starts with "The wallet"`);
    for (const [name, path] of Object.entries(ERRORS)) {
      assert.ok((await words(path)).includes(row[1]), `${name}: ${reason}`);
    }
  }
});
