/**
 * Typed error carrying a wire error code (see http-routes.js STATUS_BY_CODE).
 */
export class ProductsError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message)
    this.name = 'ProductsError'
    this.code = code
  }
}

const IMPORT_DIAGNOSTIC_CODES = new Set([
  'ABORT_ERR',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'channel-unavailable',
  'needs-omnimux',
  'omnimux-invalid-request',
  'omnimux-invalid-response',
  'omnimux-request-failed',
  'omnimux-unconfigured',
  'quota-exceeded',
])

const IMPORT_DIAGNOSTIC_NAMES = new Set([
  'AbortError',
  'TimeoutError',
  'TypeError',
  'RangeError',
  'LinkImportError',
  'OmnimuxError',
])

/** Diagnostic fields can originate upstream. Only emit recognized classifications.
 * @param {unknown} error
 */
export function importDiagnosticCode(error) {
  const fields = /** @type {{ code?: unknown, name?: unknown } | null} */ (error)
  const code = fields?.code
  if (typeof code === 'string' && IMPORT_DIAGNOSTIC_CODES.has(code)) return code
  const name = fields?.name
  return typeof name === 'string' && IMPORT_DIAGNOSTIC_NAMES.has(name) ? name : null
}
