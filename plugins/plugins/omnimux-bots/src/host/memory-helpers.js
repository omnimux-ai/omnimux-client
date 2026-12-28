import {
  MAIN,
  MEMORY_LIMITS,
  ROUTED,
  cleanTopic,
  entryId,
  formatEntry,
  isExpired,
  squash,
} from '../vendor/memory-entries.js'
import { rankEntries } from '../vendor/memory-search.js'
import { splitRef } from './context-runtime.js'
import { createCodedError } from './memory-store.js'

export const HISTORY_PAGE_SIZE = 50
export const QUERY_TERM_CAP = 12
export const RECALL_RESULT_CAP = 12
export const ASK_TEXT_CAP = 2_000
export const ASK_CHANGE_CAP = 10
export const SUMMARY_TEXT_CAP = 4_000
export const PANEL_BUDGET_CAP = 40_000
export const PANEL_MIN_BUDGET = 4_000
export const AUX_CALL_TIMEOUT_MS = 60_000
export const SHUTDOWN_FLUSH_TIMEOUT_MS = 1_000

export const EMPTY = 'memory/empty'
export const FAILED = 'memory/failed'
export const EMPTY_ENTRY_MSG = 'Write one short fact to save.'
export const ROUTED_TOOL_CODES = new Set([EMPTY, ...ROUTED])

export class MemoryWriteError extends Error {
  constructor(message, code = FAILED) {
    super(message)
    this.name = 'MemoryWriteError'
    this.code = code
  }
}

export function tokenizeQueryWords(text) {
  return new Set(squash(text).split(' ').filter(Boolean))
}

export function fileDisplayName(file) {
  return file?.topic === undefined ? MAIN : `[[${file.topic}]]`
}

export function formatScopedLine(tag, file, entry, day) {
  const loc = `${tag} / ${fileDisplayName(file)}`
  const rendered = formatEntry(entry.text, entry.meta).slice(2)
  return `[${loc}] ${rendered}${isExpired(entry, day) ? ' [expired]' : ''}`
}

export function buildActiveFileLines(files, day) {
  return files.map(file => [
    file.file,
    file.entries.filter(entry => !isExpired(entry, day)).map(entry => entry.text),
  ])
}

export function resolvePanelScope(panel, rawScope) {
  if (rawScope === undefined || rawScope === null || rawScope === '') {
    return panel.scopes[panel.group ? 'group' : 'own']
  }
  const key = String(rawScope)
  if (!Object.hasOwn(panel.scopes, key)) {
    throw createCodedError(`Unknown or unavailable scope "${key}".`, 'invalid')
  }
  return panel.scopes[key]
}

export function validateMemoryConfigPatch(patch, { isLocalAgentRoute } = {}) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    throw createCodedError('Memory configuration must be a plain object.', 'invalid')
  }
  if (patch.autoRecall !== undefined && typeof patch.autoRecall !== 'boolean') {
    throw createCodedError('autoRecall must be a boolean.', 'invalid')
  }
  if (patch.auxiliaryModel !== undefined) {
    if (patch.auxiliaryModel !== null && typeof patch.auxiliaryModel !== 'string') {
      throw createCodedError('Choose a model API for auxiliary tasks.', 'invalid')
    }
    const raw = patch.auxiliaryModel === null ? '' : patch.auxiliaryModel.trim()
    if (raw !== '') {
      const parsed = splitRef(raw)
      if (
        !parsed?.provider
        || !parsed?.model
        || isLocalAgentRoute?.(parsed.provider) === true
        || parsed.provider.startsWith('local-')
      ) {
        throw createCodedError('Choose a model API for auxiliary tasks.', 'invalid')
      }
    }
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

export function isFlatMarkdownFile(name) {
  if (name === MAIN) return true
  if (typeof name !== 'string' || !name.endsWith('.md')) return false
  if (/[/\\:]/.test(name)) return false
  for (const ch of name) {
    if (ch < ' ' || ch === '\x7f') return false
  }
  return true
}

export function isRestoreEntryLine(line) {
  return typeof line === 'string' && !/[\r\n]/.test(line) && /^\s*[-*]\s+\S/.test(line)
}

export function parseTopicInput(raw) {
  if (raw === undefined || raw === null) return { topic: undefined }
  const cleaned = cleanTopic(raw)
  if (cleaned === undefined) {
    return { error: 'Give a short plain topic name, like "travel" or "project-x".' }
  }
  return { topic: cleaned }
}

export function disabledMemoryApi() {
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

export function normalizeWriteFailure(err) {
  if (err instanceof MemoryWriteError) return err
  const code = ROUTED_TOOL_CODES.has(err?.code) ? err.code : FAILED
  return new MemoryWriteError(err?.message ?? String(err), code)
}

export function extractProviderFailure(result) {
  if (!result || typeof result !== 'object') return undefined
  if (typeof result.error === 'string' && result.error.trim() !== '') return result.error.trim()
  if (result.error?.message) return String(result.error.message)
  if (result.stopReason === 'error' || result.status === 'error' || result.ok === false) {
    return String(result.message ?? result.errorMessage ?? 'Auxiliary completion failed.')
  }
  return undefined
}

export function rankRecallHits(loadedScopes, rawQuery, day) {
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

export function serializePanelEntries(loaded, day) {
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

export function clipSummaryLines(files, maxChars, day) {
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

export function selectAskEntries(loadedScopes, question, charBudget) {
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
