import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { REPLY_KIND, isReplacementToolResult } from '../vendor/context-pack.js'
import { BOTS_SOURCE_KIND, isNotFoundSessionError, readSessionEvidence, textOf } from './delivery.js'
import { redactSecretsForLog } from './secret-mask.js'

export const INDEX_VERSION = 5
export const TOOL_OUTPUT_RECALL_MAX = 16_000
export const AROUND_LINES = 6
export const SEARCH_TERMS_MAX = 6
export const ANY_TERM_HITS = 50
export const INDEX_TIMEOUT_MS = 120_000
export const SEAL_AFTER_MS = 60_000
export const OWN_CHAT_LINE_MAX = 400
export const ANCHOR_LINE_MAX = 8_000
export const OWN_CHAT_BRIEF = 10
export const OWN_CHAT_READ = 12
export const OWN_CHAT_SEARCH = 20
export const HISTORY_PAGE = 200
export const HISTORY_PAGES_MAX = 50
export const HISTORY_TIMEOUT_MS = 20_000
export const HISTORY_SCAN_PAGES = 10

const likeOf = term => `%${term.replace(/[\\%_]/g, char => `\\${char}`)}%`
const HAN_RUN = /\p{Script=Han}{4,}/u

export function createClock(timeZone) {
  let formatter
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      ...(timeZone ? { timeZone } : {}),
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  } catch {
    formatter = new Intl.DateTimeFormat('en-CA', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  }
  return (ms) => {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return '-- --:--'
    const parts = Object.fromEntries(formatter.formatToParts(ms).map(p => [p.type, p.value]))
    const hh = parts.hour === '24' ? '00' : (parts.hour ?? '00')
    return `${parts.month ?? '01'}-${parts.day ?? '01'} ${hh}:${parts.minute ?? '00'}`
  }
}

export function excerpt(text, term = '', max = OWN_CHAT_LINE_MAX) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  if (!term) return `${flat.slice(0, Math.max(0, max - 1))}…`
  const idx = flat.toLowerCase().indexOf(term.toLowerCase())
  if (idx === -1 || idx + term.length <= max) return `${flat.slice(0, Math.max(0, max - 1))}…`
  const half = Math.floor((max - term.length) / 2)
  const start = Math.max(0, idx - Math.max(0, half))
  const end = Math.min(flat.length, start + max - 2)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < flat.length ? '…' : ''
  return `${prefix}${flat.slice(start, end)}${suffix}`
}

function replyText(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return raw
    if (Array.isArray(parsed.answers)) {
      const parts = []
      for (const q of parsed.questions ?? []) {
        if (typeof q?.question === 'string') parts.push(q.question)
      }
      for (const a of parsed.answers) {
        if (Array.isArray(a?.selected)) parts.push(...a.selected)
        if (typeof a?.custom === 'string' && a.custom.trim() !== '') parts.push(a.custom)
      }
      if (parts.length > 0) return parts.join(' ')
    }
  } catch { /* plain text reply */ }
  return raw
}

export function historyEntry(event, group = false) {
  if (!event || typeof event !== 'object') return undefined
  if (event.type === 'assistant/message') {
    const text = textOf(event.data?.message?.content ?? event.data?.content)
    return text === '' ? undefined : { answer: true, text }
  }
  const source = event.data?.source
  if (event.type === 'user/message' && source?.kind === REPLY_KIND) {
    return { answer: false, who: 'user', text: replyText(textOf(event.data?.content ?? event.data?.message?.content)), keepAnswers: true }
  }
  if (event.type === 'user/message' && source?.kind === 'schedule') {
    const text = textOf(event.data?.content ?? event.data?.message?.content)
    return text === '' ? undefined : { answer: false, who: 'bot', text, keepAnswers: true }
  }
  if (event.type !== 'user/message') {
    if (event.type === 'message') {
      const role = event.role ?? 'assistant'
      const text = textOf(event.content ?? event.text)
      if (!text) return undefined
      return role === 'user'
        ? { answer: false, who: 'user', text, keepAnswers: true }
        : { answer: true, text }
    }
    return undefined
  }
  const kind = source?.kind
  if (kind !== undefined && kind !== 'user' && kind !== BOTS_SOURCE_KIND) return undefined
  const text = textOf(event.data?.content ?? event.data?.message?.content)
  const ours = kind === BOTS_SOURCE_KIND
  const skipped = (ours && (
    source.handoff === true
    || source.silent === true
    || ['kickoff', 'goal', 'task-handoff', 'note', 'cancelled', 'stopped'].includes(source.role)
  )) || (!group && text.startsWith('[Group chat'))
  return {
    answer: false,
    who: ours ? 'bot' : 'user',
    text: skipped ? '' : text,
    keepAnswers: !skipped || (ours && source.resume === true),
  }
}

export function cjkSubTerms(term) {
  if (!HAN_RUN.test(term)) return []
  const out = []
  const seen = new Set()
  const add = (piece) => {
    if (piece === '' || seen.has(piece) || out.length >= SEARCH_TERMS_MAX) return
    seen.add(piece)
    out.push(piece)
  }
  for (const match of term.matchAll(/\p{Script=Han}+|[^\p{Script=Han}]+/gu)) {
    const chunk = match[0]
    if (/^\p{Script=Han}+$/u.test(chunk)) {
      const chars = [...chunk]
      if (chars.length <= 3) add(chunk)
      else {
        for (let i = 0; i <= chars.length - 2; i += 1) add(chars[i] + chars[i + 1])
      }
    } else if ([...chunk].length >= 2) {
      add(chunk)
    }
  }
  return out
}

