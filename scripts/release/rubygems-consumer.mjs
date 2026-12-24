// Installing the public gem in an isolated Ruby, and checking that what it loads comes from that
// installation.

import { readFile, realpath } from 'node:fs/promises'
import { sep } from 'node:path'

import { ARCHIVE_SHA256, fail, isGemVersion, sha256Hex } from './checks.mjs'

const rubyRequireRunSuccess = (result, stage) => {
  if (!result || result.exitCode !== 0) fail(`rubygems-observe-${stage}-failed`)
  return result
}

export const rubyDeadlineRemaining = (now, deadline) => {
  const remaining = deadline - now()
  if (!(remaining > 0)) fail('rubygems-observe-deadline-exceeded')
  return Math.max(1, Math.ceil(remaining))
}

export const rubyCheckDeadline = (now, deadline) => {
  if (now() >= deadline) fail('rubygems-observe-deadline-exceeded')
}

export const rubyInvoke = async (run, command, arguments_, options, stage, deadlineControl) => {
  const boundedOptions = deadlineControl === undefined
    ? options
    : {
        ...options,
        timeout: Math.min(options.timeout ?? Number.POSITIVE_INFINITY, rubyDeadlineRemaining(deadlineControl.now, deadlineControl.deadline)),
        killSignal: 'SIGTERM',
      }
  let result
  try {
    result = await run(command, arguments_, boundedOptions)
  } catch {
    fail(`rubygems-observe-${stage}-failed`)
  }
  rubyRequireRunSuccess(result, stage)
  if (deadlineControl !== undefined) rubyCheckDeadline(deadlineControl.now, deadlineControl.deadline)
  return result
}

export const rubyChildEnvironment = ({ workDir, gemHome, gemCache, gemrc, bundleConfig }) => ({
  PATH: process.env.PATH ?? '',
  TMPDIR: workDir,
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  GEM_HOME: gemHome,
  GEM_PATH: gemHome,
  GEM_SPEC_CACHE: gemCache,
  GEMRC: gemrc,
  BUNDLE_USER_CONFIG: bundleConfig,
  BUNDLE_USER_CACHE: gemCache,
  BUNDLE_DISABLE_SHARED_GEMS: '1',
  BUNDLE_GEMFILE: '',
  BUNDLE_PATH: '',
  BUNDLE_WITH: '',
  BUNDLE_WITHOUT: '',
  RUBYOPT: '',
  RUBYLIB: '',
  RUBYGEMS_GEMDEPS: '',
})

