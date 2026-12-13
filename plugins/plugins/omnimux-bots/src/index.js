import { isProductionReleaseChannel } from 'dsh-ui-kit/release-channel'
import { createBotRuntime } from './host/index.js'

export const name = 'omnimux-bots'
export const inject = [
  'storageDomain', 'workspaceRegistry', 'sessionController', 'sessions',
  'sessionQuery', 'agents', 'systemPrompt', 'tools', 'clientModules',
]

const DSH_VERSION = '0.3.0-alpha.1'
const DSH_COMMIT = '741a7ae1a55f760398cf93ae3fd9dbd97cb07e90'

export async function apply(ctx, config = {}) {
  if (isProductionReleaseChannel({ moduleUrl: import.meta.url, config })) {
    ctx.logger?.info?.('omnimux-bots: skipped runtime and route registration in production release channel')
    return { disabled: true, channel: 'production' }
  }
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
