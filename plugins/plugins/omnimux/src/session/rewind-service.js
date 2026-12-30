/**
 * Session rewind orchestration service for Hub (`omnimux`).
 *
 * Previews and executes rewinding a conversation back to immediately before a
 * chosen durable user message:
 * - Turn 2+ (or any message with a valid `message-before` cut) calls
 *   `sessionController.forkSession(sessionId, ...)` with `origin: 'rewind'`.
 * - Turn 1's first user message has no valid `message-before` cut in DSH, so
 *   it starts a fresh blank session preserving workspace and Agent preset.
 * - Artifacts are restored ONLY after the child session has been created, and
 *   each provider runs independently so partial failures are reported explicitly.
 * - Earlier checkpoints (`seq < targetSeq`) are inherited onto the child session
 *   for chained rewinds, and the source session is archived with `stopActivity`.
 */

export class RewindServiceError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} status
   */
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'RewindServiceError'
    this.code = code
    this.status = status
  }
}

function isContextSnapshot(event) {
  return event?.type === 'user/message' && event?.data?.source?.form === 'snapshot'
}

/**
 * Mirrors DSH `boundaryBeforeMessage` check to decide whether a durable user
 * message admits a `message-before` fork cut.
 */
function canForkBeforeMessage(stored, messageEvent) {
  const before = stored.slice(0, messageEvent.seq)
  const turnStart = before.findLast((event) => event?.type === 'turn/start')
  if (!turnStart) return false
  if (before.some((event) => event?.seq > turnStart.seq && event?.type === 'turn/end')) return false
  const stepStart = before.findLast((event) => event?.seq > turnStart.seq && event?.type === 'step/start')
  if (!stepStart) return false
  const sameStep = before.filter((event) => event?.seq > stepStart.seq && !isContextSnapshot(event))
  if (sameStep.some((event) => event?.type === 'user/message')) return true
  const previousStepEnd = before.findLast((event) => (
    event?.seq > turnStart.seq && event?.seq < stepStart.seq && event?.type === 'step/end'
  ))
  if (previousStepEnd) return true
  return before.some((event) => event?.seq < turnStart.seq && event?.type === 'turn/end')
}

function isFirstTurnFirstUserMessage(stored, messageEvent) {
  const before = stored.slice(0, messageEvent.seq)
  const hasPriorTurnEnd = before.some((event) => event?.type === 'turn/end')
  const hasPriorUserMessage = before.some((event) => (
    event?.type === 'user/message'
    && !isContextSnapshot(event)
    && event?.data?.source?.kind === 'user'
  ))
  return !hasPriorTurnEnd && !hasPriorUserMessage
}

function extractMessageContent(messageEvent) {
  const blocks = Array.isArray(messageEvent?.data?.content) ? messageEvent.data.content : []
  const texts = []
  let attachmentCount = 0
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text)
    } else if (block?.type === 'image' || block?.type === 'file') {
      attachmentCount += 1
    }
  }
  return {
    returnedText: texts.join(''),
    attachmentCount,
  }
}

function countDiscardedMessages(stored, targetSeq) {
  let count = 0
  for (const event of stored) {
    if (!event || event.seq < targetSeq) continue
    if (event.type === 'user/message' && !isContextSnapshot(event)) count += 1
    else if (event.type === 'assistant/message') count += 1
  }
  return count
}

function isAgentRunning(agents, sessionId) {
  const agent = agents?.get?.(sessionId)
  if (!agent) return false
  if (agent.status === 'running') return true
  if (typeof agent.getStatus === 'function') return agent.getStatus() === 'running'
  return false
}

function normalizeId(value, field) {
  if (typeof value !== 'string') throw new RewindServiceError('invalid-request', `${field} is required`, 400)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 256) {
    throw new RewindServiceError('invalid-request', `${field} is invalid`, 400)
  }
  return trimmed
}

/**
 * Create the Hub session rewind service.
 * @param {{
 *   checkpoints: ReturnType<typeof import('./rewind-checkpoints.js').createRewindCheckpointRegistry>,
 *   getSessionController?: () => any,
 *   getSessionQuery?: () => any,
 *   getWorkspaceRegistry?: () => any,
 *   getAgents?: () => any,
 *   logger?: { warn?: Function, debug?: Function },
 * }} deps
 */
