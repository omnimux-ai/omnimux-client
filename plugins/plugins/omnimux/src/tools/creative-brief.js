import { randomUUID } from 'node:crypto'

export const CREATIVE_BRIEF_TOOL_NAME = 'omnimux_ask_creative_brief'
export const CREATIVE_BRIEF_REQUESTED_EVENT = 'omnimux:creative-brief-requested'
export const CREATIVE_BRIEF_RESOLVED_EVENT = 'omnimux:creative-brief-resolved'
export const MAX_OPTIONS = 8
export const MAX_CUSTOM_LENGTH = 2000
export const MAX_ATTACHMENTS = 12
export const MAX_LABEL_LENGTH = 120
export const MAX_DESCRIPTION_LENGTH = 400
export const MAX_TAG_LENGTH = 40

const MANAGED_PREVIEW_PREFIXES = Object.freeze([
  '/omnimux/',
  '/omnimux-assets/',
  '/omnimux-products/',
  '/omnimux-inspiration/',
  '/omnimux-viewer/',
  '/omnimux-workflow/',
  '/omnimux-clip/',
])
const FORBIDDEN_PREVIEW_SCHEME_RE = /^(?:file|javascript|vbscript|blob|data):/iu
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/u
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u
const VALID_ATTACHMENT_KINDS = new Set(['product', 'asset', 'local-file'])

export const CREATIVE_BRIEF_TOOL_SCHEMA = {
  type: 'object',
  properties: {
    question: { type: 'string', description: 'Short creative decision question' },
    subtitle: { type: 'string', description: 'Optional context line' },
    multiSelect: { type: 'boolean', description: 'Allow selecting multiple options' },
    allowMaterialPick: { type: 'boolean', description: 'Allow attaching product, asset, or local files' },
    allowCustom: { type: 'boolean', description: 'Allow free-text note' },
    customPlaceholder: { type: 'string', description: 'Placeholder for note input' },
    options: {
      type: 'array',
      description: '1 to 8 visual creative options',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Option ID' },
          label: { type: 'string', description: 'Option title' },
          description: { type: 'string', description: 'Short style detail' },
          tag: { type: 'string', description: 'Optional short tag' },
          previewUrl: { type: 'string', description: 'Managed route or https preview URL' },
          previewAssetId: { type: 'string', description: 'Managed @asset, @product, or @inspiration ref' },
        },
        required: ['id', 'label'],
        additionalProperties: false,
      },
    },
  },
  required: ['question', 'options'],
  additionalProperties: false,
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, maxLen)
}

function hasUnsafePathTraversal(raw) {
  if (raw.includes('\\')) return true
  if (raw.split('/').some((seg) => seg === '..')) return true
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return true
  }
  if (decoded.includes('\\')) return true
  return decoded.split('/').some((seg) => seg === '..')
}

