/**
 * Cross-part chat history indexer and FTS5 trigram search service for OmniMux Bots.
 * Stores `<dshHome>/omnimux/bots/chat-index.sqlite` (`INDEX_VERSION = 6`) with
 * incremental event catch-up, secret-redacted `tool_outputs`, and strict `hiddenSessions`
 * + `throughSeq` + open-turn isolation across SQL and log-scan fallbacks.
 */
import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isReplacementToolResult } from '../vendor/context-pack.js'
import { redactSecretsForLog } from '../vendor/secret-mask.js'
import { isNotFoundSessionError, readSessionEvidence, textOf } from './delivery.js'
import { createClock, historyEntry } from './parts.js'

export const INDEX_VERSION = 6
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

const HAN_QUAD_RE = /\p{Script=Han}{4,}/u

const DDL_TABLES = [
  'DROP TABLE IF EXISTS lines',
  'DROP TABLE IF EXISTS messages',
  'DROP TABLE IF EXISTS tool_outputs',
  'DROP TABLE IF EXISTS tool_marks',
  'DROP TABLE IF EXISTS marks',
  'CREATE TABLE messages (id INTEGER PRIMARY KEY, text, session, seq, time, who)',
  'CREATE INDEX messages_session_seq ON messages (session, seq)',
  'CREATE INDEX messages_session_time ON messages (session, time DESC)',
  "CREATE VIRTUAL TABLE lines USING fts5(text, session UNINDEXED, seq UNINDEXED, time UNINDEXED, who UNINDEXED, content = 'messages', content_rowid = 'id', tokenize = 'trigram')",
  'CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO lines (rowid, text) VALUES (new.id, new.text); END',
  "CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN INSERT INTO lines (lines, rowid, text) VALUES ('delete', old.id, old.text); END",
  "CREATE TRIGGER messages_au AFTER UPDATE ON messages BEGIN INSERT INTO lines (lines, rowid, text) VALUES ('delete', old.id, old.text); INSERT INTO lines (rowid, text) VALUES (new.id, new.text); END",
  'CREATE TABLE tool_outputs (session TEXT NOT NULL, seq INTEGER NOT NULL, call_id TEXT NOT NULL, time INTEGER NOT NULL, name TEXT NOT NULL, ok INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (session, seq))',
  'CREATE INDEX tool_outputs_call_lookup ON tool_outputs (call_id, session, seq DESC)',
  'CREATE TABLE tool_marks (session TEXT PRIMARY KEY, through INTEGER NOT NULL, sealed INTEGER NOT NULL)',
  'CREATE TABLE marks (session TEXT PRIMARY KEY, through INTEGER NOT NULL, keep INTEGER NOT NULL, sealed INTEGER NOT NULL, turn INTEGER NOT NULL)',
]

export { createClock }

function likePattern(term) {
  return `%${term.replace(/[\\%_]/g, ch => `\\${ch}`)}%`
}

export function maxAllowedSeqForPart(part, hidden) {
  let ceiling = Number.isInteger(part?.throughSeq) ? part.throughSeq : Number.POSITIVE_INFINITY
  const list = Array.isArray(hidden) ? hidden : (hidden ? [hidden] : [])
  for (const h of list) {
    if (h && h.session === part?.sessionId && Number.isInteger(h.from)) {
      ceiling = Math.min(ceiling, h.from - 1)
    }
  }
  return Number.isFinite(ceiling) ? ceiling : undefined
}

export function clipLine(value, limit = OWN_CHAT_LINE_MAX) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim()
  return s.length > limit ? `${s.slice(0, limit - 1)}…` : s
}

export function searchWords(raw) {
  const tokens = String(raw ?? '').trim().split(/\s+/).filter(Boolean)
  const unique = []
  const seen = new Set()
  for (const t of tokens) {
    const k = t.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    unique.push(t)
    if (unique.length >= SEARCH_TERMS_MAX) break
  }
  return unique
}

export function splitSearchTerms(raw) {
  const out = []
  const seen = new Set()
  for (const token of searchWords(raw)) {
    if (/^\p{Script=Han}+$/u.test(token)) {
      const letters = [...token]
      for (let idx = 0; idx + 1 < letters.length; idx += 1) {
        const bg = `${letters[idx]}${letters[idx + 1]}`
        if (!seen.has(bg)) {
          seen.add(bg)
          out.push(bg)
        }
      }
    } else if ([...token].length >= 2) {
      const k = token.toLowerCase()
      if (!seen.has(k)) {
        seen.add(k)
        out.push(token)
      }
    }
  }
  return out
}

function buildSqlVisibilityFilter(alias, hidden, bounds) {
  const clauses = []
  const params = []
  const hiddenList = Array.isArray(hidden) ? hidden : (hidden !== undefined ? [hidden] : [])
  for (const h of hiddenList) {
    if (typeof h?.session !== 'string' || !Number.isInteger(h?.from)) continue
    clauses.push(`NOT (${alias}.session = ? AND ${alias}.seq >= ?)`)
    params.push(h.session, h.from)
  }
  if (Array.isArray(bounds)) {
    for (const b of bounds) {
      if (typeof b?.session !== 'string' || !Number.isInteger(b?.throughSeq)) continue
      clauses.push(`NOT (${alias}.session = ? AND ${alias}.seq > ?)`)
      params.push(b.session, b.throughSeq)
    }
  }
  return { clauses, params }
}

