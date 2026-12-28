import { renderBotIdentity, resolveGroupPeerNames } from './prompt.js'

export function mountBotAgentScopes(ctx, ownerOf, _runTool, { isMain, useGlobalPrompts = false, extraFolders, botOf } = {}) {
  const registrations = new Map()

  function detach(agent) {
    const dispose = registrations.get(agent)
    if (!dispose) return
    registrations.delete(agent)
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
      // When global `ctx.systemPrompt` is unavailable (e.g. narrow unit fixtures),
      // attach the order-10300 identity section on the agent scope directly.
      if (!useGlobalPrompts && typeof agent.ctx?.systemPrompt?.section === 'function') {
        dispose.push(agent.ctx.systemPrompt.section({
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
    close() {
      offCreated()
      offDisposed()
      for (const agent of registrations.keys()) detach(agent)
    },
  }
}
