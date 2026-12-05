import assert from 'node:assert/strict'
import test from 'node:test'
import { AVATAR_ACCESSORIES, AVATAR_EYES, AVATAR_OUTFITS, AVATAR_VARIANTS } from '../avatar.js'
import { mountBotTeamTools } from './tools.js'

function mountFixture() {
  const registered = []
  const calls = { create: [], update: [] }
  const main = { id: 'bot-main', name: 'Chief', sessionId: 's-main' }
  const ctx = {
    tools: { register: (def) => { registered.push(def); return () => {} } },
    agents: { get: () => undefined },
  }
  const roster = {
    isMain: id => id === main.id,
    resolveBotRef: () => main,
    createBot: async input => { calls.create.push(input); return { id: 'bot-new', name: input.name } },
    updateBot: async input => { calls.update.push(input); return { id: input.botId, name: 'Chief' } },
  }
  mountBotTeamTools(ctx, {
    getState: () => ({ bots: { [main.id]: main }, sections: [], rooms: {} }),
    ownerOf: id => (id === 'agent-main' ? { bot: main } : undefined),
    roster,
    runtimeConfig: {},
    extraFolders: {},
    getTeamDir: () => '/tmp/team',
    getDataRoots: () => [],
  })
  const byName = name => registered.find(def => def.name === name)
  const exec = { agent: { id: 'agent-main' } }
  return { byName, calls, exec }
}

test('omnimux_bot_create forwards a non-empty avatar code and omits it when absent or blank', async () => {
  const { byName, calls, exec } = mountFixture()
  const create = byName('omnimux_bot_create')
  const base = { name: 'Scout', role: '研究', instructions: 'Find sources.' }

  await create.execute({ ...base, avatar: 'g1:cat.halo.scarf.happy' }, exec)
  await create.execute(base, exec)
  await create.execute({ ...base, avatar: '   ' }, exec)

  assert.equal(calls.create[0].avatar, 'g1:cat.halo.scarf.happy')
  assert.equal(Object.hasOwn(calls.create[1], 'avatar'), false, 'omitted avatar lets the roster pick one')
  assert.equal(Object.hasOwn(calls.create[2], 'avatar'), false, 'blank avatar is treated as omitted')
})

test('omnimux_bot_update forwards a non-empty avatar code to the roster', async () => {
  const { byName, calls, exec } = mountFixture()
  const update = byName('omnimux_bot_update')

  await update.execute({ avatar: 'g1:horn.antenna.stripe.sparkle' }, exec)
  await update.execute({ role: '主编' }, exec)

  assert.equal(calls.update[0].avatar, 'g1:horn.antenna.stripe.sparkle')
  assert.equal(calls.update[0].botId, 'bot-main')
  assert.equal(Object.hasOwn(calls.update[1], 'avatar'), false)
})

test('the create tool advertises the avatar code format with every valid id', () => {
  const { byName } = mountFixture()
  const text = JSON.stringify(byName('omnimux_bot_create').parameters.properties.avatar)
  assert.match(text, /g1:/)
  for (const id of [...AVATAR_VARIANTS, ...AVATAR_ACCESSORIES, ...AVATAR_OUTFITS, ...AVATAR_EYES]) {
    assert.ok(text.includes(id), `missing ${id} in the avatar parameter description`)
  }
  assert.ok(byName('omnimux_bot_update').parameters.properties.avatar, 'update exposes the same parameter')
})
