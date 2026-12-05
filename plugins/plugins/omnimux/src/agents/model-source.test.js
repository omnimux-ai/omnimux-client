import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createAgentModelResolver, probeAgentModelsDetailed } from './local.js'

const command = { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: '/fixture/profile' } }

describe('CLI model discovery and cache', () => {
  it('reads only visible, safe, unique IDs from the actual Codex command', async () => {
    const resolved = await probeAgentModelsDetailed('codex', {
      command,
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
  })

  it('distinguishes native bundled fallback from a matching verified CLI cache', async () => {
    const models = [{ slug: 'same-visible-id', visibility: 'list' }]
    const run = async () => ({ stdout: JSON.stringify({ models }) })
    for (const { cache, expected } of [
      { cache: null, expected: [] },
      { cache: { models, fetched_at: '2000-01-01T00:00:00.000Z' }, expected: [] },
      { cache: { models, fetched_at: new Date().toISOString() }, expected: [{ id: 'same-visible-id' }] },
    ]) {
      assert.deepEqual(await probeAgentModelsDetailed('codex', { command, run, readCache: async () => cache }), expected)
    }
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
})
