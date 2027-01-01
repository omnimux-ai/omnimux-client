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

// Credential forms recognized across product storage and response boundaries.
export const SECRET_PATTERN =
  /\baccess_token\b|\bBearer\s+[A-Za-z0-9._-]{16,}|(?:^|[^A-Za-z0-9_-])sk-(?:(?:ant-api\d+|or-v\d+|proj|live|test|svcacct|admin)-[A-Za-z0-9_-]{16,}|[A-Za-z0-9_]{16,})/

const IMPORT_DIAGNOSTIC_CODES = new Set([
  'ABORT_ERR',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'channel-unavailable',
  'needs-omnimux',
  'non-public-ip',
  'official-credential-required',
  'omnimux-invalid-request',
  'omnimux-invalid-response',
  'omnimux-request-failed',
  'omnimux-unconfigured',
  'proxy-connect-failed',
  'proxy-fake-ip-blocked',
  'quota-exceeded',
  'tls-cert-invalid',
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