function isManagedPrefixPath(pathname) {
  return MANAGED_PREVIEW_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

/**
 * Validate preview URLs strictly: accept only managed OmniMux HTTP routes or https URLs.
 * Rejects file:, javascript:, data:, blob:, protocol-relative //, drive paths, ~/, and host paths.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function sanitizePreviewUrl(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return null
  if (CONTROL_CHAR_RE.test(trimmed)) return null
  if (FORBIDDEN_PREVIEW_SCHEME_RE.test(trimmed)) return null
  if (WINDOWS_DRIVE_RE.test(trimmed) || trimmed.startsWith('~/') || trimmed.startsWith('//')) return null

  if (trimmed.startsWith('/')) {
    if (!isManagedPrefixPath(trimmed) || hasUnsafePathTraversal(trimmed)) return null
    try {
      const parsed = new URL(trimmed, 'http://127.0.0.1')
      if (parsed.origin !== 'http://127.0.0.1') return null
      if (!isManagedPrefixPath(parsed.pathname) || hasUnsafePathTraversal(parsed.pathname)) return null
      return `${parsed.pathname}${parsed.search}`
    } catch {
      return null
    }
  }

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
    return parsed.toString()
  } catch {
    return null
  }
}

function managedUrlFromHandle(handle) {
  if (!isPlainObject(handle) || handle.v !== 1) return null
  if (handle.scope === 'library-file' && handle.libraryAssetId && handle.fileId) {
    return `/omnimux-assets/api/assets/${encodeURIComponent(handle.libraryAssetId)}/files/${encodeURIComponent(handle.fileId)}`
  }
  if (handle.scope === 'product-media' && handle.productId && handle.mediaId) {
    return `/omnimux-products/api/products/${encodeURIComponent(handle.productId)}/media/${encodeURIComponent(handle.mediaId)}`
  }
  if (handle.scope === 'hub-generation' && handle.rel) {
    return `/omnimux/api/media/file?name=${encodeURIComponent(handle.rel)}`
  }
  if (handle.scope === 'inspiration-media' && handle.inspirationId) {
    const key = handle.mediaKey || 'video'
    return `/omnimux-inspiration/api/items/${encodeURIComponent(handle.inspirationId)}/media/${encodeURIComponent(key)}`
  }
  return null
}

function isRawHostPathOrUnsafeRef(ref) {
  if (FORBIDDEN_PREVIEW_SCHEME_RE.test(ref)) return true
  if (WINDOWS_DRIVE_RE.test(ref) || ref.startsWith('~/') || ref.startsWith('/')) return true
  if (ref.startsWith('@/')) return true
  if (ref.includes('\\')) return true
  return false
}

/**
 * Resolve a managed asset reference into a safe HTTP preview URL without exposing local OS paths.
 * @param {unknown} previewAssetId
 * @param {{ resolveReference?: Function } | null | undefined} mediaResolver
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<{ url: string | null, status: 'ready' | 'unavailable' | 'rejected' }>}
 */
export async function resolveManagedPreviewAsset(previewAssetId, mediaResolver, signal) {
  if (typeof previewAssetId !== 'string') return { url: null, status: 'rejected' }
  const ref = previewAssetId.trim()
  if (!ref || ref.length > 512 || CONTROL_CHAR_RE.test(ref)) {
    return { url: null, status: 'rejected' }
  }
  if (isRawHostPathOrUnsafeRef(ref)) {
    return { url: null, status: 'rejected' }
  }
  if (typeof mediaResolver?.resolveReference !== 'function') {
    return { url: null, status: 'unavailable' }
  }
  try {
    const res = await mediaResolver.resolveReference(ref, {}, signal)
    if (!res?.ok || !res.handle) {
      return { url: null, status: 'unavailable' }
    }
    const url = managedUrlFromHandle(res.handle)
    if (!url) return { url: null, status: 'unavailable' }
    const safe = sanitizePreviewUrl(url)
    return safe ? { url: safe, status: 'ready' } : { url: null, status: 'unavailable' }
  } catch {
    return { url: null, status: 'unavailable' }
  }
}

function normalizeAttachments(rawList) {
  if (!Array.isArray(rawList)) return []
  const out = []
  for (const item of rawList) {
    if (out.length >= MAX_ATTACHMENTS) break
    if (!isPlainObject(item)) continue
    const kind = typeof item.kind === 'string' ? item.kind.trim() : ''
    if (!VALID_ATTACHMENT_KINDS.has(kind)) continue
    const id = cleanText(item.id, 160)
    const name = cleanText(item.name, 200)
    if (!id || !name) continue

    const entry = { kind, id, name }
    const category = cleanText(item.category, 60)
    if (category) entry.category = category
    const refToken = cleanText(item.refToken, 240)
    if (refToken && !isRawHostPathOrUnsafeRef(refToken)) {
      entry.refToken = refToken
    }
    const mimeType = cleanText(item.mimeType, 100)
    if (mimeType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/iu.test(mimeType)) {
      entry.mimeType = mimeType.toLowerCase()
    }
    if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0) {
      entry.size = Math.round(item.size)
    }
    if (item.previewUrl !== undefined && item.previewUrl !== null && item.previewUrl !== '') {
      const safePreview = sanitizePreviewUrl(item.previewUrl)
      if (safePreview) entry.previewUrl = safePreview
    }
    out.push(entry)
  }
  return out
}

function toPublicRequest(entry) {
  const { request } = entry
  return {
    id: entry.id,
    sessionId: request.sessionId,
    question: request.question,
    subtitle: request.subtitle,
    multiSelect: request.multiSelect,
    allowMaterialPick: request.allowMaterialPick,
    allowCustom: request.allowCustom,
    customPlaceholder: request.customPlaceholder,
    options: request.options,
    createdAt: entry.createdAt,
  }
}

/**
 * Coordinates interactive creative brief requests over HubEventBus with
 * single-use request tokens and deterministic abort/session disposal cleanup.
 * @param {{
 *   hubEvents?: { emit?: Function, subscriberCount?: () => number },
 *   logger?: { warn?: Function },
 * }} [options]
 */
