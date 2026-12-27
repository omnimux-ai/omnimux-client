import { isContextOnlySource } from '../vendor/context-messages.js'
import { REPLY_KIND, toolArgSummary } from '../vendor/context-pack.js'
import { redactSecretsForLog } from '../vendor/secret-mask.js'
import { BOTS_SOURCE_KIND, textOf } from './delivery.js'
import {
  collectErrorMessages,
  hasRateOrOutputConfigRejection,
  isCombinedOverflowMessage,
  isTokenContextOverflow,
} from './overload.js'

export const SCAN_PAGES_LIMIT = 10
export const TRAIL_TIMEOUT_MS = 60_000

const REQUIRED_NOTE_HEADINGS = [
  ['Goals', true],
  ['Constraints and preferences', false],
  ['Progress', true],
  ['Decisions', false],
  ['Facts to keep', false],
  ['Open threads', false],
  ['Next step', true],
  ['Where to look', false],
]

export const HANDOFF_NOTE_INSTRUCTIONS = [
  'The conversation is switching to a fresh session part.',
  'Write a structured handoff note using these exact headings:',
  ...REQUIRED_NOTE_HEADINGS.map(([title]) => `## ${title}`),
  'Output plain Markdown text only, without calling any tools.',
].join('\n')

export const FOLDER_NOTE_INSTRUCTIONS = [
  'The working directory changed, so the conversation is switching to a fresh session part.',
  'Write a concise handoff note with the same section headings:',
  ...REQUIRED_NOTE_HEADINGS.map(([title]) => `## ${title}`),
  'Output plain Markdown text only, without calling any tools.',
].join('\n')

export const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped', 'cancelled'])
export const HELD_RETRY_MS = Object.freeze([5_000, 15_000, 60_000, 300_000])
export const HELD_RETRY_MAX_ATTEMPTS = HELD_RETRY_MS.length + 1
export const HELD_RETRY_MAX_AGE_MS = 15 * 60_000

export const isSwitchingStalled = owner => owner?.stalled === true
export const isCleanupOnlySwitching = owner => owner?.archiveOnly === true || owner?.orphanOnly === true

/**
 * Combine base live-activity signals (`running-jobs`, `running-subagents`, `pending-question`,
 * `pending-view`, `active-goal`) with `coordDb` open wait inspection (`waiting-work`,
 * `hasDelegatedWorkWait`) while filtering out wedged `room_work` rows with no open waits
 * and no unread inbox work (#3996, #4000).
 */
export function inspectActiveWorkSignals({ agent, baseSignals, coordDb, locateSessionOwner } = {}) {
  const reasons = [...(Array.isArray(baseSignals?.reasons) ? baseSignals.reasons : [])]
  let hasLiveActivity = Boolean(baseSignals?.liveActivity ?? baseSignals?.hasLiveActivity)
  let hasDelegatedWorkWait = false
  const id = agent?.id ?? agent?.session?.id

  if (id && coordDb && !coordDb.isClosed?.()) {
    const works = []
    const seenIds = new Set()
    const addWork = (w) => {
      if (w && !seenIds.has(w.workId) && !TERMINAL_WORK_STATUSES.has(w.status)) {
        seenIds.add(w.workId)
        works.push(w)
      }
    }
    const owner = locateSessionOwner?.(id)
    if (owner?.botId !== undefined && owner?.roomId === undefined) {
      addWork(coordDb.getForegroundWork?.(owner.botId))
    }
    addWork(coordDb.getWorkBySessionId?.(id))
    if (typeof coordDb.listWorks === 'function') {
      for (const w of coordDb.listWorks({ activeOnly: true, limit: -1 })) {
        if (w?.sessionId === id) addWork(w)
      }
    }

    for (const work of works) {
      if (typeof coordDb.listWaits === 'function') {
        const openRequired = coordDb.listWaits({ workId: work.workId, status: 'open', limit: 20 })
          .filter(w => w.required !== false)
        if (openRequired.length > 0) {
          if (!reasons.includes('waiting-work')) reasons.push('waiting-work')
          hasLiveActivity = true
          if (openRequired.some(w => w.kind === 'call')) {
            hasDelegatedWorkWait = true
            break
          }
        }
      }
    }
    if (!reasons.includes('waiting-work') && works.some((work) => {
      if (work.status !== 'waiting') return false
      if (work.kind === 'room_work' && typeof coordDb.listWaits === 'function') {
        const hasOpenWaits = coordDb.listWaits({ workId: work.workId, status: 'open', limit: 1 }).length > 0
        const hasUnread = typeof coordDb.listInbox === 'function'
          && coordDb.listInbox(work.workId, { unreadOnly: true, includeNotes: false, limit: 1 }).length > 0
        if (!hasOpenWaits && !hasUnread) return false
      }
      return true
    })) {
      reasons.push('waiting-work')
      hasLiveActivity = true
    }
  }

  return {
    reasons,
    liveActivity: hasLiveActivity,
    hasLiveActivity,
    hasDelegatedWorkWait,
  }
}

