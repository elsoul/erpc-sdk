# Third-party notices

Original ERPC SDK source remains under MIT. The bounded Sui gRPC-Web codec in `sui_proto.go`, `sui_proto_decode.go`, and `sui_proto_reader.go` is a handwritten, modified projection of the pinned MystenLabs Sui API schema at commit `aa9ba2c13b2a9348059b38110e64af39849a0377`, with the Google Timestamp terms retained for the Timestamp projection.

The Sui projection is dependency-free and covers only the three read-only unary methods in `sui.go`; unrelated schema fields and runtime APIs are intentionally omitted. Copyright (c) Mysten Labs, Inc. The Google Timestamp projection retains: Copyright 2008 Google Inc. All rights reserved. The aggregate distribution expression is `MIT AND Apache-2.0 AND BSD-3-Clause`. See `LICENSES/Apache-2.0.txt` and `LICENSES/BSD-3-Clause-Google-Protobuf.txt`.

Pinned upstream paths:

- [ledger_service.proto](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/sui/rpc/v2/ledger_service.proto)
- [state_service.proto](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/sui/rpc/v2/state_service.proto)
- [object.proto](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/sui/rpc/v2/object.proto)
- [timestamp.proto](https://github.com/MystenLabs/sui-apis/blob/aa9ba2c13b2a9348059b38110e64af39849a0377/proto/google/protobuf/timestamp.proto)

The upstream Sui source is Apache-2.0; the Timestamp file carries Google's BSD-3-Clause header. No protobuf or gRPC runtime dependency is added. No separate upstream NOTICE file was present at the pinned source revision. This project notice records provenance and does not modify the upstream grants.

## Sui RPC v2 messages

`suirpcv2/messages_generated.go` holds the message types of the 17 Sui methods
that exchange whole messages. This project generates it from a table converted
from the `.proto` files of the same repository at commit
`79485a8328e2f58fa047e4ce1327704b412e958a`:

- [`proto/sui/rpc/v2`](https://github.com/MystenLabs/sui-apis/tree/79485a8328e2f58fa047e4ce1327704b412e958a/proto/sui/rpc/v2)
- [`proto/google/protobuf`](https://github.com/MystenLabs/sui-apis/tree/79485a8328e2f58fa047e4ce1327704b412e958a/proto/google/protobuf):
  `Duration`, `FieldMask`, `ListValue`, `Struct`, `Timestamp` and `Value`

Only the messages those methods reach are included, and names follow Go
spelling. The copyright notices and licences above cover this file too:
Apache-2.0 for the Sui messages and BSD-3-Clause for the `google.protobuf`
ones.

## Agave client certificate layout

`swqos/cert.go` contains the fixed DER layout of the self-signed Ed25519
client certificate used by the `swqos` sub-package. The byte values are adapted
from the `new_dummy_x509_certificate` function of the `solana-tls-utils` crate
in Agave (Anza Maintainers, Apache-2.0) at commit
`889c59a6add6f8f9ee10aa604d8efd93cd788353` (tag `v4.5.0`):

- `tls-utils/src/tls_certificates.rs`

The local file regroups those bytes into constants around the public key and
does not vendor or depend on the upstream crate. The upstream file carries
no copyright header, and the pinned upstream tree contains no separate
`NOTICE` file to reproduce. The applicable licence text is adjacent at
[`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt).
