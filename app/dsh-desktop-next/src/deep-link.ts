/**
 * Strict custom URL scheme parsing and process-shared release-channel accessor
 * for Desktop deep-link activation (`omnimux://` for stable, `omnimux-dev://` for dev).
 *
 * Deep links are untrusted external inputs: they may only activate/focus the Desktop
 * window and never auto-approve pairing, carry tokens, or trigger navigation.
 */

export interface DesktopDeepLink {
  readonly scheme: string
  readonly action: 'pair' | 'open'
  readonly requestId?: string
}

export const DESKTOP_DEEP_LINK_REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u

const ASCII_CONTROL_RE = /[\u0000-\u001f\u007f]/u
const RELEASE_CHANNEL_SYMBOL = Symbol.for('dsh-desktop-next.releaseChannel')

type GlobalWithChannel = typeof globalThis & {
  [RELEASE_CHANNEL_SYMBOL]?: 'stable' | 'development'
}

/** Record the active Host release channel so `extensions.ts` advertises the isolated protocol scheme. */
export function configureNextReleaseChannel(channel: 'stable' | 'development' | undefined): void {
  const target = globalThis as GlobalWithChannel
  target[RELEASE_CHANNEL_SYMBOL] = channel === 'development' ? 'development' : 'stable'
}

/** Read the active Host release channel, defaulting to `'stable'`. */
export function nextReleaseChannel(): 'stable' | 'development' {
  const target = globalThis as GlobalWithChannel
  return target[RELEASE_CHANNEL_SYMBOL] === 'development' ? 'development' : 'stable'
}

/**
 * Parse and strictly validate one incoming deep link against the running channel scheme.
 * @returns a normalized activation signal, or `null` when rejected.
 */
export function parseDesktopDeepLink(rawUrl: string, expectedScheme: string): DesktopDeepLink | null {
  if (typeof rawUrl !== 'string' || typeof expectedScheme !== 'string') return null
  if (rawUrl === '' || ASCII_CONTROL_RE.test(rawUrl)) return null
  const normalizedScheme = expectedScheme.trim().toLowerCase()
  if (normalizedScheme === '') return null

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.username !== '' || parsed.password !== '') return null
  if (parsed.protocol !== `${normalizedScheme}:`) return null
  if (parsed.pathname !== '' && parsed.pathname !== '/') return null

  const action = parsed.hostname.toLowerCase()
  if (action !== 'pair' && action !== 'open') return null

  if (action === 'open') {
    return { scheme: normalizedScheme, action: 'open' }
  }

  const requestId = parsed.searchParams.get('request')
  if (requestId === null) {
    return { scheme: normalizedScheme, action: 'pair' }
  }
  if (!DESKTOP_DEEP_LINK_REQUEST_ID_RE.test(requestId)) return null
  return { scheme: normalizedScheme, action: 'pair', requestId }
}

/** Extract the first valid deep link from process argv (Windows/Linux cold and warm starts). */
export function extractDeepLinkFromArgv(argv: readonly string[], expectedScheme: string): DesktopDeepLink | null {
  for (let index = 1; index < argv.length; index += 1) {
    const candidate = argv[index]
    if (typeof candidate !== 'string' || candidate.startsWith('-')) continue
    const parsed = parseDesktopDeepLink(candidate, expectedScheme)
    if (parsed !== null) return parsed
  }
  return null
}

/** Construct a canonical deep-link URL for the given channel and activation action. */
export function buildDesktopDeepLink(
  scheme: 'omnimux' | 'omnimux-dev',
  action: 'pair' | 'open',
  requestId?: string,
): string {
  if (action === 'open') return `${scheme}://open`
  if (requestId === undefined) return `${scheme}://pair`
  if (!DESKTOP_DEEP_LINK_REQUEST_ID_RE.test(requestId)) {
    throw new Error('Invalid pairing requestId for desktop deep link')
  }
  return `${scheme}://pair?request=${encodeURIComponent(requestId)}`
}
