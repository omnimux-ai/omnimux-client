import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  EMPTY_MAIN,
  MAIN,
  MEMORY_LIMITS,
  NO_MATCH,
  REFUSED,
  TEAM_SHARED,
  addLink,
  bodySize,
  cleanEntry,
  cleanTopic,
  entryId,
  formatEntry,
  insertEntry,
  isEmptyTopic,
  joinLines,
  matchEntries,
  parseAsk,
  parseMemory,
  removeLink,
  splitMeta,
  squash,
} from '../vendor/memory-entries.js'
import {
  SUMMARY_SYSTEM,
  askRequest,
  askSystem,
  groupSummaryRequest,
  summaryRequest,
} from '../vendor/memory-copy.js'
import { SYSTEM_USER_ACTOR, TEAM_SCOPE, createCodedError, sanitizeFolderId } from './memory-store.js'
import { sliceSafe } from './delivery.js'
import {
  ASK_CHANGE_CAP,
  ASK_TEXT_CAP,
  HISTORY_PAGE_SIZE,
  SUMMARY_TEXT_CAP,
  buildActiveFileLines,
  clipSummaryLines,
  fileDisplayName,
  isFlatMarkdownFile,
  isRestoreEntryLine,
  resolvePanelScope,
  selectAskEntries,
  serializePanelEntries,
  validateMemoryConfigPatch,
} from './memory-helpers.js'

