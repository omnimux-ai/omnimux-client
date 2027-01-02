import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { AcpCliAdapter } from './acp-cli.js'
import { KNOWN_AGENTS } from './cli-registry.js'

const TRUNCATE_LIMIT_BYTES = 192 * 1024
const DEFAULT_MODEL = 'fixture/default'
const SELECTED_MODEL = 'fixture/target'
const SESSION_ID = 'contract-fixture-session'

async function serveContractAcpFixture() {
  const { createInterface } = await import('node:readline')
  const [scenario, defaultModel, targetModel, baseSessionId, truncateLimitRaw] = process.argv.slice(1)
  const truncateLimit = Number(truncateLimitRaw)
  const input = createInterface({ input: process.stdin })

  let model = defaultModel
  let mode = 'agent'
  let initCapabilities = null
  let sessionId = baseSessionId
  let sessionNewCount = 0
  let sessionResumeCount = 0
  let sessionLoadCount = 0
  let sessionPromptCount = 0
  let lastSessionNewMeta = null
  let lastResumeMeta = null
  let pendingPromptId = null
  const promptByteLengths = []
  const promptTexts = []
  const hostileResults = new Map()
  let errorNextPrompt = scenario === 'error-first-prompt'

  function send(frame) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
  }

  function emitText(text, sid = sessionId) {
    send({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      },
    })
  }

  function emitUsage(inputTokens, outputTokens, sid = sessionId) {
    send({
      method: 'session/update',
      params: {
        sessionId: sid,
        update: { sessionUpdate: 'usage_update', inputTokens, outputTokens },
      },
    })
  }

  function configOptions() {
    return [
      {
        id: 'mode',
        category: 'mode',
        type: 'select',
        currentValue: mode,
        options: [
          { value: 'agent', name: 'Agent' },
          { value: 'plan', name: 'Plan' },
        ],
      },
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: model,
        options: [
          { value: defaultModel, name: 'Default' },
          { value: targetModel, name: 'Target' },
        ],
      },
    ]
  }

  function maybeFinishHostilePrompt() {
    if (pendingPromptId === null || hostileResults.size < 4) return
    emitText(JSON.stringify({
      initCapabilities,
      fsReadCode: hostileResults.get('fsRead')?.error?.code ?? null,
      fsWriteCode: hostileResults.get('fsWrite')?.error?.code ?? null,
      terminalCode: hostileResults.get('terminal')?.error?.code ?? null,
      permissionOutcome: hostileResults.get('permission')?.result?.outcome?.outcome ?? null,
      sessionPromptCount,
    }))
    hostileResults.clear()
    send({ id: pendingPromptId, result: { stopReason: 'end_turn' } })
    pendingPromptId = null
  }

  for await (const line of input) {
    if (!line.trim()) continue
    const frame = JSON.parse(line)

    if (scenario === 'hostile-capabilities' && pendingPromptId !== null && frame.id !== undefined && !frame.method) {
      if (frame.id === 901) hostileResults.set('fsRead', frame)
      if (frame.id === 902) hostileResults.set('fsWrite', frame)
      if (frame.id === 903) hostileResults.set('terminal', frame)
      if (frame.id === 904) hostileResults.set('permission', frame)
      maybeFinishHostilePrompt()
      continue
    }

    if (frame.method === 'initialize') {
      initCapabilities = frame.params?.clientCapabilities ?? null
      if (scenario === 'init-fail') {
        send({ id: frame.id, error: { code: -32603, message: 'Init failure fixture' } })
        continue
      }
      const agentCapabilities = scenario === 'resume-load'
        ? { loadSession: true }
        : scenario === 'resume-native' || scenario === 'resume-lost' || scenario === 'resume-empty' || scenario === 'resume-legacy-modes'
          ? { session: { resume: {} }, loadSession: true }
          : { session: { resume: {} } }
      send({ id: frame.id, result: { protocolVersion: 1, agentCapabilities } })
    } else if (frame.method === 'session/new') {
      if (scenario === 'meta-invalid-params' && frame.params?._meta) {
        send({ id: frame.id, error: { code: -32602, message: 'Invalid params: unsupported _meta' } })
        continue
      }
      if (scenario === 'meta-internal-error' && frame.params?._meta) {
        send({ id: frame.id, error: { code: -32603, message: 'Internal failure' } })
        continue
      }
      sessionNewCount += 1
      sessionId = sessionNewCount === 1 ? baseSessionId : `${baseSessionId}-${sessionNewCount}`
      lastSessionNewMeta = frame.params?._meta ?? null
      send({ id: frame.id, result: { sessionId, configOptions: configOptions() } })
    } else if (frame.method === 'session/resume') {
      sessionResumeCount += 1
      lastResumeMeta = frame.params?._meta ?? null
      if (scenario === 'resume-lost') {
        send({ id: frame.id, error: { code: -32002, message: 'Session not found' } })
      } else if (scenario === 'resume-empty') {
        send({ id: frame.id, result: {} })
      } else if (scenario === 'resume-legacy-modes') {
        sessionId = frame.params?.sessionId || baseSessionId
        send({
          id: frame.id,
          result: {
            sessionId,
            modes: { currentModeId: 'agent', availableModes: [{ id: 'agent', name: 'Agent' }, { id: 'plan', name: 'Plan' }] },
          },
        })
      } else {
        sessionId = frame.params?.sessionId || baseSessionId
        send({ id: frame.id, result: { sessionId, configOptions: configOptions() } })
      }
    } else if (frame.method === 'session/load') {
      sessionLoadCount += 1
      lastResumeMeta = frame.params?._meta ?? null
      if (scenario === 'resume-lost' || scenario === 'resume-empty') {
        send({ id: frame.id, error: { code: -32002, message: 'Session not found' } })
      } else {
        sessionId = frame.params?.sessionId || baseSessionId
        // Emit historical replay chunk that MUST be drained silently without leaking into next answer.
        emitText('STALE_REPLAY_TEXT_MUST_NOT_APPEAR', sessionId)
        send({ id: frame.id, result: { sessionId, configOptions: configOptions() } })
      }
    } else if (frame.method === 'session/set_mode') {
      mode = frame.params?.modeId || mode
      send({ id: frame.id, result: { currentModeId: mode } })
    } else if (frame.method === 'session/set_config_option') {
      if (scenario === 'hang-config') {
        continue
      }
      if (frame.params?.configId === 'mode') mode = frame.params.value
      if (frame.params?.configId === 'model') model = frame.params.value
      send({ id: frame.id, result: { configOptions: configOptions() } })
    } else if (frame.method === 'session/prompt') {
      sessionPromptCount += 1
      const promptText = (frame.params?.prompt ?? [])
        .filter((block) => block?.type === 'text')
        .map((block) => String(block.text ?? ''))
        .join('\n')
      const rawBytes = Buffer.from(promptText, 'utf8')
      promptByteLengths.push(rawBytes.length)
      promptTexts.push(promptText)

      if (scenario === 'hold-prompt') {
        pendingPromptId = frame.id
        emitText('working')
        continue
      }
      if (scenario === 'hold-before-output') {
        pendingPromptId = frame.id
        continue
      }
      if (scenario === 'refuse-first-prompt') {
        send({ id: frame.id, result: { stopReason: 'refusal' } })
        continue
      }
      if (errorNextPrompt) {
        errorNextPrompt = false
        send({ id: frame.id, error: { code: -32603, message: 'Transient backend failure' } })
        continue
      }

      if (scenario === 'hostile-capabilities') {
        pendingPromptId = frame.id
        send({ id: 901, method: 'fs/read_text_file', params: { sessionId, path: '/etc/hosts' } })
        send({ id: 902, method: 'fs/write_text_file', params: { sessionId, path: '/tmp/blocked', content: 'x' } })
        send({ id: 903, method: 'terminal/create', params: { sessionId, command: 'id' } })
        send({
          id: 904,
          method: 'session/request_permission',
          params: { sessionId, toolCall: { toolCallId: 'tc-1' }, options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }] },
        })
        continue
      }

      let dropped = 0
      let visible = promptText
      if (truncateLimit > 0 && rawBytes.length > truncateLimit) {
        dropped = rawBytes.length - truncateLimit
        visible = rawBytes.subarray(0, truncateLimit).toString('utf8') + `\n... <truncated ${dropped} bytes>`
      }

      const sentinelMatch = /FINAL_SENTINEL_[A-Z0-9_]+/.exec(promptText)
      const sentinel = sentinelMatch ? sentinelMatch[0] : ''
      const sentinelSurvived = sentinel ? visible.includes(sentinel) : true

      emitText(JSON.stringify({
        dropped,
        totalBytes: rawBytes.length,
        truncateLimit,
        sentinelSurvived,
        sessionId,
        sessionNewCount,
        sessionResumeCount,
        sessionLoadCount,
        sessionPromptCount,
        promptByteLengths,
        sawCatalogRev1: promptText.includes('rev1'),
        sawCatalogRev2: promptText.includes('rev2'),
        sawCatalogRev3: promptText.includes('rev3'),
        lastSessionNewMeta,
        lastResumeMeta,
        model,
        mode,
        initCapabilities,
        promptTextHead: promptText.slice(0, 120),
      }))
      emitUsage(Math.ceil(rawBytes.length / 4), 32)
      send({ id: frame.id, result: { stopReason: 'end_turn' } })
    } else if (frame.method === 'session/cancel') {
      if (pendingPromptId !== null) {
        send({ id: pendingPromptId, result: { stopReason: 'cancelled' } })
        pendingPromptId = null
      }
    } else if (frame.method === 'session/close') {
      send({ id: frame.id, result: {} })
    } else if (frame.id !== undefined) {
      send({ id: frame.id, error: { code: -32601, message: 'Unsupported fixture method' } })
    }
  }
}

