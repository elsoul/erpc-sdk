const SHOWN_METHODS = 3

/**
 * A call without `send` returns a request, and nothing went out yet. When Node.js prints the
 * request, this says so. It names the methods, and shows none of their parameters.
 */
export const printAsUnsent = (request: object, name: string, calls: readonly unknown[]): void => {
  // Not a method of the class: esbuild keeps an unused class that has a computed name in it.
  Object.defineProperty(request, Symbol.for('nodejs.util.inspect.custom'), {
    value: () => {
      const methods = Array.from(calls ?? [], (call) => (call as { method?: unknown } | null)?.method)
      const names = [...new Set(methods)].filter((method) => typeof method === 'string').map((method) => `'${method}'`)
      if (names.length > SHOWN_METHODS) names.splice(SHOWN_METHODS, names.length, '...')
      return `<${name}: await .send() to send ${names.join(', ') || 'it'}>`
    },
  })
}
