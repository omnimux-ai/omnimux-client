export class InfluencerError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message)
    this.name = 'InfluencerError'
    this.code = code
    this.status = status
    if (details !== undefined) this.details = details
  }
}

const CODE_STATUS = Object.freeze({
  'not-local': 403,
  'auth-required': 401,
  'needs-omnimux': 401,
  'quota-exceeded': 402,
  'insufficient-quota': 402,
  'invalid-json': 400,
  'invalid-input': 400,
  'conflict-rules': 400,
  'confirm-required': 400,
  'name-conflict': 409,
  'picker-invalid-kind': 400,
  'picker-unsupported': 501,
  'picker-failed': 502,
  'not-found': 404,
  'ssrf-blocked': 400,
  'invalid-media': 400,
  'payload-too-large': 413,
  'unsupported-media-type': 415,
  'model-delisted': 409,
  'prompt-gate-failed': 422,
  'empty-planned-prompt': 422,
  'cancelled': 499,
  'hub-unavailable': 503,
})

export function httpStatusForError(err) {
  if (err instanceof InfluencerError && Number.isInteger(err.status)) return err.status
  if (err && typeof err.code === 'string' && CODE_STATUS[err.code]) return CODE_STATUS[err.code]
  return 500
}
