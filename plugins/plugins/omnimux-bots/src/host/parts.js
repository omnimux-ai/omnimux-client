// Context parts, handoff notes, Context Steward, and checkpoint compaction
// overrides for OmniMux Bots.
//
// Long-lived Bot conversations replace DSH's default auto/overflow compaction
// with Steward-guided pruning, checkpoint condensation, or full part-switching
// (`[Handoff]`) backed by `<dshHome>/omnimux/bots/segment-notes/<safe>.md`.
// All model calls route through Hub `omnimuxBotLlmBridge` (`completeAuxiliary` /
// `registerZeroLlmInterceptor`) without touching `ctx.llm`.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_BYTES_PER_TOKEN,
  computeHandoffBudget,
  countMessageAttachments,
  fitHandoffHistory,
  measureMessagesBytes,
  utf8Bytes,
} from '../vendor/handoff-budget.js'
import {
  isContextOnlyMessage,
  isContextOnlySource,
  isSilentBotSource,
} from '../vendor/context-messages.js'
import {
  buildCheckpointPack,
  extractToolTrail,
  isReplacementToolResult,
  normalizeSingleLine,
  toolArgSummary as summarizeToolArg,
} from '../vendor/context-pack.js'
import {
  CHECKPOINT_PROMPT,
  DEFAULT_CHECK_RATIO,
  STEWARD_SYSTEM,
  checkpointCount,
  checkpointTail,
  checkpointTailNote,
  checkpointText,
  parseDecision,
  selectRetainedRange,
  stewardRequest,
} from '../vendor/steward.js'
import {
  isMissingSessionError,
  ownChatSessions,
  pushThreadPart,
  successorOfMovedPart,
  threadCurrent,
  threadCurrentOfPart,
  threadOf,
  threadOfPart,
} from '../vendor/threads.js'
import { createContextRuntime, splitRef } from './context-runtime.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK, deliverPrompt, textOf } from './delivery.js'

const isWakingSource = source => source === undefined || source === null || !isContextOnlySource(source)
import { redactSecretsForLog } from './secret-mask.js'

const REPLY_KIND = 'omnimux:question-reply'
const SOURCE_KIND = BOTS_SOURCE_KIND
const HISTORY_SCAN_PAGES = 10
const HISTORY_TIMEOUT_MS = 15_000
const AUTO_SWITCH_RESUME_LIMIT = 4
const PAUSE_NOTE = 'OmniMux Bots paused your turn for a context check. Go on with it now from where you stopped.'
const ORIGINAL_COMPACT = Symbol.for('omnimux-bots/compaction')

const OVERFLOW = 'CONTEXT_WINDOW_EXCEEDED'
const TOO_LARGE = /\b413 status code\b|payload too large|request (?:body|entity) too large|length limit exceeded/i
const BLOCKING_CODES = new Set([
  'AUTH', 'QUOTA', 'ACCOUNT_QUOTA', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL',
  'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_SIGNED_OUT', 'ACCOUNT_TOKEN_INVALID',
  'IMAGE_OFFLOAD_REQUIRED',
])
const PAUSED_CODES = new Set(['TURN_PAUSED_SWITCH_LIMIT', 'TURN_PAUSED_LOOP'])
const NO_SUMMARY = '(No summary was written: no model was free to write it, so the messages the earlier part sent you are carried over word for word below. Read it from them, and omnimux_bot_read_own_chat finds the rest.)'

const CHECKPOINT_PARTIAL_MIN = 80
const CHECKPOINT_RETRY_SHORTER = 'Your last summary was cut off or empty. Write a concise plain-text checkpoint summary covering Goals, Progress, Decisions, and Next step.'
const HANDOFF_PROMPT = [
  'The conversation is switching to a fresh session part.',
  'Write a structured handoff note using these exact headings:',
  '## Goals',
  '## Constraints and preferences',
  '## Progress',
  '## Decisions',
  '## Facts to keep',
  '## Open threads',
  '## Next step',
  '## Where to look',
  'Output plain Markdown text only, without calling any tools.',
].join('\n')
const FOLDER_PROMPT = [
  'The working directory changed, so the conversation is switching to a fresh session part.',
  'Write a concise handoff note with the same section headings:',
  '## Goals',
  '## Constraints and preferences',
  '## Progress',
  '## Decisions',
  '## Facts to keep',
  '## Open threads',
  '## Next step',
  '## Where to look',
  'Output plain Markdown text only, without calling any tools.',
].join('\n')
const NOTE_SECTIONS = [
  ['Goals', true],
  ['Constraints and preferences', false],
  ['Progress', true],
  ['Decisions', false],
  ['Facts to keep', false],
  ['Open threads', false],
  ['Next step', true],
  ['Where to look', false],
]
const NOTE_RETRY_SHORTER = 'Your last handoff note was cut off. Write a tighter note keeping the same ## headings.'

const createUserMessage = ({ content, source }) => ({ role: 'user', content, ...(source !== undefined ? { source } : {}) })
const createPartsError = (message, code) => Object.assign(new Error(message), { code })
const isContextWindowExceededError = error => error?.code === OVERFLOW || error?.failure?.code === OVERFLOW