export function createSessionRewindService(deps) {
  const checkpoints = deps?.checkpoints

  async function inspectTargetMessage(sessionId, messageId) {
    const sessionQuery = deps.getSessionQuery?.()
    if (!sessionQuery || typeof sessionQuery.observeSession !== 'function') {
      throw new RewindServiceError('rewind-unavailable', 'session query service is unavailable', 503)
    }

    let observation
    try {
      observation = await sessionQuery.observeSession(sessionId, { projectionMode: 'none' })
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RewindServiceError('session-not-found', 'session not found', 404)
      }
      throw new RewindServiceError('rewind-unavailable', 'failed to observe session', 503)
    }

    try {
      const header = observation?.header
      if (!header) {
        throw new RewindServiceError('session-not-found', 'session not found', 404)
      }
      if (header.origin === 'subagent' || header.origin === 'side') {
        throw new RewindServiceError(
          'rewind-unsupported-origin',
          'subagent and side sessions cannot be rewound',
          400,
        )
      }

      const persistedCount = typeof observation.persistedEventCount === 'number'
        ? observation.persistedEventCount
        : (typeof observation.cursor === 'number' ? observation.cursor + 1 : 0)
      const stored = await observation.data.readEvents(0, persistedCount)
      const targetEvent = Array.isArray(stored)
        ? stored.find((event) => event?.type === 'user/message' && event?.data?.id === messageId)
        : undefined
      if (!targetEvent) {
        throw new RewindServiceError('message-not-found', 'target user message not found', 404)
      }

      const forkAllowed = canForkBeforeMessage(stored, targetEvent)
      let mode = 'fork'
      if (!forkAllowed) {
        if (isFirstTurnFirstUserMessage(stored, targetEvent)) {
          mode = 'fresh-start'
        } else {
          throw new RewindServiceError(
            'rewind-cut-unavailable',
            'cannot rewind cleanly before this message',
            409,
          )
        }
      }

      const { returnedText, attachmentCount } = extractMessageContent(targetEvent)
      const discardedMessageCount = countDiscardedMessages(stored, targetEvent.seq)
      const isRunning = isAgentRunning(deps.getAgents?.(), sessionId)

      return {
        header,
        targetSeq: targetEvent.seq,
        mode,
        isRunning,
        returnedText,
        attachmentCount,
        discardedMessageCount,
      }
    } finally {
      observation?.[Symbol.dispose]?.()
    }
  }

  async function preview(input = {}) {
    const sessionId = normalizeId(input.sessionId, 'sessionId')
    const messageId = normalizeId(input.messageId, 'messageId')
    const inspected = await inspectTargetMessage(sessionId, messageId)
    const diff = await checkpoints.describeCheckpointDiff(sessionId, messageId, {
      cwd: inspected.header.cwd,
    })

    return {
      ok: true,
      sessionId,
      messageId,
      mode: inspected.mode,
      isRunning: inspected.isRunning,
      messagePreview: inspected.returnedText.slice(0, 240),
      attachmentCount: inspected.attachmentCount,
      discardedMessageCount: inspected.discardedMessageCount,
      hasCheckpoint: diff.hasCheckpoint,
      artifacts: diff.artifacts,
      changedArtifactCount: diff.changedCount,
    }
  }

  async function execute(input = {}) {
    const sessionId = normalizeId(input.sessionId, 'sessionId')
    const messageId = normalizeId(input.messageId, 'messageId')
    const restoreArtifacts = Boolean(input.restoreArtifacts)
    const artifactIds = Array.isArray(input.artifactIds)
      ? input.artifactIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim())
      : undefined

    const sessionController = deps.getSessionController?.()
    if (!sessionController) {
      throw new RewindServiceError('rewind-unavailable', 'session controller service is unavailable', 503)
    }

    const inspected = await inspectTargetMessage(sessionId, messageId)
    const workspaceRegistry = deps.getWorkspaceRegistry?.()
    let childSessionId = ''

    if (inspected.mode === 'fork') {
      if (typeof sessionController.forkSession !== 'function') {
        throw new RewindServiceError('rewind-unavailable', 'session fork service is unavailable', 503)
      }
      const created = await sessionController.forkSession(sessionId, () => ({
        cut: { kind: 'message-before', messageId },
        meta: { origin: 'rewind', parentSession: sessionId },
        beforePresetMount: (_agentCtx, agent) => {
          agent?.inbox?.clear?.()
        },
      }))
      childSessionId = created?.sessionId
    } else {
      if (typeof sessionController.create !== 'function') {
        throw new RewindServiceError('rewind-unavailable', 'session create service is unavailable', 503)
      }
      const workspace = workspaceRegistry?.list?.()?.find((ws) => (
        Array.isArray(ws?.sessionIds) && ws.sessionIds.includes(sessionId)
      ))
      const created = await sessionController.create({
        ...(workspace?.id
          ? { workspaceId: workspace.id }
          : (inspected.header.cwd ? { cwd: inspected.header.cwd } : {})),
        ...(inspected.header.agentPreset ? { agentPreset: inspected.header.agentPreset } : {}),
      })
      childSessionId = created?.sessionId
    }

    if (typeof childSessionId !== 'string' || !childSessionId) {
      throw new RewindServiceError('rewind-failed', 'failed to create rewound session', 500)
    }

    let restoredArtifacts = []
    let failedArtifacts = []
    let inheritedWorkspaceId = null

    if (restoreArtifacts) {
      const outcome = await checkpoints.restoreCheckpoint(sessionId, messageId, {
        artifactIds,
        cwd: inspected.header.cwd,
        childSessionId,
      })
      restoredArtifacts = outcome.restored
      failedArtifacts = outcome.failed
      const restoredCanvas = restoredArtifacts.find((item) => item?.kind === 'workflow-canvas' && item?.id)
      if (restoredCanvas) {
        inheritedWorkspaceId = restoredCanvas.id
      }
    }

    try {
      await checkpoints.inheritCheckpoints(sessionId, childSessionId, inspected.targetSeq)
    } catch (error) {
      deps.logger?.warn?.('omnimux: rewind checkpoint inherit failed', {
        sessionId,
        childSessionId,
        message: error instanceof Error ? error.message : String(error),
      })
    }

    let sourceArchived = false
    if (typeof workspaceRegistry?.archiveSession === 'function') {
      try {
        await workspaceRegistry.archiveSession(sessionId, { stopActivity: true })
        sourceArchived = true
      } catch (error) {
        deps.logger?.warn?.('omnimux: rewind source archive failed', {
          sessionId,
          childSessionId,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }

    return {
      ok: true,
      childSessionId,
      mode: inspected.mode,
      sourceArchived,
      returnedText: inspected.returnedText,
      attachmentCount: inspected.attachmentCount,
      restoredArtifacts,
      failedArtifacts,
      ...(inheritedWorkspaceId ? { inheritedWorkspaceId } : {}),
    }
  }

  return Object.freeze({
    preview,
    execute,
  })
}