export function termQuery(terms, sessions, limit, hidden, bounds) {
  const ftsTerms = []
  const likeTerms = []
  for (const term of terms) {
    const clean = term.trim()
    if (clean.length === 0) continue
    if ([...clean].length >= 3 || HAN_QUAD_RE.test(clean)) ftsTerms.push(clean)
    else likeTerms.push(clean)
  }

  const sessJson = sessions.length === 1 ? sessions[0] : JSON.stringify(sessions)
  const sessPred = sessions.length === 1 ? 'm.session = ?' : 'm.session IN (SELECT value FROM json_each(?))'
  const vis = buildSqlVisibilityFilter('m', hidden, bounds)

  if (ftsTerms.length === 0) {
    const where = [sessPred, ...likeTerms.map(() => "m.text LIKE ? ESCAPE '\\'"), ...vis.clauses].join(' AND ')
    return {
      sql: `SELECT m.text, m.session, m.seq, m.time, m.who FROM messages m WHERE ${where} ORDER BY m.time DESC, m.seq DESC LIMIT ?`,
      args: [sessJson, ...likeTerms.map(t => likePattern(t)), ...vis.params, limit],
    }
  }

  const ftsQuery = ftsTerms.map(t => `"${t.replace(/"/g, '""')}"`).join(' AND ')
  const where = [
    'lines MATCH ?',
    sessPred,
    ...likeTerms.map(() => "m.text LIKE ? ESCAPE '\\'"),
    ...vis.clauses,
  ].join(' AND ')
  return {
    sql: `SELECT m.text, m.session, m.seq, m.time, m.who FROM lines JOIN messages m ON m.id = lines.rowid WHERE ${where} ORDER BY m.time DESC, m.seq DESC LIMIT ?`,
    args: [ftsQuery, sessJson, ...likeTerms.map(t => likePattern(t)), ...vis.params, limit],
  }
}

export function normalizeChatAnchor(anchor) {
  const m = /^(?:part\s+(\d+)\s+)?#?(\d+)$/i.exec(String(anchor ?? '').trim())
  if (!m) return undefined
  const seq = Number(m[2])
  const partNumber = m[1] === undefined ? undefined : Number(m[1])
  if (!Number.isInteger(seq) || seq < 0) return undefined
  if (partNumber !== undefined && (!Number.isInteger(partNumber) || partNumber < 1)) return undefined
  return { partNumber, seq }
}

function buildPartScope(parts, excludeOpenTail) {
  const active = excludeOpenTail && parts.length > 0 ? parts.slice(0, -1) : parts
  const byId = new Map(active.map(p => [p.sessionId, p]))
  const bounds = active
    .filter(p => Number.isInteger(p.throughSeq))
    .map(p => ({ session: p.sessionId, throughSeq: p.throughSeq }))
  return { parts: active, byId, bounds }
}

function extractCallId(ev) {
  return ev?.data?.callId ?? ev?.data?.call_id ?? ev?.data?.message?.toolCallId ?? ev?.data?.toolCallId
}

function resolveEventTimeMs(ev) {
  const raw = ev?.ts ?? ev?.time
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  return Date.parse(String(raw ?? '')) || 0
}

function prepareStatements(db) {
  const stmts = { db }
  const specs = {
    mark: 'SELECT through, keep, sealed, turn FROM marks WHERE session = ?',
    setMark: 'INSERT OR REPLACE INTO marks (session, through, keep, sealed, turn) VALUES (?, ?, ?, ?, ?)',
    toolMark: 'SELECT through, sealed FROM tool_marks WHERE session = ?',
    setToolMark: 'INSERT OR REPLACE INTO tool_marks (session, through, sealed) VALUES (?, ?, ?)',
    deleteFrom: 'DELETE FROM messages WHERE session = ? AND seq >= ?',
    deleteMessages: 'DELETE FROM messages WHERE session = ?',
    deleteMark: 'DELETE FROM marks WHERE session = ?',
    insertMessage: 'INSERT INTO messages (text, session, seq, time, who) VALUES (?, ?, ?, ?, ?)',
    hasMessage: 'SELECT 1 FROM messages WHERE session = ? LIMIT 1',
    insertToolOutput: 'INSERT OR REPLACE INTO tool_outputs (session, seq, call_id, time, name, ok, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
    deleteToolOutputs: 'DELETE FROM tool_outputs WHERE session = ?',
    deleteToolMarks: 'DELETE FROM tool_marks WHERE session = ?',
    trimToolOutputs: 'DELETE FROM tool_outputs WHERE session = ? AND seq >= ?',
    before: 'SELECT text, session, seq, time, who FROM messages WHERE session = ? AND seq < ? ORDER BY seq DESC LIMIT ?',
    from: 'SELECT text, session, seq, time, who FROM messages WHERE session = ? AND seq >= ? ORDER BY seq LIMIT ?',
    between: 'SELECT text, session, seq, time, who FROM messages WHERE session = ? AND seq >= ? AND seq <= ? ORDER BY seq LIMIT ?',
  }
  for (const [k, sql] of Object.entries(specs)) stmts[k] = db.prepare(sql)
  return stmts
}