export function createClock(timeZone) {
  const fmt = new Intl.DateTimeFormat('sv-SE', {
    ...(timeZone ? { timeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return (value) => {
    const ms = typeof value === 'number' ? value : Date.parse(String(value ?? ''))
    if (!Number.isFinite(ms)) return ''
    return fmt.format(ms)
  }
}

export function cardText(args) {
  let card = args
  if (typeof card === 'string') {
    try { card = JSON.parse(card) } catch { return '' }
  }
  const question = typeof card?.question === 'string' ? card.question.trim() : ''
  const given = Array.isArray(card?.options) ? card.options : []
  if (given.some(option => typeof option?.label !== 'string')) return ''
  const options = given.map(option => option.label.trim()).filter(Boolean)
  if (question === '' || options.length === 0) return ''
  const detail = typeof card.detail === 'string' ? card.detail.trim() : ''
  return `[Question card] ${question}${detail ? ` (${detail})` : ''}\nOptions: ${options.join(' / ')}`
}

export function readReply(text) {
  let value
  try { value = JSON.parse(text) } catch { return undefined }
  if (value?.kind === 'answer_to_pending_handoff') {
    if (typeof value.callId !== 'string' || typeof value.reason !== 'string') return undefined
    return {
      handoff: {
        callId: value.callId,
        reason: value.reason,
        note: typeof value.note === 'string' ? value.note : '',
        outcome: value.outcome === 'skipped' || value.outcome === 'returned' ? value.outcome : 'done',
      },
    }
  }
  if (Array.isArray(value?.views)) {
    return { views: value.views, ...(typeof value.issueReportResult === 'string' ? { issueReportResult: value.issueReportResult } : {}) }
  }
  const questions = Array.isArray(value?.questions)
    ? value.questions.filter(item => typeof item?.id === 'string' && typeof item.question === 'string')
    : []
  if (questions.length === 0) return undefined
  const answers = (Array.isArray(value.answers) ? value.answers : [])
    .filter(item => typeof item?.id === 'string' && Array.isArray(item.selected))
  return { questions, answers }
}

export function replyText(text) {
  const reply = readReply(text)
  if (reply === undefined) return text
  if (reply.handoff !== undefined) {
    const { reason, note, outcome } = reply.handoff
    return `[Browser handoff] ${note === '' ? reason : `${reason} — ${note}`}\nAnswer: ${outcome}`
  }
  if (reply.views !== undefined) {
    const base = reply.views.map(v => `[View reply] ${v?.title ?? v?.id ?? 'view'}: ${v?.summary ?? JSON.stringify(v)}`).join('\n')
    return reply.issueReportResult === undefined ? base : `${base}\n${reply.issueReportResult}`
  }
  return reply.questions.map((question) => {
    const answer = reply.answers.find(item => item.id === question.id)
    const values = [...(answer?.selected ?? []), ...(answer?.custom ? [answer.custom] : [])]
    return `[Answer to question card] ${question.question}\nAnswer: ${values.length > 0 ? values.join(', ') : '(skipped)'}`
  }).join('\n\n')
}

export function historyEntry(event, group) {
  if (!event || typeof event !== 'object') return undefined
  if (event.type === 'assistant/message') {
    const text = textOf(event.data?.message?.content)
    return text === '' ? undefined : { answer: true, text }
  }
  const named = (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') ? event.data?.name : undefined
  if (named === 'ask_user' && !group) {
    const text = cardText(event.data?.arguments)
    return text === '' ? undefined : { answer: true, text }
  }
  const source = event.data?.source
  if (event.type === 'user/message' && source?.kind === REPLY_KIND) {
    return { answer: false, who: 'user', text: replyText(textOf(event.data?.content)), keepAnswers: true }
  }
  if (event.type === 'user/message' && source?.kind === 'schedule') {
    const raw = textOf(event.data?.content)
    return raw === '' ? undefined : { answer: false, who: 'bot', text: `[Scheduled reminder] ${raw}`, keepAnswers: true }
  }
  if (event.type !== 'user/message' || (source?.kind !== 'user' && source?.kind !== SOURCE_KIND)) return undefined
  const text = textOf(event.data?.content)
  const ours = source.kind === SOURCE_KIND
  const skipped = (ours && (source.handoff === true || source.role === 'kickoff' || source.role === 'goal' || source.role === 'task-handoff'))
    || (!group && text.startsWith('[Group chat'))
  return {
    answer: false,
    who: ours ? 'bot' : 'user',
    text: skipped ? '' : text,
    keepAnswers: !skipped || (ours && source.resume === true),
  }
}

function forEachOutsideFence(lines, fn) {
  let fenceChar = ''
  let fenceLen = 0
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (fenceChar === '') {
      const open = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line)
      if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
        fenceChar = open[1][0]
        fenceLen = open[1].length
        continue
      }
      fn(line, i)
    } else {
      const close = new RegExp(`^ {0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}[ \\t]*$`)
      if (close.test(line)) {
        fenceChar = ''
        fenceLen = 0
      }
    }
  }
}

export function canonicalHeadings(note, names) {
  const lines = note.split('\n')
  const at = []
  forEachOutsideFence(lines, (line, index) => {
    if (/^##\s+\S/.test(line)) at.push(index)
  })
  const heading = index => lines[index].replace(/^##\s+/, '').trim()
  if (at.length !== names.length || at.every((index, n) => heading(index) === names[n])) return note
  if (at.some((index, n) => names.includes(heading(index)) && heading(index) !== names[n])) return note
  at.forEach((index, n) => { lines[index] = `## ${names[n]}` })
  return lines.join('\n')
}

function stripOuterFence(text) {
  const trimmed = text.trim()
  const lines = trimmed.split(/\r?\n/)
  if (lines.length < 3) return trimmed
  const open = /^(`{3,}|~{3,})(?:markdown|md|text)?[ \t]*$/i.exec(lines[0])
  if (!open) return trimmed
  const fenceChar = open[1][0]
  const fenceLen = open[1].length
  const closeRe = new RegExp(`^ {0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}[ \\t]*$`)
  if (!closeRe.test(lines[lines.length - 1])) return trimmed
  for (let i = 1; i < lines.length - 1; i += 1) {
    if (closeRe.test(lines[i])) return trimmed
  }
  return lines.slice(1, -1).join('\n').trim()
}

export function normalizeNoteHeadings(raw, names = NOTE_SECTIONS.map(([name]) => name)) {
  const unwrapped = stripOuterFence(String(raw ?? ''))
  if (unwrapped === '') return ''
  return canonicalHeadings(unwrapped, names)
}

function missingSections(note) {
  if (note.trim() === '') return NOTE_SECTIONS.map(([name]) => name)
  const present = new Set()
  const lines = note.split('\n')
  let current
  let bodyLen = 0
  const flush = () => {
    if (current !== undefined && bodyLen >= 8) present.add(current)
  }
  forEachOutsideFence(lines, (line) => {
    const m = /^##\s+(.+?)\s*$/.exec(line)
    if (m) {
      flush()
      current = m[1].trim()
      bodyLen = 0
    } else if (current !== undefined) {
      bodyLen += line.trim().length
    }
  })
  flush()
  return NOTE_SECTIONS.filter(([, required]) => required).map(([name]) => name).filter(name => !present.has(name))
}

function isUsablePartialNote(note, missing) {
  const names = NOTE_SECTIONS.map(([name]) => name)
  const presentCount = names.filter(name => new RegExp(`^##\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').test(note)).length
  return presentCount >= Math.floor(names.length / 2) && note.replace(/^##.*$/gm, '').trim().length >= 40 && missing.length < NOTE_SECTIONS.filter(([, r]) => r).length
}

const estimateTokens = text => Math.ceil(String(text ?? '').length / 4)
const clip = (text, max, tail = 'cut') => (String(text ?? '').length > max ? `${String(text).slice(0, max)} …(${tail})` : String(text ?? ''))

export function install(rt) {
  const { ctx, config = {}, home } = rt
  const disposers = []

  const RECENT_TOKENS = config.handoffRecentTokens ?? 16_384
  const RECENT_LINE_MAX = 4_000
  const LIST_TOKENS = config.handoffListTokens ?? 4_096
  const LIST_LINE_MAX = 400
  const TOOL_TRAIL_MAX = 18
  const TOOL_TRAIL_TOKENS = 1_500
  const HANDOFF_READ_MS = 60_000
  const NOTE_RETRY_MAX_TOKENS = 16_384
  const NOTE_TIMEOUT_MS = config.handoffNoteTimeoutMs ?? 600_000
  const NOTE_ATTEMPTS = 2
  const NOTE_COOLDOWN_MS = [60_000, 300_000, 900_000]
  const STEWARD_MAX_TOKENS = 4_096
  const STEWARD_TIMEOUT_MS = config.stewardTimeoutMs ?? 120_000
  const STEWARD_LINES = 40
  const FOLDER_RETRY_MS = 300_000
  const EARLIER_PAGE = 60

  const contextRuntime = rt.contextRuntime ?? createContextRuntime(rt.ctx, {
    getState: () => rt.state,
    botOf: id => rt.botOf?.(id),
    desiredModel: bot => rt.desiredModel?.(bot),
    isReadOnly: () => Boolean(rt.readOnly?.()),
    warn: (...a) => rt.warn?.(...a),
  })
  rt.contextRuntime ??= contextRuntime
  const clock = createClock(config.timeZone)
  const readOnly = () => rt.readOnly?.() !== undefined

  const segmentNotesDir = join(home, 'segment-notes')
  const safeId = id => (/^[\w-]{1,128}$/.test(String(id ?? '')) ? String(id) : createHash('sha256').update(String(id ?? '')).digest('hex').slice(0, 32))
  const segmentNotePath = sessionId => join(segmentNotesDir, `${safeId(sessionId)}.md`)

  function readSegmentNote(segment) {
    if (!segment?.sessionId) return undefined
    try {
      return readFileSync(segmentNotePath(segment.sessionId), 'utf8')
    } catch {
      return undefined
    }
  }

  async function writeSegmentNote(sessionId, text) {
    if (!sessionId || typeof text !== 'string') return false
    try {
      await mkdir(segmentNotesDir, { recursive: true })
      await writeFile(segmentNotePath(sessionId), text, 'utf8')
      return true
    } catch {
      return false
    }
  }

  async function deleteSegmentNotes(sessionIds = []) {
    for (const sid of sessionIds) {
      if (!sid) continue
      await unlink(segmentNotePath(sid)).catch(() => {})
    }
  }

  let measureWarned = false
  const measureOf = (session) => {
    try {
      const meter = ctx.get?.('tokenMeter')
      if (typeof meter?.measure === 'function') return meter.measure(session)
    } catch (error) {
      if (!measureWarned) {
        measureWarned = true
        rt.warn('omnimux-bots: token measure failed; context sizes are estimated: %s', error)
      }
    }
    try {
      const msgs = session?.deriveMessages?.() ?? []
      return { totalTokens: estimateTokens(msgs.map(message => textOf(message.content)).join('\n')) }
    } catch {
      return undefined
    }
  }
  const tokensOf = session => measureOf(session)?.totalTokens
  const localPart = session => contextRuntime.isLocal(session)
  const sizeOf = session => contextRuntime.measure(session, { logTokens: tokensOf(session) }).workingTokens

  const placeOf = (sessionId) => {
    const taskOwner = rt.taskOwners?.get(sessionId)
    if (taskOwner !== undefined) return { botId: taskOwner.botId, ...(taskOwner.roomId ? { roomId: taskOwner.roomId } : {}), taskId: taskOwner.taskId }
    const chatBot = rt.chatOwners?.get(sessionId)
    if (chatBot !== undefined) return { botId: chatBot }
    const grp = rt.groupOwners?.get(sessionId)
    if (grp !== undefined) return { botId: grp.botId, roomId: grp.roomId }
    const room = rt.roomOf?.(sessionId)
    if (room !== undefined) return { roomId: room.id }
    const bot = rt.botOf?.(rt.selfOf?.(sessionId))
    if (bot !== undefined) return { botId: bot.id }
    return undefined
  }

  function partsOf(botId, roomId, segments, currentSessionId) {
    const room = rt.roomOf?.(roomId)
    if (botId === undefined) {
      if (room === undefined) return []
      const earlier = room.parts ?? []
      const parts = earlier.map((segment, index) => ({ ...segment, number: index + 1, startedAt: earlier[index - 1]?.endedAt ?? room.createdAt }))
      const current = rt.sessionOfRoom?.(room) ?? room.sessionId
      if (current !== undefined) parts.push({ sessionId: current, number: parts.length + 1, startedAt: earlier.at(-1)?.endedAt ?? room.createdAt })
      return parts
    }
    const bot = rt.botOf?.(botId)
    if (bot === undefined) return []
    const earlier = (room ? room.segments?.[botId] : (segments ?? bot.segments)) ?? []
    const current = room ? room.sessions?.[botId] : (currentSessionId ?? rt.chatOf?.(botId))
    const parts = earlier.map((segment, index) => ({ ...segment, number: index + 1, startedAt: earlier[index - 1]?.endedAt ?? bot.createdAt }))
    if (current !== undefined) parts.push({ sessionId: current, number: parts.length + 1, startedAt: earlier.at(-1)?.endedAt ?? bot.createdAt })
    return parts
  }

  function partsOfThread(botId, sessionId) {
    const bot = botId === undefined ? undefined : rt.botOf?.(botId)
    if (bot === undefined) return []
    const thread = sessionId === undefined ? undefined : threadOfPart(bot, sessionId)
    if (thread === undefined) return partsOf(bot.id)
    if (thread.thread === 'task') {
      const task = bot.tasks[thread.index]
      const bySession = new Map((bot.segments ?? []).filter(seg => seg?.sessionId).map(seg => [seg.sessionId, seg]))
      const inherited = (Array.isArray(task.inheritedSegments) ? task.inheritedSegments : [])
        .map((seg) => {
          if (!seg?.sessionId || !bySession.has(seg.sessionId)) return seg
          const base = bySession.get(seg.sessionId)
          if (Number.isInteger(seg.throughSeq)) {
            return {
              ...seg,
              ...(seg.endedAt === undefined && base.endedAt !== undefined ? { endedAt: base.endedAt } : {}),
              throughSeq: seg.throughSeq,
            }
          }
          return { ...base, ...seg }
        })
      const seen = new Set(inherited.map(seg => seg?.sessionId).filter(Boolean))
      const ownSegments = (thread.segments ?? []).filter(seg => !seen.has(seg?.sessionId))
      const segments = [...inherited, ...ownSegments]
      const result = partsOf(bot.id, undefined, segments, task.sessionId)
      const tailSeg = segments.at(-1)
      if (task.startedAt !== undefined
        && tailSeg !== undefined
        && (tailSeg.endedAt === undefined || (ownSegments.length === 0 && Number.isInteger(tailSeg.throughSeq)))
        && result.at(-1)?.sessionId === task.sessionId) {
        result.at(-1).startedAt = task.startedAt
      }
      return result
    }
    return partsOf(bot.id, undefined, thread.segments, rt.chatOf?.(bot.id))
  }

  async function* partLines(sessionId, signal, { group = false, pages, read, throughSeq } = {}) {
    const scan = read ?? {}
    const bound = Number.isInteger(throughSeq) ? throughSeq : undefined
    if (bound !== undefined && bound < 0) {
      scan.complete = true
      scan.capped = false
      return
    }
    let answers = []
    let pendingTail = []
    for await (const event of rt.eventsBackwards(sessionId, signal, pages, scan)) {
      if (bound !== undefined && Number.isInteger(event?.seq) && event.seq > bound) continue
      const entry = historyEntry(event, group)
      if (entry === undefined) continue
      if (entry.answer) {
        answers.push({ text: `You: ${entry.text}`, time: event.time, seq: event.seq, who: 'you' })
        continue
      }
      if (entry.who === 'bot' && entry.keepAnswers) {
        pendingTail.push(...answers)
        answers = []
        if (entry.text !== '') pendingTail.push({ text: entry.text, time: event.time, seq: event.seq, who: entry.who })
        continue
      }
      if (pendingTail.length > 0) {
        yield* pendingTail
        pendingTail = []
      }
      const kept = entry.keepAnswers ? answers : []
      answers = []
      yield* kept
      if (entry.text !== '') {
        yield {
          text: entry.who === 'user' ? `User: ${entry.text}` : entry.text,
          time: event.time,
          seq: event.seq,
          who: entry.who,
        }
      }
    }
    if (pendingTail.length > 0) yield* pendingTail
    if (answers.length > 0) {
      for (const item of answers) {
        if (item.text !== `You: ${HANDOFF_ACK}`) yield item
      }
    }
  }

  const segmentNoteOf = (segment) => {
    if (segment === undefined || segment === null) return undefined
    if (Number.isInteger(segment.throughSeq)) return undefined
    if (typeof segment.note === 'string') return segment.note
    return readSegmentNote(segment)
  }

  function noteText(segment) {
    const note = segmentNoteOf(segment)
    if (segment?.fallback === undefined) return note
    if (segment.fallback === 'whole') {
      const head = '(No new note: every message of the part was carried over word for word.'
      return note === undefined ? `${head})` : `${head} Below is the note written at the end of part ${segment.noteFrom}, carried over unchanged.)\n\n${note}`
    }
    const why = segment.fallback === 'overflow' ? 'the part overflowed the model\'s window'
      : segment.fallback === 'cutoff' ? 'the part kept being cut off at the output limit'
        : segment.fallback === 'runtime-lost' ? 'the local agent session could no longer be resumed'
          : segment.fallback === 'failure' ? 'a request in the previous part kept failing'
            : segment.fallback === 'engine' ? 'what you run on changed'
              : segment.fallback === 'trimmed' ? 'the handoff had to be trimmed to fit the model\'s window'
                : segment.fallback === 'manual' ? 'a fresh conversation was started'
                  : 'the model did not write a usable note'
    const head = `(OmniMux Bots put this note together without the model, because ${why}.`
    return note === undefined
      ? `${head} There was no earlier note to carry over. Go by the messages below, and look up anything else.)`
      : `${head} It is the note written at the end of part ${segment.noteFrom}, carried over unchanged; anything newer is in the messages below, and omnimux_bot_read_own_chat finds the rest.)\n\n${note}`
  }

  function handoffPackage({ room, self = false, segment, lines, number, resume, overflow, cutoff, runtimeLost = false, failed, bare, folder, engine, preset }) {
    const where = room === undefined ? 'your own chat with the user'
      : self ? `the group chat "${room.name}"` : `your conversation in the group chat "${room.name}"`
    const lookup = room === undefined
      ? 'omnimux_bot_read_own_chat searches every part, reads around an anchor such as [part 2 #1234 | ...], recalls tool outputs by call_id, and shows the note that closed any earlier part.'
      : self ? 'the earlier part stays in the group\'s saved record.'
        : 'omnimux_bot_group_read shows the group\'s latest messages, and omnimux_bot_read_own_chat searches your own chat (or pass group to search your earlier parts here, or call_id to recall a tool output).'
    const reason = failed !== undefined ? `a request in the previous part kept failing (${failed})`
      : runtimeLost ? 'the local agent session could no longer be resumed'
        : overflow ? 'the previous part overflowed the model\'s window'
          : engine !== undefined ? `the user changed what you run on, to ${engine}`
            : cutoff ? 'the previous part kept being cut off at the output limit'
              : folder !== undefined ? `${self ? 'the group\'s' : 'your'} working folder changed to ${folder}`
                : preset ? 'your agent preset changed'
                  : 'the previous part grew long'
    const { recent = [], earlier = [], tools = [], unlisted = 0, complete = true } = lines ?? {}
    const omitted = [
      ...(unlisted > 0 ? [`(${unlisted} older messages are not listed.)`] : []),
      ...(!complete ? ['(Older messages were not carried; the full record stays saved.)'] : []),
    ]
    const note = noteText(segment)
    const sections = [
      `[Handoff] You are continuing ${where} in part ${number}, because ${reason}. The earlier parts stay saved: ${lookup}`,
      ...(note === undefined ? [] : [`Handoff note from part ${number - 1}:\n${note}`]),
      ...(recent.length === 0 ? [] : [`Latest messages in part ${number - 1}, carried word for word (oldest first):\n${recent.join('\n')}`]),
      ...(tools.length === 0 ? [] : [`Tool calls in part ${number - 1} (recall full outputs with omnimux_bot_read_own_chat call_id=...):\n${tools.join('\n')}`]),
      ...(earlier.length === 0 && omitted.length === 0 ? [] : [`Earlier in part ${number - 1} (oldest first):\n${[...omitted, ...earlier].join('\n')}`]),
      ...(bare ? [] : [resume ? 'Continue cleanly from where part ' + (number - 1) + ' stopped.' : 'Nothing needs action yet; acknowledge cleanly.']),
    ]
    return sections.join('\n\n')
  }

  async function recentToolActivity(sessionId, { maxTokens = TOOL_TRAIL_TOKENS } = {}) {
    try {
      const scan = {}
      const events = []
      for await (const event of rt.eventsBackwards(sessionId, AbortSignal.timeout(HANDOFF_READ_MS), 2, scan)) {
        events.push(event)
      }
      events.reverse()
      return extractToolTrail(events, { maxItems: TOOL_TRAIL_MAX, maxTokens, estimateTokens })
    } catch {
      return []
    }
  }

  async function handoffLines(sessionId, { budget, group = false, number = 1, activeTurn = false } = {}) {
    const recent = []
    const earlier = []
    const currentTurn = []
    let recentTokens = 0
    let earlierTokens = 0
    const recentLimit = Math.max(512, Math.floor(budget * 0.65))
    const scan = {}
    let inCurrent = activeTurn
    for await (const line of partLines(sessionId, AbortSignal.timeout(HANDOFF_READ_MS), { group, pages: HISTORY_SCAN_PAGES, read: scan })) {
      const prefix = `[${number > 1 ? `part ${number} ` : ''}#${line.seq} | ${clock(line.time)}]`
      const full = `${prefix} ${clip(line.text, RECENT_LINE_MAX)}`
      const short = `${prefix} ${clip(normalizeSingleLine(line.text), LIST_LINE_MAX)}`
      const tok = estimateTokens(full)
      if (inCurrent) {
        currentTurn.unshift(full)
        recentTokens += tok
        if (line.who === 'user') inCurrent = false
        continue
      }
      if (recent.length < 12 && recentTokens + tok <= recentLimit) {
        recent.unshift(full)
        recentTokens += tok
      } else if (earlier.length < 40 && earlierTokens + estimateTokens(short) <= LIST_TOKENS) {
        earlier.unshift(short)
        earlierTokens += estimateTokens(short)
      }
    }
    const tools = await recentToolActivity(sessionId)
    return {
      recent: [...recent, ...currentTurn],
      olderRecent: recent,
      currentTurn,
      trailingRecent: [],
      earlier,
      tools,
      unlisted: 0,
      complete: scan.complete === true,
      whole: scan.complete === true && earlier.length === 0,
    }
  }

  // Context compaction interception (lazy, guarded by ORIGINAL_COMPACT).
  const adoptedEngines = new Set()
  const condensing = new Set()
  const switchRanges = new Map()
  const switches = new Map()
  const condensedUnmeasured = new Set()
  const cutOffs = new Map()
  const rescued = new Map()
  const freshParts = new Map()
  const noteFailures = new Map()
  const roomRetry = new Map()
  const midTurnCondensed = new Set()
  const folderRetry = new Map()
  const engineRetry = new Map()
  const engineWakes = new Map()
  const autoSwitchChains = new Map()
  const checking = new Set()

  const refuseCompaction = () => Promise.reject(new Error('A Bot conversation makes room on its own, and omnimux_bot_read_own_chat searches all of it.'))
  const isBotTarget = (target) => {
    const id = target?.session?.id
    return id !== undefined && (rt.selfOf?.(id) !== undefined || rt.roomOf?.(id) !== undefined)
  }
  const ownedByBot = target => isBotTarget(target) && !condensing.has(target.session.id)

  async function condenseRange(target, run, { forSwitch = false, range } = {}) {
    const sessionId = target.session.id
    condensing.add(sessionId)
    if (forSwitch) switchRanges.set(sessionId, range)
    try {
      const result = await run()
      if (result !== null && result !== undefined) {
        contextRuntime.bumpEpoch(sessionId, forSwitch ? 'model-switch-compact' : 'compact-range')
        rt.renewMemory?.(sessionId)
      }
      return result
    } finally {
      condensing.delete(sessionId)
      if (forSwitch) switchRanges.delete(sessionId)
    }
  }

  const engineOf = agent => [ctx.get?.('agentPresets')?.serviceFor?.(agent, 'compaction'), ctx.get?.('compaction')]
    .find(engine => typeof engine?.[ORIGINAL_COMPACT]?.summarize === 'function')

  function adoptCompaction(agent) {
    adoptEngine(ctx.get?.('agentPresets')?.serviceFor?.(agent, 'compaction'))
    adoptEngine(ctx.get?.('compaction'))
  }

  function adoptEngine(engine) {
    if (engine === undefined || engine === null || engine[ORIGINAL_COMPACT] !== undefined || typeof engine.compactIfNeeded !== 'function') return
    const original = engine[ORIGINAL_COMPACT] = {
      compactIfNeeded: engine.compactIfNeeded,
      compactNow: engine.compactNow,
      compactRegion: engine.compactRegion,
      ...(typeof engine.compactPressure === 'function' ? { compactPressure: engine.compactPressure } : {}),
      ...(typeof engine.summarize === 'function' ? { summarize: engine.summarize } : {}),
    }
    engine.compactIfNeeded = function compactOutsideBots(target, trigger, signal) {
      if (ownedByBot(target)) return Promise.resolve(null)
      return original.compactIfNeeded.call(this, target, trigger, signal)
    }
    engine.compactNow = function compactNowOutsideBots(target, signal, commandId) {
      if (ownedByBot(target)) return refuseCompaction()
      return original.compactNow.call(this, target, signal, commandId)
    }
    if (original.compactPressure !== undefined) {
      engine.compactPressure = function compactPressureOutsideLocal(target, header, signal, requireBelowThreshold) {
        if (ownedByBot(target) && (localPart(target.session) || rt.isLocalAgentRoute?.(header?.config?.provider ?? '') === true)) {
          return Promise.resolve(null)
        }
        return original.compactPressure.call(this, target, header, signal, requireBelowThreshold)
      }
    }
    if (typeof original.compactRegion === 'function') {
      engine.compactRegion = function compactRegionOutsideBots(start, end, target, signal) {
        if (!ownedByBot(target)) return original.compactRegion.call(this, start, end, target, signal)
        if (localPart(target.session)) return Promise.resolve(null)
        if (original.summarize === undefined) return refuseCompaction()
        return condenseRange(target, () => original.compactRegion.call(this, start, end, target, signal), { forSwitch: true, range: { start, end } })
      }
    }
    if (original.summarize !== undefined) {
      engine.summarize = function summarizeForBots(input, agent, signal) {
        if (isBotTarget(agent)) return writeCheckpoint(input, agent, signal)
        return original.summarize.call(this, input, agent, signal)
      }
    }
    adoptedEngines.add(engine)
  }

  if (typeof ctx?.on === 'function') {
    const offCreated = ctx.on('agent/created', ({ agent }) => { adoptCompaction(agent) })
    if (typeof offCreated === 'function') disposers.push(offCreated)
  }

  // Serializes tool blocks into plain text before calling omnimuxBotLlmBridge.completeAuxiliary
  // because completeAuxiliary does not forward `tools` or `toolHistory`.
  function stripToolBlocks(messages) {
    const out = []
    const pushText = (role, text, source) => {
      const value = String(text ?? '').trim()
      if (value === '') return
      const prev = out.at(-1)
      if (prev !== undefined && prev.role === role && Array.isArray(prev.content) && prev.content.every(b => b?.type === 'text')) {
        prev.content = [{ type: 'text', text: `${textOf(prev.content)}\n${value}` }]
        return
      }
      out.push({ role, content: [{ type: 'text', text: value }], ...(source !== undefined ? { source } : {}) })
    }
    for (const message of messages ?? []) {
      if (message?.role === 'system') continue
      if (message?.role === 'tool') {
        const body = redactSecretsForLog(textOf(message.content)).trim()
        const label = `[tool result${message.toolCallId ? ` (${message.toolCallId})` : ''}${message.isError ? ', error' : ''}]`
        pushText('user', body === '' ? label : `${label}: ${clip(body, 2_000, 'truncated')}`)
        continue
      }
      const raw = Array.isArray(message?.content) ? message.content : [{ type: 'text', text: textOf(message?.content) }]
      const hasTool = raw.some(b => b?.type === 'tool-call' || b?.type === 'tool-result' || b?.type === 'reasoning')
      if (!hasTool) {
        pushText(message?.role === 'assistant' ? 'assistant' : 'user', textOf(raw), message?.source)
        continue
      }
      const pieces = []
      for (const block of raw) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') pieces.push(block.text)
        else if (block?.type === 'tool-call') {
          const name = typeof block.name === 'string' ? block.name : 'tool'
          const arg = summarizeToolArg(block.arguments ?? block.input)
          pieces.push(arg === '' ? `[tool call: ${name}]` : `[tool call: ${name}(${arg})]`)
        } else if (block?.type === 'tool-result') {
          const body = redactSecretsForLog(typeof block.content === 'string' ? block.content : textOf(block.content)).trim()
          const label = `[tool result${block.toolCallId ? ` (${block.toolCallId})` : ''}${block.isError ? ', error' : ''}]`
          pieces.push(body === '' ? label : `${label}: ${clip(body, 2_000, 'truncated')}`)
        }
      }
      pushText(message?.role === 'assistant' ? 'assistant' : 'user', pieces.join('\n'), message?.source)
    }
    return out
  }

  function compactSwitchTranscript(messages, prompt) {
    const body = (messages ?? []).filter(m => m?.role !== 'system').slice(-24)
    const lines = []
    let chars = 0
    for (const message of [...body].reverse()) {
      const text = textOf(message?.content).replace(/\s+/g, ' ').trim()
      if (text === '') continue
      const label = message.role === 'assistant' ? 'Assistant' : message.role === 'tool' ? 'Tool' : 'User'
      const piece = `${label}: ${text.slice(0, 1_500)}`
      if (lines.length > 0 && chars + piece.length > 24_000) break
      lines.push(piece)
      chars += piece.length
    }
    const transcript = lines.reverse().join('\n')
    return [{ role: 'user', content: [{ type: 'text', text: `${transcript ? `Recent conversation excerpt (oldest first):\n${transcript}\n\n` : ''}${prompt}` }] }]
  }

  async function notePlan(route) {
    const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
    const info = await bridge?.resolveModelInfo?.(route.provider, route.model).catch(() => undefined)
    const efforts = info?.reasoning?.efforts ?? []
    const effort = efforts.some(e => e.id === 'off') ? 'off' : efforts.at(0)?.id
    const limit = info?.defaultMaxTokens ?? NOTE_RETRY_MAX_TOKENS
    const window = info?.context?.contextWindow
    return { effort, limit, window }
  }

  const isSizeError = error => isContextWindowExceededError(error) || TOO_LARGE.test(String(error?.message ?? ''))

  async function callBridgeAuxiliary(route, { system, messages, maxTokens, effort, sessionId, purpose, signal }) {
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
    const finishKind = res?.finish?.kind ?? 'stop'
    const text = String(res?.text ?? '').trim()
    return {
      text,
      rawOutput: Array.isArray(res?.blocks) ? res.blocks : [{ type: 'text', text }],
      finish: finishKind,
      usage: res?.usage,
    }
  }

  async function summaryThrough(session, route, { head, tail, prompt, maxTokens, signal }) {
    const forSwitch = switchRanges.has(session.id)
    const routes = [{ ...route, sameRoute: true }]
    if (forSwitch) {
      const bot = rt.selfOf?.(session.id) === undefined ? undefined : rt.botOf?.(rt.selfOf(session.id))
      const ref = bot === undefined ? undefined : await Promise.resolve(rt.desiredModel?.(bot)).catch(() => undefined)
      const wanted = splitRef(ref)
      if (wanted !== undefined && routes.every(one => one.provider !== wanted.provider || one.model !== wanted.model)) {
        routes.push({ ...wanted, sameRoute: false })
      }
    }

    const callOnce = async (one, { routeMaxTokens, shorter = false, trimmed = false } = {}) => {
      const plan = await notePlan(one)
      const retryPrompt = shorter ? `${prompt}\n\n${CHECKPOINT_RETRY_SHORTER}` : prompt
      const effectivePrompt = `${retryPrompt}\n\nOutput only the summary as plain text, without calling any tools.`
      const stripped = trimmed ? [] : stripToolBlocks([...head, ...tail])
      const messages = trimmed
        ? compactSwitchTranscript([...head, ...tail], effectivePrompt)
        : [...stripped, { role: 'user', content: [{ type: 'text', text: effectivePrompt }] }]
      const windowCap = Number.isInteger(plan.window) && plan.window > 0 ? Math.max(512, Math.floor(plan.window * 0.25)) : NOTE_RETRY_MAX_TOKENS
      const callMaxTokens = shorter ? Math.min(NOTE_RETRY_MAX_TOKENS, plan.limit, windowCap) : (routeMaxTokens ?? plan.limit)
      const res = await callBridgeAuxiliary(one, {
        system: 'You are writing a concise internal checkpoint summary for this conversation.',
        messages,
        maxTokens: callMaxTokens,
        effort: shorter ? plan.effort : undefined,
        sessionId: session.id,
        purpose: 'compaction',
        signal,
      })
      return { summary: res.text, rawOutput: res.rawOutput, finish: res.finish, usage: res.usage }
    }

    let last
    for (let index = 0; index < routes.length; index += 1) {
      const one = routes[index]
      const routeMaxTokens = index === 0 ? maxTokens : undefined
      let bestTruncated
      const rememberTruncated = (candidate) => {
        if (candidate?.finish !== 'max-tokens' || candidate.summary.length < CHECKPOINT_PARTIAL_MIN) return
        if (bestTruncated === undefined || candidate.summary.length > bestTruncated.summary.length) bestTruncated = candidate
      }
      try {
        let res = await callOnce(one, { routeMaxTokens })
        if (res.finish === 'max-tokens' || res.summary === '') {
          rememberTruncated(res)
          res = await callOnce(one, { routeMaxTokens, shorter: true })
          rememberTruncated(res)
        }
        if (res.finish !== 'max-tokens' && res.summary !== '') {
          return { summary: res.summary, rawOutput: res.rawOutput, provider: one.provider, model: one.model, usage: res.usage }
        }
        if (bestTruncated !== undefined) {
          return { summary: bestTruncated.summary, rawOutput: bestTruncated.rawOutput, provider: one.provider, model: one.model, usage: bestTruncated.usage }
        }
        throw new Error(res.finish === 'max-tokens' ? 'the checkpoint was cut off at the output limit' : 'the checkpoint was empty')
      } catch (error) {
        let failure = error
        if (!signal?.aborted && isSizeError(failure)) {
          try {
            const res = await callOnce(one, { routeMaxTokens, shorter: true, trimmed: true })
            rememberTruncated(res)
            if (res.finish !== 'max-tokens' && res.summary !== '') {
              return { summary: res.summary, rawOutput: res.rawOutput, provider: one.provider, model: one.model, usage: res.usage }
            }
          } catch (trimmedError) {
            failure = trimmedError
          }
        }
        if (!signal?.aborted && bestTruncated !== undefined) {
          return { summary: bestTruncated.summary, rawOutput: bestTruncated.rawOutput, provider: one.provider, model: one.model, usage: bestTruncated.usage }
        }
        if (!forSwitch || signal?.aborted) throw failure
        last = failure
      }
    }
    rt.warn('omnimux-bots: checkpoint for %s carries no summary; switch continues without one: %s', session.id, last?.message ?? last)
    return undefined
  }

  async function contextLines(session) {
    const route = session?.requestHeader?.()?.config
    if (!route?.provider || !route?.model) return undefined
    return contextRuntime.linesForSession(session, {
      route,
      checkRatio: config.checkRatio,
      checkTokens: config.checkTokens,
    })
  }

  async function checkpointContext(sessionId, { budget, group, number, includeRecent = false, tailText = '' }) {
    let keptAny = false
    const read = { continue: () => !keptAny }
    const packed = await buildCheckpointPack({
      lines: partLines(sessionId, AbortSignal.timeout(HANDOFF_READ_MS), { group, pages: HISTORY_SCAN_PAGES, read }),
      budget,
      recentLineMax: RECENT_LINE_MAX,
      toolMaxTokens: TOOL_TRAIL_TOKENS,
      group,
      number,
      includeRecent,
      tailText,
      clock,
      clip,
      estimateTokens,
      read,
      onKept: () => { keptAny = true },
    })
    const tools = includeRecent ? await recentToolActivity(sessionId, { maxTokens: packed.toolBudget }) : []
    return { recent: packed.recent, tools, kept: packed.kept, more: packed.more }
  }

  async function writeCheckpoint(input, agent, signal) {
    const session = agent.session
    const route = session?.requestHeader?.()?.config
    if (!route?.provider || !route?.model) throw new Error('the Session has not called a model yet')
    const maxTokens = route.maxTokens
    const head = input.messages ?? []
    const forSwitch = switchRanges.has(session.id)
    const range = switchRanges.get(session.id)
    const nodes = range === undefined ? undefined : measureOf(session)?.nodes
    const start = nodes?.findIndex(node => node.seq === range.start) ?? -1
    const end = nodes?.findIndex(node => node.seq === range.end) ?? -1
    const rangeTokens = start >= 0 && end >= start
      ? nodes.slice(start, end + 1).reduce((total, node) => total + node.tokens, 0)
      : undefined
    const tail = checkpointTail(head, session.deriveMessages?.() ?? [])
    const prompt = tail.length === 0 ? CHECKPOINT_PROMPT : `${CHECKPOINT_PROMPT}\n\n${checkpointTailNote(tail)}`
    const written = await summaryThrough(session, route, { input, head, tail, prompt, maxTokens, signal })
    const place = placeOf(session.id)
    const lines = await contextLines(session).catch(() => undefined)
    const number = place === undefined ? 1
      : place.roomId === undefined ? partsOfThread(place.botId, session.id).length
        : partsOf(undefined, place.roomId).length
    const tailText = tail.length === 1 && tail[0]?.role === 'assistant' ? textOf(tail[0].content).trim() : ''
    const { recent, tools, kept, more } = await checkpointContext(session.id, {
      budget: Math.min(RECENT_TOKENS, Math.floor((lines?.check ?? 4 * RECENT_TOKENS) / 4)),
      group: place?.roomId !== undefined,
      number,
      includeRecent: !forSwitch && tail.length <= 1,
      tailText,
    })
    const checkpoint = (summaryVal, keptVal, moreVal, recentVal = [], toolsVal = []) =>
      checkpointText({ number: checkpointCount(head) + 1, summary: summaryVal, kept: keptVal, more: moreVal, recent: recentVal, tools: toolsVal })
    let summary = written?.summary ?? NO_SUMMARY
    let shownMore = more
    let text = checkpoint(summary, kept, shownMore, recent, tools)
    const meter = ctx.get?.('tokenMeter')
    if (typeof meter?.estimateMessage === 'function') {
      const replacedTokens = rangeTokens ?? head.filter(message => message.role !== 'system')
        .reduce((total, message) => total + meter.estimateMessage(message), 0)
      const budget = Math.floor(replacedTokens * 0.95) - 112
      const cost = value => meter.estimateMessage(createUserMessage({ content: [{ type: 'text', text: value }] }))
      while (kept.length > 0 && cost(text) > budget) {
        kept.shift()
        shownMore = true
        text = checkpoint(summary, kept, shownMore, recent, tools)
      }
      while (tools.length > 0 && cost(text) > budget) {
        tools.shift()
        text = checkpoint(summary, kept, shownMore, recent, tools)
      }
      while (recent.length > 0 && cost(text) > budget) {
        recent.shift()
        shownMore = true
        text = checkpoint(summary, kept, shownMore, recent, tools)
      }
      if (forSwitch) {
        while (summary.length > 0 && cost(text) > budget) {
          summary = summary.slice(0, Math.floor(summary.length * 0.75)).trimEnd()
          text = checkpoint(summary, [], true)
        }
        if (cost(text) > budget) {
          const minimal = 'Earlier context: omnimux_bot_read_own_chat.'
          const marked = `[Checkpoint ${checkpointCount(head) + 1}] ${minimal}`
          text = cost(marked) <= budget ? marked : minimal
        }
      }
    }
    return {
      summary: [{ type: 'text', text }],
      rawOutput: written?.rawOutput ?? [{ type: 'text', text: NO_SUMMARY }],
      llmStreamCall: written !== undefined,
      provider: written?.provider ?? route.provider,
      model: written?.model ?? route.model,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(written?.usage === undefined ? {} : { usage: written.usage }),
    }
  }

  async function askSteward(agent, { midTurn = false } = {}) {
    const session = agent.session
    const local = localPart(session)
    const own = session?.requestHeader?.()?.config
    if (!own?.provider || !own?.model) return undefined
    const group = placeOf(agent.id)?.roomId !== undefined
    const lines = []
    for await (const line of partLines(agent.id, AbortSignal.timeout(HANDOFF_READ_MS), { group, pages: HISTORY_SCAN_PAGES })) {
      lines.push({ who: line.who, text: line.who === 'you' || line.who === 'user' ? line.text.replace(/^(?:You|User): /, '') : line.text })
      if (lines.length >= STEWARD_LINES) break
    }
    const checkpoints = local ? (rt.localAgentContext?.(agent.id)?.compactions ?? 0) : checkpointCount(session.deriveMessages?.() ?? [])
    const request = stewardRequest({ lines, midTurn, checkpoints, group })
    if (local && typeof rt.localAgentAsk === 'function') {
      return parseDecision(await rt.localAgentAsk(agent.id, { system: STEWARD_SYSTEM, prompt: request, signal: AbortSignal.timeout(STEWARD_TIMEOUT_MS) }))
    }
    const { effort, limit } = await notePlan(own)
    const messages = rt.tagUsage
      ? rt.tagUsage([{ role: 'user', content: [{ type: 'text', text: request }] }], { sessionId: agent.id, kind: 'compaction' })
      : [{ role: 'user', content: [{ type: 'text', text: request }] }]
    const res = await callBridgeAuxiliary(own, {
      system: STEWARD_SYSTEM,
      messages,
      maxTokens: Math.min(STEWARD_MAX_TOKENS, limit),
      effort,
      sessionId: session.id,
      purpose: 'compaction',
      signal: AbortSignal.timeout(STEWARD_TIMEOUT_MS),
    })
    return parseDecision(res.text)
  }

  function activeWorkSignals(agent) {
    const id = agent.id
    const reasons = []
    let hasLiveActivity = false
    if ((rt.runningJobs?.(id)?.length ?? 0) > 0) {
      reasons.push('running-jobs')
      hasLiveActivity = true
    }
    if (rt.hasSubagents?.(id) === true) {
      reasons.push('running-subagents')
      hasLiveActivity = true
    }
    if (rt.state.questions?.[id] !== undefined) reasons.push('pending-question')
    if (rt.state.views?.[id] !== undefined) reasons.push('pending-view')
    const place = placeOf(id)
    const room = place?.roomId === undefined ? undefined : rt.roomOf?.(place.roomId)
    if (room?.goal?.status === 'active' || room?.goal?.status === 'drafting') reasons.push('active-goal')
    return { reasons, hasLiveActivity }
  }

  async function decide(agent, { midTurn = false } = {}) {
    const canCondense = localPart(agent.session) || engineOf(agent) !== undefined
    if (!canCondense) return 'switch'
    const signals = activeWorkSignals(agent)
    if (signals.reasons.length > 0) {
      ctx.logger?.info?.('omnimux-bots: steward short-circuited to compact for %s (%s)', agent.id, signals.reasons.join(', '))
      return 'compact'
    }
    const fallback = midTurn ? 'compact' : 'switch'
    try {
      const action = await askSteward(agent, { midTurn })
      if (action !== undefined) return action
      rt.warn('omnimux-bots: context steward gave no usable answer for %s; defaulting to %s', agent.id, fallback)
    } catch (error) {
      rt.warn('omnimux-bots: context steward failed for %s; defaulting to %s: %s', agent.id, fallback, error)
    }
    return fallback
  }

  const isAgentIdle = agent => agent?.status === 'idle'
  const prunerOf = agent => ctx.get?.('agentPresets')?.serviceFor?.(agent, 'toolResultPruner') ?? ctx.get?.('toolResultPruner')

  const turnIsOpen = (session) => {
    if (session === undefined) return false
    const agents = ctx.get?.('agents')
    if (typeof agents?.turnBoundaryOf !== 'function') return false
    try {
      const boundary = agents.turnBoundaryOf(session)
      return boundary?.openTurnStartSeq !== null && boundary?.openTurnStartSeq !== undefined
    } catch {
      return false
    }
  }

  function protectedPruneCutoff(session) {
    if (typeof session?.eventAt === 'function' && Number.isInteger(session.seq) && session.seq > 0) {
      for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
        if (session.eventAt(seq)?.type === 'turn/start') return seq
      }
    }
    const nodes = session?.surface?.nodes
    if (!Array.isArray(nodes) || typeof session?.eventAt !== 'function') return undefined
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      const seq = nodes[index]
      const event = session.eventAt(seq)
      if (event?.type === 'user/message' && isWakingSource(event.data?.source)) return seq
    }
    return undefined
  }

  function estimatePrunableSavings(session, pruner, { beforeSeq } = {}) {
    if (typeof pruner?.pruneContent !== 'function' || typeof session?.eventAt !== 'function') return undefined
    const nodes = session?.surface?.nodes
    if (!Array.isArray(nodes)) return undefined
    const meter = ctx.get?.('tokenMeter')
    let count = 0
    let saved = 0
    for (const seq of nodes) {
      if (beforeSeq !== undefined && seq >= beforeSeq) continue
      const event = session.eventAt(seq)
      if (event?.type !== 'tool/result') continue
      const original = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(event) : event.data?.message
      if (!Array.isArray(original?.content)) continue
      const pruned = pruner.pruneContent(original.content)
      if (pruned === null) continue
      count += 1
      const before = meter?.estimateMessage?.(original) ?? estimateTokens(textOf(original.content))
      const after = meter?.estimateMessage?.({ ...original, content: pruned }) ?? estimateTokens(textOf(pruned))
      saved += Math.max(0, before - after)
    }
    return { count, saved }
  }

  function pruneOlderToolResults(session, pruner, beforeSeq) {
    const nodes = [...(session?.surface?.nodes ?? [])]
    const meter = ctx.get?.('tokenMeter')
    const pruned = []
    let charsRemoved = 0
    for (const seq of nodes) {
      if (seq >= beforeSeq) continue
      const event = session.eventAt(seq)
      if (event?.type !== 'tool/result') continue
      const original = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(event) : event.data?.message
      if (!Array.isArray(original?.content)) continue
      const content = pruner.pruneContent(original.content)
      if (content === null) continue
      const charsBefore = typeof pruner.measureContent === 'function' ? pruner.measureContent(original.content) : textOf(original.content).length
      const charsAfter = typeof pruner.measureContent === 'function' ? pruner.measureContent(content) : textOf(content).length
      const message = Object.freeze({ ...original, content: Object.freeze(content.map(block => Object.freeze({ ...block }))) })
      session.append('compaction/prune', {
        shadowedRange: { start: seq, end: seq },
        shadowedSeqs: [seq],
        shadowedTokenCount: meter?.estimateMessage?.(original) ?? estimateTokens(textOf(original.content)),
      })
      const replacement = session.append('tool/result', { ...event.data, message }, {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
        sourceEventSeqs: [seq],
      })
      pruned.push({ originalSeq: seq, replacementSeq: replacement.seq, charsBefore, charsAfter })
      charsRemoved += Math.max(0, charsBefore - charsAfter)
    }
    return { pruned, charsRemoved }
  }

  async function pruneToolResults(agent, { inTurn = false, target } = {}) {
    if (localPart(agent.session)) return { pruned: 0 }
    if (!inTurn && !isAgentIdle(agent)) return { busy: true, pruned: 0 }
    const pruner = prunerOf(agent)
    if (typeof pruner?.pruneSession !== 'function') return { pruned: 0 }
    const run = async () => {
      if (!inTurn && !turnIsOpen(agent.session)) return { pruned: 0, deferred: true }
      const before = tokensOf(agent.session)
      let count = 0
      if (inTurn && typeof pruner.pruneContent === 'function' && typeof agent.session?.append === 'function') {
        const cutoff = protectedPruneCutoff(agent.session)
        if (cutoff !== undefined) {
          const allDry = estimatePrunableSavings(agent.session, pruner)
          const olderDry = estimatePrunableSavings(agent.session, pruner, { beforeSeq: cutoff })
          if (allDry !== undefined && olderDry !== undefined && allDry.count > olderDry.count && olderDry.count > 0) {
            const olderOutcome = pruneOlderToolResults(agent.session, pruner, cutoff)
            count += olderOutcome.pruned.length
            if (count > 0) {
              await ctx.sessions?.flush?.(agent.session)
              const afterOlder = tokensOf(agent.session)
              if (target === undefined || (afterOlder !== undefined && afterOlder < target)) {
                return { pruned: count, before, after: afterOlder }
              }
            }
          }
        }
      }
      const outcome = pruner.pruneSession(agent.session)
      count += outcome?.pruned?.length ?? 0
      if (count === 0) return { pruned: 0, before, after: before }
      await ctx.sessions?.flush?.(agent.session)
      const after = tokensOf(agent.session)
      return { pruned: count, before, after }
    }
    try {
      if (inTurn || typeof agent.runMaintenance !== 'function') return await run()
      return await agent.runMaintenance(signal => (signal?.aborted ? { busy: true, pruned: 0 } : run()))
    } catch (error) {
      if (!inTurn && (error?.code === 'busy' || error?.code === 'cancelled')) return { busy: true, pruned: 0 }
      rt.warn('omnimux-bots: pruning tool results for %s failed: %s', agent.id, error)
      return { pruned: 0 }
    }
  }

  async function condense(agent, lines, { inTurn = false, signal, outcome } = {}) {
    if (localPart(agent.session) && typeof rt.localAgentCompact === 'function') {
      const before = sizeOf(agent.session)
      const epochBefore = contextRuntime.epochOf(agent.id)
      try {
        const result = typeof agent.runMaintenance === 'function'
          ? await agent.runMaintenance(held => rt.localAgentCompact(agent.id, AbortSignal.any([held, signal ?? AbortSignal.timeout(NOTE_TIMEOUT_MS)])))
          : await rt.localAgentCompact(agent.id, signal ?? AbortSignal.timeout(NOTE_TIMEOUT_MS))
        if (result === 'unsupported') {
          contextRuntime.setPartBase(agent.id, before ?? 0)
          return undefined
        }
      } catch (error) {
        if (['LOCAL_AGENT_BUSY', 'busy', 'cancelled'].includes(error?.code)) return undefined
        return false
      } finally {
        contextRuntime.setCliCompactions(agent.id, rt.localAgentContext?.(agent.id)?.compactions ?? 0)
      }
      if (contextRuntime.epochOf(agent.id) === epochBefore) contextRuntime.bumpEpoch(agent.id, 'cli-compact')
      rt.renewMemory?.(agent.id)
      const after = sizeOf(agent.session)
      contextRuntime.setPartBase(agent.id, after ?? 0)
      if (after === undefined) condensedUnmeasured.add(agent.id)
      return after === undefined || after < lines.check
    }
    const engine = engineOf(agent)
    if (!engine) return false
    const before = tokensOf(agent.session)
    const sessionId = agent.session.id
    const target = inTurn ? lines.hard : lines.check
    condensing.add(sessionId)
    try {
      let result = null
      if (inTurn) {
        const retainTokens = Math.min(Math.floor(lines.usable * 0.16), Math.floor(lines.check * 0.35))
        const range = typeof engine.compactRegion === 'function'
          ? selectRetainedRange(agent.session, measureOf(agent.session), retainTokens)
          : null
        if (range !== null) {
          let fellBack = false
          try {
            result = await engine.compactRegion(range.start, range.end, agent, signal)
          } catch (regionError) {
            if (signal?.aborted) throw regionError
            fellBack = true
            result = await engine.compactIfNeeded(agent, 'context-overflow', signal)
          }
          const afterRetained = tokensOf(agent.session)
          if (!fellBack && result !== null && afterRetained !== undefined && afterRetained >= target) {
            await pruneToolResults(agent, { inTurn: true })
            const afterPrune = tokensOf(agent.session)
            if (afterPrune === undefined || afterPrune >= target) {
              result = await engine.compactIfNeeded(agent, 'context-overflow', signal).catch(() => result) ?? result
            }
          }
        } else {
          result = await engine.compactIfNeeded(agent, 'context-overflow', signal)
        }
      } else {
        result = await engine.compactNow(agent, AbortSignal.timeout(NOTE_TIMEOUT_MS))
      }
      if (result === null) return false
    } catch (error) {
      if (!inTurn && (error?.code === 'busy' || error?.code === 'cancelled')) return undefined
      if (outcome !== undefined && isSizeError(error)) outcome.overflow = true
      rt.warn('omnimux-bots: condensing %s failed: %s', agent.id, error)
      return false
    } finally {
      condensing.delete(sessionId)
    }
    contextRuntime.bumpEpoch(sessionId, 'dsh-checkpoint')
    rt.renewMemory?.(sessionId)
    const after = tokensOf(agent.session) ?? before
    contextRuntime.setPartBase(agent.id, after)
    if (inTurn && after < target && after >= lines.check) midTurnCondensed.add(agent.id)
    else midTurnCondensed.delete(agent.id)
    return after < target
  }

  async function noteThrough(session, messages, route, base, signal) {
    const { effort, limit, window } = await notePlan(route)
    let withoutTools = false
    let lowerEffort = false
    let compactInput = false
    let retry
    for (let attempt = 1; attempt <= NOTE_ATTEMPTS; attempt += 1) {
      const prompt = retry ?? base
      const stripped = stripToolBlocks(messages)
      const effectivePrompt = `${prompt}\n\nOutput the handoff note as plain Markdown text only, without calling any tools.`
      const res = await callBridgeAuxiliary(route, {
        system: 'You are writing a concise internal handoff note for this conversation.',
        messages: [...stripped, { role: 'user', content: [{ type: 'text', text: effectivePrompt }] }],
        maxTokens: compactInput && Number.isInteger(window) && window > 0 ? Math.min(NOTE_RETRY_MAX_TOKENS, limit, Math.floor(window * 0.25)) : limit,
        effort: lowerEffort ? effort : undefined,
        sessionId: session.id,
        purpose: 'compaction',
        signal,
      })
      const note = normalizeNoteHeadings(res.text)
      const missing = missingSections(note)
      if (res.finish === 'max-tokens') {
        compactInput = true
        withoutTools = true
        lowerEffort = true
        retry = NOTE_RETRY_SHORTER
        if (isUsablePartialNote(note, missing) && attempt === NOTE_ATTEMPTS) return { note, attempts: attempt }
      } else if (note !== '' && missing.length === 0) {
        return { note, attempts: attempt }
      } else if (isUsablePartialNote(note, missing) && attempt === NOTE_ATTEMPTS) {
        return { note, attempts: attempt }
      } else {
        retry = missing.length > 0 ? `Include these required sections: ${missing.join(', ')}.` : NOTE_RETRY_SHORTER
      }
    }
    return { problem: 'note incomplete or empty' }
  }

  async function writeNote(agent, signal, { folder = false } = {}) {
    const session = agent.session
    const route = session?.requestHeader?.()?.config
    if (!route?.provider || !route?.model) throw new Error('the Session has not called a model yet')
    const base = folder ? FOLDER_PROMPT : HANDOFF_PROMPT
    if (localPart(session) && typeof rt.localAgentNote === 'function') {
      const text = String(await rt.localAgentNote(agent.id, base, signal) ?? '').trim()
      const note = normalizeNoteHeadings(text)
      if (note !== '' && missingSections(note).length === 0) return { note, attempts: 1 }
      throw new Error('local agent note incomplete')
    }
    const messages = session.deriveMessages?.() ?? []
    const written = await noteThrough(session, messages, route, base, signal)
    if (written.note !== undefined) return { note: written.note, attempts: written.attempts }
    throw new Error(`no usable note in ${NOTE_ATTEMPTS} attempts on ${route.provider}/${route.model}: ${written.problem}`)
  }

  function restore(agent, messages) {
    if (!Array.isArray(messages) || messages.length === 0) return
    if (typeof agent.inbox?.prepend === 'function') {
      agent.inbox.prepend(messages)
    } else if (typeof agent.send === 'function') {
      for (const m of messages) agent.send(m, 'next-turn', false)
    }
  }

  function movePendingCards(fromId, freshId) {
    const st = rt.state
    if (st.questions?.[fromId] !== undefined) {
      const pending = st.questions[fromId]
      st.questions[freshId] = pending.callId && !pending.callSessionId ? { ...pending, callSessionId: fromId } : pending
      delete st.questions[fromId]
    }
    if (st.views?.[fromId] !== undefined) {
      const pending = st.views[fromId]
      st.views[freshId] = pending.callId && !pending.callSessionId ? { ...pending, callSessionId: fromId } : pending
      delete st.views[fromId]
    }
  }

  async function forwardMessages(job, messages, targetId) {
    if (!Array.isArray(messages) || messages.length === 0) return
    for (const msg of messages) {
      const text = textOf(msg?.content ?? msg)
      if (!text) continue
      await deliverPrompt(ctx, {
        sessionId: targetId,
        requestId: `switch-fwd:${randomUUID()}`,
        text,
        mode: 'queue',
        source: msg?.source ?? { kind: SOURCE_KIND },
      })
    }
  }

  async function startSwitch(agent, options = {}) {
    if (readOnly() || switches.has(agent.id)) return false
    const place = placeOf(agent.id)
    if (place === undefined) return false
    const bot = place.botId !== undefined ? rt.botOf?.(place.botId) : undefined
    const room = place.roomId !== undefined ? rt.roomOf?.(place.roomId) : undefined
    if (bot === undefined && room === undefined) return false

    const job = {
      sessionId: agent.id,
      botId: bot?.id,
      roomId: room?.id,
      hard: options.hard === true,
      overflow: options.overflow === true,
      cutoff: options.cutoff === true,
      bare: options.bare === true,
      folder: options.folder === true,
      engine: options.engine === true,
      preset: options.preset === true,
      resume: options.resume === true,
      runtimeLost: options.runtimeLost === true,
      failed: options.failed,
      carry: [...(options.carry ?? [])],
      carriedIds: new Set(options.carriedIds ?? []),
      moved: false,
      kept: false,
    }

    const run = (async () => {
      const controller = new AbortController()
      const noteSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(NOTE_TIMEOUT_MS)])
      const session = agent.session
      const tokens = sizeOf(session)
      const lines = await contextLines(session).catch(() => undefined)
      const parts = bot === undefined ? partsOf(undefined, room.id) : room !== undefined ? partsOf(bot.id, room.id) : partsOfThread(bot.id, agent.id)
      const number = Math.max(parts.length, 1)
      const budget = Math.min(RECENT_TOKENS, Math.floor((lines?.check ?? 4 * RECENT_TOKENS) / 4))
      const previous = parts.slice(0, -1).findLast(part => part?.endedAt !== undefined && !Number.isInteger(part.throughSeq)) ?? parts.at(-2)
      const previousNote = segmentNoteOf(previous)
      const earlierNote = previousNote ? { note: previousNote, noteFrom: previous.noteFrom ?? previous.number } : {}

      let written
      let failure
      if (!job.preset && !job.engine && !job.overflow && !job.cutoff && !job.runtimeLost && job.failed === undefined && !job.bare && bot !== undefined) {
        try {
          written = await writeNote(agent, noteSignal, { folder: job.folder })
        } catch (err) {
          failure = err
        }
      }
      if (written === undefined && !job.hard && !job.engine && !job.runtimeLost && !job.bare && failure !== undefined) {
        const count = (noteFailures.get(agent.id)?.count ?? 0) + 1
        const wait = NOTE_COOLDOWN_MS[Math.min(count, NOTE_COOLDOWN_MS.length) - 1]
        noteFailures.set(agent.id, { count, until: Date.now() + wait })
        // Roll back parked messages when returning cleanly without switching.
        if (job.carry.length > 0) {
          restore(agent, job.carry.splice(0))
          if (job.resume && typeof ctx.sessions?.flush === 'function') {
            await deliverPrompt(ctx, {
              sessionId: agent.id,
              requestId: `pause-note:${randomUUID()}`,
              text: PAUSE_NOTE,
              mode: 'queue',
              source: { kind: SOURCE_KIND, role: 'pause-note' },
            }).catch(() => {})
          }
        }
        return false
      }

      const fallback = written !== undefined ? undefined
        : job.engine ? 'engine'
        : job.runtimeLost ? 'runtime-lost'
        : job.failed !== undefined ? 'failure'
        : job.overflow ? 'overflow'
        : job.cutoff ? 'cutoff'
        : job.preset ? 'preset'
        : job.bare ? 'manual'
        : 'failed'
      const noteBody = written !== undefined ? written.note : earlierNote.note
      const noteFrom = written !== undefined ? undefined : earlierNote.noteFrom
      const carried = job.bare
        ? { recent: [], earlier: [], tools: [], unlisted: 0, complete: true }
        : await handoffLines(agent.id, { budget, group: room !== undefined, number, activeTurn: job.resume })

      const dir = rt.workDirOf?.({ botId: bot?.id, roomId: room?.id })
      const freshId = await rt.createSession?.(
        room === undefined ? (bot?.name ?? 'Bot') : (bot === undefined ? room.name : `${bot.name} / ${room.name}`),
        { dir, bot },
      )
      if (!freshId) throw new Error('Unable to create replacement session')

      let persistedNote = false
      if (noteBody !== undefined) persistedNote = await writeSegmentNote(agent.id, noteBody)
      const segment = {
        sessionId: agent.id,
        endedAt: Date.now(),
        ...(tokens !== undefined ? { tokens } : {}),
        ...(fallback !== undefined ? { fallback } : {}),
        ...(noteFrom !== undefined ? { noteFrom } : {}),
        ...(persistedNote ? { hasNote: true } : noteBody !== undefined ? { note: noteBody } : {}),
      }

      if (bot === undefined) {
        ;(room.parts ??= []).push(segment)
        room.sessionId = freshId
      } else if (room !== undefined) {
        room.segments ??= {}
        ;(room.segments[bot.id] ??= []).push(segment)
        room.sessions[bot.id] = freshId
      } else {
        pushThreadPart(bot, agent.id, freshId, segment)
        const successor = successorOfMovedPart(bot, freshId)
        if (successor !== undefined) job.next = successor
      }

      if (bot !== undefined) movePendingCards(agent.id, freshId)
      rt.state.switching ??= {}
      rt.state.switching[agent.id] = {
        next: freshId,
        ...(bot ? { botId: bot.id } : {}),
        ...(room ? { roomId: room.id } : {}),
        handoffPending: true,
      }
      if (bot !== undefined && room === undefined) rt.chatOwners?.set(freshId, bot.id)
      await rt.save?.()
      job.moved = true

      const existingDb = typeof rt.existingCoordDb === 'function' ? rt.existingCoordDb() : rt.coordDb
      if (existingDb && !existingDb.readonly && !existingDb.isClosed?.() && bot !== undefined) {
        const fg = existingDb.getForegroundWork?.(bot.id)
        if (fg !== undefined && fg.sessionId === agent.id) existingDb.rebindSession?.(fg.workId, freshId)
      }
      await rt.moveSilentNotes?.(agent.id, freshId).catch(() => {})
      await rt.moveSchedules?.(agent.id, freshId).catch(() => {})

      const handoffText = handoffPackage({
        room,
        self: bot === undefined,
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
        preset: job.preset,
      })
      freshParts.set(freshId, estimateTokens(handoffText))
      await deliverPrompt(ctx, {
        sessionId: freshId,
        requestId: `handoff:${randomUUID()}`,
        text: handoffText,
        mode: 'queue',
        source: { kind: SOURCE_KIND, handoff: true, ...(job.resume ? { resume: true } : {}) },
      })
      await forwardMessages(job, [...job.carry.splice(0), ...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])], freshId)

      delete rt.state.switching[agent.id]
      await rt.save?.()
      await ctx.workspaceRegistry?.archiveSession?.(agent.id, { stopActivity: true }).catch(() => {})
      return true
    })()

    switches.set(agent.id, run)
    try {
      return await run
    } finally {
      if (switches.get(agent.id) === run) switches.delete(agent.id)
    }
  }

  async function heldBack() {
    if (readOnly()) return
    const pending = Object.entries(rt.state.switching ?? {})
    for (const [oldId, info] of pending) {
      if (!info?.next) {
        delete rt.state.switching[oldId]
        continue
      }
      await rt.moveSilentNotes?.(oldId, info.next).catch(() => {})
      await rt.moveSchedules?.(oldId, info.next).catch(() => {})
      await ctx.workspaceRegistry?.archiveSession?.(oldId, { stopActivity: true }).catch(() => {})
      delete rt.state.switching[oldId]
    }
    if (pending.length > 0) await rt.save?.()
  }

  async function checkContext(agent) {
    if (!agent || switches.has(agent.id) || freshParts.has(agent.id) || checking.has(agent.id) || readOnly()) return
    if (localPart(agent.session)) return
    const lines = await contextLines(agent.session).catch(() => undefined)
    const measured = measureOf(agent.session)
    const tokens = measured?.totalTokens
    if (lines === undefined || tokens === undefined || tokens < lines.check) {
      if (tokens !== undefined && lines !== undefined && tokens < lines.check) midTurnCondensed.delete(agent.id)
      return
    }
    checking.add(agent.id)
    try {
      if (!isAgentIdle(agent)) return
      const outcome = { overflow: false }
      if (await decide(agent, { midTurn: false }) === 'compact') {
        const condensed = await condense(agent, lines, { inTurn: false, outcome })
        if (condensed !== false) {
          roomRetry.delete(agent.id)
          return
        }
      }
      if (switches.has(agent.id) || !isAgentIdle(agent)) return
      const effectiveHard = (tokensOf(agent.session) ?? tokens) >= lines.hard || outcome.overflow
      if (!effectiveHard && activeWorkSignals(agent).hasLiveActivity) return
      await startSwitch(agent, { hard: effectiveHard, ...(outcome.overflow ? { overflow: true } : {}), idle: true })
    } finally {
      checking.delete(agent.id)
    }
  }

  const keepCurrent = ({ sessionId } = {}) => {
    if (!sessionId || readOnly()) return
    if (rt.isBotSession?.(sessionId) || rt.roomOwners?.has?.(sessionId)) {
      void ctx.workspaceRegistry?.unarchiveSession?.(sessionId).catch(error =>
        rt.warn('omnimux-bots: current session %s is archived and could not be unarchived: %s', sessionId, error),
      )
    }
  }

  if (typeof ctx?.on === 'function') {
    const offStop = ctx.on('workspace/session-stop', keepCurrent)
    if (typeof offStop === 'function') disposers.push(offStop)

    const offAct = ctx.on('workspace/session-activity', (request, next) => {
      keepCurrent(request)
      return next?.()
    })
    if (typeof offAct === 'function') disposers.push(offAct)

    const offStatus = ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && agent?.id && rt.isBotSession?.(agent.id)) {
        void checkContext(agent).catch(error => rt.warn('omnimux-bots: context check for %s failed: %s', agent.id, error))
      }
    })
    if (typeof offStatus === 'function') disposers.push(offStatus)

    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      const id = agent?.id
      if (id !== undefined && !rt.isBotSession?.(id) && rt.roomOf?.(id) === undefined) {
        forgetSessionParts(id)
      }
    })
    if (typeof offDisposed === 'function') disposers.push(offDisposed)
  }

  // Zero-LLM confirmation via Hub bridge (never touches `ctx.llm` or mutates frozen options).
  const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
  if (bridge && typeof bridge.registerZeroLlmInterceptor === 'function') {
    const offZero = bridge.registerZeroLlmInterceptor((options) => {
      if (!options || options.sessionId === undefined || options.purpose !== undefined) return false
      if (rt.isCacheAffinityRewritten?.(options) || rt.ownRequest?.(options)) return false
      const messages = options.messages ?? []
      const since = messages.findLastIndex(message => message.role === 'assistant' || message.role === 'tool') + 1
      const opened = messages.slice(since).filter(message => message.role === 'user' && isWakingSource(message.source))
      return opened.length > 0 && opened.every(message =>
        (message.source?.kind === SOURCE_KIND || message.source?.kind === 'ds-bot')
        && message.source.handoff === true
        && message.source.resume !== true,
      )
    }, HANDOFF_ACK)
    if (typeof offZero === 'function') disposers.push(offZero)
  }

  function forgetSessionParts(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    contextRuntime.forget(sessionId)
    rt.forgetCacheAffinity?.(sessionId)
    rt.forgetLocalAgentSession?.(sessionId)
    rt.forgetChatIndexSession?.(sessionId)
    condensedUnmeasured.delete(sessionId)
    cutOffs.delete(sessionId)
    rescued.delete(sessionId)
    freshParts.delete(sessionId)
    noteFailures.delete(sessionId)
    roomRetry.delete(sessionId)
    midTurnCondensed.delete(sessionId)
    folderRetry.delete(sessionId)
    engineRetry.delete(sessionId)
    clearTimeout(engineWakes.get(sessionId))
    engineWakes.delete(sessionId)
    autoSwitchChains.delete(sessionId)
  }

  function forgetBotParts(bot) {
    if (!bot) return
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
    for (const engine of adoptedEngines) {
      for (const [key, method] of Object.entries(engine[ORIGINAL_COMPACT] ?? {})) {
        delete engine[key]
        if (engine[key] !== method) engine[key] = method
      }
      delete engine[ORIGINAL_COMPACT]
    }
    adoptedEngines.clear()
  }

  function close() {
    restoreCompaction()
    for (const timer of engineWakes.values()) clearTimeout(timer)
    engineWakes.clear()
    for (const off of disposers.splice(0)) {
      try { off() } catch { /* ignore */ }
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
    heldBack,
    checkContext,
    forgetSessionParts,
    forgetBotParts,
    forgetGroupParts,
    sessionTokens: session => tokensOf(session),
    isSwitchingPart: id => switches.has(id),
    close,
  }
  Object.assign(rt, api)
  return api
}
