import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import SessionProjection from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { expect, it } from 'vitest'
// @ts-expect-error The social plugin ships this bridge as JavaScript without declarations.
import { createMcpBridge } from '../../../plugins/plugins/omnimux-social/src/engine/mcp-bridge.js'
import { defineContentToolFixture, installToolExecution } from './upstream-family.ts'

it('reports only live social MCP tools from the native DSH tool registry', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(MemorySessionDataService)
    await ctx.plugin(SessionProjection)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await installToolExecution(ctx)

    const bridge = createMcpBridge({ getToolsService: () => ctx.tools })
    const register = (name: string) => ctx.tools.register(defineContentToolFixture({
      name,
      description: 'Registry status fixture',
      parameters: {},
      execute: async () => [],
    }))
    const empty = { liveToolsCount: 0, mountedToolsCount: 0, registeredTools: [] }
    register('ordinary_echo')
    register('mcp__omnimux-social-browser-other__fury_fixture')
    expect(bridge.getStatus()).toMatchObject(empty)

    const name = 'mcp__omnimux-social-browser__fury_fixture'
    const remove = register(name)
    expect(ctx.tools.get(name)?.name).toBe(name)
    expect(bridge.getStatus()).toMatchObject({
      liveToolsCount: 1,
      mountedToolsCount: 1,
      registeredTools: [name],
    })

    await remove()
    expect(bridge.getStatus()).toMatchObject(empty)
  } finally {
    await ctx.fiber.dispose()
  }
})
