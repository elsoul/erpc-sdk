export interface ControlledSignal {
  readonly cleanup: () => void
  readonly signal: AbortSignal
  readonly timedOut: () => boolean
}

/**
 * A signal for one request: it aborts after `timeoutMs`, or when the caller's own
 * signal does. `cleanup` must run once the request is over.
 */
export const controlledSignal = (
  timeoutMs: number,
  external?: AbortSignal,
): ControlledSignal => {
  const controller = new AbortController()
  let didTimeOut = false
  const timeout = setTimeout(() => {
    didTimeOut = true
    controller.abort()
  }, timeoutMs)
  const abort = () => controller.abort()
  if (external?.aborted) controller.abort()
  else external?.addEventListener('abort', abort, { once: true })

  return {
    signal: controller.signal,
    timedOut: () => didTimeOut,
    cleanup: () => {
      clearTimeout(timeout)
      external?.removeEventListener('abort', abort)
    },
  }
}
