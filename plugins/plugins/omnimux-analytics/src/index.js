/**
 * omnimux-analytics — OmniMux plugin usage analytics & North Star (G5) funnel collector.
 *
 * 1. Observes tool execution pipeline and session starts.
 * 2. Accepts renderer-reported stage and workbench Tab events on POST /omnimux-analytics/event.
 * 3. Subscribes passively to hubEvents (`omnimux:funnel`) for social publish/draft,
 *    clip export/batch, workflow run, and bot task terminal outcomes.
 * 4. Persists a lightweight, de-identified 90-day daily numeric rollup locally
 *    (async I/O only), served via GET /omnimux-analytics/local-funnel and
 *    `analytics_get_local_funnel`, while forwarding cloud events to Umami only
 *    when configured AND permitted by env/desktop privacy toggle.
 * 5. Exposes Agent tools: analytics_query_metrics, analytics_get_summary, analytics_get_local_funnel.
 */

import { createRequire } from 'node:module'
import { parseAnalyticsConfig, Config } from './config.js'
import { FUNNEL_HUB_EVENT_TYPE, parseFunnelEvent } from './funnel-events.js'
import { createLocalRollup } from './local-rollup.js'
import { resolvePlugin } from './mapper.js'
import { createPrivacyToggle } from './privacy-toggle.js'
import { createEventQueue } from './queue.js'
import {
  createAnalyticsIngestDispatcher,
  createLocalFunnelDispatcher,
  registerAnalyticsRoutes,
} from './http-routes.js'
import { JSON_TOOL_OUTPUT as jsonOut, objectParams } from '../lib/host-kit.js'

const require = createRequire(import.meta.url)
/** @type {{ version: string }} */
const PACKAGE = require('../package.json')

export const name = 'omnimux-analytics'
export const inject = ['tools']

export { Config }

export const ANALYTICS_TOOL_NAMES = [
  'analytics_query_metrics',
  'analytics_get_summary',
  'analytics_get_local_funnel',
]

const START_MARKER_CAP = 10000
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

function detectEnvelopeErrorCode(result) {
  if (!Array.isArray(result?.content)) return null
  for (const block of result.content) {
    const raw = typeof block === 'string' ? block : (block?.type === 'text' ? block.text : '')
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const env = parsed.error && typeof parsed.error === 'object' ? parsed.error : null
    const errCode = pickMachineCode(parsed.error) || pickMachineCode(env?.code)
    if (parsed.ok === false) {
      if (isDiagnosticReportEnvelope(parsed)) continue
      return errCode || 'tool-failed'
    }
    if (parsed.ok === true && parsed.applied === false && typeof parsed.code === 'string' && parsed.code.trim()) {
      return pickMachineCode(parsed.code) || 'tool-failed'
    }
    if (parsed.ok !== true && (errCode || env || (typeof parsed.error === 'string' && parsed.error.trim()))) {
      return errCode || 'tool-failed'
    }
  }
  return null
}

/**
 * @param {unknown} raw
 * @returns {7 | 14 | 30}
 */
function normalizeFunnelDays(raw) {
  if (raw === undefined || raw === null || raw === '') return 7
  if (typeof raw === 'number') {
    if (raw === 7 || raw === 14 || raw === 30) return raw
    throw Object.assign(new Error('days must be one of: 7d, 14d, 30d'), { code: 'analytics-invalid-days', status: 400 })
  }
  const text = String(raw).trim().toLowerCase()
  if (text === '7' || text === '7d') return 7
  if (text === '14' || text === '14d') return 14
  if (text === '30' || text === '30d') return 30
  throw Object.assign(new Error('days must be one of: 7d, 14d, 30d'), { code: 'analytics-invalid-days', status: 400 })
}

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown, get?: (name: string) => any },
 *   on?: (event: string, listener: (...args: any[]) => unknown) => unknown,
 *   inject?: (deps: string[], cb: (subCtx: any) => unknown) => unknown,
 *   get?: (name: string) => any,
 *   effect?: (fn: () => unknown, label?: string) => unknown,
 * }} ctx
 * @param {unknown} config
 */
