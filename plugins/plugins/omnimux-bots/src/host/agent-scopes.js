import { defineTool } from '@deepseek-ai/dsh-tools'
import { BotError, hash } from './state.js'

export function mountBotAgentScopes(ctx, ownerOf, runTool) {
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
    const { bot, task, foreground } = owner
    const dispose = []
    registrations.set(agent, dispose)
    try {
      dispose.push(agent.ctx.systemPrompt.section({
        name: 'omnimux-bot-identity',
        order: 10,
        interpolate: false,
        text: ({ session }) => {
          if (session !== agent.session || ownerOf(agent.id)?.blocked) return ''
          const name = JSON.stringify(bot.name)
          if (foreground) {
            return `You are the OmniMux Bot named ${name}. This is your foreground conversation. Use omnimux_bot_start_task when the user asks you to delegate separate work. Task results remain in the task conversation.`
          }
          return `You are working for the OmniMux Bot named ${name} on the task named ${JSON.stringify(task.title)}. Keep your work and results in this task conversation.`
        },
      }))
      if (foreground) {
        const canStartTask = candidate => candidate === agent && ownerOf(agent.id)?.foreground === true
        dispose.push(agent.ctx.tools.register(defineTool({
          name: 'omnimux_bot_start_task',
          description: 'Start separate work for this Bot when the user asks to delegate it. The task opens its own session with the supplied brief.',
          parameters: {
            title: { type: 'string', required: true, description: 'Short task name.' },
            brief: { type: 'string', required: true, description: 'Instructions for the task agent.' },
          },
          output: {
            schema: {
              type: 'object',
              properties: {
                botId: { type: 'string', required: true },
                taskId: { type: 'string', required: true },
                sessionId: { type: 'string', required: true },
              },
              additionalProperties: false,
            },
            render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
          },
          async execute({ title, brief }, exec) {
            if (!canStartTask(exec.agent) || typeof exec.callId !== 'string') {
              throw new BotError('stale', 'The Bot foreground session is no longer current.')
            }
            return runTool({
              action: 'createTask', requestId: `tool:${hash(`${agent.id}\0${exec.callId}`)}`,
              botId: bot.id, title, brief,
            }, exec.signal, agent)
          },
        }), { when: ({ agent: candidate }) => canStartTask(candidate) }))
      }
    } catch (cause) {
      detach(agent)
      throw cause
    }
  }

  // Listener registrations live on the plugin. The scoped providers also live
  // on the Agent, and are explicitly released if this plugin unmounts first.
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
