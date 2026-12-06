/**
 * OmniMux Bots conversation part lifecycle, Context Steward integration,
 * checkpoint compaction overrides (`ctx.compaction`), externalized segment notes,
 * and zero-LLM handoff acknowledgement via Hub `omnimuxBotLlmBridge`.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isContextOnlySource } from '../vendor/context-messages.js'
import {
  REPLY_KIND,
  buildCheckpointPack,
  buildHandoffPack,
  extractToolTrail,
  toolArgSummary,
} from '../vendor/context-pack.js'
import { redactSecretsForLog } from '../vendor/secret-mask.js'
import {
  CHECKPOINT_PROMPT,
  STEWARD_SYSTEM,
  checkpointCount,
  checkpointTail,
  checkpointTailNote,
  checkpointText,
  parseDecision,
  selectRetainedRange,
  stewardRequest,
} from '../vendor/steward.js'
import { pushThreadPart, successorOfMovedPart, threadOfPart } from '../vendor/threads.js'
import { createContextRuntime, splitRef } from './context-runtime.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK, deliverPrompt, textOf } from './delivery.js'

const COMPACTION_MARK = Symbol.for('omnimux-bots/compaction')
const SCAN_PAGES_LIMIT = 10
const READ_TIMEOUT_MS = 15_000
const TRAIL_TIMEOUT_MS = 60_000
const SUMMARY_PARTIAL_FLOOR = 80
const NOTE_COOLDOWN_SCHEDULE = [60_000, 300_000, 900_000]
const PAUSE_RESUME_NOTE = 'OmniMux Bots paused your turn for a context check. Go on with it now from where you stopped.'
const NO_SUMMARY_NOTICE = '(No summary was written: no model was free to write it, so the messages the earlier part sent you are carried over word for word below. Read it from them, and omnimux_bot_read_own_chat finds the rest.)'
const CHECKPOINT_SHORTER_PROMPT = 'Your last summary was cut off or empty. Write a concise plain-text checkpoint summary covering Goals, Progress, Decisions, and Next step.'
const HANDOFF_SHORTER_PROMPT = 'Your last handoff note was cut off. Write a tighter note keeping the same ## headings.'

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

const HANDOFF_NOTE_INSTRUCTIONS = [
  'The conversation is switching to a fresh session part.',
  'Write a structured handoff note using these exact headings:',
  ...REQUIRED_NOTE_HEADINGS.map(([title]) => `## ${title}`),
  'Output plain Markdown text only, without calling any tools.',
].join('\n')

const FOLDER_NOTE_INSTRUCTIONS = [
  'The working directory changed, so the conversation is switching to a fresh session part.',
  'Write a concise handoff note with the same section headings:',
  ...REQUIRED_NOTE_HEADINGS.map(([title]) => `## ${title}`),
  'Output plain Markdown text only, without calling any tools.',
].join('\n')

const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped', 'cancelled'])

function isOverflowFailure(err) {
  if (err?.code === 'CONTEXT_WINDOW_EXCEEDED' || err?.failure?.code === 'CONTEXT_WINDOW_EXCEEDED') return true
  return /\b413 status code\b|payload too large|request (?:body|entity) too large|length limit exceeded/i.test(String(err?.message ?? ''))
}

function estimateTokensSimple(value) {
  return Math.ceil(String(value ?? '').length / 4)
}

function clipWithReason(value, maxLen, reason = 'cut') {
  const str = String(value ?? '')
  return str.length > maxLen ? `${str.slice(0, maxLen)} …(${reason})` : str
}

function wakesModel(source) {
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

function findMissingRequiredSections(note) {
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

function acceptPartialNote(note, missing) {
  const allTitles = REQUIRED_NOTE_HEADINGS.map(([title]) => title)
  const hitCount = allTitles.filter(t => new RegExp(`^##\\s+${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').test(note)).length
  const bodyLen = note.replace(/^##.*$/gm, '').trim().length
  const requiredCount = REQUIRED_NOTE_HEADINGS.filter(([, req]) => req).length
  return hitCount >= Math.floor(allTitles.length / 2) && bodyLen >= 40 && missing.length < requiredCount
}

function serializeMessagesForAux(messages) {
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

function buildTrimmedExcerptMessages(messages, prompt) {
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

function movePendingCardsOnDraft(draft, fromSid, toSid) {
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

export function install(rt) {
  const { ctx, config = {}, home } = rt
  const disposers = []

  const RECENT_TOKENS_CAP = config.handoffRecentTokens ?? 16_384
  const RECENT_LINE_CAP = 4_000
  const LIST_TOKENS_CAP = config.handoffListTokens ?? 4_096
  const LIST_LINE_CAP = 400
  const TRAIL_CALLS_CAP = 18
  const TRAIL_TOKENS_CAP = 1_500
  const NOTE_RETRY_TOKENS = 16_384
  const NOTE_TIMEOUT_MS = config.handoffNoteTimeoutMs ?? 600_000
  const STEWARD_TOKENS_CAP = 4_096
  const STEWARD_TIMEOUT_MS = config.stewardTimeoutMs ?? 120_000
  const STEWARD_LINES_CAP = 40

  const contextRuntime = rt.contextRuntime ?? createContextRuntime(ctx, {
    getState: () => rt.state,
    botOf: id => rt.botOf?.(id),
    desiredModel: bot => rt.desiredModel?.(bot),
    isReadOnly: () => Boolean(rt.readOnly?.()),
    warn: (...a) => rt.warn?.(...a),
  })
  rt.contextRuntime ??= contextRuntime

  const clock = createClock(config.timeZone)
  const isReadOnly = () => rt.readOnly?.() !== undefined

  const notesRoot = join(home, 'segment-notes')
  const sanitizeId = id => (/^[\w-]{1,128}$/.test(String(id ?? ''))
    ? String(id)
    : createHash('sha256').update(String(id ?? '')).digest('hex').slice(0, 32))
  const noteFileFor = sessionId => join(notesRoot, `${sanitizeId(sessionId)}.md`)

  function readSegmentNote(segment) {
    if (!segment?.sessionId) return undefined
    try {
      return readFileSync(noteFileFor(segment.sessionId), 'utf8')
    } catch {
      return undefined
    }
  }

  async function writeSegmentNote(sessionId, text) {
    if (!sessionId || typeof text !== 'string') return false
    try {
      await mkdir(notesRoot, { recursive: true })
      await writeFile(noteFileFor(sessionId), text, 'utf8')
      return true
    } catch {
      return false
    }
  }

  async function deleteSegmentNotes(sessionIds = []) {
    await Promise.all(sessionIds.filter(Boolean).map(sid => unlink(noteFileFor(sid)).catch(() => {})))
  }

  let warnedTokenMeter = false
  function measureSessionTokens(session) {
    try {
      const meter = ctx.get?.('tokenMeter')
      if (typeof meter?.measure === 'function') return meter.measure(session)
    } catch (err) {
      if (!warnedTokenMeter) {
        warnedTokenMeter = true
        rt.warn('omnimux-bots: token measure failed; context sizes are estimated: %s', err)
      }
    }
    try {
      const msgs = session?.deriveMessages?.() ?? []
      return { totalTokens: estimateTokensSimple(msgs.map(m => textOf(m.content)).join('\n')) }
    } catch {
      return undefined
    }
  }

  const tokensOf = session => measureSessionTokens(session)?.totalTokens
  const isLocalSession = session => contextRuntime.isLocal(session)
  const workingSizeOf = session => contextRuntime.measure(session, { logTokens: tokensOf(session) }).workingTokens

  function locateSessionOwner(sessionId) {
    const taskOwner = rt.taskOwners?.get(sessionId)
    if (taskOwner) {
      return {
        botId: taskOwner.botId,
        ...(taskOwner.roomId ? { roomId: taskOwner.roomId } : {}),
        taskId: taskOwner.taskId,
      }
    }
    const fgBot = rt.chatOwners?.get(sessionId)
    if (fgBot !== undefined) return { botId: fgBot }
    const grp = rt.groupOwners?.get(sessionId)
    if (grp) return { botId: grp.botId, roomId: grp.roomId }
    const room = rt.roomOf?.(sessionId)
    if (room) return { roomId: room.id }
    const bot = rt.botOf?.(rt.selfOf?.(sessionId))
    if (bot) return { botId: bot.id }
    return undefined
  }

  function partsOf(botId, roomId, overrideSegments, overrideCurrentId) {
    const room = rt.roomOf?.(roomId)
    if (botId === undefined) {
      if (!room) return []
      const earlier = room.parts ?? []
      const list = earlier.map((seg, i) => ({ ...seg, number: i + 1, startedAt: earlier[i - 1]?.endedAt ?? room.createdAt }))
      const current = rt.sessionOfRoom?.(room) ?? room.sessionId
      if (current !== undefined) {
        list.push({ sessionId: current, number: list.length + 1, startedAt: earlier.at(-1)?.endedAt ?? room.createdAt })
      }
      return list
    }
    const bot = rt.botOf?.(botId)
    if (!bot) return []
    const earlier = (room ? room.segments?.[botId] : (overrideSegments ?? bot.segments)) ?? []
    const current = room ? room.sessions?.[botId] : (overrideCurrentId ?? rt.chatOf?.(botId))
    const list = earlier.map((seg, i) => ({ ...seg, number: i + 1, startedAt: earlier[i - 1]?.endedAt ?? bot.createdAt }))
    if (current !== undefined) {
      list.push({ sessionId: current, number: list.length + 1, startedAt: earlier.at(-1)?.endedAt ?? bot.createdAt })
    }
    return list
  }

  function partsOfThread(botId, sessionId) {
    const bot = botId === undefined ? undefined : rt.botOf?.(botId)
    if (!bot) return []
    const thread = sessionId === undefined ? undefined : threadOfPart(bot, sessionId)
    if (!thread) return partsOf(bot.id)
    if (thread.thread === 'task') {
      const task = bot.tasks[thread.index]
      const segMap = new Map((bot.segments ?? []).filter(s => s?.sessionId).map(s => [s.sessionId, s]))
      const inherited = (Array.isArray(task.inheritedSegments) ? task.inheritedSegments : []).map((seg) => {
        if (!seg?.sessionId || !segMap.has(seg.sessionId)) return seg
        const parent = segMap.get(seg.sessionId)
        if (Number.isInteger(seg.throughSeq)) {
          return {
            ...seg,
            ...(seg.endedAt === undefined && parent.endedAt !== undefined ? { endedAt: parent.endedAt } : {}),
            throughSeq: seg.throughSeq,
          }
        }
        return { ...parent, ...seg }
      })
      const seenIds = new Set(inherited.map(s => s?.sessionId).filter(Boolean))
      const own = (thread.segments ?? []).filter(s => !seenIds.has(s?.sessionId))
      const all = [...inherited, ...own]
      const list = partsOf(bot.id, undefined, all, task.sessionId)
      const tailSeg = all.at(-1)
      if (task.startedAt !== undefined
        && tailSeg
        && (tailSeg.endedAt === undefined || (own.length === 0 && Number.isInteger(tailSeg.throughSeq)))
        && list.at(-1)?.sessionId === task.sessionId) {
        list.at(-1).startedAt = task.startedAt
      }
      return list
    }
    return partsOf(bot.id, undefined, thread.segments, rt.chatOf?.(bot.id))
  }

  async function* partLines(sessionId, signal, { group = false, pages, read, throughSeq } = {}) {
    const scanState = read ?? {}
    const maxSeq = Number.isInteger(throughSeq) ? throughSeq : undefined
    if (maxSeq !== undefined && maxSeq < 0) {
      scanState.complete = true
      scanState.capped = false
      return
    }
    let answerBuf = []
    let botBuf = []
    for await (const ev of rt.eventsBackwards(sessionId, signal, pages, scanState)) {
      if (maxSeq !== undefined && Number.isInteger(ev?.seq) && ev.seq > maxSeq) continue
      const entry = historyEntry(ev, group)
      if (!entry) continue
      if (entry.answer) {
        answerBuf.push({ text: `You: ${entry.text}`, time: ev.time, seq: ev.seq, who: 'you' })
        continue
      }
      if (entry.who === 'bot' && entry.keepAnswers) {
        botBuf.push(...answerBuf)
        answerBuf = []
        if (entry.text !== '') botBuf.push({ text: entry.text, time: ev.time, seq: ev.seq, who: entry.who })
        continue
      }
      if (botBuf.length > 0) {
        yield* botBuf
        botBuf = []
      }
      const trailing = entry.keepAnswers ? answerBuf : []
      answerBuf = []
      yield* trailing
      if (entry.text !== '') {
        yield {
          text: entry.who === 'user' ? `User: ${entry.text}` : entry.text,
          time: ev.time,
          seq: ev.seq,
          who: entry.who,
        }
      }
    }
    if (botBuf.length > 0) yield* botBuf
    for (const ans of answerBuf) {
      if (ans.text !== `You: ${HANDOFF_ACK}`) yield ans
    }
  }

  function resolveRawNote(segment) {
    if (!segment || Number.isInteger(segment.throughSeq)) return undefined
    if (typeof segment.note === 'string') return segment.note
    return readSegmentNote(segment)
  }

  function noteText(segment) {
    const body = resolveRawNote(segment)
    if (segment?.fallback === undefined) return body
    if (segment.fallback === 'whole') {
      const prefix = '(No new note: every message of the part was carried over word for word.'
      return body === undefined
        ? `${prefix})`
        : `${prefix} Below is the note written at the end of part ${segment.noteFrom}, carried over unchanged.)\n\n${body}`
    }
    const reasonMap = {
      overflow: 'the part overflowed the model\'s window',
      cutoff: 'the part kept being cut off at the output limit',
      'runtime-lost': 'the local agent session could no longer be resumed',
      failure: 'a request in the previous part kept failing',
      engine: 'what you run on changed',
      trimmed: 'the handoff had to be trimmed to fit the model\'s window',
      manual: 'a fresh conversation was started',
    }
    const why = reasonMap[segment.fallback] ?? 'the model did not write a usable note'
    const prefix = `(OmniMux Bots put this note together without the model, because ${why}.`
    return body === undefined
      ? `${prefix} There was no earlier note to carry over. Go by the messages below, and look up anything else.)`
      : `${prefix} It is the note written at the end of part ${segment.noteFrom}, carried over unchanged; anything newer is in the messages below, and omnimux_bot_read_own_chat finds the rest.)\n\n${body}`
  }

  function handoffPackage({ room, self = false, segment, lines, number, resume, overflow, cutoff, runtimeLost = false, failed, bare, folder, engine, preset }) {
    const where = room === undefined
      ? 'your own chat with the user'
      : (self ? `the group chat "${room.name}"` : `your conversation in the group chat "${room.name}"`)
    const lookup = room === undefined
      ? 'omnimux_bot_read_own_chat searches every part, reads around an anchor such as [part 2 #1234 | ...], recalls tool outputs by call_id, and shows the note that closed any earlier part.'
      : (self ? 'the earlier part stays in the group\'s saved record.' : 'omnimux_bot_group_read shows the group\'s latest messages, and omnimux_bot_read_own_chat searches your own chat (or pass group to search your earlier parts here, or call_id to recall a tool output).')

    let why = 'the previous part grew long'
    if (failed !== undefined) why = `a request in the previous part kept failing (${failed})`
    else if (runtimeLost) why = 'the local agent session could no longer be resumed'
    else if (overflow) why = 'the previous part overflowed the model\'s window'
    else if (engine !== undefined) why = `the user changed what you run on, to ${engine}`
    else if (cutoff) why = 'the previous part kept being cut off at the output limit'
    else if (folder !== undefined) why = `${self ? 'the group\'s' : 'your'} working folder changed to ${folder}`
    else if (preset) why = 'your agent preset changed'

    const { recent = [], earlier = [], tools = [], unlisted = 0, complete = true } = lines ?? {}
    const omittedNotes = [
      ...(unlisted > 0 ? [`(${unlisted} older messages are not listed.)`] : []),
      ...(!complete ? ['(Older messages were not carried; the full record stays saved.)'] : []),
    ]
    const note = noteText(segment)

    return [
      `[Handoff] You are continuing ${where} in part ${number}, because ${why}. The earlier parts stay saved: ${lookup}`,
      ...(note !== undefined ? [`Handoff note from part ${number - 1}:\n${note}`] : []),
      ...(recent.length > 0 ? [`Latest messages in part ${number - 1}, carried word for word (oldest first):\n${recent.join('\n')}`] : []),
      ...(tools.length > 0 ? [`Tool calls in part ${number - 1} (recall full outputs with omnimux_bot_read_own_chat call_id=...):\n${tools.join('\n')}`] : []),
      ...(earlier.length > 0 || omittedNotes.length > 0 ? [`Earlier in part ${number - 1} (oldest first):\n${[...omittedNotes, ...earlier].join('\n')}`] : []),
      ...(bare ? [] : [resume ? `Continue cleanly from where part ${number - 1} stopped.` : 'Nothing needs action yet; acknowledge cleanly.']),
    ].join('\n\n')
  }

  async function recentToolActivity(sessionId, { maxTokens = TRAIL_TOKENS_CAP } = {}) {
    try {
      const evList = []
      for await (const ev of rt.eventsBackwards(sessionId, AbortSignal.timeout(TRAIL_TIMEOUT_MS), 2, {})) {
        evList.push(ev)
      }
      evList.reverse()
      return extractToolTrail(evList, { maxCalls: TRAIL_CALLS_CAP, maxTokens, clock, estimateTokens: estimateTokensSimple })
    } catch {
      return []
    }
  }

  async function handoffLines(sessionId, { budget, group = false, number = 1, activeTurn = false } = {}) {
    const recentLimit = Math.max(512, Math.floor(budget * 0.65))
    const scanState = {}
    const packed = await buildHandoffPack({
      lines: partLines(sessionId, AbortSignal.timeout(TRAIL_TIMEOUT_MS), { group, pages: SCAN_PAGES_LIMIT, read: scanState }),
      budget: recentLimit,
      listBudget: LIST_TOKENS_CAP,
      recentLineMax: RECENT_LINE_CAP,
      listLineMax: LIST_LINE_CAP,
      group,
      number,
      clock,
      clip: clipWithReason,
      estimateTokens: estimateTokensSimple,
    })
    const tools = await recentToolActivity(sessionId)
    return {
      recent: packed.recent,
      olderRecent: activeTurn ? [] : packed.recent,
      currentTurn: activeTurn ? packed.recent : [],
      trailingRecent: [],
      earlier: packed.earlier,
      tools,
      unlisted: packed.unlisted,
      complete: scanState.complete === true,
      whole: scanState.complete === true && packed.earlier.length === 0 && packed.unlisted === 0,
    }
  }

  const wrappedEngines = new Set()
  const activeCondensing = new Set()
  const activeSwitchRanges = new Map()
  const activeSwitches = new Map()
  const unmeasuredCondensed = new Set()
  const freshPartSizes = new Map()
  const noteCooldowns = new Map()
  const midTurnCondensedSet = new Set()
  const scheduledWakes = new Map()
  const activeContextChecks = new Set()

  const rejectCompaction = () => Promise.reject(new Error('A Bot conversation makes room on its own, and omnimux_bot_read_own_chat searches all of it.'))

  function isBotSessionObj(target) {
    const sid = target?.session?.id
    return sid !== undefined && (rt.selfOf?.(sid) !== undefined || rt.roomOf?.(sid) !== undefined)
  }

  const shouldInterceptCompaction = target => isBotSessionObj(target) && !activeCondensing.has(target.session.id)

  async function condenseRange(target, taskFn, { forSwitch = false, range } = {}) {
    const sid = target.session.id
    activeCondensing.add(sid)
    if (forSwitch) activeSwitchRanges.set(sid, range)
    try {
      const outcome = await taskFn()
      if (outcome !== null && outcome !== undefined) {
        contextRuntime.bumpEpoch(sid, forSwitch ? 'model-switch-compact' : 'compact-range')
        rt.renewMemory?.(sid)
      }
      return outcome
    } finally {
      activeCondensing.delete(sid)
      if (forSwitch) activeSwitchRanges.delete(sid)
    }
  }

  function findCompactionEngine(agent) {
    return [ctx.get?.('agentPresets')?.serviceFor?.(agent, 'compaction'), ctx.get?.('compaction')]
      .find(eng => typeof eng?.[COMPACTION_MARK]?.summarize === 'function')
  }

  function wrapEngine(engine) {
    if (!engine || engine[COMPACTION_MARK] !== undefined || typeof engine.compactIfNeeded !== 'function') return
    const saved = engine[COMPACTION_MARK] = {
      compactIfNeeded: engine.compactIfNeeded,
      compactNow: engine.compactNow,
      compactRegion: engine.compactRegion,
      ...(typeof engine.compactPressure === 'function' ? { compactPressure: engine.compactPressure } : {}),
      ...(typeof engine.summarize === 'function' ? { summarize: engine.summarize } : {}),
    }

    engine.compactIfNeeded = function compactIfNeededGuarded(target, trigger, signal) {
      if (shouldInterceptCompaction(target)) return Promise.resolve(null)
      return saved.compactIfNeeded.call(this, target, trigger, signal)
    }
    engine.compactNow = function compactNowGuarded(target, signal, commandId) {
      if (shouldInterceptCompaction(target)) return rejectCompaction()
      return saved.compactNow.call(this, target, signal, commandId)
    }
    if (saved.compactPressure) {
      engine.compactPressure = function compactPressureGuarded(target, header, signal, requireBelow) {
        if (shouldInterceptCompaction(target) && (isLocalSession(target.session) || rt.isLocalAgentRoute?.(header?.config?.provider ?? '') === true)) {
          return Promise.resolve(null)
        }
        return saved.compactPressure.call(this, target, header, signal, requireBelow)
      }
    }
    if (typeof saved.compactRegion === 'function') {
      engine.compactRegion = function compactRegionGuarded(start, end, target, signal) {
        if (!shouldInterceptCompaction(target)) return saved.compactRegion.call(this, start, end, target, signal)
        if (isLocalSession(target.session)) return Promise.resolve(null)
        if (!saved.summarize) return rejectCompaction()
        return condenseRange(target, () => saved.compactRegion.call(this, start, end, target, signal), {
          forSwitch: true,
          range: { start, end },
        })
      }
    }
    if (saved.summarize) {
      engine.summarize = function summarizeGuarded(input, agent, signal) {
        if (isBotSessionObj(agent)) return writeCheckpoint(input, agent, signal)
        return saved.summarize.call(this, input, agent, signal)
      }
    }
    wrappedEngines.add(engine)
  }

  function adoptCompaction(agent) {
    wrapEngine(ctx.get?.('agentPresets')?.serviceFor?.(agent, 'compaction'))
    wrapEngine(ctx.get?.('compaction'))
  }

  if (typeof ctx?.on === 'function') {
    const offCreated = ctx.on('agent/created', ({ agent }) => { adoptCompaction(agent) })
    if (typeof offCreated === 'function') disposers.push(offCreated)
  }

  async function resolveAuxPlan(route) {
    const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
    const info = await bridge?.resolveModelInfo?.(route.provider, route.model).catch(() => undefined)
    const efforts = info?.reasoning?.efforts ?? []
    const effort = efforts.some(e => e.id === 'off') ? 'off' : efforts.at(0)?.id
    return {
      effort,
      limit: info?.defaultMaxTokens ?? NOTE_RETRY_TOKENS,
      window: info?.context?.contextWindow,
    }
  }

  async function invokeBridgeAux(route, { system, messages, maxTokens, effort, sessionId, purpose, signal }) {
    const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
    if (!bridge || typeof bridge.completeAuxiliary !== 'function') {
      throw new Error('LLM bridge is unavailable.')
    }
    const res = await bridge.completeAuxiliary({
      provider: route.provider,
      model: route.model,
      ...(system ? { system } : {}),
      messages,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(effort !== undefined ? { reasoningEffort: effort } : {}),
      sessionId,
      purpose,
      signal,
      backoff: config.llmRetryBackoff,
    })
    const text = String(res?.text ?? '').trim()
    return {
      text,
      rawOutput: Array.isArray(res?.blocks) ? res.blocks : [{ type: 'text', text }],
      finish: res?.finish?.kind ?? 'stop',
      usage: res?.usage,
    }
  }

  async function summaryThrough(session, route, { head, tail, prompt, maxTokens, signal }) {
    const isSwitch = activeSwitchRanges.has(session.id)
    const candidates = [{ ...route }]
    if (isSwitch) {
      const botId = rt.selfOf?.(session.id)
      const bot = botId !== undefined ? rt.botOf?.(botId) : undefined
      const ref = bot ? await Promise.resolve(rt.desiredModel?.(bot)).catch(() => undefined) : undefined
      const parsed = splitRef(ref)
      if (parsed && candidates.every(c => c.provider !== parsed.provider || c.model !== parsed.model)) {
        candidates.push({ ...parsed })
      }
    }

    async function runAttempt(targetRoute, { routeMax, shorter = false, trimmed = false } = {}) {
      const plan = await resolveAuxPlan(targetRoute)
      const instruction = `${shorter ? `${prompt}\n\n${CHECKPOINT_SHORTER_PROMPT}` : prompt}\n\nOutput only the summary as plain text, without calling any tools.`
      const history = [...head, ...tail]
      const messages = trimmed
        ? buildTrimmedExcerptMessages(history, instruction)
        : [...serializeMessagesForAux(history), { role: 'user', content: [{ type: 'text', text: instruction }] }]
      const windowQuarter = Number.isInteger(plan.window) && plan.window > 0 ? Math.max(512, Math.floor(plan.window * 0.25)) : NOTE_RETRY_TOKENS
      const res = await invokeBridgeAux(targetRoute, {
        system: 'You are writing a concise internal checkpoint summary for this conversation.',
        messages,
        maxTokens: shorter ? Math.min(NOTE_RETRY_TOKENS, plan.limit, windowQuarter) : (routeMax ?? plan.limit),
        effort: shorter ? plan.effort : undefined,
        sessionId: session.id,
        purpose: 'compaction',
        signal,
      })
      return { summary: res.text, rawOutput: res.rawOutput, finish: res.finish, usage: res.usage }
    }

    let lastErr
    for (let idx = 0; idx < candidates.length; idx += 1) {
      const candidate = candidates[idx]
      const routeMax = idx === 0 ? maxTokens : undefined
      let bestPartial
      const trackPartial = (res) => {
        if (res?.finish === 'max-tokens' && res.summary.length >= SUMMARY_PARTIAL_FLOOR) {
          if (!bestPartial || res.summary.length > bestPartial.summary.length) bestPartial = res
        }
      }
      try {
        let res = await runAttempt(candidate, { routeMax })
        if (res.finish === 'max-tokens' || res.summary === '') {
          trackPartial(res)
          res = await runAttempt(candidate, { routeMax, shorter: true })
          trackPartial(res)
        }
        if (res.finish !== 'max-tokens' && res.summary !== '') {
          return { ...res, provider: candidate.provider, model: candidate.model }
        }
        if (bestPartial) {
          return { ...bestPartial, provider: candidate.provider, model: candidate.model }
        }
        throw new Error(res.finish === 'max-tokens' ? 'the checkpoint was cut off at the output limit' : 'the checkpoint was empty')
      } catch (err) {
        let finalErr = err
        if (!signal?.aborted && isOverflowFailure(finalErr)) {
          try {
            const res = await runAttempt(candidate, { routeMax, shorter: true, trimmed: true })
            trackPartial(res)
            if (res.finish !== 'max-tokens' && res.summary !== '') {
              return { ...res, provider: candidate.provider, model: candidate.model }
            }
          } catch (retryErr) {
            finalErr = retryErr
          }
        }
        if (!signal?.aborted && bestPartial) {
          return { ...bestPartial, provider: candidate.provider, model: candidate.model }
        }
        if (!isSwitch || signal?.aborted) throw finalErr
        lastErr = finalErr
      }
    }
    rt.warn('omnimux-bots: checkpoint for %s carries no summary; switch continues without one: %s', session.id, lastErr?.message ?? lastErr)
    return undefined
  }

  async function resolveLinesForSession(session) {
    const cfg = session?.requestHeader?.()?.config
    if (!cfg?.provider || !cfg?.model) return undefined
    return contextRuntime.linesForSession(session, {
      route: cfg,
      checkRatio: config.checkRatio,
      checkTokens: config.checkTokens,
    })
  }

  async function packCheckpointContext(sessionId, { budget, group, number, includeRecent = false, tailText = '' }) {
    let anyKept = false
    const scanState = { continue: () => !anyKept }
    const packed = await buildCheckpointPack({
      lines: partLines(sessionId, AbortSignal.timeout(TRAIL_TIMEOUT_MS), { group, pages: SCAN_PAGES_LIMIT, read: scanState }),
      budget,
      recentLineMax: RECENT_LINE_CAP,
      toolMaxTokens: TRAIL_TOKENS_CAP,
      group,
      number,
      includeRecent,
      tailText,
      clock,
      clip: clipWithReason,
      estimateTokens: estimateTokensSimple,
      read: scanState,
      onKept: () => { anyKept = true },
    })
    const tools = includeRecent ? await recentToolActivity(sessionId, { maxTokens: packed.toolBudget }) : []
    return { recent: packed.recent, tools, kept: packed.kept, more: packed.more }
  }

  async function writeCheckpoint(input, agent, signal) {
    const session = agent.session
    const route = session?.requestHeader?.()?.config
    if (!route?.provider || !route?.model) throw new Error('the Session has not called a model yet')

    const head = input.messages ?? []
    const isSwitch = activeSwitchRanges.has(session.id)
    const range = activeSwitchRanges.get(session.id)
    const nodes = range ? measureSessionTokens(session)?.nodes : undefined
    const sIdx = nodes?.findIndex(n => n.seq === range.start) ?? -1
    const eIdx = nodes?.findIndex(n => n.seq === range.end) ?? -1
    const rangeTokens = (sIdx >= 0 && eIdx >= sIdx)
      ? nodes.slice(sIdx, eIdx + 1).reduce((sum, n) => sum + n.tokens, 0)
      : undefined

    const tail = checkpointTail(head, session.deriveMessages?.() ?? [])
    const prompt = tail.length === 0 ? CHECKPOINT_PROMPT : `${CHECKPOINT_PROMPT}\n\n${checkpointTailNote(tail)}`
    const written = await summaryThrough(session, route, { input, head, tail, prompt, maxTokens: route.maxTokens, signal })

    const owner = locateSessionOwner(session.id)
    const lines = await resolveLinesForSession(session).catch(() => undefined)
    const partNumber = !owner ? 1 : (owner.roomId === undefined ? partsOfThread(owner.botId, session.id).length : partsOf(undefined, owner.roomId).length)
    const tailText = (tail.length === 1 && tail[0]?.role === 'assistant') ? textOf(tail[0].content).trim() : ''

    const packed = await packCheckpointContext(session.id, {
      budget: Math.min(RECENT_TOKENS_CAP, Math.floor((lines?.check ?? 4 * RECENT_TOKENS_CAP) / 4)),
      group: owner?.roomId !== undefined,
      number: partNumber,
      includeRecent: !isSwitch && tail.length <= 1,
      tailText,
    })

    const nextNumber = checkpointCount(head) + 1
    let summaryBody = written?.summary ?? NO_SUMMARY_NOTICE
    let moreFlag = packed.more
    const renderCk = (s, k, m, r = [], t = []) => checkpointText({
      number: nextNumber,
      summary: s,
      kept: k,
      more: m,
      recent: r,
      tools: t,
    })
    let text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)

    const meter = ctx.get?.('tokenMeter')
    if (typeof meter?.estimateMessage === 'function') {
      const replaced = rangeTokens ?? head.filter(m => m.role !== 'system').reduce((acc, m) => acc + meter.estimateMessage(m), 0)
      const budget = Math.floor(replaced * 0.95) - 112
      const tokenCost = val => meter.estimateMessage({ role: 'user', content: [{ type: 'text', text: val }] })

      while (packed.kept.length > 0 && tokenCost(text) > budget) {
        packed.kept.shift()
        moreFlag = true
        text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)
      }
      while (packed.tools.length > 0 && tokenCost(text) > budget) {
        packed.tools.shift()
        text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)
      }
      while (packed.recent.length > 0 && tokenCost(text) > budget) {
        packed.recent.shift()
        moreFlag = true
        text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)
      }
      if (isSwitch) {
        while (summaryBody.length > 0 && tokenCost(text) > budget) {
          summaryBody = summaryBody.slice(0, Math.floor(summaryBody.length * 0.75)).trimEnd()
          text = renderCk(summaryBody, [], true)
        }
        if (tokenCost(text) > budget) {
          const minimal = 'Earlier context: omnimux_bot_read_own_chat.'
          const tagged = `[Checkpoint ${nextNumber}] ${minimal}`
          text = tokenCost(tagged) <= budget ? tagged : minimal
        }
      }
    }

    return {
      summary: [{ type: 'text', text }],
      rawOutput: written?.rawOutput ?? [{ type: 'text', text: NO_SUMMARY_NOTICE }],
      llmStreamCall: written !== undefined,
      provider: written?.provider ?? route.provider,
      model: written?.model ?? route.model,
      ...(route.maxTokens !== undefined ? { maxTokens: route.maxTokens } : {}),
      ...(written?.usage !== undefined ? { usage: written.usage } : {}),
    }
  }

  async function askSteward(agent, { midTurn = false } = {}) {
    const session = agent.session
    const isLocal = isLocalSession(session)
    const cfg = session?.requestHeader?.()?.config
    if (!cfg?.provider || !cfg?.model) return undefined
    const isGroup = locateSessionOwner(agent.id)?.roomId !== undefined
    const lines = []
    for await (const l of partLines(agent.id, AbortSignal.timeout(TRAIL_TIMEOUT_MS), { group: isGroup, pages: SCAN_PAGES_LIMIT })) {
      lines.push({
        who: l.who,
        text: (l.who === 'you' || l.who === 'user') ? l.text.replace(/^(?:You|User): /, '') : l.text,
      })
      if (lines.length >= STEWARD_LINES_CAP) break
    }
    const checkpoints = isLocal ? (rt.localAgentContext?.(agent.id)?.compactions ?? 0) : checkpointCount(session.deriveMessages?.() ?? [])
    const prompt = stewardRequest({ lines, midTurn, checkpoints, group: isGroup })

    if (isLocal && typeof rt.localAgentAsk === 'function') {
      const raw = await rt.localAgentAsk(agent.id, {
        system: STEWARD_SYSTEM,
        prompt,
        signal: AbortSignal.timeout(STEWARD_TIMEOUT_MS),
      })
      return parseDecision(raw)
    }

    const { effort, limit } = await resolveAuxPlan(cfg)
    const baseMsgs = [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
    const messages = rt.tagUsage ? rt.tagUsage(baseMsgs, { sessionId: agent.id, kind: 'compaction' }) : baseMsgs
    const res = await invokeBridgeAux(cfg, {
      system: STEWARD_SYSTEM,
      messages,
      maxTokens: Math.min(STEWARD_TOKENS_CAP, limit),
      effort,
      sessionId: session.id,
      purpose: 'compaction',
      signal: AbortSignal.timeout(STEWARD_TIMEOUT_MS),
    })
    return parseDecision(res.text)
  }

  function detectActiveWork(agent) {
    const sid = agent.id
    const reasons = []
    let liveActivity = false
    if ((rt.runningJobs?.(sid)?.length ?? 0) > 0) {
      reasons.push('running-jobs')
      liveActivity = true
    }
    if (rt.hasSubagents?.(sid) === true) {
      reasons.push('running-subagents')
      liveActivity = true
    }
    if (rt.state.questions?.[sid] !== undefined) reasons.push('pending-question')
    if (rt.state.views?.[sid] !== undefined) reasons.push('pending-view')
    const owner = locateSessionOwner(sid)
    const room = owner?.roomId ? rt.roomOf?.(owner.roomId) : undefined
    if (room?.goal?.status === 'active' || room?.goal?.status === 'drafting') reasons.push('active-goal')
    return { reasons, liveActivity }
  }

  async function decide(agent, { midTurn = false } = {}) {
    if (!isLocalSession(agent.session) && !findCompactionEngine(agent)) return 'switch'
    const work = detectActiveWork(agent)
    if (work.reasons.length > 0) {
      ctx.logger?.info?.('omnimux-bots: steward short-circuited to compact for %s (%s)', agent.id, work.reasons.join(', '))
      return 'compact'
    }
    const fallback = midTurn ? 'compact' : 'switch'
    try {
      const choice = await askSteward(agent, { midTurn })
      if (choice !== undefined) return choice
      rt.warn('omnimux-bots: context steward gave no usable answer for %s; defaulting to %s', agent.id, fallback)
    } catch (err) {
      rt.warn('omnimux-bots: context steward failed for %s; defaulting to %s: %s', agent.id, fallback, err)
    }
    return fallback
  }

  function findProtectedCutoff(session) {
    if (typeof session?.eventAt === 'function' && Number.isInteger(session.seq) && session.seq > 0) {
      for (let s = session.seq - 1; s >= 0; s -= 1) {
        if (session.eventAt(s)?.type === 'turn/start') return s
      }
    }
    const nodes = session?.surface?.nodes
    if (!Array.isArray(nodes) || typeof session?.eventAt !== 'function') return undefined
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const ev = session.eventAt(nodes[i])
      if (ev?.type === 'user/message' && wakesModel(ev.data?.source)) return nodes[i]
    }
    return undefined
  }

  function scanPrunableToolNodes(session, pruner, seqCeiling) {
    const surfaceNodes = session?.surface?.nodes
    if (!Array.isArray(surfaceNodes) || typeof pruner?.pruneContent !== 'function' || typeof session?.eventAt !== 'function') {
      return undefined
    }
    const tokenMeter = ctx.get?.('tokenMeter')
    const hits = []
    for (const nodeSeq of surfaceNodes) {
      if (seqCeiling !== undefined && nodeSeq >= seqCeiling) continue
      const ev = session.eventAt(nodeSeq)
      if (ev?.type !== 'tool/result') continue
      const origMsg = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(ev) : ev.data?.message
      if (!Array.isArray(origMsg?.content)) continue
      const nextContent = pruner.pruneContent(origMsg.content)
      if (nextContent === null) continue
      const prevTokens = tokenMeter?.estimateMessage?.(origMsg) ?? estimateTokensSimple(textOf(origMsg.content))
      const nextTokens = tokenMeter?.estimateMessage?.({ ...origMsg, content: nextContent }) ?? estimateTokensSimple(textOf(nextContent))
      hits.push({
        seq: nodeSeq,
        ev,
        origMsg,
        nextContent,
        prevTokens,
        savedTokens: Math.max(0, prevTokens - nextTokens),
      })
    }
    return hits
  }

  function countPrunableToolResults(session, pruner, beforeSeq) {
    const hits = scanPrunableToolNodes(session, pruner, beforeSeq)
    if (!hits) return undefined
    let count = 0
    let saved = 0
    for (const h of hits) {
      count += 1
      saved += h.savedTokens
    }
    return { count, saved }
  }

  function applyOlderToolPruning(session, pruner, beforeSeq) {
    const hits = scanPrunableToolNodes(session, pruner, beforeSeq) ?? []
    const replacements = []
    for (const h of hits) {
      const frozenMsg = Object.freeze({
        ...h.origMsg,
        content: Object.freeze(h.nextContent.map(blk => Object.freeze({ ...blk }))),
      })
      session.append('compaction/prune', {
        shadowedRange: { start: h.seq, end: h.seq },
        shadowedSeqs: [h.seq],
        shadowedTokenCount: h.prevTokens,
      })
      const appended = session.append('tool/result', { ...h.ev.data, message: frozenMsg }, {
        surfaceOp: { op: 'replace', startSeq: h.seq, endSeq: h.seq },
        sourceEventSeqs: [h.seq],
      })
      replacements.push({ originalSeq: h.seq, replacementSeq: appended.seq })
    }
    return replacements
  }

  async function pruneToolResults(agent, { inTurn = false, target } = {}) {
    if (isLocalSession(agent.session)) return { pruned: 0 }
    if (!inTurn && agent?.status !== 'idle') return { busy: true, pruned: 0 }
    const pruner = ctx.get?.('agentPresets')?.serviceFor?.(agent, 'toolResultPruner') ?? ctx.get?.('toolResultPruner')
    if (typeof pruner?.pruneSession !== 'function') return { pruned: 0 }

    const runPrune = async () => {
      if (!inTurn) {
        let openTurn = false
        try {
          const b = ctx.get?.('agents')?.turnBoundaryOf?.(agent.session)
          openTurn = b?.openTurnStartSeq !== null && b?.openTurnStartSeq !== undefined
        } catch {}
        if (!openTurn) return { pruned: 0, deferred: true }
      }
      const before = tokensOf(agent.session)
      let totalPruned = 0
      if (inTurn && typeof pruner.pruneContent === 'function' && typeof agent.session?.append === 'function') {
        const cutoff = findProtectedCutoff(agent.session)
        if (cutoff !== undefined) {
          const dryAll = countPrunableToolResults(agent.session, pruner)
          const dryOld = countPrunableToolResults(agent.session, pruner, cutoff)
          if (dryAll && dryOld && dryAll.count > dryOld.count && dryOld.count > 0) {
            totalPruned += applyOlderToolPruning(agent.session, pruner, cutoff).length
            if (totalPruned > 0) {
              await ctx.sessions?.flush?.(agent.session)
              const afterOld = tokensOf(agent.session)
              if (target === undefined || (afterOld !== undefined && afterOld < target)) {
                return { pruned: totalPruned, before, after: afterOld }
              }
            }
          }
        }
      }
      const res = pruner.pruneSession(agent.session)
      totalPruned += res?.pruned?.length ?? 0
      if (totalPruned === 0) return { pruned: 0, before, after: before }
      await ctx.sessions?.flush?.(agent.session)
      return { pruned: totalPruned, before, after: tokensOf(agent.session) }
    }

    try {
      if (inTurn || typeof agent.runMaintenance !== 'function') return await runPrune()
      return await agent.runMaintenance(sig => (sig?.aborted ? { busy: true, pruned: 0 } : runPrune()))
    } catch (err) {
      if (!inTurn && (err?.code === 'busy' || err?.code === 'cancelled')) return { busy: true, pruned: 0 }
      rt.warn('omnimux-bots: pruning tool results for %s failed: %s', agent.id, err)
      return { pruned: 0 }
    }
  }

  async function condense(agent, lines, { inTurn = false, signal, outcome } = {}) {
    if (isLocalSession(agent.session) && typeof rt.localAgentCompact === 'function') {
      const before = workingSizeOf(agent.session)
      const prevEpoch = contextRuntime.epochOf(agent.id)
      try {
        const res = typeof agent.runMaintenance === 'function'
          ? await agent.runMaintenance(held => rt.localAgentCompact(agent.id, AbortSignal.any([held, signal ?? AbortSignal.timeout(NOTE_TIMEOUT_MS)])))
          : await rt.localAgentCompact(agent.id, signal ?? AbortSignal.timeout(NOTE_TIMEOUT_MS))
        if (res === 'unsupported') {
          contextRuntime.setPartBase(agent.id, before ?? 0)
          return undefined
        }
      } catch (err) {
        if (['LOCAL_AGENT_BUSY', 'busy', 'cancelled'].includes(err?.code)) return undefined
        return false
      } finally {
        contextRuntime.setCliCompactions(agent.id, rt.localAgentContext?.(agent.id)?.compactions ?? 0)
      }
      if (contextRuntime.epochOf(agent.id) === prevEpoch) contextRuntime.bumpEpoch(agent.id, 'cli-compact')
      rt.renewMemory?.(agent.id)
      const after = workingSizeOf(agent.session)
      contextRuntime.setPartBase(agent.id, after ?? 0)
      if (after === undefined) unmeasuredCondensed.add(agent.id)
      return after === undefined || after < lines.check
    }

    const engine = findCompactionEngine(agent)
    if (!engine) return false
    const before = tokensOf(agent.session)
    const sid = agent.session.id
    const target = inTurn ? lines.hard : lines.check
    activeCondensing.add(sid)
    try {
      let condensed = null
      if (!inTurn) {
        condensed = await engine.compactNow(agent, AbortSignal.timeout(NOTE_TIMEOUT_MS))
      } else {
        const keepTokens = Math.min(Math.floor(lines.usable * 0.16), Math.floor(lines.check * 0.35))
        const span = typeof engine.compactRegion === 'function'
          ? selectRetainedRange(agent.session, measureSessionTokens(agent.session), keepTokens)
          : null
        if (!span) {
          condensed = await engine.compactIfNeeded(agent, 'context-overflow', signal)
        } else {
          let didFallback = false
          try {
            condensed = await engine.compactRegion(span.start, span.end, agent, signal)
          } catch (regionFailure) {
            if (signal?.aborted) throw regionFailure
            didFallback = true
            condensed = await engine.compactIfNeeded(agent, 'context-overflow', signal)
          }
          const postRegion = tokensOf(agent.session)
          if (!didFallback && condensed !== null && postRegion !== undefined && postRegion >= target) {
            await pruneToolResults(agent, { inTurn: true })
            const postPrune = tokensOf(agent.session)
            if (postPrune === undefined || postPrune >= target) {
              condensed = await engine.compactIfNeeded(agent, 'context-overflow', signal).catch(() => condensed) ?? condensed
            }
          }
        }
      }
      if (condensed === null) return false
    } catch (err) {
      if (!inTurn && (err?.code === 'busy' || err?.code === 'cancelled')) return undefined
      if (outcome && isOverflowFailure(err)) outcome.overflow = true
      rt.warn('omnimux-bots: condensing %s failed: %s', agent.id, err)
      return false
    } finally {
      activeCondensing.delete(sid)
    }
    contextRuntime.bumpEpoch(sid, 'dsh-checkpoint')
    rt.renewMemory?.(sid)
    const afterTokens = tokensOf(agent.session) ?? before
    contextRuntime.setPartBase(agent.id, afterTokens)
    if (inTurn && afterTokens < target && afterTokens >= lines.check) midTurnCondensedSet.add(agent.id)
    else midTurnCondensedSet.delete(agent.id)
    return afterTokens < target
  }

  async function draftHandoffNote(agent, signal, { folder = false } = {}) {
    const sess = agent.session
    const activeRoute = sess?.requestHeader?.()?.config
    if (!activeRoute?.provider || !activeRoute?.model) {
      throw new Error('the Session has not called a model yet')
    }
    const baseNotePrompt = folder ? FOLDER_NOTE_INSTRUCTIONS : HANDOFF_NOTE_INSTRUCTIONS

    if (isLocalSession(sess) && typeof rt.localAgentNote === 'function') {
      const localNote = normalizeNoteHeadings(String(await rt.localAgentNote(agent.id, baseNotePrompt, signal) ?? '').trim())
      if (localNote && findMissingRequiredSections(localNote).length === 0) return { note: localNote, attempts: 1 }
      throw new Error('local agent note incomplete')
    }

    const plan = await resolveAuxPlan(activeRoute)
    const serialized = serializeMessagesForAux(sess.deriveMessages?.() ?? [])
    let shrinkTokens = false
    let reduceEffort = false
    let retryText

    for (let pass = 1; pass <= 2; pass += 1) {
      const promptText = `${retryText ?? baseNotePrompt}\n\nOutput the handoff note as plain Markdown text only, without calling any tools.`
      const tokenCap = (shrinkTokens && Number.isInteger(plan.window) && plan.window > 0)
        ? Math.min(NOTE_RETRY_TOKENS, plan.limit, Math.floor(plan.window * 0.25))
        : plan.limit
      const reply = await invokeBridgeAux(activeRoute, {
        system: 'You are writing a concise internal handoff note for this conversation.',
        messages: [...serialized, { role: 'user', content: [{ type: 'text', text: promptText }] }],
        maxTokens: tokenCap,
        effort: reduceEffort ? plan.effort : undefined,
        sessionId: sess.id,
        purpose: 'compaction',
        signal,
      })
      const note = normalizeNoteHeadings(reply.text)
      const missing = findMissingRequiredSections(note)
      if (reply.finish === 'max-tokens') {
        shrinkTokens = true
        reduceEffort = true
        retryText = HANDOFF_SHORTER_PROMPT
        if (acceptPartialNote(note, missing) && pass === 2) return { note, attempts: pass }
      } else if ((note && missing.length === 0) || (acceptPartialNote(note, missing) && pass === 2)) {
        return { note, attempts: pass }
      } else {
        retryText = missing.length > 0 ? `Include these required sections: ${missing.join(', ')}.` : HANDOFF_SHORTER_PROMPT
      }
    }
    throw new Error(`no usable note in 2 attempts on ${activeRoute.provider}/${activeRoute.model}: note incomplete or empty`)
  }

  function restoreParkedMessages(agent, messages) {
    if (!Array.isArray(messages) || messages.length === 0) return
    if (typeof agent.inbox?.prepend === 'function') agent.inbox.prepend(messages)
    else if (typeof agent.send === 'function') {
      for (const m of messages) agent.send(m, 'next-turn', false)
    }
  }

  async function commitPartSwitchState(mutator, freshId) {
    if (typeof rt.updateState === 'function') {
      return rt.updateState(mutator, { attachSessionId: freshId })
    }
    const res = await mutator(rt.state)
    if (res?.__skipSave) return res.value
    if (freshId && rt.state?.bots) {
      // Narrow unit-test mock compatibility when rt.updateState is omitted
      const botId = res?.botId
      if (botId && !res?.roomId) rt.chatOwners?.set?.(freshId, botId)
    }
    await rt.save?.()
    return res
  }

  async function startSwitch(agent, options = {}) {
    if (isReadOnly() || activeSwitches.has(agent.id)) return false
    const owner = locateSessionOwner(agent.id)
    if (!owner) return false
    const initialBot = owner.botId !== undefined ? rt.botOf?.(owner.botId) : undefined
    const initialRoom = owner.roomId !== undefined ? rt.roomOf?.(owner.roomId) : undefined
    if (!initialBot && !initialRoom) return false

    const job = {
      sessionId: agent.id,
      botId: initialBot?.id,
      roomId: initialRoom?.id,
      hard: options.hard === true,
      overflow: options.overflow === true,
      cutoff: options.cutoff === true,
      bare: options.bare === true,
      folder: options.folder === true,
      engine: options.engine === true,
      engineLabel: options.engineLabel,
      preset: options.preset === true,
      resume: options.resume === true,
      runtimeLost: options.runtimeLost === true,
      failed: options.failed,
      carry: [...(options.carry ?? [])],
    }

    const switchPromise = (async () => {
      const ac = new AbortController()
      const noteSignal = AbortSignal.any([ac.signal, AbortSignal.timeout(NOTE_TIMEOUT_MS)])
      const tokens = workingSizeOf(agent.session)
      const lines = await resolveLinesForSession(agent.session).catch(() => undefined)
      const parts = !initialBot
        ? partsOf(undefined, initialRoom.id)
        : (initialRoom ? partsOf(initialBot.id, initialRoom.id) : partsOfThread(initialBot.id, agent.id))
      const number = Math.max(parts.length, 1)
      const budget = Math.min(RECENT_TOKENS_CAP, Math.floor((lines?.check ?? 4 * RECENT_TOKENS_CAP) / 4))
      const priorPart = parts.slice(0, -1).findLast(p => p?.endedAt !== undefined && !Number.isInteger(p.throughSeq)) ?? parts.at(-2)
      const priorNote = resolveRawNote(priorPart)
      const carriedMeta = priorNote ? { note: priorNote, noteFrom: priorPart.noteFrom ?? priorPart.number } : {}

      let written
      let noteError
      const needsNote = !job.preset && !job.engine && !job.overflow && !job.cutoff && !job.runtimeLost && job.failed === undefined && !job.bare && initialBot !== undefined
      if (needsNote) {
        try {
          written = await draftHandoffNote(agent, noteSignal, { folder: job.folder })
        } catch (err) {
          noteError = err
        }
      }
      if (!written && !job.hard && !job.engine && !job.runtimeLost && !job.bare && noteError !== undefined) {
        const count = (noteCooldowns.get(agent.id)?.count ?? 0) + 1
        const cooldown = NOTE_COOLDOWN_SCHEDULE[Math.min(count, NOTE_COOLDOWN_SCHEDULE.length) - 1]
        noteCooldowns.set(agent.id, { count, until: Date.now() + cooldown })
        if (job.carry.length > 0) {
          restoreParkedMessages(agent, job.carry.splice(0))
          if (job.resume && typeof ctx.sessions?.flush === 'function') {
            await deliverPrompt(ctx, {
              sessionId: agent.id,
              requestId: `pause-note:${randomUUID()}`,
              text: PAUSE_RESUME_NOTE,
              mode: 'queue',
              source: { kind: BOTS_SOURCE_KIND, role: 'pause-note' },
            }).catch(() => {})
          }
        }
        return false
      }

      const fallback = written ? undefined
        : job.engine ? 'engine'
          : job.runtimeLost ? 'runtime-lost'
            : job.failed !== undefined ? 'failure'
              : job.overflow ? 'overflow'
                : job.cutoff ? 'cutoff'
                  : job.preset ? 'preset'
                    : job.bare ? 'manual'
                      : 'failed'
      const noteBody = written ? written.note : carriedMeta.note
      const noteFrom = written ? undefined : carriedMeta.noteFrom
      const carried = job.bare
        ? { recent: [], earlier: [], tools: [], unlisted: 0, complete: true }
        : await handoffLines(agent.id, { budget, group: initialRoom !== undefined, number, activeTurn: job.resume })

      const dir = rt.workDirOf?.({ botId: initialBot?.id, roomId: initialRoom?.id })
      const title = initialRoom === undefined
        ? (initialBot?.name ?? 'Bot')
        : (initialBot === undefined ? initialRoom.name : `${initialBot.name} / ${initialRoom.name}`)
      const freshId = await rt.createSession?.(title, { dir, bot: initialBot, room: initialRoom })
      if (!freshId) throw new Error('Unable to create replacement session')

      const persistedNote = noteBody !== undefined ? await writeSegmentNote(agent.id, noteBody) : false
      const segment = {
        sessionId: agent.id,
        endedAt: Date.now(),
        ...(tokens !== undefined ? { tokens } : {}),
        ...(fallback !== undefined ? { fallback } : {}),
        ...(noteFrom !== undefined ? { noteFrom } : {}),
        ...(persistedNote ? { hasNote: true } : (noteBody !== undefined ? { note: noteBody } : {})),
      }

      const commitOutcome = await commitPartSwitchState((draft) => {
        const draftBot = job.botId ? draft.bots?.[job.botId] : undefined
        const draftRoom = job.roomId ? draft.rooms?.[job.roomId] : undefined
        if (job.botId && !draftBot) return { __skipSave: true, value: { aborted: true } }
        if (job.roomId && !draftRoom) return { __skipSave: true, value: { aborted: true } }

        if (!draftBot) {
          if (draftRoom.sessionId !== agent.id) return { __skipSave: true, value: { aborted: true } }
          ;(draftRoom.parts ??= []).push(segment)
          draftRoom.sessionId = freshId
        } else if (draftRoom) {
          if (draftRoom.sessions?.[draftBot.id] !== agent.id) return { __skipSave: true, value: { aborted: true } }
          draftRoom.segments ??= {}
          ;(draftRoom.segments[draftBot.id] ??= []).push(segment)
          draftRoom.sessions[draftBot.id] = freshId
        } else {
          if (!pushThreadPart(draftBot, agent.id, freshId, segment)) {
            return { __skipSave: true, value: { aborted: true } }
          }
          const succ = successorOfMovedPart(draftBot, freshId)
          if (succ !== undefined) job.next = succ
        }

        if (draftBot) movePendingCardsOnDraft(draft, agent.id, freshId)
        draft.switching ??= {}
        draft.switching[agent.id] = {
          next: freshId,
          ...(draftBot ? { botId: draftBot.id } : {}),
          ...(draftRoom ? { roomId: draftRoom.id } : {}),
          handoffPending: true,
        }
        return {
          aborted: false,
          botId: draftBot?.id,
          roomId: draftRoom?.id,
          roomSnapshot: draftRoom ? structuredClone(draftRoom) : undefined,
        }
      }, freshId)

      if (commitOutcome?.aborted) {
        return false
      }

      if (job.botId) {
        await rt.configureSession?.(freshId, { botId: job.botId, roomId: job.roomId })
      }

      const coordDb = typeof rt.existingCoordDb === 'function' ? rt.existingCoordDb() : rt.coordDb
      if (coordDb && !coordDb.readonly && !coordDb.isClosed?.() && job.botId) {
        const fgWork = coordDb.getForegroundWork?.(job.botId)
        if (fgWork && fgWork.sessionId === agent.id) {
          coordDb.rebindSession?.(fgWork.workId, freshId)
        }
        const bySession = coordDb.getWorkBySessionId?.(agent.id)
        if (bySession && !TERMINAL_WORK_STATUSES.has(bySession.status) && bySession.workId !== fgWork?.workId) {
          coordDb.rebindSession?.(bySession.workId, freshId)
        }
      }

      await rt.moveSilentNotes?.(agent.id, freshId).catch(() => {})
      await rt.moveSchedules?.(agent.id, freshId).catch(() => {})

      const handoffText = handoffPackage({
        room: commitOutcome?.roomSnapshot ?? initialRoom,
        self: initialBot === undefined,
        segment,
        lines: carried,
        number: number + 1,
        resume: job.resume,
        overflow: job.overflow,
        cutoff: job.cutoff,
        runtimeLost: job.runtimeLost,
        failed: job.failed,
        bare: job.bare,
        folder: job.folder ? dir : undefined,
        engine: job.engine ? (job.engineLabel ?? 'the selected engine') : undefined,
        preset: job.preset,
      })
      freshPartSizes.set(freshId, estimateTokensSimple(handoffText))
      await deliverPrompt(ctx, {
        sessionId: freshId,
        requestId: `handoff:${randomUUID()}`,
        text: handoffText,
        mode: 'queue',
        source: { kind: BOTS_SOURCE_KIND, handoff: true, ...(job.resume ? { resume: true } : {}) },
      })

      const drainedNextStep = Array.isArray(agent.inbox?.nextStep) ? agent.inbox.nextStep.splice(0) : []
      const drainedNextTurn = Array.isArray(agent.inbox?.nextTurn) ? agent.inbox.nextTurn.splice(0) : []
      const queuedMsgs = [...job.carry.splice(0), ...drainedNextStep, ...drainedNextTurn]
      for (const msg of queuedMsgs) {
        const text = textOf(msg?.content ?? msg)
        if (!text) continue
        await deliverPrompt(ctx, {
          sessionId: freshId,
          requestId: `switch-fwd:${randomUUID()}`,
          text,
          mode: 'queue',
          source: msg?.source ?? { kind: BOTS_SOURCE_KIND },
        })
      }

      await commitPartSwitchState((draft) => {
        if (draft.switching) delete draft.switching[agent.id]
      })
      await ctx.workspaceRegistry?.archiveSession?.(agent.id, { stopActivity: true }).catch(() => {})
      return true
    })()

    activeSwitches.set(agent.id, switchPromise)
    try {
      return await switchPromise
    } finally {
      if (activeSwitches.get(agent.id) === switchPromise) activeSwitches.delete(agent.id)
    }
  }

  async function heldBack() {
    if (isReadOnly()) return
    const pendingEntries = Object.entries(rt.state.switching ?? {})
    if (pendingEntries.length === 0) return

    const completedIds = []
    for (const [oldId, info] of pendingEntries) {
      if (!info?.next) {
        completedIds.push(oldId)
        continue
      }
      await rt.moveSilentNotes?.(oldId, info.next).catch(() => {})
      await rt.moveSchedules?.(oldId, info.next).catch(() => {})
      await ctx.workspaceRegistry?.archiveSession?.(oldId, { stopActivity: true }).catch(() => {})
      completedIds.push(oldId)
    }
    if (completedIds.length > 0) {
      await commitPartSwitchState((draft) => {
        if (!draft.switching) return { __skipSave: true }
        for (const id of completedIds) delete draft.switching[id]
      })
    }
  }

  async function checkContext(agent) {
    if (!agent || activeSwitches.has(agent.id) || freshPartSizes.has(agent.id) || activeContextChecks.has(agent.id) || isReadOnly()) {
      return
    }
    if (isLocalSession(agent.session)) return
    const lines = await resolveLinesForSession(agent.session).catch(() => undefined)
    const tokens = measureSessionTokens(agent.session)?.totalTokens
    if (!lines || tokens === undefined || tokens < lines.check) {
      if (tokens !== undefined && lines && tokens < lines.check) midTurnCondensedSet.delete(agent.id)
      return
    }
    activeContextChecks.add(agent.id)
    try {
      if (agent.status !== 'idle') return
      const outcome = { overflow: false }
      if (await decide(agent, { midTurn: false }) === 'compact') {
        if (await condense(agent, lines, { inTurn: false, outcome }) !== false) return
      }
      if (activeSwitches.has(agent.id) || agent.status !== 'idle') return
      const isHard = (tokensOf(agent.session) ?? tokens) >= lines.hard || outcome.overflow
      if (!isHard && detectActiveWork(agent).liveActivity) return
      await startSwitch(agent, { hard: isHard, ...(outcome.overflow ? { overflow: true } : {}), idle: true })
    } finally {
      activeContextChecks.delete(agent.id)
    }
  }

  const keepSessionLive = ({ sessionId } = {}) => {
    if (!sessionId || isReadOnly()) return
    if (rt.isBotSession?.(sessionId) || rt.roomOwners?.has?.(sessionId)) {
      void ctx.workspaceRegistry?.unarchiveSession?.(sessionId).catch(err =>
        rt.warn('omnimux-bots: current session %s is archived and could not be unarchived: %s', sessionId, err),
      )
    }
  }

  const sessionLostRetries = new Map()

  if (typeof ctx?.on === 'function') {
    const offStop = ctx.on('workspace/session-stop', keepSessionLive)
    if (typeof offStop === 'function') disposers.push(offStop)

    const offAct = ctx.on('workspace/session-activity', (req, next) => {
      keepSessionLive(req)
      return next?.()
    })
    if (typeof offAct === 'function') disposers.push(offAct)

    const offStatus = ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && agent?.id && rt.isBotSession?.(agent.id)) {
        void checkContext(agent).catch(err => rt.warn('omnimux-bots: context check for %s failed: %s', agent.id, err))
      }
    })
    if (typeof offStatus === 'function') disposers.push(offStatus)

    const offReqErr = ctx.on('agent/request-error', async ({ agent, failure }, next) => {
      if (failure?.code !== 'LOCAL_AGENT_SESSION_LOST' || !agent?.id || isReadOnly()) {
        return next()
      }
      if (!rt.isBotSession?.(agent.id) || rt.roomOf?.(agent.id) !== undefined) {
        return next()
      }
      const ownerKey = rt.selfOf?.(agent.id) ?? agent.id
      const attempts = sessionLostRetries.get(ownerKey) ?? 0
      if (attempts >= 2 || activeSwitches.has(agent.id)) {
        return next()
      }
      sessionLostRetries.set(ownerKey, attempts + 1)
      try {
        await rt.forgetLocalAgentSession?.(agent.id)
        await startSwitch(agent, {
          runtimeLost: true,
          resume: true,
          hard: true,
        })
      } catch (err) {
        rt.warn('omnimux-bots: could not recover LOCAL_AGENT_SESSION_LOST for %s: %s', agent.id, err)
      }
      return next()
    })
    if (typeof offReqErr === 'function') disposers.push(offReqErr)

    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      const sid = agent?.id
      if (sid !== undefined && !rt.isBotSession?.(sid) && rt.roomOf?.(sid) === undefined) {
        forgetSessionParts(sid)
      }
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
  if (bridge && typeof bridge.registerZeroLlmInterceptor === 'function') {
    const offZero = bridge.registerZeroLlmInterceptor((options) => {
      if (!options || options.sessionId === undefined || options.purpose !== undefined) return false
      if (rt.isCacheAffinityRewritten?.(options) || rt.ownRequest?.(options)) return false
      const msgs = options.messages ?? []
      const lastNonUserIdx = msgs.findLastIndex(m => m.role === 'assistant' || m.role === 'tool')
      const recentWaking = msgs.slice(lastNonUserIdx + 1).filter(m => m.role === 'user' && wakesModel(m.source))
      return recentWaking.length > 0 && recentWaking.every(m => (
        (m.source?.kind === BOTS_SOURCE_KIND || m.source?.kind === 'ds-bot')
        && m.source.handoff === true
        && m.source.resume !== true
      ))
    }, HANDOFF_ACK)
    if (typeof offZero === 'function') disposers.push(offZero)
  }

  function forgetSessionParts(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId) return
    contextRuntime.forget(sessionId)
    rt.forgetCacheAffinity?.(sessionId)
    rt.forgetLocalAgentSession?.(sessionId)
    rt.forgetChatIndexSession?.(sessionId)
    unmeasuredCondensed.delete(sessionId)
    freshPartSizes.delete(sessionId)
    noteCooldowns.delete(sessionId)
    midTurnCondensedSet.delete(sessionId)
    clearTimeout(scheduledWakes.get(sessionId))
    scheduledWakes.delete(sessionId)
  }

  function forgetBotParts(bot) {
    if (!bot) return
    sessionLostRetries.delete(bot.id)
    const ids = [
      bot.sessionId,
      ...(bot.segments ?? []).map(s => s?.sessionId),
      ...(bot.tasks ?? []).flatMap(t => [t?.sessionId, ...(t?.segments ?? []).map(s => s?.sessionId)]),
    ].filter(Boolean)
    for (const id of ids) forgetSessionParts(id)
    void deleteSegmentNotes(ids)
  }

  function forgetGroupParts(room) {
    if (!room) return
    const ids = [
      room.sessionId,
      ...(room.parts ?? []).map(p => p?.sessionId),
      ...Object.values(room.sessions ?? {}),
      ...Object.values(room.segments ?? {}).flat().map(s => s?.sessionId),
    ].filter(Boolean)
    for (const id of ids) forgetSessionParts(id)
    void deleteSegmentNotes(ids)
  }

  function restoreCompaction() {
    for (const engine of wrappedEngines) {
      for (const [key, method] of Object.entries(engine[COMPACTION_MARK] ?? {})) {
        delete engine[key]
        if (engine[key] !== method) engine[key] = method
      }
      delete engine[COMPACTION_MARK]
    }
    wrappedEngines.clear()
  }

  async function finishEngineSwitchHandoff({
    oldSessionId,
    newSessionId,
    bot,
    engineLabel,
  } = {}) {
    if (!oldSessionId || !newSessionId || !bot) return false
    await rt.forgetLocalAgentSession?.(oldSessionId)?.catch?.(() => {})
    const coordDb = typeof rt.existingCoordDb === 'function' ? rt.existingCoordDb() : rt.coordDb
    if (coordDb && !coordDb.readonly && !coordDb.isClosed?.() && bot.id) {
      const fgWork = coordDb.getForegroundWork?.(bot.id)
      if (fgWork && fgWork.sessionId === oldSessionId) {
        coordDb.rebindSession?.(fgWork.workId, newSessionId)
      }
      const bySession = coordDb.getWorkBySessionId?.(oldSessionId)
      if (bySession && !TERMINAL_WORK_STATUSES.has(bySession.status) && bySession.workId !== fgWork?.workId) {
        coordDb.rebindSession?.(bySession.workId, newSessionId)
      }
    }
    await rt.moveSilentNotes?.(oldSessionId, newSessionId).catch(() => {})
    await rt.moveSchedules?.(oldSessionId, newSessionId).catch(() => {})

    const oldSess = ctx.sessions?.get?.(oldSessionId)
    const oldTokens = oldSess ? workingSizeOf(oldSess) : undefined
    const lines = oldSess ? await resolveLinesForSession(oldSess).catch(() => undefined) : undefined
    const parts = partsOfThread(bot.id, newSessionId)
    const number = Math.max(parts.length, 1)
    const budget = Math.min(RECENT_TOKENS_CAP, Math.floor((lines?.check ?? 4 * RECENT_TOKENS_CAP) / 4))
    const segment = (bot.segments ?? []).at(-1) ?? { sessionId: oldSessionId, endedAt: Date.now(), fallback: 'engine' }
    const carried = await handoffLines(oldSessionId, { budget, group: false, number: Math.max(number - 1, 1) })
      .catch(() => ({ recent: [], earlier: [], tools: [], unlisted: 0, complete: true }))

    if ((carried.recent?.length ?? 0) > 0 || (carried.earlier?.length ?? 0) > 0 || (carried.tools?.length ?? 0) > 0) {
      const handoffText = handoffPackage({
        self: false,
        segment: { ...segment, ...(oldTokens !== undefined ? { tokens: oldTokens } : {}) },
        lines: carried,
        number,
        engine: engineLabel ?? 'the selected engine',
      })
      freshPartSizes.set(newSessionId, estimateTokensSimple(handoffText))
      await deliverPrompt(ctx, {
        sessionId: newSessionId,
        requestId: `handoff:${randomUUID()}`,
        text: handoffText,
        mode: 'queue',
        source: { kind: BOTS_SOURCE_KIND, handoff: true },
      }).catch(err => rt.warn('omnimux-bots: engine switch handoff delivery skipped for %s: %s', newSessionId, err))
    }

    await ctx.workspaceRegistry?.archiveSession?.(oldSessionId, { stopActivity: true }).catch(() => {})
    return true
  }

  function close() {
    restoreCompaction()
    for (const timer of scheduledWakes.values()) clearTimeout(timer)
    scheduledWakes.clear()
    for (const dispose of disposers.splice(0)) {
      try { dispose() } catch {}
    }
  }

  const api = {
    clock,
    partsOf,
    partsOfThread,
    historyEntry,
    partLines,
    noteText,
    handoffLines,
    handoffPackage,
    readSegmentNote,
    writeSegmentNote,
    deleteSegmentNotes,
    adoptCompaction,
    writeCheckpoint,
    summaryThrough,
    askSteward,
    decide,
    pruneToolResults,
    condense,
    condenseRange,
    startSwitch,
    finishEngineSwitchHandoff,
    heldBack,
    checkContext,
    forgetSessionParts,
    forgetBotParts,
    forgetGroupParts,
    sessionTokens: session => tokensOf(session),
    isSwitchingPart: id => activeSwitches.has(id),
    close,
  }
  Object.assign(rt, api)
  return api
}
