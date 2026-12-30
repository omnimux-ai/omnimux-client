import { createHash } from 'node:crypto'
import { defineDomain } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { foregroundAddress, taskAddress, taskSessionIds } from '../vendor/threads.js'

export class BotError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.name = 'BotError'
    this.code = code
    if (options && typeof options === 'object' && options.details !== undefined) {
      this.details = options.details
    }
  }
}

const id = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_.-]+$/u)
const requestId = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_.:-]+$/u)
const logicalAddress = z.string().max(171).regex(/^(foreground|task|room):[a-zA-Z0-9_.:-]+$/u)
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u)
const label = z.string().trim().min(1).max(120)
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]+$/u)
const text = z.string().max(16_000).refine(value => value.trim() !== '')
const longText = z.string().max(32_000)
const dirPath = z.string().trim().min(1).max(4096)
const nullableDirPath = z.union([z.string().max(4096), z.null()])
const optionalLabel = z.union([z.string().max(120), z.null()])

const action = z.enum([
  'createBot', 'updateBot', 'deleteBot', 'setMain', 'stopBot', 'retryKickoff',
  'saveSection', 'deleteSection', 'reorderSections', 'setFlags',
  'createTask', 'nextPart', 'finishTask', 'send', 'sendTask', 'releasePrivateArchive',
])
const firstRunKickoffSchema = z.strictObject({
  status: z.enum(['pending', 'sent', 'failed']),
  error: z.string().max(1000).optional(),
  requestId: requestId.optional(),
  updatedAt: z.number().int().nonnegative(),
})
const taskTarget = { requestId, botId: id, taskId: id, expectedSessionId: id }

const avatarSchema = z.strictObject({
  shape: z.string().max(64).optional(),
  image: z.string().max(240_000).optional(),
})

const input = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('createBot'),
    requestId,
    name: label,
    workspaceId: id.optional(),
    workDir: nullableDirPath.optional(),
    role: z.string().max(40).optional(),
    instructions: longText.optional(),
    color: z.string().max(32).optional(),
    avatar: z.union([avatarSchema, z.null()]).optional(),
    model: z.union([z.string().max(200), z.null()]).optional(),
    effort: z.union([z.string().max(40), z.null()]).optional(),
    agentPreset: z.union([z.string().max(160), z.null()]).optional(),
    permission: z.string().max(64).optional(),
    extraDirs: z.array(dirPath).max(8).optional(),
    skillDirs: z.array(dirPath).max(8).optional(),
    envProfileId: z.union([id, z.literal(''), z.null()]).optional(),
    sectionId: z.union([id, z.null()]).optional(),
    section: optionalLabel.optional(),
    main: z.boolean().optional(),
    brief: z.string().max(16_000).optional(),
    pickModel: z.boolean().optional(),
    private: z.boolean().optional(),
    createdBy: z.union([z.string().max(160), z.null()]).optional(),
    templateId: z.string().min(1).max(64).optional(),
    firstRun: z.boolean().optional(),
    readOnlyStart: z.boolean().optional(),
  }).refine(data => data.workspaceId !== undefined || data.workDir !== undefined, {
    message: 'createBot requires workspaceId or workDir.',
  }),
  z.strictObject({
    action: z.literal('updateBot'),
    requestId,
    botId: id,
    name: label.optional(),
    role: z.string().max(40).optional(),
    instructions: longText.optional(),
    color: z.union([z.string().max(32), z.null()]).optional(),
    avatar: z.union([avatarSchema, z.null()]).optional(),
    model: z.union([z.string().max(200), z.null()]).optional(),
    effort: z.union([z.string().max(40), z.null()]).optional(),
    agentPreset: z.union([z.string().max(160), z.null()]).optional(),
    permission: z.union([z.string().max(64), z.null()]).optional(),
    workDir: nullableDirPath.optional(),
    extraDirs: z.array(dirPath).max(8).optional(),
    skillDirs: z.array(dirPath).max(8).optional(),
    envProfileId: z.union([id, z.literal(''), z.null()]).optional(),
    sectionId: z.union([id, z.literal(''), z.null()]).optional(),
    section: optionalLabel.optional(),
    private: z.boolean().optional(),
    pinned: z.boolean().optional(),
    hidden: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('deleteBot'),
    requestId,
    botId: id,
  }),
  z.strictObject({
    action: z.literal('setMain'),
    requestId,
    botId: id,
    main: z.boolean(),
    primary: z.boolean().optional(),
    replace: id.optional(),
  }),
  z.strictObject({
    action: z.literal('stopBot'),
    requestId,
    botId: z.string().trim().min(1).max(160),
    taskId: id.optional(),
    reason: z.string().max(2000).optional(),
  }),
  z.strictObject({
    action: z.literal('retryKickoff'),
    requestId,
    botId: id,
  }),
  z.strictObject({
    action: z.literal('saveSection'),
    requestId,
    id: id.optional(),
    name: label.optional(),
    collapsed: z.boolean().optional(),
    color: z.union([z.string().max(32), z.null()]).optional(),
    items: z.array(id).optional(),
    add: z.array(id).optional(),
    remove: z.array(id).optional(),
  }),
  z.strictObject({
    action: z.literal('deleteSection'),
    requestId,
    id,
  }),
  z.strictObject({
    action: z.literal('reorderSections'),
    requestId,
    ids: z.array(id),
  }),
  z.strictObject({
    action: z.literal('setFlags'),
    requestId,
    botId: id,
    pinned: z.boolean().optional(),
    hidden: z.boolean().optional(),
    sectionId: z.union([id, z.literal(''), z.null()]).optional(),
  }),
  z.strictObject({ action: z.literal('createTask'), requestId, botId: id, title: label, brief: text.optional(), workDir: nullableDirPath.optional() }),
  z.strictObject({ action: z.literal('nextPart'), ...taskTarget }),
  z.strictObject({ action: z.literal('finishTask'), ...taskTarget, force: z.boolean().optional() }),
  z.strictObject({
    action: z.literal('send'), requestId, botId: id, logicalAddress, expectedSessionId: id, text,
  }),
  z.strictObject({
    action: z.literal('releasePrivateArchive'),
    requestId,
    archiveId: id,
    confirmed: z.boolean(),
  }),
])