export function createCreativeBriefCoordinator(options = {}) {
  const hubEvents = options.hubEvents ?? null
  const logger = options.logger ?? null
  /** @type {Map<string, { id: string, request: object, createdAt: string, resolve: Function, cleanupAbort: () => void }>} */
  const pending = new Map()

  function emit(type, payload) {
    if (typeof hubEvents?.emit !== 'function') return
    try {
      hubEvents.emit({ type, payload })
    } catch (error) {
      logger?.warn?.('omnimux: creative brief emit failed', {
        type,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  function canPrompt(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return false
    if (typeof hubEvents?.emit !== 'function') return false
    if (typeof hubEvents?.subscriberCount === 'function') {
      return hubEvents.subscriberCount() > 0
    }
    return false
  }

  function settleEntry(entry, result) {
    if (!pending.has(entry.id)) return false
    pending.delete(entry.id)
    entry.cleanupAbort()
    emit(CREATIVE_BRIEF_RESOLVED_EVENT, {
      id: entry.id,
      sessionId: entry.request.sessionId,
      status: result.status,
    })
    entry.resolve(result)
    return true
  }

  function cancelledResult() {
    return {
      status: 'cancelled',
      selected: [],
      selectedLabels: [],
      custom: '',
      attachments: [],
    }
  }

  async function requestBrief(rawRequest, { signal } = {}) {
    if (signal?.aborted) return cancelledResult()

    const sessionId = cleanText(rawRequest?.sessionId, 200)
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    const request = {
      sessionId,
      question: cleanText(rawRequest?.question, 240),
      subtitle: cleanText(rawRequest?.subtitle, 300),
      multiSelect: Boolean(rawRequest?.multiSelect),
      allowMaterialPick: rawRequest?.allowMaterialPick !== false,
      allowCustom: rawRequest?.allowCustom !== false,
      customPlaceholder: cleanText(rawRequest?.customPlaceholder, 160),
      options: Array.isArray(rawRequest?.options) ? rawRequest.options : [],
    }

    return new Promise((resolve) => {
      const onAbort = () => {
        settleEntry(entry, cancelledResult())
      }
      const entry = {
        id,
        request,
        createdAt,
        resolve,
        cleanupAbort: () => {
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort)
          }
        },
      }
      pending.set(id, entry)
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true })
      }
      emit(CREATIVE_BRIEF_REQUESTED_EVENT, toPublicRequest(entry))
    })
  }

  function resolve(id, body = {}) {
    if (typeof id !== 'string' || !id.trim()) {
      return { ok: false, code: 'invalid' }
    }
    const entry = pending.get(id)
    if (!entry) {
      return { ok: false, code: 'not-found' }
    }
    if (!isPlainObject(body)) {
      return { ok: false, code: 'invalid' }
    }
    if (body.cancelled === true) {
      settleEntry(entry, cancelledResult())
      return { ok: true, id, status: 'cancelled' }
    }

    const optionById = new Map(entry.request.options.map((opt) => [opt.id, opt]))
    const rawSelected = Array.isArray(body.selected) ? body.selected : []
    const uniqueSelected = []
    const seen = new Set()
    for (const item of rawSelected) {
      if (typeof item !== 'string') continue
      const optId = item.trim()
      if (!optionById.has(optId) || seen.has(optId)) continue
      seen.add(optId)
      uniqueSelected.push(optId)
      if (!entry.request.multiSelect) break
    }

    const custom = entry.request.allowCustom ? cleanText(body.custom, MAX_CUSTOM_LENGTH) : ''
    const attachments = entry.request.allowMaterialPick ? normalizeAttachments(body.attachments) : []

    if (uniqueSelected.length === 0 && custom.length === 0 && attachments.length === 0) {
      return { ok: false, code: 'empty-response' }
    }

    const selectedLabels = uniqueSelected.map((optId) => optionById.get(optId).label)
    settleEntry(entry, {
      status: 'submitted',
      selected: uniqueSelected,
      selectedLabels,
      custom,
      attachments,
    })
    return { ok: true, id, status: 'submitted' }
  }

  function listPending(sessionId) {
    const filterSid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : ''
    const out = []
    for (const entry of pending.values()) {
      if (filterSid && entry.request.sessionId !== filterSid) continue
      out.push(toPublicRequest(entry))
    }
    return out
  }

  function disposeSession(sessionId) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!sid) return
    for (const entry of [...pending.values()]) {
      if (entry.request.sessionId === sid) {
        settleEntry(entry, cancelledResult())
      }
    }
  }

  function disposeAll() {
    for (const entry of [...pending.values()]) {
      settleEntry(entry, cancelledResult())
    }
  }

  return Object.freeze({
    canPrompt,
    requestBrief,
    resolve,
    listPending,
    disposeSession,
    disposeAll,
  })
}

