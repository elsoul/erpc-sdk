# Third party notices

The original ERPC SDK source remains available under the package `LICENSE`
(MIT). The package also contains a modified, bounded Sui schema projection
under Apache-2.0 and a local Timestamp projection carrying Google's
BSD-3-Clause terms. These component terms travel together as
`MIT AND Apache-2.0 AND BSD-3-Clause`.

## Sui schema projection

The handwritten Python codec is [src/erpc_sdk/_sui_proto.py](src/erpc_sdk/_sui_proto.py),
adapted from MystenLabs/sui-apis commit
`aa9ba2c13b2a9348059b38110e64af39849a0377`:

- `proto/sui/rpc/v2/ledger_service.proto`
- `proto/sui/rpc/v2/state_service.proto`
- `proto/sui/rpc/v2/object.proto`
- `proto/google/protobuf/timestamp.proto`

It is a modified, handwritten bounded projection of only three read-only
unary methods and Timestamp. Unrelated schema fields and all general
protobuf/gRPC runtime functionality are omitted. The codec is not generated
by upstream tooling and adds no Prost, protobuf, or gRPC runtime dependency.

The adapted source retains `Copyright (c) Mysten Labs, Inc.`. The Timestamp
projection retains `Copyright 2008 Google Inc. All rights reserved.`.

The pinned upstream components are:

- [`ledger_service.proto`](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/sui/rpc/v2/ledger_service.proto)
- [`state_service.proto`](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/sui/rpc/v2/state_service.proto)
- [`object.proto`](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/sui/rpc/v2/object.proto)
- [`timestamp.proto`](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/google/protobuf/timestamp.proto)

The Mysten projection retains its Apache-2.0 source identity and the Google
Timestamp projection retains Google's complete BSD-3-Clause header adjacent
to the local implementation. The exact texts are distributed at
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt) and
[`LICENSES/BSD-3-Clause-Google-Protobuf.txt`](LICENSES/BSD-3-Clause-Google-Protobuf.txt).

The pinned upstream tree contained no separate NOTICE path at this commit.
This project notice records provenance and does not modify the upstream grants.

## Agave client certificate layout

`src/erpc_sdk/swqos/_cert.py` contains the fixed DER layout of the self-signed
Ed25519 client certificate used by the optional `swqos` extra. The byte values
are adapted from the `new_dummy_x509_certificate` function of the
`solana-tls-utils` crate in Agave (Anza Maintainers, Apache-2.0) at commit
`889c59a6add6f8f9ee10aa604d8efd93cd788353` (tag `v4.5.0`):

- `tls-utils/src/tls_certificates.rs`

The local file regroups those bytes into constants around the public key and
does not vendor or depend on the upstream crate. The upstream file carries no
copyright header, and the pinned upstream tree contains no separate `NOTICE`
file to reproduce. The applicable licence text is adjacent at
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt).