const workRefId = z.string().min(1).max(200).regex(/^[a-zA-Z0-9_.:-]+$/u)
const segment = z.strictObject({
  sessionId: id,
  endedAt: z.number().int().nonnegative(),
  note: z.string().max(32_000).optional(),
  noteFrom: z.number().int().positive().optional(),
  throughSeq: z.number().int().nonnegative().optional(),
  fallback: z.string().max(64).optional(),
  reason: z.string().max(400).optional(),
  summaryMissing: z.boolean().optional(),
  hasNote: z.boolean().optional(),
  tokens: z.number().int().nonnegative().optional(),
})
const task = z.strictObject({
  id,
  title: label,
  brief: z.string().max(16_000).optional(),
  sessionId: id,
  status: z.enum(['running', 'waiting_work', 'waiting_approval', 'done', 'failed', 'stopped']),
  cancelCause: z.enum(['user', 'parent_cancel', 'timeout', 'force_finish']).optional(),
  segments: z.array(segment),
  inheritedSegments: z.array(segment).optional(),
  origin: z.enum(['task', 'user', 'bot-handoff', 'fg-handoff', 'api']).optional(),
  workId: workRefId.optional(),
  exchangeId: workRefId.optional(),
  forked: z.boolean().optional(),
  startedAt: z.number().int().nonnegative().optional(),
  endedAt: z.number().int().nonnegative().optional(),
  updatedAt: z.number().int().nonnegative().optional(),
  summary: z.string().max(32_000).optional(),
  error: z.string().max(4_000).optional(),
  reportFile: z.string().max(260).optional(),
  roomId: id.optional(),
  askedBy: id.optional(),
  parentWorkId: workRefId.optional(),
  fromPart: id.optional(),
  from: id.optional(),
  workDir: z.string().min(1).nullable().optional(),
  startSeq: z.number().int().nonnegative().optional(),
  forkedPrefixSessionId: id.optional(),
  cacheAffinityId: z.string().max(200).optional(),
})
const bot = z.strictObject({
  id,
  name: label,
  workspaceId: id.optional(),
  workDir: z.string().min(1).optional(),
  sessionId: id,
  tasks: z.array(task),
  segments: z.array(segment),
  role: z.string().max(40).optional(),
  instructions: longText.optional(),
  color: z.string().max(32).optional(),
  avatar: avatarSchema.optional(),
  model: z.string().max(200).optional(),
  appliedModel: z.string().max(200).optional(),
  effort: z.string().max(40).optional(),
  appliedEffort: z.string().max(40).optional(),
  agentPreset: z.string().max(160).optional(),
  agentPresetDefault: z.boolean().optional(),
  permission: z.string().max(64).optional(),
  extraDirs: z.array(z.string().min(1)).max(8).optional(),
  skillDirs: z.array(z.string().min(1)).max(8).optional(),
  envProfileId: z.union([id, z.null()]).optional(),
  sectionId: z.union([id, z.null()]).optional(),
  private: z.boolean().optional(),
  createdBy: z.union([z.string().max(160), z.null()]).optional(),
  createdAt: z.number().int().nonnegative().optional(),
  templateId: z.string().min(1).max(64).optional(),
  firstRun: z.boolean().optional(),
  firstRunKickoff: firstRunKickoffSchema.optional(),
  kickoff: z.record(z.string(), z.unknown()).optional(),
  retiredTaskSessions: z.array(id).optional(),
  pinned: z.boolean().optional(),
  hidden: z.boolean().optional(),
  capabilities: z.array(z.string()).optional(),
  packs: z.array(z.string()).optional(),
})
const section = z.strictObject({
  id,
  name: label,
  order: z.number().int().nonnegative().optional(),
  collapsed: z.boolean().optional(),
  color: z.string().max(32).optional(),
})
const readinessVerificationSchema = z.strictObject({
  id,
  kind: z.enum(['handoff', 'end_to_end', 'publish', 'custom']),
  summary: z.string().trim().min(1).max(300),
  evidence: z.string().trim().min(1).max(1000),
  verifiedBy: z.string().max(160),
  verifiedAt: z.number().int().nonnegative(),
})
const room = z.strictObject({
  id,
  name: label,
  sessionId: id.optional(),
  parts: z.array(segment).optional(),
  members: z.array(id).optional(),
  admin: z.union([id, z.null()]).optional(),
  mode: z.enum(['everyone', 'admin']).optional(),
  notice: z.string().max(2000).optional(),
  avatar: avatarSchema.optional(),
  workDir: z.string().min(1).optional(),
  extraDirs: z.array(z.string().min(1)).max(8).optional(),
  skillDirs: z.array(z.string().min(1)).max(8).optional(),
  envProfileId: z.union([id, z.null()]).optional(),
  readinessVerification: z.array(readinessVerificationSchema).max(20).optional(),
  permission: z.string().max(64).optional(),
  sectionId: z.union([id, z.null()]).optional(),
  sessions: z.record(id, id).optional(),
  segments: z.record(id, z.array(segment)).optional(),
  named: z.boolean().optional(),
  seq: z.number().int().nonnegative().optional(),
  log: z.array(z.record(z.string(), z.unknown())).optional(),
  seen: z.record(id, z.number().int().nonnegative()).optional(),
  tasks: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  todos: z.array(z.record(z.string(), z.unknown())).optional(),
  goal: z.record(z.string(), z.unknown()).optional(),
  pastGoals: z.array(z.record(z.string(), z.unknown())).optional(),
  folderNotice: z.string().max(4096).optional(),
  memberDirs: z.record(id, z.string().max(4096)).optional(),
  idlePaused: z.union([z.boolean(), z.record(z.string(), z.unknown())]).optional(),
  stoppedAt: z.number().int().nonnegative().optional(),
  createdAt: z.number().int().nonnegative().optional(),
  createdBy: z.union([z.string().max(160), z.null()]).optional(),
  pinned: z.boolean().optional(),
  hidden: z.boolean().optional(),
})
const privateArchive = z.strictObject({
  id,
  name: label,
  workDir: z.string().min(1).optional(),
  archivePath: z.string().min(1).optional(),
  extraDirs: z.array(z.string().min(1)).optional(),
  sessionIds: z.array(id).optional(),
  archiving: z.boolean().optional(),
  archivedAt: z.number().int().nonnegative().optional(),
})
const operation = z.strictObject({
  action, fingerprint, botId: id, taskId: id.optional(), logicalAddress, sessionId: id,
  directoryFingerprint: fingerprint.optional(),
  stage: z.enum(['provisioning', 'invalidated', 'ready', 'dispatching', 'complete']),
  outcome: z.enum(['done', 'failed', 'stopped']).optional(),
  force: z.boolean().optional(),
})
const envProfileProbeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    id,
    label,
    kind: z.literal('binary'),
    target: z.string().min(1).max(4096),
    versionArgs: z.array(z.string().max(120)).max(6),
    expectedSubstr: z.string().max(120).optional(),
  }),
  z.strictObject({
    id,
    label,
    kind: z.literal('python_module'),
    pythonPath: z.string().min(1).max(4096),
    module: z.string().min(1).max(200),
  }),
  z.strictObject({
    id,
    label,
    kind: z.literal('path_exists'),
    path: z.string().min(1).max(4096),
    entryType: z.enum(['any', 'file', 'dir']),
  }),
])
const envProfileProbeResultSchema = z.strictObject({
  id,
  label,
  kind: z.enum(['binary', 'python_module', 'path_exists']),
  ok: z.boolean(),
  status: z.string().max(64),
  message: z.string().max(1000),
  resolvedPath: z.string().max(4096).optional(),
  durationMs: z.number().nonnegative(),
})
const envProfileLastCheckSchema = z.strictObject({
  profileId: id,
  profileName: label,
  checkedAt: z.number().int().nonnegative(),
  status: z.enum(['unchecked', 'ready', 'failed']),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  probes: z.array(envProfileProbeResultSchema).max(12),
})
const envProfileSchema = z.strictObject({
  id,
  name: label,
  description: z.string().max(500).optional(),
  pathPrepend: z.array(dirPath).max(8),
  envVars: z.record(z.string().max(160), z.string().max(2048)),
  probes: z.array(envProfileProbeSchema).max(12),
  updatedAt: z.number().int().nonnegative(),
  lastCheck: envProfileLastCheckSchema.optional(),
})
const state = z.strictObject({
  revision: z.number().int().nonnegative(),
  bots: z.record(id, bot),
  operations: z.record(fingerprint, operation),
  mainBotIds: z.array(id).optional(),
  sections: z.array(section).optional(),
  rooms: z.record(id, room).optional(),
  envProfiles: z.record(id, envProfileSchema).optional(),
  relayPending: z.record(z.string().regex(/^native-[0-9a-f]{48}$/u), z.strictObject({
    id: z.string().regex(/^native-[0-9a-f]{48}$/u),
    roomId: id,
    sessionId: id,
    messageIds: z.array(z.string().min(1)).min(1),
    userIds: z.array(z.string().min(1)),
    fingerprint,
  })).optional(),
  privateArchives: z.array(privateArchive).optional(),
  localAgents: z.record(z.string(), z.unknown()).optional(),
  prefs: z.record(z.string(), z.unknown()).optional(),
  sessionModelSelections: z.record(z.string(), z.unknown()).optional(),
  approvalPolicies: z.record(z.string(), z.string()).optional(),
  completedMoveOps: z.record(z.string(), z.unknown()).optional(),
  pendingHandoffInputs: z.array(z.unknown()).optional(),
  contextParts: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  switching: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  hiddenSessions: z.record(z.string(), z.strictObject({ session: id, from: z.number().int().nonnegative() })).optional(),
  questions: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  views: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
  retiredParts: z.array(z.record(z.string(), z.unknown())).optional(),
  exchangeTurns: z.record(z.string(), z.array(z.unknown())).optional(),
  sideChatAlerts: z.record(z.string().max(160), z.number().int().nonnegative()).optional(),
  stallNotified: z.record(z.string().max(240), z.number().int().nonnegative()).optional(),
})

