/**
 * Zero-PII catalog discovery utilization telemetry.
 *
 * Tracks whether sessions discover built-in catalogs (search, detail read,
 * template instantiation, or pre-bound template facts) before calling media
 * or workflow generation tools, plus zero-hit and creative brief outcomes.
 *
 * Never stores or logs query strings, prompts, message bodies, or file paths.
 */

export const MAX_CATALOG_TELEMETRY_SESSIONS = 64

export const DISCOVERY_SEARCH_TOOLS = new Set([
  'omnimux_catalog_search',
  'omnimux_creative_templates_search',
  'omnimux_marketing_presets_search',
  'assets_search',
  'inspiration_search',
  'workflow_templates',
  'clip_templates',
])

export const DISCOVERY_DETAIL_TOOLS = new Set([
  'omnimux_creative_template_get',
])

export const BRIEF_TOOLS = new Set([
  'omnimux_ask_creative_brief',
])

export const GENERATION_TOOLS = new Set([
  'omnimux_image_submit',
  'omnimux_video_submit',
  'omnimux_audio_submit',
  'workflow_run',
  'clip_motion_clip',
])

function sessionPrefix(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return 'unknown'
  const clean = sessionId.trim()
  return clean.length > 12 ? clean.slice(0, 12) : clean
}

function roundRatio(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return null
  return Math.round((numerator / denominator) * 10000) / 10000
}

function trimLru(map, limit) {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function parseEnvelopeMeta(result, logger = null) {
  if (!Array.isArray(result?.content)) return null
  for (const block of result.content) {
    const raw = typeof block === 'string' ? block : (block?.type === 'text' ? block.text : '')
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      let hitCount = null
      if (typeof parsed.total_hits === 'number' && Number.isFinite(parsed.total_hits)) {
        hitCount = Math.max(0, parsed.total_hits)
      } else {
        const localCount = Array.isArray(parsed.items)
          ? parsed.items.length
          : (Array.isArray(parsed.assets) ? parsed.assets.length : null)
        const cloudCount = typeof parsed.cloud_total === 'number' && Number.isFinite(parsed.cloud_total)
          ? Math.max(0, parsed.cloud_total)
          : (Array.isArray(parsed.cloud_items)
              ? parsed.cloud_items.length
              : (Array.isArray(parsed.cloud_assets) ? parsed.cloud_assets.length : null))
        const totalField = typeof parsed.total === 'number' && Number.isFinite(parsed.total)
          ? Math.max(0, parsed.total)
          : null
        if (totalField !== null && cloudCount === null) {
          hitCount = totalField
        } else if (totalField !== null && cloudCount !== null) {
          hitCount = Math.max(totalField, (localCount ?? 0) + cloudCount)
        } else if (localCount !== null || cloudCount !== null) {
          hitCount = (localCount ?? 0) + (cloudCount ?? 0)
        }
      }
      return {
        ok: typeof parsed.ok === 'boolean' ? parsed.ok : !(result?.isError || Boolean(parsed.error)),
        mode: typeof parsed.mode === 'string' ? parsed.mode : '',
        action: typeof parsed.action === 'string' ? parsed.action : '',
        status: typeof parsed.status === 'string' ? parsed.status : '',
        cloudStatus: typeof parsed.cloud_status === 'string' ? parsed.cloud_status : '',
        charged: typeof parsed.charged === 'boolean' ? parsed.charged : null,
        hitCount,
      }
    } catch (err) {
      if (typeof logger?.debug === 'function') {
        logger.debug('omnimux: catalog-telemetry skipped non-JSON tool block', { error: err?.message ?? String(err) })
      }
      continue
    }
  }
  return null
}