export function createMemoryPanel({
  rt,
  store,
  summariesDir,
  scopeDisplayLabel,
  today,
  currentLanguage,
  botShot,
  estimatePanelCharBudget,
  tidySvc,
  isClosed,
}) {
  const {
    ownScope,
    groupScope,
    dirOf,
    scopeKey,
    parseScopeKey,
    keeperOf,
    mainLimit,
    writable,
    loadScope,
    allEntries,
    queued,
    settled,
    recoverPending,
    publish,
    writeStep,
    removeStep,
    writeText,
    journalPathsOf,
    readAllJournalRows,
    reverseJournalChunks,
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
  } = store

  const summaryCache = new Map()
  const summaryFailures = new Map()
  const activeSummaries = new Map()

  const summaryPathFor = id => join(summariesDir, `${sanitizeFolderId(id)}.json`)

  function readCachedSummary(id) {
    if (summaryCache.has(id)) return summaryCache.get(id)
    const file = summaryPathFor(id)
    if (!existsSync(file)) return undefined
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed.hash === 'string' && typeof parsed.text === 'string') {
        summaryCache.set(id, parsed)
        return parsed
      }
    } catch {
      // Ignore corrupt summary cache files and regenerate on demand.
    }
    return undefined
  }

  function resolvePanelTarget(body) {
    if (body?.roomId !== undefined && body.roomId !== null && String(body.roomId) !== '') {
      const room = rt.roomOf(String(body.roomId))
      if (!room) throw createCodedError('Unknown group chat', 'not-found')
      return {
        id: room.id,
        name: room.name,
        group: true,
        keeper: keeperOf(room),
        tag: { sessionId: rt.sessionOfRoom?.(room) ?? room.id, kind: 'memory' },
        scopes: { group: groupScope(room.id) },
      }
    }
    const bot = rt.botOf(String(body?.botId ?? ''))
    if (!bot) throw createCodedError('Unknown Bot', 'not-found')
    return {
      id: bot.id,
      name: bot.name,
      group: false,
      keeper: bot,
      tag: { sessionId: rt.chatOf(bot.id), kind: 'memory', cacheKey: `mem-panel:${bot.id}` },
      scopes: { own: ownScope(bot.id), team: TEAM_SCOPE },
    }
  }

  const panelIdBody = panel => (panel.group ? { roomId: panel.id } : { botId: panel.id })

  const panelScopeLabel = (panel, scope) => (
    scope.kind === 'team' ? 'the team memory' : panel.group ? 'the group memory' : `${panel.name}'s memory`
  )

  function launchPanelSummary(panel, loaded, language, hash, day) {
    if (isClosed()) return
    const { keeper } = panel
    const model = keeper.model
    const job = (async () => {
      const budget = await estimatePanelCharBudget(keeper)
      if (isClosed()) return
      const request = panel.group
        ? groupSummaryRequest({ name: panel.name, lines: clipSummaryLines(loaded.group, budget, day), language })
        : summaryRequest({
            name: panel.name,
            own: clipSummaryLines(loaded.own, Math.ceil(budget * 0.7), day),
            team: clipSummaryLines(loaded.team, Math.floor(budget * 0.3), day),
            language,
          })
      const text = await botShot(keeper, SUMMARY_SYSTEM, request, panel.tag)
      if (isClosed()) return
      const record = { hash, text: sliceSafe(text, SUMMARY_TEXT_CAP), at: Date.now() }
      summaryCache.set(panel.id, record)
      summaryFailures.delete(panel.id)
      if (rt.readOnly() === undefined) {
        await writeText(summaryPathFor(panel.id), JSON.stringify(record, null, 2))
      }
      rt.emitMemoryChanged?.({ op: 'summary', id: panel.id })
    })()
      .catch(err => {
        if (isClosed()) return
        summaryFailures.set(panel.id, { hash, model, message: err?.message ?? String(err) })
        rt.warn('omnimux-bots: memory summary for %s failed: %s', panel.name, err)
      })
      .finally(() => activeSummaries.delete(panel.id))
    activeSummaries.set(panel.id, job)
  }

  async function memoryView(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const day = today()
    const loaded = await settled(() => Object.fromEntries(
      Object.entries(panel.scopes).map(([tag, scope]) => [tag, loadScope(scope)]),
    ))
    const entries = serializePanelEntries(loaded, day)
    const activeCount = entries.filter(e => !e.expired).length
    const language = currentLanguage()
    const hash = createHash('sha256')
      .update(JSON.stringify([language, ...Object.values(loaded).map(files => buildActiveFileLines(files, day))]))
      .digest('hex')
    const saved = readCachedSummary(panel.id)
    const priorErr = summaryFailures.get(panel.id)
    const failed = priorErr?.hash === hash && priorErr.model === panel.keeper?.model ? priorErr : undefined
    const wantsSummary = body.regenerate === true || (body.summarize === true && saved?.hash !== hash && failed === undefined)
    if (wantsSummary && activeCount > 0 && panel.keeper !== undefined && !activeSummaries.has(panel.id)) {
      launchPanelSummary(panel, loaded, language, hash, day)
    }

    return {
      ...panelIdBody(panel),
      entries,
      sizes: Object.fromEntries(Object.entries(loaded).map(([tag, files]) => [tag, bodySize(files[0])])),
      limits: {
        ...MEMORY_LIMITS,
        ...Object.fromEntries(Object.entries(panel.scopes).map(([tag, scope]) => [tag, mainLimit(scope)])),
      },
      summary: activeCount > 0 && saved !== undefined ? { text: saved.text, at: saved.at } : null,
      fresh: activeCount === 0 || saved?.hash === hash,
      summarizing: activeSummaries.has(panel.id),
      tidying: Boolean(tidySvc.isTidying?.(panel.scopes)),
      tidy: tidySvc.tidyView(panel.scopes),
      keys: Object.fromEntries(Object.entries(panel.scopes).map(([tag, scope]) => [tag, scopeKey(scope)])),
      places: [
        ...Object.values(rt.state?.bots ?? {}).map(b => ({ key: scopeKey(ownScope(b.id)), kind: 'bot', name: b.name })),
        ...Object.values(rt.state?.rooms ?? {}).map(r => ({ key: scopeKey(groupScope(r.id)), kind: 'group', name: r.name })),
      ],
      memoryAutoRecall: rt.state?.prefs?.memoryAutoRecall !== false,
      auxiliaryModel: rt.state?.prefs?.auxiliaryModel ?? null,
      error: failed !== undefined && !activeSummaries.has(panel.id) ? failed.message : null,
    }
  }

  async function memoryAsk(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    if (!panel.keeper) throw createCodedError('No Bot is left in this group chat', 'conflict')
    const text = sliceSafe(String(body.text ?? '').trim(), ASK_TEXT_CAP)
    if (text === '') throw createCodedError('Type a question or a change first', 'invalid')

    const budget = await estimatePanelCharBudget(panel.keeper)
    const loadedScopes = await settled(() => Object.entries(panel.scopes).map(([tag, scope]) => [tag, loadScope(scope)]))
    const { numbered, left } = selectAskEntries(loadedScopes, text, budget)
    const rawAnswer = await botShot(
      panel.keeper,
      askSystem(panel.group),
      askRequest({ name: panel.name, group: panel.group, numbered, left, language: currentLanguage(), text }),
      panel.tag,
    )
    const answer = parseAsk(rawAnswer)
    const meta = { source: 'memory panel', by: 'user', added: today() }
    const homeTag = panel.group ? 'group' : 'own'
    const applied = []

    for (const ch of answer.changes.slice(0, ASK_CHANGE_CAP)) {
      const op = String(ch?.op ?? '')
      const target = numbered[Number(ch?.entry) - 1]
      const tag = op === 'add' ? (ch.team === true && panel.scopes.team !== undefined ? 'team' : homeTag) : target?.scope ?? homeTag
      const scope = panel.scopes[tag]
      const label = panelScopeLabel(panel, scope)
      const next = cleanEntry(ch?.text)
      try {
        if (op !== 'add' && target === undefined) throw new Error(`There is no entry ${ch?.entry}.`)
        if (op === 'add' || op === 'edit') {
          const problem = entryProblem(next)
          if (problem) throw new Error(problem)
        }
        if (op === 'add') {
          await addEntry({ scope, text: next, meta, actor: SYSTEM_USER_ACTOR, label })
        } else if (op === 'edit') {
          await replaceEntry({ scope, topic: target.file.topic, match: target.text, text: next, meta, actor: SYSTEM_USER_ACTOR, label })
        } else if (op === 'remove') {
          await removeEntry({ scope, topic: target.file.topic, match: target.text, actor: SYSTEM_USER_ACTOR, label })
        } else {
          continue
        }
        applied.push({
          op,
          scope: tag,
          text: op === 'remove' ? target.text : next,
          ...(op === 'edit' ? { before: target.text } : {}),
          ok: true,
        })
      } catch (err) {
        applied.push({ op, scope: tag, text: next || target?.text || '', ok: false, error: err.message })
      }
    }
    return { reply: answer.reply, changes: applied, view: await memoryView(panelIdBody(panel)) }
  }

  function requireValidPanelEntry(raw) {
    const text = cleanEntry(raw)
    const problem = entryProblem(text)
    if (problem) throw createCodedError(problem, 'invalid')
    return text
  }

  const normalizeOptionalTopic = raw => (raw === null || raw === undefined || raw === '' ? undefined : cleanTopic(raw))

  async function memoryForget(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    await removeEntry({
      scope,
      topic: normalizeOptionalTopic(body.topic),
      match: String(body.text ?? ''),
      actor: SYSTEM_USER_ACTOR,
      label: panelScopeLabel(panel, scope),
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryEdit(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    const nextText = requireValidPanelEntry(body.next)
    const meta = { source: 'memory panel', by: 'user', added: today() }
    await replaceEntry({
      scope,
      topic: normalizeOptionalTopic(body.topic),
      match: String(body.text ?? ''),
      text: nextText,
      meta,
      actor: SYSTEM_USER_ACTOR,
      label: panelScopeLabel(panel, scope),
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryAdd(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    const text = requireValidPanelEntry(body.text)
    const meta = { source: 'memory panel', by: 'user', added: today() }
    await addEntry({
      scope,
      topic: normalizeOptionalTopic(body.topic),
      text,
      meta,
      actor: SYSTEM_USER_ACTOR,
      label: panelScopeLabel(panel, scope),
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryLayer(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = panel.scopes.team
    if (!scope) throw createCodedError('Only team entries have a place to move to', 'invalid')
    const topic = normalizeOptionalTopic(body.topic)
    const label = panelScopeLabel(panel, scope)

    await queued(async () => {
      await recoverPending()
      writable(scope, SYSTEM_USER_ACTOR)
      const files = loadScope(scope)
      const old = findOne(files, topic, String(body.text ?? ''), label)
      const always = body.always === true
      if (always === (old.file.topic === undefined)) return

      const line = old.file.lines[old.line]
      const remaining = old.file.lines.filter((_, idx) => idx !== old.line)
      const main = files[0]
      const steps = []
      let destFile = MAIN

      if (always) {
        const emptied = isEmptyTopic(remaining)
        const mainBase = main.lines.length > 0 ? main.lines : parseMemory(EMPTY_MAIN).lines
        const put = insertEntry(emptied ? removeLink(mainBase, old.file.topic) : mainBase, line)
        const updated = files.map(f => (f === old.file ? { ...f, ...parseMemory(joinLines(remaining)), content: joinLines(remaining) } : f))
        const room = makeRoom(updated, scope, put, line)
        steps.push(
          emptied ? removeStep(old.file.path) : writeStep(old.file.path, joinLines(remaining)),
          writeStep(main.path, joinLines(room.lines)),
          ...room.steps,
        )
      } else {
        const sharedTopic = roomInTopic(files, scope, TEAM_SHARED, line.length)
        destFile = `${sharedTopic}.md`
        const target = files.find(f => f.topic === sharedTopic)
        const base = target?.lines.length > 0 ? target.lines : parseMemory(`# ${sharedTopic}\n`).lines
        const left = main.links.includes(sharedTopic) ? remaining : addLink(remaining, sharedTopic)
        steps.push(
          writeStep(join(dirOf(scope), destFile), joinLines(insertEntry(base, line))),
          writeStep(main.path, joinLines(left)),
        )
      }
      await publish({
        op: 'move',
        scope: scopeKey(scope),
        steps,
        row: { op: 'move', scope: scopeKey(scope), file: old.file.file, to: destFile, ...actorMeta(SYSTEM_USER_ACTOR), after: line },
      })
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryMove(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const fromScope = resolvePanelScope(panel, body.scope)
    const toScope = parseScopeKey(body.to)
    if (!toScope) throw createCodedError('Choose where to move the entry', 'invalid')

    if (scopeKey(toScope) !== scopeKey(fromScope)) {
      await queued(async () => {
        await recoverPending()
        writable(fromScope, SYSTEM_USER_ACTOR)
        const files = loadScope(fromScope)
        const wantedTopic = normalizeOptionalTopic(body.topic)
        const file = files.find(f => f.topic === wantedTopic)
        const entry = file?.entries.find(e => e.text === body.text)
        if (!entry) throw createCodedError('This entry changed or moved. Reload the memory and try again.', NO_MATCH)
        const old = { ...entry, file }
        await addEntryNow({
          scope: toScope,
          topic: toScope.kind === 'team' ? TEAM_SHARED : undefined,
          text: old.text,
          meta: { ...old.meta, id: entryId(old) },
          actor: SYSTEM_USER_ACTOR,
          label: scopeDisplayLabel(toScope),
          moving: true,
        })
        await removeEntryNow({ scope: fromScope, files, old, actor: SYSTEM_USER_ACTOR, label: panelScopeLabel(panel, fromScope) })
      })
    }
    return await memoryView(panelIdBody(panel))
  }

  async function memoryPin(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    const topic = normalizeOptionalTopic(body.topic)
    const label = panelScopeLabel(panel, scope)

    await queued(async () => {
      await recoverPending()
      writable(scope, SYSTEM_USER_ACTOR)
      const old = findOne(loadScope(scope), topic, String(body.text ?? ''), label)
      const { pinned: _oldPin, ...meta } = old.meta
      const nextLine = formatEntry(old.text, {
        ...meta,
        id: entryId(old),
        ...(body.pin === true ? { pinned: 'user' } : {}),
      })
      const lines = [...old.file.lines]
      const before = lines[old.line]
      lines[old.line] = nextLine
      await publish({
        op: 'replace',
        scope: scopeKey(scope),
        steps: [writeStep(old.file.path, joinLines(lines))],
        row: { op: 'replace', scope: scopeKey(scope), file: old.file.file, ...actorMeta(SYSTEM_USER_ACTOR), before, after: nextLine },
      })
    })
    return await memoryView(panelIdBody(panel))
  }

  const compareTimeDesc = (a, b) => (a < b ? 1 : a > b ? -1 : 0)

  async function memoryHistory(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const before = body.before !== undefined && body.before !== null ? body.before : undefined

    const { page, hasMore, undone } = await settled(() => {
      const keys = new Set(Object.values(panel.scopes).map(scopeKey))
      const seenUndone = new Set()
      const collected = []
      let order = 0
      const streams = journalPathsOf(panel.scopes).map(path => ({
        iter: reverseJournalChunks(path),
        done: false,
        minTime: undefined,
      }))
      let dirty = false
      const sortCollected = () => {
        if (!dirty) return
        collected.sort((a, b) => compareTimeDesc(String(a.row.time ?? ''), String(b.row.time ?? '')) || a.order - b.order)
        dirty = false
      }
      const sliceCursor = () => {
        sortCollected()
        if (before === undefined) return collected
        const idx = collected.findIndex(item => item.row.id === before)
        return idx === -1 ? undefined : collected.slice(idx + 1)
      }

      try {
        while (true) {
          const active = streams.filter(s => !s.done)
          if (active.length === 0) break
          if (collected.length > HISTORY_PAGE_SIZE) {
            const slice = sliceCursor()
            if (slice !== undefined && slice.length > HISTORY_PAGE_SIZE) {
              const cutoff = String(slice[HISTORY_PAGE_SIZE].row.time ?? '')
              if (active.every(s => s.minTime !== undefined && s.minTime < cutoff)) break
            }
          }
          const nextStream = active.reduce((best, s) => {
            if (best.minTime === undefined) return best
            if (s.minTime === undefined) return s
            return s.minTime > best.minTime ? s : best
          })
          const step = nextStream.iter.next()
          if (step.done) {
            nextStream.done = true
            continue
          }
          let minTime = nextStream.minTime
          for (const row of step.value) {
            const t = String(row.time ?? '')
            if (t !== '' && (minTime === undefined || t < minTime)) minTime = t
            if (!keys.has(row.scope)) continue
            if (typeof row.restored === 'string') seenUndone.add(row.restored)
            if (row.op === 'add' || row.op === 'remove' || row.op === 'replace') {
              collected.push({ row, order: order++ })
              dirty = true
            }
          }
          nextStream.minTime = minTime
        }
      } finally {
        for (const s of streams) s.iter.return?.()
      }

      const slice = sliceCursor() ?? []
      return {
        page: slice.slice(0, HISTORY_PAGE_SIZE).map(item => item.row),
        hasMore: slice.length > HISTORY_PAGE_SIZE,
        undone: seenUndone,
      }
    })

    return {
      rows: page.map(row => ({
        id: row.id,
        time: row.time,
        op: row.op,
        scope: row.scope === 'team' ? 'team' : typeof row.scope === 'string' && row.scope.startsWith('group:') ? 'group' : 'own',
        text: splitMeta(String((row.op === 'remove' ? row.before : row.after) ?? '').replace(/^\s*[-*]\s+/, '')).text,
        by: row.actor === 'user' ? 'user' : String(row.actorName ?? row.actor ?? ''),
        restored: undone.has(row.id),
      })),
      more: hasMore ? page.at(-1).id : null,
    }
  }

  function loadOwnerJournalRows(panel) {
    const keys = new Set(Object.values(panel.scopes).map(scopeKey))
    const rows = []
    for (const path of journalPathsOf(panel.scopes)) {
      for (const row of readAllJournalRows(path)) {
        if (keys.has(row.scope)) rows.push(row)
      }
    }
    return rows.sort((a, b) => String(a.time ?? '').localeCompare(String(b.time ?? '')))
  }

  async function memoryRestore(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const id = String(body.id ?? '')
    if (id === '') throw createCodedError('Give the change log id of the change to restore.', 'invalid')

    await queued(async () => {
      await recoverPending()
      const rows = loadOwnerJournalRows(panel)
      const row = rows.find(r => r.id === id)
      if (!row) throw createCodedError('That change is not in the change log of this memory.', NO_MATCH)
      if (rows.some(r => r.restored === id)) throw createCodedError('That change is already restored.', NO_MATCH)

      const scope = parseScopeKey(row.scope)
      if (!scope || !isFlatMarkdownFile(row.file)) {
        throw createCodedError('That change is not a change that can be restored.', 'invalid')
      }
      if (row.op === 'archive') {
        throw createCodedError('An archived memory cannot be restored from the change log.', 'invalid')
      }
      if (row.op !== 'add' && row.op !== 'remove' && row.op !== 'replace') {
        throw createCodedError('That change is not a change that can be restored.', 'invalid')
      }
      writable(scope, SYSTEM_USER_ACTOR)
      const label = scopeDisplayLabel(scope)
      const files = loadScope(scope)
      const target = files.find(f => f.file === row.file)
      const base = { scope: scopeKey(scope), file: row.file, ...actorMeta(SYSTEM_USER_ACTOR), restored: row.id }

      if (row.op === 'add') {
        if (!target || typeof row.after !== 'string') {
          throw createCodedError('The entry the change added is not where the change log left it; it may have changed or been removed since.', NO_MATCH)
        }
        const matches = target.entries.filter(e => target.lines[e.line] === row.after)
        if (matches.length === 0) {
          throw createCodedError(`The entry the change added is no longer in ${label}; it may have changed or been removed since.`, NO_MATCH)
        }
        if (matches.length > 1) {
          throw createCodedError(`The line the change added is in ${label} more than once; restore it by hand so the wrong one is not removed.`, NO_MATCH)
        }
        if (secretEntry(row.after)) {
          throw createCodedError('The entry the change added cannot be taken out: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
        }
        const lines = target.lines.filter((_, idx) => idx !== matches[0].line)
        const empty = target.topic !== undefined && isEmptyTopic(lines)
        const steps = []
        if (empty) {
          steps.push(removeStep(target.path))
          const main = files[0]
          if (main.links.includes(target.topic)) {
            steps.push(writeStep(main.path, joinLines(removeLink(main.lines, target.topic))))
          }
        } else {
          steps.push(writeStep(target.path, joinLines(lines)))
        }
        await publish({
          op: 'remove',
          scope: scopeKey(scope),
          steps,
          row: { op: 'remove', ...base, before: row.after, ...(empty ? { removedTopic: true } : {}) },
        })
        return
      }

      if (row.op === 'remove') {
        if (!isRestoreEntryLine(row.before)) {
          throw createCodedError('That change is not a change that can be restored.', 'invalid')
        }
        if (secretEntry(row.before)) {
          throw createCodedError('The entry the change removed cannot be put back: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
        }
        const backText = splitMeta(row.before.replace(/^\s*[-*]\s+/, '')).text
        const problem = entryProblem(backText)
        if (problem !== undefined) {
          throw createCodedError(`The entry the change removed cannot be put back: ${problem}`, REFUSED)
        }
        const [dup] = matchEntries(allEntries(files), backText).filter(e => squash(e.text) === squash(backText))
        if (dup) {
          throw createCodedError(`The entry the change removed is already in ${label} (${fileDisplayName(dup.file)}); there is nothing to restore.`, NO_MATCH)
        }
        let file = target
        if (!file) {
          if (existsSync(join(dirOf(scope), row.file))) {
            file = files.find(f => f.file.toLowerCase() === row.file.toLowerCase())
            if (!file) {
              throw createCodedError(`A file named ${row.file} is already in ${label}; the entry the change took out can be restored by hand.`, NO_MATCH)
            }
          } else {
            const topic = row.removedTopic === true && row.file.endsWith('.md') && row.file !== MAIN ? row.file.slice(0, -3) : undefined
            if (!topic) throw createCodedError('The file the change took the entry from is gone; restore it by hand.', NO_MATCH)
            if (secretEntry(topic)) {
              throw createCodedError('The topic the change removed cannot be put back: its name looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
            }
            file = { topic, file: row.file, path: join(dirOf(scope), row.file), content: '', ...parseMemory(`# ${topic}\n`) }
          }
        }
        const { room, steps } = insertWithRoom(files, scope, file, row.before)
        await publish({
          op: 'add',
          scope: scopeKey(scope),
          steps,
          row: { op: 'add', ...base, file: file.file, after: row.before, ...movedRowMeta(room) },
        })
        return
      }

      if (!isRestoreEntryLine(row.before)) {
        throw createCodedError('That change is not a change that can be restored.', 'invalid')
      }
      if (secretEntry(row.before)) {
        throw createCodedError('The entry the change changed cannot be put back: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
      }
      if (!target || typeof row.after !== 'string') {
        throw createCodedError('The entry the change changed is not where the change log left it; it may have changed or been removed since.', NO_MATCH)
      }
      const matches = target.entries.filter(e => target.lines[e.line] === row.after)
      if (matches.length === 0) {
        throw createCodedError(`The entry the change changed is no longer in ${label}; it may have changed or been removed since.`, NO_MATCH)
      }
      if (matches.length > 1) {
        throw createCodedError(`The line the change changed is in ${label} more than once; restore it by hand so the wrong one is not changed.`, NO_MATCH)
      }
      const backText = splitMeta(row.before.replace(/^\s*[-*]\s+/, '')).text
      const problem = entryProblem(backText)
      if (problem !== undefined) {
        throw createCodedError(`The entry the change changed cannot be put back: ${problem}`, REFUSED)
      }
      const same = matchEntries(allEntries(files), backText).find(
        e => squash(e.text) === squash(backText) && !(e.file === target && e.line === matches[0].line),
      )
      if (same) {
        throw createCodedError(`The entry the change changed is already in ${label} (${fileDisplayName(same.file)}); there is nothing to restore.`, NO_MATCH)
      }
      if (secretEntry(row.after)) {
        throw createCodedError('The entry the change wrote cannot be taken out: it looks like a key, token, password, or ID number, which memory never keeps.', REFUSED)
      }
      const lines = [...target.lines]
      lines[matches[0].line] = row.before
      const room = target.topic === undefined ? makeRoom(files, scope, lines, row.before) : { lines, moved: [], steps: [], topics: [] }
      await publish({
        op: 'replace',
        scope: scopeKey(scope),
        steps: [writeStep(target.path, joinLines(room.lines)), ...room.steps],
        row: { op: 'replace', ...base, before: row.after, after: row.before, ...movedRowMeta(room) },
      })
    })
    return await memoryView(panelIdBody(panel))
  }

  async function memoryTidyUndo(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    if (body.scope === undefined || body.scope === null || body.scope === '') {
      throw createCodedError('Unknown memory', 'not-found')
    }
    const scope = resolvePanelScope(panel, body.scope)
    await tidySvc.undoTidy(scope, String(body.batch ?? ''))
    return await memoryView(panelIdBody(panel))
  }

  async function memoryTidyRun(body = {}) {
    await rt.load()
    const panel = resolvePanelTarget(body)
    const scope = resolvePanelScope(panel, body.scope)
    await tidySvc.tidyNow(scopeKey(scope))
    return await memoryView(panelIdBody(panel))
  }

  async function setMemoryConfig(body = {}) {
    await rt.load()
    validateMemoryConfigPatch(body, { isLocalAgentRoute: rt.isLocalAgentRoute })
    if (typeof rt.updateMemoryPrefs === 'function') {
      await rt.updateMemoryPrefs(body)
    }
    rt.emitMemoryChanged?.({ op: 'config' })
    return {
      ok: true,
      memoryAutoRecall: rt.state?.prefs?.memoryAutoRecall !== false,
      memoryLimits: rt.state?.prefs?.memoryLimits ?? {},
      auxiliaryModel: rt.state?.prefs?.auxiliaryModel ?? null,
    }
  }

  async function memoryEndpoint(endpoint, body = {}) {
    switch (endpoint) {
      case 'memory-view': return memoryView(body)
      case 'memory-ask': return memoryAsk(body)
      case 'memory-add': return memoryAdd(body)
      case 'memory-edit': return memoryEdit(body)
      case 'memory-forget': return memoryForget(body)
      case 'memory-pin': return memoryPin(body)
      case 'memory-tidy-undo': return memoryTidyUndo(body)
      case 'memory-tidy': return memoryTidyRun(body)
      case 'memory-layer': return memoryLayer(body)
      case 'memory-move': return memoryMove(body)
      case 'memory-history': return memoryHistory(body)
      case 'memory-restore': return memoryRestore(body)
      case 'memory-config': return setMemoryConfig(body)
      default: throw createCodedError(`Unknown endpoint ${endpoint}`, 'not-found')
    }
  }

  function waitActiveSummaries() {
    return Promise.allSettled([...activeSummaries.values()])
  }

  function clearPanelSummary(id) {
    summaryCache.delete(id)
    summaryFailures.delete(id)
  }

  return {
    memoryView,
    memoryAsk,
    memoryForget,
    memoryEdit,
    memoryAdd,
    memoryLayer,
    memoryMove,
    memoryPin,
    memoryHistory,
    memoryRestore,
    memoryTidyUndo,
    memoryTidyRun,
    setMemoryConfig,
    memoryEndpoint,
    waitActiveSummaries,
    clearPanelSummary,
  }
}