/**
 * Mount the `omnimux_ask_creative_brief` agent tool in `ctx.tools`.
 * @param {object} ctx
 * @param {{
 *   coordinator: ReturnType<typeof createCreativeBriefCoordinator>,
 *   mediaResolver?: { resolveReference?: Function } | null,
 *   jsonOut: object,
 * }} deps
 */
export function mountCreativeBriefTool(ctx, { coordinator, mediaResolver, jsonOut }) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function' || !coordinator) {
    return
  }

  ctx.tools.register({
    name: CREATIVE_BRIEF_TOOL_NAME,
    description: 'Ask user to pick visual creative options and optionally attach product, asset, or local reference media in chat.',
    parameters: CREATIVE_BRIEF_TOOL_SCHEMA,
    output: jsonOut,
    async execute(args, exec) {
      if (!isPlainObject(args)) {
        return { ok: false, error: 'invalid-arguments', message: 'Arguments must be an object.' }
      }
      const question = cleanText(args.question, 240)
      if (!question) {
        return { ok: false, error: 'invalid-question', message: 'Question must be a non-empty string.' }
      }
      const rawOptions = Array.isArray(args.options) ? args.options : null
      if (!rawOptions || rawOptions.length === 0 || rawOptions.length > MAX_OPTIONS) {
        return {
          ok: false,
          error: 'invalid-options',
          message: 'Options must contain between 1 and 8 valid items.',
        }
      }

      const normalizedOptions = []
      const seenIds = new Set()
      for (const rawOpt of rawOptions) {
        if (!isPlainObject(rawOpt)) {
          return { ok: false, error: 'invalid-options', message: 'Each option must be an object.' }
        }
        const id = cleanText(rawOpt.id, 80)
        const label = cleanText(rawOpt.label, MAX_LABEL_LENGTH)
        if (!id || !label) {
          return { ok: false, error: 'invalid-options', message: 'Each option needs non-empty id and label.' }
        }
        if (seenIds.has(id)) {
          return { ok: false, error: 'duplicate-option-id', message: `Duplicate option id: ${id}` }
        }
        seenIds.add(id)

        let previewUrl = null
        let previewStatus = 'none'

        if (rawOpt.previewUrl !== undefined && rawOpt.previewUrl !== null && rawOpt.previewUrl !== '') {
          const safe = sanitizePreviewUrl(rawOpt.previewUrl)
          if (!safe) {
            return {
              ok: false,
              error: 'invalid-preview-url',
              message: 'Option previewUrl must be a managed route or https URL.',
            }
          }
          previewUrl = safe
          previewStatus = 'ready'
        } else if (rawOpt.previewAssetId !== undefined && rawOpt.previewAssetId !== null && rawOpt.previewAssetId !== '') {
          const resolved = await resolveManagedPreviewAsset(rawOpt.previewAssetId, mediaResolver, exec?.signal)
          if (resolved.status === 'rejected') {
            return {
              ok: false,
              error: 'invalid-preview-asset',
              message: 'Option previewAssetId must be a valid managed reference.',
            }
          }
          previewUrl = resolved.url
          previewStatus = resolved.status
        }

        const option = {
          id,
          label,
          description: cleanText(rawOpt.description, MAX_DESCRIPTION_LENGTH),
          tag: cleanText(rawOpt.tag, MAX_TAG_LENGTH),
          previewUrl,
          previewStatus,
        }
        normalizedOptions.push(option)
      }

      const sessionId = typeof exec?.agent?.session?.id === 'string'
        ? exec.agent.session.id.trim()
        : ''
      if (!coordinator.canPrompt(sessionId)) {
        return {
          ok: false,
          error: 'no-interactive-client',
          message: 'No connected interactive UI client is available to show the creative brief card.',
        }
      }

      const result = await coordinator.requestBrief(
        {
          sessionId,
          question,
          subtitle: cleanText(args.subtitle, 300),
          multiSelect: Boolean(args.multiSelect),
          allowMaterialPick: args.allowMaterialPick !== false,
          allowCustom: args.allowCustom !== false,
          customPlaceholder: cleanText(args.customPlaceholder, 160),
          options: normalizedOptions,
        },
        { signal: exec?.signal },
      )

      return {
        ok: true,
        status: result.status,
        selected: result.selected,
        selectedLabels: result.selectedLabels,
        custom: result.custom,
        attachments: result.attachments,
      }
    },
  })
}