export function termQuery(terms, sessions, limit, hidden, bounds) {
  const long = terms.filter(term => [...term].length >= 3)
  const short = terms.filter(term => [...term].length < 3)
  const where = sessions.length === 1 ? ['session = ?'] : ['session IN (SELECT value FROM json_each(?))']
  const args = sessions.length === 1 ? [sessions[0]] : [JSON.stringify(sessions)]
  if (hidden !== undefined) {
    where.push('NOT (session = ? AND seq >= ?)')
    args.push(hidden.session, hidden.from)
  }
  if (Array.isArray(bounds)) {
    for (const bound of bounds) {
      if (typeof bound?.session !== 'string' || !Number.isInteger(bound?.throughSeq)) continue
      where.push('NOT (session = ? AND seq > ?)')
      args.push(bound.session, bound.throughSeq)
    }
  }
  if (long.length > 0) {
    where.unshift('lines MATCH ?')
    args.unshift(long.map(term => `"${term.replace(/"/g, '""')}"`).join(' '))
  }
  for (const term of short) {
    where.push("text LIKE ? ESCAPE '\\'")
    args.push(likeOf(term))
  }
  const table = long.length > 0 ? 'lines' : 'messages'
  return {
    sql: `SELECT text, session, seq, time, who FROM ${table} WHERE ${where.join(' AND ')} ORDER BY ${long.length > 0 ? 'rank' : 'time DESC'} LIMIT ${limit}`,
    args,
  }
}

