/**
 * OmniMux Bots daily memory tidy scheduler and conflict-checked batch undo host shell.
 * Pure entry selection, budget checks, and audit key helpers live in `../vendor/memory-tidy-planner.js`.
 */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  HEADING,
  MAIN,
  MEMORY_LIMITS,
  addLink,
  cleanEntry,
  cleanTopic,
  entryId,
  formatEntry,
  insertEntry,
  isEmptyTopic,
  isExpired,
  isPinned,
  joinLines,
  parseMemory,
  removeLink,
  teamRepoNoiseProblem,
  topicAbout,
} from '../vendor/memory-entries.js'
import { tidyRequest, tidySystem } from '../vendor/memory-copy.js'
import {
  PROFILE_AUDIT_SKIP_MAX,
  PROFILE_SHARE_MAX,
  TIDY_CHARS_DEFAULT,
  TIDY_CHARS_MAX,
  TIDY_CHARS_MIN,
  TIDY_ENTRIES_MIN,
  TIDY_ITEMS_SHOWN,
  TIDY_NOTE_MAX,
  TIDY_SHARE_MAX,
  entryAuditKey,
  isEmptyTopicLines,
  parseTidy,
  roomInDraftTopic,
  selectPinnedContext,
  selectTidyEntries,
} from '../vendor/memory-tidy-planner.js'
import { inlineUntrusted } from '../vendor/quoted-text-fence.js'
import { redactSecretsForLog } from '../vendor/secret-mask.js'

