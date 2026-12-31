import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(root, 'scripts/omnimux.mjs')
const run = (args, env = process.env) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8' })

test('CLI help exposes sync/build/doctor without a task environment launcher', () => {
  const result = run(['help'])
  assert.equal(result.status, 0)
  assert.match(result.stdout, /build:all/)
  assert.match(result.stdout, /sync/)
  assert.match(result.stdout, /doctor/)
  assert.doesNotMatch(result.stdout, /L2|restart-host|dev <start/)
})

test('retired environment commands fail rather than launching a Host', () => {
  const result = run(['dev', 'start', 'removed-task', 'omnimux-assets'])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /未知命令: dev/)
  for (const script of ['worktree.sh', 'git-wt.sh']) {
    const legacy = spawnSync('bash', [join(root, 'scripts', script), 'dev', 'removed-task'], { cwd: root, encoding: 'utf8' })
    assert.equal(legacy.status, 1, `${script}: ${legacy.stderr}`)
  }
})

test('retired delivery flags are rejected rather than silently accepted', () => {
  const result = spawnSync('bash', [join(root, 'scripts/git-wt.sh'), 'finish', 'removed-task', '--skip-l2'], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /未知参数: --skip-l2/)
})

test('Agent cannot use the bulk App kill/restart shortcut', () => {
  const result = run(['restart', 'dev'], { ...process.env, DSH_AGENT_SESSION: '1' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Agent 严禁通过此批量命令强杀或重启/)
})

test('desktop Dev restart uses the installed Dev bundle explicitly', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'omnimux-dev-restart-'))
  try {
    const trace = join(fixture, 'argv')
    const runningMarker = join(fixture, 'dev-running')
    for (const command of ['pkill', 'sleep']) {
      writeFileSync(join(fixture, command), `#!/bin/sh\nprintf '%s\\n' '${command}' "$@" >> "$OMNIMUX_RESTART_TRACE"\n`, { mode: 0o700 })
    }
    writeFileSync(
      join(fixture, 'open'),
      '#!/bin/sh\nprintf \'%s\\n\' \'open\' "$@" >> "$OMNIMUX_RESTART_TRACE"\n: > "$OMNIMUX_DEV_RUNNING"\n',
      { mode: 0o700 },
    )
    writeFileSync(
      join(fixture, 'osascript'),
      '#!/bin/sh\nprintf \'%s\\n\' \'osascript\' "$@" >> "$OMNIMUX_RESTART_TRACE"\n/bin/rm -f "$OMNIMUX_DEV_RUNNING"\n',
      { mode: 0o700 },
    )
    writeFileSync(
      join(fixture, 'pgrep'),
      '#!/bin/sh\nif [ -f "$OMNIMUX_DEV_RUNNING" ]; then echo 4242; exit 0; fi\nexit 1\n',
      { mode: 0o700 },
    )
    writeFileSync(
      join(fixture, 'ps'),
      '#!/bin/sh\nif [ "$2" = "4242" ]; then echo "/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux"; exit 0; fi\nexit 1\n',
      { mode: 0o700 },
    )
    const script = join(root, '..', 'app', 'scripts', 'omnimux.mjs')
    const baseEnv = {
      ...process.env,
      HOME: fixture,
      PATH: `${fixture}:${dirname(process.execPath)}:/usr/bin:/bin`,
      OMNIMUX_RESTART_TRACE: trace,
      OMNIMUX_DEV_RUNNING: runningMarker,
    }
    const result = spawnSync(process.execPath, [script, 'restart', 'dev'], {
      cwd: root,
      encoding: 'utf8',
      env: baseEnv,
    })
    assert.equal(result.status, 0, result.stderr)
    const initialTrace = readFileSync(trace, 'utf8')
    assert.equal(initialTrace.includes('pkill'), false, 'restart dev must never invoke pkill')
    assert.equal(initialTrace.includes('open\n-a\nOmniMux Dev'), true, 'restart dev should launch OmniMux Dev via open')

    const lockDir = join(fixture, '.omnimux-dev-upgrade-control', 'data-directory')
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(
      join(lockDir, 'operation.lock'),
      `${JSON.stringify({
        id: '99999999-9999-4999-8999-999999999999',
        pid: process.pid,
        operation: 'Dev profile upgrade',
        createdAt: new Date().toISOString(),
      })}\n`,
    )
    const locked = spawnSync(process.execPath, [script, 'restart', 'dev'], {
      cwd: root,
      encoding: 'utf8',
      env: baseEnv,
    })
    assert.equal(locked.status, 1)
    assert.match(locked.stderr, /升级|operation\.lock/u)

    // --wait waits out a short-lived active lock holder and gracefully restarts via osascript + open.
    writeFileSync(trace, '')
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 250)'], { stdio: 'ignore' })
    writeFileSync(
      join(lockDir, 'operation.lock'),
      `${JSON.stringify({
        id: '99999999-9999-4999-8999-999999999998',
        pid: holder.pid,
        operation: 'Dev profile upgrade',
        createdAt: new Date().toISOString(),
      })}\n`,
    )
    const waited = await new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      const child = spawn(process.execPath, [script, 'restart', 'dev', '--wait', '3'], {
        cwd: root,
        env: { ...baseEnv, OMNIMUX_LOCK_POLL_MS: '50' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('exit', (status) => resolve({ status, stdout, stderr }))
    })
    assert.equal(waited.status, 0, waited.stderr)
    const waitedTrace = readFileSync(trace, 'utf8')
    assert.equal(waitedTrace.includes('pkill'), false, 'restart dev --wait must never invoke pkill')
    assert.equal(waitedTrace.includes('osascript'), true, 'restart dev --wait should quit running Dev via osascript')
    assert.equal(waitedTrace.includes('open\n-a\nOmniMux Dev'), true, 'restart dev --wait should relaunch OmniMux Dev via open')
    await new Promise((resolve) => (holder.exitCode !== null ? resolve() : holder.once('exit', resolve)))

    // Symlinked lock fails immediately even with --wait.
    rmSync(join(lockDir, 'operation.lock'), { force: true })
    const decoy = join(fixture, 'decoy.lock')
    writeFileSync(decoy, '{"id":"d","pid":9999999,"operation":"op","createdAt":"now"}\n')
    symlinkSync(decoy, join(lockDir, 'operation.lock'))
    const startUnsafe = Date.now()
    const unsafe = spawnSync(process.execPath, [script, 'restart', 'dev', '--wait', '5'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...baseEnv, OMNIMUX_LOCK_POLL_MS: '50' },
    })
    assert.equal(unsafe.status, 1)
    assert.ok(Date.now() - startUnsafe < 1500, 'symlinked lock must fail immediately without waiting')
  } finally { rmSync(fixture, { recursive: true, force: true }) }
})

