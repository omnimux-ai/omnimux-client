import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { probeSignIn, scanBuiltInEngines } from './discover.js'
import { ENGINES, KINDS, signedInFor } from './engines.js'
import { installLocalAgents } from './index.js'
import { PiEngine } from './pi.js'
import { INITIAL_STATE } from '../state.js'

const here = dirname(fileURLToPath(import.meta.url))
const fixturesDir = join(here, 'fixtures')
const require = createRequire(import.meta.url)
const toolsRequire = createRequire(require.resolve('@deepseek-ai/dsh-tools/package.json'))
const { Context } = toolsRequire('@deepseek-ai/cordis')

function writeWrapper(binDir, name, fixtureName) {
  const target = join(binDir, name)
  const fixturePath = join(fixturesDir, fixtureName)
  const script = `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fixturePath)} "$@"\n`
  writeFileSync(target, script, { mode: 0o755 })
  chmodSync(target, 0o755)
  return target
}

function makeWorkspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'omx-p2-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const binDir = join(root, 'bin')
  const homeDir = join(root, 'home')
  const dshHome = join(root, 'dsh')
  const workDir = join(root, 'work')
  for (const d of [binDir, homeDir, dshHome, workDir]) mkdirSync(d, { recursive: true })
  return { root, binDir, homeDir, dshHome, workDir }
}

function makeSessionTools() {
  return [
    {
      name: 'omnimux_bot_list_directory',
      description: 'List directory entries',
      parameters: { type: 'object', properties: { path: { type: 'string' } } },
    },
  ]
}

async function collectStream(iter) {
  let text = ''
  let thought = ''
  const toolCalls = []
  let usage
  let finish
  for await (const chunk of iter) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'reasoning-delta') thought += chunk.text
    else if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') toolCalls.push(chunk.block)
    else if (chunk.type === 'usage') usage = chunk.usage
    else if (chunk.type === 'finish') finish = chunk
  }
  return { text, thought, toolCalls, usage, finish }
}

function installTestService(t, ws, opts = {}) {
  let state = structuredClone(INITIAL_STATE)
  const persisted = new Map()
  const svc = installLocalAgents({
    ctx: new Context(),
    home: ws.dshHome,
    state,
    warn: () => {},
    workDirOf: () => ws.workDir,
    readOnly: () => undefined,
    ownerOf: sid => (opts.readOnlySessions?.has(sid) ? { bot: { id: 'b-ro', permission: 'read-only' } } : undefined),
    updateState: async (fn) => {
      fn(state)
      if (state.localAgents?.sessions) {
        persisted.clear()
        for (const [k, v] of Object.entries(state.localAgents.sessions)) persisted.set(k, v)
      }
    },
  }, {
    homeDir: ws.homeDir,
    searchDirs: [ws.binDir],
    platform: 'darwin',
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.spawnChild ? { spawnChild: opts.spawnChild } : {}),
  })
  t.after(() => svc.dispose())
  return { svc, persisted }
}

