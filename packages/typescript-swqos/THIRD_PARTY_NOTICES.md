# Third party notices

The original ERPC SDK source of this package, and of the `erpc-sdk` Rust crate
it is built on, is under the MIT licence in `LICENSE`. The package carries a
native addon that statically contains the `erpc-sdk` crate and the Rust crates
listed below, so this file covers the addon as well as the TypeScript code. The
TypeScript code in `dist/` has no runtime dependency.

The complete licence texts are in `LICENSES/`:
[`LICENSES/MIT.txt`](LICENSES/MIT.txt),
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt),
[`LICENSES/BSD-3-Clause.txt`](LICENSES/BSD-3-Clause.txt),
[`LICENSES/ISC.txt`](LICENSES/ISC.txt),
[`LICENSES/Unicode-3.0.txt`](LICENSES/Unicode-3.0.txt),
[`LICENSES/CDLA-Permissive-2.0.txt`](LICENSES/CDLA-Permissive-2.0.txt), and
[`LICENSES/ring.txt`](LICENSES/ring.txt), the licence files of the `ring` crate
in full. The copyright notices of the crates are in the tables below.

<!--
How the crate list below was made (re-run it when `Cargo.lock` changes).

  cd packages/typescript-swqos
  cargo metadata --format-version 1 --locked --filter-platform <triple>

for each of the seven targets the package ships an addon for
(aarch64-apple-darwin, x86_64-apple-darwin, aarch64-unknown-linux-gnu,
aarch64-unknown-linux-musl, x86_64-unknown-linux-gnu,
x86_64-unknown-linux-musl, x86_64-pc-windows-msvc). The public build is
`node scripts/build-addon.mjs`, without `--features test-entry`, so the
optional `test-entry` dependencies are not in it. From the root package
`erpc-sdk-swqos-node`, follow the normal (not build, not dev) dependency edges
of the resolve graph, do not descend into proc-macro crates (they run at build
time and are not linked), and take the union over the seven targets. The same
closure, for one target, is
`cargo tree --locked -e normal --prefix none --target <triple>` less the
proc-macro subtrees. The declared licence is the `license` field of each
crate's manifest; the copyright lines are those of the licence files in its
package (the Apache-2.0 text is left out), or its manifest authors where the
package has none.
-->

## Mysten Labs Sui schema

The `erpc-sdk` crate contains a Sui projection that retains the Mysten Labs
copyright and Apache-2.0 SPDX header. It is an adapted and modified Rust/Prost
subset of commit `aa9ba2c13b2a9348059b38110e64af39849a0377`, limited to the
unary read messages used by the SDK:

- `proto/sui/rpc/v2/ledger_service.proto`
- `proto/sui/rpc/v2/state_service.proto`
- `proto/sui/rpc/v2/object.proto`

