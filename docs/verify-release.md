# Verify a published release

This guide is for users of the packages. It compares the bytes of a package with the
SHA-256 digests that the release recorded, and it only reads public files. A matching
digest shows that the bytes and the record agree. It is not, by itself, independent
authenticity, legal compliance, or a signature over every package.

The examples use version `0.18.1`, published on 2026-12-24. Put the version you use in
its place.

## Identify the release

The TypeScript, Python, Ruby and Go packages of one version share a GitHub Release with
the tag `non-rust-v<version>`, for example
[`non-rust-v0.18.1`](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.18.1).
Its `tag-proof.json` records the commit of that tag and of the Go module tag
`packages/go/v<version>`. Since 0.11.0 such a release has these 13 files. Only
`non-rust-v0.14.1` has none.

- `elsoul-erpc-sdk-<version>.tgz`
- `erpc_sdk-<version>-py3-none-any.whl`
- `erpc_sdk-<version>.tar.gz`
- `erpc-sdk-<version>.gem`
- `npm-proof.json`, `pypi-proof.json`, `rubygems-proof.json`,
  `rust-proof.json`, `go-proof.json`, and `tag-proof.json`
- `release-set-proof-manifest.json`, `go-inventory.json`, and `release-body.md`

There is no Rust crate, Go ZIP, `checksums.txt` or `SHA256SUMS`, SBOM, or minisign file
among them. The Rust crate is on crates.io. `rust-proof.json` records its version, its
digest and the commit it was built from.

## Compare package bytes

Each proof names the digest of the package it belongs to:

| Package | File | Field with the SHA-256 |
| --- | --- | --- |
| npm `@elsoul/erpc-sdk` | `elsoul-erpc-sdk-<version>.tgz` | `npm-proof.json` → `.descriptor.observedSha256` |
| PyPI wheel `erpc-sdk` | `erpc_sdk-<version>-py3-none-any.whl` | `pypi-proof.json` → `.files[]` where `kind` is `pypi-wheel` → `.sha256` |
| PyPI sdist `erpc-sdk` | `erpc_sdk-<version>.tar.gz` | `pypi-proof.json` → `.files[]` where `kind` is `pypi-sdist` → `.sha256` |
| RubyGems `erpc-sdk` | `erpc-sdk-<version>.gem` | `rubygems-proof.json` → `.archive.sha256` |
| crates.io `erpc-sdk` | `erpc-sdk-<version>.crate` | `rust-proof.json` → `.archive.sha256` |

The commands below download the manifest, the npm proof and the npm package. They check
that the manifest names this proof, and that the proof names this package. They do not
install or run SDK code, and they do not contact a blockchain RPC endpoint.

```bash
version=0.18.1
release_url="https://github.com/elsoul/erpc-sdk/releases/download/non-rust-v$version"
mkdir "erpc-sdk-$version-check"
cd "erpc-sdk-$version-check"
for file in release-set-proof-manifest.json npm-proof.json "elsoul-erpc-sdk-$version.tgz"; do
  curl --fail --location --proto '=https' --proto-redir '=https' \
    --output "$file" "$release_url/$file"
done
python3 - "$version" <<'PY'
import hashlib
import json
import sys
from pathlib import Path

version = sys.argv[1]

def sha256(filename):
    return hashlib.sha256(Path(filename).read_bytes()).hexdigest()

manifest = json.loads(Path('release-set-proof-manifest.json').read_text())
receipt = json.loads(Path('npm-proof.json').read_text())
assert manifest['versions']['nonRustVersion'] == version
assert sha256('npm-proof.json') == manifest['receipts']['npm-proof.json']
package = receipt['descriptor']
assert (package['name'], package['version']) == ('@elsoul/erpc-sdk', version)
assert package['filename'] == f'elsoul-erpc-sdk-{version}.tgz'
assert sha256(package['filename']) == package['observedSha256'] == package['expectedSha256']
print('Downloaded npm bytes match the receipt; receipt bytes match the manifest.')
PY
```

The Rust crate comes from its registry, not from the GitHub Release:

```bash
curl --fail --location "https://crates.io/api/v1/crates/erpc-sdk/$version/download" \
  --output "erpc-sdk-$version.crate"
shasum -a 256 "erpc-sdk-$version.crate"
```

For an npm package that is already installed in a project,
[`npm audit signatures`](https://docs.npmjs.com/cli/commands/npm-audit/) is the
registry-supported fresh signature and provenance check. It requires a suitable npm
client and installed dependencies, and its result is project-wide: identify
`@elsoul/erpc-sdk` and its version in the result. See npm's
[package provenance guidance](https://docs.npmjs.com/viewing-package-provenance/).
Do not replace this with `npm audit fix`. The JSON receipt is release-time evidence, not
a fresh signature check. No single attestation command covers all five packages.

Do not use the `.receipts` values of `release-set-proof-manifest.json` as package
digests. They hash the receipt JSON files. Its `receiptArtifacts` and `snapshot` hashes
identify workflow ZIPs and snapshots. Use the fields in the table above.

## Read registry-specific evidence

- The npm receipt records the package's SRI and SHA-256 on the registry, the provenance
  subject, and a check that installs and imports the package. Read those fields together.
  An npm receipt is not a signature for every file of the release.
- The PyPI receipt has one record for the wheel and one for the sdist. Each has the
  SHA-256 of its file and a `provenanceUrl`, such as the
  [provenance of the 0.18.1 wheel](https://pypi.org/integrity/erpc-sdk/0.18.1/erpc_sdk-0.18.1-py3-none-any.whl/provenance).
- The RubyGems and Rust receipts record what the registry served and the digest of the
  archive. The Go and tag receipts record the module, its file list and the tags. They do
  not add a Go archive to the release or a signature over every package.

For Go, inspect the module through the Go tool or the `go-proof.json` receipt:

```bash
GOPROXY=https://proxy.golang.org \
  go list -m -json "github.com/elsoul/erpc-sdk/packages/go@v$version"
```

`go-proof.json` has one record from the module proxy and one from the repository itself.
Both have the same Go `h1:` module sum and the same files, but a different ZIP SHA-256,
because the ZIP is built twice. Do not compare a Go `h1:` sum with a raw SHA-256, and do
not require the two ZIP files to be identical.

The receipts keep the source commit, the publisher run and the observer run in separate
fields. Do not read one of these fields as a claim about all of them.

## Maintainer procedures and limits

[`docs/RELEASING.md`](RELEASING.md) describes how maintainers publish. It is not evidence
about a release: for that, use the release page and its proof files. Release actions need
human approval. This guide does not publish, replace, yank, tag, or rebuild anything.

Broader SBOM coverage, all-language reproducible-build evidence, expanded signing, and
universal attestation are separate follow-up work. See the
[public compliance and evidence index](compliance/README.md) for dated limits and open
owners.