export const INITIAL_STATE = {
  revision: 0,
  bots: {},
  operations: {},
  mainBotIds: [],
  sections: [],
  rooms: {},
  envProfiles: {},
  privateArchives: [],
  localAgents: {},
  prefs: {},
  sessionModelSelections: {},
}

export const botDomain = defineDomain({
  name: 'omnimux_bots',
  version: 2,
  compatibleVersions: [1],
  layout: 'single',
  global: { schema: state, initial: INITIAL_STATE },
  tables: {},
})

/**
 * Normalize a persisted v1 (or partially upgraded) state record into v2 shape.
 * Auto-promotes the 1st existing non-private Bot to `mainBotIds` if `mainBotIds === undefined`.
 */
export function migrateStateV1ToV2(rawState, { resolveWorkspacePath } = {}) {
  const next = structuredClone(rawState ?? INITIAL_STATE)
  const bots = next.bots && typeof next.bots === 'object' ? next.bots : {}
  const wasV1 = !Array.isArray(next.mainBotIds)

  if (wasV1) {
    const nonPrivate = Object.values(bots)
      .filter(entry => entry && entry.private !== true)
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    next.mainBotIds = nonPrivate.length > 0 ? [nonPrivate[0].id] : []
  } else {
    next.mainBotIds = next.mainBotIds.filter(botId => bots[botId] && bots[botId].private !== true)
    if (next.mainBotIds.length === 0) {
      const fallback = Object.values(bots).find(entry => entry && entry.private !== true)
      if (fallback) next.mainBotIds = [fallback.id]
    }
  }

  next.sections ??= []
  next.rooms ??= {}
  next.envProfiles ??= {}
  next.privateArchives ??= []
  next.localAgents ??= {}
  next.prefs ??= {}
  next.sessionModelSelections ??= {}

  if (wasV1 && typeof resolveWorkspacePath === 'function') {
    for (const entry of Object.values(bots)) {
      if (entry && entry.workDir === undefined && typeof entry.workspaceId === 'string') {
        const path = resolveWorkspacePath(entry.workspaceId)
        if (typeof path === 'string' && path.trim() !== '') {
          entry.workDir = path
        }
      }
    }
  }

  return next
}