export function isOverflowFailure(err) {
  if (hasRateOrOutputConfigRejection(err)) return false
  if (err?.code === 'CONTEXT_WINDOW_EXCEEDED' || err?.failure?.code === 'CONTEXT_WINDOW_EXCEEDED') return true
  if (isTokenContextOverflow(err)) return true
  const messages = collectErrorMessages(err)
  return messages.some(msg => (
    isCombinedOverflowMessage(msg)
    || /\b413 status code\b|payload too large|request (?:body|entity) too large|length limit exceeded/i.test(msg)
  ))
}

export function estimateTokensSimple(value) {
  return Math.ceil(String(value ?? '').length / 4)
}

export function clipWithReason(value, maxLen, reason = 'cut') {
  const str = String(value ?? '')
  return str.length > maxLen ? `${str.slice(0, maxLen)} …(${reason})` : str
}

export function wakesModel(source) {
  return source === undefined || source === null || !isContextOnlySource(source)
}

export function createClock(timeZone) {
  const mkFmt = tz => new Intl.DateTimeFormat('sv-SE', {
    ...(tz ? { timeZone: tz } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  let fmt
  try {
    fmt = mkFmt(timeZone)
  } catch {
    fmt = mkFmt(undefined)
  }
  return (val) => {
    const ms = typeof val === 'number' ? val : Date.parse(String(val ?? ''))
    return Number.isFinite(ms) ? fmt.format(ms) : ''
  }
}

export function cardText(rawArgs) {
  let payload = rawArgs
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload) } catch { return '' }
  }
  const question = typeof payload?.question === 'string' ? payload.question.trim() : ''
  const rawOptions = Array.isArray(payload?.options) ? payload.options : []
  if (rawOptions.some(opt => typeof opt?.label !== 'string')) return ''
  const labels = rawOptions.map(opt => opt.label.trim()).filter(Boolean)
  if (!question || labels.length === 0) return ''
  const detail = typeof payload.detail === 'string' ? payload.detail.trim() : ''
  return `[Question card] ${question}${detail ? ` (${detail})` : ''}\nOptions: ${labels.join(' / ')}`
}

export function readReply(rawText) {
  let obj
  try { obj = JSON.parse(rawText) } catch { return undefined }
  if (obj?.kind === 'answer_to_pending_handoff') {
    if (typeof obj.callId !== 'string' || typeof obj.reason !== 'string') return undefined
    const outcome = (obj.outcome === 'skipped' || obj.outcome === 'returned') ? obj.outcome : 'done'
    return {
      handoff: {
        callId: obj.callId,
        reason: obj.reason,
        note: typeof obj.note === 'string' ? obj.note : '',
        outcome,
      },
    }
  }
  if (Array.isArray(obj?.views)) {
    return {
      views: obj.views,
      ...(typeof obj.issueReportResult === 'string' ? { issueReportResult: obj.issueReportResult } : {}),
    }
  }
  const questions = Array.isArray(obj?.questions)
    ? obj.questions.filter(q => typeof q?.id === 'string' && typeof q.question === 'string')
    : []
  if (questions.length === 0) return undefined
  const answers = Array.isArray(obj.answers)
    ? obj.answers.filter(a => typeof a?.id === 'string' && Array.isArray(a.selected))
    : []
  return { questions, answers }
}

export function replyText(rawText) {
  const decoded = readReply(rawText)
  if (!decoded) return rawText
  if (decoded.handoff) {
    const { reason, note, outcome } = decoded.handoff
    return `[Browser handoff] ${note === '' ? reason : `${reason} — ${note}`}\nAnswer: ${outcome}`
  }
  if (decoded.views) {
    const lines = decoded.views.map(v => `[View reply] ${v?.title ?? v?.id ?? 'view'}: ${v?.summary ?? JSON.stringify(v)}`).join('\n')
    return decoded.issueReportResult === undefined ? lines : `${lines}\n${decoded.issueReportResult}`
  }
  return decoded.questions.map((q) => {
    const ans = decoded.answers.find(a => a.id === q.id)
    const picks = [...(ans?.selected ?? []), ...(ans?.custom ? [ans.custom] : [])]
    return `[Answer to question card] ${q.question}\nAnswer: ${picks.length > 0 ? picks.join(', ') : '(skipped)'}`
  }).join('\n\n')
}