The local affected file is `src/sui_proto.rs` of the `erpc-sdk` crate. It
projects only the selected service-info, object-identity, and balance messages
and does not vendor the upstream schema tree. The applicable licence text is
adjacent at [`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt). The pinned
upstream tree contains no separate `NOTICE` file to reproduce.

## Agave client certificate layout

`src/swqos/cert.rs` of the `erpc-sdk` crate contains the fixed DER layout of
the self-signed Ed25519 client certificate and the PKCS#8 private-key prefix
used by the `swqos` feature. The byte values are adapted from the
`new_dummy_x509_certificate` function of the `solana-tls-utils` crate in
Agave (Anza Maintainers, Apache-2.0) at commit
`889c59a6add6f8f9ee10aa604d8efd93cd788353` (tag `v4.5.0`):

- `tls-utils/src/tls_certificates.rs`

The local file regroups those bytes into constants around the public key and
does not vendor or depend on the upstream crate. The upstream file carries
no copyright header, and the pinned upstream tree contains no separate
`NOTICE` file to reproduce. The applicable licence text is adjacent at
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt).

## Rust crates in the addon

These are the crates linked into the addon of every platform in the README,
other than the `erpc-sdk` crate and the addon crate themselves (MIT AND
Apache-2.0, as above). Where a crate offers its licence as a choice (`OR`), the
package uses it under MIT, or under Apache-2.0 where MIT is not offered. A
crate declared as `Apache-2.0 AND ISC` is under both. The crates are grouped by
the licence they are used under.

### MIT (108)

| Crate | Version | Declared licence | Copyright |
| --- | --- | --- | --- |
| [`async-stream`](https://crates.io/crates/async-stream/0.3.6) | 0.3.6 | MIT | 2019 Carl Lerche; 2018 David Tolnay |
| [`atomic-waker`](https://crates.io/crates/atomic-waker/1.1.2) | 1.1.2 | Apache-2.0 OR MIT | 2016 Alex Crichton; 2017 The Tokio Authors |
| [`base64`](https://crates.io/crates/base64/0.22.1) | 0.22.1 | MIT OR Apache-2.0 | 2015 Alice Maz |
| [`bitflags`](https://crates.io/crates/bitflags/2.13.2) | 2.13.2 | MIT OR Apache-2.0 | 2014 The Rust Project Developers |
| [`block-buffer`](https://crates.io/crates/block-buffer/0.10.4) | 0.10.4 | MIT OR Apache-2.0 | 2018-2019 The RustCrypto Project Developers |
| [`bytes`](https://crates.io/crates/bytes/1.12.1) | 1.12.1 | MIT | 2018 Carl Lerche |
| [`cfg-if`](https://crates.io/crates/cfg-if/1.0.4) | 1.0.4 | MIT OR Apache-2.0 | 2014 Alex Crichton |
| [`chacha20`](https://crates.io/crates/chacha20/0.10.2) | 0.10.2 | MIT OR Apache-2.0 | 2019-2026 The RustCrypto Project Developers |
| [`cpufeatures`](https://crates.io/crates/cpufeatures/0.2.17) | 0.2.17 | MIT OR Apache-2.0 | 2020-2025 The RustCrypto Project Developers |
| [`cpufeatures`](https://crates.io/crates/cpufeatures/0.3.1) | 0.3.1 | MIT OR Apache-2.0 | 2020-2026 The RustCrypto Project Developers |
| [`crypto-common`](https://crates.io/crates/crypto-common/0.1.7) | 0.1.7 | MIT OR Apache-2.0 | 2021 RustCrypto Developers |
| [`ctor`](https://crates.io/crates/ctor/0.6.3) | 0.6.3 | Apache-2.0 OR MIT | authors: Matt Mastracci |
| [`data-encoding`](https://crates.io/crates/data-encoding/2.11.1) | 2.11.1 | MIT | 2015-2020 Julien Cretin; 2017-2020 Google Inc. |
| [`digest`](https://crates.io/crates/digest/0.10.7) | 0.10.7 | MIT OR Apache-2.0 | 2017 Artyom Pavlov |
| [`dtor`](https://crates.io/crates/dtor/0.1.1) | 0.1.1 | Apache-2.0 OR MIT | authors: Matt Mastracci |
| [`form_urlencoded`](https://crates.io/crates/form_urlencoded/1.2.3) | 1.2.3 | MIT OR Apache-2.0 | 2013-2016 The rust-url developers |
| [`futures-channel`](https://crates.io/crates/futures-channel/0.3.34) | 0.3.34 | MIT OR Apache-2.0 | 2016 Alex Crichton; 2017 The Tokio Authors |
| [`futures-core`](https://crates.io/crates/futures-core/0.3.34) | 0.3.34 | MIT OR Apache-2.0 | 2016 Alex Crichton; 2017 The Tokio Authors |
| [`futures-io`](https://crates.io/crates/futures-io/0.3.34) | 0.3.34 | MIT OR Apache-2.0 | 2016 Alex Crichton; 2017 The Tokio Authors |
| [`futures-sink`](https://crates.io/crates/futures-sink/0.3.34) | 0.3.34 | MIT OR Apache-2.0 | 2016 Alex Crichton; 2017 The Tokio Authors |
| [`futures-task`](https://crates.io/crates/futures-task/0.3.34) | 0.3.34 | MIT OR Apache-2.0 | 2016 Alex Crichton; 2017 The Tokio Authors |
| [`futures-util`](https://crates.io/crates/futures-util/0.3.31) | 0.3.31 | MIT OR Apache-2.0 | 2016 Alex Crichton; 2017 The Tokio Authors |
| [`generic-array`](https://crates.io/crates/generic-array/0.14.7) | 0.14.7 | MIT | 2015 Bartłomiej Kamiński |
| [`getrandom`](https://crates.io/crates/getrandom/0.2.17) | 0.2.17 | MIT OR Apache-2.0 | 2018-2024 The rust-random Project Developers; 2014 The Rust Project Developers |
| [`getrandom`](https://crates.io/crates/getrandom/0.3.4) | 0.3.4 | MIT OR Apache-2.0 | 2018-2025 The rust-random Project Developers; 2014 The Rust Project Developers |
| [`getrandom`](https://crates.io/crates/getrandom/0.4.3) | 0.4.3 | MIT OR Apache-2.0 | 2018-2026 The rust-random Project Developers; 2014 The Rust Project Developers |
| [`http`](https://crates.io/crates/http/1.5.0) | 1.5.0 | MIT OR Apache-2.0 | 2017 http-rs authors |
| [`http-body`](https://crates.io/crates/http-body/1.1.0) | 1.1.0 | MIT | 2019-2026 Sean McArthur & Hyper Contributors |
| [`http-body-util`](https://crates.io/crates/http-body-util/0.1.5) | 0.1.5 | MIT | 2019-2026 Sean McArthur & Hyper Contributors |
| [`httparse`](https://crates.io/crates/httparse/1.10.1) | 1.10.1 | MIT OR Apache-2.0 | 2015-2025 Sean McArthur |
| [`hyper`](https://crates.io/crates/hyper/1.11.1) | 1.11.1 | MIT | 2014-2026 Sean McArthur |
| [`hyper-rustls`](https://crates.io/crates/hyper-rustls/0.27.9) | 0.27.9 | Apache-2.0 OR ISC OR MIT | 2016 Joseph Birr-Pixton <jpixton@gmail.com> |
| [`hyper-util`](https://crates.io/crates/hyper-util/0.1.20) | 0.1.20 | MIT | 2023-2025 Sean McArthur |
| [`idna`](https://crates.io/crates/idna/1.1.0) | 1.1.0 | MIT OR Apache-2.0 | 2013-2025 The rust-url developers |
| [`idna_adapter`](https://crates.io/crates/idna_adapter/1.2.1) | 1.2.1 | Apache-2.0 OR MIT | The rust-url developers |
| [`ipnet`](https://crates.io/crates/ipnet/2.12.1) | 2.12.1 | MIT OR Apache-2.0 | 2017 Juniper Networks, Inc. |
| [`itoa`](https://crates.io/crates/itoa/1.0.18) | 1.0.18 | MIT OR Apache-2.0 | authors: David Tolnay |
| [`keccak`](https://crates.io/crates/keccak/0.1.6) | 0.1.6 | Apache-2.0 OR MIT | 2018-2022 RustCrypto Developers |
| [`libc`](https://crates.io/crates/libc/0.2.189) | 0.2.189 | MIT OR Apache-2.0 | The Rust Project Developers |
| [`log`](https://crates.io/crates/log/0.4.34) | 0.4.34 | MIT OR Apache-2.0 | 2014 The Rust Project Developers |
| [`lru-slab`](https://crates.io/crates/lru-slab/0.1.2) | 0.1.2 | MIT OR Apache-2.0 OR Zlib | 2024 The lru-slab Developers |
| [`memchr`](https://crates.io/crates/memchr/2.8.3) | 2.8.3 | Unlicense OR MIT | 2015 Andrew Gallant |
| [`mime`](https://crates.io/crates/mime/0.3.17) | 0.3.17 | MIT OR Apache-2.0 | 2014 Sean McArthur |
| [`mio`](https://crates.io/crates/mio/1.2.2) | 1.2.2 | MIT | 2014 Carl Lerche and other MIO contributors |
| [`napi`](https://crates.io/crates/napi/3.4.0) | 3.4.0 | MIT | authors: Nathan Sobo, Yinan Long |
| [`napi-sys`](https://crates.io/crates/napi-sys/3.0.1) | 3.0.1 | MIT | authors: LongYinan |
| [`nohash-hasher`](https://crates.io/crates/nohash-hasher/0.2.0) | 0.2.0 | Apache-2.0 OR MIT | 2018 Parity Technologies (UK) Ltd. |
| [`num-bigint`](https://crates.io/crates/num-bigint/0.5.1) | 0.5.1 | MIT OR Apache-2.0 | 2014 The Rust Project Developers |
| [`num-integer`](https://crates.io/crates/num-integer/0.1.47) | 0.1.47 | MIT OR Apache-2.0 | 2014 The Rust Project Developers |
| [`num-traits`](https://crates.io/crates/num-traits/0.2.19) | 0.2.19 | MIT OR Apache-2.0 | 2014 The Rust Project Developers |
| [`once_cell`](https://crates.io/crates/once_cell/1.21.4) | 1.21.4 | MIT OR Apache-2.0 | authors: Aleksey Kladov |
| [`percent-encoding`](https://crates.io/crates/percent-encoding/2.3.2) | 2.3.2 | MIT OR Apache-2.0 | 2013-2025 The rust-url developers |
| [`pin-project-lite`](https://crates.io/crates/pin-project-lite/0.2.19) | 0.2.19 | Apache-2.0 OR MIT | none stated in its licence file |
| [`pin-utils`](https://crates.io/crates/pin-utils/0.1.0) | 0.1.0 | MIT OR Apache-2.0 | 2018 The pin-utils authors |
| [`ppv-lite86`](https://crates.io/crates/ppv-lite86/0.2.21) | 0.2.21 | MIT OR Apache-2.0 | 2019 The CryptoCorrosion Contributors |
| [`quinn`](https://crates.io/crates/quinn/0.11.11) | 0.11.11 | MIT OR Apache-2.0 | 2018 The quinn Developers |
| [`quinn-proto`](https://crates.io/crates/quinn-proto/0.11.19) | 0.11.19 | MIT OR Apache-2.0 | 2018 The quinn Developers |
| [`quinn-udp`](https://crates.io/crates/quinn-udp/0.5.16) | 0.5.16 | MIT OR Apache-2.0 | 2018 The quinn Developers |
| [`rand`](https://crates.io/crates/rand/0.10.2) | 0.10.2 | MIT OR Apache-2.0 | 2018 Developers of the Rand project; 2014 The Rust Project Developers |
| [`rand`](https://crates.io/crates/rand/0.9.5) | 0.9.5 | MIT OR Apache-2.0 | 2018 Developers of the Rand project; 2014 The Rust Project Developers |
| [`rand_chacha`](https://crates.io/crates/rand_chacha/0.9.0) | 0.9.0 | MIT OR Apache-2.0 | 2018 Developers of the Rand project; 2014 The Rust Project Developers |
| [`rand_core`](https://crates.io/crates/rand_core/0.10.1) | 0.10.1 | MIT OR Apache-2.0 | 2018-2026 The Rand Project Developers |
| [`rand_core`](https://crates.io/crates/rand_core/0.9.5) | 0.9.5 | MIT OR Apache-2.0 | 2018 Developers of the Rand project; 2014 The Rust Project Developers |
| [`rand_pcg`](https://crates.io/crates/rand_pcg/0.10.2) | 0.10.2 | MIT OR Apache-2.0 | 2014-2017 Melissa O'Neill and PCG Project contributors; 2018 Developers of the Rand project |
| [`reqwest`](https://crates.io/crates/reqwest/0.12.15) | 0.12.15 | MIT OR Apache-2.0 | 2016-2025 Sean McArthur |
| [`rustc-hash`](https://crates.io/crates/rustc-hash/2.1.3) | 2.1.3 | Apache-2.0 OR MIT | authors: The Rust Project Developers |
| [`rustls`](https://crates.io/crates/rustls/0.23.46) | 0.23.46 | Apache-2.0 OR ISC OR MIT | 2016 Joseph Birr-Pixton <jpixton@gmail.com> |
| [`rustls-pemfile`](https://crates.io/crates/rustls-pemfile/2.2.0) | 2.2.0 | Apache-2.0 OR ISC OR MIT | 2016 Joseph Birr-Pixton <jpixton@gmail.com> |
| [`rustls-pki-types`](https://crates.io/crates/rustls-pki-types/1.15.1) | 1.15.1 | MIT OR Apache-2.0 | 2023 Dirkjan Ochtman <dirkjan@ochtman.nl> |
| [`serde`](https://crates.io/crates/serde/1.0.219) | 1.0.219 | MIT OR Apache-2.0 | authors: Erick Tryzelaar, David Tolnay |
| [`serde_json`](https://crates.io/crates/serde_json/1.0.140) | 1.0.140 | MIT OR Apache-2.0 | authors: Erick Tryzelaar, David Tolnay |
| [`serde_urlencoded`](https://crates.io/crates/serde_urlencoded/0.7.1) | 0.7.1 | MIT/Apache-2.0 | 2016 Anthony Ramine |
| [`sha1`](https://crates.io/crates/sha1/0.10.7) | 0.10.7 | MIT OR Apache-2.0 | 2006-2009 Graydon Hoare; 2009-2013 Mozilla Foundation; 2016 Artyom Pavlov |
| [`sha2`](https://crates.io/crates/sha2/0.10.9) | 0.10.9 | MIT OR Apache-2.0 | 2006-2009 Graydon Hoare; 2009-2013 Mozilla Foundation; 2016 Artyom Pavlov |
| [`sha3`](https://crates.io/crates/sha3/0.10.8) | 0.10.8 | MIT OR Apache-2.0 | 2006-2009 Graydon Hoare; 2009-2013 Mozilla Foundation; 2014 Sébastien Martini; 2016-2023 Artyom Pavlov, Marek Kotewicz |
| [`slab`](https://crates.io/crates/slab/0.4.12) | 0.4.12 | MIT | 2019 Carl Lerche |
| [`smallvec`](https://crates.io/crates/smallvec/1.15.2) | 1.15.2 | MIT OR Apache-2.0 | 2018 The Servo Project Developers |
| [`socket2`](https://crates.io/crates/socket2/0.6.5) | 0.6.5 | MIT OR Apache-2.0 | 2014 Alex Crichton |
| [`stable_deref_trait`](https://crates.io/crates/stable_deref_trait/1.2.1) | 1.2.1 | MIT OR Apache-2.0 | 2017 Robert Grosse |
| [`thiserror`](https://crates.io/crates/thiserror/2.0.12) | 2.0.12 | MIT OR Apache-2.0 | authors: David Tolnay |
| [`tinyvec`](https://crates.io/crates/tinyvec/1.12.0) | 1.12.0 | Zlib OR Apache-2.0 OR MIT | authors: Lokathor |
| [`tinyvec_macros`](https://crates.io/crates/tinyvec_macros/0.1.1) | 0.1.1 | MIT OR Apache-2.0 OR Zlib | 2020 Soveu |
| [`tokio`](https://crates.io/crates/tokio/1.54.1) | 1.54.1 | MIT | Tokio Contributors |
| [`tokio-rustls`](https://crates.io/crates/tokio-rustls/0.26.4) | 0.26.4 | MIT OR Apache-2.0 | 2017 quininer kel |
| [`tokio-tungstenite`](https://crates.io/crates/tokio-tungstenite/0.26.2) | 0.26.2 | MIT | 2017 Daniel Abramov; 2017 Alexey Galakhov |
| [`tokio-util`](https://crates.io/crates/tokio-util/0.7.14) | 0.7.14 | MIT | Tokio Contributors |
| [`tower`](https://crates.io/crates/tower/0.5.3) | 0.5.3 | MIT | 2019 Tower Contributors |
| [`tower-layer`](https://crates.io/crates/tower-layer/0.3.3) | 0.3.3 | MIT | 2019 Tower Contributors |
| [`tower-service`](https://crates.io/crates/tower-service/0.3.3) | 0.3.3 | MIT | 2019 Tower Contributors |
| [`tracing`](https://crates.io/crates/tracing/0.1.44) | 0.1.44 | MIT | 2019 Tokio Contributors |
| [`tracing-core`](https://crates.io/crates/tracing-core/0.1.36) | 0.1.36 | MIT | 2019 Tokio Contributors |
| [`try-lock`](https://crates.io/crates/try-lock/0.2.5) | 0.2.5 | MIT | 2018-2023 Sean McArthur; 2016 Alex Crichton |
| [`tungstenite`](https://crates.io/crates/tungstenite/0.26.2) | 0.26.2 | MIT OR Apache-2.0 | 2017 Alexey Galakhov; 2016 Jason Housley |
| [`typenum`](https://crates.io/crates/typenum/1.20.1) | 1.20.1 | MIT OR Apache-2.0 | 2014 Paho Lurie-Gregg |
| [`url`](https://crates.io/crates/url/2.5.9) | 2.5.9 | MIT OR Apache-2.0 | 2013-2025 The rust-url developers |
| [`utf-8`](https://crates.io/crates/utf-8/0.7.6) | 0.7.6 | MIT OR Apache-2.0 | authors: Simon Sapin |
| [`utf8_iter`](https://crates.io/crates/utf8_iter/1.0.4) | 1.0.4 | Apache-2.0 OR MIT | Mozilla Foundation |
| [`want`](https://crates.io/crates/want/0.3.1) | 0.3.1 | MIT | 2018-2019 Sean McArthur |
| [`windows_x86_64_msvc`](https://crates.io/crates/windows_x86_64_msvc/0.53.1) | 0.53.1 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`windows-link`](https://crates.io/crates/windows-link/0.1.3) | 0.1.3 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`windows-link`](https://crates.io/crates/windows-link/0.2.1) | 0.2.1 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`windows-registry`](https://crates.io/crates/windows-registry/0.4.0) | 0.4.0 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`windows-result`](https://crates.io/crates/windows-result/0.3.4) | 0.3.4 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`windows-strings`](https://crates.io/crates/windows-strings/0.3.1) | 0.3.1 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`windows-sys`](https://crates.io/crates/windows-sys/0.61.2) | 0.61.2 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`windows-targets`](https://crates.io/crates/windows-targets/0.53.5) | 0.53.5 | MIT OR Apache-2.0 | Microsoft Corporation. |
| [`zerocopy`](https://crates.io/crates/zerocopy/0.8.56) | 0.8.56 | BSD-2-Clause OR Apache-2.0 OR MIT | 2023 The Fuchsia Authors |
| [`zeroize`](https://crates.io/crates/zeroize/1.9.0) | 1.9.0 | Apache-2.0 OR MIT | 2018-2026 The RustCrypto Project Developers |

### Apache-2.0 (4)

| Crate | Version | Declared licence | Copyright |
| --- | --- | --- | --- |
| [`prost`](https://crates.io/crates/prost/0.14.6) | 0.14.6 | Apache-2.0 | authors: Dan Burkert, Lucio Franco, Casper Meijn, Tokio Contributors |
| [`prost-types`](https://crates.io/crates/prost-types/0.14.6) | 0.14.6 | Apache-2.0 | authors: Dan Burkert, Lucio Franco, Casper Meijn, Tokio Contributors |
| [`ryu`](https://crates.io/crates/ryu/1.0.23) | 1.0.23 | Apache-2.0 OR BSL-1.0 | authors: David Tolnay |
| [`sync_wrapper`](https://crates.io/crates/sync_wrapper/1.0.2) | 1.0.2 | Apache-2.0 | authors: Actyx AG |

### BSD-3-Clause (2)

| Crate | Version | Declared licence | Copyright |
| --- | --- | --- | --- |
| [`curve25519-dalek`](https://crates.io/crates/curve25519-dalek/5.1.0) | 5.1.0 | BSD-3-Clause | 2016-2021 isis agora lovecruft; 2016-2021 Henry de Valence; 2025-2026 The Beneficial AI Foundation |
| [`subtle`](https://crates.io/crates/subtle/2.6.1) | 2.6.1 | BSD-3-Clause | 2016-2017 Isis Agora Lovecruft, Henry de Valence; 2016-2024 Isis Agora Lovecruft |

### ISC (3)

| Crate | Version | Declared licence | Copyright |
| --- | --- | --- | --- |
| [`libloading`](https://crates.io/crates/libloading/0.8.9) | 0.8.9 | ISC | 2015, Simonas Kazlauskas |
| [`rustls-webpki`](https://crates.io/crates/rustls-webpki/0.103.16) | 0.103.16 | ISC | 2015 Brian Smith. |
| [`untrusted`](https://crates.io/crates/untrusted/0.9.0) | 0.9.0 | ISC | authors: Brian Smith |

### Apache-2.0 AND ISC (1)

| Crate | Version | Declared licence | Copyright |
| --- | --- | --- | --- |
| [`ring`](https://crates.io/crates/ring/0.17.14) | 0.17.14 | Apache-2.0 AND ISC | 2015-2025 Brian Smith. |

### Unicode-3.0 (15)

| Crate | Version | Declared licence | Copyright |
| --- | --- | --- | --- |
| [`icu_collections`](https://crates.io/crates/icu_collections/2.1.1) | 2.1.1 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`icu_locale_core`](https://crates.io/crates/icu_locale_core/2.1.1) | 2.1.1 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`icu_normalizer`](https://crates.io/crates/icu_normalizer/2.1.1) | 2.1.1 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`icu_normalizer_data`](https://crates.io/crates/icu_normalizer_data/2.1.1) | 2.1.1 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`icu_properties`](https://crates.io/crates/icu_properties/2.1.2) | 2.1.2 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`icu_properties_data`](https://crates.io/crates/icu_properties_data/2.1.2) | 2.1.2 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`icu_provider`](https://crates.io/crates/icu_provider/2.1.1) | 2.1.1 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`litemap`](https://crates.io/crates/litemap/0.8.3) | 0.8.3 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`potential_utf`](https://crates.io/crates/potential_utf/0.1.6) | 0.1.6 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`tinystr`](https://crates.io/crates/tinystr/0.8.4) | 0.8.4 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`writeable`](https://crates.io/crates/writeable/0.6.4) | 0.6.4 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`yoke`](https://crates.io/crates/yoke/0.8.3) | 0.8.3 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`zerofrom`](https://crates.io/crates/zerofrom/0.1.8) | 0.1.8 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`zerotrie`](https://crates.io/crates/zerotrie/0.2.5) | 0.2.5 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |
| [`zerovec`](https://crates.io/crates/zerovec/0.11.8) | 0.11.8 | Unicode-3.0 | AND PERMISSION NOTICE; 2020-2024 Unicode, Inc. |

### CDLA-Permissive-2.0 (2)

| Crate | Version | Declared licence | Copyright |
| --- | --- | --- | --- |
| [`webpki-roots`](https://crates.io/crates/webpki-roots/0.26.11) | 0.26.11 | CDLA-Permissive-2.0 | none stated in its licence file |
| [`webpki-roots`](https://crates.io/crates/webpki-roots/1.0.10) | 1.0.10 | CDLA-Permissive-2.0 | none stated in its licence file |

This notice records source provenance and dependency attribution. It is planning
evidence and does not issue a legal compliance, CE, steward, or distribution
certification.