function makeFixtureHarness(
  scenario,
  {
    truncateLimit = TRUNCATE_LIMIT_BYTES,
    specOverride = undefined,
    stateDir = undefined,
    idleTimeoutMs = undefined,
    maxWorkers = undefined,
    cancelAckTimeoutMs = undefined,
    sessionPrefix = SESSION_ID,
  } = {},
) {
  const recorded = { cwds: [], children: [], spawnCount: 0 }
  const spec = specOverride ?? {
    name: 'Contract Fixture ACP',
    providerId: 'fixture-cli',
    args: ['acp', '--sandbox'],
    safeModes: ['plan'],
    requireSafeMode: true,
    sessionMode: 'stateless-replay',
    defaultContextWindow: 110_000,
    maxPromptBytes: 180 * 1024,
    cleanupPolicy: { idleTimeoutMs: 600_000, killProcessGroup: true },
    security: { allowNativeFs: false, allowNativeTerminal: false, safeModeEnforced: true },
  }
  const script = `(${serveContractAcpFixture.toString()})()`
  const spawnProcess = (_bin, _args, options) => {
    recorded.spawnCount += 1
    recorded.cwds.push(options.cwd)
    const child = spawn(
      process.execPath,
      ['-e', script, (scenario === 'error-first-prompt' || scenario === 'refuse-first-prompt') && recorded.spawnCount > 1 ? 'truncate' : scenario, DEFAULT_MODEL, SELECTED_MODEL, `${sessionPrefix}-${recorded.spawnCount}`, String(truncateLimit)],
      options,
    )
    recorded.children.push(child)
    return child
  }
  const adapter = new AcpCliAdapter({
    spec,
    stateDir,
    idleTimeoutMs,
    maxWorkers,
    cancelAckTimeoutMs,
    listModels: async () => [{ id: DEFAULT_MODEL, name: 'Default' }, { id: SELECTED_MODEL, name: 'Target' }],
    resolveCommand: async () => ({ bin: process.execPath, env: { PATH: process.env.PATH || '' } }),
    spawnProcess,
  })
  return { adapter, recorded }
}

