/**
 * Generic ACP stdio JSON-RPC driver supporting 27 built-in CLIs and custom `local-acp-<id>`.
 * Handles `initialize`, HTTP -> stdio -> none MCP fallback ladder (with standalone `0o700` ASAR
 * extraction for `mcp-stdio.js`), `session/new` / `session/load`, `session/set_config_option` +
 * legacy fallbacks, `cwdPerProcess` coordination (Antigravity), permission bridging, and catalog probing.
 */
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { EventQueue, JsonRpcPeer, wireProcess } from '../../vendor/local-agents/jsonrpc.js'
import { MCP_SERVER_NAME, acpModeCandidates, isMetaToolCall, sortEfforts } from './engines.js'
import { cleanEnv, launchOf, probeEnv, runProbeCommand, terminateChild } from './discover.js'

const INIT_TIMEOUT_MS = 30_000
const START_TIMEOUT_MS = 60_000
const CONTROL_TIMEOUT_MS = 15_000
const CANCEL_ACK_TIMEOUT_MS = 3_000
const CHANGE_KINDS = new Set(['edit', 'delete', 'move', 'execute'])
const AUTH_ERROR_RE = /not signed in|not logged in|login required|unauthorized|authentication/i
const AUTH_CODE_RE = /^(?:auth[-_]failed|unauthorized|unauthenticated|authentication[-_]failed|not[-_]logged[-_]in|local[-_]agent[-_]signin)$/i
const TIMEOUT_ERROR_RE = /timed out|timeout/i
const EMPTY_MODEL_CATALOG = Symbol('empty model catalog')
export const DEFAULT_CATALOG_RETRY_DELAYS_MS = Object.freeze([500, 1_500])

function isModelAuthError(error) {
  const upstream = [error, error?.data, error?.data?.error]
  return upstream.some(info => AUTH_ERROR_RE.test(String(info?.message ?? info?.detail ?? '')) || AUTH_CODE_RE.test(info?.code ?? ''))
}

function normalizeCatalogRetryDelays(catalogRetryDelaysMs, catalogRetryDelayMs) {
  if (Array.isArray(catalogRetryDelaysMs)) {
    return catalogRetryDelaysMs.map(ms => (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : 0))
  }
  if (catalogRetryDelayMs !== undefined) {
    return [typeof catalogRetryDelayMs === 'number' && Number.isFinite(catalogRetryDelayMs) && catalogRetryDelayMs >= 0 ? catalogRetryDelayMs : 0]
  }
  return [...DEFAULT_CATALOG_RETRY_DELAYS_MS]
}

const openingClosed = name => Object.assign(new Error(`${name} session closed while opening`), { code: 'LOCAL_AGENT_EXIT' })

const LITERAL_COGNITION_PREFIX_RE = new RegExp(`^mcp__${MCP_SERVER_NAME}__[^\\r\\n]+$`)
const LITERAL_TOOL_PREFIX_RE = new RegExp(`^(?:mcp__${MCP_SERVER_NAME}__|mcp_${MCP_SERVER_NAME}_(?![0-9a-fA-F]{8,}_)|${MCP_SERVER_NAME}(?:__|:|/))[^\\r\\n]+$`)
const FINGERPRINTED_SERVER_PATTERN = `${MCP_SERVER_NAME}_(?:[0-9a-f]{12}|[0-9a-f]{8})`
const FINGERPRINTED_SERVER_RE = new RegExp(`^${FINGERPRINTED_SERVER_PATTERN}$`)
const FINGERPRINTED_TOOL_PREFIX_RE = new RegExp(`^(?:mcp__(${FINGERPRINTED_SERVER_PATTERN})__|mcp_(${FINGERPRINTED_SERVER_PATTERN})_|(${FINGERPRINTED_SERVER_PATTERN})(?:__|:|/))([^\\r\\n]+)$`)
const isFingerprintedServer = value => typeof value === 'string' && FINGERPRINTED_SERVER_RE.test(value)
const generateMcpServerName = () => `${MCP_SERVER_NAME}_${randomBytes(6).toString('hex')}`
const nonEmptyStrings = (...values) => values.filter(value => typeof value === 'string' && value !== '')
const uniqueNonEmpty = (...values) => {
  const found = nonEmptyStrings(...values)
  if (found.length === 0) return undefined
  const first = found[0]
  return found.every(value => value === first) ? first : null
}
const normalizeExpectedAliases = (expectedAliases) => {
  if (expectedAliases === undefined || expectedAliases === null) return undefined
  const items = expectedAliases instanceof Set ? expectedAliases : Array.isArray(expectedAliases) ? expectedAliases : undefined
  if (items === undefined) return undefined
  const exact = new Set()
  for (const alias of items) {
    if (isFingerprintedServer(alias)) exact.add(alias)
  }
  return exact.size > 0 ? exact : undefined
}
const hasAllowedTool = (allowedTools, toolName) => {
  if (typeof toolName !== 'string' || toolName === '') return false
  if (allowedTools instanceof Set) return allowedTools.has(toolName)
  if (Array.isArray(allowedTools)) return allowedTools.includes(toolName)
  return false
}
const inputOf = call => (call?.rawInput !== null && typeof call?.rawInput === 'object' ? call.rawInput : {})
const metaServerNames = call => nonEmptyStrings(call?._meta?.mcpServer, call?._meta?.serverName)
const secondaryServerNames = (call, input) => nonEmptyStrings(
  input.providerIdentifier,
  input.serverName,
  input.mcpServer,
  call?._meta?.mcpServer,
  call?._meta?.serverName,
)
const callMcpServerNames = (call, input, args) => nonEmptyStrings(
  input.ServerName,
  args.ServerName,
  input.providerIdentifier,
  input.serverName,
  input.mcpServer,
  args.providerIdentifier,
  args.serverName,
  args.mcpServer,
  call?._meta?.mcpServer,
  call?._meta?.serverName,
)
const callMcpToolNames = (input, args) => nonEmptyStrings(
  input.ToolName,
  input.toolName,
  args.ToolName,
  args.toolName,
)
const isLiteralOwnCall = (call, input, args, name) => {
  if (name === 'call_mcp_tool') {
    const serverNames = callMcpServerNames(call, input, args)
    return serverNames.length > 0 && serverNames.every(value => value === MCP_SERVER_NAME)
  }
  const secondary = secondaryServerNames(call, input)
  if (secondary.some(value => value !== MCP_SERVER_NAME)) return false
  const titleHead = typeof call?.title === 'string' ? call.title.trim() : ''
  return secondary.includes(MCP_SERVER_NAME)
    || LITERAL_COGNITION_PREFIX_RE.test(String(call?._meta?.['cognition.ai/toolName'] ?? ''))
    || LITERAL_COGNITION_PREFIX_RE.test(String(call?._meta?.['cognition.ai/permissionRule'] ?? ''))
    || LITERAL_TOOL_PREFIX_RE.test(name)
    || LITERAL_TOOL_PREFIX_RE.test(titleHead)
}
const isFingerprintedOwnCall = (call, input, args, name, expectedAliases, allowedTools) => {
  if (CHANGE_KINDS.has(call?.kind)) return false
  const isExpectedAlias = value => typeof value === 'string' && expectedAliases.has(value)
  const prefixed = FINGERPRINTED_TOOL_PREFIX_RE.exec(name)
  if (prefixed !== null) {
    const serverName = prefixed[1] ?? prefixed[2] ?? prefixed[3]
    const target = prefixed[4]
    if (!isExpectedAlias(serverName)) return false
    const serverNames = callMcpServerNames(call, input, args)
    if (serverNames.some(value => value !== serverName)) return false
    return hasAllowedTool(allowedTools, target)
  }
  if (name === 'call_mcp_tool') {
    const serverName = uniqueNonEmpty(...callMcpServerNames(call, input, args))
    if (!isExpectedAlias(serverName)) return false
    const target = uniqueNonEmpty(...callMcpToolNames(input, args))
    return hasAllowedTool(allowedTools, target)
  }
  if (name === '') return false
  const serverName = uniqueNonEmpty(...metaServerNames(call))
  if (!isExpectedAlias(serverName)) return false
  if (callMcpServerNames(call, input, args).some(value => value !== serverName)) return false
  if (callMcpToolNames(input, args).some(value => value !== name)) return false
  return hasAllowedTool(allowedTools, name)
}

