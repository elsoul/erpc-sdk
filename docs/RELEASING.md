# Releasing the ERPC SDK

## 0.18.0 release

0.18.0 was published on 2026-12-23 from commit `bd6432a`:

1. The Rust crate, first, by this
   [`release-rust.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51326658797).
2. The TypeScript, Python, Ruby and Go packages, by this
   [`release.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51328197436),
   with the tags `non-rust-v0.18.0` and `packages/go/v0.18.0` and this
   [GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.18.0).
3. The Node.js addon `@elsoul/erpc-sdk-swqos` under `latest`, by this
   [`release-typescript-swqos.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51328204489).

Every publish run passed the first time. For the next version, use the same order, the
notes of "0.16.1 release" and "0.16.0 release" below, and the rules at the end of
"0.15.0 release". In the changelog, keep the empty `## Unreleased` heading above the new
version: tests in `registry/` insert a section after it.

## 0.17.0 release

0.17.0 was published on 2026-12-23 from commit `4b71f81`:

1. The Rust crate, first, by this
   [`release-rust.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51269003213).
2. The TypeScript, Python, Ruby and Go packages, by this
   [`release.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51270495768),
   with the tags `non-rust-v0.17.0` and `packages/go/v0.17.0` and this
   [GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.17.0).
3. The Node.js addon `@elsoul/erpc-sdk-swqos` under `latest`, by this
   [`release-typescript-swqos.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51270499856).

Every publish run passed the first time.

## 0.16.1 release

0.16.1 was published on 2026-12-23 from commit `bc0351d`:

1. The Rust crate, first, by this
   [`release-rust.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51201372429).
2. The TypeScript, Python, Ruby and Go packages, by this
   [`release.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51202796963),
   with the tags `non-rust-v0.16.1` and `packages/go/v0.16.1`. Its last job failed
   with `gh: Not Found (HTTP 404)`, so a
   [later run](https://github.com/elsoul/erpc-sdk/actions/runs/51208143616) with the
   same inputs created the
   [GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.16.1).
3. The Node.js addon `@elsoul/erpc-sdk-swqos` under `latest`, by this
   [`release-typescript-swqos.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51202801431).

The last job failed because it read the record of a file two seconds after it uploaded
the file, and GitHub did not have the record yet. The job now reads it up to six times.

One run between those two was
[cancelled](https://github.com/elsoul/erpc-sdk/actions/runs/51204236746) before it
published anything. Its RubyGems job stayed queued for 20 minutes and was missing from
the list of pending approvals, so nobody could approve it. If this happens, cancel the
run and dispatch a new one with the same inputs.

Start the `release.yml` prepare run only when the CI run of the merge commit on main has
passed. Until then it fails at "Fetch and validate exact-source CI proof before package
effects".

## 0.16.0 release

0.16.0 was published on 2026-12-22 from commit `97f7cf9`:

1. The Rust crate, first, by this
   [`release-rust.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51167217043).
2. The TypeScript, Python, Ruby and Go packages, by this
   [`release.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51174557374),
   with the tags `non-rust-v0.16.0` and `packages/go/v0.16.0`. Its last job failed
   with `go-public-observation-incomplete`, so a
   [second run](https://github.com/elsoul/erpc-sdk/actions/runs/51181900633) with the
   same inputs created the
   [GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.16.0).
3. The Node.js addon `@elsoul/erpc-sdk-swqos` under `latest`, by this
   [`release-typescript-swqos.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51174562930).

The last job failed because someone asked `proxy.golang.org` for the new Go version
before its tag existed. The proxy remembers "not found" for up to about 30 minutes. Do
not ask it for a version before the publish run ends. If this happens, wait until the
proxy answers 200, then start the second run.

## 0.15.0 release

0.15.0 was published on 2026-12-22 from commit `101ac73`:

1. The Rust crate, first, by this
   [`release-rust.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51053540670).
2. The TypeScript, Python, Ruby and Go packages, by this
   [`release.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51055160753),
   with the tags `non-rust-v0.15.0` and `packages/go/v0.15.0` and this
   [GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.15.0).
3. The Node.js addon `@elsoul/erpc-sdk-swqos` under `latest`, by this
   [`release-typescript-swqos.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51055166238).
   Its version must be the Rust crate's, so it moved to 0.15.0; neither its code nor
   the `swqos` code of the crate changed.

For the next version, use the same order, as in "0.14.0 release" and
"@elsoul/erpc-sdk-swqos (Node.js addon) release" below. The three workflows run on
main at `expected_commit`. Do not merge to main between the Rust validation run and
the end of the last publish run. After the publication, a documentation change names
the published version in the root README, and adds the date to the changelog.

If the schema 2 publish run stops after a registry has the package, dispatch a new
publish run with the same inputs. It reuses the bytes that are already public. Do
not use Re-run failed jobs: the jobs hand over files under names that carry the
attempt number, so they cannot find the files of the first attempt.

## 0.14.1 release

0.14.1 was published on 2026-12-14, for TypeScript, Python, Ruby and Go. The Rust
crate stayed at 0.14.0. The
[publish run](https://github.com/elsoul/erpc-sdk/actions/runs/49292109198) stopped
after npm, PyPI and RubyGems had the packages: the PyPI check read the version
while only one of its two files was visible. The
[next run](https://github.com/elsoul/erpc-sdk/actions/runs/49293336119) could not
reuse the npm package, because it compared the registry URL without its trailing
slash. The tags `non-rust-v0.14.1` and `packages/go/v0.14.1` and the
[GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.14.1)
were made by a person. Both faults are fixed in 0.15.0.

The Node.js addon was published as `0.14.0-rc.1` under `next`, then as `0.14.0`
under `latest`.

## 0.14.0 release

0.14.0 was published on 2026-12-12: the Rust crate by this
[`release-rust.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/49021384961)
and the TypeScript, Python, Ruby and Go packages by this
[`release.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/49021399661),
with the tags `non-rust-v0.14.0` and `packages/go/v0.14.0` and this
[GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.14.0).
The rest of this section is the procedure written before that publication.

0.14.0 removes the `price` namespace and its types from the TypeScript, Rust,
Python, Ruby and Go packages: the Price API is no longer offered. Dropping a
public API is a minor step for a 0.x package. TypeScript, Rust, Python and
Ruby are at version 0.14.0; Go takes `v0.14.0` from the release tag. The
non-Rust packages move from 0.12.0 and the Rust crate from 0.13.2. Publish the
Rust crate first, then the remaining packages.

Dispatch `release-rust.yml` from the reviewed public main commit with
`expected_commit` set to that commit, `expected_version=0.14.0`,
`publish=false` and an empty approved hash. `expected_commit` must equal
the head of main at dispatch, so nothing is merged to main between the
validation run and the publish run. The workflow builds and tests the
default features only; confirm that the required CI of the same commit ran
the `swqos` feature checks before dispatching.

The release approver reads the validation evidence and the archive SHA-256,
then dispatches the same commit with `publish=true` and
`approved_sha256` set to that digest, and approves the protected
`crates-io` environment. The publish job performs the registry
absent/match/conflict preflight, publishes at most once and compares the
public crate bytes with the approved archive.

Verify the crate on crates.io before preparing the remaining packages. Use the
manual schema 2 flow of `release.yml` with both versions set to 0.14.0,
Go 1.26 and the observed Rust 0.14.0 source, size and digest. The Go module
version is assigned by the release tag. The schema 2 publish creates the tags
`non-rust-v0.14.0` and `packages/go/v0.14.0` and publishes one GitHub Release
for them; no separate Rust tag is created by either workflow. Its finalize job
observes Rust 0.14.0 on crates.io, so the Rust publication comes first. Both
workflows require the run to be dispatched on main at `expected_commit`, so use
the same main commit from the Rust validation run until the schema 2 publish
run has finished, and do not merge to main in between.

The Node.js SWQoS addon (`packages/typescript-swqos/`) is released on its own.
Neither of the two workflows above publishes it; the
next section describes how it is released.

## @elsoul/erpc-sdk-swqos (Node.js addon) release

`@elsoul/erpc-sdk-swqos` (`packages/typescript-swqos/`) is a separate npm
package with its own version line: its version is the version of the Rust
`erpc-sdk` crate it wraps (`X.Y.Z`), or `X.Y.Z-rc.N` for a release candidate.
One tarball carries a prebuilt addon for every platform in
`packages/typescript-swqos/release-targets.json`; the list must equal
`SUPPORTED_TARGETS` in `src/loader.ts` (the workflow and its tests check
this). It is released only by `release-typescript-swqos.yml`, never by
`release.yml`, `scripts/release.mjs` or `release-rust.yml`.

### Before the first release (once, by a person)

1. Public source. The workflow runs only from public `elsoul/erpc-sdk` main
   (`validateSwqosWorkflowContext` in `scripts/release-typescript-swqos.mjs`).
   The commit must already contain the Rust `swqos` feature,
   `packages/typescript-swqos/` and this workflow, with the private-only
   material removed as for the Rust crate (no private repository name in
   commit messages, the registry data reviewed for names that must not be
   public).
2. npm package name. npm can attach a trusted publisher only to a package
   that already exists, so the first version is published by hand from the
   account of an `@elsoul` owner with two-factor authentication. Choose one:
   - **A, first release by hand.** Run the validation run below, download
     its `erpc-sdk-swqos-npm-validated-<run>-<attempt>` artifact, check
     `sha256sum` against the run summary, and run
     `npm publish <tarball> --access public --tag <latest|next>`. That
     version has no provenance and is read back by hand (the checks in
     "Read-back" below).
   - **B, placeholder.** Publish a `0.0.0` package that holds only a
     `package.json` and a README saying the name is reserved, then
     `npm deprecate @elsoul/erpc-sdk-swqos@0.0.0 "placeholder; not a release"`.
     Every real version then goes through the workflow with provenance.
     `0.0.0` stays on the registry and can never be reused.
3. Trusted publisher, right after the name exists (a new trusted publisher
   expires unless it publishes within 2 days). In the package settings on
   npmjs.com, or `npm trust github`, set organization `elsoul`, repository
   `erpc-sdk`, workflow filename `release-typescript-swqos.yml`, environment
   `npm-swqos`. Then set the package's publishing access to require
   two-factor authentication and disallow tokens. Do not create an npm token
   or a `NPM_TOKEN` secret.
4. GitHub environment `npm-swqos` in the public repository: required human
   reviewers, deployments only from `main`, no secrets.

### Validation run (publish=false)

From the public main commit to release, dispatch:

```sh
gh workflow run release-typescript-swqos.yml --repo elsoul/erpc-sdk --ref main \
  -f expected_commit=<40-hex main HEAD> -f expected_version=<X.Y.Z or X.Y.Z-rc.N> \
  -f dist_tag=<latest|next> -f targets=all -f publish=false
```

`expected_commit` must be the head of main at dispatch; do not merge to main
until the publish run is dispatched. `dist_tag` is `latest` for `X.Y.Z` and
`next` for `X.Y.Z-rc.N` (the guard refuses any other pair, so an rc never
moves `latest`). `targets` is `all`, or a comma-separated subset of the keys
in `release-targets.json` to ship before every platform builds; the shipped
set is written in the evidence, and on any other platform the package throws
`SwqosConfigError` (`unsupported_platform`).

The run builds each addon without the `test-entry` feature, rejects any
addon with the wrong file format, machine or libc or with the test entry
(`fakeEntryStart`), runs `packages/typescript-swqos/scripts/verify-package.mjs`
with `SWQOS_REQUIRE_TARGETS` set to the shipped targets (exactly those addons,
the licence and notice files, the README platform table), packs one tarball,
then installs that tarball on every
target's runner (Alpine containers for musl) with Node.js 20 and 24, loads it
through ESM and CommonJS and runs `checkTransaction` on a shared vector of
`registry/swqos-check-vectors.json`. Only after every load passes does it
upload `erpc-sdk-swqos-npm-validated-<run>-<attempt>` (the tarball and
`validation-evidence.json`) and print the tarball SHA-256 in the run summary.
The workflow does not run the package's unit tests; confirm that the required
CI of the same commit passed the `typescript-swqos` job.

If a job of the validation run fails, re-run it with Re-run all jobs only. The
jobs hand the addons and the tarball to one another under names that carry the
attempt number, so Re-run failed jobs cannot find attempt 1's files from
attempt 2 and fails. The re-run builds again and gives a new digest.

### Approval and publish run (publish=true)

The approver reads the run summary and `validation-evidence.json`
(version, dist-tag, commit, targets, addon digests, load checks), then
dispatches the same commit and inputs with `publish=true`,
`validation_run_id=<validation run ID>` and `approved_sha256=<SHA-256>`, and
approves the `npm-swqos` environment. The publish job does not build. It
checks the validation run (this workflow, main, the same commit, success),
downloads that run's artifact, checks the tarball against the approved
digest and the evidence, then asks the registry for the exact version:
absent publishes once with `npm publish --provenance --tag <dist_tag>`
through trusted publishing; the same bytes already published skip the
upload; other bytes stop the run. Rust addons are not bit-identical between
builds, so a fresh validation run gives a new digest that needs a new
approval.

### Read-back

The publish job then fetches the version document, downloads the tarball
anonymously, reads the dist-tags and runs `npm audit signatures
--include-attestations` on an install of the version. It waits up to 10
minutes in all for the version document and for `npm install` to find the
version: npm can take several minutes to serve a new version, and the two do
not appear together. If this step fails after the publish step passed, the
version is out. While main is still at that commit, run the workflow again with
the same inputs: it skips the upload and repeats the read-back. The read-back
requires the canonical tarball URL, the approved SHA-256, matching `dist.integrity`, the
dist-tag on the version, `latest` unmoved by a `next` publish, and SLSA
provenance naming the tarball, this workflow on main and the commit. The
result is the `erpc-sdk-swqos-npm-publication-proof-<run>-<attempt>`
artifact. A person then installs the version in an empty directory and runs
the package quickstart once.

### Taking a version back

- `npm deprecate @elsoul/erpc-sdk-swqos@<version> "<reason>"` warns every
  install and can be undone with an empty message.
- `npm dist-tag add @elsoul/erpc-sdk-swqos@<previous> latest` moves `latest`
  back; `npm dist-tag rm @elsoul/erpc-sdk-swqos next` drops `next`.
- `npm unpublish @elsoul/erpc-sdk-swqos@<version>` is possible within 72
  hours if no public package depends on it; later only with no dependents,
  under 300 downloads in the last week and a single owner. A version number
  can never be published again, and unpublishing every version blocks any
  publish of the name for 24 hours. Fix forward with the next version.

## 0.12.0 release candidate

Validate the Rust crate from the reviewed public main commit with
`release-rust.yml`, `expected_version=0.12.0` and `publish=false`.
The release approver checks the archive and its SHA-256 before running the
protected publish job. Verify the crate on crates.io before preparing the
remaining packages. Use the manual schema 2 flow with both versions set to
0.12.0, Go 1.26 and the observed Rust 0.12.0 source, size and digest.
The Go module version is assigned by the release tag. The historical records
below describe releases through 0.11.0.



The historical aligned release process uses one stable `X.Y.Z` version for the
TypeScript, Rust, Python, and Ruby packages. Go uses the same version through
its subdirectory module tag. The current reviewed release is intentionally
split and remains two manual, human-approved lines:

- Rust crate: candidate `0.11.0`, released independently with the existing
  18-chain Rust implementation
- TypeScript, Python, Ruby, and Go: published `0.9.1` foundation cohort

Rust `0.11.0` is a package candidate until its exact clean archive, registry
metadata, and downloaded public bytes are observed. The four non-Rust packages
remain on `0.9.1`; their pending source work is not Rust publication parity.

The legacy aggregate release check and tag workflow require one shared version.
They must not be used to publish this mixed-version snapshot; the aggregate
check is expected to fail until all package cohorts are aligned again.

Package links:

- npm: [`@elsoul/erpc-sdk`](https://www.npmjs.com/package/@elsoul/erpc-sdk)
- crates.io: [`erpc-sdk`](https://crates.io/crates/erpc-sdk)
- PyPI: [`erpc-sdk`](https://pypi.org/project/erpc-sdk/)
- Go: [`github.com/elsoul/erpc-sdk/packages/go`](https://pkg.go.dev/github.com/elsoul/erpc-sdk/packages/go)
- RubyGems: [`erpc-sdk`](https://rubygems.org/gems/erpc-sdk)

The historical aligned-version release command is tag-oriented and human
approved. The current `.github/workflows/release-rust.yml` and
`.github/workflows/release.yml` are separate manual workflows. Neither has a
push, schedule, or release-published trigger. A merge to `main` never
publishes anything.

## Finish the original 0.12.0 publication

The [original publisher](https://github.com/elsoul/erpc-sdk/actions/runs/46986189332)
uploaded both Python files. Its observer could not import the attestation
tools from the runner's user site under its isolated Python environment.
The standard PyPI publisher now installs those tools in a Python 3.12
virtual environment. The recovery uses the same isolation, verifies the
original PyPI signatures and installs both distributions in clean consumers.

The package and tag commit is `4cf5d135c887aa619aa12573ffc23e7b31f71015`.
The original [preparation](https://github.com/elsoul/erpc-sdk/actions/runs/46985456487)
and publication are both attempt 1. Their package hashes and original
publisher identities are immutable. Both recovery jobs check the reviewed
controller commit and its successful main CI. The controller may change only
the recovery code, workflow, tests and release instructions. Its run and
commit are recorded separately from the original publication.

Dispatch the reviewed control revision from main after its required CI succeeds.

```sh
gh workflow run release.yml --repo elsoul/erpc-sdk --ref main \
  -f expected_commit="$REVIEWED_CONTROL_COMMIT" -f expected_version=0.12.0 \
  -f recovery_mode=finish-0.12.0 -f mode=publish -f release_set_mode=disabled \
  -f release_set_plan_sha256=60ff79e1a19f1d2cc76bd6e3d6c3549ded631e7de19a6252d62d6135ef112109
```

The first job authenticates the original bundle, binding, npm and RubyGems
receipts and PyPI upload outcome. It observes the public Python and Rust
artifacts with read permissions. After those proofs pass, the finisher can
create the two approved tags at the package commit, verify the Go module,
and publish the exact 13 assets. Neither job has a registry credential or
an OIDC token permission.

After an interruption, dispatch the full recovery again. Matching tags are
reused. The first uploaded draft asset identifies its immutable manifest and
receipt snapshot, so a partially staged draft can continue with the same
receipt bytes. Conflicting refs, assets or checkpoints stop the operation.
An already complete release is verified using authenticated and anonymous
reads of the numeric Release, Latest and each asset.

## Manual Rust 0.11.0 release

Use `release-rust.yml` for the Rust crate only. It is dispatched from `main`
with an exact source commit, `expected_version=0.11.0`, `publish=false` for
the read-only validation run, and an empty approved archive hash. The
validation job checks Rust 1.85, the local manifest and lock identity, the
mixed `MIT AND Apache-2.0` profile, the original MIT and Apache licence bytes,
the third-party notice, the adapted Sui source attribution, and the actual raw
`.crate` member set. The archive must contain the eighteen named client
modules, Sui gRPC-Web/projection files, and the selected examples/tests.

The validation evidence records the source SHA, run identity, raw crate
SHA-256, actual member list, VCS provenance, licence profile, and notice
hashes. Review that evidence before dispatching the same source with
`publish=true` and its exact approved SHA-256. The protected `crates-io`
environment and the pinned crates.io OIDC action remain required. The publish
job performs the registry absent/match/conflict preflight before requesting a
short-lived credential and invokes Cargo publish at most once.

After a publish attempt, the job rechecks canonical crates.io metadata and
downloads the public archive anonymously. Public checksum, bytes, source,
version, licence profile, notices, and member set must match the reviewed
archive. A matching existing public version is read-only and does not request
authentication. Ambiguous or timed-out Cargo results stop for bounded public
observation; they do not trigger a blind retry. No registry token is stored or
printed.

The Rust-only tag and GitHub Release are later, separately reviewed effects.
Use the reserved tag `rust-v0.11.0` and title `Rust SDK 0.11.0 — 18-chain
release` only after the public crate proof. The release inventory is the exact
crate, original validation evidence, original publish proof, and a
`SHA256SUMS` file for those three raw files. Keep `make_latest:false`. Do not
run the aggregate release workflow, `scripts/release.mjs`, a non-Rust tag, or
any weekly release controller.

## Manual non-Rust 0.9.1 foundation release

The approved first proof cohort keeps Rust `0.10.0` as a read-only existing
receipt and prepares TypeScript, Python, Ruby, and Go as `0.9.1`:

- npm: `@elsoul/erpc-sdk@0.9.1`
- PyPI: `erpc-sdk==0.9.1` wheel and source distribution
- RubyGems: `erpc-sdk` `0.9.1` on the `ruby` platform
- Go: `packages/go/v0.9.1`
- GitHub Release tag: `non-rust-v0.9.1`

The foundation has two manual modes in `.github/workflows/release.yml`.
Preparation checks the exact `main` commit, builds the npm tarball, Python
wheel/source distribution, and Ruby gem once, freezes the Go regular-file
inventory, verifies the pre-existing Rust receipt, and emits a stable
content-addressed approval plan. The plan contains artifact names, hashes,
file listings, registry preflight, tags, the exact release body, and authorized
effects. Run and artifact IDs are kept in a separate binding so reruns do not
change the plan digest.

Publish mode requires the preparation run ID/attempt, both immutable artifact
IDs, and the reviewed plan SHA-256. It downloads and rechecks those exact
artifacts before any OIDC request. npm, PyPI, and RubyGems use their scoped
short-lived trusted-publishing jobs; existing matching artifacts are verified
without credentials, and each registry gets at most one upload attempt. The
Rust job only verifies `0.10.0` from its original source and checksum.

After all package proofs succeed, the workflow creates the two lightweight refs
`non-rust-v0.9.1` and `packages/go/v0.9.1` only when absent or already bound to
the approved commit. It then verifies the public Go proxy/checksum and creates
the GitHub Release titled `SDK release state: non-Rust 0.9.1 / Rust 0.10.0`
with the reviewed body and assets. A failed or ambiguous package, tag, Go, or
asset proof blocks the Release; retries reconcile public state without moving
tags or overwriting assets.

Preparation has read-only contents permission and no OIDC path. Only the
publisher jobs receive `id-token: write`; only the tag/Release jobs receive
`contents: write`. No static registry token, cargo authentication, weekly
schedule, or merge-triggered publication is configured. The release body
states that Bitcoin HTTP JSON-RPC remains Rust-only and that this cohort adds
no swap or bridge behavior.


## Future v2 release-set controller

The same manual `release.yml` exposes a separate `release_set_mode` choice for
`prepare`, `publish`, `observe`, and `finalize`. Leave it `disabled` for the historical
foundation path. A future run requires a complete
`erpc-sdk-release-set-approval-plan` (schema 2) and its SHA-256; the verifier
rejects foundation schema 1, implicit `0.9.1`/`0.10.0` substitutions, unknown
fields, mixed source identities, arbitrary artifact names, and open asset
inventories.

Preparation validates the explicit non-Rust and Rust versions, exact source,
controller/workflow SHA, clean `main` dispatch, successful required CI proof,
Go inventory, package hashes, release body, tags, and the closed public asset
set. It builds from the reviewed checkout into one immutable bundle and writes
a separate run/artifact binding. The Rust descriptor is either:

- `reuse`, which carries a separately observed existing crates.io source,
  checksum, unyanked state, and MIT profile without requesting credentials; or
- `publish`, which carries only a prepared archive/source/run/artifact
  descriptor. A later run of the separate Rust adapter must supply successful
  publication proof before the aggregate can finish. A prepared descriptor is
  never treated as a published receipt.

The schema 2 producer has two review states. An initial run validates the live
dispatch, exact checkout, workflow, and exact successful CI run/jobs before
building; it computes the measured plan digest for human review. A reviewed run
must supply that digest and a corresponding reviewed plan before package build;
the measured output must match it again before any bundle upload. Runtime source
and CI identities come from the live checks, never from a tracked template's
run or artifact declarations. Archive inspection uses the inner Ruby spec/data
member set, exact Python metadata/license-file mappings, and source-bound MIT,
Apache, Google BSD, and provenance notice bytes. Historical foundation Go
inventory keeps its MIT-only contract; the future profile adds the complete
component inventory.

Fresh runners receive the schema 2 inputs through the manual dispatch fields
`release_set_plan_template_json` and, for a matching reviewed rerun,
`release_set_plan_json` plus `release_set_plan_sha256`. The workflow parses each
JSON value with Node and writes it under the runner's temporary directory before
any plan or runtime guard. Do not rely on a caller's local path or a tracked
`.release-set/plan*.json` file; malformed JSON and a mismatched reviewed digest
stop before package commands or bundle uploads.

The CP1 implementation records the prepared bundle, binding, and allocated
Actions artifact IDs. The CP2 publish path now consumes that authenticated
bundle directly, runs finite npm/PyPI/RubyGems preflight before fanout, allows
one protected upload attempt for explicitly absent or verified-missing files,
and always follows the attempt with the corresponding read-only observer.
Observer receipts and separate publication-outcome/cleanup evidence retain the
original publisher context separately from the current observer run. Ambiguous
upload outcomes are observed once and are never retried by the workflow.
Successful one-member receipt artifacts use the machine-readable names
`release-set-npm-proof-<run>-<attempt>`,
`release-set-pypi-proof-<run>-<attempt>`, and
`release-set-rubygems-proof-<run>-<attempt>`; publication outcome evidence is
stored in separate artifacts.

The normal schema2 `publish` invocation now continues automatically after the
three protected package jobs. It verifies the immutable Rust reuse, creates or
reuses only exact release and Go tags, runs the public proxy/direct Go proof,
authenticates each one-member receipt artifact and the receipt-only snapshot,
uploads the canonical manifest checkpoint before draft creation, reconciles the
numeric Release and every asset without overwrites, publishes the draft once,
and finishes with authenticated plus anonymous full-A Release/Latest proof.
Fresh completion authenticates package receipt ZIPs before tag writes and uses
the current snapshot selector for the in-progress run. A matching resume
selects the existing numeric Release and preserved public manifest/checkpoint,
keeps its receipt bytes, and performs zero tag, asset, or Release mutations.
All Release reads, asset downloads, and missing uploads use numeric API IDs;
effective Latest is read from the dedicated latest Release endpoint.
The `observe` and `finalize` modes remain manual recovery boundaries for
operator-led reconciliation; they are not required for a successful normal
publish. Do not treat the schema2 path as whole-release complete until the
automatic DAG and independent gates finish.

The aligned `0.11.0` cohort is a future candidate until package/version,
licence, dependency, fresh-consumer, provenance, independent gate, and human
publication evidence exist. The current Rust `0.10.0` mixed-source candidate
remains release-invalid; do not run Cargo packaging or aggregate release
checks to force it through. The historical fifteen-asset foundation layout
stays fixed. A future plan explicitly enumerates its own closed inventory and
adds the Rust `.crate` as a sixteenth role only when the plan carries a fresh
Rust publication proof. Weekly release scheduling remains future work.
## Historical Rust 0.10.0 receipt

Rust `0.10.0` is an immutable published receipt used by the foundation
workflow. It remains bound to its original source, MIT-only metadata, and
approved checksum. The current `release-rust.yml` path above targets `0.11.0`
and must not rewrite or reinterpret this historical evidence.

The foundation's read-only Rust check continues to require the original
0.10.0 source and checksum. A future historical receipt recheck must preserve
its exact source, archive bytes, provenance marker, BTC source/tests, README,
and MIT `LICENSE`; it must never be used as a 0.11.0 publication proof.

This manual path is the current release process. A weekly release schedule is
future work and is not enabled. Do not run the legacy `corepack pnpm release:check`
or tag-driven aggregate publication while the package versions are split.

## One-cohort recovery of the 0.11.0 publication

The manual `release.yml` input `recovery_mode=recover-0.11.0` is a finite
recovery route for the reviewed non-Rust 0.11.0 bundle. It is disabled for the
historical foundation and schema2 modes. Dispatch it only from `main` with
`expected_commit` equal to the live recovery controller C. The route requires
the exact package/preparation source M
`00343b27668122cffd6d5b2b7517eda96f109d5f`, plan
`b8775c0335289ffaf21eb272e3464cbfcbafb737994d805ca46f8c9652b52cd8`,
preparation run `40116157011/1`, bundle `12567863653`, binding `12568401850`,
and original failed publication `40116597887/1`.
The original Ruby observer receipt artifact `12569655440` remains the
canonical Ruby receipt producer; a fresh C observation is supplementary.

The concrete dispatch fields are `recovery_mode=recover-0.11.0`,
`mode=publish`, `release_set_mode=disabled`, `expected_version=0.11.0`, and
`expected_commit=<reviewed controller C>`. The frozen preparation and
publication IDs are authenticated from the route constants and are not
caller-overridable.

The control job proves that C is the event SHA, workflow SHA, clean checkout,
and current `main`, that M is an ancestor, and that the M-to-C delta contains
only `.github/workflows/release.yml`, `scripts/verify-release.mjs`,
`scripts/verify-release.test.mjs`, and this document. The immutable preparation
bundle remains the source of all four package archives, sidecars, plan, body,
inventory, and checksums; no recovery step rebuilds or replaces those bytes.
The recovery context binds M, C, the reviewed preparation, original terminal
publication/job outcomes, C CI, and the recovery run. Normal release-set
validators continue to reject this mixed identity unless that context has
passed.

The recovery lane observes npm, RubyGems, and the published Rust 0.11.0 crate
read-only. It requests no npm, RubyGems, or Rust credentials. PyPI is the only
protected publisher: exact absent or cryptographically verified missing files
may be staged, and the job has at most one upload invocation followed by a
fresh attestation and consumer observation. Conflicting or ambiguous metadata
stops the route; an upload outcome is never retried automatically. Tags
`non-rust-v0.11.0` and `packages/go/v0.11.0`, Go provenance, and the final
thirteen-asset Release target M, while observer and finalizer identities remain
C. The finalizer uses numeric Release/asset IDs, verifies existing bytes before
upload, publishes once, and checks authenticated and anonymous public bytes plus
effective Latest.

Recovery tooling uses a fresh Python 3.12.15 virtual environment without user
or system site packages and exact pins `build==1.6.0`,
`pypi-attestations==0.0.30`, `sigstore==4.5.1`, and
`cryptography==50.0.2`. It verifies `pip check`, package origins, the real
`Distribution`, `GitHubPublisher`, `Provenance`, and `cryptography.x509`
imports, and the absence of `OpenSSL`/pyOpenSSL. This is release evidence and
tooling provenance; it is not a legal or regulatory certification.

### Stage and verify the existing 0.11.0 draft

Use `recovery_mode=finish-0.11.0` with `mode=publish`,
`release_set_mode=disabled`, `expected_version=0.11.0`, and the reviewed C2
`expected_commit`. This finisher authenticates the frozen C1 PyPI publication
(`40125323722/1`, PyPI job `120965821282`, source
`bb0785ec3bbc4c66569a6955a3ffb5566eee5fd4`) and observes all package bytes
read-only. It selects numeric draft Release `422947688` from the authenticated
release listing, accepts a by-tag 404, never creates a Release, and stages the
exact thirteen assets without changing Release metadata. The run emits an
immutable `awaiting-operator-publication` checkpoint artifact.

After the staged checkpoint passes its independent gate, the authorized
operator may issue only this numeric Release update:

```json
{"draft":false,"prerelease":false,"make_latest":"true"}
```

To verify the operator result, rerun with `recovery_mode=verify-0.11.0` and
the staged checkpoint's `staged_checkpoint_artifact_id`. This route performs
read-only authenticated and anonymous checks, reuses the checkpoint's exact
snapshot, manifest, receipts, and asset bytes, and proves effective Latest.

## One-off recovery of the published 0.9.1 cohort

The accepted uploads from publication run `39871872971` are reconciled by the
manual `.github/workflows/reconcile-foundation.yml` workflow. This workflow is
an observer and reconciliation controller; it has no registry authentication,
OIDC permission, npm/PyPI/RubyGems upload command, package build, or scheduled
trigger. A missing or ambiguous public version stops the run. Read-only
propagation probes may retry exact HTTP 404 responses for at most ten minutes;
HTTP errors, malformed metadata, hash mismatches, yanked files, and failed
attestation checks stop the run.

Keep the two commit identities separate throughout recovery:

- **M**, `4677d67d14c8fbb17ada3ba824d1623180c6b4d9`, is the approved package
  source, original publisher source, preparation/public provenance source,
  Go inventory source, and target for both `non-rust-v0.9.1` and
  `packages/go/v0.9.1`.
- **C** is the exact reviewed `main` commit containing this recovery workflow
  and the approved recovery tests/docs. Dispatch input
  `expected_control_commit` must equal the event SHA, workflow SHA, clean
  checkout, and `main` at every write boundary. The M-to-C tree delta contains
  only the three approved paths; C is never substituted into package or
  publisher provenance claims.

The run first rechecks C CI and the original successful preparation
`39862319930/1`, bundle `12461868771`, binding `12463070497`, and plan digest
`779aa1c48dc9ba2178fcfe021e102a12df85e4098c66120b1a3d2e8d7ca1911c`. It also
records publication run `39871872971/1` as its actual completed failure and
retains its job outcomes. Each exact public npm, PyPI, and RubyGems archive is
downloaded and matched to the approved digest. npm uses the canonical exact
version metadata and, only after an exact-version 404, the matching
`versions["0.9.1"]` entry from the canonical full packument. npm audit
signatures and both PyPI attestations are cryptographically verified against
M and the original `release.yml@refs/heads/main` publisher. The existing Rust
0.10.0 receipt remains read-only.

Ruby recovery uses the downloaded, hash-checked gem file with a fresh
`GEM_HOME`, `GEM_PATH`, cache, and empty gem configuration. It allows only
declared runtime dependencies from `https://rubygems.org/` and does not use a
local-only install or dependency suppression. Ruby 3.1 and 3.4 consumers must
load `erpc-sdk` 0.9.1, `base64` 0.2.0, and `digest-keccak` 0.0.7 from the
fresh gem directory, require the SDK, and pass deterministic Base64/Keccak
smoke checks. Credential variables and credential files must be absent; the
receipt records `credentialObserved=false`.

Only after all package and Rust receipts pass may the workflow create missing
lightweight tags at M, or accept existing exact M tags. It then verifies the Go
proxy/direct origins, checksums, and frozen M inventory. The final GitHub
Release keeps the approved title/body and exactly fifteen public assets. An
immutable recovery-context Actions artifact records C, the observer run, M,
the original preparation/publication identities, and the plan digest outside
that public asset set. Existing Release assets are downloaded and compared
before any missing asset is uploaded; mismatches are hard failures and no
overwrite or force update is allowed.

This is a bounded reconciliation of the already approved exact 0.9.1
publication. It does not rebuild packages, change versions or dependencies,
publish a replacement, release the unreleased Rust candidate, or create a
weekly release controller. Release, license, dependency, SBOM, security, and
EU OSS applicability conclusions remain evidence packets for human review;
they do not certify legal compliance, CE conformity, or regulatory authority.

## One-time bootstrap

These settings are required only when a registry is introduced or its trusted
publisher is replaced. They are not repeated for every release. A pending
publisher becomes a normal trusted publisher after its first successful
publication.

### npm Trusted Publishing

Open the existing npm package settings and configure a GitHub Actions trusted
publisher with these exact values:

| Setting | Value |
| --- | --- |
| Organization or user | `elsoul` |
| Repository | `erpc-sdk` |
| Workflow filename | `release.yml` |
| Environment | `npm` |
| Allowed action | `npm publish` |

Do not add an `NPM_TOKEN` secret. npm exchanges the workflow identity for a
short-lived publishing credential.

### crates.io Trusted Publishing

The foundation workflow never authenticates to crates.io. It verifies the
existing Rust `0.10.0` registry receipt and archive read-only. Any Rust
publication uses only the separate manual `release-rust.yml` workflow with the
named human reviewer and its pinned short-lived OIDC action. Do not configure
or store a crates.io token for the foundation workflow.

### First PyPI publication

Before the first Python release, create a pending trusted publisher at
PyPI's account publishing page with these exact values:

| Setting | Value |
| --- | --- |
| PyPI project name | `erpc-sdk` |
| GitHub owner | `elsoul` |
| Repository | `erpc-sdk` |
| Workflow filename | `release.yml` |
| Environment | `pypi` |

The pending publisher creates the project when the first trusted workflow run
publishes it. Do not add a PyPI API token secret.

### First RubyGems publication

Before the first Ruby release, create a pending trusted publisher from the
RubyGems.org profile page with these exact values:

| Setting | Value |
| --- | --- |
| Ruby gem name | `erpc-sdk` |
| GitHub owner | `elsoul` |
| Repository | `erpc-sdk` |
| Workflow filename | `release.yml` |
| Environment | `rubygems` |

The pending publisher creates the gem on the first trusted workflow run and
then becomes its regular trusted publisher. Do not add a RubyGems API key to
GitHub.

## GitHub Environments

For the historical aligned release process, create `npm`, `crates-io`,
`pypi`, and `rubygems` environments with the legacy tag restrictions. The
current foundation process uses manual `workflow_dispatch` from `main` and
the `npm`, `pypi`, and `rubygems` environments only. For every environment in
use, configure:

- required human reviewers;
- prevention of self-review when two-person approval is required;
- historical aligned deployments limited to protected `v*` release tags;
- foundation deployments limited to the reviewed manual `main` workflow;
- no long-lived registry token secrets.

The current Rust `crates-io` environment is used only by `release-rust.yml`,
which is manually dispatched from `main` and must retain its named human
reviewer and no long-lived secret. The foundation workflow has no Rust
publisher job. The `npm-swqos` environment is used only by
`release-typescript-swqos.yml` and has the same rules.

The publish jobs request `id-token: write` only inside their protected
environment. Source verification has read-only repository permission.

## Weekly dependency maintenance

`.github/workflows/dependency-maintenance.yml` runs Monday at 09:17 in
`Europe/Amsterdam` and can also be dispatched manually. It performs bounded,
read-only native lookups for pnpm, Cargo, pip, Go, and Bundler in a temporary
checkout. The evaluator preserves the SDK versions, language/runtime floors,
pnpm 11.24.0, Ruby Bundler 2.4.20, and the Rust `yoke-derive =0.8.2` MSRV
hold. Major changes and pre-1.0 minor changes are reported for manual review;
lookup or resolution failures are reported as failures rather than no-ops.
Lock data is checked through the pinned controller parser tooling (Python 3.11
`tomllib` and PyYAML 6.0.3 SafeLoader with duplicate-key rejection); parser
errors fail closed and candidate files are never executed.

Every version a candidate adds, direct or transitive, must have been public
for at least 14 days. Every lockfile or manifest change an ecosystem
evaluation leaves behind is checked, whatever status the evaluation reports.
A new lockfile entry the gate cannot read withholds the ecosystem for that
week: a pnpm key that is not a registry version, a Cargo record with a
non-registry source, a Python requirement given as a URL, a go.sum line of
unknown shape, or a Gemfile.lock GIT or non-local PATH section. A new Cargo
path dependency needs a `Cargo.toml` change, which candidate validation
already rejects. Go `/go.mod`-only checksum lines are not read: those
versions are not built.
Publish times come from the registries' own records: the npm registry,
crates.io, PyPI and RubyGems. Go has no such record; the module proxy reports
the commit time, which the author controls. A Go version therefore counts as
aged only when the checksum database (sum.golang.org) recorded it before the
modules the proxy index first saw 14 days ago. The boundary is the lowest
record among up to five such modules, needs at least three readable
samples, and must sit at least 10,000 records below the current tree
size. Otherwise the Go version is treated as published on the day of the
run, so its `eligibleOn` date is an upper bound.

The one exception is the lowest release that fixes a reviewed advisory
affecting the version it replaces; that release goes in at once. Advisories
come from OSV, and these count as reviewed:

- GHSA entries that GitHub marks reviewed;
- RUSTSEC entries;
- GO entries with `review_status: REVIEWED`.

Unreviewed GHSA and GO entries, PYSEC entries (mostly imported from NVD by
heuristics), malware reports and withdrawn entries do not count. Reviewed
Python advisories also appear as GHSA entries.

A change that fails the rule is held at the newest release that passes, or at
the old version, and the ecosystem is evaluated again. A hold names the
version it replaces, so duplicate copies of one package are held
independently. If that does not converge, or a new package has no older
version to hold at, the ecosystem is left out of that week's candidate.

An unknown publish time holds the change. A version the registry lists
without a readable time counts as published on the day of the run, so it
still blocks a later young release from passing as the lowest fix. A
version string the registry does not list exactly is held, pre-release and
post-release parts included.

The gate orders versions by all of their numeric segments, so 7.1.3.1 is
above 7.1.3. When two listed spellings pad to the same numbers, the shorter
one sorts first. An advisory's fix version is compared by its padded numbers
alone, since OSV, PyPI and RubyGems treat 1.5 and 1.5.0 as one release.

Versions with other parts are handled more strictly:

- A version containing `-` or `+` is always held. That covers semver
  pre-releases, build metadata and Go pseudo-versions.
- Other suffixed versions, such as PyPI's `1.10.0rc1` or `1.2.3.post1`, can
  pass on their own age.
- Neither kind is ever taken as the lowest fix or as a hold target.
- `cargo search` names a crate's highest version, pre-releases included.
  When that is a semver pre-release, it is reported for manual review and
  does not fail the lookup: `cargo update` never selects a pre-release for
  a plain requirement, so the stable versions it resolves are gated as
  usual. A version that is not semver at all still fails the lookup.

Yanked releases (crates.io, PyPI, RubyGems) and retracted Go versions are
not candidates. If the lowest fix was withdrawn, the next release that fixes
the advisory is the lowest fix.

A release lookup that cannot read every version the change spans fails
rather than reading part of the list. That covers a crates.io listing that
ends before the old version or has an unexpected shape, one longer than 10
pages (the listing is requested in semver order), and a Go window of more
than 60 orderable versions. A failed
lookup holds the change. A failed or paged advisory lookup grants no
exemption.

The SDK's published TypeScript runtime dependencies are pinned in
`packages/typescript/scripts/verify-package.mjs`, which the bot does not edit,
so it holds them for a manual change. It marks one urgent whenever its current
version has a reviewed advisory, with or without an available update, and
records a failed advisory lookup instead of reporting the dependency as clean.
The PR marker's `releaseAge` field lists the exemptions, the held changes and
the urgent runtime dependencies.

The scheduled run may create one managed `codex/dependency-maintenance` PR for
eligible patch/minor candidate bytes. Manual runs default to evaluation only;
select the writer input only for an explicitly approved smoke. The writer
checks the exact source SHA, the closed candidate file set, dependency-only
field invariants, current `main`, and managed branch ownership before using
non-forcing GitHub API writes. Before an observation is uploaded, the evaluator
materializes the exact observation, decoded candidate files, and decoded JSON
diagnostics in a private temporary directory and runs the pinned Gitleaks
wrapper with full redaction and inline `gitleaks:allow` suppression ignored.
Trusted checked-in configuration allowlists remain in effect. A detached receipt binds
the passed scan to the observation bytes, candidate digest, source/run/event
identity, workflow ref, and the wrapper/configuration digests. The upload
uses the private scanned snapshot and requires that receipt from the same
invocation. The writer validates that
receipt and repeats the real scan immediately before its first GitHub API
mutation, so a stale or caller-asserted pass cannot authorize a write.

Findings, malformed inputs, scanner errors, timeouts, missing tools, and
receipt mismatches fail closed and make no successful receipt or eligible
writer run. Gitleaks is a pattern detector: a clean result does not prove that
every secret is absent, and a synthetic finding is not an incident
confirmation. The local hooks remain separately installed, human-managed
protection for ordinary commits and pushes. This automation does not change
SDK or release versions, publish packages, merge PRs, move tags, grant
permissions, or enable weekly releases.

## Legacy aligned-version release preparation

1. Choose a stable version and create a normal review branch. For example:

   ```bash
   export ERPC_RELEASE_VERSION=0.6.0
   git switch main
   git pull --ff-only origin main
   git switch -c "release/v${ERPC_RELEASE_VERSION}"
   ```

2. Set the same `X.Y.Z` version in `packages/typescript/package.json`,
   `packages/rust/Cargo.toml`, `packages/python/pyproject.toml`, and
   `packages/python/src/erpc_sdk/__init__.py`, and
   `packages/ruby/lib/erpc_sdk/version.rb`. Update the root `Cargo.lock` and
   `packages/ruby/Gemfile.lock` local package entries with the matching
   package version. Go has no version file; its version comes from the
   subdirectory tag.
3. Confirm that all package manifests agree before committing:

   ```bash
   node scripts/verify-release.mjs "v${ERPC_RELEASE_VERSION}"
   ```

4. Do not update dependencies as part of a version-only release. Keep the
   committed lock data and frozen Ruby install intact. Run `corepack pnpm
   install` if the pnpm lockfile changes, `cargo update --workspace` when
   Cargo dependencies change, and `go mod tidy` when Go dependencies change.
   Apart from the SDK version entries above, update Python or Ruby lock data
   only when separately reviewed dependency changes require it.
5. Update `CHANGELOG.md` and relevant public documentation.
6. Install each language's development dependencies and run:

   ```bash
   corepack pnpm release:check
   git diff --check
   ```

7. Commit and push the branch, open a pull request, and wait for every required
   check. With the GitHub CLI, the checks can be monitored with:

   ```bash
   gh pr checks PR_NUMBER --watch --interval 10
   ```

8. Have the version change reviewed and merged to `main`. Do not tag a pull
   request branch or an unmerged commit.

The release command deliberately does not modify versions, lockfiles, stage
files, or create a commit. Those remain normal reviewed source changes.

The eight release preparation outputs are the five package version sources,
`Cargo.lock`, `packages/ruby/Gemfile.lock`, and `CHANGELOG.md`. The local Ruby
lock must contain the unique `PATH` `erpc-sdk` entry with `remote: .` at the
same version as `packages/ruby/lib/erpc_sdk/version.rb`; a dependency refresh
or disabling Bundler's frozen install is outside release preparation.

## Legacy aligned-version release with one command

From a clean local `main` that exactly matches `origin/main`, run:

```bash
export ERPC_RELEASE_VERSION=0.6.0
git switch main
git pull --ff-only origin main
git status --short --branch
corepack pnpm release -- "$ERPC_RELEASE_VERSION"
```

Stop if `git status` reports a modified or untracked file, or if `main` is not
tracking `origin/main`. Never delete or move an existing release tag to make
this command pass.

The command:

1. verifies all package identities and shared versions;
2. rejects prerelease or malformed versions;
3. requires a clean `main` equal to `origin/main`;
4. rejects existing local or remote release tags;
5. runs the complete five-language release suite;
6. creates annotated tags `vX.Y.Z` and `packages/go/vX.Y.Z`;
7. atomically pushes both tags.

The root tag starts the protected workflow. Approve the registry environments,
then verify npm, crates.io, PyPI, RubyGems, the Go package documentation,
generated Rust documentation, and the GitHub Release.

## Monitor and verify a legacy aligned-version release

Find the run whose branch is `vX.Y.Z`, then watch it to completion:

```bash
gh run list --workflow release.yml --limit 5
gh run watch RUN_ID --interval 10
```

All publish jobs and `Create GitHub Release` must succeed. Confirm the four
registry uploads using the versions currently recorded in the manifests:

```bash
node scripts/check-registry-version.mjs npm
node scripts/check-registry-version.mjs crates
node scripts/check-registry-version.mjs pypi
node scripts/check-registry-version.mjs rubygems
```

Confirm the Go module, GitHub Release, and both tags separately:

```bash
GOPROXY=https://proxy.golang.org go list -m -json \
  "github.com/elsoul/erpc-sdk/packages/go@v${ERPC_RELEASE_VERSION}"
gh release view "v${ERPC_RELEASE_VERSION}"
git rev-list -n 1 "v${ERPC_RELEASE_VERSION}"
git rev-list -n 1 "packages/go/v${ERPC_RELEASE_VERSION}"
git rev-parse origin/main
```

The three commit IDs printed by the last three Git commands must be identical.
Registry metadata can take a short time to propagate even after its publish
job succeeds; retry the read-only checks before treating that delay as a
failure.

## Validation performed by CI

The checks below describe the legacy aligned-version path. The current Rust
workflow runs only the Rust cohort and does not assert that the other package
versions match it.

TypeScript validation includes strict typechecking, unit tests, builds, ESM and
CommonJS entry-point checks, and npm dry-run package inspection. Rust
validation includes formatting, Clippy with warnings denied, tests on the
minimum supported Rust version, rustdoc warnings denied, a release build, and
crate package inspection. Python validation includes Ruff, strict mypy, async
tests, wheel and source-distribution builds, and Twine inspection. Go
validation includes module tidiness, formatting, vet, race-enabled tests, and
package listing on the minimum supported Go version. Ruby validation includes
syntax checks, unit tests on the minimum supported Ruby version, explicit gem
content inspection, a packaged load-path smoke test, and the anchored local
`Gemfile.lock` version check.

CI also verifies that all five SDKs expose the same fourteen ordered RPC method
catalogs. The root tag must match the four versioned package manifests, the
Go tag must point to the same commit, and the release commit must be on `main`.
Invalid tags cannot reach a protected publish job.

## Legacy workflow recovery

For the exact published 0.9.1 cohort, use **One-off recovery of the published
0.9.1 cohort** above. Do not rerun `.github/workflows/release.yml`, request a
new registry credential, or upload a replacement archive for that recovery.

For the historical aligned workflow, registry versions and release tags are immutable. That workflow checks npm,
crates.io, PyPI, and RubyGems before publishing, so rerunning a partially
successful workflow skips versions already present and completes missing
publications or the GitHub Release:

```bash
gh run rerun RUN_ID
gh run watch RUN_ID --interval 10
```

If a protected environment is awaiting approval, approve that deployment
instead of starting another release. If registry authentication fails, repair
the trusted publisher or environment configuration and rerun the same workflow.
If the tagged source itself is wrong, prepare a new patch version; do not move
or reuse an old tag.

## End-of-release cleanup

Generated package artifacts and test caches are ignored by Git and can remain
after a successful local validation. Preview repository state, remove only the
known generated paths, and confirm that tracked files are untouched:

```bash
git status --short --branch
rm -rf \
  target \
  packages/typescript/dist \
  packages/python/dist \
  packages/python/.pytest_cache \
  packages/python/.mypy_cache \
  packages/python/.ruff_cache \
  packages/python/tests/__pycache__ \
  packages/ruby/pkg \
  .ruff_cache
git status --short --branch
```

Dependency directories such as `node_modules` and virtual environments are not
release artifacts. Keep them for continued development, or remove their exact
paths separately when ending an isolated work session. Do not use a broad
`git clean` command in a working tree that may contain local configuration.
