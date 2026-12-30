import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { createBotRuntime } from './index.js'
import {
  assertSafeEnvVar,
  checkEnvProfile,
  renderRuntimeEnvContext,
  validateEnvProfile,
} from './runtime-env.js'

test('assertSafeEnvVar and validateEnvProfile reject secret keys, reserved keys, secret values, and shell-unsafe probes', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-env-val-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  mkdirSync(dshHome, { recursive: true })

  // Secret-like keys refused
  assert.throws(() => assertSafeEnvVar('OPENAI_API_KEY', 'placeholder'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('MY_AUTH_TOKEN', 'abc'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('DB_PASSWORD', 'abc'), { code: 'forbidden' })

  // Reserved host variables refused
  assert.throws(() => assertSafeEnvVar('DSH_HOME', '/tmp'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('OMNIMUX_SECRET', '1'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('LD_PRELOAD', '/lib/x.so'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('DYLD_INSERT_LIBRARIES', '/lib/x.dylib'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('PATH', '/bin'), { code: 'forbidden' })

  // Secret-like values refused even with benign key name
  assert.throws(() => assertSafeEnvVar('CUSTOM_SETTING', 'sk-proj1234567890abcdefghijklmnop'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('SERVICE_URL', 'https://user:supersecret@example.com'), { code: 'forbidden' })

  // Valid non-secret env var accepted
  assert.deepEqual(assertSafeEnvVar('RENDER_PROFILE', 'studio'), ['RENDER_PROFILE', 'studio'])

  // Guarded pathPrepend and path_exists refused at validation time
  await assert.rejects(
    () => validateEnvProfile({ id: 'bad-path', name: 'Bad', pathPrepend: [dshHome] }, { dataRoots: [dshHome] }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => validateEnvProfile({ id: 'bad-exists', name: 'Bad', probes: [{ id: 'p1', kind: 'path_exists', path: dshHome }] }, { dataRoots: [dshHome] }),
    { code: 'forbidden' },
  )
  // pathPrepend containing PATH delimiter and __proto__ env key refused
  await assert.rejects(
    () => validateEnvProfile({ id: 'delim-path', name: 'Bad', pathPrepend: [`${rootDir}:/bin`] }, { dataRoots: [dshHome] }),
    { code: 'invalid' },
  )
  assert.throws(() => assertSafeEnvVar('__proto__', 'x'), { code: 'invalid' })
  assert.throws(() => assertSafeEnvVar('PYTHONPATH', '/tmp'), { code: 'forbidden' })
  assert.throws(() => assertSafeEnvVar('DATABASE_URL', 'postgres://u:p@h/db'), { code: 'forbidden' })
  // Binary probe abuse (shells, interpreters, env dumpers, arbitrary versionArgs) refused
  await assert.rejects(
    () => validateEnvProfile({ id: 'sh-exec', name: 'Bad', probes: [{ id: 'p', kind: 'binary', target: '/bin/sh', versionArgs: ['-c', 'id'] }] }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => validateEnvProfile({ id: 'cat-exec', name: 'Bad', probes: [{ id: 'p', kind: 'binary', target: 'cat', versionArgs: ['--version'] }] }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => validateEnvProfile({ id: 'arg-exec', name: 'Bad', probes: [{ id: 'p', kind: 'binary', target: 'demo-tool', versionArgs: ['-c', 'id'] }] }),
    { code: 'invalid' },
  )
  await assert.rejects(
    () => validateEnvProfile({
      id: 'arg-overflow',
      name: 'Bad',
      probes: [{ id: 'p', kind: 'binary', target: 'demo-tool', versionArgs: ['-v', '-V', '--help', '-h', 'version', '--version', '-c'] }],
    }),
    { code: 'invalid' },
  )
  await assert.rejects(
    () => validateEnvProfile({ id: 'proto-probe', name: 'Bad', probes: [{ id: '__proto__', kind: 'path_exists', path: rootDir }] }, { dataRoots: [dshHome] }),
    { code: 'invalid' },
  )

  // Unsupported raw shell probe refused
  await assert.rejects(
    () => validateEnvProfile({
      id: 'bad-probe',
      name: 'Bad',
      probes: [{ id: 'p1', kind: 'shell', cmd: 'echo hi' }],
    }),
    { code: 'invalid' },
  )

  // Invalid Python module expression (shell injection attempt) refused
  await assert.rejects(
    () => validateEnvProfile({
      id: 'bad-py',
      name: 'Bad',
      probes: [{ id: 'p1', kind: 'python_module', module: 'os; system("id")' }],
    }),
    { code: 'invalid' },
  )

  // Private Bot and archive directories refused by validateEnvProfile (no existence oracle)
  const privDir = join(rootDir, 'priv-bot')
  mkdirSync(privDir, { recursive: true })
  const privacyOpts = { bots: { 'b-priv': { id: 'b-priv', private: true, workDir: privDir } }, privateArchives: [] }
  await assert.rejects(
    () => validateEnvProfile({ id: 'priv-path', name: 'Bad', pathPrepend: [privDir] }, { dataRoots: [dshHome], ...privacyOpts }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => validateEnvProfile({ id: 'priv-exists', name: 'Bad', probes: [{ id: 'p1', kind: 'path_exists', path: join(privDir, 'secret.txt') }] }, { dataRoots: [dshHome], ...privacyOpts }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => validateEnvProfile({ id: 'priv-bin', name: 'Bad', probes: [{ id: 'p1', kind: 'binary', target: join(privDir, 'tool') }] }, { dataRoots: [dshHome], ...privacyOpts }),
    { code: 'forbidden' },
  )
  const snakeProfile = await validateEnvProfile({
    id: 'snake-env',
    name: 'Snake Case',
    probes: [
      { id: 'b1', kind: 'binary', target: 'demo-tool', version_args: ['-v'], expected_substr: 'v' },
      { id: 'p1', kind: 'python_module', python_path: 'python3', module: 'json' },
      { id: 'd1', kind: 'path_exists', path: dshHome, entry_type: 'dir' },
    ],
  }, { dataRoots: [join(rootDir, 'other-data')] })
  assert.deepEqual(snakeProfile.probes[0].versionArgs, ['-v'])
  assert.equal(snakeProfile.probes[0].expectedSubstr, 'v')
  assert.equal(snakeProfile.probes[1].pythonPath, 'python3')
  assert.equal(snakeProfile.probes[2].entryType, 'dir')
  const guardedAtCheck = await checkEnvProfile(
    { id: 'priv-check', name: 'PrivCheck', pathPrepend: [], envVars: {}, probes: [{ id: 'p1', label: 'p1', kind: 'path_exists', path: join(privDir, 'secret.txt'), entryType: 'file' }] },
    { dataRoots: [dshHome], ...privacyOpts },
  )
  assert.equal(guardedAtCheck.probes[0].status, 'guarded')
})

test('checkEnvProfile distinguishes healthy binary, broken symlink, non-executable, failing wrapper, version mismatch, python_module, and path_exists without a shell', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-env-chk-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const binDir = join(rootDir, 'bin')
  const dataDir = join(rootDir, 'assets')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(binDir, { recursive: true })
  mkdirSync(dataDir, { recursive: true })

  // Healthy executable
  const goodBin = join(binDir, 'tool-ok')
  writeFileSync(goodBin, '#!/bin/sh\necho "RenderCLI 4.5.3 LTS"\n', 'utf8')
  chmodSync(goodBin, 0o755)

  // Broken symlink executable
  const brokenLink = join(binDir, 'tool-broken')
  symlinkSync(join(rootDir, 'deleted-app-binary'), brokenLink)

  // Non-executable file
  const noExec = join(binDir, 'tool-noexec')
  writeFileSync(noExec, '#!/bin/sh\necho nope\n', 'utf8')
  chmodSync(noExec, 0o644)

  // Failing wrapper script that leaks a secret token in stderr (must be scrubbed)
  const badWrapper = join(binDir, 'tool-fail')
  writeFileSync(badWrapper, '#!/bin/sh\necho "boom sk-test1234567890abcdefghij" >&2\nexit 2\n', 'utf8')
  chmodSync(badWrapper, 0o755)

  // Fake python3 script verifying -E -s flags and symlink argv[0] preservation
  const fakePy = join(binDir, 'fake-python')
  writeFileSync(
    fakePy,
    '#!/bin/sh\nif [ "$1" = "-E" ] && [ "$2" = "-s" ] && [ "$3" = "-c" ]; then\n  if [ "$5" = "scene_core" ]; then echo "1.8.0 argv0=$0"; exit 0; fi\n  echo "ModuleNotFoundError: $5" >&2; exit 1\nfi\necho "missing isolation flags" >&2; exit 2\n',
    'utf8',
  )
  chmodSync(fakePy, 0o755)
  const venvDir = join(rootDir, 'venv', 'bin')
  mkdirSync(venvDir, { recursive: true })
  const venvPyLink = join(venvDir, 'python')
  symlinkSync(fakePy, venvPyLink)

  // Broken symlink pointing into a private Bot folder must report guarded (no existence oracle)
  const privProbeDir = join(rootDir, 'priv-probe-target')
  mkdirSync(privProbeDir, { recursive: true })
  const privBrokenLink = join(binDir, 'priv-broken-link')
  symlinkSync(join(privProbeDir, 'missing-secret-file'), privBrokenLink)

  // Symlink masquerading as a benign binary name pointing to /bin/sh must be refused
  const sneakySh = join(binDir, 'innocent-tool')
  symlinkSync('/bin/sh', sneakySh)

  const profile = await validateEnvProfile({
    id: 'render-env',
    name: '3D Render Environment',
    pathPrepend: [binDir],
    envVars: { RENDER_MODE: 'studio' },
    probes: [
      { id: 'ok-bin', kind: 'binary', target: 'tool-ok', expectedSubstr: '4.5.3' },
      { id: 'mismatch-bin', kind: 'binary', target: 'tool-ok', expectedSubstr: '9.9.9' },
      { id: 'broken-bin', kind: 'binary', target: 'tool-broken' },
      { id: 'noexec-bin', kind: 'binary', target: 'tool-noexec' },
      { id: 'fail-bin', kind: 'binary', target: 'tool-fail' },
      { id: 'sneaky-sh', kind: 'binary', target: 'innocent-tool' },
      { id: 'py-ok', kind: 'python_module', pythonPath: venvPyLink, module: 'scene_core' },
      { id: 'py-miss', kind: 'python_module', pythonPath: fakePy, module: 'missing_mod' },
      { id: 'dir-ok', kind: 'path_exists', path: dataDir, entryType: 'dir' },
      { id: 'dir-wrong', kind: 'path_exists', path: dataDir, entryType: 'file' },
      { id: 'priv-link', kind: 'path_exists', path: privBrokenLink, entryType: 'file' },
    ],
  }, { dataRoots: [dshHome] })

  const checkPrivacyOpts = {
    dataRoots: [dshHome],
    bots: { 'b-priv': { id: 'b-priv', private: true, workDir: privProbeDir } },
    privateArchives: [],
  }
  const report = await checkEnvProfile(profile, checkPrivacyOpts)
  const byId = new Map(report.probes.map(p => [p.id, p]))
  assert.equal(report.status, 'failed')
  assert.equal(report.passed, 3)
  assert.equal(report.failed, 8)

  assert.equal(byId.get('ok-bin').status, 'ok')
  assert.equal(byId.get('mismatch-bin').status, 'version-mismatch')
  assert.equal(byId.get('broken-bin').status, 'broken-symlink')
  assert.equal(byId.get('noexec-bin').status, 'not-executable')
  assert.equal(byId.get('fail-bin').status, 'nonzero-exit')
  assert.equal(byId.get('fail-bin').message.includes('1234567890abcdefghij'), false, 'secret must be scrubbed')
  assert.equal(byId.get('sneaky-sh').status, 'forbidden')
  assert.equal(byId.get('py-ok').status, 'ok')
  assert.ok(byId.get('py-ok').message.includes(`argv0=${venvPyLink}`), 'venv symlink argv[0] must be preserved')
  assert.equal(byId.get('py-miss').status, 'missing-module')
  assert.equal(byId.get('dir-ok').status, 'ok')
  assert.equal(byId.get('dir-wrong').status, 'wrong-type')
  assert.equal(byId.get('priv-link').status, 'guarded')
  // Check-time guard also blocks guarded dataRoots even on a pre-existing profile record
  const guardedData = await checkEnvProfile(
    { id: 'dsh-check', name: 'DshCheck', pathPrepend: [], envVars: {}, probes: [{ id: 'd', label: 'd', kind: 'path_exists', path: dshHome, entryType: 'dir' }] },
    { dataRoots: [dshHome] },
  )
  assert.equal(guardedData.probes[0].status, 'guarded')

  // Dynamic context formatting stays concise and includes failure summary
  const ctxText = renderRuntimeEnvContext({ ...profile, lastCheck: report })
  assert.match(ctxText, /3D Render Environment \(render-env\)/)
  assert.match(ctxText, /RENDER_MODE=studio/)
  assert.match(ctxText, /Probe failed \[broken-symlink\] broken-bin/)

  // Prototype-pollution profile IDs and guarded probe executables are refused
  await assert.rejects(() => validateEnvProfile({ id: '__proto__', name: 'Bad' }), { code: 'invalid' })
  await assert.rejects(() => validateEnvProfile({ id: 'constructor', name: 'Bad' }), { code: 'invalid' })
  await assert.rejects(
    () => validateEnvProfile({ id: 'g-bin', name: 'Guarded', probes: [{ id: 'p', kind: 'binary', target: join(dshHome, 'x') }] }, { dataRoots: [dshHome] }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => validateEnvProfile({ id: 'g-py', name: 'Guarded', probes: [{ id: 'p', kind: 'python_module', pythonPath: join(dshHome, 'py'), module: 'json' }] }, { dataRoots: [dshHome] }),
    { code: 'forbidden' },
  )

  // Parent process secrets (including non-matching names like DATABASE_URL) and reserved host env vars are stripped before running probes
  const envDumper = join(binDir, 'dump-env')
  writeFileSync(envDumper, '#!/bin/sh\necho "DB=$DATABASE_URL API=$OPENAI_API_KEY DSH=$DSH_SECRET MODE=$RENDER_MODE"\n', 'utf8')
  chmodSync(envDumper, 0o755)
  const prevDbUrl = process.env.DATABASE_URL
  const prevApiKey = process.env.OPENAI_API_KEY
  const prevDshSecret = process.env.DSH_SECRET
  process.env.DATABASE_URL = 'postgres://leak:secret@host/db'
  process.env.OPENAI_API_KEY = 'parent-leak-should-not-pass'
  process.env.DSH_SECRET = 'dsh-leak-should-not-pass'
  try {
    const cleanProfile = await validateEnvProfile({
      id: 'env-isolation',
      name: 'Isolation Check',
      pathPrepend: [binDir],
      envVars: { RENDER_MODE: 'safe' },
      probes: [{ id: 'dump', kind: 'binary', target: 'dump-env' }],
    }, { dataRoots: [dshHome] })
    const isoReport = await checkEnvProfile(cleanProfile, { dataRoots: [dshHome] })
    assert.equal(isoReport.probes[0].status, 'ok')
    assert.equal(isoReport.probes[0].message, 'DB= API= DSH= MODE=safe')
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = prevDbUrl
    if (prevApiKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prevApiKey
    if (prevDshSecret === undefined) delete process.env.DSH_SECRET
    else process.env.DSH_SECRET = prevDshSecret
  }
})

test('omnimux_bot_env integrates with runtime CRUD, Main-Bot guards, prompt context, camelCase bypass rejection, HTTP parity, and binding cleanup', async (t) => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-env-rt-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  const privDir = join(rootDir, 'priv')
  const binDir = join(rootDir, 'bin')
  for (const dir of [dshHome, wsDir, privDir, binDir]) mkdirSync(dir, { recursive: true })

  const goodBin = join(binDir, 'demo-cli')
  writeFileSync(goodBin, '#!/bin/sh\necho "DemoCLI 2.4.0"\n', 'utf8')
  chmodSync(goodBin, 0o755)

  const root = new Context()
  const dataFiber = root.plugin(PersistedSessionDataService)
  const projFiber = root.plugin(SessionProjectionRegistry)
  const promptFiber = root.plugin(SystemPrompt)
  const toolsFiber = root.plugin(ToolsService)
  await dataFiber
  await projFiber
  await promptFiber
  await toolsFiber
  const nativeToolsFiber = root.plugin(NativeToolRegistry)
  await nativeToolsFiber
  const loopFiber = root.plugin({ name: 'test-loop-env', inject: ['systemPrompt', 'tools'], apply() {} })
  await loopFiber
  t.after(async () => {
    await loopFiber.dispose()
    await nativeToolsFiber.dispose()
    await toolsFiber.dispose()
    await promptFiber.dispose()
    await projFiber.dispose()
    await dataFiber.dispose()
  })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const scope = createScope(loopFiber.ctx, { id: sid })
      const session = { id: sid, header: { id: sid, cwd }, events: [], snapshotEvents: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid,
        sessionId: sid,
        status: 'idle',
        inbox: { nextTurn: [], nextStep: [] },
        session,
        ctx: scope.ctx,
        cancel() {},
        whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }

  let savedState
  const fakeCtx = {
    get: name => (name === 'dshHome' ? dshHome : (name === 'systemPrompt' ? root.systemPrompt : undefined)),
    systemPrompt: root.systemPrompt,
    logger: { warn() {} },
    tools: root.tools,
    on: () => () => {},
    agents: { get: id => agentsMap.get(id), list: () => [...agentsMap.values()] },
    sessions: { get: id => sessionsMap.get(id), async flush() { return true } },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(savedState ?? spec.global.initial),
            async set(next) { savedState = spec.global.schema.parse(structuredClone(next)) },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir }),
    sessionQuery: {
      observeSession: async () => {
        throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      rename: async () => {},
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(fakeCtx)
  t.after(() => runtime.close())

  const mainBot = await runtime.run({ requestId: 'env-main', action: 'createBot', name: 'Chief', main: true, workspaceId: 'ws-1', role: 'Lead', instructions: 'Lead' })
  const workerBot = await runtime.run({ requestId: 'env-worker', action: 'createBot', name: 'Worker', workspaceId: 'ws-1', role: 'Dev', instructions: 'Build' })
  const privBot = await runtime.run({ requestId: 'env-priv', action: 'createBot', name: 'Vault', workDir: privDir, private: true, role: 'Guard', instructions: 'Private' })

  const mainAgent = agentsMap.get(mainBot.sessionId)
  const workerAgent = agentsMap.get(workerBot.sessionId)
  const privAgent = agentsMap.get(privBot.sessionId)
  const envTool = root.tools.get('omnimux_bot_env', mainAgent)
  const createTool = root.tools.get('omnimux_bot_create', mainAgent)
  const listTool = root.tools.get('omnimux_bot_list', mainAgent)
  const groupCreateTool = root.tools.get('omnimux_bot_group_create', mainAgent)

  // Non-Main Bot cannot save or delete env profiles
  await assert.rejects(
    () => envTool.execute({ action: 'save', id: 'nope', name: 'Nope' }, { agent: workerAgent, callId: 'e1' }),
    { code: 'forbidden' },
  )
  await assert.rejects(
    () => envTool.execute({ action: 'delete', id: 'nope', confirm: true }, { agent: workerAgent, callId: 'e2' }),
    { code: 'forbidden' },
  )

  // Main Bot saves profile and checks it
  const saved = JSON.parse(await envTool.execute({
    action: 'save',
    id: 'demo-env',
    name: 'Demo Env',
    path_prepend: [binDir],
    env_vars: { DEMO_MODE: 'prod' },
    probes: [{ id: 'cli', label: 'DemoCLI', kind: 'binary', target: 'demo-cli', expectedSubstr: '2.4.0' }],
  }, { agent: mainAgent, callId: 'e3' }))
  assert.equal(saved.id, 'demo-env')

  const checked = JSON.parse(await envTool.execute({ action: 'check', id: 'demo-env' }, { agent: mainAgent, callId: 'e4' }))
  assert.equal(checked.status, 'ready')
  assert.equal(checked.passed, 1)

  // Bind via omnimux_bot_create & verify readback + group binding
  const createdMsg = await createTool.execute({
    name: 'RenderBot',
    role: 'Render',
    instructions: 'Render assets',
    env_profile: 'demo-env',
  }, { agent: mainAgent, callId: 'e5' })
  assert.match(createdMsg, /EnvProfile: "Demo Env" \[demo-env\]/)
  const renderBot = runtime.snapshot().bots.find(b => b.name === 'RenderBot')
  const detailMsg = await listTool.execute({ bot: 'RenderBot' }, { agent: mainAgent, callId: 'e6' })
  assert.match(detailMsg, /EnvProfile: "Demo Env" \[demo-env\]/)

  const groupCreated = JSON.parse(await groupCreateTool.execute({
    name: 'RenderRoom',
    members: ['Chief', 'Worker'],
    admin: 'Worker',
    env_profile: 'demo-env',
  }, { agent: mainAgent, callId: 'e7' }))
  assert.equal(groupCreated.envProfileId, 'demo-env')
  assert.equal(groupCreated.envProfileName, 'Demo Env')

  // Non-Main group admin cannot bypass guard with camelCase envProfileId
  const workerRoomSid = await runtime.groups.ensureMemberSession(
    runtime.snapshot().rooms.find(r => r.id === groupCreated.id),
    runtime.snapshot().bots.find(b => b.id === workerBot.botId),
  )
  const workerRoomAgent = agentsMap.get(workerRoomSid)
  const groupUpdateTool = root.tools.get('omnimux_bot_group_update', workerRoomAgent)
  await assert.rejects(
    () => groupUpdateTool.execute({ group: groupCreated.id, envProfileId: '' }, { agent: workerRoomAgent, callId: 'e8' }),
    { code: 'forbidden' },
  )

  // Dynamic systemPrompt.context (NOT static sections) injects profile for bound Bot and room member, never for private Bot
  const assembledRender = await root.systemPrompt.assemble({ agent: agentsMap.get(renderBot.sessionId), session: sessionsMap.get(renderBot.sessionId) })
  const staticText = (assembledRender?.sections ?? []).map(s => s?.text ?? '').join('\n')
  const dynamicText = (assembledRender?.contexts ?? []).map(s => s?.text ?? '').join('\n')
  assert.equal(staticText.includes('Demo Env (demo-env)'), false, 'env profile status must stay out of static sections')
  assert.match(dynamicText, /Demo Env \(demo-env\)/)
  assert.match(dynamicText, /ready \(1\/1 passed\)/)
  const assembledRoom = await root.systemPrompt.assemble({ agent: workerRoomAgent, session: sessionsMap.get(workerRoomSid) })
  const roomDynamicText = (assembledRoom?.contexts ?? []).map(s => s?.text ?? '').join('\n')
  assert.match(roomDynamicText, /Demo Env \(demo-env\)/)
  const assembledPriv = await root.systemPrompt.assemble({ agent: privAgent, session: sessionsMap.get(privAgent.id) })
  const privDynamicText = (assembledPriv?.contexts ?? []).map(s => s?.text ?? '').join('\n')
  assert.equal(privDynamicText.includes('Demo Env (demo-env)'), false)

  // Private Bot lookup by another Bot stays strictly redacted (no envProfileId/envProfileName leak)
  const privHttpDetail = await runtime.handleHttpRequest({ method: 'GET', subpath: `bots/${privBot.botId}` })
  assert.equal(privHttpDetail.bot.envProfileId, null)
  const privListDetail = await listTool.execute({ bot: 'Vault' }, { agent: mainAgent, callId: 'e-priv' })
  assert.equal(privListDetail.includes('EnvProfile:'), false)

  // Concurrent check race: an older slower check must not overwrite a newer check result
  const raceBin = join(binDir, 'race-cli')
  const raceFlag = join(rootDir, 'race-done')
  writeFileSync(raceBin, `#!/bin/sh\nif [ ! -f "${raceFlag}" ]; then\n  touch "${raceFlag}"\n  sleep 0.3\n  echo "RaceCLI slow-v1"\n  exit 1\nfi\necho "RaceCLI fast-v2"\n`, 'utf8')
  chmodSync(raceBin, 0o755)
  await runtime.handleHttpRequest({
    method: 'POST',
    subpath: 'env-profiles',
    body: {
      id: 'race-env',
      name: 'Race Env',
      pathPrepend: [binDir],
      probes: [{ id: 'race', kind: 'binary', target: 'race-cli' }],
    },
  })
  const { existsSync } = await import('node:fs')
  const firstCheckPromise = runtime.handleHttpRequest({ method: 'POST', subpath: 'env-profiles/race-env/check' })
  for (let i = 0; i < 100 && !existsSync(raceFlag); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(existsSync(raceFlag), true, 'first probe must start before launching second probe')
  const secondCheck = await runtime.handleHttpRequest({ method: 'POST', subpath: 'env-profiles/race-env/check' })
  const firstCheck = await firstCheckPromise
  assert.equal(secondCheck.status, 'ready')
  assert.equal(firstCheck.stale, true)
  const raceGet = await runtime.handleHttpRequest({ method: 'GET', subpath: 'env-profiles/race-env' })
  assert.equal(raceGet.envProfile?.lastCheck?.status, 'ready')

  // HTTP routes: GET list, DELETE without confirm returns confirmation-required, DELETE with confirm clears bindings
  const httpList = await runtime.handleHttpRequest({ method: 'GET', subpath: 'env-profiles' })
  assert.equal(httpList.envProfiles.length, 2)
  const needConfirm = await runtime.handleHttpRequest({ method: 'DELETE', subpath: 'env-profiles/demo-env', body: {} })
  assert.equal(needConfirm.ok, false)
  assert.equal(needConfirm.error, 'confirmation-required')
  const toolNeedConfirm = JSON.parse(await envTool.execute({ action: 'delete', id: 'demo-env' }, { agent: mainAgent, callId: 'e9' }))
  assert.equal(toolNeedConfirm.error, 'confirmation-required')

  const deleted = await runtime.handleHttpRequest({ method: 'DELETE', subpath: 'env-profiles/demo-env', body: { confirm: true } })
  assert.equal(deleted.deleted, true)
  assert.equal(deleted.clearedBots, 1)
  assert.equal(deleted.clearedRooms, 1)
  assert.equal(runtime.snapshot().bots.find(b => b.id === renderBot.id)?.envProfileId, undefined)
  assert.equal(runtime.snapshot().rooms.find(r => r.id === groupCreated.id)?.envProfileId, undefined)

  // Read-only secondary runtime refuses save, delete, and check before running probes
  const origIsReadOnly = runtime.scheduler.isReadOnly
  runtime.scheduler.isReadOnly = () => true
  try {
    await assert.rejects(
      () => runtime.handleHttpRequest({ method: 'POST', subpath: 'env-profiles', body: { id: 'ro-env', name: 'RO' } }),
      { code: 'readonly' },
    )
    await assert.rejects(
      () => runtime.handleHttpRequest({ method: 'DELETE', subpath: 'env-profiles/race-env', body: { confirm: true } }),
      { code: 'readonly' },
    )
    await assert.rejects(
      () => runtime.handleHttpRequest({ method: 'POST', subpath: 'env-profiles/race-env/check' }),
      { code: 'readonly' },
    )
  } finally {
    runtime.scheduler.isReadOnly = origIsReadOnly
  }
})