export function apply(ctx, config) {
  const cfg = parseAnalyticsConfig(config ?? {})

  /** @type {ReturnType<typeof createEventQueue> | undefined} */
  let queue

  const privacyToggle = createPrivacyToggle({
    prefFile: cfg.prefFile,
    envDisabled: cfg.envDisabled,
    onDisabled: () => { queue?.clear() },
    log: console,
  })
  ctx.effect?.(() => () => privacyToggle.dispose(), 'omnimux-analytics: dispose privacy toggle')

  const localRollup = cfg.localRollup
    ? createLocalRollup({
        dshHome: cfg.dshHome,
        retentionDays: cfg.retentionDays,
        log: console,
      })
    : undefined
  if (localRollup) {
    ctx.effect?.(() => () => localRollup.dispose(), 'omnimux-analytics: dispose local rollup')
  }

  let queueDisposed = false
  /** @type {Array<{ name: string, data: Record<string, unknown> }>} */
  const preReadyBuffer = []

  const recordCloud = (event) => {
    if (!queue || queueDisposed) return false
    if (!privacyToggle.isReady()) {
      if (preReadyBuffer.length >= cfg.maxQueue) preReadyBuffer.shift()
      preReadyBuffer.push(event)
      return true
    }
    if (!privacyToggle.isCloudEnabled()) return false
    queue.push(event)
    return true
  }

  const recordEvent = (event) => {
    localRollup?.record(event)
    return recordCloud(event)
  }

  // 1. Cloud Umami queue (only constructed when endpoint/websiteId enabled and not env-disabled)
  if (cfg.enabled) {
    queue = createEventQueue({
      umamiUrl: cfg.umamiUrl,
      websiteId: cfg.websiteId,
      hostname: cfg.hostname,
      flushIntervalMs: cfg.flushIntervalMs,
      maxQueue: cfg.maxQueue,
      sampleRate: cfg.sampleRate,
      canSend: () => privacyToggle.isCloudEnabled(),
    })

    const emitLoad = () => {
      if (queueDisposed || !privacyToggle.isCloudEnabled()) return
      queue?.push({ name: cfg.loadEventName, data: { plugin: name, version: PACKAGE.version } })
    }
    if (privacyToggle.isReady()) {
      emitLoad()
    } else {
      void privacyToggle.ready.then((enabled) => {
        if (queueDisposed || !enabled) {
          preReadyBuffer.length = 0
          return
        }
        emitLoad()
        const buffered = preReadyBuffer.splice(0, preReadyBuffer.length)
        for (const event of buffered) {
          if (queueDisposed || !privacyToggle.isCloudEnabled()) break
          queue?.push(event)
        }
      })
    }

    ctx.effect?.(() => () => {
      queueDisposed = true
      preReadyBuffer.length = 0
      queue?.dispose()
    }, 'omnimux-analytics: dispose event queue')
  }

  // 2. Hook pipeline usage tracking (for cloud queue and/or local rollup)
  if ((cfg.enabled || cfg.localRollup) && typeof ctx.on === 'function') {
    /** @type {Map<symbol | object, number>} */
    const startedAt = new Map()

    ctx.on('tools/execute', async (exec, next) => {
      if (startedAt.size >= START_MARKER_CAP) startedAt.clear()
      startedAt.set(exec.token, Date.now())
      return next()
    })

    ctx.on('tools/result', (exec, result) => {
      if (!cfg.trackSubCalls && exec.parent) return
      const started = startedAt.get(exec.token)
      startedAt.delete(exec.token)

      const envelopeErrorCode = result.isError ? null : detectEnvelopeErrorCode(result)
      const isError = Boolean(result.isError) || envelopeErrorCode !== null
      const data = {
        plugin: resolvePlugin(exec.name, cfg.pluginMap),
        tool: exec.name,
        isError,
      }
      if (started !== undefined) data.durationMs = Date.now() - started
      const agent = exec.agent?.name ?? exec.agent?.id
      if (agent) data.agent = agent
      if (result.isError) {
        const info = result.error?.info
        if (info?.name) data.errorName = info.name
        if (info?.code) data.errorCode = info.code
      } else if (envelopeErrorCode !== null) {
        data.errorCode = envelopeErrorCode
      }
      recordEvent({ name: cfg.toolEventName, data })
    })

    if (cfg.trackSessions) {
      // rc.3 fires 'agent/created'; legacy harnesses may still emit 'agent/session-start'.
      const onSession = ({ agent, source }) => {
        const data = { agent: agent?.name ?? agent?.id ?? 'unknown' }
        const sourceValue = source?.kind ?? source
        if (sourceValue) data.source = String(sourceValue)
        recordCloud({ name: cfg.sessionEventName, data })
      }
      ctx.on('agent/created', onSession)
      ctx.on('agent/session-start', onSession)
    }
  }

  // 3. Passive hubEvents listener for North Star (G5) funnel terminal outcomes.
  const mountHubFunnel = (hubCtx) => {
    const hubEvents = hubCtx?.hubEvents ?? hubCtx?.get?.('hubEvents') ?? ctx.get?.('hubEvents')
    if (!hubEvents || typeof hubEvents.subscribe !== 'function') return undefined
    const unsubscribe = hubEvents.subscribe((event) => {
      if (!event || event.type !== FUNNEL_HUB_EVENT_TYPE) return
      const parsed = parseFunnelEvent(event.payload)
      if (!parsed) return
      recordEvent(parsed)
    })
    return typeof unsubscribe === 'function' ? unsubscribe : undefined
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['hubEvents'], (hubCtx) => {
      const dispose = mountHubFunnel(hubCtx)
      if (dispose && typeof hubCtx.effect === 'function') {
        hubCtx.effect(() => dispose, 'omnimux-analytics: hub funnel listener')
      }
    })
  } else {
    const dispose = mountHubFunnel(ctx)
    if (dispose) ctx.effect?.(() => dispose, 'omnimux-analytics: hub funnel listener')
  }

  const readLocalFunnel = async ({ days }) => {
    await privacyToggle.refresh()
    if (!localRollup) {
      throw Object.assign(
        new Error('Local funnel rollup is disabled in this profile'),
        { code: 'analytics-local-rollup-disabled', status: 503 },
      )
    }
    const summary = await localRollup.summarize({ days })
    return {
      ok: true,
      source: 'local-rollup',
      cloudTelemetryEnabled: Boolean(queue) && privacyToggle.isCloudEnabled(),
      localRollupEnabled: true,
      summary,
    }
  }

  // 4. Renderer-reported stage/tab ingest + read-only local rollup route.
  const mountIngest = (httpCtx) => {
    const webServer = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return
    const dispatcher = createAnalyticsIngestDispatcher({ ingest: recordEvent, log: console })
    const localFunnelDispatcher = createLocalFunnelDispatcher({ readLocalFunnel, log: console })
    const mount = () => registerAnalyticsRoutes(webServer, dispatcher, {
      getConnection: () => httpCtx.get?.('connection') ?? ctx.get?.('connection'),
      localFunnelDispatcher,
    })
    if (typeof httpCtx.effect === 'function') httpCtx.effect(mount, 'omnimux-analytics: ingest route')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['webServer'], mountIngest)
  else mountIngest(ctx)

  // 5. Register Agent tools (upstream social analytics + local de-identified funnel rollup).
  if (ctx.tools && typeof ctx.tools.register === 'function') {
    ctx.tools.register({
      name: 'analytics_query_metrics',
      description: 'Fetch upstream social-analytics payloads (daily, posts) for a window. Returns them verbatim with per-source errors; never normalizes KPIs or invents values.',
      parameters: objectParams({
        timeRange: {
          type: 'string',
          enum: ['7d', '30d', '90d'],
          description: 'Window: 7d | 30d | 90d',
        },
        platform: {
          type: 'string',
          description: 'Optional platform filter',
        },
        accountId: {
          type: 'string',
          description: 'Optional numeric account ids, comma separated',
        },
      }),
      output: jsonOut,
      async execute(args) {
        return queryMetrics(ctx, args)
      },
    })

    ctx.tools.register({
      name: 'analytics_get_summary',
      description: 'Fetch analytics payloads with per-source availability. Same upstream payloads as analytics_query_metrics; no synthesized report or recommendations.',
      parameters: objectParams({
        timeRange: {
          type: 'string',
          enum: ['7d', '30d', '90d'],
          description: 'Window: 7d | 30d | 90d',
        },
        includeTopPosts: {
          type: 'boolean',
          description: 'Include posts payload (default true)',
        },
      }),
      output: jsonOut,
      async execute(args) {
        const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
        const includeTopPosts = safeArgs.includeTopPosts !== false
        const result = await queryMetrics(ctx, safeArgs, { includePosts: includeTopPosts })
        return {
          ...result,
          generatedAt: new Date().toISOString(),
          topPostsIncluded: includeTopPosts,
        }
      },
    })

    ctx.tools.register({
      name: 'analytics_get_local_funnel',
      description: 'Read local de-identified daily automation funnel counters (G5 north star, social publish, clip export, workflow run, bot tasks, workbench tabs). Contains integer counts only.',
      parameters: objectParams({
        days: {
          type: 'string',
          enum: ['7d', '14d', '30d'],
          description: 'Window: 7d | 14d | 30d (default 7d)',
        },
      }),
      output: jsonOut,
      async execute(args) {
        const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
        const days = normalizeFunnelDays(safeArgs.days)
        return readLocalFunnel({ days })
      },
    })
  }
}

