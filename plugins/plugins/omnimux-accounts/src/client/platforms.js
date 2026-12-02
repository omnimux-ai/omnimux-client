/**
 * Platform registry for the Accounts app. Metadata and alias normalization come
 * directly from `dsh-ui-kit/social-platforms` (zero `--dsw-platform-*` debt).
 */
import { getPlatformMeta, normalizePlatformId } from 'dsh-ui-kit/social-platforms'

export const SUPPORTED_PLATFORMS = Object.freeze(['tiktok'])

export const COMING_PLATFORMS = Object.freeze(['instagram', 'youtube', 'x', 'facebook'])

export { normalizePlatformId }

/** @typedef {{ id: string, label?: string, color: string, tone: 'solid' | 'accent', coming: boolean }} PlatformInfo */

/**
 * Registry lookup with alias normalization (`twitter -> x`) and neutral fallback.
 * @param {unknown} platform
 * @returns {PlatformInfo}
 */
export function platformInfo(platform) {
  const id = normalizePlatformId(platform)
  const meta = getPlatformMeta(id || platform)
  return {
    ...meta,
    coming: COMING_PLATFORMS.includes(/** @type {any} */ (meta.id)),
  }
}
