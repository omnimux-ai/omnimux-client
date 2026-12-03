// Adapted from DS Bot v0.4.3 (https://github.com/Fei-Craft/DS-Bot, commit 5a9dc8d3dc9e2dc22679a97e7028476ace62640c)
// Licensed under the Apache License, Version 2.0 (see ./LICENSE and ./NOTICE).
// Apache-2.0 §4(b) modification notice (2026-12-03):
// - Inlined and exported `SOURCE_KIND = 'omnimux-bots'` (matching `delivery.js` `BOTS_SOURCE_KIND`) and de-branded memory source constants (`OWN_MEMORY_SOURCE`, `GROUP_MEMORY_SOURCE`, `MEMORY_UPDATE_SOURCE`, `MEMORY_RECALL_SOURCE`) replacing imports from `./constants.js` and `./memory-copy.js`.
// - Updated branded source kinds from `'ds-bot-time-context'` / `'ds-bot-forwarded'` to `'omnimux-bots-time-context'` / `'omnimux-bots-forwarded'`.
// - Aligned `isSilentBotSource` role set with `delivery.js` (`['note', 'cancelled', 'stopped', 'task-handoff']`).
//
// Single canonical classification of non-waking / context-only messages shared
// across delivery, parts, and local-agent adapters.

export const SOURCE_KIND = 'omnimux-bots'
export const OWN_MEMORY_SOURCE = 'omnimux-bots-own-memory'
export const GROUP_MEMORY_SOURCE = 'omnimux-bots-group-memory'
export const MEMORY_UPDATE_SOURCE = 'omnimux-bots-memory-update'
export const MEMORY_RECALL_SOURCE = 'omnimux-bots-memory-recall'

export const CLOCK_SOURCE_KINDS = new Set([
  'runtime-context',
  'time-context',
  'omnimux-bots-time-context',
])

export const FORWARDED_UNKNOWN_SOURCE_KIND = 'omnimux-bots-forwarded'

export const CONTEXT_ONLY_SOURCE_KINDS = new Set([
  'working-directory',
  'runtime-context',
  'time-context',
  'omnimux-bots-time-context',
  'bot-memory',
  'skill-catalog',
  'compact-checkpoint',
  'snapshot',
  FORWARDED_UNKNOWN_SOURCE_KIND,
  OWN_MEMORY_SOURCE,
  GROUP_MEMORY_SOURCE,
  MEMORY_UPDATE_SOURCE,
  MEMORY_RECALL_SOURCE,
])

export const isSilentBotSource = source => source?.kind === SOURCE_KIND
  && (source?.silent === true || ['note', 'cancelled', 'stopped', 'task-handoff'].includes(source?.role))

export const isClockSource = source => CLOCK_SOURCE_KINDS.has(source?.kind)

// Snapshot-style context replaces earlier snapshots of the same kind (latest wins).
// Incremental memory updates and per-query auto-recall carry `form: 'snapshot'` in
// DSH metadata so they stay non-waking, but each carries distinct delta/recalled
// entries that must be preserved in order rather than overwritten by a later one.
const INCREMENTAL_CONTEXT_KINDS = new Set([
  MEMORY_UPDATE_SOURCE,
  MEMORY_RECALL_SOURCE,
])

export const isSnapshotContextSource = source => !INCREMENTAL_CONTEXT_KINDS.has(source?.kind) && (
  source?.form === 'snapshot'
  || CLOCK_SOURCE_KINDS.has(source?.kind)
  || source?.kind === OWN_MEMORY_SOURCE
  || source?.kind === GROUP_MEMORY_SOURCE
)

export const isContextOnlySource = source => source?.form === 'snapshot'
  || CONTEXT_ONLY_SOURCE_KINDS.has(source?.kind)
  || isSilentBotSource(source)

export const isContextOnlyMessage = message => message?.role === 'user' && isContextOnlySource(message.source)
