import { AsyncLocalStorage } from 'node:async_hooks'
import { isAbsolute } from 'node:path'
import { serviceOf } from './delivery.js'
import { checkDirectoryOverlap, isFolder } from './folders.js'
import { BotError, hash, indexSessions } from './state.js'

const NATIVE_DELIVERY_TIMEOUT_MS = 15_000

const nonEmptySessionId = sessionId => typeof sessionId === 'string' && sessionId !== ''

export function assertSession(header, sessionId, { allowSeeded = false } = {}) {
  if (!nonEmptySessionId(sessionId) || header?.id !== sessionId || header.origin === 'subagent' || (!allowSeeded && header.isSeeded)) {
    throw new BotError('unavailable', 'The native Bot session identity could not be verified.')
  }
}

// The pinned controller returns synchronously. An unattached session has
// no running turn to cancel, even when its inbox still exists on disk.
export async function cancelNativeSession(ctx, sessionId) {
  if (!nonEmptySessionId(sessionId)) return
  try {
    await serviceOf(ctx, 'sessionController')?.cancel({ sessionId })
  } catch (error) {
    if (error?.code !== 'session/not-found') throw error
  }
}

export async function observe(ctx, sessionId, signal, projectionMode = 'none') {
  if (!nonEmptySessionId(sessionId)) return undefined
  try {
    return await serviceOf(ctx, 'sessionQuery')?.observeSession(sessionId, { projectionMode, signal })
  } catch (cause) {
    if (cause?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return undefined
    throw cause
  }
}

/** Read the pinned driver's inbox projection without attaching a cold Agent. */
export async function hasPendingNativeInput(ctx, sessionId, signal, { allowSeeded = false } = {}) {
  if (!nonEmptySessionId(sessionId)) {
    throw new BotError('unavailable', 'The native Bot session identity could not be verified.')
  }
  const observed = await observe(ctx, sessionId, signal, 'all')
  try {
    assertSession(observed?.header, sessionId, { allowSeeded })
    const inbox = observed.projections?.values.inbox
    if (!Array.isArray(inbox?.['next-turn']) || !Array.isArray(inbox?.['next-step'])) {
      throw new BotError('unavailable', 'The native Bot inbox could not be verified.')
    }
    return inbox['next-turn'].length > 0 || inbox['next-step'].length > 0
  } finally {
    observed?.[Symbol.dispose]()
  }
}

function workspaceDirectory(registry, workspace) {
  return workspace === undefined ? undefined : registry.environments.mainDirectory(workspace.defaultEnvironmentId)
}

export function workspaceDirectoryOf(ctx, workspaceId) {
  if (workspaceId === undefined) return undefined
  const registry = serviceOf(ctx, 'workspaceRegistry')
  return workspaceDirectory(registry, registry?.get(workspaceId))
}

function sameWorkspaceDirectory(registry, workspaceId, { workspace, directory }) {
  return registry.get(workspaceId) === workspace && workspaceDirectory(registry, workspace) === directory
}

export async function resolveWorkspace(ctx, workspaceId) {
  const registry = serviceOf(ctx, 'workspaceRegistry')
  const workspace = workspaceId === undefined ? undefined : registry?.get(workspaceId)
  const directory = workspaceDirectory(registry, workspace)
  if (directory === undefined || !await isFolder(directory) || !sameWorkspaceDirectory(registry, workspaceId, { workspace, directory })) {
    throw new BotError('workspace-not-found', 'The selected workspace directory is unavailable.')
  }
  return { workspace, directory }
}

/** A false barrier means no persistence listener acknowledged the write. */
export async function flushNativeSession(ctx, session) {
  if (!await serviceOf(ctx, 'sessions')?.flush(session)) {
    throw new BotError('unavailable', 'The Bot session could not be flushed to storage.')
  }
}

// DSH shares a cold resume by session ID. Aborting our wait does not abort
// that resume. Keep its guard until the native promise settles so the next
// invitation can pause just this member instead of blocking the whole room.
const pendingAttachments = new WeakMap()

export async function resolveSessionAgent(ctx, sessionId, isCurrent) {
  if (!nonEmptySessionId(sessionId)) {
    throw new BotError('unavailable', 'The native Bot session identity could not be verified.')
  }
  const controller = serviceOf(ctx, 'sessionController')
  if (serviceOf(ctx, 'agents')?.get?.(sessionId)) return controller.resolveAgent(sessionId)
  let pending = pendingAttachments.get(ctx)
  const previous = pending?.get(sessionId)
  if (previous && !previous()) {
    throw new BotError('unavailable', 'The stopped session is still attaching.')
  }
  if (!isCurrent || previous) return controller.resolveAgent(sessionId)
  if (!pending) {
    pending = new Map()
    pendingAttachments.set(ctx, pending)
  }
  pending.set(sessionId, isCurrent)
  try {
    return await controller.resolveAgent(sessionId)
  } finally {
    pending.delete(sessionId)
  }
}

// Native I/O can ignore abort. Release the caller and dispose any late lease.
export async function waitForSignal(signal, run, disposeLate) {
  if (!signal) return run()
  signal.throwIfAborted()
  const interrupted = Promise.withResolvers()
  const abort = () => interrupted.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const pending = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return run()
    }).then(result => {
      if (signal.aborted) disposeLate?.(result)
      return result
    })
    return await Promise.race([pending, interrupted.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export class WorkspaceProvisionInvalidated extends BotError {
  constructor(options) {
    super('workspace-not-found', 'The selected workspace directory changed. Select it again.', options)
  }
}

async function abandonNewWorkspaceSession(ctx, registry, session, getOwners) {
  const agents = serviceOf(ctx, 'agents')
  const sessions = serviceOf(ctx, 'sessions')
  const isUnclaimed = () => {
    if (getOwners && indexSessions(getOwners()).has(session.id)) return false
    const agent = agents?.get(session.id)
    if (sessions?.get(session.id) !== session || agent?.session !== session || agent.status !== 'idle') return false
    const boundary = agents.turnBoundaryOf?.(session)
    return boundary?.lastTurn === 0 && boundary.openTurnStartSeq === null &&
      !agent.inbox.nextTurn.length && !agent.inbox.nextStep.length &&
      !registry.pinnedSessionIds?.includes(session.id) &&
      !registry.list().some(workspace => workspace.sessionIds?.includes(session.id))
  }

  if (!isUnclaimed()) return
  await cancelNativeSession(ctx, session.id)
  if (isUnclaimed()) await registry.archiveSession?.(session.id)
}

/** Revalidate the actual native directory whenever a pending session acquires an owner. */
export async function verifySessionDirectory({ bots, privateArchives }, dir, privateBotId) {
  if (typeof dir !== 'string' || !isAbsolute(dir) || dir.includes('\0')) {
    throw new BotError('unavailable', 'The native Bot working directory could not be verified.')
  }
  await checkDirectoryOverlap({ dir, bots, privateArchives, excludeBotId: privateBotId })
}

export async function provisionSession(ctx, {
  sessionId, getState, privateBotId, workspaceId, expectedWorkspaceDirectory, reservation,
  cwd: explicitCwd, title, agentPreset, allowSeeded = false, onNewSession,
}, signal) {
  if (!nonEmptySessionId(sessionId)) {
    throw new BotError('unavailable', 'The native Bot session identity could not be verified.')
  }
  // Only reads and attachment are interruptible here. Keep native creation
  // serialized so a retry cannot provision the same reservation twice.
  let targetPath = explicitCwd
  let workspaceSelection
  if (workspaceId !== undefined) {
    workspaceSelection = await waitForSignal(signal, () => resolveWorkspace(ctx, workspaceId))
    if (expectedWorkspaceDirectory !== undefined && workspaceSelection.directory !== expectedWorkspaceDirectory) {
      throw new WorkspaceProvisionInvalidated()
    }
    targetPath ??= workspaceSelection.directory
  } else if (targetPath !== undefined) {
    if (!(await waitForSignal(signal, () => isFolder(targetPath)))) {
      throw new BotError('workspace-not-found', `The selected working directory (${targetPath}) is unavailable.`)
    }
  } else {
    throw new BotError('workspace-not-found', 'A workspace or working directory is required.')
  }
  if (reservation?.directoryFingerprint !== undefined && reservation.directoryFingerprint !== hash(targetPath)) {
    throw new WorkspaceProvisionInvalidated()
  }
  const controller = serviceOf(ctx, 'sessionController')
  const registry = serviceOf(ctx, 'workspaceRegistry')
  const sessionsSvc = serviceOf(ctx, 'sessions')
  const workspaceChanged = () => workspaceSelection && !sameWorkspaceDirectory(registry, workspaceId, workspaceSelection)
  let alreadyTitled = false
  // The reservation predates the native write. A cold exact-ID read lets a retry
  // recover a partial create without asking create() to reuse a blank Session.
  const existing = await waitForSignal(signal,
    () => observe(ctx, sessionId, signal),
    result => result?.[Symbol.dispose]?.(),
  )
  // Check the effective native directory, including an implicit project or team
  // directory. Those may have changed since the Bot was registered.
  try {
    await verifySessionDirectory(getState(), targetPath, privateBotId)
  } catch (cause) {
    existing?.[Symbol.dispose]()
    throw cause
  }
  // Recheck the selected main directory after the cold read. A Workspace
  // entity keeps its identity when its environment resources change.
  if (workspaceChanged()) {
    existing?.[Symbol.dispose]()
    throw new WorkspaceProvisionInvalidated()
  }
  if (existing) {
    try {
      signal?.throwIfAborted()
      assertSession(existing.header, sessionId, { allowSeeded })
      if (existing.header.cwd !== targetPath) {
        throw new BotError('conflict', 'The reserved Bot session belongs to a different directory.')
      }
      alreadyTitled = existing.events.some(event => event.type === 'session/title' && event.data.source.kind === 'user')
    } finally {
      existing[Symbol.dispose]()
    }
    const resolution = await waitForSignal(signal,
      () => resolveSessionAgent(ctx, sessionId, signal ? () => !signal.aborted : undefined),
    )
    signal?.throwIfAborted()
    if (resolution.error) throw resolution.error
    if (resolution.agent?.id !== sessionId) {
      throw new BotError('unavailable', 'The native Bot agent identity could not be verified.')
    }
  } else {
    signal?.throwIfAborted()
    // Pre-upgrade reservations have no directory fingerprint. Only an existing
    // native header can prove that their original directory still matches.
    if (reservation && reservation.directoryFingerprint === undefined) throw new WorkspaceProvisionInvalidated()
    // A working directory gives the Agent its project context without enrolling
    // it as a candidate for native Workspace blank-session reuse.
    const created = await controller.create({
      sessionId,
      cwd: targetPath,
      ...(agentPreset ? { agentPreset } : {}),
    })
    if (created.sessionId !== sessionId) {
      throw new BotError('conflict', 'The native host returned an unexpected Bot session identity.')
    }
  }
  const session = sessionsSvc?.get(sessionId)
  assertSession(session?.header, sessionId, { allowSeeded })
  if (session.header.cwd !== targetPath) {
    throw new BotError('conflict', 'The Bot session directory could not be verified.')
  }
  // Handoff and group candidates have no reservation. They can acquire an
  // owner while waiting for the state lock or during native cancellation.
  let cleanup
  const abandon = () => cleanup ??= abandonNewWorkspaceSession(ctx, registry, session, onNewSession && getState)
  if (!existing) onNewSession?.(abandon)
  async function rejectChangedWorkspace() {
    // A resumed reservation can already have a different owner. Only clean
    // up a freshly created, still unclaimed native Session.
    try {
      if (!existing) await abandon()
    } catch (cause) {
      throw new WorkspaceProvisionInvalidated({ cause })
    }
    throw new WorkspaceProvisionInvalidated()
  }

  // A valid binding is checked synchronously so callers can immediately commit.
  const checkWorkspaceBinding = () => workspaceChanged() ? rejectChangedWorkspace() : undefined
  try {
    if (!workspaceChanged()) {
      if (!alreadyTitled) await controller.rename({ sessionId, title })
      if (!workspaceChanged()) await flushNativeSession(ctx, session)
    }
  } finally {
    const rejection = checkWorkspaceBinding()
    if (rejection) await rejection
  }
  return checkWorkspaceBinding
}

function hasMatchingAdmission(observed, cutoff, requestIds, text, sourceKinds) {
  const wanted = requestIds instanceof Set ? requestIds : new Set([requestIds])
  const seen = new Set()
  for (let i = 0; i < cutoff; i++) {
    const event = observed.events[i]
    const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted
      : event.type === 'user/message' ? [event.data] : []
    for (const message of messages) {
      if (seen.has(message.id)) continue
      seen.add(message.id)
      if (i < observed.inheritedEventCount || !sourceKinds.includes(message?.source?.kind) || !wanted.has(message?.source?.rpcId)) continue
      const [part] = message.content
      return message.content.length === 1 && part.type === 'text' && part.text === text
    }
  }
  return false
}

/** Recover first acceptance of one operation from its original native Session. */
async function findAdmission(ctx, sessionId, requestId, text, signal, { allowSeeded, sourceKinds, aliasRequestIds }) {
  if (!nonEmptySessionId(sessionId)) return false
  const requestIds = new Set([requestId, ...(Array.isArray(aliasRequestIds) ? aliasRequestIds : [])].filter(Boolean))
  const observed = await waitForSignal(signal, () => observe(ctx, sessionId, signal), result => result?.[Symbol.dispose]())
  if (!observed) return false
  let session
  try {
    signal.throwIfAborted()
    assertSession(observed.header, sessionId, { allowSeeded })
    const live = observed.source === 'live'
    session = live ? serviceOf(ctx, 'sessions')?.get(sessionId) : undefined
    // Do not flush a replacement instance for proof read from the old writer.
    if (live && session?.header !== observed.header) return false
    const cutoff = live ? observed.events.length : observed.persistedEventCount
    if (!Number.isSafeInteger(cutoff) || !hasMatchingAdmission(observed, cutoff, requestIds, text, sourceKinds)) return false
  } finally {
    observed[Symbol.dispose]()
  }
  if (session) await waitForSignal(signal, () => flushNativeSession(ctx, session))
  return true
}

// The controller checks cancellation before asynchronous attachment. Check
// again at the first native insert, without blocking later claim returns.
const admission = new AsyncLocalStorage()
const admissionGuards = new WeakMap()

function checkAdmission(mode, name, args) {
  if (mode !== 'emit' || name !== 'session/event') return
  const current = admission.getStore()
  if (!current?.signal) return
  const [session, event] = args
  if (current.sessionId !== session.id || event.type !== 'agent/inbox/spliced' ||
      !event.data.inserted.some(message => message.source?.rpcId === current.requestId)) return
  current.signal.throwIfAborted()
  current.signal = undefined
}

// Native calls can outlive the plugin fiber. Share one listener on the
// owning Host until those calls settle, even after our caller timed out.
async function admitNative(ctx, current, run) {
  const host = ctx[Symbol.for('cordis.root')] ?? ctx
  let guard = admissionGuards.get(host)
  if (!guard) {
    guard = { pending: 0, off: host.on('internal/dispatch', checkAdmission, { global: true }) }
    admissionGuards.set(host, guard)
  }
  guard.pending++
  try {
    return await admission.run(current, run)
  } finally {
    if (--guard.pending === 0) {
      admissionGuards.delete(host)
      guard.off()
    }
  }
}

/** Native acceptance and durable acknowledgement are separate operations. */
export async function deliver(ctx, {
  sessionId, requestId, aliasRequestIds, text, recover, allowSeeded = false, sourceKinds = ['user'], admit,
  timeoutMs = NATIVE_DELIVERY_TIMEOUT_MS,
}) {
  if (!nonEmptySessionId(sessionId)) {
    throw new BotError('unknown-delivery', 'The original Bot session has no verified delivery acknowledgement.')
  }
  // A client disconnect cannot cancel a reserved delivery. Bound the native
  // waiting stages together, leaving a timed-out request for receipt recovery.
  const controller = new AbortController()
  const { signal } = controller
  const timeout = timeoutMs === null ? undefined : setTimeout(() => controller.abort(
    new DOMException('The native Bot delivery was not confirmed before the deadline.', 'TimeoutError'),
  ), timeoutMs)
  const evidence = { allowSeeded, sourceKinds, aliasRequestIds }
  try {
    if (!recover) {
      try {
        const submit = () => {
          if (admit) return admit(signal)
          return serviceOf(ctx, 'sessionController').prompt({
            sessionId, requestId, mode: 'queue', content: [{ type: 'text', text }],
          }, signal)
        }
        if (timeoutMs === null) await submit()
        else await waitForSignal(signal, () => admitNative(ctx, { sessionId, requestId, signal }, submit))
      } catch (cause) {
        // Native admission can throw after accepting the prompt.
        if (await findAdmission(ctx, sessionId, requestId, text, signal, evidence)) return
        throw cause
      }
    }
    if (await findAdmission(ctx, sessionId, requestId, text, signal, evidence)) return
  } catch (cause) {
    throw new BotError('unknown-delivery', 'The original Bot session has no verified delivery acknowledgement.', { cause })
  } finally {
    clearTimeout(timeout)
  }
  throw new BotError('unknown-delivery', 'The original Bot session has no verified delivery acknowledgement.')
}
