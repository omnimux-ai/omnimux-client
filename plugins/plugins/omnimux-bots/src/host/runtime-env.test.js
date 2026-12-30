import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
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

  // Guarded pathPrepend refused
  await assert.rejects(
    () => validateEnvProfile({ id: 'bad-path', name: 'Bad', pathPrepend: [dshHome] }, { dataRoots: [dshHome] }),
    { code: 'forbidden' },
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

  // Fake python3 script validating module arg safely
  const fakePy = join(binDir, 'fake-python')
  writeFileSync(fakePy, '#!/bin/sh\nif [ "$3" = "scene_core" ]; then echo "1.8.0"; exit 0; fi\necho "ModuleNotFoundError: $3" >&2\nexit 1\n', 'utf8')
  chmodSync(fakePy, 0o755)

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
      { id: 'py-ok', kind: 'python_module', pythonPath: fakePy, module: 'scene_core' },
      { id: 'py-miss', kind: 'python_module', pythonPath: fakePy, module: 'missing_mod' },
      { id: 'dir-ok', kind: 'path_exists', path: dataDir, entryType: 'dir' },
      { id: 'dir-wrong', kind: 'path_exists', path: dataDir, entryType: 'file' },
      { id: 'dir-guarded', kind: 'path_exists', path: dshHome, entryType: 'dir' },
    ],
  }, { dataRoots: [dshHome] })

  const report = await checkEnvProfile(profile, { dataRoots: [dshHome] })
  const byId = new Map(report.probes.map(p => [p.id, p]))
  assert.equal(report.status, 'failed')
  assert.equal(report.passed, 3)
  assert.equal(report.failed, 7)

  assert.equal(byId.get('ok-bin').status, 'ok')
  assert.equal(byId.get('mismatch-bin').status, 'version-mismatch')
  assert.equal(byId.get('broken-bin').status, 'broken-symlink')
  assert.equal(byId.get('noexec-bin').status, 'not-executable')
  assert.equal(byId.get('fail-bin').status, 'nonzero-exit')
  assert.equal(byId.get('fail-bin').message.includes('1234567890abcdefghij'), false, 'secret must be scrubbed')
  assert.equal(byId.get('py-ok').status, 'ok')
  assert.equal(byId.get('py-miss').status, 'missing-module')
  assert.equal(byId.get('dir-ok').status, 'ok')
  assert.equal(byId.get('dir-wrong').status, 'wrong-type')
  assert.equal(byId.get('dir-guarded').status, 'guarded')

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

  // Parent process secrets and reserved host env vars are stripped before running probes
  const envDumper = join(binDir, 'dump-env')
  writeFileSync(envDumper, '#!/bin/sh\necho "API=$OPENAI_API_KEY DSH=$DSH_SECRET MODE=$RENDER_MODE"\n', 'utf8')
  chmodSync(envDumper, 0o755)
  const prevApiKey = process.env.OPENAI_API_KEY
  const prevDshSecret = process.env.DSH_SECRET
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
    assert.equal(isoReport.probes[0].message, 'API= DSH= MODE=safe')
  } finally {
    if (prevApiKey === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = prevApiKey
    if (prevDshSecret === undefined) delete process.env.DSH_SECRET
    else process.env.DSH_SECRET = prevDshSecret
  }
})
