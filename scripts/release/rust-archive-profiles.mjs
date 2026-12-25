// What the Rust archive of each released version must contain. A row never changes
// once its version is on crates.io, and a new release adds its own row.

import { fail } from './checks.mjs'

export const RUST_011_LICENSE_HASHES = Object.freeze({
  'LICENSE': 'c58b88798da8b5b47cec99517d7f7ae22864ea48dba348754f4eae7edd00da6c',
  'LICENSES/Apache-2.0.txt': 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4',
  'THIRD_PARTY_NOTICES.md': 'ea9d61aa598c0a9d08946ec6be9bcc26aa9119047d2e506bab1bc9dc0205e9e9',
  'src/sui_proto.rs': '33ee488df64c00654a504a2124a98c32615be65ec37b9272e368d9a20aad020c',
})
// The hashes the 0.13.0 archive profile binds. They never change: 0.13.0 is
// on crates.io.
const RUST_0130_LICENSE_HASHES = Object.freeze({
  ...RUST_011_LICENSE_HASHES,
  'THIRD_PARTY_NOTICES.md': '7348f2e9fa205396ab347e7967ee0f0d980f9a3477b95fb3b3f1640aec973506',
  'src/swqos/cert.rs': 'f43bc5599bf244c7f55f4fc602b0fdf97cf9a2326c1bf067cb764daed0c042ae',
})
// The hashes the 0.13.1 archive profile binds. They never change: 0.13.1 is
// on crates.io.
const RUST_0131_LICENSE_HASHES = Object.freeze({
  ...RUST_011_LICENSE_HASHES,
  'THIRD_PARTY_NOTICES.md': '7348f2e9fa205396ab347e7967ee0f0d980f9a3477b95fb3b3f1640aec973506',
  'src/swqos/cert.rs': 'f43bc5599bf244c7f55f4fc602b0fdf97cf9a2326c1bf067cb764daed0c042ae',
})
// The hashes the 0.13.2 and 0.14.0 archive profiles bind. They never change:
// both are on crates.io.
const RUST_0140_LICENSE_HASHES = Object.freeze({
  ...RUST_011_LICENSE_HASHES,
  'THIRD_PARTY_NOTICES.md': '7348f2e9fa205396ab347e7967ee0f0d980f9a3477b95fb3b3f1640aec973506',
  'src/swqos/cert.rs': 'f43bc5599bf244c7f55f4fc602b0fdf97cf9a2326c1bf067cb764daed0c042ae',
})
// The notice names the generated Sui messages from 0.15.0 on.
const RUST_0150_LICENSE_HASHES = Object.freeze({
  ...RUST_0140_LICENSE_HASHES,
  'THIRD_PARTY_NOTICES.md': 'd94125c7c06832a24e4a2e69ac404d97482fbdf79d18b6a9e3195f2daad62ba2',
})
// The hashes of this source tree, which are those of the newest row.
export const RUST_SOURCE_LICENSE_HASHES = RUST_0150_LICENSE_HASHES
export const RUST_011_CLIENT_MODULES = Object.freeze([
  'solana',
  'ethereum',
  'avalanche',
  'bitcoin',
  'base',
  'arbitrum',
  'polygon',
  'bsc',
  'optimism',
  'kaia',
  'soneium',
  'monad',
  'hyperliquid',
  'arc',
  'robinhood',
  'near',
  'tron',
  'sui',
])
export const RUST_011_SUI_MEMBERS = Object.freeze([
  'src/sui_grpc_web.rs',
  'src/sui_proto.rs',
])
const RUST_011_REQUIRED_SOURCE_FILES = Object.freeze([
  'src/account.rs',
  'src/arbitrum.rs',
  'src/arc.rs',
  'src/avalanche.rs',
  'src/base.rs',
  'src/bitcoin.rs',
  'src/bridge.rs',
  'src/bridge_local.rs',
  'src/bsc.rs',
  'src/cloud.rs',
  'src/config.rs',
  'src/dex_catalog.rs',
  'src/error.rs',
  'src/ethereum.rs',
  'src/generated/bridge_capabilities.rs',
  'src/generated/dex_catalog.rs',
  'src/generated/mod.rs',
  'src/generated/swap_execution_capabilities.rs',
  'src/generated/token_catalog.rs',
  'src/generated/token_rankings.rs',
  'src/hyperliquid.rs',
  'src/kaia.rs',
  'src/lib.rs',
  'src/monad.rs',
  'src/near.rs',
  'src/optimism.rs',
  'src/polygon.rs',
  'src/price.rs',
  'src/rest.rs',
  'src/robinhood.rs',
  'src/rpc.rs',
  'src/solana.rs',
  'src/soneium.rs',
  'src/subscriptions.rs',
  'src/sui.rs',
  'src/sui_grpc_web.rs',
  'src/sui_proto.rs',
  'src/swap.rs',
  'src/token_catalog.rs',
  'src/token_rankings.rs',
  'src/tron.rs',
  'src/usage.rs',
])
export const RUST_011_REQUIRED_EXAMPLES = Object.freeze(['examples/basic.rs'])
export const RUST_011_REQUIRED_TESTS = Object.freeze([
  'tests/arbitrum.rs',
  'tests/arc.rs',
  'tests/base.rs',
  'tests/bitcoin.rs',
  'tests/bridge.rs',
  'tests/bridge_local.rs',
  'tests/bsc.rs',
  'tests/client.rs',
  'tests/dex_catalog.rs',
  'tests/evm_batch1.rs',
  'tests/evm_batch2.rs',
  'tests/evm_batch3.rs',
  'tests/hyperliquid.rs',
  'tests/kaia.rs',
  'tests/monad.rs',
  'tests/near.rs',
  'tests/non_evm_batch4.rs',
  'tests/optimism.rs',
  'tests/polygon.rs',
  'tests/rest.rs',
  'tests/robinhood.rs',
  'tests/soneium.rs',
  'tests/sui.rs',
  'tests/support/mod.rs',
  'tests/swap.rs',
  'tests/swap_execution.rs',
  'tests/token_catalog.rs',
  'tests/token_rankings.rs',
  'tests/tron.rs',
  'tests/websocket.rs',
])
const RUST_SWQOS_SOURCE_FILES = Object.freeze([
  'src/generated/swqos.rs',
  'src/swqos/budget.rs',
  'src/swqos/cert.rs',
  'src/swqos/check.rs',
  'src/swqos/client.rs',
  'src/swqos/confirm.rs',
  'src/swqos/error.rs',
  'src/swqos/identity.rs',
  'src/swqos/mod.rs',
  'src/swqos/tls.rs',
])
const RUST_SWQOS_EXAMPLES = Object.freeze(['examples/swqos_quickstart.rs'])
const RUST_SWQOS_TESTS = Object.freeze(['tests/swqos.rs', 'tests/support/swqos_entry.rs'])
const RUST_SUI_NOTICE_MARKERS = Object.freeze([
  'aa9ba2c13b2a9348059b38110e64af39849a0377',
  'proto/sui/rpc/v2/ledger_service.proto',
  'proto/sui/rpc/v2/state_service.proto',
  'proto/sui/rpc/v2/object.proto',
])