export const rubyConsumerScript = String.raw`
require 'json'
require 'digest'

gem_home, expected_version, expected_runtime = ARGV
abort 'Ruby consumer arguments are incomplete' unless gem_home && expected_version && expected_runtime
root = File.realpath(gem_home)
under_root = lambda do |path|
  real = File.realpath(path)
  real == root || real.start_with?("#{root}#{File::SEPARATOR}")
end
canonical = lambda do |path, label|
  abort "#{label} origin is missing" unless path && File.file?(path)
  File.realpath(path)
rescue StandardError
  abort "#{label} origin is not readable"
end
canonical_root = lambda do |path, label|
  abort "#{label} root is missing" unless path && File.directory?(path)
  File.realpath(path)
rescue StandardError
  abort "#{label} root is not readable"
end
under = lambda do |path, allowed_root|
  path == allowed_root || path.start_with?("#{allowed_root}#{File::SEPARATOR}")
end
abort 'Ruby interpreter mismatch' unless RUBY_VERSION.start_with?("#{expected_runtime}.")
sdk = Gem::Specification.find_by_name('erpc-sdk', expected_version)
accepted = sdk.runtime_dependencies.to_h { |dependency| [dependency.name, dependency.requirement] }
base64 = Gem::Specification.find_by_name('base64', accepted.fetch('base64'))
keccak = Gem::Specification.find_by_name('digest-keccak', accepted.fetch('digest-keccak'))
sdk_root = canonical_root.call(sdk.full_gem_path, 'SDK')
base64_root = canonical_root.call(base64.full_gem_path, 'base64')
keccak_root = canonical_root.call(keccak.full_gem_path, 'digest-keccak')
keccak_extension_root = canonical_root.call(keccak.extension_dir, 'digest-keccak extension')
abort 'SDK was not loaded from fresh GEM_HOME' unless under_root.call(sdk_root)
abort 'base64 did not resolve from fresh GEM_HOME' unless under_root.call(base64_root)
abort 'digest-keccak did not resolve from fresh GEM_HOME' unless under_root.call(keccak_root)
abort 'digest-keccak extension did not resolve from fresh GEM_HOME' unless under_root.call(keccak_extension_root)
require 'erpc_sdk'
require 'base64'
require 'digest/keccak'
loaded = Gem.loaded_specs.fetch('erpc-sdk')
loaded_base64 = Gem.loaded_specs.fetch('base64')
loaded_keccak = Gem.loaded_specs.fetch('digest-keccak')
abort 'wrong SDK version' unless ERPC::VERSION == expected_version
abort 'loaded SDK version/origin is invalid' unless loaded.version.to_s == expected_version && under_root.call(File.realpath(loaded.full_gem_path))
abort 'loaded base64 version/origin is invalid' unless loaded_base64.version == base64.version && under_root.call(File.realpath(loaded_base64.full_gem_path))
abort 'loaded digest-keccak version/origin is invalid' unless loaded_keccak.version == keccak.version && under_root.call(File.realpath(loaded_keccak.full_gem_path))
sdk_features = $LOADED_FEATURES.grep(/(?:^|\/)erpc_sdk\.rb\z/).map { |path| canonical.call(path, 'SDK entrypoint') }
base64_features = $LOADED_FEATURES.grep(/(?:^|\/)base64\.rb\z/).map { |path| canonical.call(path, 'base64 entrypoint') }
keccak_features = $LOADED_FEATURES.grep(/(?:^|\/)digest\/keccak(?:\/[^\/]+)?\.(?:rb|bundle|so|dylib|dll)\z/).map { |path| canonical.call(path, 'digest-keccak entrypoint') }
keccak_native_features = keccak_features.select { |path| path.match?(/\.(?:bundle|so|dylib|dll)\z/) }
abort 'SDK entrypoint evidence is missing or ambiguous' unless sdk_features.length == 1 && sdk_features.all? { |path| under.call(path, sdk_root) }
abort 'base64 entrypoint evidence is missing or ambiguous' unless base64_features.length == 1 && base64_features.all? { |path| under.call(path, base64_root) }
abort 'digest-keccak entrypoint evidence is missing or ambiguous' unless keccak_features.length >= 1 && keccak_native_features.length == 1 && keccak_features.all? { |path| under.call(path, keccak_root) || under.call(path, keccak_extension_root) }
native_extension_files = Dir[File.join(keccak_extension_root, '**', 'keccak.{bundle,so,dylib,dll}')].map { |path| canonical.call(path, 'digest-keccak extension file') }.uniq
abort 'digest-keccak native extension evidence is missing' if native_extension_files.empty?
native_extension_digests = native_extension_files.map { |path| Digest::SHA256.file(path).hexdigest }
keccak_native_digests = keccak_native_features.map { |path| Digest::SHA256.file(path).hexdigest }
abort 'digest-keccak native entrypoint is not bound to the fresh extension' unless keccak_native_digests.all? { |digest| native_extension_digests.include?(digest) }
encoded = Base64.strict_encode64('erpc-recovery')
abort 'Base64 round trip failed' unless Base64.strict_decode64(encoded) == 'erpc-recovery'
keccak_answer = '6d7b9c3dc6053e342867a5d1cde60ad102664b6ee3805ec3649292d2ae8f4d1edd523f4b88e729500a990f9cf43b455543f59f8f5eb00035a69b1da9c1d48ae2'
abort 'Keccak smoke failed' unless Digest::Keccak.hexdigest('recovery') == keccak_answer
puts JSON.generate({
  ruby: RUBY_VERSION,
  sdk: sdk_root,
  sdkVersion: loaded.version.to_s,
  base64: base64_root,
  base64Version: loaded_base64.version.to_s,
  digestKeccak: keccak_root,
  digestKeccakVersion: loaded_keccak.version.to_s,
  roots: { sdk: sdk_root, base64: base64_root, digestKeccak: keccak_root, digestKeccakExtension: keccak_extension_root },
  entrypoints: { sdk: sdk_features, base64: base64_features, digestKeccak: keccak_features, digestKeccakNative: keccak_native_features },
  nativeExtensionFiles: native_extension_files.map { |path| { path: path, sha256: Digest::SHA256.file(path).hexdigest } },
})
`

const rubyPathWithin = async (path, root, label) => {
  if (typeof path !== 'string' || path.length === 0) fail(`${label} origin is missing`)
  let canonicalRoot
  let canonicalPath
  try {
    canonicalRoot = await realpath(root)
    canonicalPath = await realpath(path)
  } catch {
    fail(`${label} origin is not readable`)
  }
  if (canonicalPath !== canonicalRoot && !canonicalPath.startsWith(`${canonicalRoot}${sep}`)) fail(`${label} origin escaped isolated GEM_HOME`)
  return canonicalPath
}