export function historyEntry(event, group) {
  if (!event || typeof event !== 'object') return undefined
  if (event.type === 'assistant/message') {
    const text = textOf(event.data?.message?.content ?? event.data?.content)
    return text === '' ? undefined : { answer: true, text }
  }
  const toolName = (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') ? event.data?.name : undefined
  if (toolName === 'ask_user' && !group) {
    const text = cardText(event.data?.arguments)
    return text === '' ? undefined : { answer: true, text }
  }
  const source = event.data?.source
  if (event.type === 'user/message' && source?.kind === REPLY_KIND) {
    const raw = textOf(event.data?.content ?? event.data?.message?.content)
    return { answer: false, who: 'user', text: replyText(raw), keepAnswers: true }
  }
  if (event.type === 'user/message' && source?.kind === 'schedule') {
    const raw = textOf(event.data?.content ?? event.data?.message?.content)
    return raw === '' ? undefined : { answer: false, who: 'bot', text: `[Scheduled reminder] ${raw}`, keepAnswers: true }
  }
  if (event.type !== 'user/message' || (source?.kind !== 'user' && source?.kind !== BOTS_SOURCE_KIND)) {
    return undefined
  }
  const text = textOf(event.data?.content ?? event.data?.message?.content)
  const fromBots = source.kind === BOTS_SOURCE_KIND
  const ignored = (fromBots && (
    source.handoff === true
    || source.role === 'kickoff'
    || source.role === 'goal'
    || source.role === 'task-handoff'
  )) || (!group && text.startsWith('[Group chat'))
  return {
    answer: false,
    who: fromBots ? 'bot' : 'user',
    text: ignored ? '' : text,
    keepAnswers: !ignored || (fromBots && source.resume === true),
  }
}

function scanNonFencedLines(lines, visitor) {
  let activeChar = ''
  let activeLen = 0
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]
    if (!activeChar) {
      const match = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line)
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        activeChar = match[1][0]
        activeLen = match[1].length
        continue
      }
      visitor(line, idx)
    } else {
      const endRe = new RegExp(`^ {0,3}${activeChar === '`' ? '`' : '~'}{${activeLen},}[ \\t]*$`)
      if (endRe.test(line)) {
        activeChar = ''
        activeLen = 0
      }
    }
  }
}

