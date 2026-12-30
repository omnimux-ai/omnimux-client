import { renderBotIdentity, resolveGroupPeerNames } from './prompt.js'
import { createBotSkillProvider } from './workspace-skills.js'

export function mountBotAgentScopes(ctx, ownerOf, _runTool, {
  isMain,
  useGlobalPrompts = false,
  extraFolders,
  botOf,
  getState,
  getTeamDir,
  getDataRoots,
  resolveWorkspacePath,
} = {}) {
  const registrations = new Map()
  const skillControls = new Map()

  function detach(agent) {
    const dispose = registrations.get(agent)
    if (!dispose) return
    registrations.delete(agent)
    skillControls.delete(agent.id)
    for (const release of dispose.reverse()) release()
  }

  function attach(agent) {
    const owner = ownerOf(agent?.id)
    if (!owner || owner.blocked || registrations.has(agent)) return
    const { bot } = owner
    const dispose = []
    registrations.set(agent, dispose)
    try {
      if (extraFolders && bot?.private !== true && agent.session) {
        const dirs = extraFolders.extraDirsOfSession?.(agent.id) ?? bot.extraDirs ?? []
        if (dirs.length > 0) {
          extraFolders.syncWritableRoots?.(agent.session, dirs)
        }
        dispose.push(() => extraFolders.clearWritableRoots?.(agent.session ?? agent.id))
      }
      const skillsSvc = typeof agent.ctx?.get === 'function' ? agent.ctx.get('skills') : agent.ctx?.skills
      if (typeof skillsSvc?.registerProvider === 'function') {
        const providerFactory = createBotSkillProvider(agent.id, {
          ownerOf,
          getState,
          getTeamDir,
          getDataRoots,
          resolveWorkspacePath,
          logger: ctx.logger,
        })
        const offSkillProvider = skillsSvc.registerProvider((control) => {
          skillControls.set(agent.id, {
            botId: bot.id,
            roomId: owner.room?.id,
            control,
          })
          return providerFactory(control)
        })
        dispose.push(() => {
          skillControls.delete(agent.id)
          offSkillProvider?.()
        })
      }
      // When global `ctx.systemPrompt` is unavailable (e.g. narrow unit fixtures),
      // attach the order-10300 identity section on the agent scope directly.
      const systemPromptSvc = typeof agent.ctx?.get === 'function' ? agent.ctx.get('systemPrompt') : agent.ctx?.systemPrompt
      if (!useGlobalPrompts && typeof systemPromptSvc?.section === 'function') {
        dispose.push(systemPromptSvc.section({
          name: 'omnimux-bot-identity',
          order: 10300,
          interpolate: false,
          text: ({ session }) => {
            if (session !== agent.session || ownerOf(agent.id)?.blocked) return ''
            return renderBotIdentity(owner, {
              isMain: Boolean(isMain?.(bot.id)),
              peerNames: resolveGroupPeerNames(owner, botOf),
            })
          },
        }))
      }
    } catch (cause) {
      detach(agent)
      throw cause
    }
  }

  function invalidateSkills({ botId, roomId } = {}) {
    for (const [agentId, entry] of skillControls.entries()) {
      const liveOwner = ownerOf(agentId)
      const currentBotId = liveOwner?.bot?.id ?? entry.botId
      const currentRoomId = liveOwner?.room?.id ?? entry.roomId
      if (botId && currentBotId !== botId) continue
      if (roomId && currentRoomId !== roomId) continue
      try {
        entry.control?.invalidate?.()
      } catch (cause) {
        ctx.logger?.warn?.('Could not invalidate Bot skill catalog.', cause)
      }
    }
  }

  function attachPublished(agent) {
    try {
      attach(agent)
    } catch (cause) {
      ctx.logger.warn('Could not install the Bot agent scope.', cause)
    }
  }
  const offCreated = ctx.on('agent/created', ({ agent }) => { attachPublished(agent) })
  const offDisposed = ctx.on('agent/disposed', ({ agent }) => { detach(agent) })
  for (const agent of ctx.agents.list()) attachPublished(agent)

  return {
    attach: attachPublished,
    invalidateSkills,
    close() {
      offCreated()
      offDisposed()
      for (const agent of registrations.keys()) detach(agent)
    },
  }
}