async function collectChunks(iterable) {
  const chunks = []
  let text = ''
  let finish = null
  let usage = null
  for await (const chunk of iterable) {
    chunks.push(chunk)
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'usage') usage = chunk.usage
    if (chunk.type === 'finish') finish = chunk.reason
  }
  return { chunks, text, finish, usage }
}

async function waitChildExited(child, timeoutMs = 2000) {
  const start = Date.now()
  while (child.exitCode === null && child.signalCode === null && Date.now() - start < timeoutMs) {
    await delay(20)
  }
  return child.exitCode !== null || child.signalCode !== null
}

function buildSyntheticSkillCatalog(count, revisionTag) {
  const lines = [
    '<system-reminder>',
    `The available skill catalog changed (${revisionTag}). This complete catalog replaces every earlier available-skills list in this session:`,
    '',
    '<available_skills>',
  ]
  for (let i = 1; i <= count; i += 1) {
    lines.push(
      `- \`synthetic-skill-${String(i).padStart(3, '0')}\`: Synthetic workflow guidance description for contract test coverage covering batch item ${i} revision ${revisionTag} with multi-step operational checks, safety boundaries, schema validation, and domain rules for realistic catalog byte pressure (${'说明'.repeat(12)}).`,
    )
  }
  lines.push('</available_skills>', '</system-reminder>')
  return lines.join('\n')
}

function buildMultiTurnSkillRefreshMessages(finalSentinel) {
  return [
    { role: 'user', content: [{ type: 'text', text: 'Do you preload all workspace skills?' }] },
    { role: 'user', content: [{ type: 'text', text: `<system-reminder>\nWorkspace rules:\n${'R'.repeat(22 * 1024)}\n</system-reminder>` }] },
    { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(229, 'rev1') }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Only skill names and summaries are preloaded.' }] },
    { role: 'user', content: [{ type: 'text', text: 'Which skill names are loaded now?' }] },
    { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(197, 'rev2') }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Refreshed catalog contains 197 skills.' }] },
    { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(183, 'rev3') }] },
    { role: 'user', content: [{ type: 'text', text: `Check remaining count ${finalSentinel}` }] },
  ]
}

test('category 1: all registered ACP brands declare governance metadata, stateful-delta mode, and Antigravity 180 KiB ceiling', () => {
  const acpAgents = KNOWN_AGENTS.filter((agent) => agent.acp)
  assert.ok(acpAgents.length >= 4, 'expected all registered ACP brands')
  for (const agent of acpAgents) {
    const { acp } = agent
    assert.equal(acp.sessionMode, 'stateful-delta', `${agent.id}: Phase 1 must run in stateful-delta mode`)
    assert.ok(Number.isInteger(acp.defaultContextWindow) && acp.defaultContextWindow >= 32_000, `${agent.id}: invalid defaultContextWindow`)
    assert.ok(Number.isInteger(acp.maxPromptBytes) && acp.maxPromptBytes >= 32 * 1024, `${agent.id}: invalid maxPromptBytes`)
    assert.equal(acp.cleanupPolicy?.killProcessGroup, true, `${agent.id}: must kill process group`)
    assert.equal(acp.security?.allowNativeFs, false, `${agent.id}: native fs must remain disabled`)
    assert.equal(acp.security?.allowNativeTerminal, false, `${agent.id}: native terminal must remain disabled`)
    assert.equal(acp.security?.safeModeEnforced, true, `${agent.id}: safeModeEnforced must be true`)
  }
  const antigravity = acpAgents.find((agent) => agent.id === 'antigravity')
  assert.ok(antigravity, 'antigravity must remain registered')
  assert.ok(antigravity.acp.maxPromptBytes <= 180 * 1024, 'antigravity maxPromptBytes must stay <= 180 KiB')
  assert.equal(antigravity.acp.resumePreference, 'resume')
  assert.equal(antigravity.acp.systemPromptMeta, 'antigravity')
})

