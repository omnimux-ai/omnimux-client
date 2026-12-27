/**
 * Markdown memory persistence, pending.json WAL crash recovery, journal.jsonl
 * reverse-chunk paging, torn-tail quarantine, 14-day re-add lineage guard,
 * and earlier.md overflow compaction for OmniMux Bots.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  truncateSync,
} from 'node:fs'
import { appendFile, mkdir, rename, truncate, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { atomicWriteFile, atomicWriteFileSync } from '../../lib/host-kit.js'
import {
  DENIED,
  EMPTY_MAIN,
  GONE,
  MAIN,
  MEMORY_LIMITS,
  NO_MATCH,
  RECENT_REMOVAL,
  REFUSED,
  addLink,
  bodySize,
  entryId,
  formatEntry,
  insertEntry,
  isEmptyTopic,
  isExpired,
  isPinned,
  joinLines,
  looksSecret,
  matchEntries,
  newEntryId,
  parseMemory,
  readdMatch,
  removeLink,
  splitMeta,
  squash,
} from '../vendor/memory-entries.js'
import {
  inside,
  pendingPath,
  read as readPending,
  record as pendingRecord,
  relativePath,
  serialize as serializePending,
} from '../vendor/memory-pending.js'
import { entryWords } from '../vendor/memory-search.js'
import { redactSecretsForLog } from '../vendor/secret-mask.js'
import { sliceSafe } from './delivery.js'

const OVERFLOW_TOPIC = 'earlier'
const JOURNAL_CHUNK_BYTES = 64 * 1024
const RECENT_CACHE_CAP = 2_000
const RECENT_TAIL_WINDOW = 512 * 1024
const READD_WINDOW_DEFAULT_MS = 14 * 24 * 60 * 60_000
const READD_SCAN_STEP_BYTES = 64 * 1024
const READD_SCAN_MAX_BYTES = 4 * 1024 * 1024
const READD_EXCERPT_CAP = 160
const NEWS_EXCERPT_CAP = 160

export const TEAM_SCOPE = { kind: 'team' }
export const SYSTEM_USER_ACTOR = { id: 'user', name: 'user' }

export function createCodedError(message, code) {
  return Object.assign(new Error(message), { code })
}

export function sanitizeFolderId(id) {
  return /^[\w-]{1,128}$/.test(String(id ?? ''))
    ? String(id)
    : createHash('sha256').update(String(id ?? '')).digest('hex').slice(0, 32)
}

export function unquoteScopeArg(raw) {
  const s = String(raw ?? '').trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('\'') && s.endsWith('\''))) {
    return s.slice(1, -1).trim()
  }
  return s
}

export function writeFileAtomicSync(targetPath, content) {
  atomicWriteFileSync(targetPath, content, { fsync: false, retries: 5, retryDelayMs: 20 })
}

export async function writeFileAtomic(targetPath, content) {
  await atomicWriteFile(targetPath, content, { fsync: false, retries: 5, retryDelayMs: 20 })
}

export function createMemoryStore(rt, { root, today, onBeforeArchiveBot, onBeforeArchiveGroup }) {
  const config = rt.config ?? {}
  const mainJournalPath = join(root, 'journal.jsonl')
  const mainTornPath = join(root, 'journal.torn')

  const ownScope = botId => ({ kind: 'bot', botId })
  const groupScope = roomId => ({ kind: 'group', roomId })

  function dirOf(scope) {
    if (scope.kind === 'team') return join(root, 'team')
    if (scope.kind === 'group') return join(root, 'groups', sanitizeFolderId(scope.roomId))
    return join(root, 'bots', sanitizeFolderId(scope.botId))
  }

  function scopeKey(scope) {
    if (scope.kind === 'team') return 'team'
    if (scope.kind === 'group') return `group:${scope.roomId}`
    return `bot:${scope.botId}`
  }

  function parseScopeKey(key) {
    if (key === 'team') return TEAM_SCOPE
    if (typeof key === 'string' && key.startsWith('bot:')) return ownScope(key.slice(4))
    if (typeof key === 'string' && key.startsWith('group:')) return groupScope(key.slice(6))
    return undefined
  }

  function journalTargetsFor(scopeStr, op) {
    const botId = scopeStr?.startsWith('bot:') ? scopeStr.slice(4) : undefined
    const archived = (rt.state?.privateArchives ?? []).find(a => a.id === botId)
    if (op === 'archive' || !botId || (!rt.isPrivate(botId) && !archived)) {
      return { path: mainJournalPath, torn: mainTornPath }
    }
    const dir = archived?.archivePath ?? dirOf(ownScope(botId))
    return { path: join(dir, 'journal.jsonl'), torn: join(dir, 'journal.torn') }
  }

  const keeperOf = room => rt.botOf(room.admin) ?? (room.members ?? []).map(id => rt.botOf(id)).find(Boolean)
  const mainLimit = scope => rt.state?.prefs?.memoryLimits?.[scope.kind] ?? MEMORY_LIMITS[scope.kind]
  const fileLabel = file => (file.topic === undefined ? MAIN : `topic [[${file.topic}]]`)
  const writesTeam = botId => rt.isMain(botId) || Object.values(rt.state?.rooms ?? {}).some(r => r.admin === botId)

  function failUnreadable(filePath, err) {
    rt.warn('omnimux-bots: unreadable memory file %s: %s', filePath, err)
    throw createCodedError(
      `Memory file ${filePath} could not be read (${err?.code ?? err?.message}). OmniMux Bots leaves it as it is; fix or move the file.`,
      'memory/unreadable',
    )
  }

  function readUtf8OrEmpty(filePath) {
    try {
      return readFileSync(filePath, 'utf8')
    } catch (err) {
      if (err?.code === 'ENOENT') return ''
      return failUnreadable(filePath, err)
    }
  }

  function topicNames(scope) {
    const scopeDir = dirOf(scope)
    try {
      return readdirSync(scopeDir)
        .filter(entry => entry.endsWith('.md') && entry !== MAIN)
        .map(entry => entry.slice(0, -3))
        .sort()
    } catch (err) {
      return err?.code === 'ENOENT' ? [] : failUnreadable(scopeDir, err)
    }
  }

  function loadScope(scope) {
    const scopeDir = dirOf(scope)
    return [undefined, ...topicNames(scope)].map((topicName) => {
      const fileName = topicName === undefined ? MAIN : `${topicName}.md`
      const absPath = join(scopeDir, fileName)
      const raw = readUtf8OrEmpty(absPath)
      return { topic: topicName, file: fileName, path: absPath, content: raw, ...parseMemory(raw) }
    })
  }

  const topicSnapshotCache = new Map()
  const mainSnapshotCache = new Map()
  const EMPTY_ENTRY_LIST = []

  function statSignature(filePath) {
    try {
      const info = statSync(filePath, { bigint: true, throwIfNoEntry: false })
      return info ? `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : undefined
    } catch (err) {
      return failUnreadable(filePath, err)
    }
  }

  function loadCachedEntries(scopeDir, topicName, previous) {
    const fileName = topicName === undefined ? MAIN : `${topicName}.md`
    const absPath = join(scopeDir, fileName)
    const rev = statSignature(absPath)
    if (!rev) return undefined
    if (previous?.revision === rev) return previous
    const raw = readUtf8OrEmpty(absPath)
    const doc = { topic: topicName, file: fileName, path: absPath, content: raw, ...parseMemory(raw) }
    return {
      revision: rev,
      entries: doc.entries.map((item) => {
        const enriched = { ...item, file: doc }
        return { ...enriched, words: entryWords(enriched) }
      }),
    }
  }

  function recallEntries(scope, names = topicNames(scope)) {
    const scopeDir = dirOf(scope)
    if (names.length === 0) {
      topicSnapshotCache.delete(scopeDir)
      return EMPTY_ENTRY_LIST
    }
    const cached = topicSnapshotCache.get(scopeDir)
    const oldTopics = cached?.topics
    let isFresh = Boolean(oldTopics && oldTopics.size === names.length)
    const nextMap = new Map()
    for (const topicName of names) {
      const priorDoc = oldTopics?.get(topicName)
      const latestDoc = loadCachedEntries(scopeDir, topicName, priorDoc)
      if (!oldTopics?.has(topicName) || latestDoc !== priorDoc) isFresh = false
      if (latestDoc) nextMap.set(topicName, latestDoc)
    }
    if (isFresh) return cached.entries
    if (nextMap.size === 0) {
      topicSnapshotCache.delete(scopeDir)
      return EMPTY_ENTRY_LIST
    }
    const merged = [...nextMap.values()].flatMap(item => item.entries)
    topicSnapshotCache.set(scopeDir, { topics: nextMap, entries: merged })
    return merged
  }

  function mainEntries(scope) {
    const scopeDir = dirOf(scope)
    const doc = loadCachedEntries(scopeDir, undefined, mainSnapshotCache.get(scopeDir))
    if (!doc) mainSnapshotCache.delete(scopeDir)
    else mainSnapshotCache.set(scopeDir, doc)
    return doc?.entries ?? []
  }

  function searchEntries(scope) {
    const names = topicNames(scope)
    return [...mainEntries(scope), ...recallEntries(scope, names)]
  }

  let writeTail = Promise.resolve()
  function queued(workFn) {
    const chain = writeTail.then(workFn)
    writeTail = chain.catch(() => {})
    return chain
  }

  const writeStep = (filePath, text) => ({ action: 'write', path: relativePath(root, filePath), text })
  const removeStep = filePath => ({ action: 'remove', path: relativePath(root, filePath) })
  const appendStep = (filePath, text, offset) => ({ action: 'append', path: relativePath(root, filePath), text, offset })
  const truncateStep = (filePath, offset) => ({ action: 'truncate', path: relativePath(root, filePath), offset })

  async function applySteps(steps) {
    for (const step of steps) {
      const target = inside(root, step.path)
      if (step.action === 'remove') {
        await unlink(target).catch((err) => { if (err?.code !== 'ENOENT') throw err })
      } else if (step.action === 'append') {
        await mkdir(dirname(target), { recursive: true })
        const curSize = statSync(target, { throwIfNoEntry: false })?.size ?? 0
        if (curSize < step.offset) {
          throw createCodedError(`Cannot append to ${step.path} at offset ${step.offset}: file size is ${curSize}`, 'conflict')
        }
        if (curSize > step.offset) await truncate(target, step.offset)
        await appendFile(target, step.text, 'utf8')
      } else if (step.action === 'truncate') {
        if (step.offset === 0) {
          await unlink(target).catch((err) => { if (err?.code !== 'ENOENT') throw err })
        } else {
          const curSize = statSync(target, { throwIfNoEntry: false })?.size ?? 0
          if (curSize > step.offset) await truncate(target, step.offset)
        }
      } else {
        await writeFileAtomic(target, step.text)
      }
    }
  }

  const recentRows = []
  const recentIds = new Set()
  let evictedRecent = false
  const tailCursors = new Map()
  let lastRowMs = 0

  function allocateRowTime() {
    const ms = Math.max(Date.now(), lastRowMs + 1)
    lastRowMs = ms
    return new Date(ms).toISOString()
  }

  function cacheRow(row) {
    if (recentIds.has(row.id)) return
    recentIds.add(row.id)
    const parsedMs = Date.parse(row.time)
    if (Number.isFinite(parsedMs) && parsedMs <= Date.now() + 60_000) {
      lastRowMs = Math.max(lastRowMs, parsedMs)
    }
    recentRows.push(row)
    if (recentRows.length > 1 && recentRows[recentRows.length - 2].time > row.time) {
      recentRows.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
    }
    if (recentRows.length > RECENT_CACHE_CAP) {
      for (const old of recentRows.splice(0, recentRows.length - RECENT_CACHE_CAP)) {
        recentIds.delete(old.id)
      }
      evictedRecent = true
    }
  }

  function openReadFd(filePath) {
    let st
    try {
      st = statSync(filePath, { throwIfNoEntry: false })
    } catch (err) {
      failUnreadable(filePath, err)
    }
    if (!st) return undefined
    if (st.isDirectory()) failUnreadable(filePath, Object.assign(new Error('EISDIR: illegal operation on a directory, read'), { code: 'EISDIR' }))
    try {
      return openSync(filePath, 'r')
    } catch (err) {
      if (err?.code === 'ENOENT') return undefined
      failUnreadable(filePath, err)
    }
  }

  function readBytes(filePath, offset, length) {
    if (length <= 0) return Buffer.alloc(0)
    const fd = openReadFd(filePath)
    if (fd === undefined) return undefined
    try {
      const buf = Buffer.alloc(length)
      let pos = 0
      while (pos < length) {
        const got = readSync(fd, buf, pos, length - pos, offset + pos)
        if (got === 0) break
        pos += got
      }
      return buf.subarray(0, pos)
    } catch (err) {
      failUnreadable(filePath, err)
    } finally {
      closeSync(fd)
    }
  }

  function readTailLinesForAppend(filePath) {
    let fd
    try {
      fd = openSync(filePath, 'r')
    } catch (err) {
      if (err?.code === 'ENOENT') return { start: 0, text: '' }
      failUnreadable(filePath, err)
    }
    try {
      const size = fstatSync(fd).size
      for (let win = JOURNAL_CHUNK_BYTES; ; win *= 2) {
        const start = Math.max(0, size - win)
        const buf = Buffer.alloc(size - start)
        for (let at = 0; at < buf.length;) {
          const n = readSync(fd, buf, at, buf.length - at, start + at)
          if (n === 0) break
          at += n
        }
        const lastNl = buf.lastIndexOf(0x0a)
        if (start > 0 && !(lastNl > 0 && buf.lastIndexOf(0x0a, lastNl - 1) >= 0)) continue
        const from = start === 0 ? 0 : buf.indexOf(0x0a) + 1
        return { start: start + from, text: buf.subarray(from).toString('utf8') }
      }
    } catch (err) {
      failUnreadable(filePath, err)
    } finally {
      closeSync(fd)
    }
  }

  function isValidJsonObjectLine(line) {
    try {
      const v = JSON.parse(line)
      return v !== null && typeof v === 'object'
    } catch {
      return false
    }
  }

  async function appendJournalRow(row) {
    const { path, torn } = journalTargetsFor(row.scope, row.op)
    const { start, text } = readTailLinesForAppend(path)
    const alreadyLogged = text.split('\n').some((ln) => {
      if (!ln.includes(row.id)) return false
      try { return JSON.parse(ln)?.id === row.id } catch { return false }
    })
    if (alreadyLogged) {
      cacheRow(row)
      return false
    }
    const lastNl = text.lastIndexOf('\n') + 1
    const trailing = text.slice(lastNl)
    const encoded = JSON.stringify(row)
    mkdirSync(dirname(path), { recursive: true })
    if (trailing === '') {
      await appendFile(path, `${encoded}\n`, 'utf8')
    } else if (isValidJsonObjectLine(trailing)) {
      await appendFile(path, `\n${encoded}\n`, 'utf8')
    } else {
      await appendFile(torn, `${trailing}\n`, 'utf8')
      truncateSync(path, start + Buffer.byteLength(text.slice(0, lastNl), 'utf8'))
      await appendFile(path, `${encoded}\n`, 'utf8')
    }
    cacheRow(row)
    return true
  }

  function syncTailCache(filePath) {
    let st
    try {
      st = statSync(filePath, { bigint: true, throwIfNoEntry: false })
    } catch (err) {
      failUnreadable(filePath, err)
    }
    if (!st) {
      tailCursors.delete(filePath)
      return
    }
    if (st.isDirectory()) failUnreadable(filePath, Object.assign(new Error('EISDIR: illegal operation on a directory, read'), { code: 'EISDIR' }))
    const prev = tailCursors.get(filePath)
    if (prev && prev.ino === st.ino && prev.size === st.size && prev.mtimeNs === st.mtimeNs) return
    const size = Number(st.size)
    const sameFile = Boolean(prev && prev.ino === st.ino && size >= prev.offset)
    const start = (sameFile && size - prev.offset <= RECENT_TAIL_WINDOW)
      ? prev.offset
      : Math.max(0, size - RECENT_TAIL_WINDOW)
    const truncated = (sameFile && size - prev.offset <= RECENT_TAIL_WINDOW) ? prev.truncated : start > 0
    let minTime = (sameFile && size - prev.offset <= RECENT_TAIL_WINDOW) ? prev.minTime : undefined

    const buf = readBytes(filePath, start, size - start)
    if (!buf) {
      tailCursors.delete(filePath)
      return
    }
    let sliceStart = 0
    if (start > 0 && (!sameFile || size - prev.offset > RECENT_TAIL_WINDOW)) {
      const nl = buf.indexOf(0x0a)
      sliceStart = nl === -1 ? buf.length : nl + 1
    }
    const lastNl = buf.lastIndexOf(0x0a)
    const ingestLine = (ln) => {
      if (!ln) return
      try {
        const parsed = JSON.parse(ln)
        if (typeof parsed?.id === 'string' && typeof parsed.time === 'string') {
          cacheRow(parsed)
          if (minTime === undefined || parsed.time < minTime) minTime = parsed.time
        }
      } catch {}
    }
    if (lastNl >= sliceStart) {
      for (const ln of buf.subarray(sliceStart, lastNl).toString('utf8').split('\n')) ingestLine(ln)
    }
    const restStart = lastNl >= sliceStart ? lastNl + 1 : sliceStart
    if (restStart < buf.length) ingestLine(buf.subarray(restStart).toString('utf8'))
    const nextOffset = lastNl >= sliceStart ? start + lastNl + 1 : start
    tailCursors.set(filePath, { ino: st.ino, offset: nextOffset, size: st.size, mtimeNs: st.mtimeNs, truncated, minTime })
  }

  function botJournalPaths(botId) {
    const set = new Set([mainJournalPath])
    if (botId !== undefined) {
      set.add(journalTargetsFor(scopeKey(ownScope(botId)), 'read').path)
      const privateLog = join(dirOf(ownScope(botId)), 'journal.jsonl')
      if (existsSync(privateLog)) set.add(privateLog)
    }
    return [...set]
  }

  function readAllJournalRows(filePath) {
    let raw = ''
    try {
      raw = readFileSync(filePath, 'utf8')
    } catch (err) {
      if (err?.code !== 'ENOENT') failUnreadable(filePath, err)
    }
    const out = []
    for (const ln of raw.split('\n')) {
      try {
        const parsed = JSON.parse(ln)
        if (parsed && typeof parsed === 'object') out.push(parsed)
      } catch {}
    }
    return out
  }

  function changedSince(key, sinceTime) {
    const botId = key.startsWith('bot:') ? key.slice(4) : undefined
    for (const p of botJournalPaths(botId)) syncTailCache(p)
    return recentRows.some(r => (
      r.scope === key
      && (sinceTime === undefined || r.time > sinceTime)
      && r.op !== 'tidy'
      && r.op !== 'tidy-undo'
    ))
  }

  function scanBackwardsToCutoff(filePath, cutoffIso) {
    let fileSize = 0
    try {
      const st = statSync(filePath, { throwIfNoEntry: false })
      if (!st || st.isDirectory()) return []
      fileSize = st.size
    } catch {
      return []
    }
    if (fileSize === 0) return []
    let windowSize = READD_SCAN_STEP_BYTES
    for (;;) {
      const start = Math.max(0, fileSize - windowSize)
      const buf = readBytes(filePath, start, fileSize - start)
      if (!buf) return []
      const firstNl = buf.indexOf(0x0a)
      const slice = start === 0 ? buf : (firstNl === -1 ? Buffer.alloc(0) : buf.subarray(firstNl + 1))
      const rows = []
      let hitOlder = false
      for (const ln of slice.toString('utf8').split('\n')) {
        if (!ln) continue
        try {
          const parsed = JSON.parse(ln)
          if (!parsed || typeof parsed !== 'object') continue
          if (typeof parsed.time === 'string' && parsed.time !== '' && parsed.time < cutoffIso) hitOlder = true
          rows.push(parsed)
        } catch {}
      }
      if (hitOlder || start === 0 || windowSize >= Math.min(READD_SCAN_MAX_BYTES, fileSize)) {
        return rows.reverse()
      }
      windowSize = Math.min(windowSize * 2, READD_SCAN_MAX_BYTES, fileSize)
    }
  }

  const tombCache = new Map()
  function readRecentRowsCached(filePath, cutoff, scopeFilter) {
    let fileTag
    try {
      const st = statSync(filePath, { bigint: true, throwIfNoEntry: false })
      fileTag = (!st || st.isDirectory()) ? undefined : `${st.ino}:${st.size}:${st.mtimeNs}`
    } catch {
      fileTag = undefined
    }
    if (!fileTag) return []
    const cacheKey = `${filePath}::${scopeFilter ?? ''}`
    const cached = tombCache.get(cacheKey)
    if (cached?.sig === fileTag && cached.window === cutoff) return cached.rows

    let rows = []
    try { rows = scanBackwardsToCutoff(filePath, cutoff) } catch {}
    const filtered = scopeFilter !== undefined
      ? rows.filter(r => r.scope === undefined || r.scope === scopeFilter)
      : rows
    if (tombCache.size > 64) tombCache.clear()
    tombCache.set(cacheKey, { sig: fileTag, window: cutoff, rows: filtered })
    return filtered
  }

  function extractLineText(rawLine) {
    if (typeof rawLine !== 'string') return ''
    return splitMeta(rawLine.replace(/^\s*[-*]\s+/, '')).text
  }

  function readdGuarded(scope, text, { liveInputs } = {}) {
    if (config.memoryReaddGuard === false) return undefined
    const windowMs = typeof config.memoryReaddGuardMs === 'number' ? config.memoryReaddGuardMs : READD_WINDOW_DEFAULT_MS
    const cutoffIso = new Date(Math.floor((Date.now() - windowMs) / 3_600_000) * 3_600_000).toISOString()
    const withinWindow = r => typeof r.time !== 'string' || r.time === '' || r.time >= cutoffIso
    const key = scopeKey(scope)

    const journalRows = []
    for (const p of botJournalPaths(key.startsWith('bot:') ? key.slice(4) : undefined)) {
      if (existsSync(p)) {
        journalRows.push(...readRecentRowsCached(p, cutoffIso, p === mainJournalPath ? key : undefined))
      }
    }
    const restoredIds = new Set(journalRows.map(r => r.restored).filter(v => typeof v === 'string'))
    const undoneBatchTime = new Map()
    for (const r of journalRows) {
      if (r.op === 'tidy-undo' && typeof r.batch === 'string' && r.batch !== '') {
        const prev = undoneBatchTime.get(r.batch)
        const undoTime = typeof r.time === 'string' ? r.time : ''
        if (prev === undefined || undoTime > prev) undoneBatchTime.set(r.batch, undoTime)
      }
    }

    const timeline = []
    let order = 0
    for (const r of journalRows) {
      if (!withinWindow(r)) continue
      const rowTime = typeof r.time === 'string' ? r.time : ''
      if (r.op === 'tidy-undo' && Array.isArray(r.restoredLines)) {
        for (const rawLine of r.restoredLines) {
          const releasedText = extractLineText(rawLine)
          if (releasedText !== '') {
            timeline.push({ kind: 'release', time: rowTime, order: order++, text: releasedText })
          }
        }
      } else if ((r.op === 'add' || r.op === 'replace') && (r.actor === 'user' || typeof r.restored === 'string')) {
        const releasedText = extractLineText(r.after)
        if (releasedText !== '') {
          timeline.push({ kind: 'release', time: rowTime, order: order++, text: releasedText })
        }
      } else if (r.op === 'remove' && !restoredIds.has(r.id)) {
        const droppedText = extractLineText(r.before)
        if (droppedText !== '') {
          timeline.push({ kind: 'drop', time: rowTime, order: order++, text: droppedText, mergedInto: undefined })
        }
      }
    }

    const retiredFile = join(dirOf(scope), 'retired.jsonl')
    if (existsSync(retiredFile)) {
      const retiredRows = readRecentRowsCached(retiredFile, cutoffIso)
      const mergeTargets = new Map()
      const traceMergeTarget = (id) => {
        let cur = id
        const seenIds = new Set()
        while (mergeTargets.has(cur)) {
          if (seenIds.has(cur)) return undefined
          seenIds.add(cur)
          const targetId = mergeTargets.get(cur)
          if (targetId === null) return undefined
          cur = targetId
        }
        return cur
      }
      for (const r of retiredRows) {
        if (!withinWindow(r)) continue
        const raw = typeof r.line === 'string' ? r.line : undefined
        const parsed = raw ? splitMeta(raw.replace(/^\s*[-*]\s+/, '')) : undefined
        const factText = parsed?.text ?? ''
        const srcId = (parsed && factText !== '') ? entryId(parsed) : undefined
        const undoTime = (typeof r.batch === 'string' && undoneBatchTime.has(r.batch))
          ? undoneBatchTime.get(r.batch)
          : undefined
        if (undoTime !== undefined) {
          if (factText !== '') {
            const effTime = undoTime >= (typeof r.time === 'string' ? r.time : '') ? undoTime : String(r.time ?? '')
            timeline.push({ kind: 'release', time: effTime, order: order++, text: factText })
          }
          continue
        }
        if (r.why === 'ended') {
          if (srcId !== undefined) mergeTargets.set(srcId, null)
          continue
        }
        if (r.why === 'merged' && typeof r.into === 'string' && r.into !== '') {
          if (factText !== '') {
            timeline.push({
              kind: 'drop',
              time: typeof r.time === 'string' ? r.time : '',
              order: order++,
              text: factText,
              mergedInto: traceMergeTarget(r.into),
            })
          }
          if (srcId !== undefined && srcId !== r.into) mergeTargets.set(srcId, r.into)
        } else {
          if (factText !== '') {
            timeline.push({
              kind: 'drop',
              time: typeof r.time === 'string' ? r.time : '',
              order: order++,
              text: factText,
              mergedInto: undefined,
            })
          }
          if (srcId !== undefined) mergeTargets.set(srcId, null)
        }
      }
    }

    timeline.sort((a, b) => {
      if (a.time !== b.time) return a.time > b.time ? -1 : 1
      if (a.kind !== b.kind) return a.kind === 'release' ? -1 : 1
      return a.order - b.order
    })

    const decided = new Map()
    const dropped = []
    for (const ev of timeline) {
      const factKey = squash(ev.text)
      if (!factKey) continue
      if (ev.kind === 'release') {
        if (!decided.has(factKey)) decided.set(factKey, 'released')
        continue
      }
      if (decided.get(factKey) === 'released') continue
      dropped.push({ text: ev.text, mergedInto: ev.mergedInto })
      if (!decided.has(factKey)) decided.set(factKey, 'dropped')
    }

    const liveList = Array.isArray(liveInputs) ? liveInputs : []
    for (const candidate of dropped) {
      if (!readdMatch(text, candidate.text)) continue
      const matchesMergedLive = candidate.mergedInto !== undefined
        && liveList.some(l => l.id === candidate.mergedInto && readdMatch(l.text, candidate.text))
      if (!matchesMergedLive) return candidate.text
    }
    return undefined
  }

  const readdError = text => createCodedError(
    `This closely matches "${sliceSafe(String(text), READD_EXCERPT_CAP)}", which memory dropped within the last 14 days. Memory does not silently re-add what was removed; the user can restore it from the memory panel's change history, or save it as a new entry there.`,
    RECENT_REMOVAL,
  )

  function diffMainChanges(scopeStr, steps, row) {
    const mainFile = join(dirOf(parseScopeKey(scopeStr)), MAIN)
    const step = steps.findLast(s => s.path === relativePath(root, mainFile))
    if (!step) return undefined
    const groupById = (content) => {
      const { lines, entries } = parseMemory(content)
      return Map.groupBy(entries.map(e => ({ ...e, raw: lines[e.line] })), entryId)
    }
    const beforeMap = groupById(readUtf8OrEmpty(mainFile))
    const afterMap = groupById(step.text)
    const changes = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].flatMap((id) => {
      const added = [...(afterMap.get(id) ?? [])]
      const removed = (beforeMap.get(id) ?? []).filter((e) => {
        const matchIdx = added.findIndex(a => a.raw === e.raw)
        if (matchIdx < 0) return true
        added.splice(matchIdx, 1)
        return false
      })
      return Array.from({ length: Math.max(removed.length, added.length) }, (_, i) => ({
        before: removed[i]?.raw,
        after: added[i]?.raw,
      }))
    })
    if (row.file === MAIN && ['add', 'remove', 'replace'].includes(row.op) && changes.length === 1
      && changes[0].before === row.before && changes[0].after === row.after) {
      return undefined
    }
    return changes
  }

  async function publish({ op, scope, steps, row }) {
    const walId = randomUUID()
    const stamp = allocateRowTime()
    const envelope = pendingRecord({
      id: walId,
      time: stamp,
      op,
      scope,
      steps,
      row: { ...row, mainChanges: diffMainChanges(scope, steps, row) },
    })
    const walFile = pendingPath(root)
    await writeFileAtomic(walFile, serializePending(envelope))
    try {
      await applySteps(steps)
      await appendJournalRow(envelope.row)
      tombCache.clear()
      await unlink(walFile).catch((err) => { if (err?.code !== 'ENOENT') throw err })
      rt.emitMemoryChanged?.({ op, scope })
    } catch (err) {
      rt.warn('omnimux-bots: memory change %s is pending: %s', walId, err)
      throw err
    }
  }

  async function recoverPending() {
    if (rt.readOnly() !== undefined) return
    const pending = readPending(root)
    if (!pending) return
    await applySteps(pending.steps)
    await appendJournalRow(pending.row)
    tombCache.clear()
    await unlink(pendingPath(root)).catch((err) => { if (err?.code !== 'ENOENT') throw err })
  }

  const recover = () => queued(recoverPending)
  const settled = fn => queued(async () => {
    await recoverPending()
    return fn()
  })

  function writeDenied(scope, botId) {
    if (scope.kind === 'team') {
      return writesTeam(botId)
        ? undefined
        : 'Only Main Bots and group admins write the team memory. Ask a Main Bot with omnimux_bot_delegate what the team should know.'
    }
    if (scope.kind === 'group') {
      return (rt.roomOf(scope.roomId)?.members ?? []).includes(botId)
        ? undefined
        : 'Only the members of a group chat write its memory.'
    }
    if (scope.botId !== botId && rt.isPrivate(scope.botId)) return 'That Bot is private. Ask the user to share what you need.'
    if (scope.botId !== botId && !rt.isMain(botId)) {
      return 'Only a Main Bot can change another Bot\'s memory. Use omnimux_bot_delegate or omnimux_bot_note to tell that Bot instead.'
    }
    return undefined
  }

  function writable(scope, actor) {
    const ro = rt.readOnly()
    if (ro !== undefined) throw createCodedError(`Memory cannot change now: ${ro}`, 'readonly')
    const botActor = actor?.id === 'user' ? undefined : actor?.id
    if ((scope.kind === 'bot' && rt.botOf(scope.botId) === undefined)
      || (botActor !== undefined && rt.botOf(botActor) === undefined)) {
      throw createCodedError('That Bot has been deleted', GONE)
    }
    if (scope.kind === 'group' && rt.roomOf(scope.roomId) === undefined) {
      throw createCodedError('That group chat has been deleted', GONE)
    }
    const denied = botActor !== undefined ? writeDenied(scope, botActor) : undefined
    if (denied !== undefined) throw createCodedError(denied, DENIED)
  }

  const secretEntry = text => redactSecretsForLog(text) !== text || looksSecret(text)
  function entryProblem(text) {
    if (text === '') return 'Write the entry to save.'
    if (text.length > MEMORY_LIMITS.entry) {
      return `An entry holds at most ${MEMORY_LIMITS.entry} characters; this one has ${text.length}. Keep one fact per entry, or save the details as several entries in a topic.`
    }
    if (secretEntry(text)) {
      return 'This looks like a key, token, password, or ID number, which memory never keeps.'
    }
    return undefined
  }

  const bodyLen = lines => bodySize(parseMemory(joinLines(lines)))
  const overflowFileName = idx => (idx === 1 ? OVERFLOW_TOPIC : `${OVERFLOW_TOPIC}-${idx}`)

  function assignOverflowBuckets(files, movedLines) {
    const placed = new Map()
    let idx = 1
    let len = files.find(f => f.topic === overflowFileName(idx))?.content.length ?? 0
    for (const line of movedLines) {
      while (len > 0 && len + line.length + 1 > MEMORY_LIMITS.topic) {
        idx += 1
        len = files.find(f => f.topic === overflowFileName(idx))?.content.length ?? 0
      }
      const name = overflowFileName(idx)
      placed.set(name, [...(placed.get(name) ?? []), line])
      len += line.length + 1
    }
    return placed
  }

  function makeRoom(files, scope, lines, protectedLine) {
    const main = files[0]
    const limit = mainLimit(scope)
    let kept = lines
    const moved = []
    let placed = new Map()
    const linkTopics = () => [...placed.keys()]
      .filter(name => !main.links.includes(name))
      .reduce((list, name) => addLink(list, name), kept)
    const expanded = bodyLen(lines) > bodySize(main)

    while (expanded && bodyLen(linkTopics()) > limit) {
      const candidates = parseMemory(joinLines(kept)).entries.filter(e => kept[e.line] !== protectedLine && !isPinned(e))
      if (candidates.length === 0) break
      const ageSortKey = e => (isExpired(e, today()) ? '' : String(e.meta.added ?? ''))
      const oldest = candidates.reduce((a, b) => (ageSortKey(b) < ageSortKey(a) ? b : a))
      moved.push(kept[oldest.line])
      kept = kept.filter((_, i) => i !== oldest.line)
      placed = assignOverflowBuckets(files, moved)
    }

    const steps = [...placed].map(([topicName, entryLines]) => {
      const existing = files.find(f => f.topic === topicName)
      const base = (!existing || existing.lines.length === 0) ? parseMemory(`# ${topicName}\n`).lines : existing.lines
      return writeStep(join(dirOf(scope), `${topicName}.md`), joinLines(entryLines.reduce(insertEntry, base)))
    })
    return { lines: linkTopics(), moved, steps, topics: [...placed.keys()] }
  }

  function roomInTopic(files, scope, topic, lineLen) {
    if (topic === undefined) return undefined
    for (let idx = 1; ; idx += 1) {
      const candidate = idx === 1 ? topic : `${topic}-${idx}`
      const existing = files.find(f => f.topic === candidate)
      if (!existing) {
        if (scope.kind !== 'team' && files.length - 1 >= MEMORY_LIMITS.topics) {
          const overflowTopics = files
            .filter(f => f.topic === OVERFLOW_TOPIC || /^earlier-(?:[2-9]|[1-9]\d+)$/.test(f.topic ?? ''))
            .sort((a, b) => {
              const rank = n => (n === OVERFLOW_TOPIC ? 1 : Number(n.slice(OVERFLOW_TOPIC.length + 1)))
              return rank(a.topic) - rank(b.topic)
            })
          const fit = overflowTopics.find(f => f.content.length + lineLen + 1 <= MEMORY_LIMITS.topic)
          if (fit) return fit.topic
          for (let n = 1; ; n += 1) {
            const name = overflowFileName(n)
            if (!files.some(f => f.topic === name)) return name
          }
        }
        return candidate
      }
      if (existing.content.length + lineLen + 1 <= MEMORY_LIMITS.topic) return candidate
    }
  }

  function insertWithRoom(files, scope, target, line) {
    const main = files[0]
    const base = target.lines.length > 0 ? target.lines : parseMemory(target === main ? EMPTY_MAIN : `# ${target.topic}\n`).lines
    const written = insertEntry(base, line)
    const mainBase = main.lines.length > 0 ? main.lines : parseMemory(EMPTY_MAIN).lines
    const updatedFiles = target === main
      ? files
      : [...files.filter(f => f !== target), { ...target, ...parseMemory(joinLines(written)), content: joinLines(written) }]
    const targetMain = target === main
      ? written
      : (target.topic !== undefined && !main.links.includes(target.topic) ? addLink(mainBase, target.topic) : mainBase)
    const room = makeRoom(updatedFiles, scope, targetMain, target === main ? line : undefined)
    const targetRel = relativePath(root, target.path)
    const overflowWritesTarget = room.steps.some(s => s.path === targetRel)
    const steps = target === main
      ? [writeStep(main.path, joinLines(room.lines))]
      : [
          ...(overflowWritesTarget ? [] : [writeStep(target.path, joinLines(written))]),
          ...(room.lines === mainBase ? [] : [writeStep(main.path, joinLines(room.lines))]),
        ]
    return { written, room, steps: [...steps, ...room.steps] }
  }

  const newsMap = new Map()
  function recordNews(scope, actor, op, line) {
    if (actor.id === 'user') return
    const ownerId = scope.kind === 'team' ? actor.id : (scope.kind === 'group' ? scope.roomId : scope.botId)
    if (rt.botOf(ownerId) === undefined && rt.roomOf(ownerId) === undefined) return
    newsMap.set(ownerId, {
      at: Date.now(),
      op,
      text: sliceSafe(splitMeta(String(line ?? '').replace(/^- /, '')).text, NEWS_EXCERPT_CAP),
    })
  }

  const allEntries = files => files.flatMap(f => f.entries.map(e => ({ ...e, file: f })))
  const actorMeta = actor => ({
    actor: actor.id,
    actorName: actor.name,
    ...(actor.auto ? { auto: true } : {}),
    ...(actor.session ? { session: actor.session } : {}),
  })
  const sizeNote = (file, scope) => (
    file.topic === undefined
      ? `${MAIN}: ${bodySize(file)} of ${mainLimit(scope)} characters`
      : `${file.file}: ${file.content.length} of ${MEMORY_LIMITS.topic} characters`
  )
  const movedRowMeta = room => (room.moved.length === 0 ? {} : { moved: room.moved, movedTo: room.topics.map(n => `${n}.md`) })
  const movedNotice = room => (
    room.moved.length === 0
      ? ''
      : ` MEMORY.md was at its size, so ${room.moved.length === 1 ? 'its oldest entry' : `its ${room.moved.length} oldest entries`} moved to ${room.topics.map(n => `[[${n}]]`).join(', ')}, where omnimux_bot_recall finds ${room.moved.length === 1 ? 'it' : 'them'}.`
  )

  async function addEntryNow({ scope, topic, text, meta, actor, label, moving = false }) {
    writable(scope, actor)
    const scopeFiles = loadScope(scope)
    const existingList = allEntries(scopeFiles)
    const matchSame = existingList.find(item => squash(item.text) === squash(text))
    const prospectiveLine = formatEntry(text, { id: meta.id ?? newEntryId(existingList), ...meta })
    if (matchSame) {
      const differs = formatEntry(matchSame.text, { id: matchSame.meta.id, ...matchSame.meta }) !== prospectiveLine
      if (moving && (differs || (scope.kind === 'team' && matchSame.file.topic === undefined))) {
        throw createCodedError('The destination already has this entry with different details.', 'conflict')
      }
      return { changed: false, file: matchSame.file, message: `Already in ${label} (${fileLabel(matchSame.file)}): "${matchSame.text}". Nothing changed.` }
    }
    if (actor?.id !== 'user') {
      const hit = readdGuarded(scope, text)
      if (hit !== undefined) throw readdError(hit)
    }
    const idTaken = moving && meta.id !== undefined && existingList.some(item => entryId(item) === meta.id)
    const chosenId = idTaken ? newEntryId(existingList) : (meta.id ?? newEntryId(existingList))
    const { id: _unused, ...cleanMeta } = meta
    const entryLine = formatEntry(text, { id: chosenId, ...cleanMeta })
    const mainFile = scopeFiles[0]
    const destTopic = roomInTopic(scopeFiles, scope, topic, entryLine.length)
    let destFile = destTopic === undefined ? mainFile : scopeFiles.find(item => item.topic === destTopic)
    const createdTopic = destFile === undefined
    if (createdTopic) {
      destFile = { topic: destTopic, file: `${destTopic}.md`, path: join(dirOf(scope), `${destTopic}.md`), content: '', ...parseMemory(`# ${destTopic}\n`) }
    }
    const { written, room, steps } = insertWithRoom(scopeFiles, scope, destFile, entryLine)
    await publish({
      op: 'add',
      scope: scopeKey(scope),
      steps,
      row: { op: 'add', scope: scopeKey(scope), file: destFile.file, ...actorMeta(actor), after: entryLine, ...movedRowMeta(room) },
    })
    recordNews(scope, actor, 'add', entryLine)
    const destDesc = destFile === mainFile
      ? MAIN
      : (createdTopic ? `the new topic [[${destTopic}]], linked from MEMORY.md` : `topic [[${destTopic}]]`)
    const updatedLines = destFile === mainFile ? room.lines : written
    const updatedDoc = { ...destFile, ...parseMemory(joinLines(updatedLines)), content: joinLines(updatedLines) }
    return {
      changed: true,
      file: destFile,
      message: `Saved to ${label}, in ${destDesc} (${sizeNote(updatedDoc, scope)}).${movedNotice(room)}`,
    }
  }

  function addEntry(change) {
    return queued(async () => {
      await recoverPending()
      return addEntryNow(change)
    })
  }

  function findOne(scopeFiles, topic, wanted, label) {
    const filtered = topic === undefined ? scopeFiles : scopeFiles.filter(f => f.topic === topic)
    if (topic !== undefined && filtered.length === 0) {
      throw createCodedError(`${label[0].toUpperCase()}${label.slice(1)} has no topic [[${topic}]].`, NO_MATCH)
    }
    const candidates = allEntries(filtered)
    let matches
    let preview
    if (wanted && typeof wanted === 'object') {
      const wantId = typeof wanted.id === 'string' ? wanted.id.toLowerCase() : undefined
      const wantTxt = typeof wanted.text === 'string' ? squash(wanted.text) : undefined
      matches = candidates.filter(item => (
        (wantId === undefined || entryId(item) === wantId)
        && (wantTxt === undefined || squash(item.text) === wantTxt)
      ))
      if (matches.length === 0 && wantId !== undefined && wanted.hasMetaId === true) {
        matches = candidates.filter(item => item.meta?.id === wantId)
      }
      preview = String(wanted.text ?? wanted.id ?? '').slice(0, 80)
    } else {
      matches = matchEntries(candidates, wanted)
      preview = String(wanted ?? '').slice(0, 80)
    }
    if (matches.length === 0) {
      throw createCodedError(`No entry in ${label}${topic ? ` (topic [[${topic}]])` : ''} matches "${preview}". omnimux_bot_recall shows what is saved.`, NO_MATCH)
    }
    if (matches.length > 1) {
      const bullets = matches.slice(0, 8).map(item => `- ${item.text} (${fileLabel(item.file)})`).join('\n')
      throw createCodedError(`"${preview}" matches ${matches.length} entries in ${label}; quote more of the one you mean:\n${bullets}`, NO_MATCH)
    }
    return matches[0]
  }

  function replaceEntry({ scope, topic, match, text, meta, actor, label, topicOnly = false }) {
    return queued(async () => {
      await recoverPending()
      writable(scope, actor)
      const scopeFiles = loadScope(scope)
      const target = findOne(scopeFiles, topic, match, label)
      if (topicOnly && target.file.topic === undefined) {
        throw createCodedError('Changing a team entry that every conversation reads requires always: true.', DENIED)
      }
      const conflict = allEntries(scopeFiles).find(item => squash(item.text) === squash(text) && !(item.file === target.file && item.line === target.line))
      if (conflict) {
        throw createCodedError(`Already in ${label} (${fileLabel(conflict.file)}): "${conflict.text}". Remove the old entry instead of duplicating it.`, REFUSED)
      }
      if (actor?.id !== 'user') {
        const hit = readdGuarded(scope, text, { liveInputs: [{ id: entryId(target), text: target.text }] })
        if (hit !== undefined) throw readdError(hit)
      }
      const explicitUntil = Object.hasOwn(meta, 'until')
      const mergedMeta = {
        id: entryId(target),
        ...(!explicitUntil && target.meta.until !== undefined ? { until: target.meta.until } : {}),
        ...meta,
        ...(target.meta.pinned === undefined ? {} : { pinned: target.meta.pinned }),
      }
      if (explicitUntil && !meta.until) delete mergedMeta.until
      const updatedLine = formatEntry(text, mergedMeta)
      const nextLines = [...target.file.lines]
      const prevLine = nextLines[target.line]
      nextLines[target.line] = updatedLine
      const room = target.file.topic === undefined ? makeRoom(scopeFiles, scope, nextLines, updatedLine) : { lines: nextLines, moved: [], steps: [], topics: [] }
      await publish({
        op: 'replace',
        scope: scopeKey(scope),
        steps: [writeStep(target.file.path, joinLines(room.lines)), ...room.steps],
        row: { op: 'replace', scope: scopeKey(scope), file: target.file.file, ...actorMeta(actor), before: prevLine, after: updatedLine, ...movedRowMeta(room) },
      })
      recordNews(scope, actor, 'replace', updatedLine)
      return { changed: true, file: target.file, message: `Updated in ${label} (${fileLabel(target.file)}): "${target.text}" is now "${text}".${movedNotice(room)}` }
    })
  }

  async function removeEntryNow({ scope, files, old, actor, label }) {
    const prevLine = old.file.lines[old.line]
    const remaining = old.file.lines.filter((_, idx) => idx !== old.line)
    const removedEmptyTopic = old.file.topic !== undefined && isEmptyTopic(remaining)
    const steps = []
    if (removedEmptyTopic) {
      steps.push(removeStep(old.file.path))
      const mainFile = files[0]
      if (mainFile.links.includes(old.file.topic)) {
        steps.push(writeStep(mainFile.path, joinLines(removeLink(mainFile.lines, old.file.topic))))
      }
    } else {
      steps.push(writeStep(old.file.path, joinLines(remaining)))
    }
    await publish({
      op: 'remove',
      scope: scopeKey(scope),
      steps,
      row: { op: 'remove', scope: scopeKey(scope), file: old.file.file, ...actorMeta(actor), before: prevLine, ...(removedEmptyTopic ? { removedTopic: true } : {}) },
    })
    recordNews(scope, actor, 'remove', prevLine)
    const removedTopicMsg = removedEmptyTopic ? ` The topic [[${old.file.topic}]] was empty, so it is gone too.` : ''
    return {
      changed: true,
      file: old.file,
      message: `Removed from ${label} (${fileLabel(old.file)}): "${old.text}", all of it, so save again with omnimux_bot_remember any part that is still true. The change log keeps a copy.${removedTopicMsg}`,
    }
  }

  function removeEntry({ scope, topic, match, actor, label, topicOnly = false }) {
    return queued(async () => {
      await recoverPending()
      writable(scope, actor)
      const scopeFiles = loadScope(scope)
      const target = findOne(scopeFiles, topic, match, label)
      if (topicOnly && target.file.topic === undefined) {
        throw createCodedError('Removing a team entry that every conversation reads requires always: true. Pass always: true only if you intend to delete an always-loaded entry from team MEMORY.md.', DENIED)
      }
      return removeEntryNow({ scope, files: scopeFiles, old: target, actor, label })
    })
  }

  function parseJsonObjectSafe(raw) {
    try {
      const obj = JSON.parse(raw)
      return obj && typeof obj === 'object' ? obj : undefined
    } catch {
      return undefined
    }
  }

  function* reverseJournalChunks(filePath, chunkSize = JOURNAL_CHUNK_BYTES) {
    const fd = openReadFd(filePath)
    if (fd === undefined) return
    try {
      let cursor = fstatSync(fd).size
      let tailCarry = Buffer.alloc(0)
      while (cursor > 0) {
        const readLen = Math.min(chunkSize, cursor)
        cursor -= readLen
        const chunk = Buffer.alloc(readLen)
        let bytesRead = 0
        while (bytesRead < readLen) {
          const n = readSync(fd, chunk, bytesRead, readLen - bytesRead, cursor + bytesRead)
          if (n === 0) break
          bytesRead += n
        }
        const slice = chunk.subarray(0, bytesRead)
        const merged = tailCarry.length > 0 ? Buffer.concat([slice, tailCarry]) : slice
        const parsedRows = []
        let upper = merged.length
        while (upper > 0) {
          const newline = merged.lastIndexOf(0x0a, upper - 1)
          if (newline === -1) break
          const lineSlice = merged.subarray(newline + 1, upper)
          upper = newline
          if (lineSlice.length === 0) continue
          const obj = parseJsonObjectSafe(lineSlice.toString('utf8'))
          if (obj) parsedRows.push(obj)
        }
        tailCarry = merged.subarray(0, upper)
        if (cursor === 0 && tailCarry.length > 0) {
          const obj = parseJsonObjectSafe(tailCarry.toString('utf8'))
          if (obj) parsedRows.push(obj)
          tailCarry = Buffer.alloc(0)
        }
        if (parsedRows.length > 0) yield parsedRows
      }
    } catch (err) {
      failUnreadable(filePath, err)
    } finally {
      closeSync(fd)
    }
  }

  function journalPathsOf(scopesOrPanel) {
    const scopeMap = scopesOrPanel?.scopes ?? scopesOrPanel ?? {}
    const uniquePaths = new Set()
    for (const scope of Object.values(scopeMap)) {
      uniquePaths.add(journalTargetsFor(scopeKey(scope), 'restore').path)
      if (scope.kind === 'bot') {
        const botLog = join(dirOf(scope), 'journal.jsonl')
        if (existsSync(botLog)) uniquePaths.add(botLog)
      }
    }
    return [...uniquePaths]
  }

  function recentJournalSlice(keys, paths, earliestTime) {
    let full = evictedRecent && (recentRows.length === 0 || earliestTime <= recentRows[0].time)
    if (!full) {
      for (const p of paths) {
        const cursor = tailCursors.get(p)
        if (cursor?.truncated && (cursor.minTime === undefined || earliestTime <= cursor.minTime)) {
          full = true
          break
        }
      }
    }
    if (!full) return recentRows
    const byId = new Map()
    for (const p of paths) {
      for (const r of readAllJournalRows(p)) {
        if (typeof r?.id === 'string' && typeof r.time === 'string') byId.set(r.id, r)
      }
    }
    return [...byId.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
  }

  function cursorBeforeRead(keys, paths) {
    for (const p of paths) {
      try { syncTailCache(p) } catch {}
    }
    let maxTime
    for (const r of recentRows) {
      if (keys.has(r.scope) && (maxTime === undefined || r.time > maxTime)) maxTime = r.time
    }
    if (maxTime === undefined) return { time: new Date(Date.now() - 1).toISOString(), ids: new Set() }
    const ids = new Set(recentRows.filter(r => keys.has(r.scope) && r.time === maxTime).map(r => r.id))
    return { time: maxTime, ids }
  }

  function archiveBotMemory(botIdOrBot, maybeBot) {
    const botId = typeof botIdOrBot === 'string' ? botIdOrBot : botIdOrBot?.id
    if (!botId) return Promise.resolve()
    const bot = maybeBot ?? (typeof botIdOrBot === 'object' ? botIdOrBot : undefined) ?? rt.botOf(botId)
    onBeforeArchiveBot?.(botId, bot)
    const dir = dirOf(ownScope(botId))
    newsMap.delete(botId)
    mainSnapshotCache.delete(dir)
    topicSnapshotCache.delete(dir)
    tailCursors.delete(join(dir, 'journal.jsonl'))
    return queued(async () => {
      if (rt.readOnly() !== undefined) return
      await recoverPending()
      await unlink(join(root, 'summaries', `${sanitizeFolderId(botId)}.json`)).catch(() => {})
      if (!existsSync(dir)) {
        mainSnapshotCache.delete(dir)
        topicSnapshotCache.delete(dir)
        return
      }
      const archiveName = `${sanitizeFolderId(botId)}-${new Date().toISOString().replace(/[:.]/g, '-')}`
      const dest = join(root, 'archive', archiveName)
      await mkdir(join(root, 'archive'), { recursive: true })
      await rename(dir, dest)
      mainSnapshotCache.delete(dir)
      topicSnapshotCache.delete(dir)
      tailCursors.delete(join(dir, 'journal.jsonl'))
      await appendJournalRow({
        id: randomUUID(),
        time: allocateRowTime(),
        op: 'archive',
        scope: scopeKey(ownScope(botId)),
        actor: 'user',
        actorName: 'user',
        botName: bot?.name,
        to: `archive/${archiveName}`,
      }).catch(err => rt.warn('omnimux-bots: archive of the memory of %s not logged: %s', bot?.name ?? botId, err))
      rt.emitMemoryChanged?.({ op: 'archive', scope: scopeKey(ownScope(botId)) })
      return dest
    }).catch(err => rt.warn('omnimux-bots: memory of %s not archived: %s', bot?.name ?? botId, err))
  }

  function archiveGroupMemory(room) {
    if (!room?.id) return Promise.resolve()
    onBeforeArchiveGroup?.(room)
    const dir = dirOf(groupScope(room.id))
    newsMap.delete(room.id)
    mainSnapshotCache.delete(dir)
    topicSnapshotCache.delete(dir)
    tailCursors.delete(join(dir, 'journal.jsonl'))
    return queued(async () => {
      if (rt.readOnly() !== undefined) return
      await recoverPending()
      await unlink(join(root, 'summaries', `${sanitizeFolderId(room.id)}.json`)).catch(() => {})
      if (!existsSync(dir)) {
        mainSnapshotCache.delete(dir)
        topicSnapshotCache.delete(dir)
        return
      }
      const archiveName = `group-${sanitizeFolderId(room.id)}-${new Date().toISOString().replace(/[:.]/g, '-')}`
      await mkdir(join(root, 'archive'), { recursive: true })
      await rename(dir, join(root, 'archive', archiveName))
      mainSnapshotCache.delete(dir)
      topicSnapshotCache.delete(dir)
      tailCursors.delete(join(dir, 'journal.jsonl'))
      await appendJournalRow({
        id: randomUUID(),
        time: allocateRowTime(),
        op: 'archive',
        scope: scopeKey(groupScope(room.id)),
        actor: 'user',
        actorName: 'user',
        groupName: room.name,
        to: `archive/${archiveName}`,
      }).catch(() => {})
      rt.emitMemoryChanged?.({ op: 'archive', scope: scopeKey(groupScope(room.id)) })
    }).catch(err => rt.warn('omnimux-bots: memory of group %s not archived: %s', room.name, err))
  }

  function migratePrivateJournal(botId) {
    if (typeof botId !== 'string' || botId.trim() === '') return Promise.resolve({ moved: 0 })
    const scopeStr = scopeKey(ownScope(botId))
    const privatePath = join(dirOf(ownScope(botId)), 'journal.jsonl')
    return queued(async () => {
      if (rt.readOnly() !== undefined) return { moved: 0 }
      await recoverPending()
      if (!existsSync(mainJournalPath)) return { moved: 0 }
      const mainRows = readAllJournalRows(mainJournalPath)
      const movedRows = []
      const keptRows = []
      for (const row of mainRows) {
        if (row?.scope === scopeStr && row?.op !== 'archive') {
          movedRows.push(row)
        } else {
          keptRows.push(row)
        }
      }
      if (movedRows.length === 0) return { moved: 0 }

      const existingPrivate = existsSync(privatePath) ? readAllJournalRows(privatePath) : []
      const byId = new Map()
      for (const row of [...existingPrivate, ...movedRows]) {
        if (typeof row?.id === 'string') byId.set(row.id, row)
      }
      const mergedPrivate = [...byId.values()].sort((a, b) => (
        String(a.time ?? '') < String(b.time ?? '') ? -1 : String(a.time ?? '') > String(b.time ?? '') ? 1 : 0
      ))
      await writeFileAtomic(
        privatePath,
        mergedPrivate.length > 0 ? `${mergedPrivate.map(r => JSON.stringify(r)).join('\n')}\n` : '',
      )
      await writeFileAtomic(
        mainJournalPath,
        keptRows.length > 0 ? `${keptRows.map(r => JSON.stringify(r)).join('\n')}\n` : '',
      )
      tailCursors.delete(mainJournalPath)
      tailCursors.delete(privatePath)
      tombCache.clear()
      return { moved: movedRows.length }
    })
  }

  return {
    root,
    mainJournalPath,
    ownScope,
    groupScope,
    dirOf,
    scopeKey,
    parseScopeKey,
    keeperOf,
    mainLimit,
    fileLabel,
    writesTeam,
    writeDenied,
    writable,
    loadScope,
    mainEntries,
    recallEntries,
    searchEntries,
    allEntries,
    queued,
    settled,
    recover,
    recoverPending,
    publish,
    applySteps,
    writeStep,
    removeStep,
    appendStep,
    truncateStep,
    writeText: writeFileAtomic,
    writeFileAtomicSync,
    readTailCache: syncTailCache,
    botJournalPaths,
    journalPathsOf,
    readAllJournalRows,
    reverseJournalChunks,
    recentJournalSlice,
    cursorBeforeRead,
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
    migratePrivateJournal,
    archiveBotMemory,
    archiveGroupMemory,
    memoryNews: () => Object.fromEntries(newsMap),
    flush: () => writeTail.catch(() => {}),
  }
}
