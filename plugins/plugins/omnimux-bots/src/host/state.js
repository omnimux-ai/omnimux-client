import { createHash } from 'node:crypto'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { foregroundAddress, taskAddress, taskSessionIds } from '../vendor/threads.js'

export class BotError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'BotError'
    this.code = code
  }
}

const id = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_.-]+$/u)
const requestId = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_.:-]+$/u)
const logicalAddress = z.string().max(171).regex(/^(foreground|task):[a-zA-Z0-9_.-]+$/u)
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u)
const label = z.string().trim().min(1).max(120)
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]+$/u)
const text = z.string().max(16_000).refine(value => value.trim() !== '')
const action = z.enum(['createBot', 'createTask', 'nextPart', 'finishTask', 'send'])
const taskTarget = { requestId, botId: id, taskId: id, expectedSessionId: id }
const input = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('createBot'), requestId, name: label, workspaceId: id }),
  z.strictObject({ action: z.literal('createTask'), requestId, botId: id, title: label, brief: text.optional() }),
  z.strictObject({ action: z.literal('nextPart'), ...taskTarget }),
  z.strictObject({ action: z.literal('finishTask'), ...taskTarget }),
  z.strictObject({
    action: z.literal('send'), requestId, botId: id, logicalAddress, expectedSessionId: id, text,
  }),
])

const segment = z.strictObject({ sessionId: id, endedAt: z.number().int().nonnegative() })
const task = z.strictObject({
  id, title: label, sessionId: id, status: z.enum(['waiting_work', 'done']), segments: z.array(segment),
  updatedAt: z.number().int().nonnegative().optional(),
})
const bot = z.strictObject({
  id, name: label, workspaceId: id, sessionId: id, tasks: z.array(task), segments: z.array(segment),
})
const operation = z.strictObject({
  action, fingerprint, botId: id, taskId: id.optional(), logicalAddress, sessionId: id,
  stage: z.enum(['provisioning', 'invalidated', 'ready', 'dispatching', 'complete']),
})
const state = z.strictObject({
  revision: z.number().int().nonnegative(),
  bots: z.record(id, bot),
  operations: z.record(fingerprint, operation),
})

export const botDomain = defineDomain({
  name: 'omnimux_bots',
  version: 1,
  layout: 'single',
  global: { schema: state, initial: { revision: 0, bots: {}, operations: {} } },
  tables: {},
})

export function parseInput(value) {
  const parsed = input.safeParse(value)
  if (!parsed.success) throw new BotError('invalid', 'Invalid Bot request.')
  return parsed.data
}

export function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function findBot(state, botId) {
  if (Object.hasOwn(state.bots, botId)) return state.bots[botId]
  throw new BotError('not-found', 'Bot not found.')
}

/** Project ownership once per persisted write. A provisioning Session is owned before its native row exists. */
export function indexSessions(state) {
  const owned = new Map()
  const taskIds = new Set()
  const add = (sessionId, owner) => {
    if (owned.has(sessionId)) throw new BotError('unavailable', 'Conflicting Bot session ownership.')
    owned.set(sessionId, owner)
  }
  for (const [botId, bot] of Object.entries(state.bots)) {
    if (botId !== bot.id) throw new BotError('unavailable', 'Conflicting Bot identity.')
    add(bot.sessionId, { bot, foreground: true })
    for (const { sessionId } of bot.segments) add(sessionId, { bot, blocked: true })
    for (const task of bot.tasks) {
      if (taskIds.has(task.id)) throw new BotError('unavailable', 'Conflicting Bot task identity.')
      taskIds.add(task.id)
      const parts = taskSessionIds(task)
      if (parts.length !== task.segments.length + 1) {
        throw new BotError('unavailable', 'Conflicting Bot task session ownership.')
      }
      for (const sessionId of parts) {
        add(sessionId, { bot, task, blocked: task.status === 'done' || sessionId !== task.sessionId })
      }
    }
  }
  for (const entry of Object.values(state.operations)) {
    if (entry.stage === 'provisioning' || entry.stage === 'invalidated') {
      add(entry.sessionId, { blocked: true })
      continue
    }
    const owner = owned.get(entry.sessionId)
    const address = owner?.task ? taskAddress(owner.task.id) : foregroundAddress(owner?.bot.id)
    if (owner?.bot.id !== entry.botId || entry.logicalAddress !== address
      || (entry.taskId !== undefined && owner.task?.id !== entry.taskId)) {
      throw new BotError('unavailable', 'Conflicting Bot operation ownership.')
    }
  }
  return owned
}