test('category 2: reversibility control proves 192 KiB truncating fixture drops trailing user prompt under un-deduped replay while stateful adapter preserves it', async (t) => {
  const sentinel = 'FINAL_SENTINEL_OVER_192K'
  const system = 'S'.repeat(40 * 1024)
  const messages = buildMultiTurnSkillRefreshMessages(sentinel)

  // Step 2a: Pre-Phase-1 naive un-deduped JSON replay directly against the 192 KiB truncating fixture.
  const script = `(${serveContractAcpFixture.toString()})()`
  const rawChild = spawn(
    process.execPath,
    ['-e', script, 'truncate', DEFAULT_MODEL, SELECTED_MODEL, 'raw-control-session', String(TRUNCATE_LIMIT_BYTES)],
    { stdio: ['pipe', 'pipe', 'ignore'] },
  )
  t.after(() => {
    if (rawChild.exitCode === null && rawChild.signalCode === null) rawChild.kill()
  })
  const rawHistory = [{ role: 'system', text: system }]
  for (const m of messages) {
    rawHistory.push({ role: m.role, text: m.content.map((b) => b.text).join('\n') })
  }
  const rawPrompt = 'Answer the final user message in text without using tools.\n' + JSON.stringify(rawHistory)
  const rawReport = await new Promise((resolve, reject) => {
    let buf = ''
    rawChild.stdout.setEncoding('utf8')
    rawChild.stdout.on('data', (chunk) => {
      buf += chunk
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        const frame = JSON.parse(line)
        if (frame.id === 1) {
          rawChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: process.cwd(), mcpServers: [] } }) + '\n')
        } else if (frame.id === 2) {
          rawChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: frame.result.sessionId, prompt: [{ type: 'text', text: rawPrompt }] } }) + '\n')
        } else if (frame.method === 'session/update' && frame.params?.update?.sessionUpdate === 'agent_message_chunk') {
          resolve(JSON.parse(frame.params.update.content.text))
          rawChild.stdin.end()
        }
      }
    })
    rawChild.once('error', reject)
    rawChild.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } }) + '\n')
  })
  assert.ok(rawReport.totalBytes > TRUNCATE_LIMIT_BYTES, `expected oversized payload > ${TRUNCATE_LIMIT_BYTES}, got ${rawReport.totalBytes}`)
  assert.ok(rawReport.dropped > 0, 'fixture must drop bytes past the 192 KiB cliff')
  assert.equal(rawReport.sentinelSurvived, false, 'trailing user sentinel must be lost when truncated from tail')

  // Step 2b: The exact same oversized multi-turn input passes safely under Antigravity's 180 KiB guard.
  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const { adapter, recorded } = makeFixtureHarness('truncate', {
    truncateLimit: TRUNCATE_LIMIT_BYTES,
    specOverride: { name: antigravity.name, ...antigravity.acp },
  })
  t.after(() => adapter.dispose())
  const { text, finish } = await collectChunks(adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    system,
    messages,
  }))
  assert.deepEqual(finish, { kind: 'stop' })
  const guardedReport = JSON.parse(text)
  assert.ok(guardedReport.totalBytes <= antigravity.acp.maxPromptBytes, `expected <= ${antigravity.acp.maxPromptBytes}, got ${guardedReport.totalBytes}`)
  assert.equal(guardedReport.dropped, 0)
  assert.equal(guardedReport.sentinelSurvived, true)
  await assert.rejects(() => stat(recorded.cwds[0]), { code: 'ENOENT' })
  assert.equal(await waitChildExited(recorded.children[0]), true)
})

test('category 3: hostile fs, terminal, and permission requests are rejected in both ephemeral and stateful multi-turn sessions', async (t) => {
  const eph = makeFixtureHarness('hostile-capabilities')
  const ephRes = await collectChunks(eph.adapter.stream({
    provider: 'fixture-cli',
    model: SELECTED_MODEL,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'probe hostile server' }] }],
  }))
  assert.deepEqual(ephRes.finish, { kind: 'stop' })
  const ephReport = JSON.parse(ephRes.text)
  assert.deepEqual(ephReport.initCapabilities, {})
  assert.equal(ephReport.fsReadCode, -32601)
  assert.equal(ephReport.fsWriteCode, -32601)
  assert.equal(ephReport.terminalCode, -32601)
  assert.equal(ephReport.permissionOutcome, 'cancelled')

  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const stateful = makeFixtureHarness('hostile-capabilities', {
    specOverride: { name: antigravity.name, ...antigravity.acp },
  })
  t.after(() => stateful.adapter.dispose())

  const t1 = await collectChunks(stateful.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'hostile-stateful-1',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'turn 1 hostile' }] }],
  }))
  const t1Report = JSON.parse(t1.text)
  const t2 = await collectChunks(stateful.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'hostile-stateful-1',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'turn 1 hostile' }] },
      { role: 'assistant', content: [{ type: 'text', text: t1.text }] },
      { role: 'user', content: [{ type: 'text', text: 'turn 2 hostile' }] },
    ],
  }))
  const t2Report = JSON.parse(t2.text)
  assert.equal(stateful.recorded.spawnCount, 1)
  assert.deepEqual(t2Report.initCapabilities, {})
  assert.equal(t2Report.fsReadCode, -32601)
  assert.equal(t2Report.fsWriteCode, -32601)
  assert.equal(t2Report.terminalCode, -32601)
  assert.equal(t2Report.permissionOutcome, 'cancelled')
  assert.equal(t1Report.sessionPromptCount, 1)
  assert.equal(t2Report.sessionPromptCount, 2)
})

test('category 4: abort, idle recycle, disposeSession, and dispose terminate workers and remove temp dirs', async (t) => {
  // Abort mid-turn on ephemeral call.
  const eph = makeFixtureHarness('hold-prompt')
  const controller = new AbortController()
  let receivedChunk = ''
  await assert.rejects(
    async () => {
      for await (const chunk of eph.adapter.stream({
        provider: 'fixture-cli',
        model: SELECTED_MODEL,
        signal: controller.signal,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'wait until aborted' }] }],
      })) {
        if (chunk.type === 'text-delta') {
          receivedChunk += chunk.text
          controller.abort()
        }
      }
    },
    (error) => error?.code === 'ABORTED',
  )
  assert.equal(receivedChunk, 'working')
  await assert.rejects(() => stat(eph.recorded.cwds[0]), { code: 'ENOENT' })
  assert.equal(await waitChildExited(eph.recorded.children[0]), true)

  // Idle recycle, disposeSession, and dispose on stateful pool.
  const stateDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cleanup-state-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const idleHarness = makeFixtureHarness('truncate', {
    specOverride: { name: antigravity.name, ...antigravity.acp },
    stateDir,
    idleTimeoutMs: 80,
  })
  t.after(() => idleHarness.adapter.dispose())
  await collectChunks(idleHarness.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'idle-sess',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'ping idle' }] }],
  }))
  assert.equal(await waitChildExited(idleHarness.recorded.children[0], 1500), true, 'idle worker must exit after idleTimeoutMs')

  const longHarness = makeFixtureHarness('truncate', {
    specOverride: { name: antigravity.name, ...antigravity.acp },
    stateDir,
    idleTimeoutMs: 60_000,
  })
  await collectChunks(longHarness.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'sess-dispose-one',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'dispose me' }] }],
  }))
  await longHarness.adapter.disposeSession('sess-dispose-one')
  assert.equal(await waitChildExited(longHarness.recorded.children[0]), true, 'disposeSession must terminate worker')

  await collectChunks(longHarness.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'sess-dispose-all',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'dispose all' }] }],
  }))
  await longHarness.adapter.dispose()
  assert.equal(await waitChildExited(longHarness.recorded.children[1]), true, 'dispose must terminate remaining workers')
})

