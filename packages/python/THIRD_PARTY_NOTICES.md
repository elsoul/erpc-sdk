# Third party notices

The original ERPC SDK source remains available under the package `LICENSE`
(MIT). The package also contains modified parts of the Sui RPC schema under
Apache-2.0 and of the `google.protobuf` messages it uses, which carry Google's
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

## Sui RPC v2 messages

[src/erpc_sdk/sui_rpc_v2.py](src/erpc_sdk/sui_rpc_v2.py) holds the message types
and the field table of the 17 Sui methods that exchange whole messages. This
project generates it from a table converted from the `.proto` files of the same
repository at commit `79485a8328e2f58fa047e4ce1327704b412e958a`:

- [`proto/sui/rpc/v2`](https://github.com/MystenLabs/sui-apis/tree/79485a8328e2f58fa047e4ce1327704b412e958a/proto/sui/rpc/v2)
- [`proto/google/protobuf`](https://github.com/MystenLabs/sui-apis/tree/79485a8328e2f58fa047e4ce1327704b412e958a/proto/google/protobuf):
  `Duration`, `FieldMask`, `ListValue`, `Struct`, `Timestamp` and `Value`

Only the messages those methods reach are included. The file retains
`Copyright (c) Mysten Labs, Inc.` and
`Copyright 2008 Google Inc.  All rights reserved.` Apache-2.0 covers the Sui
messages and BSD-3-Clause the `google.protobuf` ones. The file was not generated
by upstream tooling.

## Licences of the adapted parts

The Mysten projection retains its Apache-2.0 source identity and the Google
Timestamp projection retains Google's complete BSD-3-Clause header adjacent
to the local implementation. The exact texts are distributed at
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt) and
[`LICENSES/BSD-3-Clause-Google-Protobuf.txt`](LICENSES/BSD-3-Clause-Google-Protobuf.txt).

The pinned upstream trees contained no separate NOTICE path at these commits.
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
