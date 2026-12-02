/**
 * Slash-command and skill directory for the composer, framework-free.
 *
 * A leading `/` claims the command grammar and is never silently downgraded to
 * an ordinary prompt: host commands execute via `commands.execute`, skills stay
 * literal text in `session.prompt`, `/model` opens the panel's model picker,
 * and unrecognized slash lines report an error while preserving the draft.
 *
 * @module
 */

import type { PanelCopy } from './strings.ts'

/** One Host command as `commands.list` reports it. */
export interface HostCommand {
  name: string
  description: string
  hint?: string
  definitionId?: string
}

/** One user-invocable skill as `skills.list` reports it. */
export interface HostSkill {
  name: string
  description: string
  whenToUse?: string
  modelInvocable: boolean
  path?: string
}

/** Parsed `commands.list` answer. */
export interface ComposerCommandDirectory {
  commands: HostCommand[]
  provisional: boolean
}

/** Parsed `skills.list` answer. */
export interface ComposerSkillDirectory {
  skills: HostSkill[]
  provisional: boolean
}

/** One row of the composer's `/` menu. */
export interface SlashEntry {
  kind: 'command' | 'skill' | 'local'
  name: string
  description: string
  action?: 'model'
  userOnly?: boolean
  insert: string
}

/** The directories the composer resolves a submitted line against. */
export interface ComposerCatalogs {
  commands: readonly HostCommand[]
  skills: readonly HostSkill[]
  local: readonly SlashEntry[]
}

/** Resolved meaning of one composer submission. */
export type ComposerLine =
  | { kind: 'empty' }
  | { kind: 'prompt' }
  | { kind: 'command'; name: string; line: string }
  | { kind: 'skill'; name: string }
  | { kind: 'local'; name: string }
  | { kind: 'unknown-command'; name: string }

/** Parse a `commands.list` payload; null when the shape is unusable. */
export function parseCommandDirectory(value: unknown): ComposerCommandDirectory | null {
  if (!isRecord(value) || !Array.isArray(value.commands)) return null
  const commands: HostCommand[] = []
  for (const entry of value.commands) {
    if (!isRecord(entry)) continue
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (name === '') continue
    commands.push({
      name,
      description: typeof entry.description === 'string' ? entry.description : '',
      ...(typeof entry.hint === 'string' && entry.hint !== '' ? { hint: entry.hint } : {}),
      ...(typeof entry.definitionId === 'string' && entry.definitionId !== ''
        ? { definitionId: entry.definitionId }
        : {}),
    })
  }
  return { commands, provisional: value.provisional === true }
}

/** Parse a `skills.list` payload; null when the shape is unusable. */
export function parseSkillDirectory(value: unknown): ComposerSkillDirectory | null {
  if (!isRecord(value) || !Array.isArray(value.skills)) return null
  const skills: HostSkill[] = []
  for (const entry of value.skills) {
    if (!isRecord(entry)) continue
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (name === '') continue
    skills.push({
      name,
      description: typeof entry.description === 'string' ? entry.description : '',
      ...(typeof entry.whenToUse === 'string' && entry.whenToUse !== '' ? { whenToUse: entry.whenToUse } : {}),
      modelInvocable: entry.modelInvocable === true,
      ...(typeof entry.path === 'string' && entry.path !== '' ? { path: entry.path } : {}),
    })
  }
  return { skills, provisional: value.provisional === true }
}

/**
 * Build the `/` menu rows: Host commands first, then skills, then local rows.
 * Host commands win name collisions so panel entries never shadow them.
 */
export function slashEntries(
  commands: readonly HostCommand[],
  skills: readonly HostSkill[],
  local: readonly SlashEntry[],
): SlashEntry[] {
  const entries: SlashEntry[] = []
  for (const command of commands) {
    entries.push({
      kind: 'command',
      name: command.name,
      description: command.description,
      insert: `/${command.name}${command.hint === undefined ? '' : ' '}`,
    })
  }
  const claimed = new Set(entries.map((entry) => entry.name))
  for (const skill of skills) {
    if (claimed.has(skill.name)) continue
    entries.push({
      kind: 'skill',
      name: skill.name,
      description: skill.whenToUse ?? skill.description,
      ...(skill.modelInvocable ? {} : { userOnly: true }),
      insert: `/${skill.name}`,
    })
  }
  for (const entry of local) {
    if (claimed.has(entry.name)) continue
    entries.push(entry)
  }
  return entries
}

/** Panel-owned rows: bare `/model` opens the panel's model picker. */
export function localSlashEntries(copy: PanelCopy): SlashEntry[] {
  return [
    {
      kind: 'local',
      name: 'model',
      description: copy.app.slashLocalModel,
      action: 'model',
      insert: '/model',
    },
  ]
}

/** Return the `/` query token under the caret, or null when not inside the leading token. */
export function slashQuery(text: string, caret: number): string | null {
  if (!text.startsWith('/')) return null
  const head = text.slice(0, Math.max(0, Math.min(caret, text.length)))
  const match = /^\/([a-z0-9_-]*)$/u.exec(head)
  return match === null ? null : (match[1] ?? '')
}

/** Rank `/` menu rows: prefix hits first, then in-order subsequence, shorter names, insertion order. */
export function rankSlashEntries(entries: readonly SlashEntry[], query: string): SlashEntry[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...entries]
  const scored: Array<{ entry: SlashEntry; score: number; index: number }> = []
  entries.forEach((entry, index) => {
    const score = matchScore(entry.name.toLowerCase(), needle)
    if (score !== undefined) scored.push({ entry, score, index })
  })
  scored.sort((left, right) => (
    left.score - right.score
    || left.entry.name.length - right.entry.name.length
    || left.index - right.index
  ))
  return scored.map((item) => item.entry)
}

function matchScore(name: string, needle: string): number | undefined {
  if (name.startsWith(needle)) return 0
  let cursor = 0
  for (const char of needle) {
    const found = name.indexOf(char, cursor)
    if (found === -1) return undefined
    cursor = found + 1
  }
  return 1
}

/** Host command syntax: `/`, a lowercase name, then end of input or whitespace. */
export function commandSyntaxValid(line: string): boolean {
  return /^\/[a-z0-9_-]+(?:[ \t]|$)/u.test(line)
}

/** Extract the command name from a syntactically valid slash line. */
export function commandNameOf(line: string): string | undefined {
  return /^\/([a-z0-9_-]+)(?:[ \t]|$)/u.exec(line)?.[1]
}

/**
 * Resolve one submitted composer line against commands, skills, and local rows.
 * A leading space escapes slash syntax so literal paths such as `/usr/local` can be sent.
 */
export function resolveComposerLine(text: string, catalogs: ComposerCatalogs): ComposerLine {
  const line = text.trimEnd()
  if (line.trim() === '') return { kind: 'empty' }
  if (!line.startsWith('/')) return { kind: 'prompt' }
  const name = commandNameOf(line)
  if (name === undefined) return { kind: 'unknown-command', name: line.trim() }
  const bare = `/${name}`
  if (line.trim() === bare && catalogs.local.some((entry) => entry.name === name)) {
    return { kind: 'local', name }
  }
  if (catalogs.commands.some((command) => command.name === name)) {
    return { kind: 'command', name, line: line.trim() }
  }
  if (catalogs.skills.some((skill) => skill.name === name)) return { kind: 'skill', name }
  return { kind: 'unknown-command', name }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