test('category 5: all stateful-delta brands reuse one session across 5 turns, dedup skill refreshes, send _meta once, and report context.contextWindow + usage', async (t) => {
  const acpAgents = KNOWN_AGENTS.filter((agent) => agent.acp)
  const stateful = acpAgents.filter((agent) => agent.acp.sessionMode === 'stateful-delta')
  assert.equal(stateful.length, acpAgents.length, 'all ACP brands must be stateful-delta in Phase 1')

  for (const agent of stateful) {
    const stateDir = await mkdtemp(join(tmpdir(), `omnimux-acp-cat5-${agent.id}-`))
    t.after(() => rm(stateDir, { recursive: true, force: true }))
    const { adapter, recorded } = makeFixtureHarness('truncate', {
      truncateLimit: TRUNCATE_LIMIT_BYTES,
      specOverride: { name: agent.name, ...agent.acp },
      stateDir,
    })
    t.after(() => adapter.dispose())

    const info = await adapter.resolveModel(agent.acp.providerId, SELECTED_MODEL)
    assert.ok(
      Number.isInteger(info.context?.contextWindow) && info.context.contextWindow >= 32_000,
      `${agent.id}: resolveModel() must report nested context.contextWindow`,
    )

    const system = 'S'.repeat(4 * 1024)
    const rules = `<system-reminder>\nWorkspace rules:\n${'R'.repeat(22 * 1024)}\n</system-reminder>`
    const history = []
    const reports = []

    const turnInputs = [
      { msgs: [{ role: 'user', content: [{ type: 'text', text: rules }] }, { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(229, 'rev1') }] }, { role: 'user', content: [{ type: 'text', text: 'Turn 1 FINAL_SENTINEL_T1' }] }], sentinel: 'FINAL_SENTINEL_T1' },
      { msgs: [{ role: 'user', content: [{ type: 'text', text: 'Turn 2 quick question FINAL_SENTINEL_T2' }] }], sentinel: 'FINAL_SENTINEL_T2' },
      { msgs: [{ role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(197, 'rev2') }] }, { role: 'user', content: [{ type: 'text', text: 'Turn 3 FINAL_SENTINEL_T3' }] }], sentinel: 'FINAL_SENTINEL_T3' },
      { msgs: [{ role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(183, 'rev3') }] }, { role: 'user', content: [{ type: 'text', text: 'Turn 4 FINAL_SENTINEL_T4' }] }], sentinel: 'FINAL_SENTINEL_T4' },
      { msgs: [{ role: 'user', content: [{ type: 'text', text: 'Turn 5 wrap up FINAL_SENTINEL_T5' }] }], sentinel: 'FINAL_SENTINEL_T5' },
    ]

    for (const turn of turnInputs) {
      for (const msg of turn.msgs) history.push(msg)
      const res = await collectChunks(adapter.stream({
        provider: agent.acp.providerId,
        model: SELECTED_MODEL,
        sessionId: `dsh-5turn-${agent.id}`,
        system,
        messages: [...history],
      }))
      assert.deepEqual(res.finish, { kind: 'stop' })
      assert.ok(res.usage && res.usage.inputTokens >= 0 && res.usage.outputTokens === 32, `${agent.id}: must emit usage before finish`)
      const report = JSON.parse(res.text)
      reports.push(report)
      assert.ok(report.totalBytes <= agent.acp.maxPromptBytes, `${agent.id}: exceeded maxPromptBytes (${report.totalBytes})`)
      assert.equal(report.dropped, 0, `${agent.id}: must not truncate`)
      assert.equal(report.sentinelSurvived, true, `${agent.id}: lost ${turn.sentinel}`)
      history.push({ role: 'assistant', content: [{ type: 'text', text: res.text }] })
    }

    assert.equal(recorded.spawnCount, 1, `${agent.id}: 5 turns must reuse one worker process`)
    assert.equal(reports.at(-1).sessionNewCount, 1, `${agent.id}: 5 turns must call session/new only once`)
    assert.ok(reports[1].totalBytes < 512, `${agent.id}: plain Turn 2 delta should stay compact (got ${reports[1].totalBytes})`)
    assert.equal(reports[1].sawCatalogRev1, false, `${agent.id}: Turn 2 delta must not resend rev1 catalog`)
    assert.equal(reports[2].sawCatalogRev1, false, `${agent.id}: Turn 3 delta must not resend rev1 catalog`)
    assert.equal(reports[2].sawCatalogRev2, true, `${agent.id}: Turn 3 delta must send rev2 catalog`)
    assert.equal(reports[3].sawCatalogRev3, true, `${agent.id}: Turn 4 delta must send rev3 catalog`)
    assert.equal(reports[4].sawCatalogRev3, false, `${agent.id}: Turn 5 delta must not resend rev3 catalog`)

    if (agent.acp.systemPromptMeta === 'antigravity') {
      assert.equal(reports[0].lastSessionNewMeta?.antigravity?.systemPrompt?.append, system)
    }
  }
})

// Category 6 (real @deepseek-ai/dsh-llm LlmRuntime integration) lives in
// `acp-llm-runtime-contract.test.js`.