const rubyPathWithinAny = async (path, roots, label) => {
  if (typeof path !== 'string' || path.length === 0) fail(`${label} origin is missing`)
  let canonicalPath
  try { canonicalPath = await realpath(path) } catch { fail(`${label} origin is not readable`) }
  if (!roots.some(root => canonicalPath === root || canonicalPath.startsWith(`${root}${sep}`))) fail(`${label} origin escaped its package root`)
  return canonicalPath
}

export const rubyConsumerProof = async (result, runtime, version, gemHome) => {
  rubyRequireRunSuccess(result, `${runtime}-consumer`)
  let proof
  try { proof = JSON.parse(String(result.stdout).trim()) } catch { fail(`rubygems-observe-${runtime}-consumer-json-invalid`) }
  if (typeof proof?.ruby !== 'string' || !proof.ruby.startsWith(`${runtime}.`)) fail(`rubygems-observe-${runtime}-interpreter-mismatch`)
  if (proof.sdkVersion !== version || !isGemVersion(proof.base64Version) || !isGemVersion(proof.digestKeccakVersion)) fail(`rubygems-observe-${runtime}-dependency-version-mismatch`)
  const roots = {
    sdk: await rubyPathWithin(proof.roots?.sdk, gemHome, `${runtime} SDK root`),
    base64: await rubyPathWithin(proof.roots?.base64, gemHome, `${runtime} base64 root`),
    digestKeccak: await rubyPathWithin(proof.roots?.digestKeccak, gemHome, `${runtime} digest-keccak root`),
    digestKeccakExtension: await rubyPathWithin(proof.roots?.digestKeccakExtension, gemHome, `${runtime} digest-keccak extension root`),
  }
  const origins = {
    sdk: await rubyPathWithin(proof.sdk, roots.sdk, `${runtime} SDK`),
    base64: await rubyPathWithin(proof.base64, roots.base64, `${runtime} base64`),
    digestKeccak: await rubyPathWithin(proof.digestKeccak, roots.digestKeccak, `${runtime} digest-keccak`),
  }
  const entrypoints = {
    sdk: await Promise.all((Array.isArray(proof.entrypoints?.sdk) ? proof.entrypoints.sdk : []).map(path => rubyPathWithin(path, roots.sdk, `${runtime} SDK entrypoint`))),
    base64: await Promise.all((Array.isArray(proof.entrypoints?.base64) ? proof.entrypoints.base64 : []).map(path => rubyPathWithin(path, roots.base64, `${runtime} base64 entrypoint`))),
    digestKeccak: await Promise.all((Array.isArray(proof.entrypoints?.digestKeccak) ? proof.entrypoints.digestKeccak : []).map(path => rubyPathWithinAny(path, [roots.digestKeccak, roots.digestKeccakExtension], `${runtime} digest-keccak entrypoint`))),
    digestKeccakNative: await Promise.all((Array.isArray(proof.entrypoints?.digestKeccakNative) ? proof.entrypoints.digestKeccakNative : []).map(path => rubyPathWithinAny(path, [roots.digestKeccak, roots.digestKeccakExtension], `${runtime} digest-keccak native entrypoint`))),
  }
  if (entrypoints.sdk.length !== 1 || entrypoints.base64.length !== 1 || entrypoints.digestKeccak.length === 0 || entrypoints.digestKeccakNative.length !== 1) fail(`rubygems-observe-${runtime}-entrypoint-evidence-incomplete`)
  const nativeExtensionFiles = Array.isArray(proof.nativeExtensionFiles) ? await Promise.all(proof.nativeExtensionFiles.map(async item => ({ path: await rubyPathWithin(item?.path, roots.digestKeccakExtension, `${runtime} digest-keccak extension file`), sha256: item?.sha256 }))) : []
  if (nativeExtensionFiles.length === 0 || nativeExtensionFiles.some(item => typeof item.sha256 !== 'string' || !ARCHIVE_SHA256.test(item.sha256))) fail(`rubygems-observe-${runtime}-native-extension-evidence-incomplete`)
  const nativeExtensionDigests = new Set(nativeExtensionFiles.map(item => item.sha256))
  for (const path of entrypoints.digestKeccakNative) {
    if (!nativeExtensionDigests.has(sha256Hex(await readFile(path)))) fail(`rubygems-observe-${runtime}-native-extension-binding-failed`)
  }
  return {
    exitCode: result.exitCode,
    ruby: proof.ruby,
    sdk: origins.sdk,
    sdkVersion: proof.sdkVersion,
    base64: origins.base64,
    base64Version: proof.base64Version,
    digestKeccak: origins.digestKeccak,
    digestKeccakVersion: proof.digestKeccakVersion,
    roots,
    entrypoints,
    nativeExtensionFiles,
  }
}