const EXPLICIT_SERVER_PREFIX_RE = new RegExp(`^(?:mcp__[^\\s:/]+__|mcp_${MCP_SERVER_NAME}_[0-9a-fA-F]{8,}_|[^\\s:/]+(?:__|:|/))`)
const NON_LITERAL_SERVER_TOKEN_RE = new RegExp(
  `^(?:mcp__${MCP_SERVER_NAME}_[^_\\s:/]|mcp_${MCP_SERVER_NAME}_(?:[0-9a-fA-F]{8,}(?:_|$)|[^_\\s:/][^\\s:/]*(?:__|:|/))|${MCP_SERVER_NAME}_[^_\\s:/])`,
  'i',
)
const LITERAL_SERVER_TOKEN_RE = new RegExp(`^(?:mcp(?:__|_)[^\\s]*${MCP_SERVER_NAME}|${MCP_SERVER_NAME}(?:__|:|/))`, 'i')

const isBoundAliasTitle = (token, ownOpts) => {
  const exactAliases = normalizeExpectedAliases(ownOpts?.expectedAliases)
  if (exactAliases === undefined) return false
  const prefixed = FINGERPRINTED_TOOL_PREFIX_RE.exec(token)
  if (prefixed === null) return false
  const serverName = prefixed[1] ?? prefixed[2] ?? prefixed[3]
  const target = prefixed[4].split(/[(\s]/, 1)[0]
  return exactAliases.has(serverName) && hasAllowedTool(ownOpts?.allowedTools, target)
}
const isExternalServerToken = (token, ownOpts, { allowBoundTitle = false } = {}) => {
  if (typeof token !== 'string' || token === '') return false
  const rejectLiteral = ownOpts?.rejectLiteralServer === true || ownOpts?.expectedAliases !== undefined
  if (allowBoundTitle && isBoundAliasTitle(token, ownOpts)) return false
  if (NON_LITERAL_SERVER_TOKEN_RE.test(token)) return true
  return rejectLiteral && LITERAL_SERVER_TOKEN_RE.test(token)
}

export const hasExplicitExternalServer = (call, ownOpts) => {
  const input = inputOf(call)
  const args = call?.args !== null && typeof call?.args === 'object' ? call.args : {}
  const name = String(call?.name ?? call?.toolName ?? '')
  const nameHead = name.trim().split(/\s+/)[0] ?? ''
  const titleHead = String(call?.title ?? '').trim().split(/\s+/)[0] ?? ''
  const hasServerMeta = callMcpServerNames(call, input, args).length > 0
  const hasStructuredIdentity = name !== '' || hasServerMeta
  const changeKind = CHANGE_KINDS.has(call?.kind)
  return EXPLICIT_SERVER_PREFIX_RE.test(name)
    || isExternalServerToken(nameHead, ownOpts)
    || isExternalServerToken(titleHead, ownOpts, { allowBoundTitle: !hasStructuredIdentity && !changeKind })
    || hasServerMeta
}

export const ownToolCall = (call, { expectedAliases, allowedTools, rejectLiteralServer } = {}) => {
  if (!call || typeof call !== 'object') return false
  const resolvedName = uniqueNonEmpty(call?.name, call?.toolName)
  if (resolvedName === null) return false
  const name = resolvedName ?? ''
  const input = inputOf(call)
  const args = call?.args !== null && typeof call?.args === 'object' ? call.args : {}
  const blockLiteral = rejectLiteralServer === true || expectedAliases !== undefined
  if (!blockLiteral && isLiteralOwnCall(call, input, args, name)) return true
  const exactAliases = normalizeExpectedAliases(expectedAliases)
  if (exactAliases === undefined) return false
  return isFingerprintedOwnCall(call, input, args, name, exactAliases, allowedTools)
}

let extractedStdioPath
let extractedStdioDir

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[acp]: ${msg}`, err?.message ?? err)
  }
}

export function extractStdioBridgePath(
  bundled = fileURLToPath(new URL('../../vendor/local-agents/mcp-stdio.js', import.meta.url)),
  { readFn = readFileSync, cache = true } = {},
) {
  if (!/\.asar[\\/]/u.test(bundled)) return bundled
  if (cache && extractedStdioPath) return extractedStdioPath
  const dir = mkdtempSync(join(tmpdir(), 'omb-mcp-'))
  chmodSync(dir, 0o700)
  const target = join(dir, 'mcp-stdio.mjs')
  writeFileSync(target, readFn(bundled, 'utf8'), { flag: 'wx', mode: 0o600 })
  if (cache) {
    extractedStdioDir = dir
    extractedStdioPath = target
  }
  process.once('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch (err) {
      debug('stdio bridge cleanup skipped', err)
    }
  })
  return target
}

function getStdioBridgePath() {
  return extractStdioBridgePath()
}

function isAnonymousMcpPlaceholder(call, ownOpts) {
  if (ownToolCall(call, ownOpts)) return false
  const title = String(call?.title ?? '').trim().toLowerCase()
  return (title === 'mcp: tool' || title === 'mcp tool') && !call.rawInput && !call.toolName
}

function describeCall(call) {
  const raw = call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {}
  const title = String(call.title ?? call.toolName ?? call.kind ?? 'CLI action').trim()
  if (typeof raw.command === 'string' && raw.command.trim()) return `Run ${raw.command.trim()}`
  if (typeof raw.path === 'string' && raw.path.trim()) return `${title} ${raw.path.trim()}`
  return title
}

function stripEffortSuffix(id) {
  const m = /^(.+?)-(minimal|low|medium|high|xhigh|max|off|none)$/i.exec(id)
  return m ? { base: m[1], effort: m[2].toLowerCase() } : null
}

export function normalizeAcpModels(configOptions = [], modelsPayload = undefined, fallbackList = []) {
  const out = new Map()
  const addModel = (id, name, extra = {}) => {
    if (!id || typeof id !== 'string') return
    const prev = out.get(id)
    out.set(id, {
      id,
      name: typeof name === 'string' && name.trim() ? name.trim() : (prev?.name ?? id),
      ...(prev ?? {}),
      ...extra,
    })
  }

  const opts = Array.isArray(configOptions) ? configOptions : []
  const modelOpt = opts.find(o => o?.category === 'model' || o?.id === 'model')
  const rawChoices = Array.isArray(modelOpt?.options)
    ? modelOpt.options.flatMap(g => (Array.isArray(g?.options) ? g.options : [g]))
    : []
  const thoughtOpt = opts.find(o => o?.category === 'thought_level' || o?.id === 'thought_level' || o?.id === 'reasoning_effort')
  const globalEfforts = Array.isArray(thoughtOpt?.options)
    ? sortEfforts(thoughtOpt.options.map(o => ({ id: o.value ?? o.id, name: o.name ?? o.value ?? o.id })).filter(e => e.id))
    : []

  for (const choice of rawChoices) {
    const id = choice?.value ?? choice?.id
    if (!id) continue
    const metaEfforts = Array.isArray(choice._meta?.reasoningEfforts)
      ? sortEfforts(choice._meta.reasoningEfforts.map(e => (typeof e === 'string' ? { id: e, name: e } : { id: e.id, name: e.name ?? e.id })).filter(e => e.id))
      : undefined
    addModel(id, choice.name ?? choice.label ?? id, {
      ...(typeof choice.description === 'string' && choice.description ? { description: choice.description } : {}),
      ...(metaEfforts?.length ? { reasoning: { efforts: metaEfforts } } : (globalEfforts.length ? { reasoning: { efforts: globalEfforts } } : {})),
    })
  }

  const directModels = Array.isArray(modelsPayload?.availableModels)
    ? modelsPayload.availableModels
    : (Array.isArray(modelsPayload) ? modelsPayload : [])
  for (const m of directModels) {
    if (m?.modelId || m?.id) {
      const id = m.modelId ?? m.id
      addModel(id, m.name ?? id, { ...(m.description ? { description: m.description } : {}) })
    }
  }
  for (const m of Array.isArray(fallbackList) ? fallbackList : []) {
    addModel(m.id ?? m, m.name ?? m.id ?? m, typeof m === 'object' ? m : {})
  }

  // Collapse `<base>-<tier>` pairs if multiple tiers exist for same base
  const grouped = new Map()
  for (const entry of out.values()) {
    const split = stripEffortSuffix(entry.id)
    if (split) {
      const arr = grouped.get(split.base) ?? []
      arr.push({ ...entry, tier: split.effort })
      grouped.set(split.base, arr)
    }
  }
  for (const [base, items] of grouped) {
    if (items.length >= 2 || out.has(base)) {
      const baseEntry = out.get(base) ?? { id: base, name: items[0].name.replace(/\s*\([^)]+\)\s*$/u, '').trim() || base }
      const existingEfforts = baseEntry.reasoning?.efforts ?? []
      const tierMap = new Map(existingEfforts.map(e => [e.id, e]))
      for (const it of items) {
        if (!tierMap.has(it.tier)) tierMap.set(it.tier, { id: it.tier, name: it.tier })
        out.delete(it.id)
      }
      baseEntry.reasoning = { efforts: sortEfforts([...tierMap.values()]) }
      out.set(base, baseEntry)
    }
  }

  return [...out.values()]
}

export function parseModelListing(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/u).map(l => l.trim()).filter(Boolean)
  const items = []
  const seen = new Set()
  const push = (id, name) => {
    const cleanId = String(id ?? '').trim()
    if (!cleanId || cleanId.startsWith('-') || cleanId.endsWith('…') || seen.has(cleanId)) return
    seen.add(cleanId)
    const cleanName = String(name ?? '').trim()
    items.push({ id: cleanId, name: cleanName || cleanId })
  }
  for (const line of lines) {
    if (/^(?:id|model|available|--|─|═|\{|\[|\}|\]|")/i.test(line)) continue
    const token = /^([a-z0-9][a-z0-9._:/-]{1,120})(?:\s+[-–|:]\s*(.+)|\s{2,}(.+))?$/iu.exec(line)
    if (token) {
      push(token[1], token[2] ?? token[3] ?? token[1])
      continue
    }
    const paren = /^(.+?)\s+\(([^()\s]+)\)$/u.exec(line)
    if (paren) {
      const id = paren[2]
      const label = paren[1].trim()
      if (!id.endsWith('…') && !id.startsWith('-')) {
        push(id, label)
      }
    }
  }
  return items
}

class AcpWorker {
  constructor(spec, executable, deps = {}) {
    this.spec = spec
    this.executable = executable
    this.spawnChild = deps.spawnChild ?? spawn
    this.stdioBridgePath = deps.stdioBridgePath ?? getStdioBridgePath
    this.mcpServerNameForSession = deps.mcpServerNameForSession
    this.cancelAckTimeoutMs = deps.cancelAckTimeoutMs ?? CANCEL_ACK_TIMEOUT_MS
    this.isProbe = deps.isProbe === true
    this.sessions = new Map()
    this.caps = { mcpMode: undefined, close: false, image: true }
    this.catalog = deps.sharedCatalog ?? { models: [], updatedAt: 0, hasModelConfig: false }
    this.writeEpoch = 0
    this.child = undefined
    this.peer = undefined
    this.initPromise = undefined
    this.lastCwd = deps.cwd
    this.retired = false
  }

  invalidateEpoch() {
    this.writeEpoch += 1
  }

  async ensurePeer(cwd, extraEnv = {}) {
    if (this.retired) throw openingClosed(this.spec.name)
    if (this.peer && this.child && this.child.exitCode === null) {
      await this.initPromise
      return this.peer
    }
    const baseArgs = Array.isArray(this.spec.args) ? this.spec.args : []
    const env = this.isProbe
      ? probeEnv({ ...(this.spec.env ?? {}), ...extraEnv })
      : cleanEnv({ ...(this.spec.env ?? {}), ...extraEnv })
    const useProbeGroup = this.isProbe && process.platform !== 'win32'
    const launch = launchOf(this.executable, baseArgs)
    const child = this.spawnChild(launch.file, launch.args, {
      ...(cwd ? { cwd } : {}),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: useProbeGroup,
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    await new Promise((resolveSpawn, rejectSpawn) => {
      const onError = (err) => rejectSpawn(err)
      child.once('error', onError)
      child.once('spawn', () => {
        child.removeListener('error', onError)
        resolveSpawn()
      })
    })
    if (this.retired) {
      terminateChild(child, { processGroup: useProbeGroup, forceKillAfterMs: this.isProbe ? 1_000 : 5_000 })
      throw openingClosed(this.spec.name)
    }
    const peer = new JsonRpcPeer((msg) => {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(msg)}\n`)
      }
    })
    wireProcess(child, peer)
    this.child = child
    this.peer = peer
    this.lastCwd = cwd

    let stderrBuf = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => { stderrBuf = (stderrBuf + chunk).slice(-8192) })
    peer.notificationHandler = (method, params) => this.onNotice(method, params)
    peer.requestHandler = (method, params) => this.onRequest(method, params)

    child.once('close', (code) => {
      const err = Object.assign(new Error(stderrBuf.trim() || `ACP exited (${code ?? 'signal'})`), { code: 'LOCAL_AGENT_EXIT' })
      for (const s of this.sessions.values()) {
        if (s.turnActive) s.queue.push({ type: 'error', message: err.message, code: 'LOCAL_AGENT_EXIT' })
        s.queue.push({ type: 'closed' })
      }
      this.sessions.clear()
      peer.close(err)
      this.peer = undefined
      this.child = undefined
    })

    this.initPromise = (async () => {
      const res = await peer.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, session: { compaction: {} } },
        clientInfo: { name: 'omnimux-bots', version: '1' },
      }, { timeout: INIT_TIMEOUT_MS })
      const caps = res?.agentCapabilities ?? {}
      if (caps.mcpCapabilities?.http === true) this.caps.mcpMode = 'http'
      else if (caps.mcpCapabilities?.http === false) this.caps.mcpMode = 'stdio'
      if (caps.session?.close !== undefined && caps.session?.close !== null) this.caps.close = true
      if (caps.promptCapabilities?.image === false) this.caps.image = false
    })()
    await this.initPromise
    return peer
  }

  nextMcpServerName() {
    const custom = this.mcpServerNameForSession?.()
    if (typeof custom === 'string' && isFingerprintedServer(custom)) return custom
    return generateMcpServerName()
  }

  ownToolOptions(session) {
    if (this.spec?.fingerprintedMcpAlias !== true) return undefined
    const base = { rejectLiteralServer: true }
    if (session?.mcpAttached !== true || session?._mcp === undefined) return base
    const expectedAliases = normalizeExpectedAliases(session._mcpAliases)
    if (expectedAliases === undefined) return base
    const allowedTools = session._mcp.exposedToolNames?.()
    if (allowedTools === undefined || allowedTools.size === 0) return base
    return { ...base, expectedAliases, allowedTools }
  }

  onNotice(method, params = {}) {
    const sid = params.sessionId
    const sess = sid ? this.sessions.get(sid) : undefined
    if (!sess) return

    if (method === '_cognition.ai/compaction') {
      if (params.phase === 'completed' || params.status === 'completed') {
        sess.queue.push({ type: 'compaction' })
      }
      return
    }
    if (method !== 'session/update') return
    const update = params.update ?? params
    const sub = update?.sessionUpdate ?? update?.type
    if (!sub) return

    if (sub === 'agent_message_chunk') {
      const text = update.content?.text ?? update.text
      if (typeof text === 'string' && text !== '') {
        sess.sawOutput = true
        sess.queue.push({ type: 'text', text })
      }
      return
    }
    if (sub === 'agent_thought_chunk' || sub === 'plan') {
      const text = update.content?.text ?? update.text ?? (Array.isArray(update.entries) ? update.entries.map(e => e.content).join('\n') : '')
      if (typeof text === 'string' && text !== '') {
        sess.queue.push({ type: 'thought', text })
      }
      return
    }
    if (sub === 'tool_call' || sub === 'tool_call_update') {
      const callId = update.toolCallId ?? update.id
      const prev = callId ? sess.toolCalls.get(callId) : undefined
      const merged = { ...(prev ?? {}), ...update }
      if (callId) {
        if (sess.toolCalls.size >= 100 && !sess.toolCalls.has(callId)) {
          const firstKey = sess.toolCalls.keys().next().value
          sess.toolCalls.delete(firstKey)
        }
        sess.toolCalls.set(callId, merged)
        if (update.status === 'completed' || update.status === 'failed' || update.status === 'cancelled') {
          sess.openToolCalls.delete(callId)
        } else {
          sess.openToolCalls.add(callId)
        }
      }
      const ownOpts = this.ownToolOptions(sess)
      if (isAnonymousMcpPlaceholder(merged, ownOpts) && update.status !== 'failed') return
      const team = ownToolCall(merged, ownOpts)
      const explicitExternal = !team && hasExplicitExternalServer(merged, ownOpts)
      if (isMetaToolCall(merged.title ?? merged.toolName) && update.status !== 'failed') {
        sess.queue.push({ type: 'status', text: `Discovering tool ${merged.title ?? merged.toolName}`, ...(explicitExternal ? { team: false } : {}) })
      } else {
        sess.queue.push({ type: 'activity', name: merged.title ?? merged.kind ?? 'tool', team: Boolean(team) })
      }
      return
    }
    if (sub === 'usage_update') {
      if (update._meta?.['cognition.ai/subagent_context']) return
      const used = update.usedTokens ?? update.used ?? update.totalTokens
      const size = update.contextSize ?? update.size ?? update.contextWindow
      if (typeof used === 'number' || typeof size === 'number') {
        sess.queue.push({ type: 'context', context: { ...(typeof used === 'number' ? { used } : {}), ...(typeof size === 'number' && size > 0 ? { size } : {}) } })
      }
      sess.queue.push({ type: 'usage', usage: { calls: 1 } })
      return
    }
    if (sub === 'config_option_update') {
      if (Array.isArray(update.configOptions)) {
        if (update.configOptions.some(o => o?.category === 'model' || o?.id === 'model')) {
          this.catalog.hasModelConfig = true
        }
        const models = normalizeAcpModels(update.configOptions)
        if (models.length > 0) this.catalog.models = models
        const modeOpt = update.configOptions.find(o => o?.category === 'mode' || o?.id === 'mode')
        if (modeOpt?.currentValue) sess.noteMode(modeOpt.currentValue)
        const modelOpt = update.configOptions.find(o => o?.category === 'model' || o?.id === 'model')
        if (modelOpt?.currentValue) sess.currentModel = modelOpt.currentValue
        sess.queue.push({ type: 'models', models: this.catalog.models })
      }
      return
    }
    if (sub === 'current_mode_update') {
      if (update.currentModeId) sess.noteMode(update.currentModeId)
      return
    }
    if (sub === 'compaction_update' && (update.phase === 'completed' || update.status === 'completed')) {
      sess.queue.push({ type: 'compaction' })
      return
    }
    if (sub === 'available_commands_update') {
      const cmds = Array.isArray(update.availableCommands) ? update.availableCommands : []
      sess.hasCompact = cmds.some(c => c?.name === 'compact' || c === 'compact')
    }
  }

  onRequest(method, params = {}) {
    if (method !== 'session/request_permission') return undefined
    const sid = params.sessionId
    const sess = sid ? this.sessions.get(sid) : undefined
    if (!sess) return { outcome: { outcome: 'cancelled' } }

    const callId = params.toolCall?.toolCallId ?? params.toolCallId
    const cached = callId ? sess.toolCalls.get(callId) : undefined
    const mergedCall = { ...(cached ?? {}), ...(params.toolCall ?? {}) }
    const options = Array.isArray(params.options) ? params.options : []
    const ownOpts = this.ownToolOptions(sess)

    if (ownToolCall(mergedCall, ownOpts)) {
      const once = options.find(o => o?.kind === 'allow_once')
      if (once) {
        return { outcome: { outcome: 'selected', optionId: once.optionId } }
      }
    }

    const action = describeCall(mergedCall)
    const changes = CHANGE_KINDS.has(mergedCall.kind)
    return new Promise((resolveReply) => {
      sess.queue.push({
        type: 'permission',
        id: String(callId ?? Date.now()),
        action,
        detail: JSON.stringify(mergedCall),
        evidence: JSON.stringify(mergedCall),
        cwd: sess.cwd,
        changes,
        options,
        reply: (optionId) => {
          resolveReply(optionId === null || optionId === undefined
            ? { outcome: { outcome: 'cancelled' } }
            : { outcome: { outcome: 'selected', optionId } })
        },
      })
    })
  }

  buildMcpServers(mode, mcp, serverName = MCP_SERVER_NAME) {
    if (!mcp?.url || !mcp?.token || mode === 'none') return []
    if (mode === 'http') {
      return [{
        type: 'http',
        name: serverName,
        url: mcp.url,
        headers: [{ name: 'Authorization', value: `Bearer ${mcp.token}` }],
      }]
    }
    if (mode === 'stdio') {
      return [{
        name: serverName,
        command: process.execPath,
        args: [this.stdioBridgePath()],
        env: [
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
          { name: 'OMNIMUX_BOTS_MCP_URL', value: mcp.url },
          { name: 'OMNIMUX_BOTS_MCP_TOKEN', value: mcp.token },
        ],
      }]
    }
    return []
  }

  async open({
    cwd,
    model,
    effort,
    mode,
    requiredPreset,
    resumeId,
    resumeOnly = false,
    mcp,
    extraEnv,
    signal,
  } = {}) {
    signal?.throwIfAborted?.()
    const peer = await this.ensurePeer(cwd, extraEnv)
    signal?.throwIfAborted?.()
    const ladder = mcp?.url && mcp?.token
      ? (this.caps.mcpMode === 'http'
        ? ['http', 'stdio', 'none']
        : (this.caps.mcpMode === 'stdio' ? ['stdio', 'none'] : ['http', 'stdio', 'none']))
      : ['none']

    const useUniqueMcpAlias = this.spec?.fingerprintedMcpAlias === true
    const mcpServerName = useUniqueMcpAlias && mcp?.url && mcp?.token ? this.nextMcpServerName() : MCP_SERVER_NAME

    let opened
    let resumed = false
    let mcpAttached = false
    let lastErr
    for (const mcpMode of ladder) {
      signal?.throwIfAborted?.()
      const mcpServers = this.buildMcpServers(mcpMode, mcp, mcpServerName)
      try {
        if (resumeId) {
          try {
            opened = await peer.request('session/load', { cwd, mcpServers, sessionId: resumeId }, { timeout: INIT_TIMEOUT_MS, signal })
            opened = { ...(opened ?? {}), sessionId: opened?.sessionId ?? resumeId }
            resumed = true
          } catch (loadErr) {
            if (resumeOnly || signal?.aborted) throw loadErr
            opened = await peer.request('session/new', { cwd, mcpServers }, { timeout: START_TIMEOUT_MS, signal })
            resumed = false
          }
        } else {
          opened = await peer.request('session/new', { cwd, mcpServers }, { timeout: START_TIMEOUT_MS, signal })
          resumed = false
        }
        mcpAttached = mcpMode !== 'none' && Boolean(mcp?.url && mcp?.token)
        if (mcpMode !== 'none' && mcp?.url) this.caps.mcpMode = mcpMode
        break
      } catch (err) {
        lastErr = err
        if (signal?.aborted) throw err
        const msg = String(err?.message ?? '')
        if (AUTH_ERROR_RE.test(msg)) {
          throw Object.assign(new Error(msg), { code: 'LOCAL_AGENT_SIGNIN' })
        }
        if (TIMEOUT_ERROR_RE.test(msg)) throw err
        if (resumeOnly && resumeId) {
          throw Object.assign(new Error(msg || 'ACP session could not load'), { code: 'LOCAL_AGENT_SESSION_LOST' })
        }
      }
    }
    if (!opened?.sessionId) {
      throw lastErr ?? Object.assign(new Error('ACP session did not return a sessionId'), { code: 'LOCAL_AGENT_ERROR' })
    }

    const sessionId = opened.sessionId
    if (Array.isArray(opened.configOptions) && opened.configOptions.some(o => o?.category === 'model' || o?.id === 'model')) {
      this.catalog.hasModelConfig = true
    }
    const normalized = normalizeAcpModels(opened.configOptions, opened.models)
    if (normalized.length > 0) this.catalog.models = normalized

    const queue = new EventQueue()
    let desiredMode = requiredPreset ?? mode
    let strictMode = Boolean(requiredPreset || mode === 'read-only')
    let currentModeId = opened.modes?.currentModeId ?? opened.configOptions?.find(o => o?.category === 'mode' || o?.id === 'mode')?.currentValue
    const expectedModes = () => (desiredMode ? acpModeCandidates(this.spec, desiredMode) : [])

    const applyConfigOption = async (configId, value, legacyMethod, legacyParams) => {
      try {
        await peer.request('session/set_config_option', { sessionId, configId, value }, { timeout: CONTROL_TIMEOUT_MS, signal })
      } catch (err) {
        if (signal?.aborted) throw err
        if (legacyMethod && !(configId === 'model' && (this.catalog.hasModelConfig || isModelAuthError(err) || TIMEOUT_ERROR_RE.test(String(err?.message ?? err))))) {
          await peer.request(legacyMethod, { sessionId, ...legacyParams }, { timeout: CONTROL_TIMEOUT_MS, signal })
        } else {
          throw err
        }
      }
    }

    const holdMode = async () => {
      if (!desiredMode) return
      const allowed = expectedModes()
      if (allowed.length === 0) return
      if (currentModeId && allowed.includes(currentModeId)) return
      const modeOpt = opened.configOptions?.find(o => o?.category === 'mode' || o?.id === 'mode')
      const availableValues = [
        ...(Array.isArray(modeOpt?.options) ? modeOpt.options.map(o => o.value ?? o.id) : []),
        ...(Array.isArray(opened.modes?.availableModes) ? opened.modes.availableModes.map(m => m.id ?? m) : []),
      ].filter(Boolean)
      const target = availableValues.length > 0
        ? allowed.find(c => availableValues.includes(c))
        : allowed[0]
      if (!target) {
        if (strictMode) {
          throw Object.assign(new Error(`${this.spec.name} does not offer required permission mode ${desiredMode}`), { code: 'LOCAL_AGENT_MODE' })
        }
        return
      }
      let switched = false
      try {
        await applyConfigOption(modeOpt?.id ?? 'mode', target, 'session/set_mode', { modeId: target })
        currentModeId = target
        switched = true
      } catch (err) {
        switched = false
        debug(`mode switch to ${target} skipped`, err)
      }
      if (strictMode && (!switched || (currentModeId && !allowed.includes(currentModeId)))) {
        throw Object.assign(new Error(`${this.spec.name} refused required permission mode ${desiredMode}`), { code: 'LOCAL_AGENT_MODE' })
      }
    }

    try {
      if (mode || requiredPreset) {
        desiredMode = requiredPreset ?? mode
        strictMode = Boolean(requiredPreset || mode === 'read-only')
        await holdMode()
      }
      if (model && model !== 'default') {
        try {
          await applyConfigOption('model', model, 'session/set_model', { modelId: model })
        } catch (err) {
          if (signal?.aborted || this.retired || this.peer === undefined || err?.code === 'LOCAL_AGENT_EXIT') throw err
          if (isModelAuthError(err)) {
            throw Object.assign(new Error(err?.message ?? 'Authentication required'), { code: 'LOCAL_AGENT_SIGNIN' })
          }
          if (TIMEOUT_ERROR_RE.test(String(err?.message ?? err))) {
            throw Object.assign(new Error(`${this.spec.name} timed out while switching to model ${model}: ${err?.message ?? err}`), { code: 'LOCAL_AGENT_BUSY' })
          }
          const hasModelOption = Array.isArray(opened.configOptions) && opened.configOptions.some(o => o?.category === 'model' || o?.id === 'model')
          const hasModels = Array.isArray(opened.models?.availableModels) && opened.models.availableModels.length > 0
          if (!hasModelOption && !hasModels) {
            throw Object.assign(new Error(`${this.spec.name} model catalog is temporarily unavailable.`), { code: 'LOCAL_AGENT_BUSY', [EMPTY_MODEL_CATALOG]: true })
          }
          throw Object.assign(new Error(err?.message || `ACP agent refused model ${model}`), { code: 'LOCAL_AGENT_MODEL' })
        }
      }
      if (effort) {
        await applyConfigOption('thought_level', effort, null, null).catch(() => {})
      }
    } catch (err) {
      if (this.caps.close && this.peer === peer) {
        await peer.request('session/close', { sessionId }, { timeout: CONTROL_TIMEOUT_MS }).catch(() => {})
      }
      throw err
    }

    let priorPromptDone = Promise.resolve()
    const sess = {
      id: sessionId,
      cwd,
      resumed,
      mcpAttached,
      _mcp: mcpAttached ? (mcp?.server ?? mcp) : undefined,
      _mcpAliases: mcpAttached && useUniqueMcpAlias ? new Set([mcpServerName]) : undefined,
      currentModel: model,
      turnActive: false,
      sawOutput: false,
      hasCompact: false,
      pendingPrompt: undefined,
      promptTurn: undefined,
      toolCalls: new Map(),
      openToolCalls: new Set(),
      queue,
      toolRunning: () => sess.openToolCalls.size > 0,
      noteMode: (val) => {
        currentModeId = val
        if (sess.turnActive && strictMode) {
          const allowed = expectedModes()
          if (allowed.length > 0 && !allowed.includes(val)) {
            peer.notify('session/cancel', { sessionId })
            sess.modeDrift = val
          }
        }
      },
      send: async (promptBlocks, { onBeforeSend } = {}) => {
        await priorPromptDone
        await holdMode()
        sess.turnActive = true
        sess.sawOutput = false
        sess.modeDrift = undefined
        const turnState = { cancelled: false }
        sess.promptTurn = turnState
        let resolvePrompt
        priorPromptDone = new Promise((r) => { resolvePrompt = r })
        try {
          onBeforeSend?.()
          const req = peer.request('session/prompt', { sessionId, prompt: promptBlocks }, { timeout: 0 })
          sess.pendingPrompt = req
          const res = await req
          sess.turnActive = false
          if (sess.modeDrift) {
            queue.push({ type: 'error', message: `Mode drifted to ${sess.modeDrift}`, code: 'LOCAL_AGENT_MODE' })
          } else {
            queue.push({ type: 'done', stopReason: res?.stopReason })
          }
        } catch (err) {
          sess.turnActive = false
          debug('acp session/prompt failed', err)
          queue.push({ type: 'error', message: err?.message ?? String(err), code: err?.code })
        } finally {
          if (sess.promptTurn === turnState) sess.promptTurn = undefined
          sess.pendingPrompt = undefined
          resolvePrompt()
        }
      },
      compact: async () => {
        if (!sess.hasCompact) {
          throw Object.assign(new Error(`${this.spec.name} does not advertise /compact`), { code: 'LOCAL_AGENT_ERROR' })
        }
        await sess.send([{ type: 'text', text: '/compact' }])
      },
      cancel: async () => {
        if (sess.promptTurn) sess.promptTurn.cancelled = true
        peer.notify('session/cancel', { sessionId })
        await Promise.race([
          priorPromptDone,
          new Promise(resolveDelay => setTimeout(resolveDelay, this.cancelAckTimeoutMs)),
        ])
      },
      close: async () => {
        sess.mcpAttached = false
        sess._mcp = undefined
        sess._mcpAliases = undefined
        this.sessions.delete(sessionId)
        if (this.caps.close && this.peer) {
          await this.peer.request('session/close', { sessionId }, { timeout: CONTROL_TIMEOUT_MS }).catch(() => {})
        }
      },
    }
    this.sessions.set(sessionId, sess)
    return sess
  }

  async probeModels(cwd, extraEnv = {}, { signal } = {}) {
    if (this.retired || signal?.aborted) return []
    const onAbort = () => this.dispose()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const epoch = ++this.writeEpoch
      let listModels = []
      if (Array.isArray(this.spec.modelsArgs)) {
        const res = await runProbeCommand(this.executable, this.spec.modelsArgs, {
          env: probeEnv({ ...(this.spec.env ?? {}), ...extraEnv }),
          timeoutMs: 5_000,
          signal,
        }).catch(err => {
          debug('models probe skipped', err)
          return { ok: false, stdout: '' }
        })
        if (res?.ok) listModels = parseModelListing(res.stdout)
      }
      if (this.retired || signal?.aborted) return []
      const peer = await this.ensurePeer(cwd, extraEnv)
      const opened = await peer.request('session/new', { cwd: cwd ?? process.cwd(), mcpServers: [] }, { timeout: START_TIMEOUT_MS })
      if (opened?.sessionId && this.caps.close) {
        await peer.request('session/close', { sessionId: opened.sessionId }, { timeout: CONTROL_TIMEOUT_MS }).catch(() => {})
      }
      const merged = normalizeAcpModels(opened?.configOptions, opened?.models, listModels)
      if (this.writeEpoch === epoch && merged.length > 0) {
        this.catalog.models = merged
        this.catalog.updatedAt = Date.now()
      }
      return this.catalog.models
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  dispose() {
    this.retired = true
    if (this.child) {
      terminateChild(this.child, {
        processGroup: this.isProbe && process.platform !== 'win32',
        forceKillAfterMs: this.isProbe ? 1_000 : 5_000,
      })
      this.child = undefined
    }
    this.peer?.close()
    this.peer = undefined
    this.sessions.clear()
  }
}