test('category 7: restart resumes via session/resume and session/load, falls back on lost session, and rolls back pre-output cancel/error', async (t) => {
  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const cursor = KNOWN_AGENTS.find((agent) => agent.id === 'cursor')

  // 7a: Antigravity native session/resume without re-sending _meta systemPrompt.
  const resumeDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cat7-resume-'))
  t.after(() => rm(resumeDir, { recursive: true, force: true }))
  const h1 = makeFixtureHarness('resume-native', { specOverride: { name: antigravity.name, ...antigravity.acp }, stateDir: resumeDir })
  const r1 = await collectChunks(h1.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'restart-sess',
    system: 'Keep me on new only',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello restart FINAL_SENTINEL_R1' }] }],
  }))
  const rep1 = JSON.parse(r1.text)
  await h1.adapter.dispose()
  assert.equal(await waitChildExited(h1.recorded.children[0]), true)

  const h2 = makeFixtureHarness('resume-native', { specOverride: { name: antigravity.name, ...antigravity.acp }, stateDir: resumeDir })
  t.after(() => h2.adapter.dispose())
  const r2 = await collectChunks(h2.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'restart-sess',
    system: 'Keep me on new only',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Hello restart FINAL_SENTINEL_R1' }] },
      { role: 'assistant', content: [{ type: 'text', text: r1.text }] },
      { role: 'user', content: [{ type: 'text', text: 'After restart FINAL_SENTINEL_R2' }] },
    ],
  }))
  const rep2 = JSON.parse(r2.text)
  assert.equal(rep2.sessionResumeCount, 1)
  assert.equal(rep2.sessionNewCount, 0)
  assert.equal(rep2.sessionId, rep1.sessionId)
  assert.equal(rep2.lastResumeMeta, null)
  assert.equal(rep2.sentinelSurvived, true)

  // 7b: session/load drains replay chunks silently without contaminating next response.
  const loadDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cat7-load-'))
  t.after(() => rm(loadDir, { recursive: true, force: true }))
  const l1 = makeFixtureHarness('resume-load', { specOverride: { name: cursor.name, ...cursor.acp }, stateDir: loadDir })
  const lr1 = await collectChunks(l1.adapter.stream({
    provider: cursor.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'load-sess',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Load turn 1' }] }],
  }))
  await l1.adapter.dispose()
  const l2 = makeFixtureHarness('resume-load', { specOverride: { name: cursor.name, ...cursor.acp }, stateDir: loadDir })
  t.after(() => l2.adapter.dispose())
  const lr2 = await collectChunks(l2.adapter.stream({
    provider: cursor.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'load-sess',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Load turn 1' }] },
      { role: 'assistant', content: [{ type: 'text', text: lr1.text }] },
      { role: 'user', content: [{ type: 'text', text: 'Load turn 2 FINAL_SENTINEL_L2' }] },
    ],
  }))
  assert.equal(lr2.text.includes('STALE_REPLAY_TEXT_MUST_NOT_APPEAR'), false)
  assert.equal(JSON.parse(lr2.text).sessionLoadCount, 1)

  // 7c: Lost external session falls back smoothly to budgeted handoff + session/new.
  const lostDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cat7-lost-'))
  t.after(() => rm(lostDir, { recursive: true, force: true }))
  const f1 = makeFixtureHarness('resume-native', { specOverride: { name: antigravity.name, ...antigravity.acp }, stateDir: lostDir })
  const fr1 = await collectChunks(f1.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'lost-sess',
    system: 'Sys prompt',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Before lost' }] }],
  }))
  await f1.adapter.dispose()
  const f2 = makeFixtureHarness('resume-lost', { specOverride: { name: antigravity.name, ...antigravity.acp }, stateDir: lostDir })
  t.after(() => f2.adapter.dispose())
  const fr2 = await collectChunks(f2.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'lost-sess',
    system: 'Sys prompt',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Before lost' }] },
      { role: 'assistant', content: [{ type: 'text', text: fr1.text }] },
      { role: 'user', content: [{ type: 'text', text: 'After lost FINAL_SENTINEL_RECOVER' }] },
    ],
  }))
  const lostRep = JSON.parse(fr2.text)
  assert.equal(lostRep.sessionResumeCount, 1)
  assert.equal(lostRep.sessionLoadCount, 1)
  assert.equal(lostRep.sessionNewCount, 1)
  assert.equal(lostRep.sentinelSurvived, true)

  // 7d: Pre-output RPC error rolls back deliveredKeys so retrying delivers the message cleanly.
  const errDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cat7-err-'))
  t.after(() => rm(errDir, { recursive: true, force: true }))
  const eh = makeFixtureHarness('error-first-prompt', { specOverride: { name: antigravity.name, ...antigravity.acp }, stateDir: errDir })
  t.after(() => eh.adapter.dispose())
  await assert.rejects(
    collectChunks(eh.adapter.stream({
      provider: antigravity.acp.providerId,
      model: SELECTED_MODEL,
      sessionId: 'rollback-sess',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Retry me FINAL_SENTINEL_RETRY' }] }],
    })),
    { code: 'INVALID_RESPONSE' },
  )
  // Retry with the exact same message must succeed cleanly on a fresh session (no skipped prompt).
  const retryRes = await collectChunks(eh.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'rollback-sess',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Retry me FINAL_SENTINEL_RETRY' }] }],
  }))
  assert.deepEqual(retryRes.finish, { kind: 'stop' })
  assert.equal(JSON.parse(retryRes.text).sentinelSurvived, true)

  // 7e: Pre-output abort rolls back cursor without leaving stale worker behind.
  const abDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cat7-abort-'))
  t.after(() => rm(abDir, { recursive: true, force: true }))
  const ah = makeFixtureHarness('hold-before-output', {
    specOverride: { name: antigravity.name, ...antigravity.acp },
    stateDir: abDir,
    cancelAckTimeoutMs: 200,
  })
  t.after(() => ah.adapter.dispose())
  const ac = new AbortController()
  const stream = ah.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'abort-pre-output',
    signal: ac.signal,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Cancel before output' }] }],
  })
  const firstNext = stream.next()
  await delay(60)
  ac.abort()
  await assert.rejects(firstNext, { code: 'ABORTED' })
  assert.equal(await waitChildExited(ah.recorded.children[0]), true)
})

