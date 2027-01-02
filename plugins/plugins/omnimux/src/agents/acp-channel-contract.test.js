import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import test from 'node:test'
import { AcpCliAdapter } from './acp-cli.js'
import { KNOWN_AGENTS } from './cli-registry.js'

const TRUNCATE_LIMIT_BYTES = 192 * 1024
const DEFAULT_MODEL = 'fixture/default'
const SELECTED_MODEL = 'fixture/target'
const SESSION_ID = 'contract-fixture-session'

async function serveContractAcpFixture() {
  const { createInterface } = await import('node:readline')
  const [scenario, defaultModel, targetModel, sessionId, truncateLimitRaw] = process.argv.slice(1)
  const truncateLimit = Number(truncateLimitRaw)
  const input = createInterface({ input: process.stdin })

  let model = defaultModel
  let mode = 'agent'
  let initCapabilities = null
  let sessionNewCount = 0
  let sessionPromptCount = 0
  let pendingPromptId = null
  const promptByteLengths = []
  const hostileResults = new Map()

  function send(frame) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
  }

  function emitText(text) {
    send({
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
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
    }))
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
      send({ id: frame.id, result: { protocolVersion: 1 } })
    } else if (frame.method === 'session/new') {
      sessionNewCount += 1
      send({ id: frame.id, result: { sessionId, configOptions: configOptions() } })
    } else if (frame.method === 'session/set_config_option') {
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

      if (scenario === 'hold-prompt') {
        emitText('working')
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
        sessionNewCount,
        sessionPromptCount,
        promptByteLengths,
        model,
        mode,
        initCapabilities,
      }))
      send({ id: frame.id, result: { stopReason: 'end_turn' } })
    } else if (frame.method === 'session/cancel') {
      if (pendingPromptId !== null) {
        send({ id: pendingPromptId, result: { stopReason: 'cancelled' } })
        pendingPromptId = null
      }
    } else if (frame.id !== undefined) {
      send({ id: frame.id, error: { code: -32601, message: 'Unsupported fixture method' } })
    }
  }
}

function makeFixtureHarness(scenario, truncateLimit = TRUNCATE_LIMIT_BYTES, specOverride = undefined) {
  const recorded = { cwds: [], children: [] }
  const spec = specOverride ?? {
    name: 'Contract Fixture ACP',
    args: ['acp', '--sandbox'],
    safeModes: ['plan'],
    requireSafeMode: true,
  }
  const script = `(${serveContractAcpFixture.toString()})()`
  const spawnProcess = (_bin, _args, options) => {
    recorded.cwds.push(options.cwd)
    const child = spawn(
      process.execPath,
      ['-e', script, scenario, DEFAULT_MODEL, SELECTED_MODEL, SESSION_ID, String(truncateLimit)],
      options,
    )
    recorded.children.push(child)
    return child
  }
  const adapter = new AcpCliAdapter({
    spec,
    listModels: async () => [{ id: DEFAULT_MODEL, name: 'Default' }, { id: SELECTED_MODEL, name: 'Target' }],
    resolveCommand: async () => ({ bin: process.execPath, env: { PATH: process.env.PATH || '' } }),
    spawnProcess,
  })
  return { adapter, recorded }
}

async function collectText(adapter, options) {
  let text = ''
  let finish = null
  for await (const chunk of adapter.stream(options)) {
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') finish = chunk.reason
  }
  return { text, finish }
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

test('all registered ACP brands declare Step 0 governance metadata and Antigravity stays below 192 KiB cliff', () => {
  const acpAgents = KNOWN_AGENTS.filter((agent) => agent.acp)
  assert.ok(acpAgents.length >= 4, 'expected all registered ACP brands')
  for (const agent of acpAgents) {
    const { acp } = agent
    assert.ok(['stateless-replay', 'stateful-delta'].includes(acp.sessionMode), `${agent.id}: invalid sessionMode`)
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
})

test('reversibility control: 192 KiB truncating fixture drops trailing user prompt when stateless payload exceeds 192 KiB', async () => {
  const { adapter, recorded } = makeFixtureHarness('truncate', TRUNCATE_LIMIT_BYTES)
  const sentinel = 'FINAL_SENTINEL_OVER_192K'
  const { text, finish } = await collectText(adapter, {
    provider: 'antigravity-cli',
    model: SELECTED_MODEL,
    system: 'S'.repeat(40 * 1024),
    messages: buildMultiTurnSkillRefreshMessages(sentinel),
  })
  assert.deepEqual(finish, { kind: 'stop' })
  const report = JSON.parse(text)
  assert.ok(report.totalBytes > TRUNCATE_LIMIT_BYTES, `expected oversized payload > ${TRUNCATE_LIMIT_BYTES}, got ${report.totalBytes}`)
  assert.ok(report.dropped > 0, 'fixture must drop bytes past the 192 KiB cliff')
  assert.equal(report.sentinelSurvived, false, 'trailing user sentinel must be lost when truncated from tail')
  assert.equal(report.mode, 'plan')
  assert.equal(report.model, SELECTED_MODEL)
  await assert.rejects(() => stat(recorded.cwds[0]), { code: 'ENOENT' })
  assert.ok(recorded.children[0].exitCode !== null || recorded.children[0].signalCode !== null, 'child must exit after completion')
})

test('payloads within Antigravity 180 KiB budget preserve trailing user message intact', async () => {
  const { adapter, recorded } = makeFixtureHarness('truncate', TRUNCATE_LIMIT_BYTES)
  const sentinel = 'FINAL_SENTINEL_WITHIN_180K'
  const antigravity = KNOWN_AGENTS.find((agent) => agent.id === 'antigravity')
  const { text, finish } = await collectText(adapter, {
    provider: 'antigravity-cli',
    model: SELECTED_MODEL,
    system: 'Compact system context',
    messages: [
      { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(183, 'rev3') }] },
      { role: 'user', content: [{ type: 'text', text: `Report skill count ${sentinel}` }] },
    ],
  })
  assert.deepEqual(finish, { kind: 'stop' })
  const report = JSON.parse(text)
  assert.ok(report.totalBytes <= antigravity.acp.maxPromptBytes, `expected <= ${antigravity.acp.maxPromptBytes}, got ${report.totalBytes}`)
  assert.equal(report.dropped, 0)
  assert.equal(report.sentinelSurvived, true)
  await assert.rejects(() => stat(recorded.cwds[0]), { code: 'ENOENT' })
  assert.ok(recorded.children[0].exitCode !== null || recorded.children[0].signalCode !== null, 'child must exit after completion')
})

