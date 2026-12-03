/**
 * OmniMux Bots daily memory tidy scheduler and conflict-checked batch undo host shell.
 * Pure entry selection, budget checks, and draft planning live in `../vendor/memory-tidy-planner.js`.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { entryId, isExpired, isPinned } from '../vendor/memory-entries.js'
import { tidyRequest, tidySystem } from '../vendor/memory-copy.js'
import {
  TIDY_CHARS_DEFAULT,
  TIDY_CHARS_MAX,
  TIDY_CHARS_MIN,
  TIDY_ENTRIES_MIN,
  TIDY_ITEMS_SHOWN,
  TIDY_SHARE_MAX,
  parseTidy,
  planTidyMutations,
  selectPinnedContext,
  selectTidyEntries,
} from '../vendor/memory-tidy-planner.js'
import { inlineUntrusted } from '../vendor/quoted-text-fence.js'

const DEFAULT_INTERVAL_MS = 30 * 60_000
const RETIRED_LOG = 'retired.jsonl'
const RETRY_SCHEDULE_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 12 * 60 * 60_000]

function digestSha256(payload) {
  return createHash('sha256').update(payload).digest('hex')
}

function readByteLength(filePath) {
  try {
    return statSync(filePath, { throwIfNoEntry: false })?.size ?? 0
  } catch {
    return 0
  }
}

function readAppendedTail(filePath, offset) {
  let fd
  try {
    fd = openSync(filePath, 'r')
  } catch (err) {
    if (err?.code === 'ENOENT') return offset === 0 ? Buffer.alloc(0) : undefined
    throw err
  }
  try {
    const totalSize = fstatSync(fd).size
    if (totalSize < offset) return undefined
    const byteCount = totalSize - offset
    const buffer = Buffer.alloc(byteCount)
    let cursor = 0
    while (cursor < byteCount) {
      const bytesRead = readSync(fd, buffer, cursor, byteCount - cursor, offset + cursor)
      if (bytesRead === 0) break
      cursor += bytesRead
    }
    return buffer.subarray(0, cursor)
  } finally {
    closeSync(fd)
  }
}

function codedError(message, code) {
  return Object.assign(new Error(message), { code })
}

export function installTidy(rt, memory) {
  const { config = {} } = rt
  const {
    TEAM,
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
    languageNow,
    allEntries,
    entryProblem,
    changedSince,
    noteWindow,
    windowUsable,
    USER,
    readdGuarded,
  } = memory

  const statusFile = scope => join(dirOf(scope), 'tidied.json')
  const snapshotFolder = scope => join(dirOf(scope), 'tidy')
  const batchSnapshotFile = (scope, batchId) => join(snapshotFolder(scope), `${batchId}.json`)

  function readLastRecord(scope) {
    try {
      return JSON.parse(readFileSync(statusFile(scope), 'utf8'))
    } catch {
      return undefined
    }
  }

  function listObsoleteSnapshots(scope, activeBatch) {
    const folder = snapshotFolder(scope)
    try {
      return readdirSync(folder)
        .filter(entry => entry.endsWith('.json') && entry !== `${activeBatch}.json`)
        .map(entry => join(folder, entry))
    } catch {
      return []
    }
  }

  function enumerateScopes() {
    const state = rt.state ?? {}
    const botJobs = Object.values(state.bots ?? {}).map(bot => ({
      scope: ownScope(bot.id),
      keeper: bot,
      who: `one Bot, ${inlineUntrusted(bot.name)}`,
    }))
    const roomJobs = Object.values(state.rooms ?? {}).flatMap((room) => {
      const keeper = keeperOf(room)
      return keeper
        ? [{ scope: groupScope(room.id), keeper, who: `one group chat, "${inlineUntrusted(room.name)}"` }]
        : []
    })
    const leadBot = Object.values(state.bots ?? {}).find(bot => rt.isMain(bot.id))
    const teamJob = leadBot ? [{ scope: TEAM, keeper: leadBot, who: 'the notes a team of Bots shares' }] : []
    return [...botJobs, ...roomJobs, ...teamJob]
  }

  const scopeEntriesFor = (job, files) => allEntries(job.scope.kind === 'team' ? files.slice(1) : files)
  const unpinnedEntries = (job, files) => scopeEntriesFor(job, files).filter(entry => !isPinned(entry))
  const activePinnedEntries = (job, files, day) => scopeEntriesFor(job, files).filter(entry => isPinned(entry) && !isExpired(entry, day))

  function computeTidyBudget(botKeeper) {
    const windowChars = windowUsable?.(botKeeper)
    if (windowChars === undefined) return TIDY_CHARS_DEFAULT
    const quarter = Math.floor(windowChars * 0.25)
    return Math.max(TIDY_CHARS_MIN, Math.min(TIDY_CHARS_MAX, quarter))
  }

  async function commitPlannedTidy(job, key, day, changes, selected, ended, previousStamp) {
    const currentFiles = loadScope(job.scope)
    const currentEntries = unpinnedEntries(job, currentFiles)
    const batchId = randomUUID()
    const nowIso = new Date().toISOString()

    const plan = planTidyMutations({
      files: currentFiles,
      offered: currentEntries,
      ended,
      changes,
      numbered: selected,
      scope: job.scope,
      batch: batchId,
      time: nowIso,
      entryProblem,
      isReaddGuarded: (text, liveInputs) => readdGuarded?.(job.scope, text, { liveInputs }) !== undefined,
    })

    const nextStamp = {
      time: nowIso,
      day,
      ...(previousStamp?.batch !== undefined ? { previous: previousStamp.batch } : {}),
      ...plan.counts,
      ...(plan.touched.length > 0 ? { batch: batchId, items: plan.items.slice(0, TIDY_ITEMS_SHOWN) } : {}),
    }

    if (plan.touched.length === 0) {
      if (rt.readOnly() === undefined) {
        await writeText(statusFile(job.scope), JSON.stringify(nextStamp))
        await Promise.all(listObsoleteSnapshots(job.scope, '').map(f => unlink(f).catch(() => {})))
      }
      return
    }

    const scopeFolder = dirOf(job.scope)
    const writeOps = plan.touched.map(entry => (
      entry.after === null
        ? removeStep(join(scopeFolder, entry.file))
        : writeStep(join(scopeFolder, entry.file), entry.after)
    ))

    const retiredLogPath = join(scopeFolder, RETIRED_LOG)
    const offset = readByteLength(retiredLogPath)
    const deltaText = plan.retired.length > 0 ? plan.retired.map(r => `${JSON.stringify(r)}\n`).join('') : ''
    const deltaHash = plan.retired.length > 0 ? digestSha256(deltaText) : ''

    if (plan.retired.length > 0) writeOps.push(appendStep(retiredLogPath, deltaText, offset))
    writeOps.push(writeStep(batchSnapshotFile(job.scope, batchId), JSON.stringify({
      batch: batchId,
      scope: key,
      files: plan.touched,
      retiredOffset: offset,
      retiredLines: plan.retired.length,
      retiredHash: deltaHash,
    })))
    for (const staleSnapshot of listObsoleteSnapshots(job.scope, batchId)) {
      writeOps.push(removeStep(staleSnapshot))
    }
    writeOps.push(writeStep(statusFile(job.scope), JSON.stringify(nextStamp)))

    await publish({
      op: 'tidy',
      scope: key,
      steps: writeOps,
      row: {
        op: 'tidy',
        scope: key,
        batch: batchId,
        ...plan.counts,
        actor: job.keeper.id,
        actorName: job.keeper.name,
        auto: true,
      },
    })
  }

  async function runScopeTidy(job, { expiredOnly = false } = {}) {
    const scopeId = scopeKey(job.scope)
    const prevRecord = readLastRecord(job.scope)
    const currentDay = today()

    if (!expiredOnly) await noteWindow?.(job.keeper)?.catch?.(() => {})
    const loadedFiles = await settled(() => loadScope(job.scope))
    const unpinned = unpinnedEntries(job, loadedFiles)
    const pinned = activePinnedEntries(job, loadedFiles, currentDay)
    const expired = unpinned.filter(e => isExpired(e, currentDay))
    const active = unpinned.filter(e => !isExpired(e, currentDay))
    const { selected, omitted } = selectTidyEntries(active, computeTidyBudget(job.keeper))

    let modelChanges = []
    if (!expiredOnly && selected.length >= TIDY_ENTRIES_MIN) {
      const cap = Math.max(1, Math.floor((selected.length + expired.length) / TIDY_SHARE_MAX))
      const cacheKey = job.scope.kind === 'group'
        ? `mem-tidy:group:${job.scope.roomId}`
        : (job.scope.kind === 'team' ? 'mem-tidy:team' : `mem-tidy:${job.keeper.id}`)
      const rawReply = await botShot(
        job.keeper,
        tidySystem({ who: job.who, max: cap }),
        tidyRequest({
          entries: selected,
          pinned: selectPinnedContext(pinned),
          omitted,
          language: languageNow(),
        }),
        {
          sessionId: job.scope.kind === 'group' ? job.scope.roomId : rt.chatOf(job.keeper.id),
          kind: 'memory',
          cacheKey,
        },
      )
      const parsed = parseTidy(rawReply)
      if (parsed === undefined) {
        rt.warn('omnimux-bots: the memory tidy of %s got no list of changes from the model', scopeId)
      } else {
        modelChanges = parsed
      }
    }

    await queued(async () => {
      await recoverPending()
      if (rt.botOf(job.keeper.id) === undefined) return
      writable(job.scope, USER)
      await commitPlannedTidy(job, scopeId, currentDay, modelChanges, selected, expired, prevRecord)
    })
  }

  async function undoTidy(scope, batch) {
    const scopeId = scopeKey(scope)
    await queued(async () => {
      await recoverPending()
      writable(scope, USER)

      const latest = readLastRecord(scope)
      if (!batch || latest?.batch !== batch) {
        throw codedError('That tidy is not the latest one of this memory.', 'memory/no-match')
      }

      const conflictMsg = 'This memory has changed since that tidy, so it cannot be undone as a whole.'
      let snap
      try {
        snap = JSON.parse(readFileSync(batchSnapshotFile(scope, batch), 'utf8'))
      } catch {
        throw codedError(conflictMsg, 'conflict')
      }

      const folder = dirOf(scope)
      const readFileOrNull = (rel) => {
        try { return readFileSync(join(folder, rel), 'utf8') } catch { return null }
      }
      if (!Array.isArray(snap.files) || snap.files.some(f => readFileOrNull(f.file) !== f.after)) {
        throw codedError(conflictMsg, 'conflict')
      }

      const steps = snap.files.map(f => (
        f.before === null ? removeStep(join(folder, f.file)) : writeStep(join(folder, f.file), f.before)
      ))

      const retiredLogPath = join(folder, RETIRED_LOG)
      if (typeof snap.retiredOffset === 'number') {
        const tail = readAppendedTail(retiredLogPath, snap.retiredOffset)
        if (tail === undefined) throw codedError(conflictMsg, 'conflict')
        if ((snap.retiredLines ?? 0) === 0) {
          if (tail.length !== 0) throw codedError(conflictMsg, 'conflict')
        } else {
          if (digestSha256(tail) !== snap.retiredHash) throw codedError(conflictMsg, 'conflict')
          steps.push(snap.retiredOffset === 0 ? removeStep(retiredLogPath) : truncateStep(retiredLogPath, snap.retiredOffset))
        }
      } else if (typeof snap.retiredBefore === 'string') {
        steps.push(snap.retiredBefore === '' ? removeStep(retiredLogPath) : writeStep(retiredLogPath, snap.retiredBefore))
      }

      steps.push(removeStep(batchSnapshotFile(scope, batch)))
      const { batch: _b, items: _i, ...rest } = latest
      steps.push(writeStep(statusFile(scope), JSON.stringify({ ...rest, undone: batch })))

      await publish({
        op: 'tidy-undo',
        scope: scopeId,
        steps,
        row: { op: 'tidy-undo', scope: scopeId, batch, actor: 'user', actorName: 'user' },
      })
    })
  }

  function tidyView(scopes) {
    const records = Object.entries(scopes)
      .map(([tag, scope]) => ({ tag, ...readLastRecord(scope) }))
      .filter(entry => entry.batch !== undefined)
      .sort((a, b) => String(b.time).localeCompare(String(a.time)))
    const latest = records[0]
    if (!latest) return null
    return {
      scope: latest.tag,
      batch: latest.batch,
      at: latest.time,
      merged: latest.merged,
      moved: latest.moved,
      retired: latest.retired,
      items: latest.items ?? [],
    }
  }

  function scopeHasExpiredEntries(job, day) {
    try {
      return searchEntries(job.scope).some(entry => (
        (job.scope.kind !== 'team' || entry.file.topic !== undefined)
        && !isPinned(entry)
        && isExpired(entry, day)
      ))
    } catch {
      return false
    }
  }

  function reasonToTidy(job) {
    const last = readLastRecord(job.scope)
    const day = today()
    if (last?.day === day) return undefined
    if (changedSince(scopeKey(job.scope), last?.time)) return 'changed'
    return scopeHasExpiredEntries(job, day) ? 'expired' : undefined
  }

  const failureMap = new Map()
  let roundRobinCursor = 0
  let inFlight = false
  let stopped = false

  function nextBackoffMs(attempts) {
    if (typeof config.memoryTidyBackoffMs === 'number' && config.memoryTidyBackoffMs >= 0) {
      return config.memoryTidyBackoffMs
    }
    return RETRY_SCHEDULE_MS[Math.min(attempts - 1, RETRY_SCHEDULE_MS.length - 1)]
  }

  async function tidyTick() {
    if (stopped || inFlight || rt.readOnly() !== undefined) return
    inFlight = true
    try {
      await rt.load()
      if (stopped) return
      const scopeList = enumerateScopes()
      if (scopeList.length === 0) return

      const now = Date.now()
      const start = roundRobinCursor % scopeList.length
      let chosen
      for (let offset = 0; offset < scopeList.length; offset += 1) {
        const idx = (start + offset) % scopeList.length
        const job = scopeList[idx]
        const key = scopeKey(job.scope)
        const prior = failureMap.get(key)
        if (prior && now < prior.until) continue
        const reason = reasonToTidy(job)
        if (reason !== undefined) {
          chosen = { job, key, reason, idx }
          break
        }
      }
      if (!chosen) return
      roundRobinCursor = (chosen.idx + 1) % scopeList.length

      try {
        await runScopeTidy(chosen.job, { expiredOnly: chosen.reason === 'expired' })
        failureMap.delete(chosen.key)
      } catch (err) {
        const attempts = (failureMap.get(chosen.key)?.count ?? 0) + 1
        failureMap.set(chosen.key, { count: attempts, until: Date.now() + nextBackoffMs(attempts) })
        rt.warn('omnimux-bots: the memory tidy of %s failed: %s', chosen.key, err?.message ?? err)
      }
    } catch (err) {
      rt.warn('omnimux-bots: the memory tidy failed: %s', err?.message ?? err)
    } finally {
      inFlight = false
    }
  }

  let timerHandle
  if (config.memoryTidy !== false) {
    timerHandle = setInterval(() => void tidyTick(), config.memoryTidyEveryMs ?? DEFAULT_INTERVAL_MS)
    timerHandle.unref?.()
  }

  async function tidyNow(key) {
    await rt.load()
    const job = enumerateScopes().find(item => scopeKey(item.scope) === key)
    if (job && readLastRecord(job.scope)?.day !== today()) {
      await runScopeTidy(job)
      failureMap.delete(key)
    }
  }

  function forgetScope(key) {
    if (typeof key === 'string') failureMap.delete(key)
  }

  function close() {
    if (stopped) return
    stopped = true
    if (timerHandle !== undefined) {
      clearInterval(timerHandle)
      timerHandle = undefined
    }
    failureMap.clear()
  }

  return {
    tidyView,
    undoTidy,
    tidyNow,
    tidyTick,
    forgetScope,
    close,
  }
}