export function createChatIndexService(ctx, {
  dshHome,
  getState,
  botOf,
  roomOf,
  isBotSession,
  isRetiring,
  partsOf: customPartsOf,
  partsOfThread: customPartsOfThread,
  partLines: customPartLines,
  clock: customClock,
  redactSecrets = redactSecretsForLog,
  forceUnavailable = false,
  timeZone,
  warn = () => {},
} = {}) {
  const botsDir = join(dshHome, 'omnimux', 'bots')
  const indexPath = join(botsDir, 'chat-index.sqlite')
  const clock = typeof customClock === 'function' ? customClock : createClock(timeZone)
  const redactText = text => (typeof redactSecrets === 'function' ? redactSecrets(String(text ?? '')) : String(text ?? ''))

  let chatIndex
  let indexOpening
  let disposed = false

  function defaultPartsOf(botId, roomId) {
    if (typeof customPartsOf === 'function') return customPartsOf(botId, roomId)
    const state = getState?.()
    if (roomId !== undefined) {
      const room = roomOf?.(roomId) ?? state?.rooms?.[roomId]
      if (!room) return []
      const earlier = room.segments?.[botId] ?? []
      const current = room.sessions?.[botId]
      const parts = earlier.map((seg, idx) => ({ ...seg, number: idx + 1, startedAt: earlier[idx - 1]?.endedAt ?? room.createdAt }))
      if (current) parts.push({ sessionId: current, number: parts.length + 1, startedAt: earlier.at(-1)?.endedAt ?? room.createdAt })
      return parts
    }
    const bot = botOf?.(botId) ?? state?.bots?.[botId]
    if (!bot) return []
    const earlier = bot.segments ?? []
    const parts = earlier.map((seg, idx) => ({ ...seg, number: idx + 1, startedAt: earlier[idx - 1]?.endedAt ?? bot.createdAt }))
    if (bot.sessionId) parts.push({ sessionId: bot.sessionId, number: parts.length + 1, startedAt: earlier.at(-1)?.endedAt ?? bot.createdAt })
    return parts
  }

  function defaultPartsOfThread(botId, sessionId) {
    if (typeof customPartsOfThread === 'function') return customPartsOfThread(botId, sessionId)
    const state = getState?.()
    const bot = botOf?.(botId) ?? state?.bots?.[botId]
    if (!bot) return []
    if (sessionId) {
      const task = (bot.tasks ?? []).find(t => t.sessionId === sessionId || (t.segments ?? []).some(s => s.sessionId === sessionId))
      if (task) {
        const bySession = new Map((bot.segments ?? []).filter(s => s?.sessionId).map(s => [s.sessionId, s]))
        const inherited = (Array.isArray(task.inheritedSegments) ? task.inheritedSegments : []).map((seg) => {
          if (!seg?.sessionId || !bySession.has(seg.sessionId)) return seg
          const base = bySession.get(seg.sessionId)
          if (Number.isInteger(seg.throughSeq)) {
            return { ...seg, ...(seg.endedAt === undefined && base.endedAt !== undefined ? { endedAt: base.endedAt } : {}), throughSeq: seg.throughSeq }
          }
          return { ...base, ...seg }
        })
        const seen = new Set(inherited.map(s => s?.sessionId).filter(Boolean))
        const ownSegs = (task.segments ?? []).filter(s => !seen.has(s?.sessionId))
        const all = [...inherited, ...ownSegs]
        const parts = all.map((seg, idx) => ({ ...seg, number: idx + 1, startedAt: all[idx - 1]?.endedAt ?? bot.createdAt }))
        if (task.sessionId) parts.push({ sessionId: task.sessionId, number: parts.length + 1, startedAt: task.startedAt ?? all.at(-1)?.endedAt ?? bot.createdAt })
        return parts
      }
    }
    return defaultPartsOf(botId)
  }

  const resolveParts = (botId, askingId, roomId) => {
    if (roomId !== undefined) return defaultPartsOf(botId, roomId)
    return askingId === undefined ? defaultPartsOf(botId) : defaultPartsOfThread(botId, askingId)
  }

  async function* eventsBackwards(sessionId, signal, maxPages = HISTORY_PAGES_MAX, read, maxSeq) {
    if (read !== undefined) Object.assign(read, { complete: false, capped: false })
    const liveSession = ctx?.agents?.get?.(sessionId)?.session ?? ctx?.sessions?.get?.(sessionId)
    const liveSeq = liveSession?.seq
    const liveThroughSeq = typeof liveSeq === 'number' && Number.isInteger(liveSeq) && liveSeq >= 0
      ? liveSeq - 1
      : undefined
    const boundThroughSeq = Number.isInteger(maxSeq)
      ? maxSeq
      : (Number.isInteger(read?.throughSeq) ? read.throughSeq : undefined)
    let throughSeq = liveThroughSeq !== undefined && boundThroughSeq !== undefined
      ? Math.min(liveThroughSeq, boundThroughSeq)
      : (boundThroughSeq ?? liveThroughSeq)
    if (throughSeq !== undefined && throughSeq < 0) {
      if (read !== undefined) read.complete = true
      return
    }

    if (typeof ctx?.sessionController?.page === 'function') {
      let beforeSeq
      let gotPage = false
      for (let pages = 0; ; pages += 1) {
        if (pages >= maxPages) {
          if (read !== undefined) read.capped = true
          if (!read?.continue?.()) return
        }
        let page
        try {
          page = await ctx.sessionController.page({
            sessionId,
            address: { kind: 'session', sessionId },
            ...(throughSeq === undefined ? {} : { throughSeq }),
            ...(beforeSeq === undefined ? {} : { beforeSeq }),
            limit: HISTORY_PAGE,
            maxMessages: HISTORY_PAGE,
          }, signal)
          gotPage = true
        } catch (error) {
          if (!gotPage && beforeSeq === undefined && isNotFoundSessionError(error)) {
            break
          }
          if (beforeSeq === undefined && isNotFoundSessionError(error)) {
            if (read !== undefined) read.complete = true
            return
          }
          throw error
        }
        const events = (page?.records ?? []).map(r => r?.event ?? r).filter(Boolean)
        if (throughSeq === undefined) {
          const pinned = Number.isInteger(page?.cursor) ? page.cursor : events.at(-1)?.seq
          if (pinned !== undefined) throughSeq = pinned
        }
        for (let index = events.length - 1; index >= 0; index -= 1) {
          const event = events[index]
          if (boundThroughSeq !== undefined && Number.isInteger(event?.seq) && event.seq > boundThroughSeq) continue
          yield event
        }
        if (!page?.hasMore) {
          if (read !== undefined) read.complete = true
          return
        }
        if (events.length === 0) return
        beforeSeq = events[0].seq
      }
      if (gotPage) return
    }

    const evidence = await readSessionEvidence(ctx, sessionId, signal)
    const events = evidence?.status === 'ok' && Array.isArray(evidence.events) ? evidence.events : []
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      const seq = Number.isInteger(event?.seq) ? event.seq : index
      if (boundThroughSeq !== undefined && seq > boundThroughSeq) continue
      yield Number.isInteger(event?.seq) ? event : { ...event, seq }
    }
    if (read !== undefined) read.complete = true
  }

  async function* defaultPartLines(sessionId, signal, { group = false, pages, read, throughSeq } = {}) {
    if (typeof customPartLines === 'function') {
      yield* customPartLines(sessionId, signal, { group, pages, read, throughSeq })
      return
    }
    const scan = read ?? {}
    const bound = Number.isInteger(throughSeq) ? throughSeq : undefined
    if (bound !== undefined && bound < 0) {
      scan.complete = true
      scan.capped = false
      return
    }
    let answers = []
    for await (const event of eventsBackwards(sessionId, signal, pages, scan, bound)) {
      if (bound !== undefined && Number.isInteger(event?.seq) && event.seq > bound) continue
      const entry = historyEntry(event, group)
      if (entry === undefined) continue
      if (entry.answer) {
        answers.push({ text: `You: ${entry.text}`, time: event.time ?? event.ts ?? 0, seq: event.seq, who: 'you' })
        continue
      }
      const kept = entry.keepAnswers ? answers : []
      answers = []
      yield* kept
      if (entry.text !== '') {
        yield {
          text: entry.who === 'user' ? `User: ${entry.text}` : entry.text,
          time: event.time ?? event.ts ?? 0,
          seq: event.seq,
          who: entry.who,
        }
      }
    }
    if (answers.length > 0 && scan.capped === true && scan.complete !== true) {
      yield* answers
    }
  }

  function createIndex(db) {
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      db.exec('PRAGMA journal_mode = WAL')
      if (db.prepare('PRAGMA user_version').get().user_version !== INDEX_VERSION) {
        db.exec(`
          DROP TABLE IF EXISTS lines;
          DROP TABLE IF EXISTS messages;
          DROP TABLE IF EXISTS tool_outputs;
          DROP TABLE IF EXISTS tool_marks;
          DROP TABLE IF EXISTS marks;
          CREATE TABLE messages (id INTEGER PRIMARY KEY, text, session, seq, time, who);
          CREATE INDEX messages_session_seq ON messages (session, seq);
          CREATE INDEX messages_session_time ON messages (session, time DESC);
          CREATE VIRTUAL TABLE lines USING fts5(text, session UNINDEXED, seq UNINDEXED, time UNINDEXED, who UNINDEXED, content = 'messages', content_rowid = 'id', tokenize = 'trigram');
          CREATE TABLE tool_outputs (session TEXT NOT NULL, seq INTEGER NOT NULL, call_id TEXT NOT NULL, time INTEGER NOT NULL, name TEXT NOT NULL, ok INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (session, seq));
          CREATE INDEX tool_outputs_call_lookup ON tool_outputs (call_id, session, seq DESC);
          CREATE TABLE tool_marks (session TEXT PRIMARY KEY, through INTEGER NOT NULL, sealed INTEGER NOT NULL);
          CREATE TABLE marks (session TEXT PRIMARY KEY, through INTEGER NOT NULL, keep INTEGER NOT NULL, sealed INTEGER NOT NULL, turn INTEGER NOT NULL);
          PRAGMA user_version = ${INDEX_VERSION};`)
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS messages_session_time ON messages (session, time DESC);
        CREATE TABLE IF NOT EXISTS tool_outputs (session TEXT NOT NULL, seq INTEGER NOT NULL, call_id TEXT NOT NULL, time INTEGER NOT NULL, name TEXT NOT NULL, ok INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (session, seq));
        CREATE INDEX IF NOT EXISTS tool_outputs_call_lookup ON tool_outputs (call_id, session, seq DESC);
        CREATE TABLE IF NOT EXISTS tool_marks (session TEXT PRIMARY KEY, through INTEGER NOT NULL, sealed INTEGER NOT NULL);`)
      const insertMessage = db.prepare('INSERT INTO messages (text, session, seq, time, who) VALUES (?, ?, ?, ?, ?)')
      const insertLine = db.prepare('INSERT INTO lines (rowid, text, session, seq, time, who) VALUES (?, ?, ?, ?, ?, ?)')
      const insertToolOutput = db.prepare('INSERT OR IGNORE INTO tool_outputs (call_id, session, seq, time, name, ok, text) VALUES (?, ?, ?, ?, ?, ?, ?)')
      return {
        db,
        mark: db.prepare('SELECT through, keep, sealed, turn FROM marks WHERE session = ?'),
        setMark: db.prepare('INSERT OR REPLACE INTO marks (session, through, keep, sealed, turn) VALUES (?, ?, ?, ?, ?)'),
        toolMark: db.prepare('SELECT through, sealed FROM tool_marks WHERE session = ?'),
        setToolMark: db.prepare('INSERT OR REPLACE INTO tool_marks (session, through, sealed) VALUES (?, ?, ?)'),
        insert: (...values) => {
          const { lastInsertRowid } = insertMessage.run(...values)
          insertLine.run(lastInsertRowid, ...values)
        },
        insertToolOutput: (...values) => insertToolOutput.run(...values),
        deleteToolOutputs: db.prepare('DELETE FROM tool_outputs WHERE session = ?'),
        deleteToolMarks: db.prepare('DELETE FROM tool_marks WHERE session = ?'),
        deleteMessages: db.prepare('DELETE FROM messages WHERE session = ?'),
        deleteMark: db.prepare('DELETE FROM marks WHERE session = ?'),
        before: db.prepare('SELECT text, session, seq, time, who FROM messages WHERE session = ? AND seq < ? ORDER BY seq DESC LIMIT ?'),
        from: db.prepare('SELECT text, session, seq, time, who FROM messages WHERE session = ? AND seq >= ? ORDER BY seq LIMIT ?'),
        between: db.prepare('SELECT text, session, seq, time, who FROM messages WHERE session = ? AND seq >= ? AND seq <= ? ORDER BY seq LIMIT ?'),
      }
    } catch (error) {
      db.close()
      throw error
    }
  }

  function openIndex() {
    if (disposed || forceUnavailable) return Promise.resolve(null)
    if (chatIndex !== undefined) return Promise.resolve(chatIndex)
    const opening = indexOpening ??= (async () => {
      let DatabaseSync
      try {
        ({ DatabaseSync } = await import('node:sqlite'))
        if (disposed) return null
        await mkdir(botsDir, { recursive: true })
        if (disposed) return null
      } catch (error) {
        warn('omnimux-bots: chat index unavailable, falling back to log scan', error)
        return null
      }
      const damaged = error => /malformed|not a database|corrupt|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(String(error?.message ?? error))
      for (const fresh of [false, true]) {
        if (disposed) return null
        try {
          if (fresh) {
            await Promise.all([indexPath, `${indexPath}-wal`, `${indexPath}-shm`].map(file => unlink(file).catch(() => {})))
            if (disposed) return null
          }
          return createIndex(new DatabaseSync(indexPath))
        } catch (error) {
          if (fresh || !damaged(error)) {
            warn('omnimux-bots: chat index failed to open, falling back to log scan', error)
            return null
          }
        }
      }
      return null
    })().then((index) => {
      if (disposed || indexOpening !== opening) {
        try { index?.db.close() } catch {}
        return null
      }
      return chatIndex = index
    })
    return opening
  }

  const catchingUp = new Map()
  function catchUp(index, part, { group = false } = {}) {
    if (disposed || index !== chatIndex) return Promise.resolve()
    const running = catchingUp.get(part.sessionId)
    if (running) return running
    const job = (async () => {
      if (disposed || index !== chatIndex) return
      const mark = index.mark.get(part.sessionId)
      if (mark?.sealed) return
      const through = mark?.through ?? -1
      const events = []
      for await (const event of eventsBackwards(part.sessionId, AbortSignal.timeout(INDEX_TIMEOUT_MS), Infinity)) {
        if (disposed || index !== chatIndex) return
        if (event.seq <= through) break
        events.push(event)
      }
      if (disposed || index !== chatIndex) return
      if (events.length > 0 && events.at(-1).seq !== through + 1) {
        throw new Error(`the history of ${part.sessionId} came back with a gap`)
      }
      events.reverse()
      if (disposed || index !== chatIndex) return
      let keep = mark ? mark.keep === 1 : false
      let turn = mark?.turn ?? -1
      const seal = part.endedAt !== undefined
        && !Number.isInteger(part.throughSeq)
        && isBotSession?.(part.sessionId) !== true
        && Date.now() - part.endedAt > SEAL_AFTER_MS
        && isRetiring?.(part.sessionId) !== true
      const toolMark = index.toolMark.get(part.sessionId)
      const advanceToolMark = (toolMark?.through ?? -1) === through
      const callNames = new Map()
      index.db.exec('BEGIN')
      try {
        let last = through
        for (const event of events) {
          last = event.seq
          if (event.type === 'turn/start') turn = event.seq
          if (event.type === 'tool/call' && typeof event.data?.callId === 'string' && typeof event.data?.name === 'string') {
            callNames.set(event.data.callId, event.data.name)
          } else if (event.type === 'tool/result' && !isReplacementToolResult(event)) {
            const msg = event.data?.message
            const callId = msg?.toolCallId ?? event.data?.callId
            if (typeof callId === 'string' && callId !== '') {
              const name = callNames.get(callId) ?? msg?.toolName ?? msg?.name ?? event.data?.name ?? 'tool'
              const ok = msg?.ok === false || msg?.isError === true || event.data?.error ? 0 : 1
              const body = redactText(textOf(msg?.content ?? event.data?.content))
              index.insertToolOutput(callId, part.sessionId, event.seq, event.time ?? event.ts ?? 0, String(name), ok, body)
            }
          }
          const entry = historyEntry(event, group)
          if (entry === undefined) continue
          if (entry.answer) {
            if (keep) index.insert(redactText(entry.text), part.sessionId, event.seq, event.time ?? event.ts ?? 0, 'you')
            continue
          }
          keep = entry.keepAnswers
          if (entry.text !== '') index.insert(redactText(entry.text), part.sessionId, event.seq, event.time ?? event.ts ?? 0, entry.who)
        }
        index.setMark.run(part.sessionId, last, keep ? 1 : 0, seal ? 1 : 0, turn)
        if (advanceToolMark) index.setToolMark.run(part.sessionId, last, seal ? 1 : 0)
        index.db.exec('COMMIT')
      } catch (error) {
        try { index.db.exec('ROLLBACK') } catch {}
        throw error
      }
    })().finally(() => catchingUp.delete(part.sessionId))
    catchingUp.set(part.sessionId, job)
    return job
  }

  const catchingUpTools = new Map()
  function catchUpToolOutputs(index, part) {
    if (disposed || index !== chatIndex) return Promise.resolve()
    const running = catchingUpTools.get(part.sessionId)
    if (running) return running
    const job = (async () => {
      if (disposed || index !== chatIndex) return
      const mark = index.toolMark.get(part.sessionId)
      if (mark?.sealed) return
      const through = mark?.through ?? -1
      const events = []
      for await (const event of eventsBackwards(part.sessionId, AbortSignal.timeout(INDEX_TIMEOUT_MS), Infinity)) {
        if (disposed || index !== chatIndex) return
        if (event.seq <= through) break
        events.push(event)
      }
      if (disposed || index !== chatIndex) return
      if (events.length > 0 && events.at(-1).seq !== through + 1) {
        throw new Error(`the history of ${part.sessionId} came back with a gap`)
      }
      events.reverse()
      if (disposed || index !== chatIndex) return
      const seal = part.endedAt !== undefined
        && !Number.isInteger(part.throughSeq)
        && isBotSession?.(part.sessionId) !== true
        && Date.now() - part.endedAt > SEAL_AFTER_MS
        && isRetiring?.(part.sessionId) !== true
      const callNames = new Map()
      index.db.exec('BEGIN')
      try {
        let last = through
        for (const event of events) {
          last = event.seq
          if (event.type === 'tool/call' && typeof event.data?.callId === 'string' && typeof event.data?.name === 'string') {
            callNames.set(event.data.callId, event.data.name)
          } else if (event.type === 'tool/result' && !isReplacementToolResult(event)) {
            const msg = event.data?.message
            const callId = msg?.toolCallId ?? event.data?.callId
            if (typeof callId === 'string' && callId !== '') {
              const name = callNames.get(callId) ?? msg?.toolName ?? msg?.name ?? event.data?.name ?? 'tool'
              const ok = msg?.ok === false || msg?.isError === true || event.data?.error ? 0 : 1
              const body = redactText(textOf(msg?.content ?? event.data?.content))
              index.insertToolOutput(callId, part.sessionId, event.seq, event.time ?? event.ts ?? 0, String(name), ok, body)
            }
          }
        }
        index.setToolMark.run(part.sessionId, last, seal ? 1 : 0)
        index.db.exec('COMMIT')
      } catch (error) {
        try { index.db.exec('ROLLBACK') } catch {}
        throw error
      }
    })().finally(() => catchingUpTools.delete(part.sessionId))
    catchingUpTools.set(part.sessionId, job)
    return job
  }

  const anchorOf = (parts, row) => {
    const part = parts.find(item => item.sessionId === row.session)
    return `${parts.length > 1 ? `part ${part?.number ?? '?'} ` : ''}#${row.seq}`
  }
  const rowLine = (parts, row, terms = [], max = OWN_CHAT_LINE_MAX) => {
    const lower = row.text.toLowerCase()
    const wanted = terms.find(term => lower.includes(term)) ?? ''
    const text = row.who === 'user' ? `User: ${row.text}` : row.who === 'you' ? `You: ${row.text}` : row.text
    return `[${anchorOf(parts, row)} | ${clock(row.time)}] ${excerpt(text, wanted, max)}`
  }

  async function indexedParts(botId, askingId, { roomId } = {}) {
    const index = await openIndex()
    if (index === null || disposed || index !== chatIndex) return { index: null }
    const parts = resolveParts(botId, askingId, roomId)
    const group = roomId !== undefined
    for (const part of parts) {
      if (disposed || index !== chatIndex) return { index: null }
      await catchUp(index, part, { group }).catch(error => warn(`omnimux-bots: indexing ${part.sessionId} failed`, error))
    }
    if (disposed || index !== chatIndex) return { index: null }
    const stateHidden = askingId !== undefined ? getState?.()?.hiddenSessions?.[askingId] : undefined
    const turn = askingId !== undefined && askingId === parts.at(-1)?.sessionId ? index.mark.get(askingId)?.turn : undefined
    const hidden = stateHidden ?? (turn === undefined || turn < 0 ? undefined : { session: askingId, from: turn })
    return { index, parts, hidden }
  }

  async function scanOwnChat(botId, query, limit, askingId, { roomId } = {}) {
    const wanted = query.toLowerCase()
    const parts = resolveParts(botId, askingId, roomId)
    const signal = AbortSignal.timeout(HISTORY_TIMEOUT_MS)
    const lines = []
    let capped = false
    for (const part of [...parts].reverse()) {
      const read = {}
      for await (const line of defaultPartLines(part.sessionId, signal, { group: roomId !== undefined, pages: HISTORY_SCAN_PAGES, read, throughSeq: part.throughSeq })) {
        if (wanted !== '' && !line.text.toLowerCase().includes(wanted)) continue
        lines.push(`[${parts.length > 1 ? `part ${part.number} | ` : ''}${clock(line.time)}] ${excerpt(line.text, wanted)}`)
        if (lines.length >= limit) break
      }
      capped ||= read.capped === true && read.complete !== true
      if (lines.length >= limit) break
    }
    return [...lines.reverse(), ...(capped ? ['(Older messages were not searched.)'] : [])]
  }

  async function searchOwnChat(botId, query, { askingId, limit = OWN_CHAT_SEARCH, roomId } = {}) {
    const terms = [...new Set(String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean))].slice(0, SEARCH_TERMS_MAX)
    if (terms.length === 0) return { lines: await latestOwnChat(botId, { askingId, limit, roomId }), every: true }
    const { index, parts, hidden } = await indexedParts(botId, askingId, { roomId })
    if (index === null || disposed || index !== chatIndex) {
      return { lines: await scanOwnChat(botId, query, limit, askingId, { roomId }), every: true }
    }
    if (parts.length === 0) return { lines: [], every: true }
    const sessions = parts.map(part => part.sessionId)
    const bounds = parts
      .filter(part => Number.isInteger(part.throughSeq))
      .map(part => ({ session: part.sessionId, throughSeq: part.throughSeq }))
    const run = (wanted, max) => {
      const { sql, args } = termQuery(wanted, sessions, max, hidden, bounds)
      return index.db.prepare(sql).all(...args)
    }
    const byTime = (a, b) => (a.time - b.time) || (sessions.indexOf(a.session) - sessions.indexOf(b.session)) || (a.seq - b.seq)
    const anyOf = (wanted) => {
      const found = new Map()
      for (const term of wanted) {
        for (const row of run([term], ANY_TERM_HITS)) {
          const key = `${row.session}#${row.seq}`
          const hit = found.get(key) ?? { row, count: 0 }
          hit.count += 1
          found.set(key, hit)
        }
      }
      return [...found.values()]
        .sort((a, b) => (b.count - a.count) || (b.row.time - a.row.time))
        .slice(0, limit)
        .map(hit => hit.row)
    }
    let rows = run(terms, limit)
    let every = true
    let highlightTerms = terms
    if (rows.length === 0 && terms.length > 1) {
      every = false
      rows = anyOf(terms)
    }
    if (rows.length === 0) {
      const subTerms = []
      const seen = new Set()
      for (const term of terms) {
        for (const piece of cjkSubTerms(term)) {
          if (seen.has(piece) || subTerms.length >= SEARCH_TERMS_MAX) continue
          seen.add(piece)
          subTerms.push(piece)
        }
      }
      if (subTerms.length > 0 && (terms.length > 1 || subTerms.length > 1)) {
        every = false
        highlightTerms = subTerms
        rows = anyOf(subTerms)
      }
    }
    return { lines: rows.sort(byTime).map(row => rowLine(parts, row, highlightTerms)), every }
  }

  async function latestOwnChat(botId, { askingId, limit = OWN_CHAT_READ, roomId } = {}) {
    const { index, parts, hidden } = await indexedParts(botId, askingId, { roomId })
    if (index === null || disposed || index !== chatIndex) {
      return scanOwnChat(botId, '', limit, askingId, { roomId })
    }
    const rows = []
    for (const part of [...parts].reverse()) {
      let below = hidden?.session === part.sessionId ? hidden.from : Number.MAX_SAFE_INTEGER
      if (Number.isInteger(part.throughSeq)) below = Math.min(below, part.throughSeq + 1)
      if (below <= 0) continue
      rows.push(...index.before.all(part.sessionId, below, limit - rows.length))
      if (rows.length >= limit) break
    }
    return rows.reverse().map(row => rowLine(parts, row))
  }

  async function aroundOwnChat(botId, anchor, askingId, { roomId } = {}) {
    const { index, parts } = await indexedParts(botId, askingId, { roomId })
    if (index === null || disposed || index !== chatIndex) {
      return { error: 'Anchors need the chat index, which is unavailable here. Search with words instead.' }
    }
    const found = /(?:part\s*)?(\d+)?\s*#\s*(\d+)/i.exec(anchor)
    if (found === null) {
      return { error: `"${anchor}" is not an anchor. Anchors look like "part 2 #1234", or "#1234" in the current part.` }
    }
    const number = found[1] === undefined ? parts.length : Number(found[1])
    const part = parts[number - 1]
    if (part === undefined) {
      return { error: `${roomId !== undefined ? 'Your history in that group' : 'Your own chat'} has no part ${number}.` }
    }
    const seq = Number(found[2])
    const maxSeq = Number.isInteger(part.throughSeq) ? part.throughSeq : undefined
    if (maxSeq !== undefined && maxSeq < 0) return { part, exact: false, lines: [] }
    const beforeLimit = maxSeq === undefined ? seq : Math.min(seq, maxSeq + 1)
    const beforeRows = beforeLimit <= 0 ? [] : index.before.all(part.sessionId, beforeLimit, AROUND_LINES).reverse()
    const fromRows = maxSeq === undefined
      ? index.from.all(part.sessionId, seq, AROUND_LINES + 1)
      : seq > maxSeq
        ? []
        : index.between.all(part.sessionId, seq, maxSeq, AROUND_LINES + 1)
    const rows = [...beforeRows, ...fromRows]
    return {
      part,
      exact: rows.some(row => row.seq === seq),
      lines: rows.map(row => rowLine(parts, row, [], row.seq === seq ? ANCHOR_LINE_MAX : OWN_CHAT_LINE_MAX)),
    }
  }

  async function recallToolOutput(botId, callId, { askingId, roomId, around = '', offset = 0, maxChars = TOOL_OUTPUT_RECALL_MAX } = {}) {
    const id = String(callId ?? '').trim()
    if (id === '') return { found: false }
    const start = Number.isInteger(offset) && offset > 0 ? offset : 0
    const formatHit = (parts, row) => {
      const part = parts.find(item => item.sessionId === row.session)
      const partNumber = part?.number ?? 1
      const anchor = `part ${partNumber} #${row.seq}`
      const raw = String(row.text ?? '')
      if (start >= raw.length && raw.length > 0) {
        return {
          found: true,
          callId: row.call_id,
          session: row.session,
          partNumber,
          seq: row.seq,
          time: row.time,
          name: row.name,
          ok: row.ok === 1 || row.ok === true,
          text: `(offset ${start} is past the end of the tool output; ${raw.length} characters in all)`,
          totalChars: raw.length,
          offset: start,
          truncated: false,
        }
      }
      const slice = raw.slice(start, start + maxChars)
      const end = start + slice.length
      const hasMore = end < raw.length
      const groupHint = roomId !== undefined ? `, group: ${JSON.stringify(roomId)}` : ''
      const text = hasMore
        ? `${slice}\n... (showing characters ${start}-${end} of ${raw.length}; pass call_id: ${JSON.stringify(row.call_id)}, around: ${JSON.stringify(anchor)}, offset: ${end}${groupHint} to read more)`
        : start > 0
          ? `${slice}\n... (showing characters ${start}-${end} of ${raw.length})`
          : slice
      return {
        found: true,
        callId: row.call_id,
        session: row.session,
        partNumber,
        seq: row.seq,
        time: row.time,
        name: row.name,
        ok: row.ok === 1 || row.ok === true,
        text,
        totalChars: raw.length,
        offset: start,
        truncated: hasMore,
      }
    }

    const { index, parts: indexed } = await indexedParts(botId, askingId, { roomId })
    const parts = indexed ?? resolveParts(botId, askingId, roomId)
    if (parts.length === 0) return { found: false }
    let pinnedPart
    let pinnedSeq
    const anchorText = String(around ?? '').trim()
    if (anchorText !== '') {
      const match = /(?:part\s*)?(\d+)?\s*#\s*(\d+)/i.exec(anchorText)
      if (match === null) return { found: false }
      const number = match[1] === undefined ? parts.length : Number(match[1])
      pinnedPart = parts[number - 1]
      pinnedSeq = Number(match[2])
      if (pinnedPart === undefined) return { found: false }
      if (Number.isInteger(pinnedPart.throughSeq) && pinnedSeq > pinnedPart.throughSeq) return { found: false }
    }
    if (index !== null && !disposed && index === chatIndex) {
      const targetParts = pinnedPart !== undefined ? [pinnedPart] : parts
      for (const part of targetParts) {
        if (disposed || index !== chatIndex) break
        await catchUpToolOutputs(index, part).catch(error => warn(`omnimux-bots: indexing tool outputs for ${part.sessionId} failed`, error))
      }
      if (!disposed && index === chatIndex) {
        let row
        if (pinnedPart !== undefined) {
          row = index.db.prepare(
            'SELECT call_id, session, seq, time, name, ok, text FROM tool_outputs WHERE call_id = ? AND session = ? AND seq = ? LIMIT 1',
          ).get(id, pinnedPart.sessionId, pinnedSeq)
        } else {
          const sessions = parts.map(part => part.sessionId)
          const where = ['call_id = ?', sessions.length === 1 ? 'session = ?' : 'session IN (SELECT value FROM json_each(?))']
          const args = [id, sessions.length === 1 ? sessions[0] : JSON.stringify(sessions)]
          for (const part of parts) {
            if (Number.isInteger(part.throughSeq)) {
              where.push('NOT (session = ? AND seq > ?)')
              args.push(part.sessionId, part.throughSeq)
            }
          }
          row = index.db.prepare(
            `SELECT call_id, session, seq, time, name, ok, text FROM tool_outputs WHERE ${where.join(' AND ')} ORDER BY time DESC, seq DESC LIMIT 1`,
          ).get(...args)
        }
        if (row !== undefined) return formatHit(parts, row)
      }
    }

    const signal = AbortSignal.timeout(HISTORY_TIMEOUT_MS)
    const scanParts = pinnedPart !== undefined ? [pinnedPart] : [...parts].reverse()
    for (const part of scanParts) {
      let matchedResult
      let matchedName
      try {
        for await (const event of eventsBackwards(part.sessionId, signal, HISTORY_SCAN_PAGES, undefined, part.throughSeq)) {
          const msg = event.data?.message
          const evtCallId = msg?.toolCallId ?? event.data?.callId
          if (matchedResult === undefined
            && event.type === 'tool/result'
            && !isReplacementToolResult(event)
            && evtCallId === id
            && (pinnedSeq === undefined || event.seq === pinnedSeq)) {
            matchedResult = event
          } else if (matchedResult !== undefined && event.type === 'tool/call' && event.data?.callId === id) {
            matchedName = event.data?.name
            break
          }
        }
      } catch {
        continue
      }
      if (matchedResult !== undefined) {
        const msg = matchedResult.data?.message
        return formatHit(parts, {
          call_id: id,
          session: part.sessionId,
          seq: matchedResult.seq,
          time: matchedResult.time ?? matchedResult.ts ?? 0,
          name: String(matchedName ?? msg?.toolName ?? msg?.name ?? matchedResult.data?.name ?? 'tool'),
          ok: msg?.ok === false || msg?.isError === true || matchedResult.data?.error ? 0 : 1,
          text: redactText(textOf(msg?.content ?? matchedResult.data?.content)),
        })
      }
    }
    return { found: false }
  }

  const partIndex = parts => parts
    .map(part => `part ${part.number} (${clock(part.startedAt)} - ${part.endedAt === undefined ? 'now' : clock(part.endedAt)})`)
    .join(', ')

  function hasIndexedSession(sessionId) {
    if (disposed || typeof sessionId !== 'string' || sessionId === '' || !chatIndex) return false
    try {
      const row = chatIndex.mark.get(sessionId)
      return row !== undefined && row.through >= 0
    } catch {
      return false
    }
  }

  function forgetChatIndexSession(sessionId) {
    if (disposed || typeof sessionId !== 'string' || sessionId === '' || !chatIndex) return
    const index = chatIndex
    try {
      index.db.exec('BEGIN')
      index.deleteToolOutputs.run(sessionId)
      index.deleteToolMarks.run(sessionId)
      index.deleteMessages.run(sessionId)
      index.deleteMark.run(sessionId)
      index.db.exec('COMMIT')
    } catch {
      try { index.db.exec('ROLLBACK') } catch {}
    }
  }

  function close() {
    if (disposed) return
    disposed = true
    const pending = indexOpening
    indexOpening = undefined
    try { chatIndex?.db.close() } catch {}
    chatIndex = undefined
    if (pending) {
      return pending.then(() => {
        try { chatIndex?.db.close() } catch {}
        chatIndex = undefined
      }, () => {})
    }
    return undefined
  }

  return {
    indexPath,
    clock,
    eventsBackwards,
    partLines: defaultPartLines,
    searchOwnChat,
    latestOwnChat,
    aroundOwnChat,
    recallToolOutput,
    hasIndexedSession,
    forgetChatIndexSession,
    partIndex,
    close,
  }
}