test('Phase 2 catalog: ENGINES exposes 32 built-in CLIs with Pi, Muse, and ZCode metadata and Pi auth probe', async (t) => {
  const ws = makeWorkspace(t)
  assert.equal(Object.keys(ENGINES).length, 32)
  assert.equal(KINDS.includes('pi'), true)
  assert.equal(KINDS.includes('muse'), true)
  assert.equal(KINDS.includes('zcode'), true)

  const engineMap = new Map(Object.entries(ENGINES))
  const piSpec = engineMap.get('local-pi')
  const museSpec = engineMap.get('local-muse')
  const zcodeSpec = engineMap.get('local-zcode')

  assert.equal(piSpec?.kind, 'pi')
  assert.equal(piSpec?.railOrder, 7)
  assert.deepEqual(piSpec?.args, ['--mode', 'rpc'])
  assert.deepEqual(piSpec?.permissionModes, [])

  assert.equal(museSpec?.kind, 'muse')
  assert.equal(museSpec?.railOrder, 25)
  assert.deepEqual(museSpec?.args, ['serve'])
  assert.deepEqual(museSpec?.permissionModes, ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'])

  assert.equal(zcodeSpec?.kind, 'zcode')
  assert.equal(zcodeSpec?.railOrder, 28)
  assert.deepEqual(zcodeSpec?.args, ['app-server', '--stdio'])
  assert.deepEqual(zcodeSpec?.permissionModes, ['read-only', 'ask', 'workspace-write', 'danger-full-access'])

  const piBin = writeWrapper(ws.binDir, 'pi', 'fake-pi.mjs')
  writeWrapper(ws.binDir, 'muse', 'fake-muse.mjs')
  writeWrapper(ws.binDir, 'zcode', 'fake-zcode.mjs')

  const scan = scanBuiltInEngines({ env: {}, home: ws.homeDir, platform: 'darwin', searchDirs: [ws.binDir] })
  assert.equal(scan.found.has('local-pi'), true)
  assert.equal(scan.found.has('local-muse'), true)
  assert.equal(scan.found.has('local-zcode'), true)

  const authDir = join(ws.homeDir, '.pi', 'agent')
  mkdirSync(authDir, { recursive: true })
  const authPath = join(authDir, 'auth.json')
  writeFileSync(authPath, '{}')
  assert.equal(await probeSignIn(piBin, signedInFor(piSpec, piBin), { home: ws.homeDir, platform: 'darwin' }), null)
  writeFileSync(authPath, JSON.stringify({ anthropic: { type: 'oauth' } }))
  assert.equal(await probeSignIn(piBin, signedInFor(piSpec, piBin), { home: ws.homeDir, platform: 'darwin' }), true)
})

test('PiEngine: model probe, streaming, handled disposition, MCP extension token cleanup, read-only, resume, compact, cancel, crash', async (t) => {
  const ws = makeWorkspace(t)
  writeWrapper(ws.binDir, 'pi', 'fake-pi.mjs')
  const { svc, persisted } = installTestService(t, ws, { readOnlySessions: new Set(['pi-ro']) })

  const list = await svc.freshList('local-pi')
  assert.equal(list.models.length, 2)
  assert.equal(list.models[0].id, 'anthropic/claude-sonnet-4')
  assert.equal(list.models[0].contextWindow, 200000)
  assert.ok(list.models[0].reasoning?.efforts?.some(e => e.id === 'high'))
  assert.equal(list.models[1].reasoning, undefined)

  // Streaming + thinking + usage + session persistence
  const piHist = [
    { role: 'system', content: 'PI_SYS_MARKER' },
    { role: 'user', content: 'hello pi' },
  ]
  const t1 = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    reasoningEffort: 'high',
    sessionId: 'pi-live',
    tools: makeSessionTools(),
    messages: piHist,
  }))
  assert.equal(t1.finish?.reason?.kind, 'stop')
  assert.equal(t1.thought, 'pi-thought')
  assert.equal(t1.text, 'PI_ECHO:hello pi')
  assert.ok(t1.usage?.inputTokens > 0)
  assert.equal(persisted.get('pi-live')?.kind, 'pi')
  assert.ok(persisted.get('pi-live')?.cliSessionId)
  piHist.push({ role: 'assistant', content: t1.text })

  // Handled disposition finishes immediately
  piHist.push({ role: 'user', content: '[HANDLED]' })
  const handled = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-live',
    tools: makeSessionTools(),
    messages: piHist,
  }))
  assert.equal(handled.finish?.reason?.kind, 'stop')
  piHist.push({ role: 'assistant', content: '' })

  // MCP env var is deleted by the extension before child work runs, and system prompt loads
  piHist.push({ role: 'user', content: '[ENV_CHECK]' })
  const envCheck = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-live',
    tools: makeSessionTools(),
    messages: piHist,
  }))
  assert.equal(envCheck.finish?.reason?.kind, 'stop')
  const envMeta = JSON.parse(envCheck.text.replace(/^ENV:/u, ''))
  assert.equal(envMeta.leakedMcpEnv, false)
  assert.equal(envMeta.hasMcpServer, true)
  assert.equal(envMeta.sysHasMarker, true)
  assert.equal(envMeta.model, 'anthropic/claude-sonnet-4')
  assert.equal(envMeta.effort, 'high')
  piHist.push({ role: 'assistant', content: envCheck.text })

  // Real LoopbackMcp tool call round-trip
  piHist.push({ role: 'user', content: '[CALL_MCP omnimux_bot_list_directory {"path":"."}]' })
  const mcp1 = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-live',
    tools: makeSessionTools(),
    messages: piHist,
  }))
  assert.equal(mcp1.finish?.reason?.kind, 'tool-calls')
  assert.equal(mcp1.toolCalls[0].name, 'omnimux_bot_list_directory')
  piHist.push(
    { role: 'assistant', content: [{ type: 'tool-call', id: mcp1.toolCalls[0].id, name: 'omnimux_bot_list_directory', arguments: '{}' }] },
    { role: 'tool', toolCallId: mcp1.toolCalls[0].id, content: 'index.js' },
  )
  const mcp2 = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-live',
    tools: makeSessionTools(),
    messages: piHist,
  }))
  assert.equal(mcp2.finish?.reason?.kind, 'stop')
  assert.equal(mcp2.text, 'PI_MCP:index.js')
  piHist.push({ role: 'assistant', content: mcp2.text })

  // Compact
  const cmp = await svc.localAgentCompact('pi-live')
  assert.equal(cmp.compacted, true)

  // Abort / cancel
  piHist.push({ role: 'user', content: '[SLOW_ABORT]' })
  const ac = new AbortController()
  const abortTimer = setTimeout(() => ac.abort(), 50)
  const aborted = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-live',
    signal: ac.signal,
    tools: makeSessionTools(),
    messages: piHist,
  }))
  clearTimeout(abortTimer)
  assert.equal(aborted.finish?.reason?.kind, 'aborted')

  // Post-abort follow-up turn must not receive stale delta or ABORTED, and clear_queue must precede abort
  piHist.splice(-1, 1, { role: 'user', content: '[ENV_CHECK]' })
  const afterAbort = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-live',
    tools: makeSessionTools(),
    messages: piHist,
  }))
  assert.equal(afterAbort.finish?.reason?.kind, 'stop')
  assert.equal(afterAbort.text.includes('STALE_PI_DELTA'), false)
  const afterMeta = JSON.parse(afterAbort.text.replace(/^ENV:/u, ''))
  assert.deepEqual(afterMeta.cmdLog.slice(0, 2), ['clear_queue', 'abort'])
  const cmpAfter = await svc.localAgentCompact('pi-live')
  assert.equal(cmpAfter.compacted, true)

  // Read-only session passes --tools read,grep,find,ls --no-mcp
  const roCheck = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-ro',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[ENV_CHECK]' }],
  }))
  const roMeta = JSON.parse(roCheck.text.replace(/^ENV:/u, ''))
  assert.equal(roMeta.toolsArg, 'read,grep,find,ls')
  assert.equal(roMeta.hasNoMcp, true)
  assert.equal(roMeta.hasMcpServer, false)

  // Ephemeral purpose / ask passes --no-session and --no-mcp
  const askText = await svc.localAgentAsk({ id: 'b-ask', model: 'local-pi/default' }, 'PI_SYS_MARKER', '[ENV_CHECK]', { route: 'local-pi' })
  const askMeta = JSON.parse(askText.replace(/^ENV:/u, ''))
  assert.equal(askMeta.hasNoSession, true)
  assert.equal(askMeta.hasNoMcp, true)

  // Resume missing -> LOCAL_AGENT_SESSION_LOST
  persisted.set('pi-lost', { route: 'local-pi', kind: 'pi', cliSessionId: 'missing-sess.jsonl' })
  const lostSvc = installLocalAgents({
    ctx: new Context(),
    home: ws.dshHome,
    state: { ...structuredClone(INITIAL_STATE), localAgents: { ...INITIAL_STATE.localAgents, sessions: { 'pi-lost': { route: 'local-pi', kind: 'pi', cliSessionId: 'missing-sess.jsonl' } } } },
    warn: () => {},
    workDirOf: () => ws.workDir,
    readOnly: () => undefined,
  }, { homeDir: ws.homeDir, searchDirs: [ws.binDir], platform: 'darwin' })
  t.after(() => lostSvc.dispose())
  const lostRes = await collectStream(lostSvc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-lost',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: 'hi' }],
  }))
  assert.equal(lostRes.finish?.reason?.failure?.code, 'LOCAL_AGENT_SESSION_LOST')

  // Unexpected exit crash
  const crashRes = await collectStream(svc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-crash',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[EXIT_CRASH]' }],
  }))
  assert.equal(crashRes.finish?.reason?.failure?.code, 'LOCAL_AGENT_EXIT')
})

