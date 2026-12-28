import { BotError } from '../state.js'

/** Sentinel returned by a route group when no route matched the request. */
export const NOT_HANDLED = Symbol('omnimux-bots.http.not-handled')

/** Decode a single URL path segment or fail with a structured invalid error. */
export function decodePathParam(raw) {
  try {
    return decodeURIComponent(raw)
  } catch (cause) {
    throw new BotError('invalid', 'Malformed URL path parameter.', { cause })
  }
}
