/**
 * DSH `LlmAdapter` implementation bridging Claude Code, Codex CLI, and ACP CLIs
 * with loopback MCP team tools (`omnimux_bots`), `omnimux_bot_approve_cli_action`
 * permission cards, isolated per-session Codex processes, Turn-1/Turn-N delta + rollback,
 * ephemeral `purpose` / `ask` execution, and `LOCAL_AGENT_*` error classification.
 */
import { createHash, randomUUID } from 'node:crypto'
import { isContextOnlyMessage, isContextOnlySource, isSnapshotContextSource } from '../../vendor/context-messages.js'
import { LoopbackMcp } from '../../vendor/local-agents/mcp.js'
import { CLAUDE_MODELS, ClaudeEngine } from './claude.js'
import { CodexEngine } from './codex.js'
import { AcpEngine } from './acp.js'
import { PiEngine } from './pi.js'
import { MuseEngine } from './muse.js'
import { ZcodeEngine } from './zcode.js'
import { MCP_SERVER_NAME, bareToolName, signInFor } from './engines.js'

const isPerSessionKind = kind => kind === 'codex' || kind === 'pi' || kind === 'muse' || kind === 'zcode'

const DEFAULT_CONTEXT_WINDOW = 200_000
const APPROVAL_TOOL_NAME = 'omnimux_bot_approve_cli_action'
const LOCAL_BRIDGE_RULES = [
  '',
  '## Working inside OmniMux Bots',
  `- The tools of the user's team reach you through the MCP server named "${MCP_SERVER_NAME}". If they are not listed up front, discover and activate them with your tool-search facilities before assuming they are missing.`,
].join('\n')
const ALIASED_BRIDGE_RULES = [
  '',
  '## Working inside OmniMux Bots',
  `- The tools of the user's team reach you through this session's OmniMux Bots MCP server (named "${MCP_SERVER_NAME}_<id>"). If they are not listed up front, discover and activate them with your tool-search facilities before assuming they are missing.`,
].join('\n')
const withBridgeRules = (text, spec) => (
  typeof text !== 'string' || text === ''
    ? text
    : `${text}${spec?.fingerprintedMcpAlias === true ? ALIASED_BRIDGE_RULES : LOCAL_BRIDGE_RULES}`
)
const IDLE_CLOSE_MS = 10 * 60_000
const IDLE_SESSION_CLOSE_MS = 45 * 60_000
const QUOTA_RE = /usage limit|rate limit|quota exceeded|too many requests|credit balance|billing|insufficient quota|\b429\b/i
const CONTEXT_WINDOW_RE = /context window|prompt is too long|maximum context length|token limit exceeded|context_length_exceeded/i
const SIGNIN_RE = /not logged in|not signed in|login required|unauthorized|authentication required|invalid api key|missing api key/i
const SESSION_LOST_RE = /no conversation found|session not found|thread not found|session expired/i

function hasUnackedCancel(live) {
  return Boolean(live?.handle && live.engine?.hasPendingCancel?.(live.handle) === true)
}

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[adapter]: ${msg}`, err?.message ?? err)
  }
}

function sha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

function toNonNegInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0
}

function mergeUsage(acc, nextUsage) {
  if (!nextUsage || typeof nextUsage !== 'object') return acc
  const prev = acc ?? { inputTokens: 0, outputTokens: 0 }
  const out = {
    inputTokens: prev.inputTokens + toNonNegInt(nextUsage.inputTokens),
    outputTokens: prev.outputTokens + toNonNegInt(nextUsage.outputTokens),
  }
  const cacheRead = (prev.cacheReadTokens ?? 0) + toNonNegInt(nextUsage.cacheReadTokens)
  const cacheWrite = (prev.cacheWriteTokens ?? 0) + toNonNegInt(nextUsage.cacheWriteTokens)
  const reasoning = (prev.reasoningTokens ?? 0) + toNonNegInt(nextUsage.reasoningTokens)
  if (cacheRead > 0) out.cacheReadTokens = cacheRead
  if (cacheWrite > 0) out.cacheWriteTokens = cacheWrite
  if (reasoning > 0) out.reasoningTokens = reasoning
  return out
}

function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else if (block.type === 'file' && block.attachment) {
      parts.push(`[File: ${block.attachment.name ?? block.attachment.attachmentId ?? 'attachment'}]`)
    } else if (block.type === 'image' && block.offloaded === true) {
      parts.push(`[Offloaded image: ${block.attachment?.name ?? block.attachment?.attachmentId ?? 'image'}]`)
    }
  }
  return parts.join('\n')
}

function stripPlainToolSections(text) {
  return String(text ?? '')
    .replace(/(?:^|\n)##\s+Tool:\s*tool:[\s\S]*?(?=\n##\s+|$)/giu, '')
    .trim()
}

export function extractSystemPrompt(options) {
  const chunks = []
  if (typeof options?.system === 'string' && options.system.trim() !== '') {
    chunks.push(stripPlainToolSections(options.system))
  }
  for (const msg of options?.messages ?? []) {
    if (msg?.role !== 'system') continue
    const sections = msg.source?.kind === 'system-prompt' && Array.isArray(msg.source.sections)
      ? msg.source.sections
      : null
    if (sections && Array.isArray(msg.content)) {
      const excluded = new Set()
      for (const sec of sections) {
        if (!sec || typeof sec.name !== 'string') continue
        if (sec.name.startsWith('tool:')) {
          if (typeof sec.contentIndex === 'number') excluded.add(sec.contentIndex)
          for (const idx of sec.noticeIndex ?? []) excluded.add(idx)
        }
      }
      const kept = []
      msg.content.forEach((block, idx) => {
        if (excluded.has(idx)) return
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
          kept.push(block.text)
        }
      })
      if (kept.length > 0) chunks.push(kept.join('\n\n'))
    } else {
      const txt = stripPlainToolSections(extractText(msg.content))
      if (txt) chunks.push(txt)
    }
  }
  return chunks.filter(Boolean).join('\n\n')
}

async function extractImages(content, readAttachmentBytes) {
  if (!Array.isArray(content)) return []
  const images = []
  for (const block of content) {
    if (!block || block.type !== 'image' || block.offloaded === true) continue
    if (typeof block.data === 'string' && block.data.length > 0) {
      images.push({ mimeType: block.mimeType || block.mediaType || 'image/png', data: block.data })
      continue
    }
    if (block.source?.type === 'base64' && typeof block.source.data === 'string') {
      images.push({ mimeType: block.source.media_type || 'image/png', data: block.source.data })
      continue
    }
    if (block.attachment?.attachmentId && typeof readAttachmentBytes === 'function') {
      try {
        const raw = await readAttachmentBytes(block.attachment)
        const buf = Buffer.isBuffer(raw) ? raw : (raw instanceof Uint8Array ? Buffer.from(raw) : null)
        if (buf && buf.length > 0) {
          images.push({ mimeType: block.attachment.mediaType || 'image/png', data: buf.toString('base64') })
        }
      } catch (err) {
        debug('image attachment read skipped', err)
      }
    }
  }
  return images
}

function formatMessageLine(msg) {
  if (!msg) return ''
  const role = msg.role === 'assistant' ? 'Assistant' : (msg.role === 'tool' ? 'Tool' : (msg.role === 'developer' ? 'Developer' : 'User'))
  if (typeof msg.content === 'string') return `${role}: ${msg.content}`
  if (!Array.isArray(msg.content)) return ''
  const parts = []
  for (const block of msg.content) {
    if (!block) continue
    if (block.type === 'text' && block.text) parts.push(block.text)
    else if (block.type === 'tool-call') parts.push(`[Tool Call: ${block.name}]`)
    else if (block.type === 'image') parts.push('[Image]')
    else if (block.type === 'file') parts.push(`[File: ${block.attachment?.name ?? 'attachment'}]`)
  }
  const text = parts.join('\n').trim()
  return text ? `${role}: ${text}` : ''
}

function isPostToolNonWakingMessage(msg) {
  if (!msg) return false
  return msg.role === 'system'
    || msg.role === 'developer'
    || isContextOnlyMessage(msg)
}

function normalizeFailure(err, signInHint, fallbackMessage = 'Local CLI execution failed') {
  const rawCode = typeof err?.code === 'string' ? err.code : ''
  const rawMsg = typeof err?.message === 'string' && err.message.trim() !== ''
    ? err.message.trim()
    : (typeof err === 'string' && err.trim() !== '' ? err.trim() : fallbackMessage)

  if (rawCode === 'ABORTED') return { code: 'ABORTED', message: rawMsg }
  if (QUOTA_RE.test(rawMsg)) return { code: 'LOCAL_AGENT_QUOTA', message: rawMsg }
  if (rawCode.startsWith('LOCAL_AGENT_')) {
    if (rawCode === 'LOCAL_AGENT_SIGNIN' && signInHint && !rawMsg.includes(signInHint)) {
      return { code: rawCode, message: `${rawMsg} Run \`${signInHint}\` to sign in.` }
    }
    return { code: rawCode, message: rawMsg }
  }
  if (CONTEXT_WINDOW_RE.test(rawMsg)) return { code: 'CONTEXT_WINDOW_EXCEEDED', message: rawMsg }
  if (SIGNIN_RE.test(rawMsg)) {
    const suffix = signInHint && !rawMsg.includes(signInHint) ? ` Run \`${signInHint}\` to sign in.` : ''
    return { code: 'LOCAL_AGENT_SIGNIN', message: `${rawMsg}${suffix}` }
  }
  if (SESSION_LOST_RE.test(rawMsg)) return { code: 'LOCAL_AGENT_SESSION_LOST', message: rawMsg }
  return { code: 'LOCAL_AGENT_ERROR', message: rawMsg }
}

