import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildHandoffPack, extractToolTrail } from '../vendor/context-pack.js'
import { threadOfPart } from '../vendor/threads.js'
import { HANDOFF_ACK, textOf } from './delivery.js'
import {
  SCAN_PAGES_LIMIT,
  TRAIL_TIMEOUT_MS,
  clipWithReason,
  estimateTokensSimple,
  historyEntry,
} from './parts-helpers.js'

export function createPartsStorage({
  rt,
  ctx,
  home,
  clock,
  contextRuntime,
  RECENT_LINE_CAP,
  LIST_TOKENS_CAP,
  LIST_LINE_CAP,
  TRAIL_CALLS_CAP,
  TRAIL_TOKENS_CAP,
}) {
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

async function* partLines(sessionId, signal, { group = false, pages, read, throughSeq, onSource } = {}) {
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
    // The next older input owns the buffered answers. Inspect it before any answer can leave the scan.
    if (ev.type === 'user/message' && ev.data?.source?.kind !== 'runtime-context') onSource?.(ev.data?.source)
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
  if (answerBuf.length > 0) onSource?.(undefined)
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

  return {
    readSegmentNote,
    writeSegmentNote,
    deleteSegmentNotes,
    measureSessionTokens,
    tokensOf,
    isLocalSession,
    workingSizeOf,
    locateSessionOwner,
    partsOf,
    partsOfThread,
    partLines,
    resolveRawNote,
    noteText,
    handoffPackage,
    recentToolActivity,
    handoffLines,
  }
}