const DEFAULT_INTERVAL_MS = 30 * 60_000
const DRIFT_DAYS = 14
const INSTRUCTIONS_CONTEXT_MAX = 2_000
const TEAM_CORE_CONTEXT_MAX = 3_000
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
    auxiliaryShot,
    languageNow,
    allEntries,
    entryProblem,
    changedSince,
    noteWindow,
    windowUsable,
    USER,
    readdGuarded,
    teamCoreLinesSync,
    teamCoreLinesAsync,
  } = memory

  const entriesMinFor = () => (
    Number.isInteger(config.memoryTidyEntriesMin) && config.memoryTidyEntriesMin > 0
      ? config.memoryTidyEntriesMin
      : TIDY_ENTRIES_MIN
  )
  const driftDaysFor = () => (
    typeof config.memoryTidyDriftDays === 'number' && Number.isFinite(config.memoryTidyDriftDays) && config.memoryTidyDriftDays >= 0
      ? config.memoryTidyDriftDays
      : DRIFT_DAYS
  )
  const profileHashOf = bot => digestSha256(`${bot?.role ?? ''}\n${bot?.instructions ?? ''}\n${bot?.workDir ?? ''}`).slice(0, 16)
  const profileDirty = new Set()
  const profileVersion = new Map()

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

  const maxChangesFor = (total, profileChanged) => (
    profileChanged
      ? Math.max(1, Math.floor(total / PROFILE_SHARE_MAX))
      : Math.max(1, Math.floor(total / TIDY_SHARE_MAX))
  )

  async function commitPlannedTidy(
    job,
    key,
    day,
    changes,
    selected,
    ended,
    {
      expiredOnly = false,
      usedLlm = false,
      skippedCrossProvider = false,
      parsedOk = false,
      profileChanged = false,
      hadPendingProfile = false,
      profileHash,
      profileAudited = false,
      isStaleNow,
    } = {},
  ) {
    const freshPrior = readLastRecord(job.scope)
    const currentFiles = loadScope(job.scope)
    const offered = unpinnedEntries(job, currentFiles)
    const batchId = randomUUID()
    const nowIso = new Date().toISOString()

    const byId = new Map(offered.map(entry => [entryId(entry), entry]))
    const draft = new Map(currentFiles.map(file => [file.file, [...file.lines]]))
    const main = currentFiles[0]
    const budget = { left: maxChangesFor(Math.min(offered.length, selected.length + ended.length), profileChanged && profileAudited) }
    const retired = []
    const items = []
    const counts = { merged: 0, moved: 0, retired: 0 }
    const take = (entry) => {
      draft.set(entry.file.file, draft.get(entry.file.file).filter(line => line !== entry.file.lines[entry.line]))
    }
    const retire = (entry, why, extra = {}) => {
      retired.push({ batch: batchId, time: nowIso, file: entry.file.file, line: entry.file.lines[entry.line], why, ...extra })
    }
    const unchanged = (expected) => {
      if (expected === undefined) return undefined
      const current = byId.get(entryId(expected))
      if (current?.file.file === expected.file.file && current.file.lines[current.line] === expected.file.lines[expected.line]) {
        return current
      }
      return undefined
    }
    const pick = at => unchanged(selected[Number(at) - 1])
    const used = new Set()
    const removedIds = new Set()

    for (const expected of ended) {
      const entry = unchanged(expected)
      if (entry === undefined) continue
      take(entry)
      retire(entry, 'ended')
      used.add(entry)
      removedIds.add(entryId(entry))
      counts.retired += 1
      items.push({ op: 'retired', text: entry.text })
    }

    for (const change of changes) {
      const op = String(change?.op ?? '')
      if (op === 'about') {
        const name = cleanTopic(change.topic)
        const lines = draft.get(`${name}.md`)
        const text = cleanEntry(change.text).slice(0, TIDY_NOTE_MAX)
        if (name === undefined || lines === undefined || text === '' || entryProblem(text) !== undefined) continue
        if (job.scope.kind === 'team' && teamRepoNoiseProblem(text) !== undefined) continue
        const kept = lines.filter(line => !/^>\s*\S/.test(line))
        const title = kept.findIndex(line => HEADING.test(line))
        while (title !== -1 && kept[title + 1] === '' && kept[title + 2] === '') kept.splice(title + 1, 1)
        kept.splice(title + 1, 0, ...(kept[title + 1] === '' ? [] : ['']), `> ${text}`)
        draft.set(`${name}.md`, kept)
        continue
      }
      if (op === 'merge') {
        const rawEntries = [...new Set((Array.isArray(change.entries) ? change.entries : []).map(pick))]
        if (rawEntries.some(entry => entry === undefined || used.has(entry))) continue
        const text = cleanEntry(change.text)
        if (rawEntries.length < 2 || rawEntries.length > budget.left || entryProblem(text) !== undefined) continue
        if (job.scope.kind === 'team' && teamRepoNoiseProblem(text, rawEntries.map(entry => entry.text)) !== undefined) continue
        if (readdGuarded?.(job.scope, text, { liveInputs: rawEntries.map(entry => ({ id: entryId(entry), text: entry.text })) }) !== undefined) continue
        budget.left -= rawEntries.length
        const entries = [...rawEntries].sort((a, b) => Number(b.file.topic === undefined) - Number(a.file.topic === undefined))
        const [first, ...rest] = entries
        const line = formatEntry(text, { ...first.meta, id: entryId(first), updated: day, merged: entries.map(entryId).join(' ') })
        draft.set(first.file.file, draft.get(first.file.file).map(item => (item === first.file.lines[first.line] ? line : item)))
        rest.forEach((entry) => {
          take(entry)
          removedIds.add(entryId(entry))
        })
        entries.forEach((entry) => {
          retire(entry, 'merged', { into: entryId(first) })
          used.add(entry)
        })
        counts.merged += entries.length
        items.push({ op: 'merged', text })
        continue
      }
      const entry = pick(change?.entry)
      if (entry === undefined || used.has(entry) || budget.left < 1) continue
      if (op === 'retire') {
        budget.left -= 1
        take(entry)
        retire(entry, String(change.why ?? '').slice(0, TIDY_NOTE_MAX) || 'retired')
        used.add(entry)
        removedIds.add(entryId(entry))
        counts.retired += 1
        items.push({ op: 'retired', text: entry.text })
      } else if (op === 'move' && entry.file.topic === undefined) {
        const raw = cleanTopic(change.topic)
        if (raw === undefined) continue
        const line = entry.file.lines[entry.line]
        const name = roomInDraftTopic(draft, job.scope, raw, line.length)
        if (name === undefined) continue
        budget.left -= 1
        take(entry)
        const base = draft.get(`${name}.md`) ?? parseMemory(`# ${name}\n`).lines
        draft.set(`${name}.md`, insertEntry(base, line))
        if (!parseMemory(joinLines(draft.get(MAIN))).links.includes(name)) draft.set(MAIN, addLink(draft.get(MAIN), name))
        used.add(entry)
        counts.moved += 1
        items.push({ op: 'moved', text: entry.text, topic: name })
      }
    }

    const touched = []
    const before = new Map(currentFiles.map(file => [file.file, file.content]))
    for (const [file, lines] of draft) {
      const emptied = file !== MAIN && isEmptyTopicLines(lines)
      const was = before.get(file) ?? null
      const now = emptied ? null : lines.length === 0 ? '' : joinLines(lines)
      if (was === now || (was === '' && lines.length === 0)) continue
      touched.push({ file, before: was, after: now })
    }
    for (const item of touched.filter(entry => entry.after === null)) {
      const name = item.file.slice(0, -3)
      draft.set(MAIN, removeLink(draft.get(MAIN), name))
    }
    const mainNow = joinLines(draft.get(MAIN))
    const mainItem = touched.find(item => item.file === MAIN)
    if (mainItem !== undefined) mainItem.after = mainNow
    else if (main.content !== mainNow && main.lines.length > 0) touched.push({ file: MAIN, before: main.content, after: mainNow })

    const remainingOpen = offered.filter(entry => !isExpired(entry, day) && !removedIds.has(entryId(entry)))
    const remainingOpenKeys = new Set(remainingOpen.map(entryAuditKey))
    const auditingProfile = job.scope.kind === 'bot' && (
      profileChanged
      || freshPrior?.profileAuditPending === true
      || (freshPrior?.profileHash !== undefined && freshPrior.profileHash !== profileHash)
    )
    const carrySkip = freshPrior?.profileAuditTarget === profileHash && Array.isArray(freshPrior?.profileAuditSkip)
      ? freshPrior.profileAuditSkip.filter(skipKey => typeof skipKey === 'string' && skipKey.includes(':'))
      : []
    const nextSkipSet = new Set(carrySkip)
    if (auditingProfile && profileAudited && budget.left > 0) {
      for (const entry of selected) {
        const live = unchanged(entry)
        if (live !== undefined) nextSkipSet.add(entryAuditKey(live))
      }
    }
    const liveSkip = [...nextSkipSet].filter(skipKey => remainingOpenKeys.has(skipKey)).slice(0, PROFILE_AUDIT_SKIP_MAX)
    const hitCap = touched.length > 0 && budget.left === 0 && remainingOpen.length > 0
    const unseenRemain = remainingOpenKeys.size <= PROFILE_AUDIT_SKIP_MAX && remainingOpen.some(entry => !nextSkipSet.has(entryAuditKey(entry)))
    const profilePassIncomplete = auditingProfile && profileAudited && (hitCap || (budget.left > 0 && unseenRemain))
    const profileAuditComplete = profileAudited && !profilePassIncomplete
    const stampedProfileHash = profileAuditComplete ? profileHash : freshPrior?.profileHash
    const profileAuditPending = job.scope.kind === 'bot'
      && !profileAuditComplete
      && (profileChanged || hadPendingProfile || freshPrior?.profileAuditPending === true)
    const stampedProfileAttemptDay = profileAuditComplete
      ? undefined
      : profileChanged
        ? day
        : hadPendingProfile
          ? undefined
          : freshPrior?.profileAttemptDay
    const stampedProfileTarget = !profileAuditPending
      ? undefined
      : auditingProfile && profileAudited && liveSkip.length > 0
        ? profileHash
        : freshPrior?.profileAuditTarget === profileHash
          ? freshPrior.profileAuditTarget
          : undefined
    const stampedProfileSkip = stampedProfileTarget === undefined
      ? []
      : auditingProfile && profileAudited
        ? liveSkip
        : carrySkip.filter(skipKey => remainingOpenKeys.has(skipKey)).slice(0, PROFILE_AUDIT_SKIP_MAX)

    const ranModelPass = usedLlm && !skippedCrossProvider && parsedOk
    const advanceRegular = ranModelPass || (!usedLlm && !expiredOnly && !profileChanged)
    const stampedTime = advanceRegular ? nowIso : freshPrior?.time
    const stampedDay = advanceRegular ? day : freshPrior?.day

    const profileFields = {
      ...(stampedProfileHash === undefined ? {} : { profileHash: stampedProfileHash }),
      ...(profileAuditPending ? { profileAuditPending: true } : {}),
      ...(stampedProfileAttemptDay === undefined ? {} : { profileAttemptDay: stampedProfileAttemptDay }),
      ...(stampedProfileTarget === undefined ? {} : { profileAuditTarget: stampedProfileTarget }),
      ...(stampedProfileSkip.length === 0 ? {} : { profileAuditSkip: stampedProfileSkip }),
    }
    const record = {
      ...(stampedTime === undefined ? {} : { time: stampedTime }),
      ...(stampedDay === undefined ? {} : { day: stampedDay }),
      ...(freshPrior?.batch === undefined ? {} : { previous: freshPrior.batch }),
      ...profileFields,
    }
    const nextStamp = {
      ...record,
      ...counts,
      ...(touched.length === 0 ? {} : { batch: batchId, batchTime: nowIso, items: items.slice(0, TIDY_ITEMS_SHOWN) }),
    }

    if (isStaleNow?.()) return { committed: false, profileAuditComplete: false }
    if (touched.length === 0) {
      if (rt.readOnly() === undefined) {
        const keepBatch = typeof freshPrior?.batch === 'string' && freshPrior.batch !== ''
        const {
          time: _oldTime,
          day: _oldDay,
          profileHash: _oldProfileHash,
          profileAuditPending: _oldProfileAuditPending,
          profileAttemptDay: _oldProfileAttemptDay,
          profileAuditTarget: _oldProfileAuditTarget,
          profileAuditSkip: _oldProfileAuditSkip,
          ...priorBase
        } = freshPrior ?? {}
        const noopStamp = keepBatch
          ? {
              ...priorBase,
              batchTime: freshPrior.batchTime ?? freshPrior.time,
              ...(stampedTime === undefined ? {} : { time: stampedTime }),
              ...(stampedDay === undefined ? {} : { day: stampedDay }),
              ...profileFields,
            }
          : nextStamp
        if (isStaleNow?.()) return { committed: false, profileAuditComplete: false }
        await writeText(statusFile(job.scope), JSON.stringify(noopStamp))
        await Promise.all(listObsoleteSnapshots(job.scope, keepBatch ? freshPrior.batch : '').map(f => unlink(f).catch(() => {})))
      }
      return { committed: true, profileAuditComplete }
    }

    const scopeFolder = dirOf(job.scope)
    const writeOps = touched.map(entry => (
      entry.after === null
        ? removeStep(join(scopeFolder, entry.file))
        : writeStep(join(scopeFolder, entry.file), entry.after)
    ))

    const retiredLogPath = join(scopeFolder, RETIRED_LOG)
    const offset = readByteLength(retiredLogPath)
    const deltaText = retired.length > 0 ? retired.map(r => `${JSON.stringify(r)}\n`).join('') : ''
    const deltaHash = retired.length > 0 ? digestSha256(deltaText) : ''

    if (retired.length > 0) writeOps.push(appendStep(retiredLogPath, deltaText, offset))
    writeOps.push(writeStep(batchSnapshotFile(job.scope, batchId), JSON.stringify({
      batch: batchId,
      scope: key,
      files: touched,
      retiredOffset: offset,
      retiredLines: retired.length,
      retiredHash: deltaHash,
    })))
    for (const staleSnapshot of listObsoleteSnapshots(job.scope, batchId)) {
      writeOps.push(removeStep(staleSnapshot))
    }
    writeOps.push(writeStep(statusFile(job.scope), JSON.stringify(nextStamp)))

    if (isStaleNow?.()) return { committed: false, profileAuditComplete: false }
    await publish({
      op: 'tidy',
      scope: key,
      steps: writeOps,
      row: {
        op: 'tidy',
        scope: key,
        batch: batchId,
        ...counts,
        actor: job.keeper.id,
        actorName: job.keeper.name,
        auto: true,
      },
    })
    return { committed: true, profileAuditComplete }
  }

  async function runScopeTidy(job, { expiredOnly = false, reason = 'changed' } = {}) {
    const scopeId = scopeKey(job.scope)
    const currentDay = today()
    const profileChanged = reason === 'profile'
    const minEntries = profileChanged ? 1 : entriesMinFor()

    if (!expiredOnly) await noteWindow?.(job.keeper)?.catch?.(() => {})
    const loadedFiles = await settled(() => loadScope(job.scope))
    const unpinned = unpinnedEntries(job, loadedFiles)
    const pinned = activePinnedEntries(job, loadedFiles, currentDay)
    const expired = unpinned.filter(e => isExpired(e, currentDay))
    const active = unpinned.filter(e => !isExpired(e, currentDay))

    const profileEpoch = job.scope.kind === 'bot' ? (profileVersion.get(scopeId) ?? 0) : 0
    const profileHash = job.scope.kind === 'bot' ? profileHashOf(job.keeper) : undefined
    const hadPendingProfile = job.scope.kind === 'bot' && profileDirty.has(scopeId)
    const priorForSelection = job.scope.kind === 'bot' && profileChanged ? readLastRecord(job.scope) : undefined
    const priorSkipKeys = job.scope.kind === 'bot' && profileChanged
      && priorForSelection?.profileAuditTarget === profileHash
      && Array.isArray(priorForSelection?.profileAuditSkip)
      ? new Set(priorForSelection.profileAuditSkip.filter(skipKey => typeof skipKey === 'string' && skipKey.includes(':')))
      : undefined

    const { selected, omitted } = selectTidyEntries(active, computeTidyBudget(job.keeper), priorSkipKeys)
    let profileAudited = false
    let teamCoreSnapshot = ''
    let usedLlm = false
    let skippedCrossProvider = false
    let parsedOk = false
    let modelChanges = []

    if (job.scope.kind === 'bot' && profileChanged && active.length === 0) {
      await rt.loadSecrets?.()
      if (rt.groupVaultUnavailable?.() !== true) profileAudited = true
    } else if (!expiredOnly && selected.length >= minEntries) {
      if (job.scope.kind === 'bot' && rt.botOf(job.keeper.id) === undefined) return
      const cap = maxChangesFor(selected.length + expired.length, profileChanged)
      const cacheKey = job.scope.kind === 'group'
        ? `mem-tidy:group:${job.scope.roomId}`
        : (job.scope.kind === 'team' ? 'mem-tidy:team' : `mem-tidy:${job.keeper.id}`)
      const existingTopics = loadedFiles.slice(1)
        .filter(file => file.topic !== undefined && !isEmptyTopic(file.lines))
        .map(file => ({ name: file.topic, about: topicAbout(file) }))

      if (job.scope.kind === 'bot' || job.scope.kind === 'group') await rt.loadSecrets?.()
      if (job.scope.kind === 'group' && rt.groupVaultUnavailable?.()) return
      const vaultUnavailable = job.scope.kind === 'bot' && rt.groupVaultUnavailable?.() === true
      if (profileChanged && vaultUnavailable) return

      let crossProviderUsed = false
      const scrubReference = (text) => {
        if (typeof text !== 'string' || text === '') return ''
        return redactSecretsForLog(rt.redactSecrets?.(text) ?? text)
      }
      const rawInstructions = job.scope.kind === 'bot' && !vaultUnavailable && typeof job.keeper.instructions === 'string'
        ? job.keeper.instructions.trim()
        : ''
      const scrubbedInstructions = scrubReference(rawInstructions).trim()
      const instructions = scrubbedInstructions === ''
        ? undefined
        : scrubbedInstructions.length > INSTRUCTIONS_CONTEXT_MAX
          ? `${scrubbedInstructions.slice(0, INSTRUCTIONS_CONTEXT_MAX)} [...]`
          : scrubbedInstructions
      const rawRole = job.scope.kind === 'bot' && !vaultUnavailable && typeof job.keeper.role === 'string'
        ? job.keeper.role.trim()
        : ''
      const scrubbedRole = scrubReference(rawRole).trim()
      const role = scrubbedRole === '' ? undefined : scrubbedRole
      const teamCore = job.scope.kind === 'bot' && typeof teamCoreLinesAsync === 'function'
        ? await teamCoreLinesAsync(TEAM_CORE_CONTEXT_MAX).catch(() => [])
        : []
      teamCoreSnapshot = teamCore.join('\n')

      const baseTidyArgs = {
        entries: selected,
        pinned: selectPinnedContext(pinned),
        topics: existingTopics,
        omitted,
        today: currentDay,
        language: languageNow(),
        teamCore,
      }
      const request = tidyRequest({ ...baseTidyArgs, role, instructions })
      const crossProviderRequest = role === undefined && instructions === undefined ? undefined : tidyRequest(baseTidyArgs)
      const tag = {
        sessionId: job.scope.kind === 'group' ? job.scope.roomId : rt.chatOf(job.keeper.id),
        kind: 'memory',
        cacheKey,
      }
      const shotOptions = {
        ...(job.scope.kind === 'group' ? { roomId: job.scope.roomId } : {}),
        ...(job.scope.kind === 'bot' ? { privacyRestricted: job.keeper?.private === true } : {}),
        ...(crossProviderRequest === undefined ? {} : { crossProviderText: crossProviderRequest }),
        ...(profileChanged ? { forbidCrossProvider: true } : {}),
        onCrossProvider: () => { crossProviderUsed = true },
        validate: raw => parseTidy(raw) !== undefined,
        taskLabel: 'memory tidy',
      }

      usedLlm = true
      let rawReply
      const runTidyShot = auxiliaryShot ?? botShot
      try {
        rawReply = await runTidyShot(
          job.keeper,
          tidySystem({ who: job.who, max: cap, scopeKind: job.scope.kind, profileChanged }),
          request,
          tag,
          shotOptions,
        )
      } catch (err) {
        if (err?.code === 'MEMORY_CROSS_PROVIDER_SKIPPED') {
          skippedCrossProvider = true
          crossProviderUsed = true
          if (profileChanged && selected.length >= entriesMinFor()) {
            const prior = readLastRecord(job.scope)
            const regularChanged = prior?.day !== currentDay && changedSince(scopeId, prior?.time)
            const driftDays = driftDaysFor()
            const lastMs = prior?.time === undefined ? Number.NaN : Date.parse(prior.time)
            const regularDrift = prior?.day !== currentDay && driftDays > 0 && Number.isFinite(lastMs) && Date.now() - lastMs >= driftDays * 86_400_000
            if (regularChanged || regularDrift) {
              const safeCap = maxChangesFor(selected.length + expired.length, false)
              const safeReq = tidyRequest(baseTidyArgs)
              rawReply = await botShot(
                job.keeper,
                tidySystem({ who: job.who, max: safeCap, scopeKind: job.scope.kind, profileChanged: false }),
                safeReq,
                tag,
              )
              skippedCrossProvider = false
            }
          }
        } else {
          throw err
        }
      }

      if (!skippedCrossProvider) {
        const parsed = parseTidy(rawReply)
        if (parsed === undefined) {
          rt.warn('omnimux-bots: the memory tidy of %s got no list of changes from the model', scopeId)
          if (expired.length === 0) throw new Error('the memory tidy got no list of changes from the model')
        } else {
          parsedOk = true
          modelChanges = parsed
          if (job.scope.kind === 'bot' && !vaultUnavailable && !crossProviderUsed) profileAudited = true
        }
      }
    }

    const isStaleNow = () => {
      const cur = rt.botOf(job.keeper.id)
      if (cur === undefined) return true
      if (job.scope.kind !== 'bot') return false
      return (profileVersion.get(scopeId) ?? 0) !== profileEpoch || profileHashOf(cur) !== profileHash
    }

    let commitOutcome = { committed: false, profileAuditComplete: false }
    await queued(async () => {
      await recoverPending()
      if (isStaleNow()) return
      if (job.scope.kind === 'bot' && usedLlm && modelChanges.length > 0 && typeof teamCoreLinesSync === 'function') {
        const liveTeamCore = teamCoreLinesSync(TEAM_CORE_CONTEXT_MAX)
        if (liveTeamCore.join('\n') !== teamCoreSnapshot) return
      }
      if (isStaleNow()) return
      writable(job.scope, USER)
      commitOutcome = await commitPlannedTidy(job, scopeId, currentDay, modelChanges, selected, expired, {
        expiredOnly,
        usedLlm,
        skippedCrossProvider,
        parsedOk,
        profileChanged,
        hadPendingProfile,
        profileHash,
        profileAudited,
        isStaleNow,
      })
    })
    if (commitOutcome.committed && (profileVersion.get(scopeId) ?? 0) === profileEpoch && (commitOutcome.profileAuditComplete || profileChanged)) {
      profileDirty.delete(scopeId)
    }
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
      const extractLinesFromJsonl = (rawText) => {
        const lines = []
        for (const row of String(rawText ?? '').split('\n')) {
          if (!row) continue
          try {
            const rec = JSON.parse(row)
            if (typeof rec?.line === 'string' && rec.line !== '') lines.push(rec.line)
          } catch (err) {
            rt.warn?.('omnimux-bots: skipped unreadable retired memory row during undo for %s: %s', scopeId, err?.message ?? err)
          }
        }
        return lines
      }
      let restoredLines = []
      if (typeof snap.retiredOffset === 'number') {
        const tail = readAppendedTail(retiredLogPath, snap.retiredOffset)
        if (tail === undefined) throw codedError(conflictMsg, 'conflict')
        if ((snap.retiredLines ?? 0) === 0) {
          if (tail.length !== 0) throw codedError(conflictMsg, 'conflict')
        } else {
          if (digestSha256(tail) !== snap.retiredHash) throw codedError(conflictMsg, 'conflict')
          restoredLines = extractLinesFromJsonl(tail.toString('utf8'))
          steps.push(snap.retiredOffset === 0 ? removeStep(retiredLogPath) : truncateStep(retiredLogPath, snap.retiredOffset))
        }
      } else if (typeof snap.retiredBefore === 'string') {
        const currentRetired = readFileOrNull(RETIRED_LOG) ?? ''
        if (!currentRetired.startsWith(snap.retiredBefore)) {
          throw codedError(conflictMsg, 'conflict')
        }
        const removedPart = currentRetired.slice(snap.retiredBefore.length)
        restoredLines = extractLinesFromJsonl(removedPart)
        steps.push(snap.retiredBefore === '' ? removeStep(retiredLogPath) : writeStep(retiredLogPath, snap.retiredBefore))
      }

      steps.push(removeStep(batchSnapshotFile(scope, batch)))
      const { batch: _b, batchTime: _bt, items: _i, ...rest } = latest
      steps.push(writeStep(statusFile(scope), JSON.stringify({ ...rest, undone: batch })))

      await publish({
        op: 'tidy-undo',
        scope: scopeId,
        steps,
        row: {
          op: 'tidy-undo',
          scope: scopeId,
          batch,
          actor: 'user',
          actorName: 'user',
          ...(restoredLines.length > 0 ? { restoredLines } : {}),
        },
      })
    })
  }

  function tidyView(scopes) {
    const records = Object.entries(scopes)
      .map(([tag, scope]) => ({ tag, ...readLastRecord(scope) }))
      .filter(entry => entry.batch !== undefined)
      .sort((a, b) => String(b.batchTime ?? b.time ?? '').localeCompare(String(a.batchTime ?? a.time ?? '')))
    const latest = records[0]
    if (!latest) return null
    return {
      scope: latest.tag,
      batch: latest.batch,
      at: latest.batchTime ?? latest.time,
      merged: latest.merged,
      moved: latest.moved,
      retired: latest.retired,
      items: latest.items ?? [],
    }
  }

  function scopeEntryCounts(job, day) {
    try {
      const list = searchEntries(job.scope)
        .filter(entry => (job.scope.kind !== 'team' || entry.file.topic !== undefined) && !isPinned(entry))
      let open = 0
      let expired = false
      for (const entry of list) {
        if (isExpired(entry, day)) expired = true
        else open += 1
      }
      return { open, expired }
    } catch {
      return { open: 0, expired: false }
    }
  }

  function reasonToTidy(job) {
    const last = readLastRecord(job.scope)
    const day = today()
    const key = scopeKey(job.scope)
    if (job.scope.kind === 'bot' && rt.groupVaultUnavailable?.() !== true) {
      const dirty = profileDirty.has(key)
      const persistedPending = last?.profileAuditPending === true
        || (last?.profileHash !== undefined && last.profileHash !== profileHashOf(job.keeper))
      if (dirty || (last?.profileAttemptDay !== day && persistedPending)) {
        const { open } = scopeEntryCounts(job, day)
        if (open > 0) return 'profile'
        profileDirty.delete(key)
      }
    }
    if (last?.day === day) return undefined
    if (changedSince(key, last?.time)) return 'changed'
    const { open, expired } = scopeEntryCounts(job, day)
    if (open >= entriesMinFor()) {
      const driftDays = driftDaysFor()
      if (driftDays > 0 && last?.time !== undefined) {
        const lastMs = Date.parse(last.time)
        if (Number.isFinite(lastMs) && Date.now() - lastMs >= driftDays * 86_400_000) return 'drift'
      }
    }
    return expired ? 'expired' : undefined
  }

  const failureMap = new Map()
  const activeTidies = new Map()
  let roundRobinCursor = 0
  let inFlight = false
  let stopped = false

  function runSingleFlightTidy(job, opts) {
    const key = scopeKey(job.scope)
    const existing = activeTidies.get(key)
    if (existing) return existing
    rt.emitMemoryChanged?.({ op: 'tidy-start', scope: key })
    const promise = runScopeTidy(job, opts).finally(() => {
      if (activeTidies.get(key) === promise) activeTidies.delete(key)
      rt.emitMemoryChanged?.({ op: 'tidy-end', scope: key })
    })
    activeTidies.set(key, promise)
    return promise
  }

  function isTidying(scopes) {
    if (!scopes || typeof scopes !== 'object') return false
    return Object.values(scopes).some(scope => scope && activeTidies.has(scopeKey(scope)))
  }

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
        if (activeTidies.has(key)) continue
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
        await runSingleFlightTidy(chosen.job, { expiredOnly: chosen.reason === 'expired', reason: chosen.reason })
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

  const persistProfilePending = (scope, key, epoch) => queued(async () => {
    await recoverPending()
    if (rt.readOnly() !== undefined) return
    if ((profileVersion.get(key) ?? 0) !== epoch) return
    const cur = rt.botOf(scope.botId)
    if (cur === undefined) return
    const freshPrior = readLastRecord(scope)
    const { open } = scopeEntryCounts({ scope, keeper: cur }, today())
    if (open === 0 && freshPrior?.profileAuditPending !== true) return
    if (rt.readOnly() !== undefined || (profileVersion.get(key) ?? 0) !== epoch || rt.botOf(scope.botId) === undefined) return
    const {
      profileAttemptDay: _oldProfileAttemptDay,
      profileAuditTarget: _oldProfileAuditTarget,
      profileAuditSkip: _oldProfileAuditSkip,
      ...priorBase
    } = freshPrior ?? {}
    await writeText(statusFile(scope), JSON.stringify({ ...priorBase, profileAuditPending: true }))
  })

  const offBotUpdate = rt.onBotUpdate?.(({ bot, prev }) => {
    if (!bot) return
    const scope = ownScope(bot.id)
    const key = scopeKey(scope)
    if (bot.role !== prev?.role || bot.instructions !== prev?.instructions || bot.workDir !== prev?.workDir) {
      failureMap.delete(key)
      const epoch = (profileVersion.get(key) ?? 0) + 1
      profileVersion.set(key, epoch)
      profileDirty.add(key)
      return persistProfilePending(scope, key, epoch)
    }
  })

  let timerHandle
  if (config.memoryTidy !== false) {
    timerHandle = setInterval(() => void tidyTick(), config.memoryTidyEveryMs ?? DEFAULT_INTERVAL_MS)
    timerHandle.unref?.()
  }

  async function tidyNow(key) {
    await rt.load()
    const existing = activeTidies.get(key)
    if (existing) {
      await existing
      return
    }
    const job = enumerateScopes().find(item => scopeKey(item.scope) === key)
    if (!job) return
    const last = readLastRecord(job.scope)
    const dirty = job.scope.kind === 'bot' && (
      profileDirty.has(key)
      || last?.profileAuditPending === true
      || (last?.profileHash !== undefined && last.profileHash !== profileHashOf(job.keeper))
    )
    if (dirty || last?.day !== today()) {
      await runSingleFlightTidy(job, { reason: dirty ? 'profile' : 'changed' })
      failureMap.delete(key)
    }
  }

  function forgetScope(key) {
    if (typeof key === 'string') {
      failureMap.delete(key)
      profileDirty.delete(key)
      profileVersion.delete(key)
    }
  }

  function close() {
    if (stopped) return
    stopped = true
    if (timerHandle !== undefined) {
      clearInterval(timerHandle)
      timerHandle = undefined
    }
    try {
      offBotUpdate?.()
    } catch (err) {
      rt.warn?.('omnimux-bots: offBotUpdate close skipped', err)
    }
    failureMap.clear()
    profileDirty.clear()
    profileVersion.clear()
  }

  return {
    tidyView,
    undoTidy,
    tidyNow,
    tidyTick,
    isTidying,
    forgetScope,
    close,
  }
}