function strictAllowDecision(text) {
  try {
    const parsed = JSON.parse(String(text ?? '').trim())
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.decision === 'allow'
  } catch (err) {
    debug('non-json approval tool response denied fail-closed', err)
    return false
  }
}

function raceNextWithAbort(queue, signal) {
  if (!signal) return queue.next().then(value => ({ aborted: false, value }))
  if (signal.aborted) return Promise.resolve({ aborted: true, value: undefined })
  if (Array.isArray(queue?.events) && Array.isArray(queue?.waiters)) {
    if (queue.events.length > 0) return Promise.resolve({ aborted: false, value: queue.events.shift() })
    return new Promise((resolve) => {
      let settled = false
      const waiter = (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve({ aborted: false, value })
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        const idx = queue.waiters.indexOf(waiter)
        if (idx !== -1) queue.waiters.splice(idx, 1)
        resolve({ aborted: true, value: undefined })
      }
      signal.addEventListener('abort', onAbort, { once: true })
      queue.waiters.push(waiter)
    })
  }
  if (signal.aborted) return Promise.resolve({ aborted: true, value: undefined })
  return new Promise((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      resolve({ aborted: true, value: undefined })
    }
    signal.addEventListener('abort', onAbort, { once: true })
    queue.next().then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve({ aborted: false, value })
      },
      (err) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

export function createLocalAgentAdapter(deps = {}) {
  const {
    resolveRouteMeta,
    isReadOnlySession,
    resolveCwdForSession,
    resolveModeForSession,
    getPersistedCliSession,
    savePersistedCliSession,
    toolsForSession,
    readAttachmentBytes,
    resolveVersionForBase,
    onCatalogModelsChanged,
    engineDeps = {},
    spawnChild,
  } = deps

  const sharedEngines = new Map() // route -> ClaudeEngine | AcpEngine (codex/pi/muse/zcode always per-session!)
  const liveSessions = new Map()  // dshSessionId -> LiveSessionState
  const perSessionEngines = new Set()
  const approvalDecisions = new Map() // dshSessionId -> Map<callId, 'allow' | 'deny'>
  const idleCloseMs = deps.idleCloseMs ?? IDLE_CLOSE_MS
  const idleSessionCloseMs = deps.idleSessionCloseMs ?? deps.idleCloseMs ?? IDLE_SESSION_CLOSE_MS
  const setClockTimeout = deps.setTimeout ?? setTimeout
  const clearClockTimeout = deps.clearTimeout ?? clearTimeout
  const platform = deps.platform ?? process.platform

  function recordApprovalDecision(sessionId, callId, decision) {
    if (!sessionId || !callId) return
    const key = String(sessionId)
    let sessionDecisions = approvalDecisions.get(key)
    if (!sessionDecisions) {
      sessionDecisions = new Map()
      approvalDecisions.set(key, sessionDecisions)
    }
    sessionDecisions.set(String(callId), decision === 'allow' ? 'allow' : 'deny')
  }

  function approvalEvidence(sessionId, callId) {
    if (!sessionId || !callId) return undefined
    return approvalDecisions.get(String(sessionId))?.get(String(callId))
  }

  function gateLoopbackCalls(live, reason) {
    live?.mcp?.closeAdmission?.(reason)
  }

  function openLoopbackCalls(live) {
    live?.mcp?.openAdmission?.()
  }

  function loopbackGateError(live, epoch) {
    return live?.mcp?.admissionError?.(epoch)
  }

  function engineInUse(engine, exceptLive) {
    if (!engine) return false
    for (const other of liveSessions.values()) {
      if (other !== exceptLive && !other.dead && other.engine === engine) return true
    }
    return false
  }

  function attachIdleScheduler(live) {
    let timer
    const scheduleIdle = () => {
      clearClockTimeout(timer)
      timer = undefined
      if (live.dead) return
      const deadlineMs = !live.turnInFlight && !hasUnackedCancel(live)
        ? idleSessionCloseMs
        : idleCloseMs
      if (!(deadlineMs > 0)) return
      timer = setClockTimeout(() => {
        timer = undefined
        if (live.dead) return
        if (live.turnInFlight) {
          scheduleIdle()
          return
        }
        closeLiveSession(live)
        if (liveSessions.get(live.dshSessionId) === live) {
          liveSessions.delete(live.dshSessionId)
        }
      }, deadlineMs)
      timer.unref?.()
    }
    live.clearIdle = () => {
      clearClockTimeout(timer)
      timer = undefined
    }
    live.scheduleIdle = scheduleIdle
  }

  function getEngineDeps() {
    return {
      ...engineDeps,
      ...(spawnChild ? { spawnChild } : {}),
    }
  }

  function createPerSessionEngine(meta, extraDeps = {}) {
    const depsObj = { ...getEngineDeps(), ...extraDeps }
    if (meta.spec.kind === 'codex') return new CodexEngine(meta.spec, meta.executable, depsObj)
    if (meta.spec.kind === 'pi') return new PiEngine(meta.spec, meta.executable, depsObj)
    if (meta.spec.kind === 'muse') return new MuseEngine(meta.spec, meta.executable, depsObj)
    if (meta.spec.kind === 'zcode') return new ZcodeEngine(meta.spec, meta.executable, depsObj)
    return undefined
  }

  function getOrCreateRouteEngine(meta) {
    if (!meta?.executable) return undefined
    if (isPerSessionKind(meta.spec.kind)) {
      const eng = createPerSessionEngine(meta)
      perSessionEngines.add(eng)
      return eng
    }
    const existing = sharedEngines.get(meta.route)
    if (existing && existing.executable === meta.executable) return existing
    existing?.dispose?.()
    const created = meta.spec.kind === 'claude'
      ? new ClaudeEngine(meta.spec, meta.executable, getEngineDeps())
      : new AcpEngine(meta.spec, meta.executable, getEngineDeps())
    sharedEngines.set(meta.route, created)
    return created
  }

  function catalogForRoute(meta) {
    if (!meta) return [{ id: 'default', name: 'CLI default' }]
    if (meta.spec.kind === 'claude') {
      return CLAUDE_MODELS.map(m => ({ ...m }))
    }
    const cached = meta.models ?? sharedEngines.get(meta.route)?.listModels?.()
    if (Array.isArray(cached) && cached.length > 0) {
      return cached.map(m => ({ ...m }))
    }
    return [{ id: 'default', name: 'CLI default' }]
  }

  function toModelInfo(entry, liveCtxSize, provider, localInstalled) {
    const contextWindow = Number.isInteger(entry?.contextWindow) && entry.contextWindow > 0
      ? entry.contextWindow
      : (Number.isInteger(liveCtxSize) && liveCtxSize > 0 ? liveCtxSize : DEFAULT_CONTEXT_WINDOW)
    const efforts = []
    const seenEfforts = new Set()
    for (const e of Array.isArray(entry?.reasoning?.efforts) ? entry.reasoning.efforts : []) {
      if (!e || typeof e.id !== 'string' || !e.id || seenEfforts.has(e.id)) continue
      seenEfforts.add(e.id)
      efforts.push({
        id: e.id,
        name: typeof e.name === 'string' && e.name ? e.name : e.id,
        ...(typeof e.description === 'string' && e.description ? { description: e.description } : {}),
      })
    }
    const rawDefault = entry?.reasoning?.defaultEffort
    const defaultEffort = typeof rawDefault === 'string' && seenEfforts.has(rawDefault) ? rawDefault : undefined
    return {
      ...(provider ? { provider } : {}),
      id: entry.id,
      name: entry.name ?? entry.id,
      ...(typeof entry.description === 'string' && entry.description ? { description: entry.description } : {}),
      context: { contextWindow },
      ...(efforts.length > 0 ? { reasoning: { efforts, ...(defaultEffort ? { defaultEffort } : {}) } } : {}),
      ...(typeof localInstalled === 'boolean' ? { localInstalled } : {}),
    }
  }

  function extraEnvForMeta(meta) {
    const extra = { ...(meta?.spec?.env ?? {}) }
    if (meta?.profile?.profileEnv && meta?.profile?.configDir) {
      extra[meta.profile.profileEnv] = meta.profile.configDir
    }
    if (meta?.profile?.env && typeof meta.profile.env === 'object') {
      Object.assign(extra, meta.profile.env)
    }
    return extra
  }

  function allowedMcpTools(live) {
    const raw = typeof toolsForSession === 'function'
      ? toolsForSession(live.dshSessionId, live.latestTools)
      : (Array.isArray(live.latestTools) ? live.latestTools : [])
    return raw.filter(t => t?.name && t.name.startsWith('omnimux_bot_') && t.name !== APPROVAL_TOOL_NAME)
  }

  function settlePendingWaitersFailClosed(live, reason = 'Turn interrupted before tool response.') {
    for (const waiter of live.pendingWaiters.values()) {
      if (waiter.kind === 'permission') {
        waiter.reply(waiter.denyOptionId ?? null)
      } else {
        waiter.resolve({ text: reason, isError: true })
      }
    }
    live.pendingWaiters.clear()
    live.turnInFlight = false
  }

  function closeLiveSession(live, { releaseMcp = true } = {}) {
    if (!live || live.closing) return
    live.closing = true
    try {
      live.dead = true
      live.clearIdle?.()
      gateLoopbackCalls(live, 'Local CLI session closed.')
      settlePendingWaitersFailClosed(live, 'Local CLI session closed.')
      approvalDecisions.delete(live.dshSessionId)
      try { live.handle?.close?.() } catch (err) { debug('handle close skipped', err) }
      if (live.mcp) {
        if (releaseMcp) {
          try { live.mcp.close?.() } catch (err) { debug('mcp close skipped', err) }
          live.mcp = undefined
        } else {
          try { live.mcp.detach?.() } catch (err) { debug('mcp detach skipped', err) }
        }
      }
      if (live.ownedEngine) {
        try { live.ownedEngine.dispose() } catch (err) { debug('owned engine dispose skipped', err) }
        perSessionEngines.delete(live.ownedEngine)
        live.ownedEngine = undefined
      }
      if (live.engine && !engineInUse(live.engine, live)) {
        if (live.kind === 'acp' && live.spec?.cwdPerProcess === true && typeof live.engine.dispose === 'function') {
          const currentShared = sharedEngines.get(live.route)
          if (currentShared === live.engine) {
            sharedEngines.delete(live.route)
          }
          try { live.engine.dispose() } catch (err) { debug('acp engine dispose skipped', err) }
        }
      }
      live.engine = undefined
      live.handle = undefined
    } finally {
      live.closing = false
    }
  }

  function buildTurnText({ messages, nonSystem, firstTurn, resumed, sentCount, systemText, pendingContext, includeSystemInPrompt }) {
    const freshSlice = firstTurn ? nonSystem : nonSystem.slice(sentCount)
    const wakingIdx = freshSlice.findLastIndex(m => m?.role === 'user' && !isContextOnlySource(m.source))
    let bodyText = ''
    let imagesSource

    if (firstTurn) {
      const priorMsgs = resumed ? [] : (wakingIdx > 0 ? freshSlice.slice(0, wakingIdx) : (wakingIdx === -1 ? freshSlice : []))
      const targetUser = wakingIdx >= 0 ? freshSlice[wakingIdx] : freshSlice.at(-1)
      const trailingAfter = wakingIdx >= 0 ? freshSlice.slice(wakingIdx + 1) : []
      const priorLines = priorMsgs.map(formatMessageLine).filter(Boolean)
      const tailLines = trailingAfter.map(formatMessageLine).filter(Boolean)
      const userTxt = targetUser ? extractText(targetUser.content).trim() : ''
      imagesSource = targetUser?.content

      const sections = []
      if (includeSystemInPrompt && systemText) {
        sections.push(`<instructions>\n${systemText}\n</instructions>`)
      }
      if (priorLines.length > 0) {
        sections.push(`[Conversation context]\n${priorLines.join('\n')}`)
      }
      if (pendingContext.length > 0) {
        sections.push(pendingContext.join('\n'))
      }
      if (userTxt) sections.push(userTxt)
      if (tailLines.length > 0) sections.push(tailLines.join('\n'))
      bodyText = sections.filter(Boolean).join('\n\n')
    } else {
      const sections = []
      if (includeSystemInPrompt && systemText) {
        sections.push(`[Updated instructions]\n${systemText}`)
      }
      if (pendingContext.length > 0) sections.push(pendingContext.join('\n'))
      const turnMsgs = freshSlice.filter(m => m?.role !== 'assistant' && m?.role !== 'tool')
      const turnWakingIdx = turnMsgs.findLastIndex(m => m?.role === 'user' && !isContextOnlySource(m.source))
      const lines = []
      for (let i = 0; i < turnMsgs.length; i += 1) {
        const m = turnMsgs[i]
        if (i === turnWakingIdx) {
          const txt = extractText(m.content).trim()
          if (txt) lines.push(txt)
          imagesSource = m.content
        } else {
          const line = formatMessageLine(m)
          if (line) lines.push(line)
        }
      }
      if (lines.length > 0) sections.push(lines.join('\n'))
      bodyText = sections.filter(Boolean).join('\n\n')
    }

    return { bodyText: bodyText || 'Continue.', imagesSource }
  }

  async function* pumpHandleQueue(live, signal, rollbackSnapshot, emitUsage) {
    let nextBlockIndex = 0
    let openBlockType = null
    let openBlockIndex = -1
    let openBlockText = ''
    let sawOutput = false
    let sawToolCall = false
    let usageAcc

    const flushOpenBlock = function* () {
      if (!openBlockType) return
      const block = openBlockType === 'reasoning'
        ? { type: 'reasoning', text: openBlockText }
        : { type: 'text', text: openBlockText }
      yield { type: 'block-end', index: openBlockIndex, block }
      openBlockType = null
      openBlockIndex = -1
      openBlockText = ''
    }

    const rollbackIfPreAnswer = () => {
      if (!sawOutput && !sawToolCall && rollbackSnapshot) {
        live.sentCount = rollbackSnapshot.sentCount
        live.promptHash = rollbackSnapshot.promptHash
        live.pendingContext = [...rollbackSnapshot.pendingContext]
      }
    }

    while (true) {
      const awaited = await raceNextWithAbort(live.handle.queue, signal)
      if (awaited.aborted) {
        yield* flushOpenBlock()
        gateLoopbackCalls(live, 'Turn aborted.')
        approvalDecisions.delete(live.dshSessionId)
        try { await live.handle?.cancel?.() } catch (err) { debug('cancel on abort failed', err) }
        if (Array.isArray(live.handle?.queue?.events)) live.handle.queue.events.length = 0
        settlePendingWaitersFailClosed(live, 'Turn aborted.')
        rollbackIfPreAnswer()
        live.scheduleIdle?.()
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Turn aborted.' } } }
        return
      }
      const ev = awaited.value
      if (!ev) continue
      live.lastActivityAt = Date.now()
      live.scheduleIdle?.()

      if (ev.type === 'init') {
        if (ev.sessionId) {
          live.cliSessionId = ev.sessionId
          await savePersistedCliSession?.(live.dshSessionId, {
            route: live.route,
            kind: live.kind,
            cliSessionId: ev.sessionId,
          })?.catch?.(err => debug('persisting claude init id failed', err))
        }
        continue
      }

      if (ev.type === 'compaction') {
        live.contextState.compactions += 1
        continue
      }

      if (ev.type === 'context') {
        if (typeof ev.context?.used === 'number') live.contextState.used = ev.context.used
        if (typeof ev.context?.size === 'number' && ev.context.size > 0) live.contextState.size = ev.context.size
        continue
      }

      if (ev.type === 'usage') {
        usageAcc = mergeUsage(usageAcc, ev.usage)
        if (typeof ev.context?.used === 'number') live.contextState.used = ev.context.used
        continue
      }

      if (ev.type === 'models') {
        onCatalogModelsChanged?.(live.route)
        continue
      }

      if (ev.type === 'status' || ev.type === 'activity') {
        continue
      }

      if (ev.type === 'thought') {
        if (openBlockType === 'text') yield* flushOpenBlock()
        if (openBlockType !== 'reasoning') {
          openBlockIndex = nextBlockIndex++
          openBlockType = 'reasoning'
          openBlockText = ''
          yield { type: 'block-start', index: openBlockIndex, blockType: 'reasoning' }
        }
        openBlockText += ev.text
        sawOutput = true
        yield { type: 'reasoning-delta', index: openBlockIndex, text: ev.text }
        continue
      }

      if (ev.type === 'text') {
        if (openBlockType === 'reasoning') yield* flushOpenBlock()
        if (openBlockType !== 'text') {
          openBlockIndex = nextBlockIndex++
          openBlockType = 'text'
          openBlockText = ''
          yield { type: 'block-start', index: openBlockIndex, blockType: 'text' }
        }
        openBlockText += ev.text
        sawOutput = true
        yield { type: 'text-delta', index: openBlockIndex, text: ev.text }
        continue
      }

      if (ev.type === 'mcp_call') {
        yield* flushOpenBlock()
        const idx = nextBlockIndex++
        const argsJson = JSON.stringify(ev.arguments ?? {})
        yield { type: 'block-start', index: idx, blockType: 'tool-call' }
        yield { type: 'block-end', index: idx, block: { type: 'tool-call', id: ev.callId, name: ev.name, arguments: argsJson } }
        sawToolCall = true
        if (emitUsage && usageAcc) yield { type: 'usage', usage: usageAcc }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }

      if (ev.type === 'permission') {
        const allowOnce = Array.isArray(ev.options)
          ? ev.options.find(o => o?.kind === 'allow_once' && o?.optionId)
          : undefined
        const denyOpt = Array.isArray(ev.options)
          ? ev.options.find(o => o?.kind === 'reject_once' || o?.kind === 'reject_always' || o?.optionId === 'deny' || o?.optionId === 'decline')
          : undefined
        const readOnlyNow = Boolean(ev.changes && isReadOnlySession?.(live.dshSessionId))
        if (!allowOnce || readOnlyNow) {
          ev.reply?.(denyOpt?.optionId ?? null)
          continue
        }
        const callId = `omb_perm_${randomUUID()}`
        live.pendingWaiters.set(callId, {
          kind: 'permission',
          allowOnceOptionId: allowOnce.optionId,
          denyOptionId: denyOpt?.optionId ?? null,
          changes: Boolean(ev.changes),
          reply: ev.reply,
        })
        yield* flushOpenBlock()
        const idx = nextBlockIndex++
        const argsJson = JSON.stringify({
          action: String(ev.action ?? 'CLI action'),
          ...(typeof ev.detail === 'string' && ev.detail ? { detail: ev.detail } : {}),
        })
        yield { type: 'block-start', index: idx, blockType: 'tool-call' }
        yield { type: 'block-end', index: idx, block: { type: 'tool-call', id: callId, name: APPROVAL_TOOL_NAME, arguments: argsJson } }
        sawToolCall = true
        if (emitUsage && usageAcc) yield { type: 'usage', usage: usageAcc }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }

      if (ev.type === 'done') {
        yield* flushOpenBlock()
        live.turnInFlight = false
        live.scheduleIdle?.()
        if (emitUsage && usageAcc) yield { type: 'usage', usage: usageAcc }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }

      if (ev.type === 'error') {
        yield* flushOpenBlock()
        live.turnInFlight = false
        settlePendingWaitersFailClosed(live, ev.message ?? 'Local CLI error')
        rollbackIfPreAnswer()
        const signInHint = signInFor(live.spec, live.executable, {
          platform,
          version: resolveVersionForBase?.(live.baseRoute ?? live.route),
        })
        const failure = ev.resumeMissing
          ? { code: 'LOCAL_AGENT_SESSION_LOST', message: ev.message || 'Local CLI session could not resume.' }
          : normalizeFailure(ev, signInHint)
        if (failure.code === 'LOCAL_AGENT_SESSION_LOST') {
          closeLiveSession(live)
        } else {
          live.scheduleIdle?.()
        }
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }

      if (ev.type === 'closed') {
        yield* flushOpenBlock()
        const wasInFlight = live.turnInFlight
        const resumeLost = Boolean(live.handle?.resumeMissing)
        closeLiveSession(live)
        rollbackIfPreAnswer()
        if (resumeLost) {
          yield {
            type: 'finish',
            reason: { kind: 'error', failure: { code: 'LOCAL_AGENT_SESSION_LOST', message: `${live.spec.name} conversation could not be resumed.` } },
          }
          return
        }
        if (wasInFlight) {
          yield {
            type: 'finish',
            reason: { kind: 'error', failure: { code: 'LOCAL_AGENT_EXIT', message: `${live.spec.name} exited unexpectedly.` } },
          }
          return
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
    }
  }

  async function runOneShotAsk(meta, { cwd, system, prompt, mode = 'read-only', signal } = {}) {
    if (!meta?.executable) {
      throw Object.assign(new Error(`${meta?.spec?.name ?? 'Local CLI'} executable is not available.`), { code: 'LOCAL_AGENT_MISSING' })
    }
    const kind = meta.spec.kind
    const engine = isPerSessionKind(kind)
      ? createPerSessionEngine(meta, { isProbe: false })
      : (kind === 'claude'
        ? new ClaudeEngine(meta.spec, meta.executable, getEngineDeps())
        : new AcpEngine(meta.spec, meta.executable, { ...getEngineDeps(), isProbe: true, cwd }))
    const extraEnv = extraEnvForMeta(meta)
    let handle
    try {
      if (kind === 'claude') {
        handle = await engine.open({ cwd, mode, system, mcp: undefined, extraEnv })
        await handle.send(prompt)
      } else if (kind === 'codex') {
        handle = await engine.open({ cwd, mode, ephemeral: true, instructions: system, mcp: undefined, extraEnv })
        await handle.send([{ type: 'text', text: prompt }])
      } else if (kind === 'pi') {
        handle = await engine.open({ cwd, mode, system, ephemeral: true, mcp: undefined, extraEnv })
        await handle.send(prompt)
      } else if (kind === 'muse') {
        handle = await engine.open({ cwd, mode, instructions: system, mcp: undefined, extraEnv })
        await handle.send([{ type: 'text', text: prompt }])
      } else if (kind === 'zcode') {
        handle = await engine.open({ cwd, mode, instructions: system, mcp: undefined, extraEnv })
        const fullPrompt = system ? `<instructions>\n${system}\n</instructions>\n\n${prompt}` : prompt
        await handle.send(fullPrompt)
      } else {
        handle = await engine.open({ cwd, mode, requiredPreset: mode, mcp: undefined, extraEnv })
        const fullPrompt = system ? `<instructions>\n${system}\n</instructions>\n\n${prompt}` : prompt
        await handle.send([{ type: 'text', text: fullPrompt }])
      }

      let outText = ''
      let usageAcc
      while (true) {
        const awaited = await raceNextWithAbort(handle.queue, signal)
        if (awaited.aborted) {
          await handle.cancel?.().catch(err => debug('ask cancel skipped', err))
          throw Object.assign(new Error('Aborted'), { code: 'ABORTED' })
        }
        const ev = awaited.value
        if (!ev) continue
        if (ev.type === 'text') outText += ev.text
        else if (ev.type === 'usage') usageAcc = mergeUsage(usageAcc, ev.usage)
        else if (ev.type === 'permission') {
          const deny = ev.options?.find(o => o?.kind === 'reject_once' || o?.optionId === 'deny' || o?.optionId === 'decline')
          ev.reply?.(deny?.optionId ?? null)
        } else if (ev.type === 'done') {
          return { text: outText, usage: usageAcc }
        } else if (ev.type === 'error') {
          throw Object.assign(new Error(ev.message ?? 'Ask failed'), { code: ev.code ?? 'LOCAL_AGENT_ERROR' })
        } else if (ev.type === 'closed') {
          if (outText) return { text: outText, usage: usageAcc }
          throw Object.assign(new Error('CLI closed before finishing'), { code: 'LOCAL_AGENT_EXIT' })
        }
      }
    } finally {
      try { await handle?.close?.() } catch (err) { debug('ask handle close skipped', err) }
      if (isPerSessionKind(kind) || kind === 'acp') {
        try { engine.dispose() } catch (err) { debug('ask engine dispose skipped', err) }
      }
    }
  }

  const adapter = {
    providerInfo(provider) {
      const meta = resolveRouteMeta?.(provider)
      const label = meta?.profile
        ? `${meta.spec.name} (${meta.profile.name})`
        : (meta?.spec?.name ?? provider)
      return { id: provider, name: label }
    },

    providerRetryPolicy(_provider) {
      return {
        mode: 'normal',
        maxRetries: 0,
        retryableCodes: ['TRANSPORT'],
        initialDelayMs: 500,
        maxDelayMs: 10_000,
        jitterRatio: 0.1,
      }
    },

    imageRequestPricing(_provider, _model) {
      return undefined
    },

    imageRequestTarget(_provider, _model, image) {
      return {
        width: image.width,
        height: image.height,
        maxImageBytes: image.bytes,
        imageTargetBytes: image.bytes,
      }
    },

    listModels(provider) {
      const meta = resolveRouteMeta?.(provider)
      const list = catalogForRoute(meta)
      const localInstalled = meta !== undefined ? Boolean(meta?.executable) : undefined
      return Promise.resolve(list.map(m => toModelInfo(m, undefined, provider, localInstalled)))
    },

    isRouteInstalled(provider) {
      const meta = resolveRouteMeta?.(provider)
      return meta !== undefined ? Boolean(meta?.executable) : undefined
    },

    resolveModel(provider, model, _signal) {
      const meta = resolveRouteMeta?.(provider)
      const list = catalogForRoute(meta)
      const matched = list.find(m => m.id === model) ?? { id: model, name: model }
      let liveSize
      for (const sess of liveSessions.values()) {
        if (sess.route === provider && Number.isInteger(sess.contextState?.size) && sess.contextState.size > 0) {
          liveSize = sess.contextState.size
          break
        }
      }
      return Promise.resolve(toModelInfo(matched, liveSize, provider))
    },

    async prepareCall(provider, model, signal) {
      return {
        model: await adapter.resolveModel(provider, model, signal),
        stream: opts => adapter.stream(opts),
      }
    },

    async *stream(options) {
      const meta = resolveRouteMeta?.(options?.provider)
      const signInCmd = signInFor(meta?.spec, meta?.executable, {
        platform,
        version: resolveVersionForBase?.(meta?.baseRoute ?? options?.provider),
      })
      if (!meta || !meta.executable) {
        const name = meta?.spec?.name ?? options?.provider ?? 'Local CLI'
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: 'LOCAL_AGENT_MISSING', message: `${name} CLI was not found on PATH.` },
          },
        }
        return
      }

      if (options?.purpose !== undefined) {
        try {
          const cwd = resolveCwdForSession?.(options.sessionId) ?? process.cwd()
          const system = extractSystemPrompt(options)
          const nonSystem = (options.messages ?? []).filter(m => m?.role !== 'system')
          const prompt = nonSystem.map(formatMessageLine).filter(Boolean).join('\n') || 'Continue.'
          const res = await runOneShotAsk(meta, { cwd, system, prompt, mode: 'read-only', signal: options.signal })
          yield { type: 'block-start', index: 0, blockType: 'text' }
          if (res.text) yield { type: 'text-delta', index: 0, text: res.text }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: res.text } }
          if (res.usage) yield { type: 'usage', usage: res.usage }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } catch (err) {
          debug('one-shot purpose ask failed', err)
          const failure = normalizeFailure(err, signInCmd)
          const kind = failure.code === 'ABORTED' ? 'aborted' : 'error'
          yield { type: 'finish', reason: { kind, failure } }
        }
        return
      }

      const sessionId = typeof options?.sessionId === 'string' && options.sessionId.length > 0
        ? options.sessionId
        : `ephem:${randomUUID()}`
      let live = liveSessions.get(sessionId)
      if (live && live.route !== options.provider) {
        closeLiveSession(live)
        liveSessions.delete(sessionId)
        live = undefined
      }
      if (!live) {
        live = {
          dshSessionId: sessionId,
          route: options.provider,
          baseRoute: meta.baseRoute,
          kind: meta.spec.kind,
          spec: meta.spec,
          executable: meta.executable,
          profile: meta.profile,
          cwd: resolveCwdForSession?.(sessionId) ?? process.cwd(),
          cliSessionId: undefined,
          engine: undefined,
          handle: undefined,
          ownedEngine: undefined,
          mcp: undefined,
          dead: false,
          pendingWaiters: new Map(),
          sentCount: 0,
          promptHash: undefined,
          pendingContext: [],
          latestTools: undefined,
          turnInFlight: false,
          lastActivityAt: Date.now(),
          resumeChecked: false,
          contextState: { used: undefined, size: undefined, compactions: 0, stale: false },
        }
        attachIdleScheduler(live)
        liveSessions.set(sessionId, live)
      }
      live.latestTools = options.tools

      const msgs = Array.isArray(options.messages) ? options.messages : []
      const nonSystem = msgs.filter(m => m?.role !== 'system')
      const trailingTools = []
      const trailingContextAfterTools = []
      let nonSystemIdx = nonSystem.length
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        const msg = msgs[i]
        if (msg?.role !== 'system') nonSystemIdx -= 1
        if (msg?.role === 'tool') {
          trailingTools.unshift(msg)
        } else if (isPostToolNonWakingMessage(msg)) {
          if (isContextOnlyMessage(msg) && !isSnapshotContextSource(msg.source) && nonSystemIdx >= live.sentCount) {
            trailingContextAfterTools.unshift(msg)
          }
        } else {
          break
        }
      }

      let settledAnyTool = false
      if (live.pendingWaiters.size > 0) {
        const sessionDecisions = approvalDecisions.get(sessionId)
        for (const tMsg of trailingTools) {
          const callId = tMsg.toolCallId ?? tMsg.source?.callId
          if (!callId || !live.pendingWaiters.has(callId)) continue
          const waiter = live.pendingWaiters.get(callId)
          live.pendingWaiters.delete(callId)
          settledAnyTool = true
          const toolText = extractText(tMsg.content)
          if (waiter.kind === 'mcp') {
            waiter.resolve({ text: toolText, isError: tMsg.isError === true })
          } else if (waiter.kind === 'permission') {
            const evidence = sessionDecisions?.get(callId)
            sessionDecisions?.delete(callId)
            const approved = tMsg.isError !== true
              && strictAllowDecision(toolText)
              && (evidence === undefined || evidence === 'allow')
              && (!waiter.changes || !isReadOnlySession?.(sessionId))
            waiter.reply(approved ? waiter.allowOnceOptionId : (waiter.denyOptionId ?? null))
          }
        }
        if (settledAnyTool) {
          live.sentCount = nonSystem.length
          for (const ctxMsg of trailingContextAfterTools) {
            const line = formatMessageLine(ctxMsg)
            if (line) live.pendingContext.push(line)
          }
        }
        if (live.pendingWaiters.size > 0) {
          settlePendingWaitersFailClosed(live, 'Tool call not answered by tool result.')
          if (!settledAnyTool) {
            closeLiveSession(live)
            if (!live.cliSessionId) live.sentCount = 0
          }
        }
      }

      let rollbackSnapshot = null

      try {
        if (!live.turnInFlight || !live.handle || !settledAnyTool) {
          const rawSystemText = extractSystemPrompt(options)
          const systemText = (live.kind === 'acp' || live.kind === 'pi' || live.kind === 'muse' || live.kind === 'zcode')
            ? withBridgeRules(rawSystemText, live.spec)
            : rawSystemText
          const nextHash = sha256(systemText)
          const prevSentCount = live.sentCount
          const prevPromptHash = live.promptHash
          const prevPending = [...live.pendingContext]
          rollbackSnapshot = { sentCount: prevSentCount, promptHash: prevPromptHash, pendingContext: prevPending }

          const mode = isReadOnlySession?.(sessionId) ? 'read-only' : (resolveModeForSession?.(sessionId) ?? 'workspace-write')
          const extraEnv = extraEnvForMeta(meta)
          const firstOpen = !live.handle

          if (firstOpen) {
            live.dead = false
            const persisted = getPersistedCliSession?.(sessionId)
            const persistedCliId = persisted && persisted.route === options.provider ? persisted.cliSessionId : undefined
            const mcpTools = allowedMcpTools(live)
            if (mcpTools.length > 0 || typeof toolsForSession === 'function') {
              const handleMcpCall = ({ name, arguments: toolArgs, admissionEpoch }) => {
                const gated = loopbackGateError(live, admissionEpoch)
                if (gated !== undefined) return Promise.resolve(gated)
                const list = allowedMcpTools(live)
                const bare = bareToolName(name)
                const matched = list.find(t => t.name === name || bareToolName(t.name) === bare)
                if (!matched || matched.name === APPROVAL_TOOL_NAME) {
                  return Promise.resolve({ isError: true, text: `Tool "${String(name ?? '')}" is not available in this Bot session.` })
                }
                const callId = `omb_mcp_${randomUUID()}`
                return new Promise((resolveCall) => {
                  live.pendingWaiters.set(callId, { kind: 'mcp', resolve: resolveCall })
                  live.handle?.queue?.push({ type: 'mcp_call', callId, name: matched.name, arguments: toolArgs ?? {} })
                })
              }
              if (live.mcp && !live.mcp.closed) {
                live.mcp.rebind(() => allowedMcpTools(live), handleMcpCall)
              } else {
                live.mcp = new LoopbackMcp(
                  () => allowedMcpTools(live),
                  handleMcpCall,
                  { serverName: MCP_SERVER_NAME },
                )
                await live.mcp.listen()
              }
            }

            const engine = getOrCreateRouteEngine(meta)
            live.engine = engine
            if (isPerSessionKind(meta.spec.kind)) live.ownedEngine = engine

            const mcpCreds = live.mcp ? { url: live.mcp.url, token: live.mcp.token, server: live.mcp } : undefined
            if (meta.spec.kind === 'claude') {
              live.handle = await engine.open({
                cwd: live.cwd,
                model: options.model,
                mode,
                system: systemText,
                ...(persistedCliId ? { resumeId: persistedCliId } : {}),
                mcp: mcpCreds,
                extraEnv,
              })
            } else if (meta.spec.kind === 'codex') {
              live.handle = await engine.open({
                cwd: live.cwd,
                model: options.model,
                mode,
                ...(persistedCliId ? { resumeId: persistedCliId, resumeOnly: true } : {}),
                instructions: systemText,
                mcp: mcpCreds,
                extraEnv,
              })
              live.cliSessionId = live.handle.id
              await savePersistedCliSession?.(sessionId, { route: live.route, kind: 'codex', cliSessionId: live.cliSessionId })
            } else if (meta.spec.kind === 'pi') {
              live.handle = await engine.open({
                cwd: live.cwd,
                model: options.model,
                effort: options.reasoningEffort,
                mode,
                system: systemText,
                ...(persistedCliId ? { resumeId: persistedCliId, resumeOnly: true } : {}),
                mcp: mcpCreds,
                extraEnv,
              })
              if (live.handle.id) {
                live.cliSessionId = live.handle.id
                await savePersistedCliSession?.(sessionId, { route: live.route, kind: 'pi', cliSessionId: live.cliSessionId })
              }
            } else if (meta.spec.kind === 'muse') {
              live.handle = await engine.open({
                cwd: live.cwd,
                model: options.model,
                effort: options.reasoningEffort,
                mode,
                ...(persistedCliId ? { resumeId: persistedCliId, resumeOnly: true } : {}),
                instructions: systemText,
                mcp: mcpCreds,
                extraEnv,
              })
              if (live.handle.id) {
                live.cliSessionId = live.handle.id
                await savePersistedCliSession?.(sessionId, { route: live.route, kind: 'muse', cliSessionId: live.cliSessionId })
              }
            } else if (meta.spec.kind === 'zcode') {
              live.handle = await engine.open({
                cwd: live.cwd,
                model: options.model,
                effort: options.reasoningEffort,
                mode,
                ...(persistedCliId ? { resumeId: persistedCliId, resumeOnly: true } : {}),
                instructions: systemText,
                mcp: mcpCreds,
                extraEnv,
              })
              if (live.handle.id) {
                live.cliSessionId = live.handle.id
                await savePersistedCliSession?.(sessionId, { route: live.route, kind: 'zcode', cliSessionId: live.cliSessionId })
              }
            } else {
              live.handle = await engine.open({
                cwd: live.cwd,
                model: options.model,
                effort: options.reasoningEffort,
                mode,
                requiredPreset: mode === 'read-only' ? 'read-only' : undefined,
                ...(options?.signal ? { signal: options.signal } : {}),
                ...(persistedCliId ? { resumeId: persistedCliId, resumeOnly: true } : {}),
                mcp: mcpCreds,
                extraEnv,
              })
              live.cliSessionId = live.handle.id
              await savePersistedCliSession?.(sessionId, { route: live.route, kind: 'acp', cliSessionId: live.cliSessionId })
            }
            live.scheduleIdle?.()
          }

          let includeSystemInPrompt = false
          const promptChanged = prevPromptHash !== undefined && prevPromptHash !== nextHash
          if (firstOpen && (live.kind === 'acp' || live.kind === 'zcode') && systemText) {
            includeSystemInPrompt = true
          } else if (promptChanged) {
            if (live.kind === 'codex' && typeof live.handle.injectDeveloper === 'function') {
              const inj = await live.handle.injectDeveloper(systemText)
              if (inj?.unsupported) includeSystemInPrompt = true
            } else if (systemText) {
              includeSystemInPrompt = true
            }
          }

          const firstTurn = prevSentCount === 0
          const { bodyText, imagesSource } = buildTurnText({
            messages: msgs,
            nonSystem,
            firstTurn,
            resumed: Boolean(live.handle?.resumed),
            sentCount: prevSentCount,
            systemText,
            pendingContext: live.pendingContext,
            includeSystemInPrompt,
          })
          const images = await extractImages(imagesSource, readAttachmentBytes)

          live.sentCount = nonSystem.length
          live.promptHash = nextHash
          live.pendingContext = []
          live.turnInFlight = true
          live.lastActivityAt = Date.now()

          if (live.kind === 'claude') {
            if (live.handle.resumeMissing || live.handle.closed) {
              closeLiveSession(live)
              if (rollbackSnapshot) {
                live.sentCount = rollbackSnapshot.sentCount
                live.promptHash = rollbackSnapshot.promptHash
                live.pendingContext = [...rollbackSnapshot.pendingContext]
              }
              live.turnInFlight = false
              yield {
                type: 'finish',
                reason: { kind: 'error', failure: { code: 'LOCAL_AGENT_SESSION_LOST', message: 'Claude CLI conversation could not be resumed.' } },
              }
              return
            }
            live.handle.send(bodyText, images, { onBeforeSend: () => openLoopbackCalls(live) })
          } else if (live.kind === 'codex') {
            const input = [
              { type: 'text', text: bodyText },
              ...images.map(img => ({ type: 'image', url: `data:${img.mimeType};base64,${img.data}` })),
            ]
            await live.handle.send(input, { effort: options.reasoningEffort, onBeforeSend: () => openLoopbackCalls(live) })
          } else if (live.kind === 'pi') {
            await live.handle.send(bodyText, images, { effort: options.reasoningEffort, onBeforeSend: () => openLoopbackCalls(live) })
          } else if (live.kind === 'muse') {
            const parts = [
              { type: 'text', text: bodyText },
              ...images.map(img => ({ type: 'image', mediaType: img.mimeType, base64Data: img.data })),
            ]
            await live.handle.send(parts, { effort: options.reasoningEffort, onBeforeSend: () => openLoopbackCalls(live) })
          } else if (live.kind === 'zcode') {
            await live.handle.send(bodyText, images, { model: options.model, effort: options.reasoningEffort, onBeforeSend: () => openLoopbackCalls(live) })
          } else {
            const blocks = [
              { type: 'text', text: bodyText },
              ...images.map(img => ({ type: 'image', mimeType: img.mimeType, data: img.data })),
            ]
            // Intentionally kick off `session/prompt` without awaiting completion before consuming events
            void live.handle.send(blocks, { onBeforeSend: () => openLoopbackCalls(live) })
          }
        }

        yield* pumpHandleQueue(live, options?.signal, rollbackSnapshot, true)
      } catch (err) {
        debug('stream turn failed', err)
        if (rollbackSnapshot) {
          live.sentCount = rollbackSnapshot.sentCount
          live.promptHash = rollbackSnapshot.promptHash
          live.pendingContext = [...rollbackSnapshot.pendingContext]
        }
        live.turnInFlight = false
        const failure = normalizeFailure(err, signInCmd)
        if (failure.code === 'LOCAL_AGENT_SESSION_LOST' || !live.handle) closeLiveSession(live)
        const kind = failure.code === 'ABORTED' ? 'aborted' : 'error'
        yield { type: 'finish', reason: { kind, failure } }
      }
    },

    async ask(sessionOrBot, opts = {}) {
      const route = opts.route
      const meta = resolveRouteMeta?.(route)
      const cwd = opts.cwd ?? resolveCwdForSession?.(opts.sessionId ?? sessionOrBot) ?? process.cwd()
      const effectivePrompt = typeof opts.promptForRoute === 'function'
        ? opts.promptForRoute(route)
        : opts.prompt
      const res = await runOneShotAsk(meta, {
        cwd,
        system: opts.system,
        prompt: effectivePrompt,
        mode: 'read-only',
        signal: opts.signal,
      })
      return res.text
    },

    async compact(sessionId, signal) {
      const live = liveSessions.get(sessionId)
      if (!live?.handle || typeof live.handle.compact !== 'function') return undefined
      if (live.turnInFlight) throw Object.assign(new Error('Session turn is active'), { code: 'busy' })
      live.turnInFlight = true
      let compacted = false
      const events = []
      try {
        if (live.kind === 'acp') {
          void live.handle.compact()
        } else {
          await live.handle.compact()
        }
        for await (const chunk of pumpHandleQueue(live, signal, null, false)) {
          events.push(chunk)
          if (chunk.type === 'finish' && chunk.reason?.kind === 'stop') {
            compacted = true
            break
          }
          if (chunk.type === 'finish') {
            const msg = chunk.reason?.failure?.message ?? 'CLI compaction failed'
            throw Object.assign(new Error(msg), { code: chunk.reason?.failure?.code ?? 'LOCAL_AGENT_ERROR' })
          }
        }
      } finally {
        live.turnInFlight = false
      }
      if (compacted && live.contextState.compactions === 0) {
        live.contextState.compactions = 1
      }
      return { compacted, compactions: live.contextState.compactions, events }
    },

    async note(sessionId, prompt, signal) {
      const live = liveSessions.get(sessionId)
      if (!live?.handle || live.turnInFlight) return ''
      live.turnInFlight = true
      try {
        if (live.kind === 'claude' || live.kind === 'pi' || live.kind === 'zcode') {
          await live.handle.send(prompt)
        } else if (live.kind === 'codex' || live.kind === 'muse') {
          await live.handle.send([{ type: 'text', text: prompt }])
        } else {
          void live.handle.send([{ type: 'text', text: prompt }])
        }
        let text = ''
        for await (const chunk of pumpHandleQueue(live, signal, null, false)) {
          if (chunk.type === 'text-delta') text += chunk.text
          if (chunk.type === 'finish') break
        }
        return text.trim()
      } finally {
        live.turnInFlight = false
      }
    },

    notifyToolsChanged(sessionId) {
      const live = liveSessions.get(sessionId)
      live?.mcp?.notifyToolsChanged?.()
    },

    contextOf(sessionId) {
      const live = liveSessions.get(sessionId)
      return live ? { ...live.contextState } : undefined
    },

    activityOf(sessionId) {
      const live = liveSessions.get(sessionId)
      if (!live) return undefined
      return {
        active: Boolean(live.turnInFlight),
        lastActivityAt: live.lastActivityAt ?? 0,
      }
    },

    hasWarmSession(sessionId) {
      const live = liveSessions.get(String(sessionId))
      return Boolean(live && !live.dead && live.handle && !live.handle.closed && !hasUnackedCancel(live))
    },

    recordApprovalDecision,
    approvalEvidence,

    forgetSession(sessionId) {
      const live = liveSessions.get(sessionId)
      if (live) {
        closeLiveSession(live)
        liveSessions.delete(sessionId)
      }
    },

    closeAll() {
      for (const live of liveSessions.values()) closeLiveSession(live)
      liveSessions.clear()
      for (const eng of sharedEngines.values()) {
        try { eng.dispose?.() } catch (err) { debug('engine dispose skipped', err) }
      }
      sharedEngines.clear()
      for (const eng of perSessionEngines) {
        try { eng.dispose?.() } catch (err) { debug('per-session engine dispose skipped', err) }
      }
      perSessionEngines.clear()
    },
  }

  return adapter
}
