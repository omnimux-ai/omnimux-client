/**
 * Cache-safe long-task state anchor (`omnimux:task-anchor`).
 *
 * Contributes a compact, bounded runtime context entry (<= 600 chars) marked
 * `required: true` and `interpolate: false` so active domains, pinned model,
 * and latest tool recovery hint survive compaction without busting the cached
 * system prompt prefix. Cold-start/empty sessions render empty text (0 chars).
 */

export const TASK_ANCHOR_NAME = 'omnimux:task-anchor'
export const TASK_ANCHOR_ORDER = 260
export const MAX_ANCHOR_CHARS = 600
export const MAX_ANCHORED_SESSIONS = 64
const MAX_HINT_CHARS = 160

function sanitizeLine(value, maxLen) {
  const cleaned = String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned
}

function resolveSessionId(target) {
  const id = target?.session?.id ?? target?.session?.header?.id ?? target?.id
  return typeof id === 'string' && id.trim() ? id.trim() : ''
}

function trimLru(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function createTaskAnchorStore({ maxSessions = MAX_ANCHORED_SESSIONS } = {}) {
  /** @type {Map<string, { lastTool?: string, lastErrorHint?: string, objective?: string }>} */
  const entries = new Map()

  function touch(sessionId) {
    let rec = entries.get(sessionId)
    if (rec) {
      entries.delete(sessionId)
    } else {
      rec = {}
    }
    entries.set(sessionId, rec)
    trimLru(entries, maxSessions)
    return rec
  }

  return Object.freeze({
    recordToolResult(sessionId, { toolName, isError, errorHint } = {}) {
      if (!sessionId) return
      const rec = touch(sessionId)
      if (typeof toolName === 'string' && toolName.trim()) {
        rec.lastTool = sanitizeLine(toolName, 64)
      }
      if (isError && errorHint) {
        rec.lastErrorHint = sanitizeLine(errorHint, MAX_HINT_CHARS)
      } else if (!isError) {
        delete rec.lastErrorHint
      }
    },
    setObjective(sessionId, objective) {
      if (!sessionId) return
      const rec = touch(sessionId)
      const sanitized = sanitizeLine(objective, 160)
      if (sanitized) rec.objective = sanitized
      else delete rec.objective
    },
    clearSession(sessionId) {
      if (!sessionId) return
      entries.delete(sessionId)
    },
    get(sessionId) {
      return sessionId ? entries.get(sessionId) : undefined
    },
    size() {
      return entries.size
    },
  })
}

export function formatTaskAnchor({ domains = [], pinnedModel = '', state = undefined } = {}) {
  const lines = []
  if (Array.isArray(domains) && domains.length > 0) {
    lines.push(`Active domains: ${domains.join(', ')}`)
  }
  if (pinnedModel) {
    lines.push(`Pinned model: ${sanitizeLine(pinnedModel, 80)}`)
  }
  if (state?.objective) {
    lines.push(`Objective: ${state.objective}`)
  }
  if (state?.lastTool) {
    lines.push(`Last tool: ${state.lastTool}`)
  }
  if (state?.lastErrorHint) {
    lines.push(`Recovery hint: ${state.lastErrorHint}`)
  }
  if (lines.length === 0) return ''
  const text = `[OmniMux task anchor]\n${lines.join('\n')}`
  return text.length > MAX_ANCHOR_CHARS ? `${text.slice(0, MAX_ANCHOR_CHARS - 1)}…` : text
}

function parseJsonObjectSafe(raw, logger) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (err) {
    logger?.debug?.('omnimux: task-anchor skipped non-JSON error body', { error: err?.message ?? String(err) })
    return null
  }
}

function extractErrorHint(result, logger) {
  const direct = result?.error?.remediation || result?.error?.info?.remediation
  if (direct) return direct
  if (Array.isArray(result?.content)) {
    for (const block of result.content) {
      const text = typeof block === 'string' ? block : (block?.type === 'text' ? block.text : '')
      const parsed = parseJsonObjectSafe(text, logger)
      const env = parsed?.error && typeof parsed.error === 'object' ? parsed.error : null
      const hint = env?.remediation || env?.message || env?.code
      if (hint) return hint
    }
  }
  return result?.error?.message || result?.error?.info?.message || result?.error?.code || result?.error?.info?.code || ''
}

const MACHINE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/

function pickMachineCode(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return MACHINE_CODE_RE.test(trimmed) ? trimmed : ''
}

