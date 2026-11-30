import { createBotRuntime } from './host/index.js'

export const name = 'omnimux-bots'
export const inject = [
  'storageDomain', 'workspaceRegistry', 'sessionController', 'sessions',
  'sessionQuery', 'agents', 'systemPrompt', 'tools',
]

export async function apply(ctx) {
  const runtime = await createBotRuntime(ctx)
  ctx.effect(() => () => runtime.close(), 'omnimux-bots: runtime')
  const withdraw = ctx.reflect.provide('omnimuxBots', {
    snapshot: runtime.snapshot,
    subscribe: runtime.subscribe,
    run: runtime.run,
  })
  ctx.effect(() => withdraw, 'omnimux-bots: domain service')
}