test('active hooks preserve worktree and UI guards without the removed guard', () => {
  const hooks = JSON.parse(readFileSync(join(root, '.dsh/hooks.json'), 'utf8'))
  assert.deepEqual(hooks.PreToolUse.flatMap(row => row.hooks.map(hook => hook.command)), [
    'node scripts/guard-worktree.mjs',
    'node scripts/guard-ui-design.mjs',
    'node scripts/verify-product-baseline.mjs --hook',
    'node scripts/guard-quality-loop.mjs',
    'node scripts/guard-anti-cheat.mjs',
  ])
  const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(scripts.dev, undefined)
  assert.equal(scripts['dev:env'], undefined)
  assert.ok(scripts['test:gates'])
  assert.ok(scripts['verify:live'])
})

for (const code of [0, 1]) {
  test(`build-all propagates plugin build exit ${code} using an isolated fixture`, () => {
    const fixture = mkdtempSync(join(tmpdir(), 'omnimux-dx-'))
    try {
      mkdirSync(join(fixture, 'scripts'), { recursive: true })
      const plugin = join(fixture, 'plugins/example')
      mkdirSync(join(plugin, 'scripts'), { recursive: true })
      copyFileSync(join(root, 'scripts/build-all.mjs'), join(fixture, 'scripts/build-all.mjs'))
      writeFileSync(join(plugin, 'package.json'), '{"name":"example","type":"module"}\n')
      writeFileSync(join(plugin, 'scripts/build-client.mjs'), `process.exit(${code})\n`)
      const result = spawnSync(process.execPath, [join(fixture, 'scripts/build-all.mjs')], { encoding: 'utf8' })
      assert.equal(result.status, code, result.stderr)
      if (code === 0) assert.match(result.stdout, /全量构建成功/)
      else assert.match(result.stderr, /构建失败/)
    } finally { rmSync(fixture, { recursive: true, force: true }) }
  })
}

test('standalone build watcher rejects an unknown plugin without starting a process', () => {
  const result = spawnSync(process.execPath, [join(root, 'scripts/watch-plugin.mjs'), 'non-existent-plugin-xyz'], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /插件源码不存在/)
})