test('MuseEngine: contributor filter, no duplicate item/completed text, capability-gated MCP, stale approval retry, read-only deny, cancel fallback', async (t) => {
  const ws = makeWorkspace(t)
  writeWrapper(ws.binDir, 'muse', 'fake-muse.mjs')
  const prevStale = process.env.FAKE_MUSE_STALE_APPROVAL_ONCE
  process.env.FAKE_MUSE_STALE_APPROVAL_ONCE = '1'
  t.after(() => {
    if (prevStale === undefined) delete process.env.FAKE_MUSE_STALE_APPROVAL_ONCE
    else process.env.FAKE_MUSE_STALE_APPROVAL_ONCE = prevStale
  })

  const { svc, persisted } = installTestService(t, ws, { readOnlySessions: new Set(['muse-ro']) })

  const list = await svc.freshList('local-muse')
  assert.equal(list.models.length, 1, 'contributor model must be filtered out')
  assert.equal(list.models[0].id, 'muse-pro')
  assert.equal(list.models[0].contextWindow, 256000)
  assert.equal(list.models[0].reasoning?.defaultEffort, 'high')

  // Meta + no duplicate delta/completed echo + contextUsage
  const museHist = [
    { role: 'system', content: 'MUSE_SYS_MARKER' },
    { role: 'user', content: '[META_CHECK]' },
  ]
  const t1 = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    reasoningEffort: 'high',
    sessionId: 'muse-live',
    tools: makeSessionTools(),
    messages: museHist,
  }))
  assert.equal(t1.finish?.reason?.kind, 'stop')
  assert.equal(t1.thought, 'muse-thought')
  assert.equal(t1.text.startsWith('MUSE_META:'), true)
  const meta = JSON.parse(t1.text.replace(/^MUSE_META:/u, ''))
  assert.equal(meta.model, 'muse-pro')
  assert.equal(meta.effort, 'high')
  assert.equal(meta.hasDevPrompt, true)
  assert.equal(meta.hasMcp, true)
  assert.equal(svc.localAgentContext('muse-live')?.used, 4200)
  assert.equal(persisted.get('muse-live')?.kind, 'muse')
  museHist.push({ role: 'assistant', content: t1.text })

  // Real LoopbackMcp tool call round-trip
  museHist.push({ role: 'user', content: '[CALL_MCP omnimux_bot_list_directory {"path":"."}]' })
  const m1 = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-live',
    tools: makeSessionTools(),
    messages: museHist,
  }))
  assert.equal(m1.finish?.reason?.kind, 'tool-calls')
  museHist.push(
    { role: 'assistant', content: [{ type: 'tool-call', id: m1.toolCalls[0].id, name: 'omnimux_bot_list_directory', arguments: '{}' }] },
    { role: 'tool', toolCallId: m1.toolCalls[0].id, content: 'README.md' },
  )
  const m2 = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-live',
    tools: makeSessionTools(),
    messages: museHist,
  }))
  assert.equal(m2.finish?.reason?.kind, 'stop')
  assert.equal(m2.text, 'MUSE_MCP:README.md')
  museHist.push({ role: 'assistant', content: m2.text })

  // Approval bridge with stale requirementId retry
  museHist.push({ role: 'user', content: '[NEED_PERMISSION echo hi]' })
  const p1 = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-live',
    tools: makeSessionTools(),
    messages: museHist,
  }))
  assert.equal(p1.finish?.reason?.kind, 'tool-calls')
  assert.equal(p1.toolCalls[0].name, 'omnimux_bot_approve_cli_action')
  museHist.push(
    { role: 'assistant', content: [{ type: 'tool-call', id: p1.toolCalls[0].id, name: 'omnimux_bot_approve_cli_action', arguments: p1.toolCalls[0].arguments }] },
    { role: 'tool', toolCallId: p1.toolCalls[0].id, content: JSON.stringify({ decision: 'allow' }) },
  )
  const p2 = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-live',
    tools: makeSessionTools(),
    messages: museHist,
  }))
  assert.equal(p2.finish?.reason?.kind, 'stop')
  assert.equal(p2.text, 'MUSE_PERM:allow_once@2', 'approval/decide must retry once with fresh requirementId')
  museHist.push({ role: 'assistant', content: p2.text })

  // Read-only auto-denies approval without surfacing approval tool call
  const roPerm = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-ro',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[NEED_PERMISSION rm -rf x]' }],
  }))
  assert.equal(roPerm.toolCalls.length, 0)
  assert.equal(roPerm.text, 'MUSE_PERM:deny@2')

  // userInput/requested is auto-cancelled so headless bots never hang
  museHist.push({ role: 'user', content: '[USER_INPUT_TEST]' })
  const uiRes = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-live',
    tools: makeSessionTools(),
    messages: museHist,
  }))
  assert.equal(uiRes.text, 'MUSE_UI_CANCELLED:ui-1')
  museHist.push({ role: 'assistant', content: uiRes.text })

  // turn/interrupt -> turn/cancel fallback
  museHist.push({ role: 'user', content: '[FORCE_CANCEL_FALLBACK]' })
  const acMuse = new AbortController()
  const cancelTimer = setTimeout(() => acMuse.abort(), 50)
  const cancelledMuse = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-live',
    signal: acMuse.signal,
    tools: makeSessionTools(),
    messages: museHist,
  }))
  clearTimeout(cancelTimer)
  assert.equal(cancelledMuse.finish?.reason?.kind, 'aborted')

  // Post-cancel follow-up turn must not receive stale delta or buffered ABORTED
  museHist.splice(-1, 1, { role: 'user', content: 'after-cancel' })
  const afterMuse = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-live',
    tools: makeSessionTools(),
    messages: museHist,
  }))
  assert.equal(afterMuse.finish?.reason?.kind, 'stop')
  assert.equal(afterMuse.text, 'MUSE_ECHO:after-cancel')

  // Compact
  const cmp = await svc.localAgentCompact('muse-live')
  assert.equal(cmp.compacted, true)

  // Resume missing -> LOCAL_AGENT_SESSION_LOST
  const lostSvc = installLocalAgents({
    ctx: new Context(),
    home: ws.dshHome,
    state: { ...structuredClone(INITIAL_STATE), localAgents: { ...INITIAL_STATE.localAgents, sessions: { 'muse-lost': { route: 'local-muse', kind: 'muse', cliSessionId: 'missing-sess' } } } },
    warn: () => {},
    workDirOf: () => ws.workDir,
    readOnly: () => undefined,
  }, { homeDir: ws.homeDir, searchDirs: [ws.binDir], platform: 'darwin' })
  t.after(() => lostSvc.dispose())
  const lostRes = await collectStream(lostSvc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-lost',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: 'hi' }],
  }))
  assert.equal(lostRes.finish?.reason?.failure?.code, 'LOCAL_AGENT_SESSION_LOST')

  // sessionMcp capability absent -> config omits mcpServers
  process.env.FAKE_MUSE_NO_SESSION_MCP = '1'
  t.after(() => { delete process.env.FAKE_MUSE_NO_SESSION_MCP })
  const noMcpRes = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-nomcp',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[META_CHECK]' }],
  }))
  const noMcpMeta = JSON.parse(noMcpRes.text.replace(/^MUSE_META:/u, ''))
  assert.equal(noMcpMeta.hasMcp, false)

  // Crash
  const crashRes = await collectStream(svc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-crash',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[EXIT_CRASH]' }],
  }))
  assert.equal(crashRes.finish?.reason?.failure?.code, 'LOCAL_AGENT_EXIT')
})