// The first profile with the documented methods and the generated Sui messages.
const RUST_0150_ARCHIVE_PROFILE = Object.freeze({
  prost: '=0.14.6',
  licenseHashes: RUST_0150_LICENSE_HASHES,
  noticeMarkers: Object.freeze([
    ...RUST_SUI_NOTICE_MARKERS,
    'prost 0.14.6',
    'prost-types 0.14.6',
    '889c59a6add6f8f9ee10aa604d8efd93cd788353',
    'tls-utils/src/tls_certificates.rs',
    'new_dummy_x509_certificate',
    '79485a8328e2f58fa047e4ce1327704b412e958a',
    'src/generated/sui_rpc_v2.rs',
  ]),
  requiredSourceFiles: Object.freeze([
    ...RUST_011_REQUIRED_SOURCE_FILES.filter(relativePath => relativePath !== 'src/price.rs'),
    ...RUST_SWQOS_SOURCE_FILES,
    'src/swqos/tip.rs',
    'src/documented.rs',
    'src/generated/documented_rpc_methods.rs',
    'src/generated/sui_rpc_v2.rs',
    'src/service.rs',
    'src/subscriptions.rs',
    'src/sui_grpc_web.rs',
  ]),
  examples: Object.freeze([...RUST_011_REQUIRED_EXAMPLES, ...RUST_SWQOS_EXAMPLES]),
  tests: Object.freeze([...RUST_011_REQUIRED_TESTS, ...RUST_SWQOS_TESTS]),
})

