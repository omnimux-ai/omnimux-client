import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { ToolsService } from '@deepseek-ai/dsh-tools'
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

test('Harness step admission exposes the 5 task tools only to the foreground owner', async t => {
  const root = new Context()
  const projectionFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await projectionFiber
  await promptFiber
  await toolsFiber
  // AgentLoop mints its Agent scopes from an owner with these exact injects.
  const agentLoopFiber = root.plugin({ name: 'fixture-agent-loop', inject: ['systemPrompt', 'tools'], apply() {} })
  await agentLoopFiber
  t.after(async () => {
    await agentLoopFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projectionFiber.dispose()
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
    const names = async (agent) => {
      const toolSet = await root.tools.resolve({
        agent, modelSelection: { provider: 'fixture', model: 'fixture' }, signal: new AbortController().signal,
      })
      try {
        return root.tools.schemas(agent, toolSet).map(schema => schema.name)
      } finally {
        toolSet.dispose()
      }
    }
    assert.deepEqual(await names(foreground), [
      'omnimux_bot_start_task',
      'omnimux_bot_task_send',
      'omnimux_bot_task_stop',
      'omnimux_bot_task_list',
      'omnimux_bot_task_read',
    ])
    for (const agent of [child, task, other]) assert.deepEqual(await names(agent), [])
    assert.equal(root.tools.schemas().length, 5)
    tasksRuntime.close()
    scopesRuntime.close()
    assert.deepEqual(root.tools.schemas().map(schema => schema.name), [])
    assert.deepEqual(await names(foreground), [])
  } finally {
    tasksRuntime.close()
    scopesRuntime.close()
    for (const scope of scopes.reverse()) await scope.dispose()
  }
})