export function parseInput(value) {
  const parsed = input.safeParse(value)
  if (!parsed.success) throw new BotError('invalid', 'Invalid Bot request.')
  return parsed.data
}

export function hash(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function findBot(stateObj, botId) {
  if (Object.hasOwn(stateObj.bots, botId)) return stateObj.bots[botId]
  throw new BotError('not-found', 'Bot not found.')
}

export function findRoom(stateObj, roomId) {
  if (stateObj?.rooms && Object.hasOwn(stateObj.rooms, roomId)) return stateObj.rooms[roomId]
  throw new BotError('not-found', 'Group chat not found.')
}

/** Project ownership once per persisted write. A provisioning Session is owned before its native row exists. */
export function indexSessions(stateObj) {
  const owned = new Map()
  const taskIds = new Set()
  const add = (sessionId, owner) => {
    if (owned.has(sessionId)) throw new BotError('unavailable', 'Conflicting Bot session ownership.')
    owned.set(sessionId, owner)
  }
  for (const [botId, entry] of Object.entries(stateObj.bots)) {
    if (botId !== entry.id) throw new BotError('unavailable', 'Conflicting Bot identity.')
    add(entry.sessionId, { bot: entry, foreground: true })
    for (const { sessionId } of entry.segments) add(sessionId, { bot: entry, blocked: true })
    for (const t of entry.tasks) {
      if (taskIds.has(t.id)) throw new BotError('unavailable', 'Conflicting Bot task identity.')
      taskIds.add(t.id)
      const parts = taskSessionIds(t)
      if (parts.length !== t.segments.length + 1) {
        throw new BotError('unavailable', 'Conflicting Bot task session ownership.')
      }
      for (const sessionId of parts) {
        const terminal = t.status === 'done' || t.status === 'failed' || t.status === 'stopped'
        add(sessionId, { bot: entry, task: t, blocked: terminal || sessionId !== t.sessionId })
      }
    }
    for (const retiredId of entry.retiredTaskSessions ?? []) {
      add(retiredId, { bot: entry, retiredTask: true, blocked: true })
    }
  }
  for (const [roomId, r] of Object.entries(stateObj.rooms ?? {})) {
    if (roomId !== r.id) throw new BotError('unavailable', 'Conflicting group room identity.')
    if (r.sessionId) add(r.sessionId, { room: r, relay: true, blocked: false })
    for (const { sessionId } of r.parts ?? []) {
      add(sessionId, { room: r, relay: true, blocked: true })
    }
    for (const [memberBotId, sessionId] of Object.entries(r.sessions ?? {})) {
      const memberBot = stateObj.bots[memberBotId]
      add(sessionId, { ...(memberBot ? { bot: memberBot } : {}), room: r, groupMember: true, botId: memberBotId, blocked: false })
    }
    for (const [memberBotId, segs] of Object.entries(r.segments ?? {})) {
      const memberBot = stateObj.bots[memberBotId]
      for (const { sessionId } of segs ?? []) {
        add(sessionId, { ...(memberBot ? { bot: memberBot } : {}), room: r, groupMember: true, botId: memberBotId, blocked: true })
      }
    }
  }
  for (const entry of Object.values(stateObj.operations)) {
    if (entry.stage === 'provisioning' || entry.stage === 'invalidated') {
      add(entry.sessionId, { blocked: true })
      continue
    }
    const owner = owned.get(entry.sessionId)
    const address = owner?.task ? taskAddress(owner.task.id) : foregroundAddress(owner?.bot?.id)
    if (owner?.bot?.id !== entry.botId || entry.logicalAddress !== address
      || (entry.taskId !== undefined && owner.task?.id !== entry.taskId)) {
      throw new BotError('unavailable', 'Conflicting Bot operation ownership.')
    }
    if (entry.action === 'finishTask' && entry.stage === 'ready') {
      owned.set(entry.sessionId, { ...owner, blocked: true, pendingFinish: true })
    }
  }
  for (const archive of stateObj.privateArchives ?? []) {
    if (!archive || !Array.isArray(archive.sessionIds)) continue
    for (const sessionId of archive.sessionIds) {
      if (typeof sessionId === 'string' && sessionId && !owned.has(sessionId)) {
        owned.set(sessionId, { privateArchive: archive, blocked: true })
      }
    }
  }
  return owned
}
