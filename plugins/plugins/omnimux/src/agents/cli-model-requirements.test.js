import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { probeAntigravityAuthMethods } from './antigravity-auth-probe.js'
import { evaluateCliModelRequirements } from './cli-model-requirements.js'
import { createAgentConnectionService } from './connection-service.js'

test('evaluateCliModelRequirements flags locked Codex and Claude models and picks highest minVersion', () => {
  const codex = evaluateCliModelRequirements('codex', 'codex-cli 0.168.0', ['gpt-5.6-luna'])
  assert.ok(codex)
  assert.equal(codex.agentId, 'codex')
  assert.equal(codex.currentVersion, '0.168.0')
  assert.equal(codex.requiredVersion, '0.177.3')
  assert.deepEqual(
    codex.lockedModels.map((m) => m.id),
    ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'],
  )

  const claude = evaluateCliModelRequirements('claude', '2.1.300 (Claude Code)', [])
  assert.ok(claude)
  assert.equal(claude.requiredVersion, '2.1.354')
  assert.deepEqual(
    claude.lockedModels.map((m) => m.id),
    ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2'],
  )
})

test('evaluateCliModelRequirements bypasses models already served live and fails safe on unknown version', () => {
  const liveBypass = evaluateCliModelRequirements('codex', '0.170.0', ['gpt-6.3-astra'])
  assert.equal(liveBypass, null)

  assert.equal(evaluateCliModelRequirements('codex', 'unknown-build', []), null)
  assert.equal(evaluateCliModelRequirements('codex', '0.177.3', []), null)
  assert.equal(evaluateCliModelRequirements('kimi', '0.1.0', []), null)
})

test('probeAntigravityAuthMethods checks presence asynchronously without leaking secret values', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'omx-agy-auth-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const adcDir = join(home, '.config', 'gcloud')
  mkdirSync(adcDir, { recursive: true })
  const secretSentinel = 'DO_NOT_LEAK_ADC_SECRET_VALUE'
  writeFileSync(join(adcDir, 'application_default_credentials.json'), JSON.stringify({ client_secret: secretSentinel }))

  const res = await probeAntigravityAuthMethods({
    authState: 'signed-in',
    version: 'agy 1.6.4',
    env: { GOOGLE_CLOUD_PROJECT: 'demo-proj', GEMINI_API_KEY: 'DO_NOT_LEAK_KEY' },
    home,
  })
  assert.equal(res.binaryName, 'agy')
  assert.equal(res.version, 'v1.6.4')
  assert.equal(res.activeMethod, 'google-account')
  assert.deepEqual(res.methods, [
    { id: 'google-account', detected: true },
    { id: 'gemini-enterprise', detected: true },
    { id: 'gemini-api-key', detected: true },
    { id: 'google-agent-platform', detected: true },
  ])
  assert.equal(JSON.stringify(res).includes(secretSentinel), false)
  assert.equal(JSON.stringify(res).includes('DO_NOT_LEAK_KEY'), false)
})

test('probeAntigravityAuthMethods handles missing ADC file and empty env cleanly', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'omx-agy-empty-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const res = await probeAntigravityAuthMethods({
    authState: 'signed-out',
    version: 'not-a-semver',
    env: {},
    home,
  })
  assert.equal(res.version, '')
  assert.equal(res.methods.every((m) => m.detected === false), true)
})

test('createAgentConnectionService attaches additive cliUpdatePrompt and authMethods without altering existing fields', async () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'omx-cs-home-'))
  try {
    const service = createAgentConnectionService({
      scan: async () => [
        { id: 'codex', name: 'Codex CLI', installed: true, version: 'codex-cli 0.168.0', models: ['gpt-5.6-luna'], modelsSource: 'live' },
        { id: 'claude', name: 'Claude Code', installed: true, version: '2.1.354 (Claude Code)', models: ['claude-opus-5-6'], modelsSource: 'live' },
        { id: 'antigravity', name: 'Antigravity CLI', installed: true, version: 'agy 1.6.4', models: ['gemini-neon'], modelsSource: 'live' },
      ],
      authProbe: async (id) => ({ state: id === 'antigravity' ? 'signed-in' : 'signed-out', method: 'acp' }),
      inspectCliCredential: () => ({ supported: true, importable: false, source: 'none', reason: 'missing' }),
      settings: { describe: () => [] },
      antigravityAuthProbeOptions: () => ({ env: {}, home: emptyHome }),
    })
    const { status, body } = await service.scanAgents({ refresh: false })
    service.dispose()
    assert.equal(status, 200)
    const codex = body.agents.find((a) => a.id === 'codex')
    const claude = body.agents.find((a) => a.id === 'claude')
    const agy = body.agents.find((a) => a.id === 'antigravity')
    assert.equal(codex.cliUpdatePrompt?.requiredVersion, '0.177.3')
    assert.equal(claude.cliUpdatePrompt, undefined)
    assert.equal(agy.authMethods?.binaryName, 'agy')
    assert.equal(agy.authMethods?.version, 'v1.6.4')
    assert.equal(agy.authMethods?.methods.find((m) => m.id === 'google-account')?.detected, true)
    assert.equal(agy.authMethods?.methods.find((m) => m.id === 'google-agent-platform')?.detected, false)
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})