function classifyToolOutcome(toolName, meta, isError, args = null) {
  const failed = isError || meta?.ok === false
  if (toolName === 'workflow_run') {
    if (failed) return { kind: 'other' }
    if (
      meta?.mode === 'dry_run'
      || meta?.charged === false
      || args?.dry_run === true
    ) {
      return { kind: 'other' }
    }
    if (typeof args?.execution_id === 'string' && args.execution_id.trim().length > 0) {
      return { kind: 'other' }
    }
    return { kind: 'generation' }
  }
  if (GENERATION_TOOLS.has(toolName)) {
    return { kind: 'generation' }
  }
  if (BRIEF_TOOLS.has(toolName)) {
    if (failed) return { kind: 'other' }
    return { kind: 'brief', status: meta?.status || '' }
  }
  if (toolName === 'omnimux_catalog_search') {
    if (failed) return { kind: 'other' }
    if (meta?.mode === 'detail') return { kind: 'detail' }
    if (meta?.mode === 'search') return { kind: 'search', hitCount: meta?.hitCount ?? null }
    return { kind: 'other' }
  }
  if (toolName === 'workflow_templates') {
    if (failed) return { kind: 'other' }
    if (meta?.action === 'get') return { kind: 'detail' }
    if (meta?.action === 'instantiate') return { kind: 'instantiate', ok: true }
    if (meta?.action === 'list') return { kind: 'search', hitCount: meta?.hitCount ?? null }
    return { kind: 'other' }
  }
  if (DISCOVERY_DETAIL_TOOLS.has(toolName)) {
    if (failed) return { kind: 'other' }
    return { kind: 'detail' }
  }
  if (DISCOVERY_SEARCH_TOOLS.has(toolName)) {
    if (failed) return { kind: 'other' }
    const cloudFailed = ['timeout', 'error', 'aborted', 'auth-required'].includes(meta?.cloudStatus)
    const hitCount = cloudFailed && meta?.hitCount === 0 ? null : (meta?.hitCount ?? null)
    return { kind: 'search', hitCount }
  }
  return { kind: 'other' }
}

function emptyStats() {
  return {
    searchCalls: 0,
    detailReads: 0,
    zeroHitCalls: 0,
    templateInstantiations: 0,
    briefCalls: 0,
    briefSubmitted: 0,
    briefCancelled: 0,
    generationCalls: 0,
    skippedDiscoveryGenerations: 0,
    preboundSessions: 0,
  }
}

function withRatios(stats) {
  const discoveredGenerations = Math.max(0, stats.generationCalls - stats.skippedDiscoveryGenerations)
  return {
    ...stats,
    zeroHitRate: roundRatio(stats.zeroHitCalls, stats.searchCalls),
    discoveryBeforeGenRate: roundRatio(discoveredGenerations, stats.generationCalls),
    briefSubmitRate: roundRatio(stats.briefSubmitted, stats.briefCalls),
  }
}