// Diagnostic tools (e.g. clip_diagnostics) use `ok: false` as a domain health flag
// alongside `projectId`, `revision`, `issueCount === issues.length`, and coded issue objects,
// not as a tool failure.
function isDiagnosticReportEnvelope(parsed) {
  if (!parsed || parsed.ok !== false) return false
  if (
    parsed.error !== undefined
    || parsed.errors !== undefined
    || parsed.code !== undefined
    || parsed.reason !== undefined
    || parsed.message !== undefined
    || parsed.remediation !== undefined
    || parsed.status !== undefined
    || parsed.applied !== undefined
  ) return false
  if (typeof parsed.projectId !== 'string' || !parsed.projectId.trim()) return false
  if (!Number.isInteger(parsed.revision) || parsed.revision < 0) return false
  if (!Array.isArray(parsed.issues) || parsed.issues.length === 0) return false
  if (!Number.isInteger(parsed.issueCount) || parsed.issueCount !== parsed.issues.length) return false
  return parsed.issues.every((item) => (
    item !== null
    && typeof item === 'object'
    && !Array.isArray(item)
    && typeof item.code === 'string'
    && item.code.trim().length > 0
  ))
}

export function inspectToolResultFailure(result, logger) {
  if (result?.isError) {
    return { isError: true, errorHint: extractErrorHint(result, logger) }
  }
  if (Array.isArray(result?.content)) {
    for (const block of result.content) {
      const text = typeof block === 'string' ? block : (block?.type === 'text' ? block.text : '')
      const parsed = parseJsonObjectSafe(text, logger)
      if (!parsed) continue
      const env = parsed.error && typeof parsed.error === 'object' ? parsed.error : null
      const errorCode = pickMachineCode(parsed.error) || pickMachineCode(env?.code)
      if (parsed.ok === false) {
        if (isDiagnosticReportEnvelope(parsed)) continue
        const hint = parsed.remediation || parsed.message || env?.remediation || env?.message || (typeof parsed.error === 'string' ? parsed.error.trim() : '') || errorCode || 'tool-failed'
        return { isError: true, errorHint: hint, errorCode: errorCode || undefined }
      }
      if (parsed.ok === true && parsed.applied === false && typeof parsed.code === 'string' && parsed.code.trim()) {
        const code = pickMachineCode(parsed.code)
        return { isError: true, errorHint: parsed.message || parsed.code.trim(), errorCode: code || undefined }
      }
      if (parsed.ok !== true && (errorCode || env || (typeof parsed.error === 'string' && parsed.error.trim()))) {
        const hint = parsed.remediation || parsed.message || env?.remediation || env?.message || (typeof parsed.error === 'string' ? parsed.error.trim() : '') || errorCode || 'tool-failed'
        return { isError: true, errorHint: hint, errorCode: errorCode || undefined }
      }
    }
  }
  return { isError: false, errorHint: '' }
}

/**
 * Mount `omnimux:task-anchor` on `ctx.systemPrompt.context(...)` without adding
 * any new `ctx.provide(...)` service name.
 */
export function mountTaskAnchor(ctx, { sessionModelPreference = null, maxSessions = MAX_ANCHORED_SESSIONS } = {}) {
  const store = createTaskAnchorStore({ maxSessions })
  const disposers = []
  const systemPrompt = ctx?.systemPrompt ?? ctx?.get?.('systemPrompt')

  const registerContext = typeof systemPrompt?.context === 'function'
    ? () => systemPrompt.context({
        name: TASK_ANCHOR_NAME,
        order: TASK_ANCHOR_ORDER,
        interpolate: false,
        required: true,
        text: (assemble) => {
          const agent = assemble?.agent
          const sessionId = resolveSessionId(agent ?? assemble?.scope)
          if (!sessionId) return ''
          const toolDomains = typeof ctx.get === 'function' ? ctx.get('omnimuxToolDomains') : undefined
          const domains = typeof toolDomains?.getActivatedDomains === 'function' && agent
            ? toolDomains.getActivatedDomains(agent)
            : []
          const pinned = sessionModelPreference?.get?.(sessionId)?.modelId || ''
          return formatTaskAnchor({
            domains,
            pinnedModel: pinned,
            state: store.get(sessionId),
          })
        },
      })
    : null

  if (registerContext) {
    const offCtx = registerContext()
    if (typeof offCtx === 'function') disposers.push(offCtx)
  }

  if (typeof ctx?.on === 'function') {
    const offResult = ctx.on('tools/result', (exec, result) => {
      const sessionId = resolveSessionId(exec?.agent)
      if (!sessionId) return
      const failure = inspectToolResultFailure(result, ctx?.logger)
      store.recordToolResult(sessionId, {
        toolName: exec?.name,
        isError: failure.isError,
        errorHint: failure.errorHint,
      })
    })
    if (typeof offResult === 'function') disposers.push(offResult)

    const offDisposed = ctx.on('session/disposed', (session) => {
      const sessionId = resolveSessionId(session)
      if (sessionId) store.clearSession(sessionId)
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    for (const off of disposers.splice(0).reverse()) {
      try {
        off()
      } catch (err) {
        ctx?.logger?.debug?.('omnimux: task-anchor dispose failed', { error: err?.message ?? String(err) })
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux: task anchor context')
  }
  return Object.freeze({ store, dispose })
}