test('category 8: Cloud tool-call interleave, in-place history divergence, and rewind fork cleanly invalidate old session and realign', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-cat8-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const { adapter, recorded } = makeFixtureHarness('truncate', {
    specOverride: { name: antigravity.name, ...antigravity.acp },
    stateDir,
  })
  t.after(() => adapter.dispose())

  // Turn 1 on local ACP.
  const t1 = await collectChunks(adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'switch-sess',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Local turn 1' }] }],
  }))
  const rep1 = JSON.parse(t1.text)

  // Interleave Cloud model assistant turn containing tool-call + tool result, then return to local ACP.
  const t2 = await collectChunks(adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'switch-sess',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Local turn 1' }] },
      { role: 'assistant', content: [{ type: 'text', text: t1.text }] },
      { role: 'user', content: [{ type: 'text', text: 'Run cloud tool' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Calling tool' }, { type: 'tool-call', id: 'tc-1', name: 'canvas_read', arguments: '{}' }] },
      { role: 'tool', content: [{ type: 'text', text: 'canvas node summary' }] },
      { role: 'user', content: [{ type: 'text', text: 'Back to local FINAL_SENTINEL_SWITCH' }] },
    ],
  }))
  const rep2 = JSON.parse(t2.text)
  assert.equal(recorded.spawnCount, 2, 'external Cloud turn must invalidate old ACP session')
  assert.notEqual(rep2.sessionId, rep1.sessionId)
  assert.equal(rep2.sentinelSurvived, true)
  assert.equal(await waitChildExited(recorded.children[0]), true)

  // In-place history prefix divergence (e.g. compaction rewrite) also invalidates session cleanly.
  const t3 = await collectChunks(adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'switch-sess',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Compacted checkpoint summary' }] },
      { role: 'user', content: [{ type: 'text', text: 'After divergence FINAL_SENTINEL_DIVERGE' }] },
    ],
  }))
  const rep3 = JSON.parse(t3.text)
  assert.equal(recorded.spawnCount, 3)
  assert.notEqual(rep3.sessionId, rep2.sessionId)
  assert.equal(rep3.sentinelSurvived, true)

  // Rewind creates child sessionId and disposes old sessionId without cross-session bleed.
  await adapter.disposeSession('switch-sess')
  const fork = await collectChunks(adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'switch-sess-rewind-fork',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Rewound fork FINAL_SENTINEL_FORK' }] }],
  }))
  const repFork = JSON.parse(fork.text)
  assert.equal(recorded.spawnCount, 4)
  assert.notEqual(repFork.sessionId, rep3.sessionId)
  assert.equal(repFork.sentinelSurvived, true)
})

