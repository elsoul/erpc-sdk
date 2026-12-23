// The names a release is checked against: the repository, the workflows, the versions, the
// licences, and the files and proofs that belong to one release set.

import { resolve } from 'node:path'

export const REPOSITORY_ROOT = resolve(new URL('../../', import.meta.url).pathname)
export const RELEASE_SCOPES = Object.freeze(['all', 'rust', 'non-rust'])
export const CURRENT_RUST_VERSION = '0.18.1'
export const CRATE_NAME = 'erpc-sdk'
export const EXPECTED_REPOSITORY = 'elsoul/erpc-sdk'
export const EXPECTED_REPOSITORY_ID = '1429568627'
export const RELEASE_USER_AGENT = 'erpc-sdk-release-verification (https://github.com/elsoul/erpc-sdk)'

// The licence expression every Rust crate from 0.11.0 on declares.
export const RUST_011_LICENSE_PROFILE = 'MIT AND Apache-2.0'
export const RELEASE_SET_NON_RUST_LICENSE_PROFILE = 'MIT AND Apache-2.0 AND BSD-3-Clause'
export const RELEASE_SET_NON_RUST_PROFILE = 'future-non-rust'
export const RELEASE_SET_NON_RUST_LICENSE_FILES = Object.freeze([
  'LICENSE',
  'LICENSES/Apache-2.0.txt',
  'LICENSES/BSD-3-Clause-Google-Protobuf.txt',
  'THIRD_PARTY_NOTICES.md',
])
export const RELEASE_SET_PROFILE_SOURCE_FILES = Object.freeze({
  npm: Object.freeze({
    license: 'packages/typescript/LICENSE',
    apache: 'packages/typescript/LICENSES/Apache-2.0.txt',
    bsd: 'packages/typescript/LICENSES/BSD-3-Clause-Google-Protobuf.txt',
    notice: 'packages/typescript/THIRD_PARTY_NOTICES.md',
  }),
  pypi: Object.freeze({
    license: 'packages/python/LICENSE',
    apache: 'packages/python/LICENSES/Apache-2.0.txt',
    bsd: 'packages/python/LICENSES/BSD-3-Clause-Google-Protobuf.txt',
    notice: 'packages/python/THIRD_PARTY_NOTICES.md',
  }),
  rubygems: Object.freeze({
    license: 'packages/ruby/LICENSE',
    apache: 'packages/ruby/LICENSES/Apache-2.0.txt',
    bsd: 'packages/ruby/LICENSES/BSD-3-Clause-Google-Protobuf.txt',
    notice: 'packages/ruby/THIRD_PARTY_NOTICES.md',
  }),
  go: Object.freeze({
    license: 'packages/go/LICENSE',
    apache: 'packages/go/LICENSES/Apache-2.0.txt',
    bsd: 'packages/go/LICENSES/BSD-3-Clause-Google-Protobuf.txt',
    notice: 'packages/go/THIRD_PARTY_NOTICES.md',
    goMod: 'packages/go/go.mod',
  }),
})

// A plan describes approved inputs and prepared bytes; it never stands in for
// a public registry or GitHub observation.
export const RELEASE_SET_SCHEMA_VERSION = 2
export const RELEASE_SET_KIND = 'erpc-sdk-release-set-approval-plan'
export const RELEASE_SET_BINDING_KIND = 'erpc-sdk-release-set-preparation-binding'
export const RELEASE_SET_WORKFLOW = '.github/workflows/release.yml'
export const RELEASE_SET_CI_WORKFLOW = '.github/workflows/ci.yml'
export const RELEASE_SET_CI_JOB = 'required-ci'
export const RELEASE_SET_ARTIFACT_KINDS = Object.freeze([
  'npm',
  'pypi-wheel',
  'pypi-sdist',
  'rubygems',
])
export const RELEASE_SET_RUST_MODES = Object.freeze(['reuse', 'publish'])
export const RELEASE_SET_PUBLIC_ASSET_ROLES = Object.freeze([
  'npm',
  'pypi-wheel',
  'pypi-sdist',
  'rubygems',
  'go-proof',
  'npm-proof',
  'pypi-proof',
  'rubygems-proof',
  'rust-proof',
  'tag-proof',
  'release-set-proof-manifest',
  'release-body',
  'go-inventory',
])
export const RELEASE_SET_RECEIPT_FILENAMES = Object.freeze([
  'npm-proof.json', 'pypi-proof.json', 'rubygems-proof.json',
  'rust-proof.json', 'tag-proof.json', 'go-proof.json',
])
export const RELEASE_SET_RECEIPT_ARTIFACT_ROLES = Object.freeze({
  'npm-proof.json': 'npm-proof', 'pypi-proof.json': 'pypi-proof',
  'rubygems-proof.json': 'rubygems-proof', 'rust-proof.json': 'rust-proof',
  'tag-proof.json': 'tag-proof', 'go-proof.json': 'go-proof',
})