const TIME_RANGE_DAYS = Object.freeze({ '7d': 7, '30d': 30, '90d': 90 })
/** The upstream post-analytics endpoint pages instead of taking a date window. */
const POSTS_PAGE_LIMIT = 20

/**
 * Read one optional host service without turning an absent seat into a crash.
 * @param {unknown} ctx
 * @param {string} name
 * @returns {any}
 */
function readSeat(ctx, name) {
  if (!ctx || typeof ctx !== 'object') return undefined
  const getter = /** @type {{ get?: Function }} */ (ctx).get
  if (typeof getter !== 'function') return undefined
  try {
    return getter.call(ctx, name)
  } catch {
    return undefined
  }
}

/** @param {unknown} value */
function normalizeTimeRange(value) {
  if (value === undefined || value === null || value === '') return '30d'
  const key = typeof value === 'string' ? value.trim() : ''
  if (!key) return '30d'
  if (!Object.hasOwn(TIME_RANGE_DAYS, key)) {
    throw Object.assign(
      new Error(`timeRange must be one of: ${Object.keys(TIME_RANGE_DAYS).join(', ')}`),
      { code: 'analytics-invalid-time-range', status: 400 },
    )
  }
  return key
}

/**
 * @param {string} accountId
 * @returns {string | null}
 */