export function canonicalHeadings(noteText, expectedHeadings) {
  const lines = noteText.split('\n')
  const headingLines = []
  scanNonFencedLines(lines, (line, idx) => {
    if (/^##\s+\S/.test(line)) headingLines.push(idx)
  })
  const headingTitle = idx => lines[idx].replace(/^##\s+/, '').trim()
  if (headingLines.length !== expectedHeadings.length) return noteText
  if (headingLines.every((idx, pos) => headingTitle(idx) === expectedHeadings[pos])) return noteText
  if (headingLines.some((idx, pos) => expectedHeadings.includes(headingTitle(idx)) && headingTitle(idx) !== expectedHeadings[pos])) {
    return noteText
  }
  headingLines.forEach((idx, pos) => { lines[idx] = `## ${expectedHeadings[pos]}` })
  return lines.join('\n')
}

function unwrapOuterCodeFence(rawText) {
  const trimmed = rawText.trim()
  const lines = trimmed.split(/\r?\n/)
  if (lines.length < 3) return trimmed
  const open = /^(`{3,}|~{3,})(?:markdown|md|text)?[ \t]*$/i.exec(lines[0])
  if (!open) return trimmed
  const ch = open[1][0]
  const len = open[1].length
  const closeRe = new RegExp(`^ {0,3}${ch === '`' ? '`' : '~'}{${len},}[ \\t]*$`)
  if (!closeRe.test(lines[lines.length - 1])) return trimmed
  for (let i = 1; i < lines.length - 1; i += 1) {
    if (closeRe.test(lines[i])) return trimmed
  }
  return lines.slice(1, -1).join('\n').trim()
}

export function normalizeNoteHeadings(raw, names = REQUIRED_NOTE_HEADINGS.map(([title]) => title)) {
  const cleaned = unwrapOuterCodeFence(String(raw ?? ''))
  return cleaned === '' ? '' : canonicalHeadings(cleaned, names)
}

export function findMissingRequiredSections(note) {
  if (!note.trim()) return REQUIRED_NOTE_HEADINGS.map(([title]) => title)
  const populated = new Set()
  let activeSection
  let charCount = 0
  const commit = () => {
    if (activeSection !== undefined && charCount >= 8) populated.add(activeSection)
  }
  scanNonFencedLines(note.split('\n'), (line) => {
    const m = /^##\s+(.+?)\s*$/.exec(line)
    if (m) {
      commit()
      activeSection = m[1].trim()
      charCount = 0
    } else if (activeSection !== undefined) {
      charCount += line.trim().length
    }
  })
  commit()
  return REQUIRED_NOTE_HEADINGS
    .filter(([, required]) => required)
    .map(([title]) => title)
    .filter(title => !populated.has(title))
}

export function acceptPartialNote(note, missing) {
  const allTitles = REQUIRED_NOTE_HEADINGS.map(([title]) => title)
  const hitCount = allTitles.filter(t => new RegExp(`^##\\s+${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').test(note)).length
  const bodyLen = note.replace(/^##.*$/gm, '').trim().length
  const requiredCount = REQUIRED_NOTE_HEADINGS.filter(([, req]) => req).length
  return hitCount >= Math.floor(allTitles.length / 2) && bodyLen >= 40 && missing.length < requiredCount
}

export function serializeMessagesForAux(messages) {
  const out = []
  const appendMsg = (role, text, source) => {
    const clean = String(text ?? '').trim()
    if (!clean) return
    const prev = out.at(-1)
    if (prev && prev.role === role && Array.isArray(prev.content) && prev.content.every(b => b?.type === 'text')) {
      prev.content = [{ type: 'text', text: `${textOf(prev.content)}\n${clean}` }]
      return
    }
    out.push({ role, content: [{ type: 'text', text: clean }], ...(source !== undefined ? { source } : {}) })
  }

  for (const msg of messages ?? []) {
    if (msg?.role === 'system') continue
    if (msg?.role === 'tool') {
      const redacted = redactSecretsForLog(textOf(msg.content)).trim()
      const tag = `[tool result${msg.toolCallId ? ` (${msg.toolCallId})` : ''}${msg.isError ? ', error' : ''}]`
      appendMsg('user', redacted ? `${tag}: ${clipWithReason(redacted, 2_000, 'truncated')}` : tag)
      continue
    }
    const blocks = Array.isArray(msg?.content) ? msg.content : [{ type: 'text', text: textOf(msg?.content) }]
    const containsToolsOrReasoning = blocks.some(b => b?.type === 'tool-call' || b?.type === 'tool-result' || b?.type === 'reasoning')
    if (!containsToolsOrReasoning) {
      appendMsg(msg?.role === 'assistant' ? 'assistant' : 'user', textOf(blocks), msg?.source)
      continue
    }
    const parts = []
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text)
      } else if (block?.type === 'tool-call') {
        const name = typeof block.name === 'string' ? block.name : 'tool'
        const arg = toolArgSummary(block.arguments ?? block.input)
        parts.push(arg ? `[tool call: ${name}(${arg})]` : `[tool call: ${name}]`)
      } else if (block?.type === 'tool-result') {
        const redacted = redactSecretsForLog(typeof block.content === 'string' ? block.content : textOf(block.content)).trim()
        const tag = `[tool result${block.toolCallId ? ` (${block.toolCallId})` : ''}${block.isError ? ', error' : ''}]`
        parts.push(redacted ? `${tag}: ${clipWithReason(redacted, 2_000, 'truncated')}` : tag)
      }
    }
    appendMsg(msg?.role === 'assistant' ? 'assistant' : 'user', parts.join('\n'), msg?.source)
  }
  return out
}

export function buildTrimmedExcerptMessages(messages, prompt) {
  const nonSystem = (messages ?? []).filter(m => m?.role !== 'system').slice(-24)
  const lines = []
  let totalChars = 0
  for (const msg of [...nonSystem].reverse()) {
    const flat = textOf(msg?.content).replace(/\s+/g, ' ').trim()
    if (!flat) continue
    const speaker = msg.role === 'assistant' ? 'Assistant' : (msg.role === 'tool' ? 'Tool' : 'User')
    const line = `${speaker}: ${flat.slice(0, 1_500)}`
    if (lines.length > 0 && totalChars + line.length > 24_000) break
    lines.push(line)
    totalChars += line.length
  }
  const excerpt = lines.reverse().join('\n')
  const promptBody = excerpt ? `Recent conversation excerpt (oldest first):\n${excerpt}\n\n${prompt}` : prompt
  return [{ role: 'user', content: [{ type: 'text', text: promptBody }] }]
}

export function movePendingCardsOnDraft(draft, fromSid, toSid) {
  if (draft.questions?.[fromSid] !== undefined) {
    const card = draft.questions[fromSid]
    draft.questions[toSid] = (card.callId && !card.callSessionId) ? { ...card, callSessionId: fromSid } : card
    delete draft.questions[fromSid]
  }
  if (draft.views?.[fromSid] !== undefined) {
    const view = draft.views[fromSid]
    draft.views[toSid] = (view.callId && !view.callSessionId) ? { ...view, callSessionId: fromSid } : view
    delete draft.views[fromSid]
  }
}
