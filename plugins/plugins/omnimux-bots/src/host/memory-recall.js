/**
 * Static prompt section (`omnimux-bot-memory` @ order 10320) and 4-layer `agent/pre-step`
 * memory injection (snapshot + delta + BM25 topic recall + `WINDOW_SHARE = 0.02` cap)
 * for OmniMux Bots.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { REPLY_KIND } from '../vendor/context-pack.js'
import {
  MAIN,
  WINDOW_SHARE,
  entryId,
  fitWindow,
  isExpired,
  parseMemory,
  promptEntry,
  splitMeta,
  topicAbout,
} from '../vendor/memory-entries.js'
import {
  GROUP_HEADING,
  GROUP_MEMORY_SOURCE,
  MEMORY_RECALL_SOURCE,
  MEMORY_UPDATE_SOURCE,
  OWN_HEADING,
  OWN_MEMORY_SOURCE,
  RECALL_HEADING,
  RECALL_NOTE,
  UPDATE_HEADING,
  UPDATE_NOTE,
  groupNote,
  memoryRules,
  teamRule,
} from '../vendor/memory-copy.js'
import { read as readPending } from '../vendor/memory-pending.js'
import { pickRecalled, rankEntries } from '../vendor/memory-search.js'
import { estimateTokens, linesFor } from '../vendor/steward.js'
import { isActiveTask } from '../vendor/threads.js'
import { splitRef } from './context-runtime.js'
import { textOf } from './delivery.js'
import { TEAM_SCOPE, sanitizeFolderId } from './memory-store.js'

const WINDOW_CACHE_MS = 10 * 60_000
const AUTO_RECALL_MAX_ITEMS = 5
const AUTO_RECALL_MAX_CHARS = 3_000
const AUTO_RECALL_QUERY_CAP = 2_000
const UPDATE_MAX_ROWS = 20
const UPDATE_MAX_CHARS = 4_000
const SNAPSHOT_PRUNE_INTERVAL_MS = 30 * 60_000
const OMITTED_ENTRIES_MARKER = 'more entries are saved here; omnimux_bot_recall finds them.'
const textFingerprint = text => createHash('sha256').update(String(text ?? '').trim()).digest('hex').slice(0, 12)
const shownKeyOf = (scope, id, text) => `${scope}|${id}|${textFingerprint(text)}`

const GROUP_ROUND_START_RE = /This round so far[^\n]*:\n/g
const GROUP_ROUND_EMPTY_RE = /(?:^|\n\n)Nothing new in this round since your last message\.(?:\n\n|$)/
const GROUP_ROUND_END_RE = /\n\n(?:Conversations the user referenced in this round:|Still at work on |Members answer this message |Called together with you:|Also in this round:|Reply with your message for the group|Reply for the group)/

function buildUserContextMessage(text, source) {
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source }
}

function isCommittedInEpoch(msg, epoch) {
  if (msg?.source?.pending === true || msg?.source?.failed === true) return false
  return epoch === 0 ? true : (msg.source?.epoch ?? 0) >= epoch
}

function isRecallTriggerMessage(msg) {
  if (msg?.role !== 'user') return false
  const kind = msg.source?.kind
  if (kind === 'user' || kind === 'schedule' || kind === REPLY_KIND) return true
  if (kind !== 'bot' && kind !== 'omnimux-bots') return false
  if (msg.source?.handoff === true) return false
  return msg.source?.role !== 'kickoff' && msg.source?.role !== 'task-handoff'
}

function extractRecallQuery(msg, isGroup) {
  let raw = textOf(msg.content)
  if (!raw.trim()) return ''
  if (msg.source?.kind === REPLY_KIND) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed?.kind === 'answer_to_pending_handoff') return ''
      const pieces = []
      for (const q of parsed?.questions ?? []) if (typeof q?.question === 'string') pieces.push(q.question)
      for (const a of parsed?.answers ?? []) {
        if (Array.isArray(a?.selected)) pieces.push(...a.selected)
        if (typeof a?.custom === 'string') pieces.push(a.custom)
      }
      if (pieces.length > 0) raw = pieces.join(' ')
    } catch {}
  }
  if (isGroup) {
    let lastMatch
    for (const m of raw.matchAll(GROUP_ROUND_START_RE)) lastMatch = m
    if (lastMatch) {
      const tail = raw.slice(lastMatch.index + lastMatch[0].length)
      const endMatch = GROUP_ROUND_END_RE.exec(tail)
      raw = (endMatch ? tail.slice(0, endMatch.index) : tail).trim()
    } else if (GROUP_ROUND_EMPTY_RE.test(raw)) {
      return ''
    }
  }
  if (raw.length <= AUTO_RECALL_QUERY_CAP) return raw
  const head = Math.ceil(AUTO_RECALL_QUERY_CAP * 0.6)
  const tail = AUTO_RECALL_QUERY_CAP - head
  return `${raw.slice(0, head)}\n${raw.slice(-tail)}`
}

export function createMemoryRecall(rt, store, contextRuntime, { reviewOn, resolveModelForBot, tagOf, roomIdOf }) {
  const { ctx, config = {} } = rt
  const {
    root,
    mainJournalPath,
    ownScope,
    groupScope,
    dirOf,
    scopeKey,
    writesTeam,
    mainEntries,
    recallEntries,
    recover,
    writeFileAtomicSync,
    readTailCache,
    botJournalPaths,
    readAllJournalRows,
    recentJournalSlice,
    cursorBeforeRead,
  } = store

  const today = () => new Intl.DateTimeFormat('en-CA', {
    ...(config.timeZone ? { timeZone: config.timeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(Date.now())

  const usableByBot = new Map()
  async function noteWindow(bot, sessionId) {
    const modelRef = await resolveModelForBot(bot).catch(() => undefined)
    const parsedRoute = splitRef(modelRef)
    if (!parsedRoute) {
      usableByBot.delete(bot.id)
      return
    }
    const sid = sessionId ?? rt.chatOf?.(bot.id) ?? bot.id
    const res = await contextRuntime.resolveWindow(sid, { route: parsedRoute, cacheMs: WINDOW_CACHE_MS }).catch(() => undefined)
    if (!res || res.source === 'default' || !(res.window > 0)) {
      usableByBot.delete(bot.id)
      return
    }
    usableByBot.set(bot.id, linesFor({ window: res.window, reserve: res.reserve, inputCeiling: res.inputCeiling }).usable)
  }

  const windowUsable = bot => usableByBot.get(bot.id)
  const windowTokenCap = (bot) => {
    const u = usableByBot.get(bot.id)
    return u === undefined ? undefined : Math.floor(u * WINDOW_SHARE)
  }

  function formatBoundedEntries(file, topicLines, budget) {
    const day = today()
    const active = file.entries.filter(e => !isExpired(e, day))
    const omittedEntriesLine = n => `(${n} ${OMITTED_ENTRIES_MARKER})`
    const buildOmittedTopics = count => (
      `(${count} more ${count === 1 ? 'topic is' : 'topics are'} saved here; call omnimux_bot_recall with no arguments to list them.)`
    )

    if (budget === undefined) {
      const renderedEntries = active.length > 0 ? active.map(promptEntry) : ['(nothing saved yet)']
      return [...renderedEntries, ...topicLines]
    }
    const allTopicsTokens = topicLines.reduce((acc, line) => acc + estimateTokens(line) + 1, 0)
    const headTopicName = topicLines.length === 0 ? '' : topicLines[0].replace(/: .+$/, '')
    const minimumTopicFloor = topicLines.length === 0
      ? 0
      : Math.min(
          allTopicsTokens,
          estimateTokens(headTopicName) + 1 + (topicLines.length > 1 ? estimateTokens(buildOmittedTopics(topicLines.length - 1)) + 1 : 0),
        )
    const reservedForTopics = topicLines.length === 0
      ? 0
      : Math.min(allTopicsTokens, Math.min(Math.floor(budget * 0.5), Math.max(Math.floor(budget * 0.25), minimumTopicFloor)))
    const entryBudget = Math.max(0, budget - reservedForTopics)

    let { shown, left } = fitWindow(active, entryBudget, estimateTokens)
    if (left > 0) {
      const reserveNote = estimateTokens(omittedEntriesLine(active.length)) + 1
      const refit = fitWindow(active, Math.max(0, entryBudget - reserveNote), estimateTokens)
      shown = refit.shown
      left = refit.left
    }
    const outputLines = shown.map(promptEntry)
    if (left > 0) outputLines.push(omittedEntriesLine(left))
    if (active.length === 0) outputLines.push('(nothing saved yet)')

    let renderedTopics = 0
    for (let idx = 0; idx < topicLines.length; idx += 1) {
      const fullTopic = topicLines[idx]
      const bareTopic = fullTopic.replace(/: .+$/, '')
      const remaining = topicLines.length - (idx + 1)
      const tailNote = remaining > 0 ? [buildOmittedTopics(remaining)] : []
      const canFull = estimateTokens([...outputLines, fullTopic, ...tailNote].join('\n')) <= budget
      const canBare = bareTopic !== fullTopic && estimateTokens([...outputLines, bareTopic, ...tailNote].join('\n')) <= budget
      if (!canFull && !canBare) break
      outputLines.push(canFull ? fullTopic : bareTopic)
      renderedTopics += 1
    }
    const hiddenTopics = topicLines.length - renderedTopics
    if (hiddenTopics > 0) {
      const trailer = buildOmittedTopics(hiddenTopics)
      if (estimateTokens([...outputLines, trailer].join('\n')) <= budget) outputLines.push(trailer)
    }
    return outputLines
  }

  function safeReadTopicLines(scope) {
    try {
      const folder = dirOf(scope)
      const topicFiles = readdirSync(folder)
        .filter(f => f.endsWith('.md') && f !== MAIN)
        .map(f => f.slice(0, -3))
        .sort()
      return {
        lines: topicFiles.map((topicName) => {
          const about = scope.kind === 'team'
            ? ''
            : topicAbout(parseMemory(readFileSync(join(folder, `${topicName}.md`), 'utf8')))
          return `Topic [[${topicName}]]${about ? `: ${about}` : ''}`
        }),
      }
    } catch (err) {
      return err?.code === 'ENOENT' ? { lines: [] } : { lines: [], failed: true }
    }
  }

  function safeReadMain(filePath) {
    try {
      return { text: readFileSync(filePath, 'utf8') }
    } catch (err) {
      if (err?.code === 'ENOENT') return { text: '' }
      rt.warn('omnimux-bots: unreadable memory file %s: %s', filePath, err)
      return { text: '', failed: `(this memory could not be read: ${err?.code ?? err?.name ?? 'error'})` }
    }
  }

  function buildOwnBody(bot) {
    const botScope = ownScope(bot.id)
    const ownMain = safeReadMain(join(dirOf(botScope), MAIN))
    const teamMain = safeReadMain(join(dirOf(TEAM_SCOPE), MAIN))
    const ownTopics = safeReadTopicLines(botScope)
    const teamTopics = safeReadTopicLines(TEAM_SCOPE)
    const cap = windowTokenCap(bot)
    const ownBlock = ownMain.failed ? [ownMain.failed] : formatBoundedEntries(parseMemory(ownMain.text), ownTopics.lines, cap)
    const teamBlock = teamMain.failed ? [teamMain.failed] : formatBoundedEntries(parseMemory(teamMain.text), teamTopics.lines, cap)
    return {
      text: [
        OWN_HEADING,
        ...ownBlock,
        '',
        '## Team memory, shared by every Bot (team/MEMORY.md)',
        ...teamBlock,
      ].join('\n'),
      failed: Boolean(ownMain.failed || teamMain.failed || ownTopics.failed || teamTopics.failed),
    }
  }

  function buildGroupBody(roomId, bot) {
    const scope = groupScope(roomId)
    const grpMain = safeReadMain(join(dirOf(scope), MAIN))
    const grpTopics = safeReadTopicLines(scope)
    const cap = windowTokenCap(bot)
    const lines = grpMain.failed ? [grpMain.failed] : formatBoundedEntries(parseMemory(grpMain.text), grpTopics.lines, cap)
    return {
      text: [GROUP_HEADING, groupNote(reviewOn), '', ...lines].join('\n'),
      failed: Boolean(grpMain.failed || grpTopics.failed),
    }
  }

  function buildRulesHeader(bot) {
    return [
      '# Your memory',
      memoryRules(reviewOn),
      teamRule(rt.isMain(bot.id), writesTeam(bot.id), rt.isPrivate(bot.id)),
    ].join('\n')
  }

  function checkPendingState() {
    try {
      return { pending: readPending(root) !== undefined }
    } catch (err) {
      rt.warn('omnimux-bots: %s', err?.message ?? err)
      return { failed: true }
    }
  }

  const frozenSections = new Map()
  const cachedOwnSnapshots = new Map()
  const seenTimeMap = new Map()
  const seenIdsMap = new Map()
  const groupSeenMap = new Map()
  const snapFile = sid => join(root, 'snapshots', `${sanitizeFolderId(sid)}.md`)
  const seenFile = sid => join(root, 'snapshots', `${sanitizeFolderId(sid)}.seen`)

  function readSeenTime(sid) {
    if (seenTimeMap.has(sid)) return seenTimeMap.get(sid)
    try {
      const stamp = readFileSync(seenFile(sid), 'utf8').trim()
      if (stamp) seenTimeMap.set(sid, stamp)
      return stamp || undefined
    } catch {
      return undefined
    }
  }

  function persistSeen(sid, time, ids) {
    const priorTime = seenTimeMap.get(sid)
    seenTimeMap.set(sid, time)
    if (ids !== undefined) seenIdsMap.set(sid, new Set(ids))
    else if (priorTime !== time) seenIdsMap.delete(sid)
    if (rt.readOnly() !== undefined) return
    try {
      writeFileAtomicSync(seenFile(sid), time)
    } catch (err) {
      rt.warn('omnimux-bots: memory place for %s not saved: %s', sid, err)
    }
  }

  function sectionFor(sessionId) {
    if (!sessionId) return ''
    const bot = rt.botOf(rt.selfOf(sessionId))
    if (!bot) return ''
    const rulesTxt = memoryRules(reviewOn)
    const teamTxt = teamRule(rt.isMain(bot.id), writesTeam(bot.id), rt.isPrivate(bot.id))
    const matchesCurrentRules = txt => (
      (txt.includes(OWN_HEADING) || txt.includes(GROUP_HEADING))
      && txt.includes(rulesTxt)
      && txt.includes(teamTxt)
    )

    const memCached = frozenSections.get(sessionId)
    if (memCached && matchesCurrentRules(memCached)) return memCached
    const snapshotPath = snapFile(sessionId)
    if (existsSync(snapshotPath)) {
      const disk = safeReadMain(snapshotPath)
      if (disk.text && matchesCurrentRules(disk.text)) {
        if (!disk.failed) frozenSections.set(sessionId, disk.text)
        return disk.text
      }
    }
    return buildRulesHeader(bot)
  }

  function renewMemory(sessionId) {
    if (!sessionId) return
    frozenSections.delete(sessionId)
    cachedOwnSnapshots.delete(sessionId)
    seenTimeMap.delete(sessionId)
    seenIdsMap.delete(sessionId)
    groupSeenMap.delete(sessionId)
    try { unlinkSync(snapFile(sessionId)) } catch {}
    try { unlinkSync(seenFile(sessionId)) } catch {}
  }

  function pruneSnapshots() {
    if (rt.readOnly() !== undefined || rt.hasLoaded?.() === false) return 0
    const liveSanitized = new Set()
    const liveIds = new Set()
    const track = (sid) => {
      if (typeof sid === 'string' && sid.length > 0) {
        liveSanitized.add(sanitizeFolderId(sid))
        liveIds.add(sid)
      }
    }
    for (const map of [rt.chatOwners, rt.groupOwners, rt.roomOwners, rt.taskOwners, rt.live]) {
      for (const sid of map?.keys?.() ?? []) track(sid)
    }
    for (const entry of rt.state?.retiredParts ?? []) track(entry?.sessionId)
    for (const bot of Object.values(rt.state?.bots ?? {})) {
      track(bot.id)
      track(rt.chatOf(bot.id))
      for (const task of bot.tasks ?? []) {
        if (isActiveTask(task)) track(task.sessionId)
      }
    }
    for (const room of Object.values(rt.state?.rooms ?? {})) {
      track(rt.sessionOfRoom?.(room))
      for (const sid of Object.values(room.sessions ?? {})) track(sid)
    }
    for (const [oldSid, sw] of Object.entries(rt.state?.switching ?? {})) {
      track(oldSid)
      track(sw?.next)
    }
    contextRuntime.prune(liveIds)
    rt.pruneLocalAgentSessions?.(liveIds)

    const snapDir = join(root, 'snapshots')
    let entries = []
    try { entries = readdirSync(snapDir) } catch {}
    let removed = 0
    for (const name of entries) {
      if (!name.endsWith('.md') && !name.endsWith('.seen')) continue
      const stem = name.endsWith('.md') ? name.slice(0, -3) : name.slice(0, -5)
      if (liveSanitized.has(stem)) continue
      try {
        unlinkSync(join(snapDir, name))
        removed += 1
      } catch {}
    }
    for (const map of [frozenSections, cachedOwnSnapshots, seenTimeMap, seenIdsMap, groupSeenMap]) {
      for (const sid of map.keys()) {
        if (!liveSanitized.has(sanitizeFolderId(sid))) map.delete(sid)
      }
    }
    return removed
  }

  function freshMemoryView(sessionId) {
    if (sessionId === undefined) return undefined
    const bot = rt.botOf(rt.selfOf(sessionId))
    if (!bot) return undefined
    const pend = checkPendingState()
    if (pend.pending || pend.failed) return undefined

    const diskPath = snapFile(sessionId)
    const legacy = frozenSections.get(sessionId) ?? (existsSync(diskPath) ? safeReadMain(diskPath).text : '')
    const rules = memoryRules(reviewOn)
    const team = teamRule(rt.isMain(bot.id), writesTeam(bot.id), rt.isPrivate(bot.id))
    const hasLegacy = legacy.includes(OWN_HEADING) && legacy.includes(rules) && legacy.includes(team)

    const roomId = roomIdOf(sessionId)
    const isMember = roomId !== undefined && (rt.roomOf(roomId)?.members ?? []).includes(bot.id)
    const cursor = cursorBeforeRead(new Set([scopeKey(ownScope(bot.id)), scopeKey(TEAM_SCOPE)]), botJournalPaths(bot.id))
    const ownBody = buildOwnBody(bot)
    if (ownBody.failed) return undefined

    let groupText
    let groupCursor
    if (isMember) {
      groupCursor = cursorBeforeRead(new Set([scopeKey(groupScope(roomId))]), [mainJournalPath])
      const grp = buildGroupBody(roomId, bot)
      if (grp.failed) return undefined
      groupText = grp.text
    }

    const legacyFull = hasLegacy ? `${buildRulesHeader(bot)}\n\n${ownBody.text}` : undefined
    if (rt.readOnly() === undefined) {
      try {
        if (legacyFull !== undefined) writeFileAtomicSync(diskPath, legacyFull)
        persistSeen(sessionId, cursor.time, cursor.ids)
      } catch (err) {
        rt.warn('omnimux-bots: memory snapshot for %s not saved: %s', bot.name, err)
      }
    }
    if (groupCursor) groupSeenMap.set(sessionId, groupCursor)
    cachedOwnSnapshots.set(sessionId, ownBody.text)
    if (legacyFull !== undefined) frozenSections.set(sessionId, legacyFull)
    return {
      previous: hasLegacy ? legacy : undefined,
      own: legacyFull ?? ownBody.text,
      ...(groupText !== undefined ? { group: groupText } : {}),
    }
  }

  function buildOwnSnapshotMsg(agent, bot, decision, readHistory) {
    if (sectionFor(agent.id).includes(OWN_HEADING)) return undefined
    const epoch = contextRuntime.epochOf(agent.id)
    if (decision.messages.some(m => m?.source?.kind === OWN_MEMORY_SOURCE && isCommittedInEpoch(m, epoch))) return undefined
    if (readHistory().some(m => m?.source?.kind === OWN_MEMORY_SOURCE && isCommittedInEpoch(m, epoch))) return undefined

    const pend = checkPendingState()
    if (pend.pending || pend.failed) {
      if (pend.pending) void recover().catch(err => rt.warn('omnimux-bots: memory recovery failed: %s', err?.message ?? err))
      const msg = 'Memory is unavailable until its pending change has been recovered. Use omnimux_bot_recall after recovery.'
      return buildUserContextMessage(msg, {
        kind: OWN_MEMORY_SOURCE,
        form: 'snapshot',
        epoch,
        pending: true,
        sections: [{ name: OWN_MEMORY_SOURCE, text: msg }],
      })
    }

    const cursor = cursorBeforeRead(new Set([scopeKey(ownScope(bot.id)), scopeKey(TEAM_SCOPE)]), botJournalPaths(bot.id))
    const body = buildOwnBody(bot)
    if (!body.failed) {
      cachedOwnSnapshots.set(agent.id, body.text)
      persistSeen(agent.id, cursor.time, cursor.ids)
    }
    return buildUserContextMessage(body.text, {
      kind: OWN_MEMORY_SOURCE,
      form: 'snapshot',
      epoch,
      ...(body.failed ? { failed: true } : { watermark: { time: cursor.time, ids: [...cursor.ids] } }),
      sections: [{ name: OWN_MEMORY_SOURCE, text: body.text }],
    })
  }

  function buildGroupSnapshotMsg(agent, roomId, bot, decision, readHistory) {
    const curEpoch = contextRuntime.epochOf(agent.id)
    if (sectionFor(agent.id).includes(GROUP_HEADING)) return undefined
    const alreadyInjected = list => list.some(m => m?.source?.kind === GROUP_MEMORY_SOURCE && isCommittedInEpoch(m, curEpoch))
    if (alreadyInjected(decision.messages) || alreadyInjected(readHistory())) return undefined

    const pendingState = checkPendingState()
    if (pendingState.pending || pendingState.failed) {
      if (pendingState.pending) void recover().catch(err => rt.warn('omnimux-bots: memory recovery failed: %s', err?.message ?? err))
      return undefined
    }
    const readStamp = cursorBeforeRead(new Set([scopeKey(groupScope(roomId))]), [mainJournalPath])
    const body = buildGroupBody(roomId, bot)
    if (body.failed) return undefined
    groupSeenMap.set(agent.id, readStamp)
    return buildUserContextMessage(body.text, {
      kind: GROUP_MEMORY_SOURCE,
      form: 'snapshot',
      epoch: curEpoch,
      watermark: { time: readStamp.time, ids: [...readStamp.ids] },
      sections: [{ name: GROUP_MEMORY_SOURCE, text: body.text }],
    })
  }

  function rowAfterCursor(row, cursor) {
    if (row.time > cursor.time) return true
    return cursor.ids !== undefined && row.time === cursor.time && !cursor.ids.has(row.id)
  }

  function advanceCursor(cursor, rows) {
    let stampTime = cursor.time
    let stampIds = cursor.ids ? new Set(cursor.ids) : undefined
    for (const row of rows) {
      if (row.time > stampTime) {
        stampTime = row.time
        stampIds = new Set([row.id])
      } else if (row.time === stampTime && stampIds) {
        stampIds.add(row.id)
      }
    }
    return { time: stampTime, ids: stampIds }
  }

  function extractRowDeltas(row, day) {
    const items = row.mainChanges ?? (row.file === MAIN && (row.op === 'add' || row.op === 'remove' || row.op === 'replace') ? [row] : [])
    const stripBullet = raw => splitMeta(String(raw ?? '').replace(/^\s*[-*]\s+/, ''))
    const out = []
    for (const ch of items) {
      const beforeMeta = stripBullet(ch.before)
      const afterMeta = stripBullet(ch.after)
      const prevTxt = isExpired(beforeMeta, day) ? '' : beforeMeta.text
      const nextTxt = isExpired(afterMeta, day) ? '' : afterMeta.text
      if (prevTxt === nextTxt) continue
      const opKind = prevTxt === '' ? 'add' : (nextTxt === '' ? 'remove' : 'replace')
      const id = nextTxt !== '' ? entryId(afterMeta) : undefined
      out.push({ ...row, op: opKind, before: prevTxt, after: nextTxt, ...(id ? { entryId: id } : {}) })
    }
    return out
  }

  function buildDeltaUpdateMsg(agent, bot, roomId, { groupRefreshed = false, readHistory }) {
    const sid = agent.id
    const own = ownScope(bot.id)
    const scopeKeys = new Set([scopeKey(own), scopeKey(TEAM_SCOPE)])
    if (roomId !== undefined) scopeKeys.add(scopeKey(groupScope(roomId)))
    const journalPaths = botJournalPaths(bot.id)

    let seenStamp = readSeenTime(sid)
    let seenIdSet = seenIdsMap.get(sid)
    if (seenStamp === undefined || seenIdSet === undefined) {
      const latestMsg = readHistory().findLast(m => (
        (m?.source?.kind === OWN_MEMORY_SOURCE && typeof m?.source?.watermark?.time === 'string')
        || (m?.source?.kind === MEMORY_UPDATE_SOURCE && typeof m?.source?.ownWatermark?.time === 'string')
      ))
      const wm = latestMsg?.source?.kind === MEMORY_UPDATE_SOURCE ? latestMsg.source.ownWatermark : latestMsg?.source?.watermark
      if (typeof wm?.time === 'string') {
        if (seenStamp === undefined) {
          seenStamp = wm.time
          seenTimeMap.set(sid, seenStamp)
        }
        if (seenIdSet === undefined && wm.time === seenStamp && Array.isArray(wm.ids)) {
          seenIdSet = new Set(wm.ids)
          seenIdsMap.set(sid, seenIdSet)
        }
      }
    }
    if (seenStamp === undefined) {
      const initial = cursorBeforeRead(scopeKeys, journalPaths)
      persistSeen(sid, initial.time, initial.ids)
      return undefined
    }

    try {
      for (const p of journalPaths) readTailCache(p)
    } catch (err) {
      rt.warn('omnimux-bots: memory update for %s not read: %s', bot.name, err?.message ?? err)
      return undefined
    }

    const baseCursor = { time: seenStamp, ids: seenIdSet }
    let gCursor
    if (roomId !== undefined) {
      gCursor = groupSeenMap.get(sid)
      if (!gCursor) {
        const latestGrp = readHistory().findLast(m => (
          (m?.source?.kind === GROUP_MEMORY_SOURCE && typeof m?.source?.watermark?.time === 'string')
          || (m?.source?.kind === MEMORY_UPDATE_SOURCE && typeof m?.source?.groupWatermark?.time === 'string')
        ))
        const wm = latestGrp?.source?.kind === MEMORY_UPDATE_SOURCE ? latestGrp.source.groupWatermark : latestGrp?.source?.watermark
        if (typeof wm?.time === 'string') {
          gCursor = { time: wm.time, ids: new Set(Array.isArray(wm.ids) ? wm.ids : []) }
          groupSeenMap.set(sid, gCursor)
        }
      }
    }

    const earliest = (gCursor && gCursor.time < baseCursor.time) ? gCursor.time : baseCursor.time
    const rows = recentJournalSlice(scopeKeys, journalPaths, earliest)
    const matched = rows.filter((r) => {
      if (!scopeKeys.has(r.scope) || r.session === sid) return false
      if (r.scope.startsWith('group:')) {
        return groupRefreshed ? Boolean(gCursor && rowAfterCursor(r, gCursor)) : rowAfterCursor(r, gCursor ?? baseCursor)
      }
      return rowAfterCursor(r, baseCursor)
    })

    const day = today()
    const deltas = matched.flatMap(r => extractRowDeltas(r, day))
    if (deltas.length === 0) return undefined

    const ownTeamMatched = matched.filter(r => !r.scope.startsWith('group:'))
    const groupMatched = matched.filter(r => r.scope.startsWith('group:'))
    const nextGroup = (groupMatched.length > 0 && gCursor) ? advanceCursor(gCursor, groupMatched) : undefined
    const nextBase = advanceCursor(baseCursor, gCursor ? ownTeamMatched : matched)

    const scopeLabel = r => (r.scope === 'team' ? 'team memory' : (r.scope.startsWith('group:') ? 'group memory' : 'your memory'))
    const actorDesc = r => (r.actor === 'user' ? 'the user' : (r.actor === bot.id ? (r.auto ? 'the memory review' : 'you, elsewhere') : r.actorName))
    const formatted = deltas.map((d) => {
      const line = d.op === 'add'
        ? `- Added to ${scopeLabel(d)} by ${actorDesc(d)}: ${d.after}`
        : d.op === 'remove'
          ? `- Removed from ${scopeLabel(d)} by ${actorDesc(d)}: ${d.before}`
          : `- Changed in ${scopeLabel(d)} by ${actorDesc(d)}: "${d.before}" is now "${d.after}"`
      return { row: d, line }
    })

    const kept = []
    const keptRows = []
    let chars = 0
    for (const item of formatted.slice(-UPDATE_MAX_ROWS).reverse()) {
      if (chars + item.line.length > UPDATE_MAX_CHARS) break
      chars += item.line.length
      kept.unshift(item.line)
      keptRows.unshift(item.row)
    }
    const omittedCount = formatted.length - kept.length
    const bodyText = [
      UPDATE_HEADING,
      UPDATE_NOTE,
      '',
      ...(omittedCount > 0 ? [`(${omittedCount} earlier changes are not listed; omnimux_bot_recall finds what is saved.)`] : []),
      ...kept,
    ].join('\n')

    if (nextGroup) groupSeenMap.set(sid, nextGroup)
    persistSeen(sid, nextBase.time, nextBase.ids)

    const epoch = contextRuntime.epochOf(sid)
    const updatedShownKeys = [...new Set(
      keptRows
        .filter(change => change.entryId && change.after)
        .map(change => shownKeyOf(change.scope, change.entryId, change.after)),
    )]

    return buildUserContextMessage(bodyText, {
      kind: MEMORY_UPDATE_SOURCE,
      form: 'snapshot',
      epoch,
      ...(updatedShownKeys.length > 0 ? { shownKeys: updatedShownKeys } : {}),
      ownWatermark: { time: nextBase.time, ...(nextBase.ids ? { ids: [...nextBase.ids] } : {}) },
      ...(nextGroup ? { groupWatermark: { time: nextGroup.time, ...(nextGroup.ids ? { ids: [...nextGroup.ids] } : {}) } } : {}),
      sections: [{ name: MEMORY_UPDATE_SOURCE, text: bodyText }],
    })
  }

  function findOmittedMainEntries(scope, bot, snapText) {
    if (typeof snapText !== 'string' || !snapText.includes(OMITTED_ENTRIES_MARKER)) return []
    const tag = tagOf(scope, bot.id)
    const sk = scopeKey(scope)
    return mainEntries(scope)
      .filter((e) => {
        const id = entryId(e)
        return !snapText.includes(`[${id}]`) && !snapText.includes(`[${id} `)
      })
      .map(e => ({ ...e, tag, scopeKey: sk }))
  }

  function buildAutoRecallMsg(agent, bot, roomId, decision, front, readHistory) {
    if (rt.state?.prefs?.memoryAutoRecall === false) return undefined
    const triggerMsg = decision.messages.findLast(isRecallTriggerMessage)
    const query = triggerMsg ? extractRecallQuery(triggerMsg, roomId !== undefined) : ''
    if (!query.trim()) return undefined

    const epoch = contextRuntime.epochOf(agent.id)
    const history = readHistory()
    const shownKeys = new Set()
    const legacyShown = []
    for (const m of [...history, ...front, ...decision.messages]) {
      if (m?.source?.kind !== MEMORY_RECALL_SOURCE && m?.source?.kind !== MEMORY_UPDATE_SOURCE) continue
      if (epoch !== 0 && (m.source?.epoch ?? 0) < epoch) continue
      if (Array.isArray(m.source?.shownKeys)) {
        for (const key of m.source.shownKeys) shownKeys.add(key)
      } else if (Array.isArray(m.source?.ids) && m.source.ids.length > 0) {
        const sectionTexts = Array.isArray(m.source?.sections)
          ? m.source.sections.map(s => (typeof s?.text === 'string' ? s.text : '')).join('\n')
          : ''
        const lines = `${textOf(m.content)}\n${sectionTexts}`
          .split(/\r?\n/)
          .filter(line => line.startsWith('- ('))
        legacyShown.push({ ids: new Set(m.source.ids), lines })
      }
    }

    const own = ownScope(bot.id)
    const scopes = [own, ...(roomId !== undefined ? [groupScope(roomId)] : []), TEAM_SCOPE]
    let candidates
    try {
      candidates = scopes.flatMap((sc) => {
        const tag = tagOf(sc, bot.id)
        const sk = scopeKey(sc)
        return recallEntries(sc).map(e => ({ ...e, tag, scopeKey: sk }))
      })
      const ownMsg = [...history, ...front, ...decision.messages].findLast(m => (
        m?.source?.kind === OWN_MEMORY_SOURCE && m.source?.pending !== true && m.source?.failed !== true
      ))
      const ownSnap = ownMsg
        ? textOf(ownMsg.content)
        : (cachedOwnSnapshots.get(agent.id) ?? frozenSections.get(agent.id) ?? (existsSync(snapFile(agent.id)) ? safeReadMain(snapFile(agent.id)).text : ''))
      if (ownSnap.includes(OMITTED_ENTRIES_MARKER)) {
        const teamIdx = ownSnap.indexOf('## Team memory')
        const ownPart = teamIdx === -1 ? ownSnap : ownSnap.slice(0, teamIdx)
        const teamPart = teamIdx === -1 ? '' : ownSnap.slice(teamIdx)
        candidates.push(...findOmittedMainEntries(own, bot, ownPart), ...findOmittedMainEntries(TEAM_SCOPE, bot, teamPart))
      }
      if (roomId !== undefined) {
        const grpMsg = [...history, ...front, ...decision.messages].findLast(m => m?.source?.kind === GROUP_MEMORY_SOURCE)
        const grpSnap = grpMsg ? textOf(grpMsg.content) : ''
        if (grpSnap.includes(OMITTED_ENTRIES_MARKER)) {
          candidates.push(...findOmittedMainEntries(groupScope(roomId), bot, grpSnap))
        }
      }
    } catch (err) {
      rt.warn('omnimux-bots: memory recall for %s not read: %s', bot.name, err?.message ?? err)
      return undefined
    }

    const day = today()
    const openCandidates = candidates.filter((e) => {
      if (isExpired(e, day)) return false
      const id = entryId(e)
      const prefix = `- (${e.tag} / ${e.file.topic ?? MAIN}) `
      const matchesLegacyLine = (line) => {
        if (!line.startsWith(prefix)) return false
        const body = line.slice(prefix.length)
        if (body === e.text) return true
        if (body === `${e.text} [${id}]`) return true
        return body.startsWith(`${e.text} [${id} `) && body.endsWith(']')
      }
      if (legacyShown.some(item => item.ids.has(id) && item.lines.some(matchesLegacyLine))) return false
      return !shownKeys.has(shownKeyOf(e.scopeKey, id, e.text))
    })
    const picked = []
    let chars = 0
    for (const { entry } of pickRecalled(rankEntries(openCandidates, query), AUTO_RECALL_MAX_ITEMS, query)) {
      const line = `- (${entry.tag} / ${entry.file.topic ?? MAIN}) ${promptEntry(entry).slice(2)}`
      if (chars + line.length > AUTO_RECALL_MAX_CHARS) break
      chars += line.length
      const id = entryId(entry)
      picked.push({ line, id, shownKey: shownKeyOf(entry.scopeKey, id, entry.text) })
    }
    if (picked.length === 0) return undefined

    const text = [RECALL_HEADING, RECALL_NOTE, '', ...picked.map(p => p.line)].join('\n')
    return buildUserContextMessage(text, {
      kind: MEMORY_RECALL_SOURCE,
      form: 'snapshot',
      epoch,
      ids: picked.map(p => p.id),
      shownKeys: picked.map(p => p.shownKey),
      sections: [{ name: MEMORY_RECALL_SOURCE, text }],
    })
  }

  const disposers = []
  const registerContext = typeof ctx?.systemPrompt?.context === 'function'
    ? ctx.systemPrompt.context.bind(ctx.systemPrompt)
    : (typeof ctx?.systemPrompt?.section === 'function' ? ctx.systemPrompt.section.bind(ctx.systemPrompt) : null)
  if (registerContext) {
    const offContext = registerContext({
      name: 'omnimux-bot-memory',
      order: 10320,
      interpolate: false,
      text: context => sectionFor(context?.agent?.id),
    })
    if (typeof offContext === 'function') disposers.push(offContext)
  }

  if (typeof ctx?.on === 'function') {
    const offPreStep = ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const decision = await next()
      if (decision?.kind === 'reject' || signal?.aborted || !Array.isArray(decision?.messages)) return decision
      await rt.load()
      const roomId = roomIdOf(agent?.id)
      const bot = rt.botOf(rt.selfOf(agent?.id))
      if (!bot) return decision
      await noteWindow(bot, agent.id)
      const isMember = roomId !== undefined && (rt.roomOf(roomId)?.members ?? []).includes(bot.id)

      let historyCache
      const readHistory = () => {
        if (historyCache === undefined) {
          try { historyCache = agent.session?.deriveMessages?.() ?? [] } catch { historyCache = [] }
        }
        return historyCache
      }

      const front = []
      const ownSnap = buildOwnSnapshotMsg(agent, bot, decision, readHistory)
      if (ownSnap) front.push(ownSnap)
      const grpSnap = isMember ? buildGroupSnapshotMsg(agent, roomId, bot, decision, readHistory) : undefined
      if (grpSnap) front.push(grpSnap)

      const ownBlocked = ownSnap?.source?.pending === true || ownSnap?.source?.failed === true
      const delta = ownBlocked
        ? undefined
        : buildDeltaUpdateMsg(agent, bot, isMember ? roomId : undefined, {
            groupRefreshed: grpSnap !== undefined,
            readHistory,
          })
      if (delta) front.push(delta)

      const recalled = buildAutoRecallMsg(agent, bot, isMember ? roomId : undefined, decision, front, readHistory)
      if (recalled) front.push(recalled)

      return front.length === 0 ? decision : { ...decision, messages: [...front, ...decision.messages] }
    })
    if (typeof offPreStep === 'function') disposers.push(offPreStep)
  }

  let closed = false
  let pruneTimer
  if (config.memoryPruneSnapshots !== false) {
    pruneTimer = setInterval(() => {
      if (!closed) pruneSnapshots()
    }, config.memoryPruneSnapshotsMs ?? SNAPSHOT_PRUNE_INTERVAL_MS)
    pruneTimer.unref?.()
  }

  return {
    today,
    noteWindow,
    windowUsable,
    windowTokenCap,
    renewMemory,
    freshMemoryView,
    pruneSnapshots,
    clearWindowForBot: id => usableByBot.delete(id),
    close() {
      if (closed) return
      closed = true
      if (pruneTimer !== undefined) {
        clearInterval(pruneTimer)
        pruneTimer = undefined
      }
      for (const dispose of disposers.splice(0)) {
        try { dispose() } catch {}
      }
    },
  }
}