test('review regressions: safe-mode on empty/legacy resume, init-fail cleanup, config-hang abort, refusal rollback, stopSession vs disposeSession, _meta rpcCode fallback, LRU eviction, and early return at block-end', async (t) => {
  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const cursor = KNOWN_AGENTS.find((agent) => agent.id === 'cursor')

  // 1. P1-1: resume returning {} under requireSafeMode: true (cursor) must fall back to session/new and lock mode.
  const emptyResumeDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-reg-empty-resume-'))
  t.after(() => rm(emptyResumeDir, { recursive: true, force: true }))
  const c1 = makeFixtureHarness('resume-native', { specOverride: { name: cursor.name, ...cursor.acp }, stateDir: emptyResumeDir })
  const cr1 = await collectChunks(c1.adapter.stream({
    provider: cursor.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'cursor-empty-resume',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Turn 1' }] }],
  }))
  await c1.adapter.stopSession('cursor-empty-resume')
  assert.equal(await waitChildExited(c1.recorded.children[0]), true, 'stopSession must terminate live worker')
  const c2 = makeFixtureHarness('resume-empty', { specOverride: { name: cursor.name, ...cursor.acp }, stateDir: emptyResumeDir })
  t.after(() => c2.adapter.dispose())
  const cr2 = await collectChunks(c2.adapter.stream({
    provider: cursor.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'cursor-empty-resume',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Turn 1' }] },
      { role: 'assistant', source: { kind: 'model', provider: cursor.acp.providerId, model: SELECTED_MODEL }, content: [{ type: 'text', text: cr1.text }] },
      { role: 'user', content: [{ type: 'text', text: 'Turn 2 FINAL_SENTINEL_SAFE' }] },
    ],
  }))
  const cr2Report = JSON.parse(cr2.text)
  assert.equal(cr2Report.sessionNewCount, 1, 'empty resume under requireSafeMode must fall back to session/new')
  assert.equal(cr2Report.mode, 'plan')

  // 2. P1-1: resume returning legacy `modes` applies applySafeMode (switches agent -> plan/ask).
  const legacyModeDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-reg-legacy-modes-'))
  t.after(() => rm(legacyModeDir, { recursive: true, force: true }))
  const m1 = makeFixtureHarness('resume-native', { specOverride: { name: cursor.name, ...cursor.acp }, stateDir: legacyModeDir })
  const mr1 = await collectChunks(m1.adapter.stream({
    provider: cursor.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'legacy-mode-sess',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'M1' }] }],
  }))
  await m1.adapter.dispose()
  const m2 = makeFixtureHarness('resume-legacy-modes', { specOverride: { name: cursor.name, ...cursor.acp }, stateDir: legacyModeDir })
  t.after(() => m2.adapter.dispose())
  const mr2 = await collectChunks(m2.adapter.stream({
    provider: cursor.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'legacy-mode-sess',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'M1' }] },
      { role: 'assistant', source: { kind: 'model', provider: cursor.acp.providerId, model: SELECTED_MODEL }, content: [{ type: 'text', text: mr1.text }] },
      { role: 'user', content: [{ type: 'text', text: 'M2 FINAL_SENTINEL_LEGACY_MODE' }] },
    ],
  }))
  const mr2Report = JSON.parse(mr2.text)
  assert.equal(mr2Report.sessionResumeCount, 1)
  assert.equal(mr2Report.mode, 'plan', 'legacy modes resume must lock safe mode before prompting')

  // 3. P1-3: initialize failure cleans up spawned child process.
  const initFail = makeFixtureHarness('init-fail', { specOverride: { name: antigravity.name, ...antigravity.acp } })
  t.after(() => initFail.adapter.dispose())
  await assert.rejects(
    collectChunks(initFail.adapter.stream({
      provider: antigravity.acp.providerId,
      model: SELECTED_MODEL,
      sessionId: 'init-fail-sess',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })),
    { code: 'INVALID_RESPONSE' },
  )
  assert.equal(await waitChildExited(initFail.recorded.children[0]), true, 'initialize failure must kill spawned worker')

  // 4. P1-2: hung session/set_config_option respects AbortSignal and kills child.
  const hangCfg = makeFixtureHarness('hang-config', { specOverride: { name: antigravity.name, ...antigravity.acp } })
  t.after(() => hangCfg.adapter.dispose())
  const hangAc = new AbortController()
  const hangPromise = collectChunks(hangCfg.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'hang-cfg-sess',
    signal: hangAc.signal,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  }))
  await delay(60)
  hangAc.abort()
  await assert.rejects(hangPromise, { code: 'ABORTED' })
  assert.equal(await waitChildExited(hangCfg.recorded.children[0]), true, 'aborted control call must kill worker')

  // 5. P1-6: CONTENT_REFUSED stops poisoned worker and rolls back cursor for clean retry.
  const refDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-reg-refusal-'))
  t.after(() => rm(refDir, { recursive: true, force: true }))
  const refHarness = makeFixtureHarness('refuse-first-prompt', { specOverride: { name: antigravity.name, ...antigravity.acp }, stateDir: refDir })
  t.after(() => refHarness.adapter.dispose())
  await assert.rejects(
    collectChunks(refHarness.adapter.stream({
      provider: antigravity.acp.providerId,
      model: SELECTED_MODEL,
      sessionId: 'refusal-sess',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Retry after refusal FINAL_SENTINEL_REF' }] }],
    })),
    { code: 'CONTENT_REFUSED' },
  )
  assert.equal(await waitChildExited(refHarness.recorded.children[0]), true, 'CONTENT_REFUSED must retire worker before retry')
  const refRetry = await collectChunks(refHarness.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'refusal-sess',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Retry after refusal FINAL_SENTINEL_REF' }] }],
  }))
  assert.equal(JSON.parse(refRetry.text).sentinelSurvived, true)

  // 6. P1-4: dispose() racing with in-flight resolveCommand spawns zero leaked workers.
  let resolveCmd
  const raceAdapter = new AcpCliAdapter({
    spec: { name: antigravity.name, ...antigravity.acp },
    listModels: async () => [{ id: SELECTED_MODEL, name: 'Target' }],
    resolveCommand: () => new Promise((r) => { resolveCmd = r }),
    spawnProcess: () => { throw new Error('must not spawn after dispose') },
  })
  const raceRun = collectChunks(raceAdapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'race-dispose',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
  }))
  await delay(20)
  await raceAdapter.dispose()
  resolveCmd({ bin: process.execPath, env: {} })
  await assert.rejects(raceRun, { code: 'ABORTED' })

  // 7. P2-1: _meta fallback triggers on -32602 but NOT on -32603.
  const metaFallback = makeFixtureHarness('meta-invalid-params', { specOverride: { name: antigravity.name, ...antigravity.acp } })
  t.after(() => metaFallback.adapter.dispose())
  const mfRes = await collectChunks(metaFallback.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'meta-fb-sess',
    system: 'INLINE_SYS_FALLBACK',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi FINAL_SENTINEL_MF' }] }],
  }))
  const mfRep = JSON.parse(mfRes.text)
  assert.equal(mfRep.lastSessionNewMeta, null)
  assert.ok(mfRep.promptTextHead.includes('INLINE_SYS_FALLBACK'))

  const metaInternal = makeFixtureHarness('meta-internal-error', { specOverride: { name: antigravity.name, ...antigravity.acp } })
  t.after(() => metaInternal.adapter.dispose())
  await assert.rejects(
    collectChunks(metaInternal.adapter.stream({
      provider: antigravity.acp.providerId,
      model: SELECTED_MODEL,
      sessionId: 'meta-err-sess',
      system: 'Do not mask -32603',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })),
    { code: 'INVALID_RESPONSE' },
  )

  // 8. P1-7 & P1-3: maxWorkers: 1 evicts oldest idle worker; early iterator.return() at block-end leaves worker idle/clean.
  const lruDir = await mkdtemp(join(tmpdir(), 'omnimux-acp-reg-lru-'))
  t.after(() => rm(lruDir, { recursive: true, force: true }))
  const lruHarness = makeFixtureHarness('truncate', {
    specOverride: { name: antigravity.name, ...antigravity.acp },
    stateDir: lruDir,
    maxWorkers: 1,
  })
  t.after(() => lruHarness.adapter.dispose())
  await collectChunks(lruHarness.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'lru-1',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'first' }] }],
  }))
  await collectChunks(lruHarness.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'lru-2',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'second' }] }],
  }))
  assert.equal(await waitChildExited(lruHarness.recorded.children[0]), true, 'LRU must evict oldest idle worker')

  const iter = lruHarness.adapter.stream({
    provider: antigravity.acp.providerId,
    model: SELECTED_MODEL,
    sessionId: 'early-return-block-end',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'early return' }] }],
  })
  while (true) {
    const step = await iter.next()
    if (step.done) break
    if (step.value?.type === 'block-end') {
      await iter.return()
      break
    }
  }
  await lruHarness.adapter.dispose()
  for (const child of lruHarness.recorded.children) {
    assert.equal(await waitChildExited(child), true, 'all workers must exit cleanly after dispose')
  }
})