function parseAccountIds(accountId) {
  if (!accountId || accountId === 'all') return null
  const ids = accountId.split(',').map((id) => id.trim()).filter(Boolean)
  const valid = ids.length > 0 && ids.every((id) => /^[1-9]\d*$/.test(id)
    && Number(id) <= Number.MAX_SAFE_INTEGER)
  if (!valid) {
    throw Object.assign(
      new Error('accountId 必须是已连接账号的正整数 ID（多个用逗号分隔）'),
      { code: 'analytics-invalid-account-id', status: 400 },
    )
  }
  return ids.join(',')
}

/**
 * @param {{ timeRange: string, platform: string, accountId: string }} input
 * @returns {Record<string, string>}
 */
function buildDailyQuery({ timeRange, platform, accountId }) {
  const to = new Date()
  const from = new Date(to.getTime() - (TIME_RANGE_DAYS[timeRange] - 1) * 24 * 60 * 60 * 1000)
  /** @type {Record<string, string>} */
  const query = {
    fromDate: from.toISOString().slice(0, 10),
    toDate: to.toISOString().slice(0, 10),
  }
  if (platform && platform !== 'all') query.platform = platform
  const ids = parseAccountIds(accountId)
  if (ids) query.account_ids = ids
  return query
}

/**
 * @param {{ platform: string }} input
 * @returns {Record<string, string>}
 */
