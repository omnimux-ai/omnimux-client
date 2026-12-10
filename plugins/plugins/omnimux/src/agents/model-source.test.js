import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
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

  it('falls back to the authenticated Codex account catalog when CLI returns bundled-identical or fails', async (t) => {
    const codexHome = await mkdtemp(join(tmpdir(), 'omnimux-codex-home-'))
    t.after(() => rm(codexHome, { recursive: true, force: true }))
    const encodePart = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
    const jwt = [
      encodePart({ alg: 'none', typ: 'JWT' }),
      encodePart({ exp: Math.floor(Date.now() / 1000) + 3600, 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-fixture-123' } }),
      'sig',
    ].join('.')
    await writeFile(join(codexHome, 'auth.json'), JSON.stringify({
      tokens: { access_token: jwt, refresh_token: 'refresh-fixture-123', account_id: 'acct-fixture-123' },
    }), 'utf8')

    const codexCmd = { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: codexHome } }
    const bundled = [{ slug: 'bundled-only', visibility: 'list' }]
    const requests = []
    const livePayload = {
      models: [
        { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
        { slug: 'gpt-6.2-sol', display_name: 'Duplicate', visibility: 'list' },
        { slug: 'gpt-6.2-hidden', visibility: 'hide' },
        { slug: '--unsafe', visibility: 'list' },
        { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2 Astra', visibility: 'list' },
      ],
    }
    const fetchImpl = async (url, init) => {
      requests.push({ url, init })
      return new Response(JSON.stringify(livePayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    // 1. CLI outputs identical bundled catalog -> fallback resolves live models using cliVersion
    const fromBundled = await probeAgentModelsDetailed('codex', {
      command: codexCmd,
      cliVersion: 'codex-cli 0.167.0',
      run: async () => ({ stdout: JSON.stringify({ models: bundled }) }),
      fetchImpl,
    })
    assert.deepEqual(fromBundled, [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
      { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
    ])
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, 'https://chatgpt.com/backend-api/codex/models?client_version=0.167.0')
    assert.equal(requests[0].init.redirect, 'error')
    assert.equal(requests[0].init.headers.Authorization, `Bearer ${jwt}`)
    assert.equal(requests[0].init.headers['ChatGPT-Account-Id'], 'acct-fixture-123')
    assert.equal(requests[0].init.headers['User-Agent'], 'codex_cli_rs/0.167.0')

    // 2. CLI throws and cliVersion is omitted -> resolves version via --version then queries endpoint
    const fromError = await probeAgentModelsDetailed('codex', {
      command: codexCmd,
      run: async (_bin, args) => {
        if (args[0] === '--version') return { stdout: 'codex-cli 0.175.0\n', stderr: '' }
        throw new Error('codex debug failed')
      },
      fetchImpl,
    })
    assert.deepEqual(fromError, [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
      { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
    ])
    assert.equal(requests.length, 2)
    assert.equal(requests[1].url, 'https://chatgpt.com/backend-api/codex/models?client_version=0.175.0')
  })

  it('fails closed on HTTP errors, redirects, oversize payloads, API-key mode, and missing grants without hitting network', async (t) => {
    const baseDir = await mkdtemp(join(tmpdir(), 'omnimux-codex-neg-'))
    t.after(() => rm(baseDir, { recursive: true, force: true }))
    const missingHome = join(baseDir, 'missing-home')
    const apiKeyHome = join(baseDir, 'apikey-home')
    const oauthHome = join(baseDir, 'oauth-home')
    await mkdir(apiKeyHome, { recursive: true })
    await mkdir(oauthHome, { recursive: true })
    await writeFile(join(apiKeyHome, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-fixture' }), 'utf8')
    await writeFile(join(oauthHome, 'auth.json'), JSON.stringify({
      tokens: { access_token: 'a.e30.s', refresh_token: 'r', account_id: 'acct-1' },
    }), 'utf8')

    let fetchCalls = 0
    const countingFetch = async () => {
      fetchCalls += 1
      return new Response('{}', { status: 200 })
    }
    const bundledRun = async () => ({ stdout: JSON.stringify({ models: [{ slug: 'x', visibility: 'list' }] }) })

    for (const home of [missingHome, apiKeyHome]) {
      const result = await probeAgentModelsDetailed('codex', {
        command: { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: home } },
        cliVersion: '0.167.0',
        run: bundledRun,
        fetchImpl: countingFetch,
      })
      assert.deepEqual(result, [])
    }
    assert.equal(fetchCalls, 0, 'missing or api-key auth must never invoke fetch')

    const oauthCmd = { bin: '/fixture/codex', env: { PATH: '/fixture', CODEX_HOME: oauthHome } }
    for (const badFetch of [
      async () => new Response('unauthorized', { status: 401 }),
      async () => new Response('malformed', { status: 200 }),
      async () => new Response('ok', { status: 200, headers: { 'content-length': String(16 * 1024 * 1024) } }),
      async () => { throw new TypeError('redirect blocked') },
    ]) {
      const result = await probeAgentModelsDetailed('codex', {
        command: oauthCmd,
        cliVersion: '0.167.0',
        run: bundledRun,
        fetchImpl: badFetch,
      })
      assert.deepEqual(result, [])
    }
  })
})