test('probeAntigravityAuthMethods ignores directory path in GOOGLE_APPLICATION_CREDENTIALS', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-agy-dir-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const res = await probeAntigravityAuthMethods({
    authState: 'signed-out',
    version: 'agy 1.6.4',
    env: { GOOGLE_APPLICATION_CREDENTIALS: dir },
    home: dir,
  })
  assert.equal(res.methods.find((m) => m.id === 'google-agent-platform')?.detected, false)
})

test('createAgentConnectionService wires BYOK Google credential detection and suppresses cliUpdatePrompt while pending', async () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'omx-cs-byok-'))
  try {
    const service = createAgentConnectionService({
      scan: async () => [
        { id: 'codex', name: 'Codex CLI', installed: true, version: 'codex-cli 0.168.0', models: [], modelsSource: 'pending' },
        { id: 'antigravity', name: 'Antigravity CLI', installed: true, version: 'agy 1.6.4', models: ['gemini-neon'], modelsSource: 'live' },
      ],
      authProbe: async (id) => ({ state: id === 'antigravity' ? 'signed-in' : 'signed-out', method: 'acp' }),
      credentials: {
        describe: async (ref) => ({ configured: ref === 'OMNIMUX_MEDIA_KEY_GOOGLE', source: 'keychain', writable: true }),
      },
      inspectCliCredential: () => ({ supported: true, importable: false, source: 'none', reason: 'missing' }),
      settings: { describe: () => [] },
      antigravityAuthProbeOptions: () => ({ env: {}, home: emptyHome }),
    })
    const { status, body } = await service.scanAgents({ refresh: false, modelsMode: 'cached' })
    service.dispose()
    assert.equal(status, 200)
    const codex = body.agents.find((a) => a.id === 'codex')
    const agy = body.agents.find((a) => a.id === 'antigravity')
    assert.equal(codex.cliUpdatePrompt, undefined, 'pending cached models must not prematurely lock Codex models')
    assert.equal(agy.authMethods?.methods.find((m) => m.id === 'gemini-api-key')?.detected, true)
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})

test('createAgentConnectionService keeps row.models fallback when credentialStored && cliOwned && !routeConfigured', async () => {
  const emptyHome = mkdtempSync(join(tmpdir(), 'omx-cs-fallback-'))
  try {
    const service = createAgentConnectionService({
      scan: async () => [
        { id: 'codex', name: 'Codex CLI', installed: true, version: 'codex-cli 0.168.0', models: ['gpt-6.3-astra'], modelsSource: 'live' },
      ],
      authProbe: async () => ({ state: 'signed-in', method: 'cli' }),
      credentials: {
        readRecord: async () => ({ payload: { accountId: 'acct-1' } }),
        describe: async () => ({ configured: true, source: 'keychain', writable: true }),
      },
      inspectCliCredential: () => ({ supported: true, importable: false, source: 'none', reason: 'missing' }),
      settings: {
        describe: () => [{
          options: { id: 'omnimux' },
          value: { cliCatalogSources: { codex: 'cli' } },
          revision: 1,
        }],
      },
      antigravityAuthProbeOptions: () => ({ env: {}, home: emptyHome }),
    })
    const { status, body } = await service.scanAgents({ refresh: false, modelsMode: 'cached' })
    service.dispose()
    assert.equal(status, 200)
    const codex = body.agents.find((a) => a.id === 'codex')
    assert.equal(
      codex.cliUpdatePrompt?.lockedModels?.some((m) => m.id === 'gpt-6.3-astra'),
      false,
      'live-served model in row.models must bypass version lock when route is not configured',
    )
    assert.equal(codex.cliUpdatePrompt?.requiredVersion, '0.169.1')
  } finally {
    rmSync(emptyHome, { recursive: true, force: true })
  }
})