test('ZcodeEngine: scratch probe storage isolation, env allowlist stripping, MCP, duplicate requestId dedupe, read-only deny, stop, crash', async (t) => {
  const ws = makeWorkspace(t)
  writeWrapper(ws.binDir, 'zcode', 'fake-zcode.mjs')
  const prevUnsafe = process.env.ZCODE_UNSAFE_DESKTOP_TOKEN
  const prevSafe = process.env.ZCODE_BASE_URL
  process.env.ZCODE_UNSAFE_DESKTOP_TOKEN = 'must-not-leak'
  process.env.ZCODE_BASE_URL = 'https://safe.example'
  t.after(() => {
    if (prevUnsafe === undefined) delete process.env.ZCODE_UNSAFE_DESKTOP_TOKEN
    else process.env.ZCODE_UNSAFE_DESKTOP_TOKEN = prevUnsafe
    if (prevSafe === undefined) delete process.env.ZCODE_BASE_URL
    else process.env.ZCODE_BASE_URL = prevSafe
  })

  const capturedProbeEnvs = []
  const spySpawn = (file, args, opts) => {
    if (opts?.env?.ZCODE_STORAGE_DIR) capturedProbeEnvs.push({ storageDir: opts.env.ZCODE_STORAGE_DIR, dbPath: opts.env.ZCODE_SESSION_DB_PATH, unsafeLeaked: Boolean(opts.env.ZCODE_UNSAFE_DESKTOP_TOKEN) })
    return spawn(file, args, opts)
  }
  const { svc, persisted } = installTestService(t, ws, { readOnlySessions: new Set(['zc-ro']), spawnChild: spySpawn })

  const list = await svc.freshList('local-zcode')
  assert.equal(list.models.length, 2)
  assert.equal(list.models[0].id, 'zai/glm-5')
  assert.equal(list.models[0].reasoning?.defaultEffort, 'medium')
  assert.ok(capturedProbeEnvs.length >= 1)
  assert.equal(capturedProbeEnvs[0].unsafeLeaked, false)
  assert.ok(capturedProbeEnvs[0].storageDir.includes('omb-zcode-probe-'))
  assert.equal(capturedProbeEnvs[0].dbPath, join(capturedProbeEnvs[0].storageDir, 'db.sqlite'))
  assert.equal(existsSync(capturedProbeEnvs[0].storageDir), false, 'ZCode scratch probe dir must be removed after freshList')

  // Unsafe env stripped, safe allowlist kept, reasoning + text streamed, context tracked
  const zcHist = [
    { role: 'system', content: 'ZC_SYS_MARKER' },
    { role: 'user', content: '[ENV_CHECK]' },
  ]
  const envCheck = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    reasoningEffort: 'high',
    sessionId: 'zc-live',
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  assert.equal(envCheck.finish?.reason?.kind, 'stop')
  const meta = JSON.parse(envCheck.text.replace(/^ZC_ENV:/u, ''))
  assert.equal(meta.unsafeLeaked, false)
  assert.equal(meta.safeKept, 'https://safe.example')
  assert.equal(meta.hasMcp, true)
  assert.equal(meta.mode, 'edit')
  assert.equal(meta.planEnabled, false)
  assert.equal(persisted.get('zc-live')?.kind, 'zcode')
  zcHist.push({ role: 'assistant', content: envCheck.text })

  // Echo + reasoning + stateUpdated context
  zcHist.push({ role: 'user', content: 'ping zcode' })
  const echo = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-live',
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  assert.equal(echo.finish?.reason?.kind, 'stop')
  assert.equal(echo.thought, 'zc-thought')
  assert.equal(echo.text, 'ZC_ECHO:ping zcode')
  assert.equal(svc.localAgentContext('zc-live')?.used, 3100)
  assert.equal(svc.localAgentContext('zc-live')?.size, 128000)
  zcHist.push({ role: 'assistant', content: echo.text })

  // Real LoopbackMcp tool call round-trip
  zcHist.push({ role: 'user', content: '[CALL_MCP omnimux_bot_list_directory {"path":"."}]' })
  const m1 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-live',
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  assert.equal(m1.finish?.reason?.kind, 'tool-calls')
  zcHist.push(
    { role: 'assistant', content: [{ type: 'tool-call', id: m1.toolCalls[0].id, name: 'omnimux_bot_list_directory', arguments: '{}' }] },
    { role: 'tool', toolCallId: m1.toolCalls[0].id, content: 'zcode.js' },
  )
  const m2 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-live',
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  assert.equal(m2.finish?.reason?.kind, 'stop')
  assert.equal(m2.text, 'ZC_MCP:zcode.js')
  zcHist.push({ role: 'assistant', content: m2.text })

  // Duplicate requestId re-announcements collapse into ONE approval tool call and settle BOTH frames
  zcHist.push({ role: 'user', content: '[NEED_PERMISSION write file]' })
  const p1 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-live',
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  assert.equal(p1.finish?.reason?.kind, 'tool-calls')
  assert.equal(p1.toolCalls.length, 1)
  assert.equal(p1.toolCalls[0].name, 'omnimux_bot_approve_cli_action')
  zcHist.push(
    { role: 'assistant', content: [{ type: 'tool-call', id: p1.toolCalls[0].id, name: 'omnimux_bot_approve_cli_action', arguments: p1.toolCalls[0].arguments }] },
    { role: 'tool', toolCallId: p1.toolCalls[0].id, content: JSON.stringify({ decision: 'allow' }) },
  )
  const p2 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-live',
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  assert.equal(p2.finish?.reason?.kind, 'stop')
  assert.equal(p2.text, 'ZC_PERM:allow/allow')
  zcHist.push({ role: 'assistant', content: p2.text })

  // Read-only sets build + planEnabled and auto-denies both permission frames
  const zcRoHist = [{ role: 'user', content: '[ENV_CHECK]' }]
  const roEnv = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-ro',
    tools: makeSessionTools(),
    messages: zcRoHist,
  }))
  const roMeta = JSON.parse(roEnv.text.replace(/^ZC_ENV:/u, ''))
  assert.equal(roMeta.mode, 'build')
  assert.equal(roMeta.planEnabled, true)
  zcRoHist.push({ role: 'assistant', content: roEnv.text }, { role: 'user', content: '[NEED_PERMISSION write file]' })

  const roPerm = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-ro',
    tools: makeSessionTools(),
    messages: zcRoHist,
  }))
  assert.equal(roPerm.toolCalls.length, 0)
  assert.equal(roPerm.text, 'ZC_PERM:deny/deny')

  // Compact
  const cmp = await svc.localAgentCompact('zc-live')
  assert.equal(cmp.compacted, true)

  // Cancel / stop
  zcHist.push({ role: 'user', content: '[WAIT_STOP]' })
  const ac = new AbortController()
  const stopTimer = setTimeout(() => ac.abort(), 50)
  const stopped = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-live',
    signal: ac.signal,
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  clearTimeout(stopTimer)
  assert.equal(stopped.finish?.reason?.kind, 'aborted')

  // Post-stop follow-up turn must not receive stale delta or buffered ABORTED
  zcHist.splice(-1, 1, { role: 'user', content: 'after-stop' })
  const afterStop = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-live',
    tools: makeSessionTools(),
    messages: zcHist,
  }))
  assert.equal(afterStop.finish?.reason?.kind, 'stop')
  assert.equal(afterStop.text, 'ZC_ECHO:after-stop')
  const cmpAfterStop = await svc.localAgentCompact('zc-live')
  assert.equal(cmpAfterStop.compacted, true)

  // Resume missing -> LOCAL_AGENT_SESSION_LOST
  const lostSvc = installLocalAgents({
    ctx: new Context(),
    home: ws.dshHome,
    state: { ...structuredClone(INITIAL_STATE), localAgents: { ...INITIAL_STATE.localAgents, sessions: { 'zc-lost': { route: 'local-zcode', kind: 'zcode', cliSessionId: 'missing-sess' } } } },
    warn: () => {},
    workDirOf: () => ws.workDir,
    readOnly: () => undefined,
  }, { homeDir: ws.homeDir, searchDirs: [ws.binDir], platform: 'darwin' })
  t.after(() => lostSvc.dispose())
  const lostRes = await collectStream(lostSvc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-lost',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: 'hi' }],
  }))
  assert.equal(lostRes.finish?.reason?.failure?.code, 'LOCAL_AGENT_SESSION_LOST')

  // Crash
  const crashRes = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-crash',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[EXIT_CRASH]' }],
  }))
  assert.equal(crashRes.finish?.reason?.failure?.code, 'LOCAL_AGENT_EXIT')
})

