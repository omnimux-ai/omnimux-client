/** Minimal prompt-privacy guard: refuse obvious API tokens without falsely matching task/model names. */
export const SECRET_PATTERN = /(?:^|[^A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9]{8,}|access_token/

/** Narrower guard for image/SVG data-URI responses that may legitimately contain `sk-` in base64 bytes. */
export const AVATAR_SECRET_PATTERN = /"access_token"\s*:/

/**
 * Return true if serialized text matches the secret pattern.
 *
 * @param {string} text
 * @param {RegExp} [pattern]
 * @returns {boolean}
 */
export function hasSecretLeak(text, pattern = SECRET_PATTERN) {
  return pattern.test(text)
}
