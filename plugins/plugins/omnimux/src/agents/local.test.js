import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { agentTextCommand, createAgentModelResolver, isSafeAgentModel, probeAgentBin, probeLocalAgent, resolveBinPath, resolveVerifiedAgentCliCommand, runAgentText, scanLocalAgent, scanLocalAgents } from './local.js'

describe('resolveBinPath with a minimal GUI PATH', () => {
  it('finds nvm and kimi user-bin installs outside process PATH', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-gui-path-'))
    const nvmBin = path.join(dir, '.nvm', 'versions', 'node', 'v25.8.0', 'bin')
    const kimiBin = path.join(dir, '.kimi-code', 'bin')
    try {
      fs.mkdirSync(nvmBin, { recursive: true })
      fs.mkdirSync(kimiBin, { recursive: true })
      fs.writeFileSync(path.join(nvmBin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      fs.writeFileSync(path.join(kimiBin, 'kimi'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      const env = { PATH: '/usr/bin:/bin', HOME: dir }
      assert.equal(resolveBinPath('codex', { env, platform: 'darwin' }), fs.realpathSync(path.join(nvmBin, 'codex')))
      assert.equal(resolveBinPath('kimi', { env, platform: 'darwin' }), fs.realpathSync(path.join(kimiBin, 'kimi')))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('scanLocalAgents', () => {
  it('marks only the binaries that answer --version as installed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-agent-scan-'))
    try {
      const claudeBinDir = path.join(dir, '.local', 'bin')
      const claudePath = path.join(claudeBinDir, 'claude')
      fs.mkdirSync(claudeBinDir, { recursive: true })
      fs.writeFileSync(claudePath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      let claudeProbePath = ''
      const discoveries = []
      const rows = await scanLocalAgents(async (bin, args) => {
        assert.deepEqual(args, ['--version'])
        if (path.basename(bin) === 'claude') {
          claudeProbePath = bin
          return { stdout: 'claude 2.1.0\n', stderr: '' }
        }
        throw new Error('spawn not found')
      }, {
        resolveModels: { resolve: async (id) => {
          discoveries.push(id)
          return [{ id: 'claude-from-cli' }]
        } },
        env: { HOME: dir, PATH: '' },
        platform: 'darwin',
      })
      const claude = rows.find((row) => row.id === 'claude')
      assert.equal(claudeProbePath, fs.realpathSync(claudePath), 'claude must be probed through its resolved path')
      assert.equal(claude.installed, true)
      assert.equal(claude.version, 'claude 2.1.0')
      assert.deepEqual(claude.models, ['claude-from-cli'])
      assert.equal(claude.modelsSource, 'live')
      assert.deepEqual(discoveries, ['claude'])
      assert.deepEqual(rows.filter((row) => row.id !== 'claude').map((row) => row.id).sort(), ['antigravity', 'codex', 'cursor', 'grok', 'kimi', 'qwen'])
      for (const row of rows.filter((row) => row.id !== 'claude')) {
        assert.equal(row.installed, false)
        assert.deepEqual(row.models, [])
        assert.equal(row.modelsSource, 'unavailable')
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('never guesses: a failed probe is simply not installed', async () => {
    const probe = await probeAgentBin('definitely-missing', async () => { throw new Error('nope') })
    assert.deepEqual(probe, { installed: false, version: '' })
  })

  it('rechecks ACP account-backed catalogs on an ordinary settings scan after external logout', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-cli-account-scan-'))
    try {
      const vendors = [['agy', 'antigravity', '1.5.25'], ['grok', 'grok', 'grok 1.0.104']]
      const versions = new Map(vendors.map(([bin, , version]) => [bin, version]))
      for (const [bin] of vendors) fs.writeFileSync(path.join(home, bin), '', { mode: 0o700 })
      let signedIn = true
      const probed = []
      const resolveModels = createAgentModelResolver({ now: () => 0, probe: async (id) => {
        probed.push(id)
        return signedIn ? { models: [{ id: id + '-model' }], authState: 'signed-in' }
          : { models: [], authState: 'signed-out' }
      } })
      const run = async (bin) => {
        const version = versions.get(path.basename(bin))
        if (!version) throw new Error('not a fixture executable')
        return { stdout: version }
      }
      const scan = (options = {}) => scanLocalAgents(run, { env: { HOME: home, PATH: home }, resolveModels, ...options })
      const installed = (rows) => rows.filter(({ installed }) => installed)
      const before = installed(await scan())
      assert.deepEqual(before.map(({ id, cliAuthState, models }) => [id, cliAuthState, models]), [
        ['antigravity', 'signed-in', ['antigravity-model']], ['grok', 'signed-in', ['grok-model']],
      ])
      signedIn = false
      const after = installed(await scan())
      assert.deepEqual(after.map(({ id, cliAuthState, models }) => [id, cliAuthState, models]), [
        ['antigravity', 'signed-out', []], ['grok', 'signed-out', []],
      ])
      assert.deepEqual(installed(await scan({ refresh: true, includeModels: false })).map(({ version }) => version), ['1.5.25', 'grok 1.0.104'])
      assert.deepEqual(probed.sort(), ['antigravity', 'antigravity', 'grok', 'grok'])
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('agentTextCommand', () => {
  it('returns one declarative command per CLI, with -- ending option parsing', () => {
    assert.deepEqual(agentTextCommand('claude', 'hi'), { bin: 'claude', args: ['-p', '--output-format', 'text', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('claude', 'hi', 'claude-3-7-sonnet'), { bin: 'claude', args: ['-p', '--output-format', 'text', '--model', 'claude-3-7-sonnet', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('codex', 'hi'), { bin: 'codex', args: ['exec', '--skip-git-repo-check', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('codex', 'hi', 'gpt-6-astra'), { bin: 'codex', args: ['exec', '--skip-git-repo-check', '-m', 'gpt-6-astra', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('kimi', 'hi'), { bin: 'kimi', args: ['-p', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('kimi', 'hi', 'kimi-code/k3'), { bin: 'kimi', args: ['-p', '-m', 'kimi-code/k3', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('qwen', 'hi'), { bin: 'qwen', args: ['-p', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('qwen', 'hi', 'qwen-max'), { bin: 'qwen', args: ['-p', '-m', 'qwen-max', '--', 'hi'] })
    assert.equal(agentTextCommand('nope', 'hi'), null)
  })

  it('a prompt starting with a dash stays data, never a flag', () => {
    for (const id of ['claude', 'codex', 'kimi', 'qwen']) {
      const command = agentTextCommand(id, '-v follow up')
      const separator = command.args.indexOf('--')
      assert.ok(separator >= 0, `${id} must separate options from the prompt`)
      assert.equal(command.args[separator + 1], '-v follow up')
    }
  })

  it('safely validates model parameter and ignores injection risks or invalid names', () => {
    // Leading dashes (flags/injections)
    assert.deepEqual(agentTextCommand('codex', 'hi', '-m'), { bin: 'codex', args: ['exec', '--skip-git-repo-check', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('claude', 'hi', '--version'), { bin: 'claude', args: ['-p', '--output-format', 'text', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('kimi', 'hi', '-bad-flag'), { bin: 'kimi', args: ['-p', '--', 'hi'] })

    // Non-string or whitespace or special characters
    assert.deepEqual(agentTextCommand('qwen', 'hi', ''), { bin: 'qwen', args: ['-p', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('qwen', 'hi', '   '), { bin: 'qwen', args: ['-p', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('qwen', 'hi', 'model; rm -rf'), { bin: 'qwen', args: ['-p', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('codex', 'hi', 'model with spaces'), { bin: 'codex', args: ['exec', '--skip-git-repo-check', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('claude', 'hi', null), { bin: 'claude', args: ['-p', '--output-format', 'text', '--', 'hi'] })
    assert.deepEqual(agentTextCommand('claude', 'hi', undefined), { bin: 'claude', args: ['-p', '--output-format', 'text', '--', 'hi'] })

    // Helper function validation
    assert.equal(isSafeAgentModel('gpt-4o'), true)
    assert.equal(isSafeAgentModel('claude-3-7-sonnet'), true)
    assert.equal(isSafeAgentModel('moonshot/v1:latest'), true)
    assert.equal(isSafeAgentModel('-v'), false)
    assert.equal(isSafeAgentModel('--flag'), false)
    assert.equal(isSafeAgentModel(''), false)
    assert.equal(isSafeAgentModel('   '), false)
    assert.equal(isSafeAgentModel(null), false)
  })
})

describe('runAgentText', () => {
  it('runs Codex text outside the Host profile with closed stdin', async () => {
    let cwd
    let args
    let stdinClosed = false
    const run = (_file, commandArgs, launch) => {
      args = commandArgs
      cwd = launch.cwd
      return Object.assign(Promise.resolve({ stdout: 'fixture reply' }), {
        child: { stdin: { end() { stdinClosed = true } } },
      })
    }
    const output = await runAgentText({ id: 'codex', prompt: 'fixture', run })
    assert.equal(output, 'fixture reply')
    assert.equal(stdinClosed, true)
    assert.deepEqual(args, ['exec', '--skip-git-repo-check', '--', 'fixture'])
    assert.ok(cwd && path.basename(cwd).startsWith('omnimux-codex-text-'))
    assert.equal(fs.existsSync(cwd), false)
  })

  it('executes the same CLI found by discovery outside the GUI PATH', async () => {
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "omnimux cli's path-"))
    const guiPath = path.join(fixture, 'gui-bin')
    try {
      for (const location of ['.local/bin', '.nvm/versions/node/v25.8.0/bin']) {
        const home = path.join(fixture, location.startsWith('.nvm') ? 'nvm' : 'local')
        const dir = path.join(home, location)
        fs.mkdirSync(dir, { recursive: true })
        const file = path.join(dir, 'codex')
        fs.writeFileSync(file, '', { mode: 0o700 })
        const expected = fs.realpathSync(file)
        const env = { ...process.env, HOME: home, PATH: guiPath }
        const run = async (bin, args, opts) => {
          if (path.basename(bin) !== 'codex') throw new Error('not a fixture CLI')
          assert.equal(bin, expected)
          assert.equal(opts.env.PATH.split(path.delimiter)[0], path.dirname(expected))
          return { stdout: args[0] === '--version' ? 'codex fixture version' : 'fixture reply' }
        }
        const checked = await probeAgentBin('codex', run, { env })
        assert.deepEqual(checked, { installed: true, version: 'codex fixture version' })
        const agents = await scanLocalAgents(run, {
          env,
          resolveModels: { async resolve(id, { command }) {
            assert.equal(id, 'codex')
            assert.equal(command.bin, expected)
            assert.equal(command.env.PATH.split(path.delimiter)[0], path.dirname(expected))
            return [{ id: 'fixture-model' }]
          } },
        })
        const codex = agents.find(({ id }) => id === 'codex')
        assert.equal(codex.version, 'codex fixture version')
        assert.deepEqual(codex.models, ['fixture-model'])
        const output = await runAgentText({ id: 'codex', prompt: 'fixture', env, run })
        assert.equal(output, 'fixture reply', location)
      }
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true })
    }
  })
  it('returns the trimmed stdout', async () => {
    const text = await runAgentText({
      id: 'claude',
      prompt: 'hi',
      run: async () => ({ stdout: '  hello there \n', stderr: '' }),
    })
    assert.equal(text, 'hello there')
  })

  it('rejects an unknown agent', async () => {
    await assert.rejects(
      () => runAgentText({ id: 'nope', prompt: 'hi', run: async () => ({ stdout: 'x' }) }),
      (error) => error.code === 'unknown-agent',
    )
  })

  it('rejects empty output instead of pretending a completion happened', async () => {
    await assert.rejects(
      () => runAgentText({ id: 'claude', prompt: 'hi', run: async () => ({ stdout: '  ' }) }),
      (error) => error.code === 'agent-empty',
    )
  })

  it('surfaces the CLI error text without falling back', async () => {
    await assert.rejects(
      () => runAgentText({
        id: 'claude',
        prompt: 'hi',
        run: async () => { throw Object.assign(new Error('boom'), { stderr: 'please login first' }) },
      }),
      (error) => error.code === 'agent-failed' && /please login first/.test(error.message),
    )
  })
})

it('shares concurrent verified launches and rechecks a replaced binary in the same location', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-cli-version-'))
  try {
    const file = path.join(home, 'grok')
    fs.writeFileSync(file, 'grok 1.0.104', { mode: 0o700 })
    const options = { home, platform: 'darwin', env: { HOME: home, PATH: home, GROK_HOME: path.join(home, 'one') } }
    let calls = 0
    const run = async (bin, args) => {
      assert.equal(bin, fs.realpathSync(file))
      assert.deepEqual(args, ['--version'])
      calls++
      return { stdout: await fs.promises.readFile(bin, 'utf8') }
    }
    const discover = (opts) => resolveVerifiedAgentCliCommand('grok', { ...opts, run })
    await Promise.all([
      probeLocalAgent('grok', run, options),
      discover(options),
      discover(options),
    ])
    assert.equal(calls, 1)
    assert.ok(await discover(options))
    assert.equal(calls, 1)
    assert.ok(await discover({ ...options, env: { ...options.env, GROK_HOME: path.join(home, 'two') } }))
    assert.equal(calls, 2)

    const modified = path.join(home, 'replacement')
    fs.writeFileSync(modified, 'fake 1.0.104', { mode: 0o700 })
    const originalMtime = fs.statSync(file).mtime
    fs.utimesSync(modified, originalMtime, originalMtime)
    fs.renameSync(modified, file)
    assert.deepEqual(await Promise.all([discover(options), discover(options)]), [null, null])
    assert.equal(calls, 3)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('refreshes the model catalog when a replacement reports the same version', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-cli-model-version-'))
  try {
    const file = path.join(home, 'grok')
    fs.writeFileSync(file, '', { mode: 0o700 })
    const options = {
      platform: 'darwin', env: { HOME: home, PATH: home },
      run: async () => ({ stdout: 'grok 1.0.104' }),
    }
    let calls = 0
    const resolver = createAgentModelResolver({ probe: async () => [{ id: 'model-' + ++calls }] })
    assert.deepEqual(await resolver.resolve('grok', options), [{ id: 'model-1' }])
    assert.deepEqual(await resolver.resolve('grok', options), [{ id: 'model-1' }])

    const replacement = path.join(home, 'replacement')
    fs.writeFileSync(replacement, '', { mode: 0o700 })
    fs.renameSync(replacement, file)
    assert.deepEqual(await resolver.resolve('grok', options), [{ id: 'model-2' }])
    assert.equal(calls, 2)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

it('revalidates ACP account-backed catalog reads after five seconds and coalesces concurrent reads', async () => {
  const command = { bin: '/fixture/agy', env: { HOME: '/fixture', PATH: '/fixture' } }
  let now = 10
  let calls = 0
  const resume = Promise.withResolvers()
  const ready = { models: [{ id: 'fixture-model' }], authState: 'signed-in' }
  const expired = { models: [], authState: 'signed-out' }
  const resolver = createAgentModelResolver({ now: () => now, probe: async () => {
    if (++calls === 1) return ready
    await resume.promise
    return expired
  } })
  assert.deepEqual(await resolver.resolveDetails('antigravity', { command }), ready)
  now += 4_999
  assert.deepEqual(await resolver.resolveDetails('antigravity', { command }), ready)
  now += 1
  const account = resolver.resolveDetails('antigravity', { command })
  const models = resolver.resolve('antigravity', { command })
  resume.resolve()
  assert.deepEqual(await Promise.all([account, models]), [expired, []])
  assert.equal(calls, 2)
})

it('supports peekDetails, cached-only fast scans without spawning model probes, and coalesced single-agent scans', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-fast-scan-'))
  try {
    const codexBin = path.join(home, 'codex')
    const agyBin = path.join(home, 'agy')
    fs.writeFileSync(codexBin, '', { mode: 0o700 })
    fs.writeFileSync(agyBin, '', { mode: 0o700 })
    const options = { home, platform: 'darwin', env: { HOME: home, PATH: home } }
    const run = async (bin) => ({ stdout: bin.endsWith('codex') ? 'codex-cli 0.167.0' : '1.5.31' })
    let now = 1_000
    const probed = []
    const resolver = createAgentModelResolver({
      now: () => now,
      probe: async (id) => {
        probed.push(id)
        return id === 'codex'
          ? { models: [{ id: 'gpt-6.3-astra' }], authState: 'unknown' }
          : { models: [{ id: 'agy-pro' }], authState: 'signed-in' }
      },
    })

    // Cold fast scan returns pending for installed CLIs with zero model probes.
    const coldRows = await scanLocalAgents(run, { ...options, resolveModels: resolver, modelsMode: 'cached' })
    assert.deepEqual(probed, [])
    assert.equal(coldRows.find((r) => r.id === 'codex').modelsSource, 'pending')
    assert.equal(coldRows.find((r) => r.id === 'antigravity').modelsSource, 'pending')
    assert.equal(coldRows.find((r) => r.id === 'antigravity').cliAuthState, undefined)

    // Unknown single-agent scan returns null.
    assert.equal(await scanLocalAgent('nonexistent-cli', run, { ...options, resolveModels: resolver }), null)

    // Concurrent single-agent scans coalesce into one probe.
    const [codexA, codexB, agy] = await Promise.all([
      scanLocalAgent('codex', run, { ...options, resolveModels: resolver }),
      scanLocalAgent('codex', run, { ...options, resolveModels: resolver }),
      scanLocalAgent('antigravity', run, { ...options, resolveModels: resolver }),
    ])
    assert.deepEqual(probed.sort(), ['antigravity', 'codex'])
    assert.equal(codexA.modelsSource, 'live')
    assert.deepEqual(codexB.models, ['gpt-6.3-astra'])
    assert.equal(agy.cliAuthState, 'signed-in')

    // Warm fast scan serves ACP cache within 30s display TTL without re-probing (even past 5s account TTL).
    now += 15_000
    assert.equal(await resolver.peekDetails('antigravity', { command: { bin: fs.realpathSync(agyBin), env: options.env } }), null)
    const warmRows = await scanLocalAgents(run, { ...options, resolveModels: resolver, modelsMode: 'cached' })
    assert.equal(probed.length, 2)
    assert.equal(warmRows.find((r) => r.id === 'codex').modelsSource, 'live')
    assert.equal(warmRows.find((r) => r.id === 'antigravity').modelsSource, 'live')
    assert.equal(warmRows.find((r) => r.id === 'antigravity').cliAuthState, 'signed-in')

    // Explicit refresh in cached mode returns pending so selected cards re-probe without blocking the grid.
    const refreshRows = await scanLocalAgents(run, { ...options, resolveModels: resolver, modelsMode: 'cached', refresh: true })
    assert.equal(probed.length, 2)
    assert.equal(refreshRows.find((r) => r.id === 'codex').modelsSource, 'pending')

    // Past 30s ACP display TTL, cached mode falls back to pending while codex stays warm (5m TTL).
    now += 20_000
    const expiredAcpRows = await scanLocalAgents(run, { ...options, resolveModels: resolver, modelsMode: 'cached' })
    assert.equal(expiredAcpRows.find((r) => r.id === 'codex').modelsSource, 'live')
    assert.equal(expiredAcpRows.find((r) => r.id === 'antigravity').modelsSource, 'pending')

    // Empty-model results expire after PROBE_TIMEOUT_MS (5s) even when peekDetails passes a longer maxAgeMs,
    // and aborted signals never write poisoned entries into the resolver cache.
    const emptyAbort = new AbortController()
    let edgeCalls = 0
    const edgeResolver = createAgentModelResolver({
      now: () => now,
      probe: async (id, probeOpts) => {
        edgeCalls += 1
        if (probeOpts.signal?.aborted) return { models: [], authState: 'unknown' }
        return { models: [], authState: 'unknown' }
      },
    })
    const codexCommand = { bin: fs.realpathSync(codexBin), env: options.env }
    emptyAbort.abort()
    await edgeResolver.resolveDetails('codex', { command: codexCommand, signal: emptyAbort.signal })
    assert.equal(await edgeResolver.peekDetails('codex', { command: codexCommand, maxAgeMs: 300_000 }), null)
    await edgeResolver.resolveDetails('codex', { command: codexCommand })
    assert.deepEqual((await edgeResolver.peekDetails('codex', { command: codexCommand, maxAgeMs: 300_000 }))?.models, [])
    now += 5_001
    assert.equal(await edgeResolver.peekDetails('codex', { command: codexCommand, maxAgeMs: 300_000 }), null)
    assert.equal(edgeCalls, 2)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