test('Phase 2 regressions: failed open() disposes child, Pi sandbox/readOnly enforced, ZCode reasoning retry, Muse stale retry bounded', async (t) => {
  const ws = makeWorkspace(t)
  writeWrapper(ws.binDir, 'pi', 'fake-pi.mjs')
  writeWrapper(ws.binDir, 'muse', 'fake-muse.mjs')
  writeWrapper(ws.binDir, 'zcode', 'fake-zcode.mjs')

  const waitChildExit = async (child) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return true
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(child.exitCode !== null || child.signalCode !== null), 600)
      timer.unref?.()
      child.once('close', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
  }

  // Blocker 1: non-SESSION_LOST failure during open() must dispose child (no orphan) and allow clean retry
  const museFailFile = join(ws.root, 'muse-fail-once')
  const zcFailFile = join(ws.root, 'zc-fail-once')
  const spawnedChildren = []
  const spySpawn = (file, args, opts) => {
    const child = spawn(file, args, opts)
    spawnedChildren.push(child)
    return child
  }
  const setEnvTemp = (key, value) => {
    const prev = new Map(Object.entries(process.env)).get(key)
    const envObj = process.env
    if (key === 'FAKE_MUSE_FAIL_OPEN_FILE') envObj.FAKE_MUSE_FAIL_OPEN_FILE = value
    else if (key === 'FAKE_ZCODE_FAIL_OPEN_FILE') envObj.FAKE_ZCODE_FAIL_OPEN_FILE = value
    else if (key === 'FAKE_ZCODE_REQUIRE_REASONING') envObj.FAKE_ZCODE_REQUIRE_REASONING = value
    else if (key === 'FAKE_MUSE_STALE_APPROVAL_ALWAYS') envObj.FAKE_MUSE_STALE_APPROVAL_ALWAYS = value
    t.after(() => {
      if (key === 'FAKE_MUSE_FAIL_OPEN_FILE') {
        if (prev === undefined) delete envObj.FAKE_MUSE_FAIL_OPEN_FILE
        else envObj.FAKE_MUSE_FAIL_OPEN_FILE = prev
      } else if (key === 'FAKE_ZCODE_FAIL_OPEN_FILE') {
        if (prev === undefined) delete envObj.FAKE_ZCODE_FAIL_OPEN_FILE
        else envObj.FAKE_ZCODE_FAIL_OPEN_FILE = prev
      } else if (key === 'FAKE_ZCODE_REQUIRE_REASONING') {
        if (prev === undefined) delete envObj.FAKE_ZCODE_REQUIRE_REASONING
        else envObj.FAKE_ZCODE_REQUIRE_REASONING = prev
      } else if (key === 'FAKE_MUSE_STALE_APPROVAL_ALWAYS') {
        if (prev === undefined) delete envObj.FAKE_MUSE_STALE_APPROVAL_ALWAYS
        else envObj.FAKE_MUSE_STALE_APPROVAL_ALWAYS = prev
      }
    })
  }
  setEnvTemp('FAKE_MUSE_FAIL_OPEN_FILE', museFailFile)
  setEnvTemp('FAKE_ZCODE_FAIL_OPEN_FILE', zcFailFile)
  setEnvTemp('FAKE_ZCODE_REQUIRE_REASONING', '1')
  const { svc: retrySvc } = installTestService(t, ws, {
    spawnChild: spySpawn,
  })

  const museFail = await collectStream(retrySvc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-retry-open',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: 'hi' }],
  }))
  assert.equal(museFail.finish?.reason?.kind, 'error')
  assert.equal(spawnedChildren.length, 1)
  assert.equal(await waitChildExit(spawnedChildren[0]), true, 'failed Muse open() child must exit')
  const museRetry = await collectStream(retrySvc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-retry-open',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: 'retry-ok' }],
  }))
  assert.equal(museRetry.finish?.reason?.kind, 'stop')
  assert.equal(museRetry.text, 'MUSE_ECHO:retry-ok')

  const beforeZcCount = spawnedChildren.length
  const zcFail = await collectStream(retrySvc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-retry-open',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: 'hi' }],
  }))
  assert.equal(zcFail.finish?.reason?.kind, 'error')
  assert.equal(spawnedChildren.length, beforeZcCount + 1)
  assert.equal(await waitChildExit(spawnedChildren[beforeZcCount]), true, 'failed ZCode open() child must exit')
  // Retry also verifies FAKE_ZCODE_REQUIRE_REASONING=1 1-shot retry on session/create
  const zcRetry = await collectStream(retrySvc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-retry-open',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: 'zc-retry-ok' }],
  }))
  assert.equal(zcRetry.finish?.reason?.kind, 'stop')
  assert.equal(zcRetry.text, 'ZC_ECHO:zc-retry-ok')
})

