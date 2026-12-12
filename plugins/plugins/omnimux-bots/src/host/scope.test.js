import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { mountBotAgentScopes } from './agent-scopes.js'

import { createBotTasksService } from './bot-tasks.js'

// Use the actual peers of this ToolsService instance, including its scope registry.
const require = createRequire(import.meta.url)
const toolsRequire = createRequire(require.resolve('@deepseek-ai/dsh-tools/package.json'))
const promptRequire = createRequire(toolsRequire.resolve('@deepseek-ai/dsh-system-prompt/package.json'))
const { Context } = toolsRequire('@deepseek-ai/cordis')
const { SystemPrompt } = toolsRequire('@deepseek-ai/dsh-system-prompt')
const { createScope } = toolsRequire('@deepseek-ai/dsh-scope')
const { SessionProjectionRegistry } = promptRequire('@deepseek-ai/dsh-session-projection')
const { default: PersistedSessionDataService } = require('@deepseek-ai/dsh-session-data-persisted')
const NativeToolRegistry = require('@deepseek-ai/dsh-tool-registry-native')

test('Harness step admission exposes the 5 task tools only to the foreground owner', async t => {
  const root = new Context()
  const dataFiber = root.plugin(PersistedSessionDataService)
  const projectionFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await dataFiber
  await projectionFiber
  await promptFiber
  await toolsFiber
  const nativeToolsFiber = root.plugin(NativeToolRegistry)
  await nativeToolsFiber
  // AgentLoop mints its Agent scopes from an owner with these exact injects.
  const agentLoopFiber = root.plugin({ name: 'fixture-agent-loop', inject: ['systemPrompt', 'tools'], apply() {} })
  await agentLoopFiber
  t.after(async () => {
    await agentLoopFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projectionFiber.dispose()
    await dataFiber.dispose()
  })

  const foreground = { id: 'foreground' }
  const child = { id: 'child' }
  const task = { id: 'task' }
  const other = { id: 'ordinary' }
  const owner = agentLoopFiber.ctx
  const scopes = [createScope(owner, foreground), createScope(owner, child, { parent: foreground }),
    createScope(owner, task), createScope(owner, other)]
  const agents = [foreground, child, task, other]
  for (let i = 0; i < agents.length; i++) agents[i].ctx = scopes[i].ctx

  const bot = { id: 'bot', name: 'Editorial', sessionId: foreground.id, tasks: [] }
  const owners = new Map([
    [foreground.id, { bot, foreground: true }],
    [task.id, { bot, task: { id: 't1', sessionId: task.id, title: 'Proofreading' } }],
  ])
  const scopesRuntime = mountBotAgentScopes({
    on: (event, listener) => root.on(event, listener), agents: { list: () => agents }, logger: { warn: (_message, cause) => { throw cause } },
  }, id => owners.get(id))
  const tasksRuntime = createBotTasksService({
    tools: root.tools,
    on: (event, listener) => root.on(event, listener),
    agents: { get: id => agents.find(a => a.id === id), list: () => agents },
    sessions: { get: () => undefined },
    sessionQuery: { observeSession: async () => { throw new Error('unused') } },
    sessionController: {},
    logger: { warn: (_message, cause) => { throw cause } },
  }, {
    dshHome: '',
    getState: () => ({ bots: { bot }, rooms: {} }),
    commitState: async () => {},
    ownerOf: id => owners.get(id),
    botOf: id => (id === bot.id ? bot : undefined),
    scheduler: { isReadOnly: () => false, findWorkBySession: () => undefined },
    approvals: { cancelApprovalsForSession: () => {} },
    handoffs: {},
    extraFolders: { approveFolder: async () => ({ allowed: true, added: [] }) },
    mintId: kind => `${kind}-1`,
  })
  try {
    const names = agent => ToolStep.capture(root.tools, agent).declarations.map(tool => tool.name)
    assert.deepEqual(names(foreground), [
      'omnimux_bot_start_task',
      'omnimux_bot_task_send',
      'omnimux_bot_task_stop',
      'omnimux_bot_task_list',
      'omnimux_bot_task_read',
    ])
    for (const agent of [child, task, other]) assert.deepEqual(names(agent), [])
    assert.deepEqual(root.tools.getAll(), [])
    const startName = 'omnimux_bot_start_task'
    assert.ok(root.tools.get(startName, foreground))
    for (const agent of [undefined, child, task, other]) {
      assert.equal(root.tools.get(startName, agent), undefined)
      const result = await root.tools.execute({
        agent,
        signal: new AbortController().signal,
        calls: [{ type: 'tool-call', id: 'denied-task', name: startName, arguments: '{}' }],
      })
      assert.equal(result.results[0].result.error.info.code, 'UNKNOWN_TOOL')
    }
    // Scope admission follows the live Bot owner, including revocation.
    const foregroundOwner = owners.get(foreground.id)
    const toolStep = ToolStep.capture(root.tools, foreground)
    owners.delete(foreground.id)
    assert.deepEqual(names(foreground), [])
    const staleCall = await root.tools.execute({
      agent: foreground,
      toolStep,
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: 'revoked-task', name: startName, arguments: '{}' }],
    })
    assert.equal(staleCall.results[0].result.error.info.code, 'UNKNOWN_TOOL')
    owners.set(foreground.id, foregroundOwner)
    assert.equal(names(foreground).length, 5)
    tasksRuntime.close()
    scopesRuntime.close()
    assert.deepEqual(root.tools.getAll(), [])
    assert.deepEqual(names(foreground), [])
  } finally {
    tasksRuntime.close()
    scopesRuntime.close()
    for (const scope of scopes.reverse()) await scope.dispose()
  }
})
