// A refusal that the caller can do something about.

import { BridgeError, type BridgeErrorCode, type BridgeErrorReason } from '../bridge/errors'

/** Says why. The step that catches it adds its own code. */
export class Refusal extends Error {
  constructor(readonly reason: BridgeErrorReason) {
    super(reason)
  }
}

/** The error that ends a step: a bridge error as it is, or the code of the step. */
export const stepError = (error: unknown, code: BridgeErrorCode): BridgeError => {
  if (error instanceof BridgeError) return error
  return new BridgeError(code, undefined, error instanceof Refusal ? error.reason : undefined)
}
