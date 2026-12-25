# Releasing the ERPC SDK

One release has three parts. They are published from one commit on `main`, in this
order:

1. The Rust crate, by `release-rust.yml`.
2. The TypeScript, Python, Ruby and Go packages, by `release.yml`.
3. The Node.js addon `@elsoul/erpc-sdk-swqos`, by `release-typescript-swqos.yml`.

A person dispatches each workflow on `main` and approves its protected environments.
No push, tag or schedule starts them, so a merge to `main` publishes nothing.

Package links:

- npm: [`@elsoul/erpc-sdk`](https://www.npmjs.com/package/@elsoul/erpc-sdk) and
  [`@elsoul/erpc-sdk-swqos`](https://www.npmjs.com/package/@elsoul/erpc-sdk-swqos)
- crates.io: [`erpc-sdk`](https://crates.io/crates/erpc-sdk)
- PyPI: [`erpc-sdk`](https://pypi.org/project/erpc-sdk/)
- Go: [`github.com/elsoul/erpc-sdk/packages/go`](https://pkg.go.dev/github.com/elsoul/erpc-sdk/packages/go)
- RubyGems: [`erpc-sdk`](https://rubygems.org/gems/erpc-sdk)

## 0.19.0 release

0.19.0 was published on 2026-12-24 from commit `3e55bce`:

1. The Rust crate, first, by this
   [`release-rust.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51631521386).
2. The TypeScript, Python, Ruby and Go packages, by this
   [`release.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51632883230),
   with the tags `non-rust-v0.19.0` and `packages/go/v0.19.0` and this
   [GitHub Release](https://github.com/elsoul/erpc-sdk/releases/tag/non-rust-v0.19.0).
3. The Node.js addon `@elsoul/erpc-sdk-swqos` under `latest`, by this
   [`release-typescript-swqos.yml` run](https://github.com/elsoul/erpc-sdk/actions/runs/51632887939).
   Its read-back failed, because npm did not serve the provenance yet.
   [Another run](https://github.com/elsoul/erpc-sdk/actions/runs/51634052484) with the
   same inputs skipped the upload and passed the read-back.

## Publish the next version

### Prepare the version

1. Set the new version in the five packages and in the addon:
   - `packages/typescript/package.json`
   - `packages/rust/Cargo.toml` and the root `Cargo.lock`
   - `packages/python/pyproject.toml` and `packages/python/src/erpc_sdk/__init__.py`
   - `packages/ruby/lib/erpc_sdk/version.rb` and `packages/ruby/Gemfile.lock`
   - `packages/typescript-swqos/package.json`, `Cargo.toml` and `Cargo.lock`. The addon
     always has the version of the Rust crate.
   - `README.md` of the five packages and of the addon: the install commands, and the
     version that the guide describes. The READMEs are part of the published packages, and
     only the addon has a check for this.

   Go has no version file. Its version is the tag `packages/go/vX.Y.Z`.
2. For a new Rust version, set `CURRENT_RUST_VERSION` in `scripts/release/constants.mjs`,
   and add the version to `RUST_ARCHIVE_PROFILES` in
   `scripts/release/rust-archive-profiles.mjs`.
3. Add the version to the changelog. Keep the empty `## Unreleased` heading above it:
   tests in `registry/` insert a section after it.
4. Do not update dependencies in the same change.
5. Run `corepack pnpm release:check`. It runs the checks of the five packages, and its
   last command fails if their versions differ. For a release without a new crate they do:
   run `node scripts/verify-release.mjs --scope non-rust` in place of that command.
6. Merge the change to `main` with every required check passed.

The weekly release preparation workflow, `release-preparation.yml`, is disabled on GitHub
([weekly maintenance](../registry/weekly-maintenance.md)).

The plan of `release.yml` names the Rust version and the version of the other packages
separately. A release without a new crate, such as 0.14.1, skips parts 1 and 3 and names
the crate that is already public.

In every run, `expected_commit` is the full SHA of the head of `main`. Do not merge to
`main` between the first validation run and the end of the last publish run.

### 1. The Rust crate

`release-rust.yml` builds and tests the default features only. First confirm that the
required CI of the same commit passed: it checks the `swqos` feature.

```sh
gh workflow run release-rust.yml --repo elsoul/erpc-sdk --ref main \
  -f expected_commit=<40-hex main HEAD> -f expected_version=<X.Y.Z> -f publish=false
```

This validation run checks the source, the licence files and the list of files in the
crate. It uploads `erpc-sdk-rust-validation-<run>-<attempt>`: the `.crate` archive and the
evidence. The approver reads the evidence and the SHA-256 of the archive.

Do the prepare run of part 2 next, and read its files. It publishes nothing. A failure
there after the crate is public would leave a version for Rust only.

When the files are right, dispatch the same commit and version with `publish=true` and
`approved_sha256=<SHA-256>`, and approve the `crates-io` environment.

The publish job first asks crates.io for the version. If it is absent, the job gets a
short-lived credential and publishes once. If the same bytes are public, it sends nothing.
If other bytes are public, it stops. It then downloads the public crate and compares it
with the approved archive.

### 2. TypeScript, Python, Ruby and Go

`release.yml` takes two runs. `prepare` builds the files, and `publish` sends exactly
those files.

Start the prepare run only when the CI run of the release commit on `main` has passed.
Until then it fails at "Fetch and validate exact-source CI proof before package effects".

```sh
gh workflow run release.yml --repo elsoul/erpc-sdk --ref main \
  -f release_set_mode=prepare -f expected_commit=<40-hex main HEAD> \
  -f release_set_plan_template_json="$(cat plan-template.json)"
```

The template is a schema 2 plan, the format that `validateReleaseSetPlan` in
`scripts/release/plan.mjs` checks, without the digests and file lists of the packages:
the run measures those. Start from the `release-set-plan.json` of the last release. It is
in the artifact `release-set-bundle-<commit>` of its prepare run, which GitHub keeps for
90 days. Set the commit, both versions and every name that contains one, the text of the
GitHub Release with its SHA-256, and the Rust crate. `rust.mode` is `reuse`, with the
source commit, the SHA-256 and the size of the crate of part 1.

The run has read-only permission. It does not read the crate from crates.io, so the crate
does not have to be public yet. It builds the npm tarball, the Python wheel and source
distribution and the gem, lists the Go files, completes the plan, and uploads two
artifacts:

- `release-set-bundle-<commit>`: the four archives, `release-set-plan.json`,
  `release-set-plan.sha256`, `release-body.md`, `go-inventory.json` and `checksums.txt`
- `release-set-binding-<run>-<attempt>`: the identity of the run, the bundle and the plan

The approver reads the bundle and the digest of the plan in `release-set-plan.sha256`. It
is not the `sha256sum` of `release-set-plan.json`: the digest leaves out the last newline
of that file. When the crate is public, dispatch the publish run with this digest, and
approve the `npm`, `pypi` and `rubygems` environments:

```sh
gh workflow run release.yml --repo elsoul/erpc-sdk --ref main \
  -f release_set_mode=publish -f expected_commit=<40-hex main HEAD> \
  -f release_set_plan_sha256=<content of release-set-plan.sha256> \
  -f prepared_run_id=<prepare run ID> -f prepared_run_attempt=<attempt> \
  -f prepared_artifact_id=<bundle artifact ID> \
  -f prepared_binding_artifact_id=<binding artifact ID>
```

The publish run:

1. checks both artifacts against their IDs, the commit and the plan, and asks npm, PyPI
   and RubyGems for the version;
2. publishes to npm, PyPI and RubyGems in three protected jobs. Each job asks its registry
   again, sends only what is missing, once, and stops if other bytes are public. It then
   downloads the public files, compares them with the plan, and installs the package in an
   empty project. For npm and PyPI it also checks the provenance;
3. reads the crate from crates.io, creates the tags `non-rust-vX.Y.Z` and
   `packages/go/vX.Y.Z` at the release commit, or accepts them if they are there, and
   checks the Go module through the module proxy and directly;
4. creates the GitHub Release as a draft, uploads its 13 files, publishes it, and reads it
   back with and without a token.

No workflow creates a tag for the Rust crate.

### 3. The Node.js addon

"@elsoul/erpc-sdk-swqos (Node.js addon) release" below describes it. Its validation run
may start together with that of the Rust crate, and its publish run together with that of
`release.yml`.

### After the last run

A documentation change names the published version in the root README, adds the date to
the changelog, puts the new release in the place of "0.19.0 release" above, and brings the
examples in [verify-release.md](verify-release.md) to the new version.

Save a copy of `release-set-plan.json` from the prepare run. The next release starts from
it, GitHub deletes the artifact after 90 days, and no file of the GitHub Release contains
the plan.

### If a run stops

- **`release.yml` stops after a registry has the package.** Dispatch a new publish run with
  the same inputs. It reuses the bytes that are already public. Do not use Re-run failed
  jobs: the jobs hand over files under names that contain the attempt number, so they
  cannot find the files of the first attempt.
- **The RubyGems job stays queued for 20 minutes** and is missing from the list of pending
  approvals, so nobody can approve it. Cancel the run and dispatch a new one with the same
  inputs.
- **The last job fails with `go-public-observation-incomplete`.** Someone asked
  `proxy.golang.org` for the new Go version before its tag existed, and the proxy remembers
  "not found" for up to about 30 minutes. Do not ask it for a version before the publish
  run ends. Wait until the proxy answers 200, then dispatch a new publish run.
- **Another change reaches `main` before the last run ends.** The next run refuses to
  start. While only the Rust crate is public, and the change touches neither
  `packages/rust` nor a Cargo file, start again from the validation run at the new commit.
  Give the plan the commit, the SHA-256, and the size of the public crate in
  `rust.sourceCommit`, `rust.sha256`, and `rust.reuse`, and do not publish the crate again.
  The new validation run builds an archive with another SHA-256, and only the last job
  compares the plan with crates.io, when the other packages are already public. After npm
  or PyPI has the package, publish a new patch version: the certificate of the package
  names the old commit.
- **The last job refuses the files of the draft GitHub Release**, with `existing public
  receipt differs from the original manifest`, `existing public receipt differs from
  authenticated checkpoint`, `existing dynamic proof assets require an authenticated
  original manifest or checkpoint`, or, when `npm-proof.json` or the manifest is empty,
  `Unexpected end of JSON input` or `Release-set supplied manifest JSON is invalid`. An
  earlier run stopped while it uploaded them. First delete each file that is empty because
  its upload was cut. Then delete `release-set-proof-manifest.json` from the draft and, if
  `npm-proof.json` is not there, the other `*-proof.json` files. Dispatch a new publish run,
  which uploads what is missing.
- **A registry refuses the credential.** Repair the trusted publisher or the environment,
  then dispatch a new run.
- **The published source is wrong.** Publish a new patch version. A version on a registry
  and a release tag cannot be replaced. Do not move or reuse a tag.

## @elsoul/erpc-sdk-swqos (Node.js addon) release

`@elsoul/erpc-sdk-swqos` (`packages/typescript-swqos/`) is a separate npm
package with its own version line: its version is the version of the Rust
`erpc-sdk` crate it wraps (`X.Y.Z`), or `X.Y.Z-rc.N` for a release candidate.
One tarball carries a prebuilt addon for every platform in
`packages/typescript-swqos/release-targets.json`; the list must equal
`SUPPORTED_TARGETS` in `src/loader.ts` (the workflow and its tests check
this). It is released only by `release-typescript-swqos.yml`, never by
`release.yml` or `release-rust.yml`.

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
minutes in all for the version document, for `npm install` to find the
version, and for the provenance: npm can take several minutes to serve a new
version, and the three do not appear together. If this step fails after the
publish step passed, the version is out. While main is still at that commit,
run the workflow again with the same inputs: it skips the upload and repeats
the read-back. The read-back requires the canonical tarball URL, the approved
SHA-256, matching `dist.integrity`, the dist-tag on the version, `latest`
unmoved by a `next` publish, and SLSA provenance naming the tarball, this
workflow on main and the commit. The result is the
`erpc-sdk-swqos-npm-publication-proof-<run>-<attempt>` artifact. A person then
installs the version in an empty directory and runs the package quickstart once.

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

The crate has a trusted publisher with these exact values:

| Setting | Value |
| --- | --- |
| Repository owner | `elsoul` |
| Repository | `erpc-sdk` |
| Workflow filename | `release-rust.yml` |
| Environment | `crates-io` |

`release-rust.yml` gets its short-lived credential from the pinned
`rust-lang/crates-io-auth-action`. Do not create or store a crates.io token.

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

| Environment | Used by |
| --- | --- |
| `crates-io` | `release-rust.yml` |
| `npm`, `pypi`, `rubygems` | `release.yml` |
| `npm-swqos` | `release-typescript-swqos.yml` |

Configure each environment with:

- required human reviewers;
- prevention of self-review when two-person approval is required;
- deployments from the `main` branch only;
- no long-lived registry token secrets.

The publish jobs request `id-token: write` only inside their protected
environment. Source verification has read-only repository permission. The last job of
`release.yml` has `contents: write` for the tags and the GitHub Release, and no
`id-token` permission.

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

## Validation performed by CI

Every pull request and every push to `main` runs `ci.yml`. Its `required-ci` job passes
only when all the other jobs pass. `release.yml` accepts a commit only when a run of
`ci.yml` on `main` passed for exactly that commit.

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
catalogs, and that the version files of each package agree.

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