export function createCatalogTelemetry({
  maxSessions = MAX_CATALOG_TELEMETRY_SESSIONS,
  hasPreboundTemplate = () => false,
  logger = null,
  emit = null,
} = {}) {
  const sessions = new Map()
  const aggregate = emptyStats()

  function ensureSession(sessionId) {
    let rec = sessions.get(sessionId)
    if (rec) {
      sessions.delete(sessionId)
    } else {
      rec = {
        ...emptyStats(),
        sawDiscovery: false,
        countedPrebound: false,
      }
    }
    sessions.set(sessionId, rec)
    trimLru(sessions, maxSessions)
    return rec
  }

  function recordToolResult(sessionId, toolName, result, args = null) {
    if (typeof toolName !== 'string' || !toolName.trim()) return null
    const cleanTool = toolName.trim().slice(0, 80)
    const isError = Boolean(result?.isError)
    const meta = parseEnvelopeMeta(result, logger)
    const classification = classifyToolOutcome(cleanTool, meta, isError, args)
    if (classification.kind === 'other') return null

    const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : 'unknown'
    const rec = ensureSession(sid)

    let prebound = false
    if (sid !== 'unknown' && typeof hasPreboundTemplate === 'function') {
      try {
        prebound = hasPreboundTemplate(sid) === true
      } catch (err) {
        if (typeof logger?.debug === 'function') {
          logger.debug('omnimux: catalog-telemetry prebound probe failed', { error: err?.message ?? String(err) })
        }
        prebound = false
      }
    }
    if (prebound && !rec.countedPrebound) {
      rec.countedPrebound = true
      rec.preboundSessions = 1
      aggregate.preboundSessions += 1
    }
    if (prebound) rec.sawDiscovery = true

    let zeroHit = null
    let skippedDiscovery = null

    if (classification.kind === 'search') {
      rec.searchCalls += 1
      aggregate.searchCalls += 1
      rec.sawDiscovery = true
      if (!isError && meta?.ok !== false && classification.hitCount === 0) {
        rec.zeroHitCalls += 1
        aggregate.zeroHitCalls += 1
        zeroHit = true
      } else if (typeof classification.hitCount === 'number' && classification.hitCount > 0) {
        zeroHit = false
      }
    } else if (classification.kind === 'detail') {
      rec.detailReads += 1
      aggregate.detailReads += 1
      rec.sawDiscovery = true
    } else if (classification.kind === 'instantiate') {
      if (classification.ok) {
        rec.templateInstantiations += 1
        aggregate.templateInstantiations += 1
        rec.sawDiscovery = true
      }
    } else if (classification.kind === 'brief') {
      rec.briefCalls += 1
      aggregate.briefCalls += 1
      if (classification.status === 'submitted') {
        rec.briefSubmitted += 1
        aggregate.briefSubmitted += 1
      } else if (classification.status === 'cancelled') {
        rec.briefCancelled += 1
        aggregate.briefCancelled += 1
      }
    } else if (classification.kind === 'generation') {
      rec.generationCalls += 1
      aggregate.generationCalls += 1
      skippedDiscovery = !rec.sawDiscovery
      if (skippedDiscovery) {
        rec.skippedDiscoveryGenerations += 1
        aggregate.skippedDiscoveryGenerations += 1
      }
    }

    const payload = {
      sessionPrefix: sessionPrefix(sid),
      tool: cleanTool,
      kind: classification.kind,
      ...(typeof classification.hitCount === 'number' ? { hitCount: classification.hitCount } : {}),
      ...(zeroHit !== null ? { zeroHit } : {}),
      ...(skippedDiscovery !== null ? { skippedDiscovery } : {}),
    }

    logger?.debug?.('omnimux: catalog discovery telemetry', payload)
    if (typeof emit === 'function') {
      try {
        emit('omnimux/catalog-telemetry', payload)
      } catch (err) {
        if (typeof logger?.debug === 'function') {
          logger.debug('omnimux: catalog-telemetry emit failed', { error: err?.message ?? String(err) })
        }
      }
    }
    return payload
  }

  function snapshotOf(rec) {
    const { sawDiscovery: _saw, countedPrebound: _counted, ...stats } = rec
    return withRatios(stats)
  }

  return Object.freeze({
    recordToolResult,
    getSessionStats(sessionId) {
      const rec = typeof sessionId === 'string' ? sessions.get(sessionId.trim()) : undefined
      return rec ? snapshotOf(rec) : null
    },
    getAggregateStats() {
      return withRatios(aggregate)
    },
    clearSession(sessionId) {
      if (typeof sessionId === 'string') sessions.delete(sessionId.trim())
    },
    sessionCount() {
      return sessions.size
    },
  })
}

/**
 * Subscribe zero-PII catalog telemetry to `tools/result` and `session/disposed`
 * without calling `ctx.provide(...)`.
 */
export function mountCatalogTelemetry(ctx, options = {}) {
  const logger = options.logger ?? ctx?.logger
  const emit = options.emit ?? (typeof ctx?.emit === 'function' ? ctx.emit.bind(ctx) : null)
  const telemetry = createCatalogTelemetry({ ...options, logger, emit })
  const disposers = []

  if (typeof ctx?.on === 'function') {
    const offResult = ctx.on('tools/result', (exec, result) => {
      const sid = exec?.agent?.session?.id ?? exec?.agent?.session?.header?.id ?? exec?.agent?.id
      telemetry.recordToolResult(sid, exec?.name, result, exec?.arguments)
    })
    if (typeof offResult === 'function') disposers.push(offResult)

    const offDisposed = ctx.on('session/disposed', (session) => {
      const sid = session?.id ?? session?.header?.id
      if (sid) telemetry.clearSession(sid)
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
        if (typeof logger?.debug === 'function') {
          logger.debug('omnimux: catalog-telemetry dispose failed', { error: err?.message ?? String(err) })
        }
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux: catalog discovery telemetry')
  }
  return Object.freeze({ ...telemetry, dispose })
}
