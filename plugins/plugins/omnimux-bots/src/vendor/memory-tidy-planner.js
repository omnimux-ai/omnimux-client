// Adapted from DS Bot v0.4.3 (https://github.com/Fei-Craft/DS-Bot, commit 5a9dc8d3dc9e2dc22679a97e7028476ace62640c)
// Licensed under the Apache License, Version 2.0 (see ./LICENSE and ./NOTICE).
// Apache-2.0 §4(b) modification notice (2026-12-03):
// - Extracted pure tidy budget selection, draft topic allocation, parseTidy, and planTidyMutations from ds-bot/src/host/memory-tidy.js.
// - Omitted all node:fs, node:crypto, scheduler timers, and host runtime installTidy wiring (handled in host/memory-tidy.js).
// Apache-2.0 §4(b) modification notice (2026-12-24):
// - Synced DS Bot PR #4183 (`f45bf59c9..e818174f1`, commit `be39743d4`): lowered `TIDY_ENTRIES_MIN` from 8 to 4,
//   added `PROFILE_SHARE_MAX = 2` / `PROFILE_AUDIT_SKIP_MAX = 5_000` / `entryAuditKey`, and added unseen-first `skipKeys` ordering in `selectTidyEntries`.
//
// Pure memory tidy planner: selects bounded open/pinned entries and computes draft file mutations
// without performing filesystem or runtime I/O.
import { createHash } from 'node:crypto'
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
  joinLines,
  parseMemory,
  removeLink,
} from './memory-entries.js'

export const TIDY_ENTRIES_MIN = 4
export const TIDY_SHARE_MAX = 5
export const PROFILE_SHARE_MAX = 2
export const PROFILE_AUDIT_SKIP_MAX = 5_000
export const TIDY_NOTE_MAX = 120
export const TIDY_ITEMS_SHOWN = 20
export const TIDY_CHARS_MIN = 4_000
export const TIDY_CHARS_DEFAULT = 24_000
export const TIDY_CHARS_MAX = 32_000
export const PINNED_CONTEXT_MAX = 4_000

export const entryAuditKey = (entry) => {
  const rawLine = entry?.file?.lines?.[entry.line] ?? entry?.text ?? ''
  return `${entryId(entry)}:${createHash('sha256').update(String(rawLine)).digest('hex').slice(0, 12)}`
}

export const isEmptyTopicLines = lines => lines.every(line => line.trim() === '' || HEADING.test(line) || /^>\s/.test(line))

// Prioritizes MEMORY.md first, then largest topics whole so duplicates and contradictions
// within the same topic stay visible together inside the pass budget. When `skipKeys` is
// supplied (multi-pass profile audits), unseen entries are prioritized first so omitted
// or modified entries are guaranteed to be inspected on subsequent passes.
export function selectTidyEntries(open, budget, skipKeys, keyOf = entryAuditKey) {
  const bucket = (list) => {
    const main = []
    const byTopic = new Map()
    for (const entry of list) {
      const topic = entry.file.topic
      if (topic === undefined) main.push(entry)
      else {
        let group = byTopic.get(topic)
        if (group === undefined) {
          group = []
          byTopic.set(topic, group)
        }
        group.push(entry)
      }
    }
    const orderedTopics = [...byTopic.values()].sort((a, b) => b.length - a.length)
    return [...main, ...orderedTopics.flat()]
  }
  const ordered = skipKeys && skipKeys.size > 0
    ? [...bucket(open.filter(entry => !skipKeys.has(keyOf(entry)))), ...bucket(open.filter(entry => skipKeys.has(keyOf(entry))))]
    : bucket(open)
  const selected = []
  let used = 0
  for (const entry of ordered) {
    const cost = entry.text.length
    if (selected.length > 0 && used + cost > budget) continue
    selected.push(entry)
    used += cost
  }
  return { selected, omitted: open.length - selected.length }
}

export function selectPinnedContext(pinned, budget = PINNED_CONTEXT_MAX) {
  const main = pinned.filter(entry => entry.file.topic === undefined)
  const topics = pinned.filter(entry => entry.file.topic !== undefined)
  const kept = []
  let used = 0
  for (const entry of [...main, ...topics]) {
    if (used + entry.text.length > budget) continue
    kept.push(entry)
    used += entry.text.length
  }
  return kept
}