export class AcpEngine {
  constructor(spec, executable, deps = {}) {
    this.spec = spec
    this.executable = executable
    this.deps = deps
    this.catalogRetryDelaysMs = normalizeCatalogRetryDelays(deps.catalogRetryDelaysMs, deps.catalogRetryDelayMs)
    this.sharedCatalog = { models: [], updatedAt: 0, hasModelConfig: false }
    this.workers = new Map()
    this.dedicatedWorkers = new Set()
    this.probeWorkers = new Set()
    this.primary = undefined
    this.retired = false
  }

  listModels() {
    return this.sharedCatalog.models.map(m => ({ ...m }))
  }

  hasPendingCancel(session) {
    return session?.pendingPrompt !== undefined && session.promptTurn?.cancelled === true
  }

  invalidateEpoch() {
    this.primary?.invalidateEpoch()
    for (const w of this.workers.values()) w.invalidateEpoch()
    for (const w of this.dedicatedWorkers) w.invalidateEpoch()
  }

  createDedicatedWorker(cwd) {
    const worker = new AcpWorker(this.spec, this.executable, { ...this.deps, sharedCatalog: this.sharedCatalog, cwd })
    this.dedicatedWorkers.add(worker)
    return worker
  }

  async openDedicated(options = {}) {
    const signal = options.signal
    let activeWorker
    const abortDedicatedWorker = () => {
      if (activeWorker !== undefined && !activeWorker.retired) {
        this.dedicatedWorkers.delete(activeWorker)
        activeWorker.dispose()
      }
    }
    signal?.addEventListener('abort', abortDedicatedWorker, { once: true })
    try {
      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted?.()
        if (this.retired) throw openingClosed(this.spec.name)
        const worker = this.createDedicatedWorker(options.cwd)
        activeWorker = worker
        try {
          const sess = await worker.open(options)
          const origClose = sess.close
          sess.close = async () => {
            try {
              await origClose()
            } finally {
              this.dedicatedWorkers.delete(worker)
              worker.dispose()
            }
          }
          return sess
        } catch (error) {
          this.dedicatedWorkers.delete(worker)
          worker.dispose()
          if (error?.[EMPTY_MODEL_CATALOG] !== true || options.resumeOnly === true || attempt >= this.catalogRetryDelaysMs.length) {
            throw error
          }
          await delay(this.catalogRetryDelaysMs[attempt], undefined, { signal })
        }
      }
    } finally {
      signal?.removeEventListener('abort', abortDedicatedWorker)
    }
  }

  workerFor(cwd, isProbe = false) {
    if (isProbe || !this.spec.cwdPerProcess) {
      if (isProbe) {
        return new AcpWorker(this.spec, this.executable, { ...this.deps, sharedCatalog: this.sharedCatalog, isProbe: true, cwd })
      }
      if (!this.primary) {
        this.primary = new AcpWorker(this.spec, this.executable, { ...this.deps, sharedCatalog: this.sharedCatalog, cwd })
      }
      return this.primary
    }
    const key = cwd || ''
    let worker = this.workers.get(key)
    if (!worker) {
      worker = new AcpWorker(this.spec, this.executable, { ...this.deps, sharedCatalog: this.sharedCatalog, cwd })
      this.workers.set(key, worker)
    }
    return worker
  }

  async open(options = {}) {
    if (this.spec?.sessionPerProcess === true) {
      return this.openDedicated(options)
    }
    const canRetry = this.spec.cwdPerProcess === true && options.resumeOnly !== true
    if (!canRetry) {
      const worker = this.workerFor(options.cwd, false)
      return worker.open(options)
    }
    const signal = options.signal
    let activeWorker
    const abortDedicatedWorker = () => {
      if (activeWorker !== undefined && !activeWorker.retired) {
        const key = options.cwd || ''
        if (this.workers.get(key) === activeWorker) this.workers.delete(key)
        activeWorker.dispose()
      }
    }
    signal?.addEventListener('abort', abortDedicatedWorker, { once: true })
    try {
      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted?.()
        if (this.retired) throw openingClosed(this.spec.name)
        const worker = this.workerFor(options.cwd, false)
        activeWorker = worker
        try {
          return await worker.open(options)
        } catch (error) {
          if (error?.[EMPTY_MODEL_CATALOG] !== true) throw error
          const key = options.cwd || ''
          if (this.workers.get(key) === worker) this.workers.delete(key)
          worker.dispose()
          if (attempt >= this.catalogRetryDelaysMs.length) throw error
          await delay(this.catalogRetryDelaysMs[attempt], undefined, { signal })
        }
      }
    } finally {
      signal?.removeEventListener('abort', abortDedicatedWorker)
    }
  }

  async probeModels(cwd, extraEnv = {}, { signal } = {}) {
    if (this.retired || signal?.aborted) return []
    if (this.primary && this.primary.child?.exitCode === null) {
      return this.primary.probeModels(cwd, extraEnv, { signal })
    }
    const probeWorker = this.workerFor(cwd, true)
    this.probeWorkers.add(probeWorker)
    try {
      return await probeWorker.probeModels(cwd, extraEnv, { signal })
    } finally {
      this.probeWorkers.delete(probeWorker)
      probeWorker.dispose()
    }
  }

  dispose() {
    this.retired = true
    this.primary?.dispose()
    this.primary = undefined
    for (const w of this.workers.values()) w.dispose()
    this.workers.clear()
    for (const w of this.dedicatedWorkers) w.dispose()
    this.dedicatedWorkers.clear()
    for (const w of [...this.probeWorkers]) w.dispose()
    this.probeWorkers.clear()
  }
}
