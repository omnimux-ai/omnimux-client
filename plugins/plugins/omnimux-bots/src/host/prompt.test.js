import assert from 'node:assert/strict'
import test from 'node:test'
import { mountBotPrompts } from './prompt.js'

test('mountBotPrompts registers sections at 640, 642, 10300 with interpolate: false and deterministic non-volatile output', () => {
  const registered = []
  const ctx = {
    agents: { get: () => undefined },
    systemPrompt: {
      section(def) {
        registered.push(def)
        return () => {}
      },
    },
  }

  const bot = { id: 'b1', name: 'Chief', role: '主理人', instructions: 'Lead the editorial team.' }
  const owners = new Map([['fg-1', { bot, foreground: true }]])
  const handle = mountBotPrompts(ctx, {
    ownerOf: id => owners.get(id),
    isMain: id => id === 'b1',
    extraDirsOfSession: id => (id === 'fg-1' ? ['/shared/assets'] : []),
  })

  assert.equal(handle.globalRegistered, true)
  assert.deepEqual(
    registered.map(s => ({ name: s.name, order: s.order, interpolate: s.interpolate })),
    [
      { name: 'omnimux-bot-team-rules', order: 640, interpolate: false },
      { name: 'omnimux-bot-extra-folders', order: 642, interpolate: false },
      { name: 'omnimux-bot-identity', order: 10300, interpolate: false },
    ],
  )

  // Synthetic budget-probe / non-Bot context returns '' deterministically
  const probeContext = { agent: { id: 'budget-probe', session: { id: 'budget-probe' } } }
  for (const sec of registered) {
    assert.equal(sec.text(probeContext), '')
  }

  // Bot context renders expected content deterministically across multiple calls
  const botContext = { agent: { id: 'fg-1', session: { id: 'fg-1' } } }
  const firstRun = registered.map(s => s.text(botContext))
  const secondRun = registered.map(s => s.text(botContext))
  assert.deepEqual(firstRun, secondRun)
  assert.match(firstRun[0], /omnimux_bot_list/)
  assert.match(firstRun[0], /Promise a later update only when a tracked background task/)
  assert.match(firstRun[0], /Never send acknowledgement-only messages/)
  assert.match(firstRun[1], /\/shared\/assets/)
  assert.match(firstRun[2], /Chief/)
  assert.match(firstRun[2], /You are a Main Bot/)
  assert.match(firstRun[2], /AGENTS\.md/)
  assert.match(firstRun[2], /omnimux_bot_delete_section/)

  handle.close()
})