test('security boundary: adapter rejects native fs, terminal, and permission escalation requests', async () => {
  const { adapter } = makeFixtureHarness('hostile-capabilities', TRUNCATE_LIMIT_BYTES)
  const { text, finish } = await collectText(adapter, {
    provider: 'antigravity-cli',
    model: SELECTED_MODEL,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'probe hostile server' }] }],
  })
  assert.deepEqual(finish, { kind: 'stop' })
  const report = JSON.parse(text)
  assert.deepEqual(report.initCapabilities, {})
  assert.equal(report.fsReadCode, -32601)
  assert.equal(report.fsWriteCode, -32601)
  assert.equal(report.terminalCode, -32601)
  assert.equal(report.permissionOutcome, 'cancelled')
})

test('lifecycle cleanup: temporary session cwd is removed and child exits on mid-turn abort', async () => {
  const { adapter, recorded } = makeFixtureHarness('hold-prompt', TRUNCATE_LIMIT_BYTES)
  const controller = new AbortController()
  let receivedChunk = ''
  await assert.rejects(
    async () => {
      for await (const chunk of adapter.stream({
        provider: 'antigravity-cli',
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
  assert.equal(recorded.cwds.length, 1)
  await assert.rejects(() => stat(recorded.cwds[0]), { code: 'ENOENT' })
  const child = recorded.children[0]
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'child process must be terminated after abort')
})

test('phase-1 readiness gate: stateful-delta brands declare contextWindow and survive multi-turn skill refresh under budget', async () => {
  const acpAgents = KNOWN_AGENTS.filter((agent) => agent.acp)
  const stateless = acpAgents.filter((agent) => agent.acp.sessionMode === 'stateless-replay')
  const stateful = acpAgents.filter((agent) => agent.acp.sessionMode === 'stateful-delta')
  assert.equal(stateless.length + stateful.length, acpAgents.length, 'every ACP brand must use a declared sessionMode')

  // In Step 0 all brands remain 'stateless-replay'. Once Phase 1 flips a brand
  // to 'stateful-delta', the assertions below activate automatically.
  for (const agent of stateful) {
    const { adapter } = makeFixtureHarness('truncate', TRUNCATE_LIMIT_BYTES, { name: agent.name, ...agent.acp })
    const info = await adapter.resolveModel(agent.acp.providerId, SELECTED_MODEL)
    assert.ok(
      Number.isInteger(info.contextWindow) && info.contextWindow >= 32_000,
      `${agent.id}: stateful-delta adapter must report contextWindow from resolveModel()`,
    )
    const turnSnapshots = [
      {
        sentinel: 'FINAL_SENTINEL_STATEFUL_TURN1',
        messages: [
          { role: 'user', content: [{ type: 'text', text: `<system-reminder>\nWorkspace rules:\n${'R'.repeat(22 * 1024)}\n</system-reminder>` }] },
          { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(229, 'rev1') }] },
          { role: 'user', content: [{ type: 'text', text: 'Turn 1 check FINAL_SENTINEL_STATEFUL_TURN1' }] },
        ],
      },
      {
        sentinel: 'FINAL_SENTINEL_STATEFUL_TURN2',
        messages: [
          { role: 'user', content: [{ type: 'text', text: `<system-reminder>\nWorkspace rules:\n${'R'.repeat(22 * 1024)}\n</system-reminder>` }] },
          { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(229, 'rev1') }] },
          { role: 'assistant', content: [{ type: 'text', text: 'Turn 1 ok.' }] },
          { role: 'user', content: [{ type: 'text', text: buildSyntheticSkillCatalog(197, 'rev2') }] },
          { role: 'user', content: [{ type: 'text', text: 'Turn 2 check FINAL_SENTINEL_STATEFUL_TURN2' }] },
        ],
      },
      {
        sentinel: 'FINAL_SENTINEL_STATEFUL_TURN3',
        messages: buildMultiTurnSkillRefreshMessages('FINAL_SENTINEL_STATEFUL_TURN3'),
      },
    ]
    for (const turn of turnSnapshots) {
      const { text } = await collectText(adapter, {
        provider: agent.acp.providerId,
        model: SELECTED_MODEL,
        system: 'S'.repeat(40 * 1024),
        messages: turn.messages,
      })
      const report = JSON.parse(text)
      assert.ok(report.totalBytes <= agent.acp.maxPromptBytes, `${agent.id}: stateful prompt must respect maxPromptBytes`)
      assert.equal(report.dropped, 0, `${agent.id}: stateful prompt must not truncate`)
      assert.equal(report.sentinelSurvived, true, `${agent.id}: trailing user message (${turn.sentinel}) must survive`)
    }
  }
})
