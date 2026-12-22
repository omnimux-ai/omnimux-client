import { createBotRuntime } from './host/index.js'

export const name = 'omnimux-bots'
export const inject = [
  'storageDomain', 'workspaceRegistry', 'sessionController', 'sessions',
  'sessionQuery', 'agents', 'systemPrompt', 'tools', 'clientModules',
]

const DSH_VERSION = '0.3.0-rc.4'
const DSH_COMMIT = '22a53e17f6b4c38096bfa655da76c46f2f9887b3'

export async function apply(ctx) {
  const { release } = ctx.clientModules.graph()
  if (release?.version !== DSH_VERSION || (release.commit !== DSH_COMMIT && release.commit !== DSH_COMMIT.slice(0, 7))) {
    throw new Error(`OmniMux Bots requires DSH ${DSH_VERSION} (${DSH_COMMIT.slice(0, 7)}).`)
  }
  if (typeof ctx.tools.include !== 'function') {
    throw new Error('OmniMux Bots requires the DSH scoped tool registry.')
  }
  const runtime = await createBotRuntime(ctx)
  ctx.effect(() => () => runtime.close(), 'omnimux-bots: runtime')
  const withdraw = ctx.reflect.provide('omnimuxBots', {
    snapshot: runtime.snapshot,
    subscribe: runtime.subscribe,
    run: runtime.run,
    handleHttpRequest: runtime.handleHttpRequest,
    roomSessionForMemberSession: runtime.roomSessionForMemberSession,
  })
  ctx.effect(() => withdraw, 'omnimux-bots: domain service')
}
