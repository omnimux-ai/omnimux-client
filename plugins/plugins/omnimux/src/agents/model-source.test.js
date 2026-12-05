import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createAgentModelResolver, probeAgentModelsDetailed } from './local.js'

const command = { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: '/fixture/profile' } }

async function fixtureCommand(t, script) {
  const directory = await mkdtemp(join(tmpdir(), 'omnimux-model-source-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const bin = join(directory, 'cli.mjs')
  await writeFile(bin, '#!/usr/bin/env node\n' + script, { mode: 0o700 })
  return { bin, env: process.env }
}

describe('CLI model discovery and cache', () => {
  it('dispatches the Claude handshake to the actual CLI probe', async (t) => {
    const fixture = await fixtureCommand(t, `
      import { createInterface } from 'node:readline'
      const input = createInterface({ input: process.stdin })
      input.once('line', (line) => {
        const request = JSON.parse(line)
        if (request.type !== 'control_request' || request.request.subtype !== 'initialize') process.exit(1)
        console.log(JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: request.request_id,
            response: { models: [{ value: 'sonnet', resolvedModel: 'claude-dispatched-fixture' }] },
          },
        }))
      })
    `)
    assert.deepEqual(await probeAgentModelsDetailed('claude', { command: fixture }), [
      { id: 'claude-dispatched-fixture' },
    ])
  })

  it('dispatches the Kimi provider list to the actual CLI probe', async (t) => {
    const fixture = await fixtureCommand(t, `
      if (process.argv.slice(2).join(' ') !== 'provider list --json') process.exit(1)
      console.log(JSON.stringify({
        providers: { 'managed:kimi-code': { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' } } },
        models: {
          'kimi-code/fixture': { provider: 'managed:kimi-code', model: 'kimi-dispatched-fixture' },
          'kimi-code/another': { provider: 'managed:kimi-code', model: 'kimi-code/another' },
          'kimi-code/unsafe': { provider: 'managed:kimi-code', model: '--unsafe-option' },
          'custom/fixture': { provider: 'custom', model: 'different-provider' },
        },
      }))
    `)
    assert.deepEqual(await probeAgentModelsDetailed('kimi', { command: fixture }), [
      { id: 'kimi-dispatched-fixture' },
      { id: 'kimi-code/another' },
    ])
  })

  it('dispatches Qwen discovery to the authenticated ACP session model list', async (t) => {
    const fixture = await fixtureCommand(t, `
      import { createInterface } from 'node:readline'
      if (!process.argv.includes('--acp')) process.exit(1)
      const input = createInterface({ input: process.stdin })
      input.on('line', (line) => {
        const request = JSON.parse(line)
        const reply = (result) => console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
        if (request.method === 'initialize') reply({ protocolVersion: 1 })
        else if (request.method === 'session/new') reply({
          sessionId: 'synthetic-session',
          models: { availableModels: [
            { modelId: 'qwen-first(openai)', name: 'First choice' },
            { modelId: 'qwen-second(anthropic)' },
            { name: 'Missing model ID' },
          ] },
        })
        else process.exit(1)
      })
    `)
    assert.deepEqual(await probeAgentModelsDetailed('qwen', { command: fixture }), [
      { id: 'qwen-first(openai)', name: 'First choice' },
      { id: 'qwen-second(anthropic)', name: 'qwen-second(anthropic)' },
    ])
  })

  it('reads only visible, safe, unique IDs from the actual Codex command', async () => {
    let cacheReads = 0
    const resolved = await probeAgentModelsDetailed('codex', {
      command,
      readCache: async () => {
        cacheReads += 1
        return { models: [{ slug: 'stale-cache-only', visibility: 'list' }], fetched_at: new Date().toISOString() }
      },
      run: async (bin, args, options) => {
        assert.equal(bin, command.bin)
        if (args[2] === '--bundled') {
          return { stdout: JSON.stringify({ models: [{ slug: 'bundled-only', visibility: 'list' }] }) }
        }
        assert.deepEqual(args, ['debug', 'models'])
        assert.equal(options.env, command.env)
        const models = [
          { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
          { slug: 'gpt-6.2-sol', display_name: 'Duplicate', visibility: 'list' },
          { id: '  gpt-former-field  ', visibility: 'list' },
          { slug: 'unlisted-alias' },
          { slug: 'codex-auto-review', visibility: 'hide' },
          { slug: '--unsafe-option', visibility: 'list' },
          null,
        ]
        return { stdout: JSON.stringify({ models }) }
      },
    })
    assert.deepEqual(resolved, [{ id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' }, { id: 'gpt-former-field' }])
    assert.equal(cacheReads, 0)
  })

  it('leaves an identical bundled response unavailable despite a recent cache for an earlier account', async () => {
    const models = [{ slug: 'same-visible-id', visibility: 'list' }]
    const run = async () => ({ stdout: JSON.stringify({ models }) })
    let cacheReads = 0
    const result = await probeAgentModelsDetailed('codex', {
      command,
      run,
      readCache: async () => {
        cacheReads += 1
        return { models, identity: 'previous-account-fixture', fetched_at: new Date().toISOString() }
      },
    })
    assert.deepEqual(result, [])
    assert.equal(cacheReads, 0)
  })

  it('preserves a CLI response with the same IDs and different metadata from the bundle', async () => {
    const run = async (_bin, args) => ({ stdout: JSON.stringify({ models: [
      { slug: 'same-visible-id', visibility: 'list', display_name: args.includes('--bundled') ? 'Bundled' : 'CLI returned' },
    ] }) })
    const result = await probeAgentModelsDetailed('codex', { command, run, readCache: async () => null })
    assert.deepEqual(result, [{ id: 'same-visible-id', name: 'CLI returned' }])
  })

  it('reports an unavailable list when a command fails or returns unusable data', async () => {
    for (const stdout of ['malformed JSON', '{}', '{"models":[]}', '{"models":[{"id":"hidden","visibility":"hide"}]}']) {
      assert.deepEqual(await probeAgentModelsDetailed('codex', {
        command,
        run: async () => ({ stdout }),
      }), [])
    }
    assert.deepEqual(await probeAgentModelsDetailed('codex', {
      command,
      run: async () => { throw new Error('unsupported CLI version') },
      readCache: async () => ({
        models: [{ slug: 'cache-must-not-replace-failed-command', visibility: 'list' }],
        fetched_at: new Date().toISOString(),
      }),
    }), [])
  })

  it('shares an in-flight probe, expires, refreshes, and isolates a different CLI home', async () => {
    let count = 0
    let time = 1000
    const resolver = createAgentModelResolver({
      now: () => time,
      ttlMs: 60000,
      probe: async () => [{ id: `cli-model-${++count}` }],
    })
    const expected = [{ id: 'cli-model-1' }]
    const first = resolver.resolve('codex', { command })
    const concurrent = resolver.resolve('codex', { command })
    assert.deepEqual(await Promise.all([first, concurrent]), [expected, expected])
    time += 5000
    assert.deepEqual(await resolver.resolve('codex', { command }), expected)
    const second = { ...command, env: { ...command.env, CODEX_HOME: '/fixture/other' } }
    assert.deepEqual(await resolver.resolve('codex', { command: second }), [{ id: 'cli-model-2' }])
    time += 60000
    assert.deepEqual(await resolver.resolve('codex', { command }), [{ id: 'cli-model-3' }])
    assert.deepEqual(await resolver.resolve('codex', { command, refresh: true }), [{ id: 'cli-model-4' }])
  })

  it('keeps the refreshed account catalogue when an earlier probe finishes in either order', async () => {
    const oldModels = [{ id: 'old-account-model' }]
    const newModels = [{ id: 'new-account-model' }]
    for (const oldFinishesFirst of [true, false]) {
      const oldProbe = Promise.withResolvers()
      const newProbe = Promise.withResolvers()
      let probes = 0
      const resolver = createAgentModelResolver({
        probe: () => (probes++ === 0 ? oldProbe : newProbe).promise,
      })

      const earlier = resolver.resolve('codex', { command })
      const refresh = resolver.resolve('codex', { command, refresh: true })
      const joined = resolver.resolve('codex', { command })
      await Promise.resolve()
      assert.equal(probes, 2, 'explicit refresh starts its own discovery')

      if (oldFinishesFirst) {
        oldProbe.resolve(oldModels)
        await earlier
        const joinedAfterOld = resolver.resolve('codex', { command })
        newProbe.resolve(newModels)
        assert.deepEqual(await joinedAfterOld, newModels)
      } else {
        newProbe.resolve(newModels)
        await refresh
        oldProbe.resolve(oldModels)
        await earlier
      }

      assert.deepEqual(await Promise.all([refresh, joined, resolver.resolve('codex', { command })]), [
        newModels, newModels, newModels,
      ])
      assert.equal(probes, 2, 'ordinary discovery joins the latest refresh')
    }
  })
})