test('Phase 2 regression: Pi read-only enforced via sandboxPolicy and rt.readOnly(), Muse stale approval bounded', async (t) => {
  const ws = makeWorkspace(t)
  writeWrapper(ws.binDir, 'pi', 'fake-pi.mjs')
  writeWrapper(ws.binDir, 'muse', 'fake-muse.mjs')

  // Blocker 2: Pi read-only enforced via rt.readOnly() and sandboxPolicy even when bot.permission is unset
  const roCtx = new Context()
  const origGet = roCtx.get.bind(roCtx)
  roCtx.get = (name) => (name === 'sandboxPolicy' ? { resolve: () => ({ mode: 'read-only' }) } : origGet(name))
  const sandboxSvc = installLocalAgents({
    ctx: roCtx,
    home: ws.dshHome,
    state: structuredClone(INITIAL_STATE),
    warn: () => {},
    workDirOf: () => ws.workDir,
    readOnly: () => undefined,
  }, { homeDir: ws.homeDir, searchDirs: [ws.binDir], platform: 'darwin' })
  t.after(() => sandboxSvc.dispose())
  const sbRes = await collectStream(sandboxSvc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-sandbox-ro',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[ENV_CHECK]' }],
  }))
  const sbMeta = JSON.parse(sbRes.text.replace(/^ENV:/u, ''))
  assert.equal(sbMeta.toolsArg, 'read,grep,find,ls')
  assert.equal(sbMeta.hasNoMcp, true)
  assert.equal(sbMeta.hasMcpServer, false)

  const rtRoSvc = installLocalAgents({
    ctx: new Context(),
    home: ws.dshHome,
    state: structuredClone(INITIAL_STATE),
    warn: () => {},
    workDirOf: () => ws.workDir,
    readOnly: () => 'plan',
  }, { homeDir: ws.homeDir, searchDirs: [ws.binDir], platform: 'darwin' })
  t.after(() => rtRoSvc.dispose())
  const rtRoRes = await collectStream(rtRoSvc.adapter.stream({
    provider: 'local-pi',
    model: 'anthropic/claude-sonnet-4',
    sessionId: 'pi-rt-ro',
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[ENV_CHECK]' }],
  }))
  const rtRoMeta = JSON.parse(rtRoRes.text.replace(/^ENV:/u, ''))
  assert.equal(rtRoMeta.toolsArg, 'read,grep,find,ls')
  assert.equal(rtRoMeta.hasNoMcp, true)
  assert.equal(rtRoMeta.hasMcpServer, false)

  // Muse stale approval error repeated forever must stop after 1 retry (2 total approval/decide calls)
  const approvalAttempts = []
  const staleAc = new AbortController()
  let settleTimer = null
  const staleSpySpawn = (file, args, opts) => {
    const child = spawn(file, args, opts)
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/u)) {
        if (line.startsWith('MUSE_APPROVAL_ATTEMPT:')) {
          approvalAttempts.push(line)
          if (approvalAttempts.length === 2 && !settleTimer) {
            settleTimer = setTimeout(() => staleAc.abort(), 150)
            settleTimer.unref?.()
          }
        }
      }
    })
    return child
  }
  const prevStaleAlways = process.env.FAKE_MUSE_STALE_APPROVAL_ALWAYS
  process.env.FAKE_MUSE_STALE_APPROVAL_ALWAYS = '1'
  t.after(() => {
    if (prevStaleAlways === undefined) delete process.env.FAKE_MUSE_STALE_APPROVAL_ALWAYS
    else process.env.FAKE_MUSE_STALE_APPROVAL_ALWAYS = prevStaleAlways
  })
  const staleSvc = installLocalAgents({
    ctx: new Context(),
    home: ws.dshHome,
    state: structuredClone(INITIAL_STATE),
    warn: () => {},
    workDirOf: () => ws.workDir,
    readOnly: () => undefined,
    ownerOf: () => ({ bot: { id: 'b-ro', permission: 'read-only' } }),
  }, {
    homeDir: ws.homeDir,
    searchDirs: [ws.binDir],
    platform: 'darwin',
    spawnChild: staleSpySpawn,
  })
  t.after(() => staleSvc.dispose())
  // Pull stream with abort signal so test doesn't wait forever (server never completes turn on double error)
  const staleSafetyTimer = setTimeout(() => staleAc.abort(), 5_000)
  staleSafetyTimer.unref?.()
  await collectStream(staleSvc.adapter.stream({
    provider: 'local-muse',
    model: 'muse-pro',
    sessionId: 'muse-stale-cap',
    signal: staleAc.signal,
    tools: makeSessionTools(),
    messages: [{ role: 'user', content: '[NEED_PERMISSION echo blocked]' }],
  }))
  clearTimeout(staleSafetyTimer)
  if (settleTimer) clearTimeout(settleTimer)
  assert.equal(approvalAttempts.length, 2, 'Muse approval/decide must stop after 1 retry on repeated stale errors')
})