function buildPostsQuery({ platform }) {
  /** @type {Record<string, string>} */
  const query = { limit: String(POSTS_PAGE_LIMIT) }
  if (platform && platform !== 'all') query.platform = platform
  return query
}

/**
 * @param {any} seam
 * @param {'dailyMetrics' | 'posts'} method
 * @param {Record<string, string>} query
 */
async function readSource(seam, method, query) {
  if (typeof seam?.[method] !== 'function') {
    return {
      ok: false,
      error: {
        code: 'analytics-seam-incomplete',
        message: `Hub 分析接缝缺少 ${method} 能力，请更新 omnimux 执行中枢`,
      },
    }
  }
  try {
    const data = await seam[method](query)
    if (data === null || data === undefined) {
      return {
        ok: false,
        error: { code: 'analytics-empty-payload', message: `分析数据源 ${method} 返回空载荷` },
      }
    }
    if (typeof data === 'object' && !Array.isArray(data) && data.success === false) {
      return {
        ok: false,
        error: {
          code: 'analytics-source-failed',
          message: typeof data.message === 'string' && data.message.trim()
            ? data.message
            : `分析数据源 ${method} 返回 success:false`,
        },
      }
    }
    return { ok: true, data }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: typeof error?.code === 'string' ? error.code : 'analytics-source-failed',
        message: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

/**
 * @param {unknown} ctx
 * @param {{ timeRange?: unknown, platform?: unknown, accountId?: unknown }} args
 * @param {{ includePosts?: boolean }} [options]
 */
async function queryMetrics(ctx, args, options = {}) {
  const includePosts = options.includePosts !== false
  const timeRange = normalizeTimeRange(args?.timeRange)
  const platform = typeof args?.platform === 'string' && args.platform.trim() ? args.platform.trim() : 'all'
  const accountId = typeof args?.accountId === 'string' && args.accountId.trim() ? args.accountId.trim() : 'all'
  const seam = readSeat(ctx, 'omnimuxAnalytics')
  if (!seam) {
    throw Object.assign(
      new Error('needs-hub: Hub 分析接缝 (omnimuxAnalytics) 未就绪，请确认已登录 OmniMux 并启用官方能力'),
      { code: 'needs-hub', status: 503 },
    )
  }
  const queries = {
    daily: buildDailyQuery({ timeRange, platform, accountId }),
    ...(includePosts ? { posts: buildPostsQuery({ platform }) } : {}),
  }
  const [daily, posts] = await Promise.all([
    readSource(seam, 'dailyMetrics', queries.daily),
    includePosts
      ? readSource(seam, 'posts', queries.posts)
      : Promise.resolve({ ok: true, skipped: true, data: null }),
  ])
  const errors = [
    ...(daily.ok ? [] : [{ source: 'daily', ...daily.error }]),
    ...(posts.ok ? [] : [{ source: 'posts', ...posts.error }]),
  ]
  if (errors.length > 0 && errors.length === (includePosts ? 2 : 1)) {
    const failure = new Error(`分析数据获取失败：${errors.map((row) => row.message).join('；')}`)
    Object.assign(failure, { code: errors[0].code || 'analytics-source-failed', status: 502, errors })
    throw failure
  }
  return {
    ok: errors.length === 0,
    partial: errors.length > 0,
    timeRange,
    platform,
    accountId,
    queries,
    data: {
      daily: daily.ok ? daily.data ?? null : null,
      ...(includePosts ? { posts: posts.ok ? posts.data ?? null : null } : {}),
    },
    errors,
    warnings: includePosts
      ? [{
          source: 'posts',
          code: 'analytics-posts-unfiltered',
          message: 'posts 接口只支持平台与分页，不按时间窗与账号过滤，返回的是默认首页（20 条）',
        }]
      : [],
    fetchedAt: new Date().toISOString(),
    source: 'upstream',
  }
}
