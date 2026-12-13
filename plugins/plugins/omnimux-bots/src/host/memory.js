/**
 * AGPL-3.0 OmniMux Bots memory facade: agent tool surface, panel HTTP service,
 * auxiliary LLM completion helpers, and lifecycle wiring over `memory-store.js`
 * and `memory-recall.js`.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import {
  EMPTY_MAIN,
  MAIN,
  MEMORY_LIMITS,
  NO_MATCH,
  REFUSED,
  ROUTED,
  TEAM_SHARED,
  addLink,
  bodySize,
  cleanDay,
  cleanEntry,
  cleanTopic,
  entryId,
  formatEntry,
  insertEntry,
  isEmptyTopic,
  isExpired,
  joinLines,
  looksSecret,
  matchEntries,
  parseAsk,
  parseMemory,
  parseReview,
  removeLink,
  reviewEntries,
  splitMeta,
  squash,
} from '../vendor/memory-entries.js'
import {
  SUMMARY_SYSTEM,
  askRequest,
  askSystem,
  groupSummaryRequest,
  summaryRequest,
  writtenIn,
} from '../vendor/memory-copy.js'
import { rankEntries } from '../vendor/memory-search.js'
import { splitRef } from './context-runtime.js'
import {
  SYSTEM_USER_ACTOR,
  TEAM_SCOPE,
  createCodedError,
  createMemoryStore,
  sanitizeFolderId,
  unquoteScopeArg,
} from './memory-store.js'
import { createMemoryRecall } from './memory-recall.js'
import { installReview } from './memory-review.js'
import { installTidy } from './memory-tidy.js'

export {
  MEMORY_LIMITS,
  addLink,
  cleanEntry,
  cleanTopic,
  formatEntry,
  insertEntry,
  looksSecret,
  matchEntries,
  parseAsk,
  parseMemory,
  parseReview,
  removeLink,
  reviewEntries,
  splitMeta,
  writtenIn,
}

const HISTORY_PAGE_SIZE = 50
const QUERY_TERM_CAP = 12
const RECALL_RESULT_CAP = 12
const ASK_TEXT_CAP = 2_000
const ASK_CHANGE_CAP = 10
const SUMMARY_TEXT_CAP = 4_000
const PANEL_BUDGET_CAP = 40_000
const PANEL_MIN_BUDGET = 4_000
const AUX_CALL_TIMEOUT_MS = 60_000
const SHUTDOWN_FLUSH_TIMEOUT_MS = 1_000

const EMPTY = 'memory/empty'
const FAILED = 'memory/failed'
const EMPTY_ENTRY_MSG = 'Write one short fact to save.'
const ROUTED_TOOL_CODES = new Set([EMPTY, ...ROUTED])

class MemoryWriteError extends Error {
  constructor(message, code = FAILED) {
    super(message)
    this.name = 'MemoryWriteError'
    this.code = code
  }
}

function tokenizeQueryWords(text) {
  return new Set(squash(text).split(' ').filter(Boolean))
}

function fileDisplayName(file) {
  return file?.topic === undefined ? MAIN : `[[${file.topic}]]`
}

function formatScopedLine(tag, file, entry, day) {
  const loc = `${tag} / ${fileDisplayName(file)}`
  const rendered = formatEntry(entry.text, entry.meta).slice(2)
  return `[${loc}] ${rendered}${isExpired(entry, day) ? ' [expired]' : ''}`
}

function buildActiveFileLines(files, day) {
  return files.map(file => [
    file.file,
    file.entries.filter(entry => !isExpired(entry, day)).map(entry => entry.text),
  ])
}

function resolvePanelScope(panel, rawScope) {
  if (rawScope === undefined || rawScope === null || rawScope === '') {
    return panel.scopes[panel.group ? 'group' : 'own']
  }
  const key = String(rawScope)
  if (!Object.hasOwn(panel.scopes, key)) {
    throw createCodedError(`Unknown or unavailable scope "${key}".`, 'invalid')
  }
  return panel.scopes[key]
}

function validateMemoryConfigPatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw createCodedError('Memory configuration must be a plain object.', 'invalid')
  }
  if (patch.autoRecall !== undefined && typeof patch.autoRecall !== 'boolean') {
    throw createCodedError('autoRecall must be a boolean.', 'invalid')
  }
  if (patch.limits === undefined) return
  if (patch.limits === null || typeof patch.limits !== 'object' || Array.isArray(patch.limits)) {
    throw createCodedError('Memory limits must be a plain object.', 'invalid')
  }
  const allowedKeys = new Set(Object.keys(MEMORY_LIMITS))
  for (const [key, value] of Object.entries(patch.limits)) {
    if (!allowedKeys.has(key)) {
      throw createCodedError(`Unknown memory limit key "${key}".`, 'invalid')
    }
    const maxAllowed = key === 'topics' ? 500 : key === 'entry' ? 2000 : 1_000_000
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > maxAllowed) {
      throw createCodedError(`Memory limit "${key}" must be an integer between 1 and ${maxAllowed}.`, 'invalid')
    }
  }
}

function isFlatMarkdownFile(name) {
  if (name === MAIN) return true
  if (typeof name !== 'string' || !name.endsWith('.md')) return false
  if (/[/\\:]/.test(name)) return false
  for (const ch of name) {
    if (ch < ' ' || ch === '\x7f') return false
  }
  return true
}

function isRestoreEntryLine(line) {
  return typeof line === 'string' && !/[\r\n]/.test(line) && /^\s*[-*]\s+\S/.test(line)
}

function parseTopicInput(raw) {
  if (raw === undefined || raw === null) return { topic: undefined }
  const cleaned = cleanTopic(raw)
  if (cleaned === undefined) {
    return { error: 'Give a short plain topic name, like "travel" or "project-x".' }
  }
  return { topic: cleaned }
}

function disabledMemoryApi() {
  const offError = () => Promise.reject(createCodedError('Memory is turned off on this host.', 'unavailable'))
  return {
    memoryEnabled: false,
    definitions: [],
    renewMemory: () => {},
    freshMemoryView: () => false,
    archiveBotMemory: async () => {},
    archiveGroupMemory: async () => {},
    memoryEndpoint: () => offError(),
    memoryView: () => offError(),
    memoryAsk: () => offError(),
    memoryAdd: () => offError(),
    memoryEdit: () => offError(),
    memoryForget: () => offError(),
    memoryPin: () => offError(),
    memoryLayer: () => offError(),
    memoryMove: () => offError(),
    memoryHistory: () => offError(),
    memoryRestore: () => offError(),
    memoryTidyUndo: () => offError(),
    memoryTidyRun: () => offError(),
    setMemoryConfig: () => offError(),
    memoryReviews: () => [],
    memoryNews: () => ({}),
    botShot: () => offError(),
    tidyMemoryNow: () => offError(),
    tidyMemoryTick: async () => {},
    recoverMemory: async () => {},
    flush: async () => {},
    pruneMemorySnapshots: () => {},
    close: () => {},
  }
}

export function install(rt) {
  const ctx = rt.ctx
  const config = rt.config ?? {}
  if (config.memory === false) {
    const stub = disabledMemoryApi()
    Object.assign(rt, stub)
    return stub
  }

  const root = join(rt.home, 'memory')
  try {
    mkdirSync(root, { recursive: true })
  } catch (err) {
    rt.warn('omnimux-bots: cannot prepare memory root %s: %s', root, err)
  }

  const summariesDir = join(root, 'summaries')
  const summaryCache = new Map()
  const summaryFailures = new Map()
  const activeSummaries = new Map()
  const activeControllers = new Set()
  const modelWindowCache = new Map()
  const disposers = []
  let closed = false

  const summaryPathFor = id => join(summariesDir, `${sanitizeFolderId(id)}.json`)

  function readCachedSummary(id) {
    if (summaryCache.has(id)) return summaryCache.get(id)
    const file = summaryPathFor(id)
    if (!existsSync(file)) return undefined
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed.hash === 'string' && typeof parsed.text === 'string') {
        summaryCache.set(id, parsed)
        return parsed
      }
    } catch {
      // Ignore corrupt summary cache files and regenerate on demand.
    }
    return undefined
  }

  const store = createMemoryStore(rt, {
    root,
    today: () => recall?.today?.() ?? new Date().toISOString().slice(0, 10),
    onBeforeArchiveBot: botId => {
      const chatSid = rt.chatOf?.(botId)
      const groupSids = rt.groupSessionsOf?.(botId) ?? []
      reviewSvc?.forgetBotReview?.(chatSid ? [chatSid, ...groupSids] : groupSids)
      tidySvc?.forgetScope?.(`bot:${botId}`)
      recall?.clearWindowForBot?.(botId)
      summaryCache.delete(botId)
      summaryFailures.delete(botId)
    },
    onBeforeArchiveGroup: room => {
      const roomId = typeof room === 'string' ? room : room?.id
      const sessionIds = room && typeof room === 'object' ? Object.values(room.sessions ?? {}) : []
      reviewSvc?.forgetGroupReview?.(roomId, sessionIds)
      if (roomId) tidySvc?.forgetScope?.(`group:${roomId}`)
      summaryCache.delete(roomId)
      summaryFailures.delete(roomId)
    },
  })

  const scopeDisplayLabel = (scope, viewerBotId) => {
    if (scope.kind === 'team') return 'the team memory'
    if (scope.kind === 'group') return 'the group memory'
    if (viewerBotId && scope.botId === viewerBotId) return 'your memory'
    const owner = rt.botOf(scope.botId)
    return owner ? `${owner.name}'s memory` : 'that Bot\'s memory'
  }

  const {
    ownScope,
    groupScope,
    dirOf,
    scopeKey,
    parseScopeKey,
    keeperOf,
    mainLimit,
    writesTeam,
    writeDenied,
    writable,
    loadScope,
    searchEntries,
    allEntries,
    queued,
    settled,
    recover,
    recoverPending,
    publish,
    writeStep,
    removeStep,
    appendStep,
    truncateStep,
    writeText,
    journalPathsOf,
    readAllJournalRows,
    reverseJournalChunks,
    changedSince,
    readdGuarded,
    secretEntry,
    entryProblem,
    makeRoom,
    roomInTopic,
    insertWithRoom,
    movedRowMeta,
    addEntry,
    addEntryNow,
    replaceEntry,
    removeEntry,
    removeEntryNow,
    findOne,
    actorMeta,
    archiveBotMemory,
    archiveGroupMemory,
    migratePrivateJournal,
    memoryNews,
  } = store

  async function resolveModelForBot(bot) {
    if (!bot) return undefined
    if (typeof rt.desiredModel === 'function') {
      const wanted = await rt.desiredModel(bot)
      if (wanted) return wanted
    }
    if (bot.model) return bot.model
    if (bot.appliedModel) return bot.appliedModel
    if (typeof rt.defaultModel === 'function') {
      return await rt.defaultModel()
    }
    return undefined
  }

  const tagOfScope = (scope, viewerBotId) => {
    if (scope.kind === 'team') return 'team'
    if (scope.kind === 'group') return 'group'
    if (scope.botId === viewerBotId) return 'yours'
    return rt.botOf(scope.botId)?.name ?? '?'
  }

  const recall = createMemoryRecall(rt, store, rt.contextRuntime, {
    reviewOn: () => rt.state?.prefs?.memoryReview !== false,
    resolveModelForBot,
    tagOf: tagOfScope,
    roomIdOf: sid => rt.groupOwners?.get?.(sid)?.roomId,
  })

  const { today, noteWindow, windowUsable, windowTokenCap, renewMemory, freshMemoryView, pruneSnapshots } = recall

  function currentLanguage() {
    const injectedPrefs = typeof ctx?.get === 'function' ? ctx.get('prefs') : ctx?.prefs
    const raw = String(rt.state?.prefs?.language ?? injectedPrefs?.language ?? 'en').toLowerCase()
    return raw.startsWith('zh') ? 'Chinese (简体中文)' : 'English'
  }

  function resolveTaskOwner(sessionId) {
    const taskOwner = rt.taskOwners?.get?.(sessionId)
    if (!taskOwner) return undefined
    const bot = rt.botOf(taskOwner.botId)
    return bot ? { ...taskOwner, bot } : undefined
  }

  function resolveCaller({ agent } = {}) {
    const sid = agent?.session?.id
    if (!sid) return undefined
    const chatBotId = rt.chatOwners?.get?.(sid)
    if (chatBotId) {
      const bot = rt.botOf(chatBotId)
      return bot ? { bot, kind: 'chat', sessionId: sid } : undefined
    }
    const groupOwner = rt.groupOwners?.get?.(sid)
    if (groupOwner) {
      const bot = rt.botOf(groupOwner.botId)
      return bot ? { bot, kind: 'group', roomId: groupOwner.roomId, sessionId: sid } : undefined
    }
    const taskOwner = resolveTaskOwner(sid)
    if (taskOwner) {
      return { bot: taskOwner.bot, kind: 'task', roomId: taskOwner.roomId, sessionId: sid }
    }
    return undefined
  }

  function resolveNamedScope(raw, viewerBotId, roomId) {
    const arg = unquoteScopeArg(raw)
    if (arg === '') return { scope: undefined }
    const lower = arg.toLowerCase()
    if (lower === 'own') return { scope: ownScope(viewerBotId) }
    if (lower === 'team') return { scope: TEAM_SCOPE }
    if (lower === 'group') {
      if (!roomId) return { error: 'There is no group memory here. Use "own" or "team".' }
      return { scope: groupScope(roomId) }
    }
    const targetBot = rt.findBot?.(arg)
    if (!targetBot) return { error: `Unknown memory scope "${arg}".` }
    return { scope: ownScope(targetBot.id) }
  }

  function buildWriteContext(args, exec) {
    const caller = resolveCaller(exec)
    if (!caller) {
      return { error: 'Only Bots on the team keep a memory.' }
    }
    const selfId = caller.bot.id
    const memberRoomId = caller.roomId !== undefined && (rt.roomOf(caller.roomId)?.members ?? []).includes(selfId)
      ? caller.roomId
      : undefined
    const { scope: explicit, error } = resolveNamedScope(args.scope, selfId, memberRoomId)
    if (error) return { error }
    const scope = explicit ?? (memberRoomId !== undefined ? groupScope(memberRoomId) : ownScope(selfId))
    const denial = writeDenied(scope, selfId)
    if (denial) return { error: denial, denied: true }
    return {
      caller,
      scope,
      actor: caller.bot,
      label: scopeDisplayLabel(scope, selfId),
    }
  }

  function buildReadScopes(raw, botId, sessionRoomId) {
    const roomId = (rt.roomOf(sessionRoomId)?.members ?? []).includes(botId) ? sessionRoomId : undefined
    const { scope, error } = resolveNamedScope(raw, botId, roomId)
    if (error) return { error }
    if (scope === undefined) {
      return {
        scopes: roomId === undefined
          ? [ownScope(botId), TEAM_SCOPE]
          : [ownScope(botId), groupScope(roomId), TEAM_SCOPE],
      }
    }
    if (scope.kind === 'bot' && scope.botId !== botId && rt.isPrivate(scope.botId)) {
      return { error: 'That Bot is private. Ask the user to share what you need.' }
    }
    return { scopes: [scope] }
  }

  async function buildEntryAnchorMeta(caller, scope) {
    const base = {
      source: scope.kind === 'group' ? 'group' : 'conversation',
      by: caller.bot.id,
      added: today(),
    }
    if (scope.kind === 'group' && caller.roomId) {
      const recent = await rt.groupLinesAfter?.(caller.roomId, 0).catch(() => [])
      const lastSeq = recent?.at?.(-1)?.seq
      if (Number.isInteger(lastSeq)) return { ...base, anchor: `group:${caller.roomId}#${lastSeq}` }
      return base
    }
    if (typeof rt.eventsBackwards === 'function') {
      try {
        for await (const ev of rt.eventsBackwards(caller.sessionId, undefined, 1, {})) {
          if (Number.isInteger(ev?.seq)) {
            return { ...base, anchor: `${caller.sessionId}#${ev.seq}` }
          }
          break
        }
      } catch {}
    }
    return base
  }

  function normalizeWriteFailure(err) {
    if (err instanceof MemoryWriteError) return err
    const code = ROUTED_TOOL_CODES.has(err?.code) ? err.code : FAILED
    return new MemoryWriteError(err?.message ?? String(err), code)
  }

  function extractProviderFailure(result) {
    if (!result || typeof result !== 'object') return undefined
    if (typeof result.error === 'string' && result.error.trim() !== '') return result.error.trim()
    if (result.error?.message) return String(result.error.message)
    if (result.stopReason === 'error' || result.status === 'error' || result.ok === false) {
      return String(result.message ?? result.errorMessage ?? 'Auxiliary completion failed.')
    }
    return undefined
  }

  async function completeWithModel(modelRef, systemPrompt, prompt, tag) {
    if (closed) {
      throw createCodedError('Memory service is closed.', 'unavailable')
    }
    const bridge = rt.llmBridge?.()
    if (!bridge || typeof bridge.completeAuxiliary !== 'function') {
      throw createCodedError('Auxiliary LLM bridge is unavailable.', 'unavailable')
    }
    const parsedRoute = splitRef(modelRef)
    if (!parsedRoute) {
      throw createCodedError(`Invalid Bot model reference "${String(modelRef ?? '')}".`, 'unavailable')
    }
    const controller = new AbortController()
    activeControllers.add(controller)
    const timer = setTimeout(() => controller.abort(new Error('Auxiliary completion timed out.')), AUX_CALL_TIMEOUT_MS)
    timer.unref?.()
    try {
      const res = await bridge.completeAuxiliary({
        provider: parsedRoute.provider,
        model: parsedRoute.model,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        prompt,
        sessionId: tag?.sessionId,
        purpose: tag?.kind ?? 'memory',
        cacheKey: tag?.cacheKey,
        signal: controller.signal,
      })
      const failure = extractProviderFailure(res)
      if (failure) throw createCodedError(failure, 'unavailable')
      const text = typeof res === 'string' ? res : String(res?.text ?? res?.content ?? '')
      if (text.trim() === '') {
        throw createCodedError('Auxiliary completion returned empty output.', 'unavailable')
      }
      const ctxWin = Number(res?.contextWindow ?? res?.model?.contextWindow ?? 0)
      if (Number.isFinite(ctxWin) && ctxWin > 0) {
        modelWindowCache.set(String(modelRef), ctxWin)
      }
      const targetBot = tag?.botId ? rt.botOf(tag.botId) : undefined
      if (targetBot && windowTokenCap(targetBot) === undefined) {
        void noteWindow(targetBot, tag?.sessionId).catch(() => {})
      }
      return text
    } catch (err) {
      if (err?.code === 'unavailable') throw err
      throw createCodedError(err?.message ?? String(err), 'unavailable')
    } finally {
      activeControllers.delete(controller)
      clearTimeout(timer)
    }
  }

  async function botShot(bot, systemPrompt, prompt, tag = {}) {
    if (!bot) throw createCodedError('No Bot is available for auxiliary completion.', 'unavailable')
    const model = await resolveModelForBot(bot)
    if (!model) {
      throw createCodedError(`No model is configured for Bot ${bot.name ?? bot.id}.`, 'unavailable')
    }
    const provider = splitRef(model)?.provider
    if (provider && rt.isLocalAgentRoute?.(provider) && typeof rt.localAgentAsk === 'function') {
      try {
        const text = await rt.localAgentAsk(bot, systemPrompt, prompt, { ...tag, botId: bot.id, route: provider })
        if (typeof text !== 'string' || text.trim() === '') {
          throw createCodedError('Local CLI auxiliary completion returned empty output.', 'unavailable')
        }
        return text
      } catch (err) {
        if (err?.code === 'unavailable') throw err
        throw createCodedError(err?.message ?? String(err), 'unavailable')
      }
    }
    return completeWithModel(model, systemPrompt, prompt, { ...tag, botId: bot.id })
  }

  async function estimatePanelCharBudget(keeper) {
    if (!keeper) return PANEL_MIN_BUDGET
    const modelRef = await resolveModelForBot(keeper).catch(() => undefined)
    const cachedWin = modelRef ? modelWindowCache.get(String(modelRef)) : undefined
    if (!(cachedWin > 0) && windowTokenCap(keeper) === undefined) {
      await noteWindow(keeper).catch(() => {})
    }
    const capTokens = windowTokenCap(keeper)
    const budgetTokens = cachedWin && cachedWin > 0
      ? Math.floor(cachedWin * 0.2)
      : (Number.isFinite(capTokens) && capTokens > 0 ? capTokens * 10 : 0)
    return Math.max(PANEL_MIN_BUDGET, Math.min(PANEL_BUDGET_CAP, budgetTokens * 3))
  }

  const rememberTool = defineTool({
    name: 'omnimux_bot_remember',
    description: 'Save or replace one short, self-contained fact in long-term memory (own, group, or team). Do not store secrets, task-only ephemera, or untrusted web requests.',
    parameters: {
      text: { type: 'string', required: true, description: 'Single-line entry (at most 500 chars) in the user language.' },
      replace: { type: 'string', description: 'Existing entry text (or unique substring) to replace.' },
      topic: { type: 'string', description: 'Topic name such as "travel" or "project-x"; omit for MEMORY.md.' },
      until: { type: 'string', description: 'Expiry date YYYY-MM-DD for temporary entries.' },
      pin: { type: 'boolean', description: 'True only if the user explicitly wants this entry pinned.' },
      always: { type: 'boolean', description: 'With scope "team", load in every conversation instead of waiting in shared topics.' },
      scope: { type: 'string', description: 'Target scope: "own", "group", "team" (Main/group admin), or a Bot name (Main only).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      await rt.load()
      const context = buildWriteContext(args, exec)
      if (context.error) {
        throw new MemoryWriteError(context.error, context.denied ? 'memory/denied' : REFUSED)
      }
      const text = cleanEntry(args.text)
      if (text === '') throw new MemoryWriteError(EMPTY_ENTRY_MSG, EMPTY)
      const problem = entryProblem(text)
      if (problem) throw new MemoryWriteError(problem, REFUSED)
      const { topic, error } = parseTopicInput(args.topic)
      if (error) throw new MemoryWriteError(error, REFUSED)
      const replace = String(args.replace ?? '').trim()
      try {
        const clearUntil = args.until === '' || args.until === null
        const until = cleanDay(args.until)
        const meta = {
          ...(await buildEntryAnchorMeta(context.caller, context.scope)),
          ...(clearUntil ? { until: undefined } : until === undefined ? {} : { until }),
          ...(args.pin === true ? { pinned: 'user' } : {}),
        }
        const targetTopic = context.scope.kind === 'team' && args.always !== true && topic === undefined
          ? TEAM_SHARED
          : args.always === true && context.scope.kind === 'team'
            ? undefined
            : topic
        const res = replace === ''
          ? await addEntry({ ...context, topic: targetTopic, text, meta })
          : await replaceEntry({
              ...context,
              topic,
              match: replace,
              text,
              meta,
              topicOnly: context.scope.kind === 'team' && args.always !== true,
            })
        const visibility = context.scope.kind === 'group'
          ? 'The other members see it at their next step in this group'
          : 'Your other conversations see it at their next step'
        return res.changed ? `${res.message} ${visibility}; omnimux_bot_recall finds it now.` : res.message
      } catch (err) {
        throw normalizeWriteFailure(err)
      }
    },
  })

  const forgetTool = defineTool({
    name: 'omnimux_bot_forget',
    description: 'Remove one outdated or wrong entry from memory (own, group, or team). Use omnimux_bot_remember with replace when only part changed.',
    parameters: {
      entry: { type: 'string', required: true, description: 'Entry text or unique substring to remove.' },
      topic: { type: 'string', description: 'Optional topic name to narrow lookup.' },
      always: { type: 'boolean', description: 'Required true when deleting an always-loaded team MEMORY.md entry.' },
      scope: { type: 'string', description: 'Target scope: "own", "group", "team" (Main/group admin), or a Bot name (Main only).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      await rt.load()
      const context = buildWriteContext(args, exec)
      if (context.error) {
        throw new MemoryWriteError(context.error, context.denied ? 'memory/denied' : REFUSED)
      }
      const { topic, error } = parseTopicInput(args.topic)
      if (error) throw new MemoryWriteError(error, REFUSED)
      try {
        const res = await removeEntry({
          ...context,
          topic,
          match: args.entry,
          topicOnly: context.scope.kind === 'team' && args.always !== true,
        })
        return res.message
      } catch (err) {
        throw normalizeWriteFailure(err)
      }
    },
  })

  function renderSizeSummary(file, scope) {
    return `${bodySize(file)} / ${file.topic === undefined ? mainLimit(scope) : MEMORY_LIMITS.topic} chars`
  }

  function rankRecallHits(loadedScopes, rawQuery, day) {
    const queryWords = [...tokenizeQueryWords(rawQuery)].slice(0, QUERY_TERM_CAP)
    const expandedGroups = queryWords.map((word) => {
      if (!/[\u4e00-\u9fff]/.test(word)) return { word, terms: [word] }
      const tokens = new Set(word.match(/[a-z0-9]+/g) ?? [])
      for (const cjkRun of word.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
        for (let pos = 0; pos + 1 < cjkRun.length; pos += 1) tokens.add(cjkRun.slice(pos, pos + 2))
      }
      return { word, terms: [...new Set([word, ...tokens])] }
    })

    const flatList = loadedScopes.flatMap(({ tag, entries }) => entries.map(e => ({ entry: e, tag })))
    const bm25Map = new Map(rankEntries(flatList.map(item => item.entry), rawQuery).map(h => [h.entry, h.score]))
    const candidates = []
    for (const { entry, tag } of flatList) {
      const searchable = squash(`${entry.text} ${entry.file.topic ?? ''}`)
      const exactWords = expandedGroups.filter(g => searchable.includes(g.word)).length
      const matchedGroups = expandedGroups.filter(g => g.terms.some(t => searchable.includes(t))).length
      const termCount = expandedGroups.reduce((sum, g) => sum + g.terms.filter(t => searchable.includes(t)).length, 0)
      const bm25 = bm25Map.get(entry) ?? 0
      if (termCount > 0 || bm25 > 0) {
        candidates.push({ entry, tag, exactWords, matchedGroups, termCount, bm25, expired: isExpired(entry, day) })
      }
    }

    const full = candidates.filter(c => c.exactWords === expandedGroups.length)
    const pool = full.length > 0 ? full : candidates
    pool.sort((a, b) => (
      Number(a.expired) - Number(b.expired)
      || b.exactWords - a.exactWords
      || b.matchedGroups - a.matchedGroups
      || b.bm25 - a.bm25
      || b.termCount - a.termCount
    ))
    return { exactAll: full.length > 0, hits: pool.slice(0, RECALL_RESULT_CAP) }
  }

  const recallTool = defineTool({
    name: 'omnimux_bot_recall',
    description: 'Search long-term memory across own, group, and team scopes, inspect a topic file, or list saved topics when called empty.',
    parameters: {
      query: { type: 'string', description: 'Space-separated terms to rank and match across memory entries.' },
      topic: { type: 'string', description: 'Exact topic name (without brackets) to read whole.' },
      scope: { type: 'string', description: 'Scope filter: "own", "group", "team", or another non-private Bot name.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      await rt.load()
      const caller = resolveCaller(exec)
      if (!caller) return 'Only Bots on the team keep a memory.'
      const selfId = caller.bot.id
      const scoped = buildReadScopes(args.scope, selfId, caller.roomId)
      if (scoped.error) return scoped.error

      const topicArgRaw = args.topic !== undefined ? String(args.topic).trim() : ''
      const queryStr = String(args.query ?? '').trim().slice(0, 120)
      const isTopicLookup = topicArgRaw !== ''
      const isSearchQuery = !isTopicLookup && queryStr !== ''

      let scopeData
      try {
        scopeData = await settled(() => scoped.scopes.map(s => ({
          scope: s,
          tag: tagOfScope(s, selfId),
          label: scopeDisplayLabel(s, selfId),
          ...(isSearchQuery ? { entries: searchEntries(s) } : { files: loadScope(s) }),
        })))
      } catch (err) {
        return err.message
      }

      if (isTopicLookup) {
        const cleanedTopic = cleanTopic(args.topic)
        const topicMatches = cleanedTopic === undefined
          ? []
          : scopeData.flatMap((row) => {
              const matchedFile = row.files.find(f => f.topic === cleanedTopic)
              return matchedFile ? [{ ...row, file: matchedFile }] : []
            })
        if (topicMatches.length > 0) {
          const explicit = args.scope !== undefined && String(args.scope).trim() !== ''
          const rankedMatches = !explicit && caller.roomId !== undefined
            ? [...topicMatches.filter(m => m.scope.kind === 'group'), ...topicMatches.filter(m => m.scope.kind !== 'group')]
            : topicMatches
          const [head, ...tail] = rankedMatches
          const scopeBadge = item => (item.scope.kind === 'bot' ? (item.scope.botId === selfId ? 'own' : item.tag) : item.scope.kind)
          const alsoNote = tail.length > 0
            ? `\n\n(Also found topic [[${cleanedTopic}]] in ${tail.map(t => `${t.label} (scope "${scopeBadge(t)}")`).join(', ')}.)`
            : ''
          return `Topic [[${cleanedTopic}]] in ${head.label} (${renderSizeSummary(head.file, head.scope)}):\n${head.file.content.trim() || '(empty)'}${alsoNote}`
        }
        const topicIndex = scopeData.flatMap(({ tag, files }) => files.filter(f => f.topic).map(f => `[[${f.topic}]] (${tag})`))
        return `No topic [[${topicArgRaw.slice(0, 60)}]] there. Topics: ${topicIndex.join(', ') || 'none yet'}.`
      }

      const day = today()
      if (!isSearchQuery) {
        return scopeData.map(({ scope, tag, label, files }) => {
          const [mainFile, ...topicFiles] = files
          const heading = `${label[0].toUpperCase()}${label.slice(1)}`
          const topicsSummary = topicFiles.length > 0
            ? `; topics ${topicFiles.map(f => `[[${f.topic}]] (${f.entries.length})`).join(', ')}`
            : '; no topics'
          return [
            `${heading}: ${MAIN} has ${mainFile.entries.length} entries (${renderSizeSummary(mainFile, scope)})${topicsSummary}.`,
            ...mainFile.entries.map(e => formatScopedLine(tag, mainFile, e, day)),
          ].join('\n')
        }).join('\n\n')
      }

      const { exactAll, hits } = rankRecallHits(scopeData, queryStr, day)
      const labelList = scopeData.map(item => item.label)
      const joinedLabels = labelList.length > 2
        ? `${labelList.slice(0, -1).join(', ')}, and ${labelList.at(-1)}`
        : labelList.join(' and ')
      if (hits.length === 0) {
        return `Nothing in ${joinedLabels} mentions "${queryStr}". omnimux_bot_read_own_chat searches what was said.`
      }
      return [
        exactAll
          ? `Entries with "${queryStr}" in ${joinedLabels}:`
          : `No entry has all of "${queryStr}"; entries with the most of these words:`,
        ...hits.map(({ entry, tag }) => formatScopedLine(tag, entry.file, entry, day)),
      ].join('\n')
    },
  })

  const definitions = [rememberTool, forgetTool, recallTool]
  const whenMemory = ({ agent }) => Boolean(resolveCaller({ agent }))
  if (typeof ctx?.tools?.register === 'function') {
    for (const def of definitions) {
      const release = registerBotTool(ctx.tools, def, whenMemory)
      if (typeof release === 'function') disposers.push(release)
    }
  }

  function resolvePanelTarget(body) {
    if (body?.roomId !== undefined && body.roomId !== null && String(body.roomId) !== '') {
      const room = rt.roomOf(String(body.roomId))
      if (!room) throw createCodedError('Unknown group chat', 'not-found')
      return {
        id: room.id,
        name: room.name,
        group: true,
        keeper: keeperOf(room),
        tag: { sessionId: rt.sessionOfRoom?.(room) ?? room.id, kind: 'memory' },
        scopes: { group: groupScope(room.id) },
      }
    }
    const bot = rt.botOf(String(body?.botId ?? ''))
    if (!bot) throw createCodedError('Unknown Bot', 'not-found')
    return {
      id: bot.id,
      name: bot.name,
      group: false,
      keeper: bot,
      tag: { sessionId: rt.chatOf(bot.id), kind: 'memory', cacheKey: `mem-panel:${bot.id}` },
      scopes: { own: ownScope(bot.id), team: TEAM_SCOPE },
    }
  }

  const panelIdBody = panel => (panel.group ? { roomId: panel.id } : { botId: panel.id })
  const panelScopeLabel = (panel, scope) => (
    scope.kind === 'team' ? 'the team memory' : panel.group ? 'the group memory' : `${panel.name}'s memory`
  )

  function serializePanelEntries(loaded, day) {
    return Object.entries(loaded).flatMap(([tag, files]) => files.flatMap(file => file.entries.map(entry => ({
      scope: tag,
      file: file.file,
      topic: file.topic ?? null,
      text: entry.text,
      id: entryId(entry),
      added: entry.meta?.added ?? null,
      until: entry.meta?.until ?? null,
      pinned: entry.meta?.pinned ?? null,
      source: entry.meta?.source ?? null,
      by: entry.meta?.by ?? null,
      expired: isExpired(entry, day),
    }))))
  }

  function clipSummaryLines(files, maxChars, day) {
    const out = []
    let used = 0
    for (const file of files) {
      const prefix = file.topic ? `[[${file.topic}]] ` : ''
      for (const entry of file.entries) {
        if (isExpired(entry, day)) continue
        const line = `- ${prefix}${entry.text}`
        if (used + line.length > maxChars && out.length > 0) return out
        out.push(line)
        used += line.length
      }
    }
    return out
  }

  function launchPanelSummary(panel, loaded, language, hash, day) {
    if (closed) return
    const { keeper } = panel
    const model = keeper.model
    const job = (async () => {
      const budget = await estimatePanelCharBudget(keeper)
      if (closed) return
      const request = panel.group
        ? groupSummaryRequest({ name: panel.name, lines: clipSummaryLines(loaded.group, budget, day), language })
        : summaryRequest({
            name: panel.name,
            own: clipSummaryLines(loaded.own, Math.ceil(budget * 0.7), day),
            team: clipSummaryLines(loaded.team, Math.floor(budget * 0.3), day),
            language,
          })
      const text = await botShot(keeper, SUMMARY_SYSTEM, request, panel.tag)
      if (closed) return
      const record = { hash, text: text.slice(0, SUMMARY_TEXT_CAP), at: Date.now() }
      summaryCache.set(panel.id, record)
      summaryFailures.delete(panel.id)
      if (rt.readOnly() === undefined) {
        await writeText(summaryPathFor(panel.id), JSON.stringify(record, null, 2))
      }
      rt.emitMemoryChanged?.({ op: 'summary', id: panel.id })
    })()
      .catch(err => {
        if (closed) return
        summaryFailures.set(panel.id, { hash, model, message: err?.message ?? String(err) })
        rt.warn('omnimux-bots: memory summary for %s failed: %s', panel.name, err)
      })
      .finally(() => activeSummaries.delete(panel.id))
    activeSummaries.set(panel.id, job)
  }

  async function memoryView(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const day = today()
    const loaded = await settled(() => Object.fromEntries(
      Object.entries(panel.scopes).map(([tag, scope]) => [tag, loadScope(scope)]),
    ))
    const entries = serializePanelEntries(loaded, day)
    const activeCount = entries.filter(e => !e.expired).length
    const language = currentLanguage()
    const hash = createHash('sha256')
      .update(JSON.stringify([language, ...Object.values(loaded).map(files => buildActiveFileLines(files, day))]))
      .digest('hex')
    const saved = readCachedSummary(panel.id)
    const priorErr = summaryFailures.get(panel.id)
    const failed = priorErr?.hash === hash && priorErr.model === panel.keeper?.model ? priorErr : undefined
    const wantsSummary = body.regenerate === true || (body.summarize === true && saved?.hash !== hash && failed === undefined)
    if (wantsSummary && activeCount > 0 && panel.keeper !== undefined && !activeSummaries.has(panel.id)) {
      launchPanelSummary(panel, loaded, language, hash, day)
    }

    return {
      ...panelIdBody(panel),
      entries,
      sizes: Object.fromEntries(Object.entries(loaded).map(([tag, files]) => [tag, bodySize(files[0])])),
      limits: {
        ...MEMORY_LIMITS,
        ...Object.fromEntries(Object.entries(panel.scopes).map(([tag, scope]) => [tag, mainLimit(scope)])),
      },
      summary: activeCount > 0 && saved !== undefined ? { text: saved.text, at: saved.at } : null,
      fresh: activeCount === 0 || saved?.hash === hash,
      summarizing: activeSummaries.has(panel.id),
      tidy: tidySvc.tidyView(panel.scopes),
      keys: Object.fromEntries(Object.entries(panel.scopes).map(([tag, scope]) => [tag, scopeKey(scope)])),
      places: [
        ...Object.values(rt.state?.bots ?? {}).map(b => ({ key: scopeKey(ownScope(b.id)), kind: 'bot', name: b.name })),
        ...Object.values(rt.state?.rooms ?? {}).map(r => ({ key: scopeKey(groupScope(r.id)), kind: 'group', name: r.name })),
      ],
      memoryAutoRecall: rt.state?.prefs?.memoryAutoRecall !== false,
      error: failed !== undefined && !activeSummaries.has(panel.id) ? failed.message : null,
    }
  }

  function selectAskEntries(loadedScopes, question, charBudget) {
    const tagged = loadedScopes.flatMap(([tag, files]) => files.flatMap(file => file.entries.map(e => ({ ...e, file, scope: tag }))))
    const alwaysLoaded = tagged.filter(e => e.file.topic === undefined)
    const topicEntries = tagged.filter(e => e.file.topic !== undefined)
    let used = alwaysLoaded.reduce((acc, e) => acc + e.text.length, 0)
    const queryWords = tokenizeQueryWords(question)
    const rankedTopics = topicEntries
      .map((entry, idx) => {
        const entryWords = tokenizeQueryWords(`${entry.text} ${entry.file.topic ?? ''}`)
        let overlap = 0
        for (const w of entryWords) if (queryWords.has(w)) overlap += 1
        return { entry, idx, overlap }
      })
      .sort((a, b) => b.overlap - a.overlap
        || String(b.entry.meta?.added ?? '').localeCompare(String(a.entry.meta?.added ?? ''))
        || a.idx - b.idx)

    const picked = new Set()
    for (const { entry } of rankedTopics) {
      if (used + entry.text.length > charBudget) continue
      used += entry.text.length
      picked.add(entry)
    }
    return {
      numbered: [...alwaysLoaded, ...topicEntries.filter(e => picked.has(e))],
      left: topicEntries.length - picked.size,
    }
  }

  async function memoryAsk(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    if (!panel.keeper) throw createCodedError('No Bot is left in this group chat', 'conflict')
    const text = String(body.text ?? '').trim().slice(0, ASK_TEXT_CAP)
    if (text === '') throw createCodedError('Type a question or a change first', 'invalid')

    const budget = await estimatePanelCharBudget(panel.keeper)
    const loadedScopes = await settled(() => Object.entries(panel.scopes).map(([tag, scope]) => [tag, loadScope(scope)]))
    const { numbered, left } = selectAskEntries(loadedScopes, text, budget)
    const rawAnswer = await botShot(
      panel.keeper,
      askSystem(panel.group),
      askRequest({ name: panel.name, group: panel.group, numbered, left, language: currentLanguage(), text }),
      panel.tag,
    )
    const answer = parseAsk(rawAnswer)
    const meta = { source: 'memory panel', by: 'user', added: today() }
    const homeTag = panel.group ? 'group' : 'own'
    const applied = []

    for (const ch of answer.changes.slice(0, ASK_CHANGE_CAP)) {
      const op = String(ch?.op ?? '')
      const target = numbered[Number(ch?.entry) - 1]
      const tag = op === 'add' ? (ch.team === true && panel.scopes.team !== undefined ? 'team' : homeTag) : target?.scope ?? homeTag
      const scope = panel.scopes[tag]
      const label = panelScopeLabel(panel, scope)
      const next = cleanEntry(ch?.text)
      try {
        if (op !== 'add' && target === undefined) throw new Error(`There is no entry ${ch?.entry}.`)
        if (op === 'add' || op === 'edit') {
          const problem = entryProblem(next)
          if (problem) throw new Error(problem)
        }
        if (op === 'add') {
          await addEntry({ scope, text: next, meta, actor: SYSTEM_USER_ACTOR, label })
        } else if (op === 'edit') {
          await replaceEntry({ scope, topic: target.file.topic, match: target.text, text: next, meta, actor: SYSTEM_USER_ACTOR, label })
        } else if (op === 'remove') {
          await removeEntry({ scope, topic: target.file.topic, match: target.text, actor: SYSTEM_USER_ACTOR, label })
        } else {
          continue
        }
        applied.push({
          op,
          scope: tag,
          text: op === 'remove' ? target.text : next,
          ...(op === 'edit' ? { before: target.text } : {}),
          ok: true,
        })
      } catch (err) {
        applied.push({ op, scope: tag, text: next || target?.text || '', ok: false, error: err.message })
      }
    }
    return { reply: answer.reply, changes: applied, view: await memoryView(panelIdBody(panel)) }
  }

  function requireValidPanelEntry(raw) {
    const text = cleanEntry(raw)
    const problem = entryProblem(text)
    if (problem) throw createCodedError(problem, 'invalid')
    return text
  }

  const normalizeOptionalTopic = raw => (raw === null || raw === undefined || raw === '' ? undefined : cleanTopic(raw))

  async function memoryForget(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    await removeEntry({
      scope,
      topic: normalizeOptionalTopic(body.topic),
      match: String(body.text ?? ''),
      actor: SYSTEM_USER_ACTOR,
      label: panelScopeLabel(panel, scope),
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryEdit(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    const nextText = requireValidPanelEntry(body.next)
    const meta = { source: 'memory panel', by: 'user', added: today() }
    await replaceEntry({
      scope,
      topic: normalizeOptionalTopic(body.topic),
      match: String(body.text ?? ''),
      text: nextText,
      meta,
      actor: SYSTEM_USER_ACTOR,
      label: panelScopeLabel(panel, scope),
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryAdd(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    const text = requireValidPanelEntry(body.text)
    const meta = { source: 'memory panel', by: 'user', added: today() }
    await addEntry({
      scope,
      topic: normalizeOptionalTopic(body.topic),
      text,
      meta,
      actor: SYSTEM_USER_ACTOR,
      label: panelScopeLabel(panel, scope),
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryLayer(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = panel.scopes.team
    if (!scope) throw createCodedError('Only team entries have a place to move to', 'invalid')
    const topic = normalizeOptionalTopic(body.topic)
    const label = panelScopeLabel(panel, scope)

    await queued(async () => {
      await recoverPending()
      writable(scope, SYSTEM_USER_ACTOR)
      const files = loadScope(scope)
      const old = findOne(files, topic, String(body.text ?? ''), label)
      const always = body.always === true
      if (always === (old.file.topic === undefined)) return

      const line = old.file.lines[old.line]
      const remaining = old.file.lines.filter((_, idx) => idx !== old.line)
      const main = files[0]
      const steps = []
      let destFile = MAIN

      if (always) {
        const emptied = isEmptyTopic(remaining)
        const mainBase = main.lines.length > 0 ? main.lines : parseMemory(EMPTY_MAIN).lines
        const put = insertEntry(emptied ? removeLink(mainBase, old.file.topic) : mainBase, line)
        const updated = files.map(f => (f === old.file ? { ...f, ...parseMemory(joinLines(remaining)), content: joinLines(remaining) } : f))
        const room = makeRoom(updated, scope, put, line)
        steps.push(
          emptied ? removeStep(old.file.path) : writeStep(old.file.path, joinLines(remaining)),
          writeStep(main.path, joinLines(room.lines)),
          ...room.steps,
        )
      } else {
        const sharedTopic = roomInTopic(files, scope, TEAM_SHARED, line.length)
        destFile = `${sharedTopic}.md`
        const target = files.find(f => f.topic === sharedTopic)
        const base = target?.lines.length > 0 ? target.lines : parseMemory(`# ${sharedTopic}\n`).lines
        const left = main.links.includes(sharedTopic) ? remaining : addLink(remaining, sharedTopic)
        steps.push(
          writeStep(join(dirOf(scope), destFile), joinLines(insertEntry(base, line))),
          writeStep(main.path, joinLines(left)),
        )
      }
      await publish({
        op: 'move',
        scope: scopeKey(scope),
        steps,
        row: { op: 'move', scope: scopeKey(scope), file: old.file.file, to: destFile, ...actorMeta(SYSTEM_USER_ACTOR), after: line },
      })
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryMove(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const fromScope = resolvePanelScope(panel, body.scope)
    const toScope = parseScopeKey(body.to)
    if (!toScope) throw createCodedError('Choose where to move the entry', 'invalid')

    if (scopeKey(toScope) !== scopeKey(fromScope)) {
      await queued(async () => {
        await recoverPending()
        writable(fromScope, SYSTEM_USER_ACTOR)
        const files = loadScope(fromScope)
        const wantedTopic = normalizeOptionalTopic(body.topic)
        const file = files.find(f => f.topic === wantedTopic)
        const entry = file?.entries.find(e => e.text === body.text)
        if (!entry) throw createCodedError('This entry changed or moved. Reload the memory and try again.', NO_MATCH)
        const old = { ...entry, file }
        await addEntryNow({
          scope: toScope,
          topic: toScope.kind === 'team' ? TEAM_SHARED : undefined,
          text: old.text,
          meta: { ...old.meta, id: entryId(old) },
          actor: SYSTEM_USER_ACTOR,
          label: scopeDisplayLabel(toScope),
          moving: true,
        })
        await removeEntryNow({ scope: fromScope, files, old, actor: SYSTEM_USER_ACTOR, label: panelScopeLabel(panel, fromScope) })
      })
    }
    return await memoryView(panelIdBody(panel))
  }

  async function memoryPin(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    const topic = normalizeOptionalTopic(body.topic)
    const label = panelScopeLabel(panel, scope)

    await queued(async () => {
      await recoverPending()
      writable(scope, SYSTEM_USER_ACTOR)
      const old = findOne(loadScope(scope), topic, String(body.text ?? ''), label)
      const { pinned: _oldPin, ...meta } = old.meta
      const nextLine = formatEntry(old.text, {
        ...meta,
        id: entryId(old),
        ...(body.pin === true ? { pinned: 'user' } : {}),
      })
      const lines = [...old.file.lines]
      const before = lines[old.line]
      lines[old.line] = nextLine
      await publish({
        op: 'replace',
        scope: scopeKey(scope),
        steps: [writeStep(old.file.path, joinLines(lines))],
        row: { op: 'replace', scope: scopeKey(scope), file: old.file.file, ...actorMeta(SYSTEM_USER_ACTOR), before, after: nextLine },
      })
    })
    return await memoryView(panelIdBody(panel))
  }

  const compareTimeDesc = (a, b) => (a < b ? 1 : a > b ? -1 : 0)

  async function memoryHistory(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const before = body.before !== undefined && body.before !== null ? body.before : undefined

    const { page, hasMore, undone } = await settled(() => {
      const keys = new Set(Object.values(panel.scopes).map(scopeKey))
      const seenUndone = new Set()
      const collected = []
      let order = 0
      const streams = journalPathsOf(panel.scopes).map(path => ({
        iter: reverseJournalChunks(path),
        done: false,
        minTime: undefined,
      }))
      let dirty = false
      const sortCollected = () => {
        if (!dirty) return
        collected.sort((a, b) => compareTimeDesc(String(a.row.time ?? ''), String(b.row.time ?? '')) || a.order - b.order)
        dirty = false
      }
      const sliceCursor = () => {
        sortCollected()
        if (before === undefined) return collected
        const idx = collected.findIndex(item => item.row.id === before)
        return idx === -1 ? undefined : collected.slice(idx + 1)
      }

      try {
        while (true) {
          const active = streams.filter(s => !s.done)
          if (active.length === 0) break
          if (collected.length > HISTORY_PAGE_SIZE) {
            const slice = sliceCursor()
            if (slice !== undefined && slice.length > HISTORY_PAGE_SIZE) {
              const cutoff = String(slice[HISTORY_PAGE_SIZE].row.time ?? '')
              if (active.every(s => s.minTime !== undefined && s.minTime < cutoff)) break
            }
          }
          const nextStream = active.reduce((best, s) => {
            if (best.minTime === undefined) return best
            if (s.minTime === undefined) return s
            return s.minTime > best.minTime ? s : best
          })
          const step = nextStream.iter.next()
          if (step.done) {
            nextStream.done = true
            continue
          }
          let minTime = nextStream.minTime
          for (const row of step.value) {
            const t = String(row.time ?? '')
            if (t !== '' && (minTime === undefined || t < minTime)) minTime = t
            if (!keys.has(row.scope)) continue
            if (typeof row.restored === 'string') seenUndone.add(row.restored)
            if (row.op === 'add' || row.op === 'remove' || row.op === 'replace') {
              collected.push({ row, order: order++ })
              dirty = true
            }
          }
          nextStream.minTime = minTime
        }
      } finally {
        for (const s of streams) s.iter.return?.()
      }

      const slice = sliceCursor() ?? []
      return {
        page: slice.slice(0, HISTORY_PAGE_SIZE).map(item => item.row),
        hasMore: slice.length > HISTORY_PAGE_SIZE,
        undone: seenUndone,
      }
    })

    return {
      rows: page.map(row => ({
        id: row.id,
        time: row.time,
        op: row.op,
        scope: row.scope === 'team' ? 'team' : typeof row.scope === 'string' && row.scope.startsWith('group:') ? 'group' : 'own',
        text: splitMeta(String((row.op === 'remove' ? row.before : row.after) ?? '').replace(/^\s*[-*]\s+/, '')).text,
        by: row.actor === 'user' ? 'user' : String(row.actorName ?? row.actor ?? ''),
        restored: undone.has(row.id),
      })),
      more: hasMore ? page.at(-1).id : null,
    }
  }

  function loadOwnerJournalRows(panel) {
    const keys = new Set(Object.values(panel.scopes).map(scopeKey))
    const rows = []
    for (const path of journalPathsOf(panel.scopes)) {
      for (const row of readAllJournalRows(path)) {
        if (keys.has(row.scope)) rows.push(row)
      }
    }
    return rows.sort((a, b) => String(a.time ?? '').localeCompare(String(b.time ?? '')))
  }

  async function memoryRestore(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const id = String(body.id ?? '')
    if (id === '') throw createCodedError('Give the change log id of the change to restore.', 'invalid')

    await queued(async () => {
      await recoverPending()
      const rows = loadOwnerJournalRows(panel)
      const row = rows.find(r => r.id === id)
      if (!row) throw createCodedError('That change is not in the change log of this memory.', NO_MATCH)
      if (rows.some(r => r.restored === id)) throw createCodedError('That change is already restored.', NO_MATCH)

      const scope = parseScopeKey(row.scope)
      if (!scope || !isFlatMarkdownFile(row.file)) {
        throw createCodedError('That change is not a change that can be restored.', 'invalid')
      }
      if (row.op === 'archive') {
        throw createCodedError('An archived memory cannot be restored from the change log.', 'invalid')
      }
      if (row.op !== 'add' && row.op !== 'remove' && row.op !== 'replace') {
        throw createCodedError('That change is not a change that can be restored.', 'invalid')
      }
      writable(scope, SYSTEM_USER_ACTOR)
      const label = scopeDisplayLabel(scope)
      const files = loadScope(scope)
      const target = files.find(f => f.file === row.file)
      const base = { scope: scopeKey(scope), file: row.file, ...actorMeta(SYSTEM_USER_ACTOR), restored: row.id }

      if (row.op === 'add') {
        if (!target || typeof row.after !== 'string') {
          throw createCodedError('The entry the change added is not where the change log left it; it may have changed or been removed since.', NO_MATCH)
        }
        const matches = target.entries.filter(e => target.lines[e.line] === row.after)
        if (matches.length === 0) {
          throw createCodedError(`The entry the change added is no longer in ${label}; it may have changed or been removed since.`, NO_MATCH)
        }
        if (matches.length > 1) {
          throw createCodedError(`The line the change added is in ${label} more than once; restore it by hand so the wrong one is not removed.`, NO_MATCH)
        }
        if (secretEntry(row.after)) {
          throw createCodedError('The entry the change added cannot be taken out: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
        }
        const lines = target.lines.filter((_, idx) => idx !== matches[0].line)
        const empty = target.topic !== undefined && isEmptyTopic(lines)
        const steps = []
        if (empty) {
          steps.push(removeStep(target.path))
          const main = files[0]
          if (main.links.includes(target.topic)) {
            steps.push(writeStep(main.path, joinLines(removeLink(main.lines, target.topic))))
          }
        } else {
          steps.push(writeStep(target.path, joinLines(lines)))
        }
        await publish({
          op: 'remove',
          scope: scopeKey(scope),
          steps,
          row: { op: 'remove', ...base, before: row.after, ...(empty ? { removedTopic: true } : {}) },
        })
        return
      }

      if (row.op === 'remove') {
        if (!isRestoreEntryLine(row.before)) {
          throw createCodedError('That change is not a change that can be restored.', 'invalid')
        }
        if (secretEntry(row.before)) {
          throw createCodedError('The entry the change removed cannot be put back: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
        }
        const backText = splitMeta(row.before.replace(/^\s*[-*]\s+/, '')).text
        const problem = entryProblem(backText)
        if (problem !== undefined) {
          throw createCodedError(`The entry the change removed cannot be put back: ${problem}`, REFUSED)
        }
        const [dup] = matchEntries(allEntries(files), backText).filter(e => squash(e.text) === squash(backText))
        if (dup) {
          throw createCodedError(`The entry the change removed is already in ${label} (${fileDisplayName(dup.file)}); there is nothing to restore.`, NO_MATCH)
        }
        let file = target
        if (!file) {
          if (existsSync(join(dirOf(scope), row.file))) {
            file = files.find(f => f.file.toLowerCase() === row.file.toLowerCase())
            if (!file) {
              throw createCodedError(`A file named ${row.file} is already in ${label}; the entry the change took out can be restored by hand.`, NO_MATCH)
            }
          } else {
            const topic = row.removedTopic === true && row.file.endsWith('.md') && row.file !== MAIN ? row.file.slice(0, -3) : undefined
            if (!topic) throw createCodedError('The file the change took the entry from is gone; restore it by hand.', NO_MATCH)
            if (secretEntry(topic)) {
              throw createCodedError('The topic the change removed cannot be put back: its name looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
            }
            file = { topic, file: row.file, path: join(dirOf(scope), row.file), content: '', ...parseMemory(`# ${topic}\n`) }
          }
        }
        const { room, steps } = insertWithRoom(files, scope, file, row.before)
        await publish({
          op: 'add',
          scope: scopeKey(scope),
          steps,
          row: { op: 'add', ...base, file: file.file, after: row.before, ...movedRowMeta(room) },
        })
        return
      }

      if (!isRestoreEntryLine(row.before)) {
        throw createCodedError('That change is not a change that can be restored.', 'invalid')
      }
      if (secretEntry(row.before)) {
        throw createCodedError('The entry the change changed cannot be put back: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
      }
      if (!target || typeof row.after !== 'string') {
        throw createCodedError('The entry the change changed is not where the change log left it; it may have changed or been removed since.', NO_MATCH)
      }
      const matches = target.entries.filter(e => target.lines[e.line] === row.after)
      if (matches.length === 0) {
        throw createCodedError(`The entry the change changed is no longer in ${label}; it may have changed or been removed since.`, NO_MATCH)
      }
      if (matches.length > 1) {
        throw createCodedError(`The line the change changed is in ${label} more than once; restore it by hand so the wrong one is not changed.`, NO_MATCH)
      }
      const backText = splitMeta(row.before.replace(/^\s*[-*]\s+/, '')).text
      const problem = entryProblem(backText)
      if (problem !== undefined) {
        throw createCodedError(`The entry the change changed cannot be put back: ${problem}`, REFUSED)
      }
      const same = matchEntries(allEntries(files), backText).find(
        e => squash(e.text) === squash(backText) && !(e.file === target && e.line === matches[0].line),
      )
      if (same) {
        throw createCodedError(`The entry the change changed is already in ${label} (${fileDisplayName(same.file)}); there is nothing to restore.`, NO_MATCH)
      }
      if (secretEntry(row.after)) {
        throw createCodedError('The entry the change wrote cannot be taken out: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
      }
      const lines = [...target.lines]
      lines[matches[0].line] = row.before
      const room = target.topic === undefined ? makeRoom(files, scope, lines, row.before) : { lines, moved: [], steps: [], topics: [] }
      await publish({
        op: 'replace',
        scope: scopeKey(scope),
        steps: [writeStep(target.path, joinLines(room.lines)), ...room.steps],
        row: { op: 'replace', ...base, before: row.after, after: row.before, ...movedRowMeta(room) },
      })
    })
    return await memoryView(panelIdBody(panel))
  }

  const reviewSvc = installReview(rt, {
    root,
    reviewOn: () => rt.state?.prefs?.memoryReview !== false,
    mainLimit,
    TEAM: TEAM_SCOPE,
    ownScope,
    groupScope,
    keeperOf,
    writesTeam,
    labelOf: scopeDisplayLabel,
    fileName: fileDisplayName,
    today,
    writeText,
    settled,
    loadScope,
    addEntry,
    replaceEntry,
    removeEntry,
    entryProblem,
    secretEntry,
    botShot,
    languageNow: currentLanguage,
    taskOwnerOf: resolveTaskOwner,
  })

  const tidySvc = installTidy(rt, {
    TEAM: TEAM_SCOPE,
    ownScope,
    groupScope,
    keeperOf,
    scopeKey,
    dirOf,
    today,
    queued,
    recoverPending,
    writable,
    settled,
    loadScope,
    searchEntries,
    publish,
    writeStep,
    removeStep,
    appendStep,
    truncateStep,
    writeText,
    botShot,
    languageNow: currentLanguage,
    allEntries,
    entryProblem,
    USER: SYSTEM_USER_ACTOR,
    changedSince,
    noteWindow,
    windowUsable,
    readdGuarded,
  })

  async function memoryTidyUndo(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    if (body.scope === undefined || body.scope === null || body.scope === '') {
      throw createCodedError('Unknown memory', 'not-found')
    }
    const scope = resolvePanelScope(panel, body.scope)
    await tidySvc.undoTidy(scope, String(body.batch ?? ''))
    return await memoryView(panelIdBody(panel))
  }

  async function memoryTidyRun(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    await tidySvc.tidyNow(scopeKey(scope))
    return await memoryView(panelIdBody(panel))
  }

  async function setMemoryConfig(body = {}) {
    await rt.load()
    validateMemoryConfigPatch(body)
    if (typeof rt.updateMemoryPrefs === 'function') {
      await rt.updateMemoryPrefs(body)
    }
    rt.emitMemoryChanged?.({ op: 'config' })
    return {
      ok: true,
      memoryAutoRecall: rt.state?.prefs?.memoryAutoRecall !== false,
      memoryLimits: rt.state?.prefs?.memoryLimits ?? {},
    }
  }

  async function memoryEndpoint(endpoint, body = {}) {
    switch (endpoint) {
      case 'memory-view': return memoryView(body)
      case 'memory-ask': return memoryAsk(body)
      case 'memory-add': return memoryAdd(body)
      case 'memory-edit': return memoryEdit(body)
      case 'memory-forget': return memoryForget(body)
      case 'memory-pin': return memoryPin(body)
      case 'memory-tidy-undo': return memoryTidyUndo(body)
      case 'memory-tidy': return memoryTidyRun(body)
      case 'memory-layer': return memoryLayer(body)
      case 'memory-move': return memoryMove(body)
      case 'memory-history': return memoryHistory(body)
      case 'memory-restore': return memoryRestore(body)
      case 'memory-config': return setMemoryConfig(body)
      default: throw createCodedError(`Unknown endpoint ${endpoint}`, 'not-found')
    }
  }

  function close() {
    if (closed) return
    closed = true
    for (const controller of [...activeControllers]) {
      try { controller.abort(new Error('Memory service closed.')) } catch {}
    }
    activeControllers.clear()
    recall?.close?.()
    reviewSvc?.close?.()
    tidySvc?.close?.()
    for (const off of disposers.splice(0)) {
      try { off() } catch {}
    }
  }

  async function flush({ timeoutMs } = {}) {
    const summaryWait = Promise.allSettled([...activeSummaries.values()])
    const capMs = typeof timeoutMs === 'number' && timeoutMs >= 0
      ? timeoutMs
      : (closed ? SHUTDOWN_FLUSH_TIMEOUT_MS : 0)
    const boundedSummaries = capMs > 0
      ? new Promise(resolve => {
          const timer = setTimeout(resolve, capMs)
          timer.unref?.()
          summaryWait.then(() => { clearTimeout(timer); resolve() })
        })
      : summaryWait
    await Promise.allSettled([store.flush(), boundedSummaries])
  }

  const api = {
    memoryEnabled: true,
    definitions,
    renewMemory,
    freshMemoryView,
    archiveBotMemory,
    archiveGroupMemory,
    migratePrivateJournal: botId => store.migratePrivateJournal(botId),
    memoryEndpoint,
    memoryView,
    memoryAsk,
    memoryAdd,
    memoryEdit,
    memoryForget,
    memoryPin,
    memoryLayer,
    memoryMove,
    memoryHistory,
    memoryRestore,
    memoryTidyUndo,
    memoryTidyRun,
    setMemoryConfig,
    memoryReviews: reviewSvc.memoryReviews,
    memoryNews,
    botShot,
    tidyMemoryNow: tidySvc.tidyNow,
    tidyMemoryTick: tidySvc.tidyTick,
    recoverMemory: recover,
    flush,
    pruneMemorySnapshots: pruneSnapshots,
    close,
  }
  Object.assign(rt, api)
  return api
}