test('Phase 2 regression: PiEngine.dispose() aborts in-flight listModels() and terminates probe child', async (t) => {
  const ws = makeWorkspace(t)
  const hangScript = join(ws.binDir, 'pi-hang.mjs')
  writeFileSync(
    hangScript,
    [
      'process.stdin.setEncoding("utf8")',
      'let buf = ""',
      'process.stdin.on("data", (chunk) => {',
      '  buf += chunk',
      '  if (buf.includes("get_available_models")) process.stderr.write("PROBE_READY\\n")',
      '})',
      'setInterval(() => {}, 10_000)',
      '',
    ].join('\n'),
    'utf8',
  )
  const hangBin = join(ws.binDir, 'pi-hang')
  writeFileSync(hangBin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(hangScript)} "$@"\n`, { mode: 0o755 })
  chmodSync(hangBin, 0o755)

  let probeChild = null
  let markReady = null
  const ready = new Promise((resolve) => { markReady = resolve })
  const eng = new PiEngine({ id: 'local-pi', name: 'Pi Probe', args: [] }, hangBin, {
    isProbe: true,
    spawnChild(file, args, opts) {
      const child = spawn(file, args, opts)
      probeChild = child
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk) => {
        if (String(chunk).includes('PROBE_READY')) markReady?.()
      })
      return child
    },
  })
  t.after(() => {
    eng.dispose()
    if (probeChild && probeChild.exitCode === null && probeChild.signalCode === null) {
      try { probeChild.kill('SIGKILL') } catch { /* already gone */ }
    }
  })

  const settled = eng.listModels({}).then(
    () => ({ ok: true }),
    err => ({ ok: false, message: err?.message ?? String(err) }),
  )
  let readyTimer
  try {
    await Promise.race([
      ready,
      new Promise((_, reject) => {
        readyTimer = setTimeout(() => reject(new Error('probe did not become ready')), 4_000)
        readyTimer.unref?.()
      }),
    ])
  } finally {
    if (readyTimer) clearTimeout(readyTimer)
  }
  assert.ok(probeChild && probeChild.exitCode === null && probeChild.signalCode === null, 'Pi probe child must be running before dispose')

  eng.dispose()
  let outcomeTimer
  let outcome
  try {
    outcome = await Promise.race([
      settled,
      new Promise((resolve) => {
        outcomeTimer = setTimeout(() => resolve({ timeout: true }), 1_500)
        outcomeTimer.unref?.()
      }),
    ])
  } finally {
    if (outcomeTimer) clearTimeout(outcomeTimer)
  }
  assert.equal(outcome.timeout, undefined, 'PiEngine.listModels() must settle promptly after dispose()')
  assert.equal(outcome.ok, false)
  assert.match(outcome.message, /abort/i)

  const exited = probeChild.exitCode !== null || probeChild.signalCode !== null
    ? true
    : await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(probeChild.exitCode !== null || probeChild.signalCode !== null), 1_000)
        timer.unref?.()
        probeChild.once('close', () => {
          clearTimeout(timer)
          resolve(true)
        })
      })
  assert.equal(exited, true, 'Pi probe child must exit after dispose()')
})

test('Phase 2 regression: ZcodeEngine caches settled permission requestId so late duplicate frames do not re-prompt', async (t) => {
  const ws = makeWorkspace(t)
  writeWrapper(ws.binDir, 'zcode', 'fake-zcode.mjs')
  const { svc } = installTestService(t, ws)

  const hist = [{ role: 'user', content: '[NEED_PERMISSION_LATE_DUP write file]' }]
  const p1 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-late-dup',
    tools: makeSessionTools(),
    messages: hist,
  }))
  assert.equal(p1.finish?.reason?.kind, 'tool-calls')
  assert.equal(p1.toolCalls.length, 1)
  assert.equal(p1.toolCalls[0].name, 'omnimux_bot_approve_cli_action')
  hist.push(
    { role: 'assistant', content: [{ type: 'tool-call', id: p1.toolCalls[0].id, name: 'omnimux_bot_approve_cli_action', arguments: p1.toolCalls[0].arguments }] },
    { role: 'tool', toolCallId: p1.toolCalls[0].id, content: JSON.stringify({ decision: 'allow' }) },
  )
  const p2 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-late-dup',
    tools: makeSessionTools(),
    messages: hist,
  }))
  assert.equal(p2.finish?.reason?.kind, 'stop')
  assert.equal(p2.text, 'ZC_LATE_PERM:allow/allow')
  hist.push({ role: 'assistant', content: p2.text })

  // Distinct requestId in the same session must still prompt once and settle cleanly
  hist.push({ role: 'user', content: '[NEED_PERMISSION write file]' })
  const d1 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-late-dup',
    tools: makeSessionTools(),
    messages: hist,
  }))
  assert.equal(d1.finish?.reason?.kind, 'tool-calls')
  assert.equal(d1.toolCalls.length, 1)
  assert.equal(d1.toolCalls[0].name, 'omnimux_bot_approve_cli_action')
  hist.push(
    { role: 'assistant', content: [{ type: 'tool-call', id: d1.toolCalls[0].id, name: 'omnimux_bot_approve_cli_action', arguments: d1.toolCalls[0].arguments }] },
    { role: 'tool', toolCallId: d1.toolCalls[0].id, content: JSON.stringify({ decision: 'allow' }) },
  )
  const d2 = await collectStream(svc.adapter.stream({
    provider: 'local-zcode',
    model: 'zai/glm-5',
    sessionId: 'zc-late-dup',
    tools: makeSessionTools(),
    messages: hist,
  }))
  assert.equal(d2.finish?.reason?.kind, 'stop')
  assert.equal(d2.text, 'ZC_PERM:allow/allow')
})
