import { homedir } from 'node:os'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { unwrapLocalFileAtRef } from '../workbench/virtual-ref-parser.js'
import { unwrapLocalAssetUrl } from './source-loader.js'

const REF_PREFIX_RE = /^(?:@|asset:|rival:|\/omnimux-workflow\/|\/omnimux\/api\/media\/file\?|\/omnimux\/assets\/library\/preview)/i

/**
 * Resolve a Hub media/audio/text tool input through `mediaResolver.resolveReference`
 * when it uses a virtual reference, internal URL, or `@/abs/path` wrapper.
 * Unmanaged `@/abs/path` inputs unwrap to the raw local path so callers keep
 * their existing local-file validation; unknown `@...` refs fail explicitly.
 *
 * @param {unknown} rawInput
 * @param {{ mediaResolver?: { resolveReference?: Function }, sessionId?: string, signal?: AbortSignal }} [deps]
 */
export async function resolveHubMediaInput(rawInput, deps = {}) {
  if (typeof rawInput !== 'string') return rawInput
  const unwrapped = unwrapLocalAssetUrl(rawInput)
  const trimmed = typeof unwrapped === 'string' ? unwrapped.trim() : ''
  if (!trimmed || !REF_PREFIX_RE.test(trimmed)) return unwrapped

  const resolver = deps.mediaResolver
  if (resolver && typeof resolver.resolveReference === 'function') {
    const res = await resolver.resolveReference(trimmed, { sessionId: deps.sessionId }, deps.signal)
    if (res?.ok && typeof res.path === 'string' && res.path) {
      return res.path
    }
    if (res?.reason === 'not-managed' && typeof res.unwrappedPath === 'string' && res.unwrappedPath) {
      return res.unwrappedPath
    }
    throw new OmnimuxError('omnimux-invalid-request', res?.message || `Failed to resolve media reference: ${trimmed}`)
  }

  const localPath = unwrapLocalFileAtRef(trimmed, { homeDir: homedir() })
  if (localPath !== null) return localPath
  if (trimmed.startsWith('@') || trimmed.startsWith('asset:') || trimmed.startsWith('rival:')) {
    throw new OmnimuxError('omnimux-invalid-request', `media reference requires mediaResolver: ${trimmed}`)
  }
  return trimmed
}

/**
 * Resolve top-level media fields and `references[]` / `audioTrack` inside a Hub request object.
 *
 * @param {Record<string, any>} input
 * @param {{ mediaResolver?: { resolveReference?: Function }, sessionId?: string, signal?: AbortSignal }} [deps]
 */
export async function resolveHubMediaFields(input, deps = {}) {
  if (!input || typeof input !== 'object') return input
  const next = { ...input }
  for (const key of ['image', 'image_tail', 'video', 'audio', 'document', 'fileUrl']) {
    if (typeof next[key] === 'string' && next[key].trim()) {
      next[key] = await resolveHubMediaInput(next[key], deps)
    }
  }
  if (next.audioTrack && typeof next.audioTrack === 'object' && typeof next.audioTrack.pathOrUrl === 'string' && next.audioTrack.pathOrUrl.trim()) {
    next.audioTrack = {
      ...next.audioTrack,
      pathOrUrl: await resolveHubMediaInput(next.audioTrack.pathOrUrl, deps),
    }
  }
  if (Array.isArray(next.references)) {
    const resolvedRefs = []
    for (const row of next.references) {
      if (row && typeof row === 'object' && typeof row.pathOrUrl === 'string' && row.pathOrUrl.trim()) {
        resolvedRefs.push({
          ...row,
          pathOrUrl: await resolveHubMediaInput(row.pathOrUrl, deps),
        })
      } else {
        resolvedRefs.push(row)
      }
    }
    next.references = resolvedRefs
  }
  return next
}