export function roomInDraftTopic(draft, scope, topic, lineLength) {
  let topicCount = 0
  for (const [file, lines] of draft) {
    if (file !== MAIN && !isEmptyTopicLines(lines)) topicCount += 1
  }
  for (let at = 1; ; at += 1) {
    const name = at === 1 ? topic : `${topic}-${at}`
    const file = `${name}.md`
    const lines = draft.get(file)
    if (lines !== undefined && !isEmptyTopicLines(lines)) {
      if (joinLines(lines).length + lineLength + 1 <= MEMORY_LIMITS.topic) return name
      continue
    }
    if (scope.kind !== 'team' && topicCount >= MEMORY_LIMITS.topics) return undefined
    return name
  }
}

export function parseTidy(text) {
  const raw = String(text ?? '')
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) return undefined
  try {
    const value = JSON.parse(raw.slice(start, end + 1))
    return Array.isArray(value?.changes) ? value.changes : undefined
  } catch {
    return undefined
  }
}

export function planTidyMutations({
  files,
  offered,
  ended,
  changes,
  numbered,
  scope,
  batch,
  time,
  isReaddGuarded,
  entryProblem,
}) {
  const byId = new Map(offered.map(entry => [entryId(entry), entry]))
  const draft = new Map(files.map(file => [file.file, [...file.lines]]))
  const main = files[0]
  const budget = { left: Math.max(1, Math.floor(Math.min(offered.length, numbered.length + ended.length) / TIDY_SHARE_MAX)) }
  const retired = []
  const items = []
  const counts = { merged: 0, moved: 0, retired: 0 }
  const take = (entry) => {
    draft.set(entry.file.file, draft.get(entry.file.file).filter(line => line !== entry.file.lines[entry.line]))
  }
  const retire = (entry, why, extra = {}) => {
    retired.push({ batch, time, file: entry.file.file, line: entry.file.lines[entry.line], why, ...extra })
  }
  const unchanged = (expected) => {
    if (expected === undefined) return undefined
    const current = byId.get(entryId(expected))
    if (current?.file.file === expected.file.file && current.file.lines[current.line] === expected.file.lines[expected.line]) return current
    return undefined
  }
  const pick = at => unchanged(numbered[Number(at) - 1])
  const used = new Set()

  for (const expected of ended) {
    const entry = unchanged(expected)
    if (entry === undefined) continue
    take(entry)
    retire(entry, 'ended')
    used.add(entry)
    counts.retired += 1
    items.push({ op: 'retired', text: entry.text })
  }

  for (const change of changes) {
    const op = String(change?.op ?? '')
    if (op === 'about') {
      const name = cleanTopic(change.topic)
      const lines = draft.get(`${name}.md`)
      const text = cleanEntry(change.text).slice(0, TIDY_NOTE_MAX)
      if (name === undefined || lines === undefined || text === '' || entryProblem?.(text) !== undefined) continue
      const kept = lines.filter(line => !/^>\s*\S/.test(line))
      const title = kept.findIndex(line => HEADING.test(line))
      while (title !== -1 && kept[title + 1] === '' && kept[title + 2] === '') kept.splice(title + 1, 1)
      kept.splice(title + 1, 0, ...(kept[title + 1] === '' ? [] : ['']), `> ${text}`)
      draft.set(`${name}.md`, kept)
      continue
    }
    if (op === 'merge') {
      const entries = [...new Set((Array.isArray(change.entries) ? change.entries : []).map(pick))]
      if (entries.some(entry => entry === undefined || used.has(entry))) continue
      const text = cleanEntry(change.text)
      if (entries.length < 2 || entries.length > budget.left || entryProblem?.(text) !== undefined) continue
      if (isReaddGuarded?.(text, entries.map(entry => ({ id: entryId(entry), text: entry.text }))) === true) continue
      budget.left -= entries.length
      const [first, ...rest] = entries
      const line = formatEntry(text, { ...first.meta, id: entryId(first), merged: entries.map(entryId).join(' ') })
      draft.set(first.file.file, draft.get(first.file.file).map(item => (item === first.file.lines[first.line] ? line : item)))
      rest.forEach(take)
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
      counts.retired += 1
      items.push({ op: 'retired', text: entry.text })
    } else if (op === 'move' && entry.file.topic === undefined) {
      const raw = cleanTopic(change.topic)
      if (raw === undefined) continue
      const line = entry.file.lines[entry.line]
      const name = roomInDraftTopic(draft, scope, raw, line.length)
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
  const before = new Map(files.map(file => [file.file, file.content]))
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

  return { draft, touched, retired, counts, items, mainNow }
}
