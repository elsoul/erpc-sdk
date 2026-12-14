/** The stage of a send an error belongs to. */
export type SwqosStage = 'config' | 'check' | 'connect' | 'send' | 'confirm'

export type SwqosConfigErrorKind =
  | 'identity_env_missing'
  | 'identity_format'
  | 'identity_mismatch'
  | 'identity_file'
  | 'missing_identity'
  | 'no_regions'
  | 'duplicate_region'
  | 'invalid_nearest'
  | 'invalid_address'
  | 'invalid_option'
  | 'transport'
  | 'unsupported_platform'
  | 'unknown'

export type SwqosCheckErrorKind =
  | 'truncated'
  | 'trailing_bytes'
  | 'too_large'
  | 'signature_count_mismatch'
  | 'empty_signature'
  | 'unsupported_format'
  | 'malformed'
  | 'unknown'

export type SwqosConnectErrorKind =
  | 'not_allowlisted'
  | 'rejected'
  | 'alpn_mismatch'
  | 'timeout'
  | 'unreachable'
  | 'connect_budget_exhausted'
  | 'server_authentication_failed'
  | 'reopen_cancelled'
  | 'unknown'

export type SwqosSendErrorKind = 'connection_lost' | 'stream_stopped' | 'timeout' | 'unknown'

/**
 * What the Rust client returns for a failure, as the addon hands it over. The
 * sentences are the Rust client's own.
 */
export interface SwqosFailure {
  readonly stage: string
  readonly kind: string
  readonly message: string
  readonly nextStep: string
  readonly region?: string | null | undefined
  readonly identity?: string | null | undefined
  readonly reason?: string | null | undefined
  readonly code?: bigint | null | undefined
  readonly detail?: string | null | undefined
  readonly retryAfterMs?: number | null | undefined
  readonly afterMs?: number | null | undefined
  readonly handedOff?: boolean | null | undefined
}

/** Any SWQoS error. `message` ends with the next step, as the Rust client's does. */
export class SwqosError extends Error {
  readonly stage: string
  readonly kind: string
  /** One sentence on what to do next. */
  readonly nextStep: string

  constructor(failure: Pick<SwqosFailure, 'stage' | 'kind' | 'message' | 'nextStep'>) {
    super(failure.message)
    this.name = new.target.name
    this.stage = failure.stage
    this.kind = failure.kind
    this.nextStep = failure.nextStep
  }
}

/** The options or identity are invalid, or the addon cannot be loaded. */
export class SwqosConfigError extends SwqosError {
  declare readonly stage: 'config'
  declare readonly kind: SwqosConfigErrorKind
  readonly region: string | undefined
  readonly detail: string | undefined

  constructor(failure: SwqosFailure) {
    super(failure)
    this.region = failure.region ?? undefined
    this.detail = failure.detail ?? undefined
  }
}

/** The transaction failed the pre-send check; nothing was sent. */
export class SwqosCheckError extends SwqosError {
  declare readonly stage: 'check'
  declare readonly kind: SwqosCheckErrorKind
}

/** No connection could be established or kept. */
export class SwqosConnectError extends SwqosError {
  declare readonly stage: 'connect'
  declare readonly kind: SwqosConnectErrorKind
  readonly region: string | undefined
  /** The identity (public key) an entry refused, for `not_allowlisted`. */
  readonly identity: string | undefined
  /** The entry's text, escaped and cut by the Rust client. */
  readonly reason: string | undefined
  /** The QUIC close code, for `rejected`. */
  readonly code: bigint | undefined
  readonly detail: string | undefined
  readonly afterMs: number | undefined
  /** For `connect_budget_exhausted`: milliseconds until a connection is free. */
  readonly retryAfterMs: number | undefined

  constructor(failure: SwqosFailure) {
    super(failure)
    this.region = failure.region ?? undefined
    this.identity = failure.identity ?? undefined
    this.reason = failure.reason ?? undefined
    this.code = failure.code ?? undefined
    this.detail = failure.detail ?? undefined
    this.afterMs = failure.afterMs ?? undefined
    this.retryAfterMs = failure.retryAfterMs ?? undefined
  }
}

/** The transaction could not be handed to QUIC, or the peer refused it. */
export class SwqosSendError extends SwqosError {
  declare readonly stage: 'send'
  declare readonly kind: SwqosSendErrorKind
  readonly region: string | undefined
  /** For `connection_lost`: whether every byte was handed to QUIC first. */
  readonly handedOff: boolean | undefined
  /** The stream stop code, for `stream_stopped`. */
  readonly code: bigint | undefined
  readonly detail: string | undefined
  readonly afterMs: number | undefined

  constructor(failure: SwqosFailure) {
    super(failure)
    this.region = failure.region ?? undefined
    this.handedOff = failure.handedOff ?? undefined
    this.code = failure.code ?? undefined
    this.detail = failure.detail ?? undefined
    this.afterMs = failure.afterMs ?? undefined
  }
}

/**
 * The Rust names the Rust client's configuration sentences use, each with the
 * TypeScript spelling of the same thing. Only these exact texts are replaced;
 * any other sentence passes through unchanged.
 */
const TYPESCRIPT_NAMES: readonly (readonly [string, string])[] = [
  [
    'Call `identity(...)`, `identity_from_file(...)`, or `identity_from_env(...)` before `connect`.',
    'Pass `identity:` (for example `SwqosIdentity.fromFile(...)` or `SwqosIdentity.fromEnv(...)`) to `Swqos.connect`.',
  ],
  [
    'Name regions with `regions([...])` or let the SDK pick with `nearest(n)`.',
    'Name regions with `regions: [...]` or let the SDK pick with `nearest: n`.',
  ],
  [
    'Pass the entry address with `endpoint(region, address)`.',
    'Pass the entry address as `endpoints: { <region>: "IP:port" }`.',
  ],
  ['passed to `identity_from_env`', 'passed to `SwqosIdentity.fromEnv`'],
  ['passed to from_env', 'passed to `SwqosIdentity.fromEnv`'],
  ['passed to from_file', 'passed to `SwqosIdentity.fromFile`'],
  ['pass the identity with `identity(...)`', 'pass the identity as `identity:` to `Swqos.connect`'],
]

function inTypeScriptNames(text: string): string {
  let out = text
  for (const [rust, typescript] of TYPESCRIPT_NAMES) out = out.split(rust).join(typescript)
  return out.replace(/\bnearest\((\d+)\) needs\b/g, 'nearest: $1 needs')
}

/** The error class of the failure's stage. */
export function errorFromFailure(failure: SwqosFailure): SwqosError {
  switch (failure.stage) {
    case 'config':
      return new SwqosConfigError({
        ...failure,
        message: inTypeScriptNames(failure.message),
        nextStep: inTypeScriptNames(failure.nextStep),
      })
    case 'check':
      return new SwqosCheckError(failure)
    case 'connect':
      return new SwqosConnectError(failure)
    case 'send':
      return new SwqosSendError(failure)
    default:
      return new SwqosError(failure)
  }
}