export function createChatIndexService(ctx, deps = {}) {
  const {
    dshHome,
    getState,
    botOf,
    roomOf,
    isBotSession,
    isRetiring,
    ownerOfSession,
    partsOf: providedPartsOf,
    partsOfThread: providedPartsOfThread,
    clock: providedClock,
    warn,
  } = deps

  const partsOf = providedPartsOf ?? ((botId, roomId) => {
    if (roomId !== undefined) {
      const r = roomOf?.(roomId)
      if (!r) return []
      const earlier = Array.isArray(r.segments?.[botId]) ? r.segments[botId] : []
      const sid = r.sessions?.[botId]
      const list = earlier.map((seg, idx) => ({
        ...seg,
        number: idx + 1,
        startedAt: earlier[idx - 1]?.endedAt ?? r.createdAt,
      }))
      if (sid) {
        list.push({
          sessionId: sid,
          number: list.length + 1,
          startedAt: earlier.at(-1)?.endedAt ?? r.createdAt,
        })
      }
      return list
    }
    const bot = botOf?.(botId)
    if (!bot) return []
    const segs = Array.isArray(bot.segments) ? bot.segments : []
    const cur = bot.sessionId ? [{ sessionId: bot.sessionId, startedAt: bot.createdAt }] : []
    return [...segs, ...cur].map((p, idx) => ({ ...p, number: idx + 1 }))
  })

  const findTaskForSession = (botId, sid) => {
    const bot = botOf?.(botId)
    const onBot = (bot?.tasks ?? []).find(t => t.sessionId === sid || (t.segments ?? []).some(s => s.sessionId === sid))
    if (onBot) return onBot
    return Object.values(getState?.()?.tasks ?? {}).find(
      t => t.botId === botId && (t.sessionId === sid || (t.segments ?? []).some(s => s.sessionId === sid)),
    )
  }

  const partsOfThread = providedPartsOfThread ?? ((botId, sid) => {
    const task = findTaskForSession(botId, sid)
    if (!task) return partsOf(botId)
    const raw = [
      ...(Array.isArray(task.inheritedSegments) ? task.inheritedSegments : []),
      ...(Array.isArray(task.segments) ? task.segments : []),
      { sessionId: task.sessionId, startedAt: task.createdAt },
    ]
    return raw.map((p, idx) => ({ ...p, number: idx + 1 }))
  })

  const clock = providedClock ?? createClock(getState?.()?.prefs?.timeZone)
  const indexPath = join(dshHome, 'omnimux', 'bots', 'chat-index.sqlite')
  let sqliteAvailable = true
  let sqliteMod
  let dbHandle
  let openingTask
  const activeIndexes = new Map()
  const activeToolBackfills = new Map()
  let closed = false

  function resolveChatParts(botId, { askingId, roomId, currentTask = false } = {}) {
    if (roomId !== undefined) {
      return { parts: partsOf(botId, roomId), room: roomOf?.(roomId) }
    }
    if (!askingId || currentTask) {
      return { parts: partsOf(botId), room: undefined }
    }
    return { parts: partsOfThread(botId, askingId), room: undefined }
  }

  function resolveHiddenBounds(botId, askingId, parts, index, excludeOpenTail) {
    if (excludeOpenTail) return []
    const list = []
    const hidden = askingId ? getState?.()?.hiddenSessions?.[askingId] : undefined
    if (hidden && typeof hidden.session === 'string' && Number.isInteger(hidden.from)) {
      list.push(hidden)
    }
    const bot = botOf?.(botId)
    const open = bot?.review?.open
    if (open && isRetiring?.(open.session)) {
      list.push({ session: open.session, from: open.from })
    }
    if (index && Array.isArray(parts) && parts.length > 0) {
      const tail = parts.at(-1)
      if (tail && tail.endedAt === undefined && !Number.isInteger(tail.throughSeq)) {
        const turnSeq = index.mark.get(tail.sessionId)?.turn
        if (Number.isInteger(turnSeq) && turnSeq >= 0) {
          list.push({ session: tail.sessionId, from: turnSeq })
        }
      }
    }
    return list
  }

  async function readSessionPage(sessionId, { signal, throughSeq, beforeSeq } = {}) {
    if (throughSeq !== undefined && throughSeq < 0) return { events: [], hasMore: false }
    const controller = ctx?.sessionController
    if (!controller || typeof controller.page !== 'function') return { events: [], hasMore: false }
    const page = await controller.page({
      kind: 'session-history',
      sessionId,
      address: { kind: 'session', sessionId },
      ...(throughSeq !== undefined ? { throughSeq } : {}),
      ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      order: 'asc',
      limit: HISTORY_PAGE,
      maxMessages: HISTORY_PAGE,
    }, signal)
    const events = Array.isArray(page?.events)
      ? page.events
      : Array.isArray(page?.records)
        ? page.records.map(rec => rec?.event ?? rec).filter(Boolean)
        : []
    return { events, hasMore: typeof page?.hasMore === 'boolean' ? page.hasMore : undefined }
  }

  async function readEventsAfter(sessionId, afterSeq, signal) {
    const bySeq = new Map()
    let cursor
    for (let pageNo = 0; pageNo < HISTORY_PAGES_MAX; pageNo += 1) {
      if (closed || signal?.aborted) break
      let page
      try {
        page = await readSessionPage(sessionId, { signal, beforeSeq: cursor })
      } catch (err) {
        if (isNotFoundSessionError(err)) break
        throw err
      }
      const events = page.events
      if (events.length === 0) break
      const firstSeq = events[0]?.seq
      if (cursor !== undefined && Number.isInteger(firstSeq) && firstSeq >= cursor) break
      for (const ev of events) {
        if (Number.isInteger(ev?.seq) && ev.seq > afterSeq) {
          bySeq.set(ev.seq, ev)
        }
      }
      if (page.hasMore === false) break
      if (page.hasMore === undefined && events.length < HISTORY_PAGE) break
      if (!Number.isInteger(firstSeq) || firstSeq <= afterSeq + 1) break
      cursor = firstSeq
    }
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  }

  async function* eventsBackwards(sessionId, signal, pages = HISTORY_PAGES_MAX, meta = {}, { throughSeq } = {}) {
    if (throughSeq !== undefined && throughSeq < 0) {
      if (meta && typeof meta === 'object') meta.complete = true
      return
    }
    let cursor
    let openTurnStart
    for (let pageNo = 0; pageNo < pages; pageNo += 1) {
      if (signal?.aborted) return
      let page
      try {
        page = await readSessionPage(sessionId, { signal, throughSeq, beforeSeq: cursor })
      } catch (err) {
        if (isNotFoundSessionError(err)) {
          if (meta && typeof meta === 'object') meta.complete = true
          return
        }
        throw err
      }
      const events = page.events
      if (events.length === 0) {
        if (meta && typeof meta === 'object') meta.complete = true
        return
      }
      if (cursor !== undefined && Number.isInteger(events[0]?.seq) && events[0].seq >= cursor) {
        if (meta && typeof meta === 'object') meta.complete = true
        return
      }
      if (throughSeq === undefined && pageNo === 0) {
        for (let idx = events.length - 1; idx >= 0; idx -= 1) {
          const ev = events[idx]
          if (ev.type === 'turn/end') break
          if (ev.type === 'turn/start') {
            openTurnStart = ev.seq
            break
          }
        }
      }
      for (let idx = events.length - 1; idx >= 0; idx -= 1) {
        const ev = events[idx]
        if (openTurnStart !== undefined && ev.seq >= openTurnStart) continue
        yield ev
      }
      if (page.hasMore === false || (page.hasMore === undefined && events.length < HISTORY_PAGE)) {
        if (meta && typeof meta === 'object') meta.complete = true
        return
      }
      cursor = events[0].seq
    }
    if (meta && typeof meta === 'object') meta.capped = true
  }

  async function filterAuthorizedParts(botId, rawParts) {
    if (typeof ownerOfSession !== 'function' || !Array.isArray(rawParts) || rawParts.length === 0) return rawParts
    const allowed = []
    for (const part of rawParts) {
      if (!part?.sessionId) continue
      const foreignOwner = await ownerOfSession(part.sessionId, { selfBotId: botId })
      if (!foreignOwner || foreignOwner.id === botId) {
        allowed.push(part)
      }
    }
    return allowed
  }

  async function scanOwnChat(botId, { askingId, roomId, collect = () => undefined, excludeLatestOpenTurn = false } = {}) {
    const { parts: rawParts } = resolveChatParts(botId, { askingId, roomId })
    const authorizedParts = await filterAuthorizedParts(botId, rawParts)
    const { parts } = buildPartScope(authorizedParts, false)
    const hidden = resolveHiddenBounds(botId, askingId, parts, undefined, false)
    const group = roomId !== undefined
    const sig = AbortSignal.timeout(HISTORY_TIMEOUT_MS)
    const collected = []
    for (const part of [...parts].reverse()) {
      const cap = maxAllowedSeqForPart(part, hidden)
      if (cap !== undefined && cap < 0) continue
      const isLiveTail = part === parts.at(-1) && part.endedAt === undefined && !Number.isInteger(part.throughSeq)
      let openTurn = false
      let done = false
      try {
        for await (const ev of eventsBackwards(part.sessionId, sig, HISTORY_SCAN_PAGES, {}, { throughSeq: isLiveTail ? undefined : cap })) {
          if (cap !== undefined && Number.isInteger(ev?.seq) && ev.seq > cap) continue
          if (excludeLatestOpenTurn && part === parts.at(-1)) {
            if (ev.type === 'turn/end') openTurn = false
            else if (ev.type === 'turn/start') openTurn = true
            if (openTurn) continue
          }
          const entry = historyEntry(ev, group)
          if (!entry) continue
          if (entry.answer) openTurn = false
          const formatted = entry.text ? `${entry.who === 'user' ? 'User: ' : ''}${entry.text}` : ''
          const out = collect({ entry, formatted, ev, part })
          if (out?.stop) {
            done = true
            break
          }
          if (out?.item !== undefined) collected.push(out.item)
        }
      } catch (err) {
        if (!isNotFoundSessionError(err)) throw err
      }
      if (done) break
    }
    return collected
  }

  function openIndexDb(DatabaseSync) {
    const db = new DatabaseSync(indexPath)
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA journal_mode = WAL')
    const ver = db.prepare('PRAGMA user_version').get().user_version
    if (ver < INDEX_VERSION) {
      db.exec([...DDL_TABLES, `PRAGMA user_version = ${INDEX_VERSION}`].join(';\n'))
    }
    return prepareStatements(db)
  }

  async function ensureIndexDb() {
    if (closed || !sqliteAvailable) return undefined
    if (dbHandle) return dbHandle
    if (!openingTask) {
      openingTask = (async () => {
        try {
          if (!sqliteMod) ({ DatabaseSync: sqliteMod } = await import('node:sqlite'))
        } catch (err) {
          sqliteAvailable = false
          warn?.('omnimux-bots: node:sqlite unavailable, using fallback history scan: %s', err)
          return undefined
        }
        await mkdir(join(dshHome, 'omnimux', 'bots'), { recursive: true })
        for (let pass = 1; pass <= 2; pass += 1) {
          try {
            const handle = openIndexDb(sqliteMod)
            if (closed) {
              try { handle.db.close() } catch {}
              return undefined
            }
            dbHandle = handle
            return dbHandle
          } catch (err) {
            if (pass === 1) {
              warn?.('omnimux-bots: chat index corrupt, rebuilding: %s', err)
              await unlink(indexPath).catch(() => {})
              await unlink(`${indexPath}-wal`).catch(() => {})
              await unlink(`${indexPath}-shm`).catch(() => {})
            } else {
              warn?.('omnimux-bots: cannot open chat index, falling back to direct scan: %s', err)
            }
          }
        }
        return undefined
      })().finally(() => { openingTask = undefined })
    }
    return openingTask
  }

  function persistToolResultRow(index, sessionId, ev, callNames) {
    if (isReplacementToolResult(ev)) return
    const callId = extractCallId(ev)
    if (typeof callId !== 'string' || callId === '') return
    const rawText = textOf(ev.data?.message?.content ?? ev.data?.content)
    const timestamp = resolveEventTimeMs(ev)
    const sanitized = redactSecretsForLog(rawText)
    index.insertToolOutput.run(
      sessionId,
      ev.seq,
      callId,
      timestamp,
      String(ev.data?.name ?? ev.data?.message?.name ?? callNames?.get(callId) ?? ''),
      ev.data?.isError !== true && ev.data?.message?.ok !== false ? 1 : 0,
      sanitized,
    )
  }

  function runSqliteTx(db, work) {
    db.exec('BEGIN')
    try {
      const out = work()
      db.exec('COMMIT')
      return out
    } catch (err) {
      try { db.exec('ROLLBACK') } catch {}
      throw err
    }
  }

  async function catchUpPart(index, part, group) {
    if (closed) return
    const inFlight = activeIndexes.get(part.sessionId)
    if (inFlight) return inFlight
    const runner = (async () => {
      const savedMark = index.mark.get(part.sessionId)
      if (savedMark?.sealed) return
      const priorSeq = savedMark?.through ?? -1
      let highSeq = priorSeq
      let keepReplyAnswers = Boolean(savedMark?.keep)
      let openTurnSeq = (savedMark && Number.isInteger(savedMark.turn) && savedMark.turn >= 0) ? savedMark.turn : -1
      const timeoutSig = AbortSignal.timeout(INDEX_TIMEOUT_MS)
      const delta = await readEventsAfter(part.sessionId, priorSeq, timeoutSig)
      if (closed) return

      const callNames = new Map()
      if (delta.length > 0) {
        const toolState = index.toolMark.get(part.sessionId)
        let toolSeq = toolState?.through ?? -1
        const readyToSealTools = !toolState?.sealed
          && part.endedAt !== undefined
          && !Number.isInteger(part.throughSeq)
          && Date.now() - part.endedAt > SEAL_AFTER_MS

        runSqliteTx(index.db, () => {
          for (const ev of delta) {
            if (ev.type === 'tool/call') {
              const cid = extractCallId(ev)
              const toolName = ev.data?.name ?? ev.data?.message?.name
              if (typeof cid === 'string' && cid !== '' && typeof toolName === 'string' && toolName !== '') {
                callNames.set(cid, toolName)
              }
            } else if (ev.type === 'tool/result') {
              persistToolResultRow(index, part.sessionId, ev, callNames)
              if (ev.seq > toolSeq) toolSeq = ev.seq
            }
            if (ev.type === 'turn/start') openTurnSeq = ev.seq
            else if (ev.type === 'turn/end') openTurnSeq = -1

            const evStamp = ev.ts ?? ev.time ?? ''
            const mapped = historyEntry(ev, group)
            if (mapped) {
              if (mapped.answer) {
                if (keepReplyAnswers && mapped.text !== '') {
                  index.insertMessage.run(mapped.text, part.sessionId, ev.seq, evStamp, 'bot')
                }
              } else {
                keepReplyAnswers = mapped.keepAnswers
                if (mapped.text !== '') {
                  index.insertMessage.run(mapped.text, part.sessionId, ev.seq, evStamp, mapped.who)
                }
              }
            }
            highSeq = ev.seq
          }
          const isOpenTurn = openTurnSeq >= 0
          const sealedFlag = Number(
            !isOpenTurn
            && part.endedAt !== undefined
            && !Number.isInteger(part.throughSeq)
            && Date.now() - part.endedAt > SEAL_AFTER_MS,
          )
          index.setMark.run(part.sessionId, highSeq, Number(keepReplyAnswers), sealedFlag, openTurnSeq)
          if (toolSeq > (toolState?.through ?? -1) || readyToSealTools) {
            index.setToolMark.run(
              part.sessionId,
              Math.max(toolSeq, toolState?.through ?? -1),
              Number(Boolean(readyToSealTools || toolState?.sealed)),
            )
          }
        })
      } else {
        const isOpenTurn = openTurnSeq >= 0
        if (!isOpenTurn && part.endedAt !== undefined && !Number.isInteger(part.throughSeq) && Date.now() - part.endedAt > SEAL_AFTER_MS) {
          index.setMark.run(part.sessionId, highSeq, Number(keepReplyAnswers), 1, openTurnSeq)
        }
      }
    })().finally(() => { activeIndexes.delete(part.sessionId) })
    activeIndexes.set(part.sessionId, runner)
    return runner
  }

  async function catchUpToolOutputs(index, part) {
    if (closed) return
    const inFlight = activeToolBackfills.get(part.sessionId)
    if (inFlight) return inFlight
    const runner = (async () => {
      const toolState = index.toolMark.get(part.sessionId)
      if (toolState?.sealed) return
      let toolSeq = toolState?.through ?? -1
      const timeoutSig = AbortSignal.timeout(INDEX_TIMEOUT_MS)
      const delta = await readEventsAfter(part.sessionId, toolSeq, timeoutSig)
      if (closed || delta.length === 0) return

      const callNames = new Map()
      const sealNow = part.endedAt !== undefined
        && !Number.isInteger(part.throughSeq)
        && Date.now() - part.endedAt > SEAL_AFTER_MS
      runSqliteTx(index.db, () => {
        for (const ev of delta) {
          if (ev.type === 'tool/call') {
            const cid = extractCallId(ev)
            const toolName = ev.data?.name ?? ev.data?.message?.name
            if (typeof cid === 'string' && cid !== '' && typeof toolName === 'string' && toolName !== '') {
              callNames.set(cid, toolName)
            }
          } else if (ev.type === 'tool/result') {
            persistToolResultRow(index, part.sessionId, ev, callNames)
          }
          if (ev.seq > toolSeq) toolSeq = ev.seq
        }
        index.setToolMark.run(part.sessionId, toolSeq, Number(sealNow))
      })
    })().finally(() => { activeToolBackfills.delete(part.sessionId) })
    activeToolBackfills.set(part.sessionId, runner)
    return runner
  }

  async function indexScope(botId, opts = {}) {
    const { askingId, roomId, excludeOpenTail = false, currentTask = false } = opts
    const { parts: rawParts } = resolveChatParts(botId, { askingId, roomId, currentTask })
    const authorizedParts = await filterAuthorizedParts(botId, rawParts)
    const scope = {
      ...buildPartScope(authorizedParts, excludeOpenTail),
      group: roomId !== undefined,
    }
    const index = await ensureIndexDb()
    if (index) {
      for (const part of scope.parts) {
        await catchUpPart(index, part, scope.group)
      }
    }
    const hidden = resolveHiddenBounds(botId, askingId, scope.parts, index, excludeOpenTail)
    return { ...scope, hidden, index }
  }

  function formatIndexedRow(parts, byId, row, maxChars = OWN_CHAT_LINE_MAX) {
    const part = byId.get(row.session)
    const tag = `${parts.length > 1 ? `part ${part?.number ?? '?'} ` : ''}#${row.seq}`
    const prefix = row.who === 'user' ? 'User: ' : ''
    const whoTime = `${tag} (${clock(row.time)}): `
    return `${whoTime}${clipLine(`${prefix}${row.text}`, maxChars)}`
  }

  function rowMatchesEveryTerm(row, terms) {
    const lower = String(row.text ?? '').toLowerCase()
    return terms.every(t => lower.includes(t.toLowerCase()))
  }

  function partIndex(parts) {
    return parts
      .map(p => `part ${p.number} (${clock(p.startedAt)} - ${p.endedAt === undefined ? 'now' : clock(p.endedAt)})`)
      .join(', ')
  }

  async function searchOwnChat(botId, query, { askingId, limit = OWN_CHAT_SEARCH, roomId } = {}) {
    const { parts, byId, bounds, hidden, index } = await indexScope(botId, { askingId, roomId })
    if (parts.length === 0) return { lines: [], every: true }
    const terms = splitSearchTerms(query)
    if (terms.length === 0) return { lines: [], every: true }

    if (!index) {
      const cap = Math.max(limit * 4, ANY_TERM_HITS)
      const collected = await scanOwnChat(botId, {
        askingId,
        roomId,
        collect({ entry, formatted, ev, part }) {
          if (!formatted) return undefined
          const lower = formatted.toLowerCase()
          const hits = terms.filter(t => lower.includes(t.toLowerCase())).length
          if (hits === 0) return undefined
          return {
            item: {
              text: entry.text,
              session: part.sessionId,
              seq: ev.seq,
              time: ev.ts ?? '',
              who: entry.who ?? 'bot',
              hits,
            },
          }
        },
      })
      const everyHits = collected.filter(r => r.hits === terms.length).slice(0, limit)
      const chosen = everyHits.length > 0 ? everyHits : collected.slice(0, limit)
      return {
        lines: chosen.map(r => formatIndexedRow(parts, byId, r)),
        every: everyHits.length > 0,
        terms,
        partsSummary: partIndex(parts),
      }
    }

    const sessions = parts.map(p => p.sessionId)
    const runSearch = (wanted, max) => {
      const { sql, args } = termQuery(wanted, sessions, max, hidden, bounds)
      return index.db.prepare(sql).all(...args)
    }

    const filterTerm = (rows, wanted) => rows.filter(r => rowMatchesEveryTerm(r, wanted))
    const mergedDedup = (lists) => {
      const seen = new Set()
      const merged = []
      for (const list of lists) {
        for (const r of list) {
          const key = `${r.session}#${r.seq}`
          if (seen.has(key)) continue
          seen.add(key)
          merged.push(r)
        }
      }
      return merged.sort((a, b) => String(b.time ?? '').localeCompare(String(a.time ?? '')) || b.seq - a.seq)
    }

    let highlightTerms = terms
    let rows = filterTerm(runSearch(terms, limit), terms)
    let every = true
    if (rows.length === 0 && terms.length > 1) {
      every = false
      rows = mergedDedup(terms.map(t => filterTerm(runSearch([t], ANY_TERM_HITS), [t]))).slice(0, limit)
    }
    if (rows.length === 0) {
      const subTerms = splitSearchTerms(terms.join(' '))
      if (subTerms.length > 0 && (terms.length > 1 || subTerms.length > 1)) {
        highlightTerms = subTerms
        every = true
        rows = filterTerm(runSearch(subTerms, limit), subTerms)
        if (rows.length === 0 && subTerms.length > 1) {
          every = false
          rows = mergedDedup(subTerms.map(t => filterTerm(runSearch([t], ANY_TERM_HITS), [t]))).slice(0, limit)
        }
      }
    }

    return {
      lines: rows.map(r => formatIndexedRow(parts, byId, r)),
      every,
      terms: highlightTerms,
      partsSummary: partIndex(parts),
    }
  }

  async function latestOwnChat(botId, { askingId, limit = OWN_CHAT_READ, roomId } = {}) {
    const { parts, byId, hidden, index } = await indexScope(botId, { askingId, roomId })
    if (parts.length === 0) return []

    if (!index) {
      const collected = await scanOwnChat(botId, {
        askingId,
        roomId,
        collect({ entry, ev, part }) {
          if (!entry.text) return undefined
          return {
            item: { text: entry.text, session: part.sessionId, seq: ev.seq, time: ev.ts ?? ev.time ?? '', who: entry.who ?? 'bot' },
          }
        },
      })
      const picked = collected.slice(0, limit).reverse()
      return picked.map(r => formatIndexedRow(parts, byId, r))
    }

    const rows = []
    for (const part of [...parts].reverse()) {
      const maxSeq = maxAllowedSeqForPart(part, hidden)
      const below = maxSeq === undefined ? Number.MAX_SAFE_INTEGER : maxSeq + 1
      if (below <= 0) continue
      rows.push(...index.before.all(part.sessionId, below, limit - rows.length))
      if (rows.length >= limit) break
    }
    return rows.reverse().map(r => formatIndexedRow(parts, byId, r))
  }

  async function aroundOwnChat(botId, anchor, askingId, { roomId } = {}) {
    const target = normalizeChatAnchor(anchor)
    if (!target) return { lines: [], exact: false, error: 'Give a message anchor such as #1234 or part 2 #1234.' }
    const { parts, byId, hidden, index } = await indexScope(botId, { askingId, roomId })
    if (parts.length === 0) return { lines: [], exact: false }

    const part = target.partNumber === undefined ? parts.at(-1) : parts.find(p => p.number === target.partNumber)
    if (!part) return { lines: [], exact: false }

    const maxSeq = maxAllowedSeqForPart(part, hidden)
    const seq = target.seq
    if (maxSeq !== undefined && seq > maxSeq) return { lines: [], exact: false }

    if (!index) {
      const sig = AbortSignal.timeout(HISTORY_TIMEOUT_MS)
      const isLiveTail = part === parts.at(-1) && part.endedAt === undefined && !Number.isInteger(part.throughSeq)
      const all = []
      for await (const ev of eventsBackwards(part.sessionId, sig, HISTORY_SCAN_PAGES, {}, { throughSeq: isLiveTail ? undefined : maxSeq })) {
        if (maxSeq !== undefined && Number.isInteger(ev?.seq) && ev.seq > maxSeq) continue
        const entry = historyEntry(ev, roomId !== undefined)
        if (!entry?.text) continue
        all.push({ text: entry.text, session: part.sessionId, seq: ev.seq, time: ev.ts ?? ev.time ?? '', who: entry.who ?? 'bot' })
      }
      const ordered = all.reverse()
      const idx = ordered.findIndex(r => r.seq === seq)
      if (idx === -1) return { lines: [], exact: false }
      const slice = ordered.slice(Math.max(0, idx - AROUND_LINES), idx + AROUND_LINES + 1)
      return {
        lines: slice.map(r => formatIndexedRow(parts, byId, r, r.seq === seq ? ANCHOR_LINE_MAX : OWN_CHAT_LINE_MAX)),
        exact: slice.some(r => r.seq === seq),
        partNumber: part.number,
        seq,
      }
    }

    const beforeLimit = maxSeq === undefined ? seq : Math.min(seq, maxSeq + 1)
    const beforeRows = beforeLimit <= 0 ? [] : index.before.all(part.sessionId, beforeLimit, AROUND_LINES).reverse()
    const afterRows = maxSeq === undefined
      ? index.from.all(part.sessionId, seq, AROUND_LINES + 1)
      : index.between.all(part.sessionId, seq, maxSeq, AROUND_LINES + 1)
    const slice = [...beforeRows, ...afterRows]
    if (slice.length === 0) return { lines: [], exact: false }
    return {
      lines: slice.map(r => formatIndexedRow(parts, byId, r, r.seq === seq ? ANCHOR_LINE_MAX : OWN_CHAT_LINE_MAX)),
      exact: slice.some(r => r.seq === seq),
      partNumber: part.number,
      seq,
    }
  }

  function sliceToolOutput(parts, byId, row, offset, maxChars) {
    const part = byId.get(row.session)
    const partNumber = part?.number ?? 1
    const anchor = `part ${partNumber} #${row.seq}`
    const raw = String(row.text ?? '')
    const start = Math.max(0, Number.isInteger(offset) ? offset : 0)
    const cap = Math.max(1, Number.isInteger(maxChars) ? maxChars : TOOL_OUTPUT_RECALL_MAX)
    return {
      found: true,
      callId: row.call_id,
      session: row.session,
      seq: row.seq,
      partNumber,
      anchor,
      name: row.name,
      ok: row.ok === 1 || row.ok === true,
      time: row.time,
      totalChars: raw.length,
      offset: start,
      text: raw.slice(start, start + cap),
      truncated: start + cap < raw.length,
    }
  }

  async function recallToolOutput(botId, callId, { askingId, roomId, around = '', offset = 0, maxChars = TOOL_OUTPUT_RECALL_MAX } = {}) {
    const id = String(callId ?? '').trim()
    if (!id) return { found: false }

    const { parts: rawParts } = resolveChatParts(botId, { askingId, roomId })
    const authorizedParts = await filterAuthorizedParts(botId, rawParts)
    const { parts, byId, bounds } = buildPartScope(authorizedParts, false)
    if (parts.length === 0) return { found: false }

    const index = await ensureIndexDb()
    if (index) {
      for (const part of parts) {
        await catchUpPart(index, part, roomId !== undefined)
        await catchUpToolOutputs(index, part)
      }
    }

    const hidden = resolveHiddenBounds(botId, askingId, parts, index, false)
    const parsedAnchor = normalizeChatAnchor(around)
    const pinnedPart = parsedAnchor
      ? (parsedAnchor.partNumber === undefined ? parts.at(-1) : parts.find(p => p.number === parsedAnchor.partNumber))
      : undefined
    const pinnedMax = pinnedPart ? maxAllowedSeqForPart(pinnedPart, hidden) : undefined
    const pinnedSeq = parsedAnchor?.seq

    if (parsedAnchor && (!pinnedPart || (pinnedMax !== undefined && pinnedSeq > pinnedMax))) {
      return { found: false }
    }

    if (index) {
      const vis = buildSqlVisibilityFilter('t', hidden, bounds)
      if (pinnedPart && pinnedSeq !== undefined) {
        const where = ['t.call_id = ?', 't.session = ?', 't.seq = ?', ...vis.clauses].join(' AND ')
        const row = index.db.prepare(
          `SELECT t.session, t.seq, t.call_id, t.time, t.name, t.ok, t.text FROM tool_outputs t WHERE ${where}`,
        ).get(id, pinnedPart.sessionId, pinnedSeq, ...vis.params)
        if (row) return sliceToolOutput(parts, byId, row, offset, maxChars)
      } else {
        const sessions = parts.map(p => p.sessionId)
        const sessPred = sessions.length === 1 ? 't.session = ?' : 't.session IN (SELECT value FROM json_each(?))'
        const where = ['t.call_id = ?', sessPred, ...vis.clauses].join(' AND ')
        const row = index.db.prepare(
          `SELECT t.session, t.seq, t.call_id, t.time, t.name, t.ok, t.text FROM tool_outputs t WHERE ${where} ORDER BY t.time DESC, t.seq DESC LIMIT 1`,
        ).get(id, sessions.length === 1 ? sessions[0] : JSON.stringify(sessions), ...vis.params)
        if (row) return sliceToolOutput(parts, byId, row, offset, maxChars)
      }
    }

    const sig = AbortSignal.timeout(HISTORY_TIMEOUT_MS)
    const scanParts = pinnedPart ? [pinnedPart] : [...parts].reverse()
    let foundEv
    let foundPart
    for (const part of scanParts) {
      const cap = maxAllowedSeqForPart(part, hidden)
      if (cap !== undefined && cap < 0) continue
      const isLiveTail = part === parts.at(-1) && part.endedAt === undefined && !Number.isInteger(part.throughSeq)
      try {
        for await (const ev of eventsBackwards(part.sessionId, sig, HISTORY_SCAN_PAGES, {}, { throughSeq: isLiveTail ? undefined : cap })) {
          if (cap !== undefined && Number.isInteger(ev?.seq) && ev.seq > cap) continue
          if (ev.type !== 'tool/result' || isReplacementToolResult(ev)) continue
          if (extractCallId(ev) !== id) continue
          if (pinnedSeq !== undefined && ev.seq !== pinnedSeq) continue
          foundEv = ev
          foundPart = part
          break
        }
      } catch (err) {
        if (!isNotFoundSessionError(err)) throw err
      }
      if (foundEv) break
    }
    if (!foundEv || !foundPart) return { found: false }

    const raw = textOf(foundEv.data?.message?.content ?? foundEv.data?.content)
    const body = redactSecretsForLog(raw)
    return sliceToolOutput(
      parts,
      byId,
      {
        call_id: id,
        session: foundPart.sessionId,
        seq: foundEv.seq,
        name: String(foundEv.data?.name ?? foundEv.data?.message?.name ?? ''),
        ok: foundEv.data?.isError !== true && foundEv.data?.message?.ok !== false,
        time: resolveEventTimeMs(foundEv),
        text: body,
      },
      offset,
      maxChars,
    )
  }

  function hasIndexedSession(sessionId) {
    if (closed || typeof sessionId !== 'string' || sessionId === '' || !dbHandle) return false
    try {
      const row = dbHandle.mark.get(sessionId)
      return row !== undefined && row.through >= 0 && dbHandle.hasMessage.get(sessionId) !== undefined
    } catch {
      return false
    }
  }

  function forgetChatIndexSession(sessionId) {
    if (closed || typeof sessionId !== 'string' || sessionId === '' || !dbHandle) return
    const index = dbHandle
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
    if (closed) return undefined
    closed = true
    const pending = openingTask
    openingTask = undefined
    try { dbHandle?.db.close() } catch {}
    dbHandle = undefined
    if (pending) {
      return pending.then(() => {
        try { dbHandle?.db.close() } catch {}
        dbHandle = undefined
      }, () => {})
    }
    return undefined
  }

  return {
    indexPath,
    clock,
    eventsBackwards,
    partIndex,
    searchOwnChat,
    latestOwnChat,
    aroundOwnChat,
    recallToolOutput,
    hasIndexedSession,
    forgetChatIndexSession,
    evidence: (sessionId, throughSeq) => readSessionEvidence(ctx, sessionId, throughSeq),
    close,
  }
}