// What each Rust archive must be, per version. A row whose version is on
// crates.io never changes. Each row is keyed by its literal version, so raising
// CURRENT_RUST_VERSION cannot drop a row; a new release adds its own row and
// keeps the earlier rows' values fixed.
export const RUST_ARCHIVE_PROFILES = Object.freeze({
  '0.11.0': Object.freeze({
    prost: '=0.14.4',
    licenseHashes: RUST_011_LICENSE_HASHES,
    noticeMarkers: Object.freeze([...RUST_SUI_NOTICE_MARKERS, 'prost 0.14.4', 'prost-types 0.14.4']),
    requiredSourceFiles: RUST_011_REQUIRED_SOURCE_FILES,
    examples: RUST_011_REQUIRED_EXAMPLES,
    tests: RUST_011_REQUIRED_TESTS,
  }),
  '0.12.0': Object.freeze({
    prost: '=0.14.4',
    licenseHashes: RUST_011_LICENSE_HASHES,
    noticeMarkers: Object.freeze([...RUST_SUI_NOTICE_MARKERS, 'prost 0.14.4', 'prost-types 0.14.4']),
    requiredSourceFiles: RUST_011_REQUIRED_SOURCE_FILES,
    examples: RUST_011_REQUIRED_EXAMPLES,
    tests: RUST_011_REQUIRED_TESTS,
  }),
  '0.13.0': Object.freeze({
    prost: '=0.14.6',
    licenseHashes: RUST_0130_LICENSE_HASHES,
    noticeMarkers: Object.freeze([
      ...RUST_SUI_NOTICE_MARKERS,
      'prost 0.14.6',
      'prost-types 0.14.6',
      '889c59a6add6f8f9ee10aa604d8efd93cd788353',
      'tls-utils/src/tls_certificates.rs',
      'new_dummy_x509_certificate',
    ]),
    requiredSourceFiles: Object.freeze([...RUST_011_REQUIRED_SOURCE_FILES, ...RUST_SWQOS_SOURCE_FILES]),
    examples: Object.freeze([...RUST_011_REQUIRED_EXAMPLES, ...RUST_SWQOS_EXAMPLES]),
    tests: Object.freeze([...RUST_011_REQUIRED_TESTS, ...RUST_SWQOS_TESTS]),
  }),
  '0.13.1': Object.freeze({
    prost: '=0.14.6',
    licenseHashes: RUST_0131_LICENSE_HASHES,
    noticeMarkers: Object.freeze([
      ...RUST_SUI_NOTICE_MARKERS,
      'prost 0.14.6',
      'prost-types 0.14.6',
      '889c59a6add6f8f9ee10aa604d8efd93cd788353',
      'tls-utils/src/tls_certificates.rs',
      'new_dummy_x509_certificate',
    ]),
    requiredSourceFiles: Object.freeze([...RUST_011_REQUIRED_SOURCE_FILES, ...RUST_SWQOS_SOURCE_FILES]),
    examples: Object.freeze([...RUST_011_REQUIRED_EXAMPLES, ...RUST_SWQOS_EXAMPLES]),
    tests: Object.freeze([...RUST_011_REQUIRED_TESTS, ...RUST_SWQOS_TESTS]),
  }),
  '0.13.2': Object.freeze({
    prost: '=0.14.6',
    licenseHashes: RUST_0140_LICENSE_HASHES,
    noticeMarkers: Object.freeze([
      ...RUST_SUI_NOTICE_MARKERS,
      'prost 0.14.6',
      'prost-types 0.14.6',
      '889c59a6add6f8f9ee10aa604d8efd93cd788353',
      'tls-utils/src/tls_certificates.rs',
      'new_dummy_x509_certificate',
    ]),
    requiredSourceFiles: Object.freeze([...RUST_011_REQUIRED_SOURCE_FILES, ...RUST_SWQOS_SOURCE_FILES, 'src/swqos/tip.rs']),
    examples: Object.freeze([...RUST_011_REQUIRED_EXAMPLES, ...RUST_SWQOS_EXAMPLES]),
    tests: Object.freeze([...RUST_011_REQUIRED_TESTS, ...RUST_SWQOS_TESTS]),
  }),
  // The first row without the price API: src/price.rs is gone.
  '0.14.0': Object.freeze({
    prost: '=0.14.6',
    licenseHashes: RUST_0140_LICENSE_HASHES,
    noticeMarkers: Object.freeze([
      ...RUST_SUI_NOTICE_MARKERS,
      'prost 0.14.6',
      'prost-types 0.14.6',
      '889c59a6add6f8f9ee10aa604d8efd93cd788353',
      'tls-utils/src/tls_certificates.rs',
      'new_dummy_x509_certificate',
    ]),
    requiredSourceFiles: Object.freeze([
      ...RUST_011_REQUIRED_SOURCE_FILES.filter(relativePath => relativePath !== 'src/price.rs'),
      ...RUST_SWQOS_SOURCE_FILES,
      'src/swqos/tip.rs',
    ]),
    examples: Object.freeze([...RUST_011_REQUIRED_EXAMPLES, ...RUST_SWQOS_EXAMPLES]),
    tests: Object.freeze([...RUST_011_REQUIRED_TESTS, ...RUST_SWQOS_TESTS]),
  }),
  '0.15.0': RUST_0150_ARCHIVE_PROFILE,
  '0.16.0': RUST_0150_ARCHIVE_PROFILE,
  '0.16.1': RUST_0150_ARCHIVE_PROFILE,
  '0.17.0': RUST_0150_ARCHIVE_PROFILE,
  '0.18.0': RUST_0150_ARCHIVE_PROFILE,
  '0.18.1': RUST_0150_ARCHIVE_PROFILE,
  '0.19.0': RUST_0150_ARCHIVE_PROFILE,
  '0.20.0': RUST_0150_ARCHIVE_PROFILE,
})

export const rustArchiveProfile = version => {
  const profile = Object.hasOwn(RUST_ARCHIVE_PROFILES, version) ? RUST_ARCHIVE_PROFILES[version] : undefined
  if (profile === undefined) fail('Unsupported Rust archive version')
  return profile
}
