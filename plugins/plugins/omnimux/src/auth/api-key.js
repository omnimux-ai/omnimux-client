/**
 * Canonical resolver for explicit OmniMux official gateway API keys
 * (`OMNIMUX_API_KEY` / `OMNIMUX_TOKEN`) via environment or credential service.
 */
export const OFFICIAL_API_KEY_REFS = Object.freeze(['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN'])

/**
 * Resolve an explicit official gateway API key in priority order:
 * 1. `env.OMNIMUX_API_KEY`, then `env.OMNIMUX_TOKEN`
 * 2. `credentials.resolve('OMNIMUX_API_KEY')`, then `'OMNIMUX_TOKEN'`
 *
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   credentials?: { resolve?: (ref: string) => Promise<{ value?: unknown } | undefined> },
 *   accept?: (value: string) => boolean,
 *   onCredentialError?: (ref: string, error: unknown) => void,
 * }} [options]
 * @returns {Promise<string | undefined>}
 */
export async function resolveExplicitOfficialApiKey(options = {}) {
  const env = options.env !== undefined ? options.env : process.env
  const accept = typeof options.accept === 'function' ? options.accept : null
  const usable = (raw) => {
    if (typeof raw !== 'string') return ''
    const trimmed = raw.trim()
    if (!trimmed) return ''
    if (accept && !accept(trimmed)) return ''
    return trimmed
  }

  for (const ref of OFFICIAL_API_KEY_REFS) {
    const candidate = usable(env?.[ref])
    if (candidate) return candidate
  }

  const service = options.credentials
  if (typeof service?.resolve !== 'function') return undefined

  for (const ref of OFFICIAL_API_KEY_REFS) {
    try {
      const hit = await service.resolve(ref)
      const candidate = usable(hit?.value)
      if (candidate) return candidate
    } catch (error) {
      if (typeof options.onCredentialError === 'function') {
        options.onCredentialError(ref, error)
      }
    }
  }
  return undefined
}
