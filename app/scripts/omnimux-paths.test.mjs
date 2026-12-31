/**
 * Path-resolution regression tests for the migration off the retired sibling
 * product tree: `omnimux.mjs path` and `build-plugin-index.mjs` must resolve the
 * in-repo plugin workspace (`<repo>/plugins`) by default, never an external tree.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import fc from 'fast-check'
import { acquireDesktopDataOperationLock } from '../dsh-desktop-next/src/desktop-data-operation-lock.ts'
import { inspectDevUpgradeLock } from '../../plugins/scripts/dev-upgrade-lock.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(scriptDir, '..')
const repoRoot = resolve(appDir, '..')

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

function cleanEnv() {
  const env = { ...process.env }
  delete env.OMNIMUX_PRODUCT_DIR
  delete env.OMNIMUX_PLUGINS_DIR
  return env
}

function run(script, args) {
  return spawnSync(process.execPath, [join('scripts', script), ...args], {
    cwd: appDir,
    env: cleanEnv(),
    encoding: 'utf8',
  })
}

test('omnimux.mjs path defaults to the in-repo plugins workspace', () => {
  const result = run('omnimux.mjs', ['path'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, new RegExp(`^product: ${escapeRegExp(repoRoot)}/plugins$`, 'mu'))
  assert.match(result.stdout, new RegExp(`^plugins: ${escapeRegExp(repoRoot)}/plugins/plugins$`, 'mu'))
})

test('omnimux.mjs dev-reset resolves app/scripts/omnimux-dev-reset.sh without touching plugins/', () => {
  const result = run('omnimux.mjs', ['dev-reset', '--help'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /yarn omnimux:dev-reset/u)
})

test('build-plugin-index.mjs prefers the in-repo plugins workspace', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-index-'))
  const out = join(dir, 'dsh-index.json')
  try {
    const generated = run('build-plugin-index.mjs', ['--offline', '--out', out])
    assert.equal(generated.status, 0, generated.stderr)
    assert.match(generated.stdout, new RegExp(`from ${escapeRegExp(repoRoot)}/plugins/plugins`))

    // The installed node_modules copy can lag behind the source workspace. The
    // index must publish the in-repo source version even when an older copy exists.
    const repoVersion = JSON.parse(
      readFileSync(join(repoRoot, 'plugins', 'plugins', 'omnimux', 'package.json'), 'utf8'),
    ).version
    const nodeModulesManifest = join(appDir, 'dsh-desktop-next', 'node_modules', 'omnimux', 'package.json')
    const nodeModulesVersion = existsSync(nodeModulesManifest)
      ? JSON.parse(readFileSync(nodeModulesManifest, 'utf8')).version
      : null
    const generatedIndex = JSON.parse(readFileSync(out, 'utf8'))
    const omnimuxEntry = generatedIndex.plugins.find(plugin => plugin.name === 'omnimux')
    assert.ok(omnimuxEntry, 'generated index must contain omnimux')
    assert.equal(omnimuxEntry.versions[0].version, repoVersion,
      'must publish the in-repo source version, not the installed node_modules copy')
    if (nodeModulesVersion !== null && nodeModulesVersion !== repoVersion) {
      assert.notEqual(omnimuxEntry.versions[0].version, nodeModulesVersion)
    }

    const checked = run('build-plugin-index.mjs', ['--check', '--offline', '--out', out])
    assert.equal(checked.status, 0, checked.stderr)
    assert.match(checked.stdout, /plugin index is current: \d+ plugins/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const NODE_OPTIONS_WITH_VALUE = new Set([
  '--import',
  '-r',
  '--require',
  '--loader',
  '--experimental-loader',
  '-C',
  '--conditions',
  '--env-file',
  '--test-name-pattern',
  '--test-reporter',
  '--test-reporter-destination',
])

const NODE_INLINE_EVAL_OPTIONS = new Set(['-e', '--eval', '-p', '--print'])

function stripShellQuotes(token) {
  if (
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    return token.slice(1, -1)
  }
  return token
}

function isLocalRelativePath(token) {
  return (
    Boolean(token) &&
    !token.startsWith('-') &&
    !token.startsWith('/') &&
    !token.startsWith('$') &&
    !token.startsWith('~')
  )
}

function extractLocalScriptTargets(command) {
  const targets = []
  let segmentCwd = '.'

  for (const rawSegment of command.split(/&&|\|\||;/u)) {
    const tokens = rawSegment
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
      .map(stripShellQuotes)

    while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens.at(0) ?? '')) {
      tokens.shift()
    }
    const [executable, ...args] = tokens
    if (!executable) continue

    if (executable === 'cd') {
      const [nextDir] = args
      if (nextDir && isLocalRelativePath(nextDir)) {
        segmentCwd = join(segmentCwd, nextDir)
      }
      continue
    }

    if (executable === 'node') {
      let isNodeTest = false
      let skipNext = false
      for (const token of args) {
        if (skipNext) {
          skipNext = false
          continue
        }
        if (NODE_INLINE_EVAL_OPTIONS.has(token)) {
          break
        }
        if (token === '--test') {
          isNodeTest = true
          continue
        }
        if (NODE_OPTIONS_WITH_VALUE.has(token)) {
          skipNext = true
          continue
        }
        if (token.startsWith('-')) {
          continue
        }
        if (isLocalRelativePath(token)) {
          targets.push(join(segmentCwd, token))
        }
        if (!isNodeTest) {
          break
        }
      }
      continue
    }

    if (executable === 'bash' || executable === 'sh') {
      let skipNext = false
      for (const token of args) {
        if (skipNext) {
          skipNext = false
          continue
        }
        if (token === '-c') {
          break
        }
        if (token === '-o') {
          skipNext = true
          continue
        }
        if (token.startsWith('-')) {
          continue
        }
        if (isLocalRelativePath(token)) {
          targets.push(join(segmentCwd, token))
        }
        break
      }
    }
  }

  return targets
}

test('app/package.json scripts exclude rejected desktop-variants entries and point to existing local scripts', () => {
  const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'))
  const scripts = pkg.scripts ?? {}

  assert.equal('check:desktop-variants' in scripts, false,
    'rejected check:desktop-variants script must not remain in app/package.json')
  assert.equal('sync:desktop-variants' in scripts, false,
    'rejected sync:desktop-variants script must not remain in app/package.json')

  const checkedTargets = []
  const missingTargets = []

  for (const [name, command] of Object.entries(scripts)) {
    assert.equal(typeof command, 'string', `app/package.json script "${name}" must be a string`)
    assert.doesNotMatch(command, /verify-desktop-variants\.mjs/u,
      `app/package.json script "${name}" must not reference rejected verify-desktop-variants.mjs`)

    for (const target of extractLocalScriptTargets(command)) {
      checkedTargets.push(`${name} -> ${target}`)
      const fullPath = resolve(appDir, target)
      if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
        missingTargets.push(`${name} -> ${target}`)
      }
    }
  }

  assert.ok(checkedTargets.length > 0, 'expected to validate local script targets in app/package.json')
  assert.deepEqual(missingTargets, [],
    `app/package.json scripts reference missing local files:\n${missingTargets.join('\n')}`)
})

test('app/scripts/worktree.sh disables direct-push ship and guard-worktree no longer recommends it', () => {
  const worktreeScriptPath = join(appDir, 'scripts', 'worktree.sh')
  const guardScriptPath = join(appDir, 'scripts', 'ops', 'guard-worktree.mjs')

  const syntax = spawnSync('bash', ['-n', worktreeScriptPath], { encoding: 'utf8' })
  assert.equal(syntax.status, 0, syntax.stderr)

  const shipResult = spawnSync('bash', [worktreeScriptPath, 'ship', 'demo-task'], {
    cwd: appDir,
    encoding: 'utf8',
  })
  assert.notEqual(shipResult.status, 0, 'worktree.sh ship must fail closed instead of merging/pushing main')
  assert.match(shipResult.stderr, /ship.*disabled/iu)
  assert.match(shipResult.stderr, /PR/u)

  assert.doesNotMatch(readFileSync(worktreeScriptPath, 'utf8'), /worktree\.sh ship </u)
  assert.doesNotMatch(readFileSync(guardScriptPath, 'utf8'), /worktree\.sh ship </u)
})

test('app/scripts/worktree.sh cmd_remove no longer suggests ship', () => {
  const worktreeScriptPath = join(appDir, 'scripts', 'worktree.sh')
  assert.doesNotMatch(readFileSync(worktreeScriptPath, 'utf8'), /'ship'\s+it/u)
})

test('app/scripts/ops/guard-worktree.mjs allows confirmed non-Git targets across mount boundaries', () => {
  const guardScriptPath = join(appDir, 'scripts', 'ops', 'guard-worktree.mjs')
  // app/scripts/ops/guard-worktree.mjs treats any `tmp` path segment (e.g. Linux /tmp) as ephemeral before gitFileState.
  const scratchParent = [process.env.RUNNER_TEMP, tmpdir(), '/dev/shm'].find(
    candidate => candidate && existsSync(candidate) && !candidate.split(/[\\/]/u).includes('tmp'),
  )
  assert.ok(scratchParent, 'expected a writable temp parent without a `tmp` segment')
  const scratch = mkdtempSync(join(scratchParent, 'app-guard-mount-'))
  try {
    const mountBin = join(scratch, 'mount-bin')
    const extraErrorBin = join(scratch, 'extra-error-bin')
    const nonGitDir = join(scratch, 'external/backups/agent/batch-1')
    const nonGitFile = join(nonGitDir, 'backup.zip')
    const brokenMount = join(scratch, 'broken-mount')
    mkdirSync(mountBin, { recursive: true })
    mkdirSync(extraErrorBin, { recursive: true })
    mkdirSync(join(brokenMount, '.git'), { recursive: true })
    writeFileSync(
      join(mountBin, 'git'),
      '#!/bin/sh\necho "fatal: not a git repository (or any parent up to mount point /Volumes)" >&2\necho "Stopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set)." >&2\nexit 128\n',
      { mode: 0o755 },
    )
    writeFileSync(
      join(extraErrorBin, 'git'),
      '#!/bin/sh\necho "fatal: not a git repository (or any parent up to mount point /Volumes)" >&2\necho "Stopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set)." >&2\necho "fatal: Permission denied" >&2\nexit 128\n',
      { mode: 0o755 },
    )

    const runGuard = (payload, binDir) => {
      const result = spawnSync(process.execPath, [guardScriptPath], {
        cwd: appDir,
        env: { ...cleanEnv(), PATH: binDir },
        encoding: 'utf8',
        input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd: appDir, ...payload }),
      })
      assert.equal(result.status, 0, result.stderr)
      return JSON.parse(result.stdout).hookSpecificOutput
    }

    assert.equal(
      runGuard({ tool_name: 'write', tool_input: { file_path: nonGitFile } }, mountBin).permissionDecision,
      'allow',
    )
    assert.equal(
      runGuard(
        {
          tool_name: 'bash',
          tool_input: { command: `mkdir -p ${nonGitDir} && cp /tmp/source-app/Info.plist ${nonGitFile}` },
        },
        mountBin,
      ).permissionDecision,
      'allow',
    )
    const repoOut = runGuard({ tool_name: 'write', tool_input: { file_path: join(appDir, 'package.json') } }, mountBin)
    assert.equal(repoOut.permissionDecision, 'deny')
    assert.match(repoOut.permissionDecisionReason, /Git 状态读取失败/)
    const brokenOut = runGuard({ tool_name: 'write', tool_input: { file_path: join(brokenMount, 'notes.txt') } }, mountBin)
    assert.equal(brokenOut.permissionDecision, 'deny')
    assert.match(brokenOut.permissionDecisionReason, /Git 状态读取失败/)
    const extraOut = runGuard({ tool_name: 'write', tool_input: { file_path: nonGitFile } }, extraErrorBin)
    assert.equal(extraOut.permissionDecision, 'deny')
    assert.match(extraOut.permissionDecisionReason, /Git 状态读取失败/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('default app scripts, omnimux ops entry, and plugins cli cut over to dsh-desktop-next without retired preset commands', () => {
  const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'))
  const scripts = pkg.scripts ?? {}
  const scriptMap = new Map(Object.entries(scripts))

  const cutoverScripts = [
    'build',
    'typecheck',
    'test',
    'check',
    'dev',
    'start',
    'package:dir',
    'preflight:mac-signing',
    'dist:mac',
    'dist:mac-smoke',
    'dist:win',
    'dist:win-portable',
    'dist:linux',
  ]
  for (const name of cutoverScripts) {
    assert.match(scriptMap.get(name) ?? '', /dsh-desktop-next/u, `${name} must target dsh-desktop-next`)
    assert.doesNotMatch(scriptMap.get(name) ?? '', /dsh-plugin-desktop/u, `${name} must not invoke dsh-plugin-desktop`)
  }

  for (const retired of ['package:dev:legacy', 'dist:win-release', 'omnimux:stage', 'omnimux:verify']) {
    assert.equal(retired in scripts, false, `retired script ${retired} must not remain in app/package.json`)
  }

  const appOmnimux = readFileSync(join(appDir, 'scripts', 'omnimux.mjs'), 'utf8')
  assert.ok(appOmnimux.includes('dsh-desktop-next/scripts/rebuild-managed-profile.ts'))
  assert.equal(appOmnimux.includes('dsh-plugin-desktop'), false)
  assert.equal(appOmnimux.includes('stage:preset'), false)
  assert.equal(appOmnimux.includes('verify:distribution'), false)

  const pluginsOmnimux = readFileSync(join(repoRoot, 'plugins', 'scripts', 'omnimux.mjs'), 'utf8')
  assert.equal(pluginsOmnimux.includes('omnimux:stage'), false)
})

test('dsh-desktop-next rebuild-managed-profile.ts runs under plain Node strip-only TypeScript mode', () => {
  const importResult = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "const m = await import('./dsh-desktop-next/scripts/rebuild-managed-profile.ts'); if (typeof m.runManagedProfileRebuild !== 'function') process.exit(2)",
    ],
    { cwd: appDir, encoding: 'utf8' },
  )
  assert.equal(importResult.status, 0, `${importResult.stdout}\n${importResult.stderr}`)
  assert.doesNotMatch(importResult.stderr, /ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|SyntaxError/u)

  const cliResult = spawnSync(
    process.execPath,
    [join(appDir, 'dsh-desktop-next', 'scripts', 'rebuild-managed-profile.ts')],
    { cwd: appDir, encoding: 'utf8' },
  )
  assert.equal(cliResult.status, 1, `${cliResult.stdout}\n${cliResult.stderr}`)
  assert.match(cliResult.stderr, /omnimux profile rebuild failed:/u)
  assert.doesNotMatch(cliResult.stderr, /ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|SyntaxError/u)
})

test('legacy dsh-plugin-desktop shell and 0.2.1-rc.3 runtime artifacts are physically removed', () => {
  assert.equal(existsSync(join(appDir, 'dsh-plugin-desktop')), false)
  assert.equal(existsSync(join(appDir, 'vendor', 'dsh-runtime', '0.2.1-rc.3')), false)
  const upstream = JSON.parse(readFileSync(join(appDir, 'upstream.json'), 'utf8'))
  assert.equal(upstream.activeChannel, 'next')
  assert.equal(upstream.channels?.stable, undefined)
  const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'))
  assert.equal(pkg.workspaces.includes('dsh-plugin-desktop'), false)
  assert.equal('test:stable-shared' in (pkg.scripts ?? {}), false)
  const patches = readdirSync(join(appDir, 'patches'))
  assert.deepEqual(
    patches.filter(name => name.endsWith('@0.2.1-rc.3.patch') || name === 'pi-ai@1.1.0.patch'),
    [],
  )
})

function writeUpgradeControlLock(homeDir, payload) {
  const dataDir = join(homeDir, '.omnimux-dev-upgrade-control', 'data-directory')
  mkdirSync(dataDir, { recursive: true })
  const lockPath = join(dataDir, 'operation.lock')
  writeFileSync(
    lockPath,
    typeof payload === 'string' ? payload : `${JSON.stringify(payload)}\n`,
  )
  return lockPath
}

function deadPidFixture() {
  const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { encoding: 'utf8' })
  assert.equal(exited.status, 0)
  assert.ok(Number.isSafeInteger(exited.pid) && exited.pid > 0)
  return exited.pid
}

test('omnimux.mjs restart dev blocks active/unsafe/invalid upgrade locks while allowing dead pids, active.json-only, and restart prod', () => {
  const exitedPid = deadPidFixture()
  fc.assert(
    fc.property(
      fc.record({
        mode: fc.constantFrom('active', 'corrupt-json', 'symlink', 'oversized', 'dead-pid', 'active-json-only'),
        operation: fc.string({ minLength: 1, maxLength: 32 }).filter(s => !s.includes('\0')),
      }),
      ({ mode, operation }) => {
        const scratch = mkdtempSync(join(tmpdir(), 'omnimux-restart-lock-'))
        try {
          const fakeBin = join(scratch, 'bin')
          const traceFile = join(scratch, 'trace')
          const homeDir = join(scratch, 'home')
          mkdirSync(fakeBin, { recursive: true })
          mkdirSync(homeDir, { recursive: true })
          for (const cmd of ['pkill', 'sleep', 'open', 'osascript']) {
            const bin = join(fakeBin, cmd)
            writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' '${cmd}' "$@" >> "$OMNIMUX_LOCK_TRACE"\n`)
            chmodSync(bin, 0o700)
          }
          writeFileSync(join(fakeBin, 'pgrep'), '#!/bin/sh\nif [ -f "$OMNIMUX_LOCK_TRACE" ]; then echo 4242; exit 0; fi\nexit 1\n')
          chmodSync(join(fakeBin, 'pgrep'), 0o700)
          writeFileSync(join(fakeBin, 'ps'), '#!/bin/sh\nif [ "$2" = "4242" ]; then echo "/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux"; exit 0; fi\nexit 1\n')
          chmodSync(join(fakeBin, 'ps'), 0o700)

          if (mode === 'active') {
            writeUpgradeControlLock(homeDir, {
              id: '11111111-1111-4111-8111-111111111111',
              pid: process.pid,
              operation,
              createdAt: new Date().toISOString(),
            })
          } else if (mode === 'corrupt-json') {
            writeUpgradeControlLock(homeDir, '{not-valid-json')
          } else if (mode === 'symlink') {
            const dataDir = join(homeDir, '.omnimux-dev-upgrade-control', 'data-directory')
            const target = join(scratch, 'real.json')
            mkdirSync(dataDir, { recursive: true })
            writeFileSync(target, '{"id":"x","pid":1,"operation":"op","createdAt":"now"}\n')
            symlinkSync(target, join(dataDir, 'operation.lock'))
          } else if (mode === 'oversized') {
            writeUpgradeControlLock(homeDir, 'x'.repeat(9000))
          } else if (mode === 'dead-pid') {
            writeUpgradeControlLock(homeDir, {
              id: '22222222-2222-4222-8222-222222222222',
              pid: exitedPid,
              operation,
              createdAt: new Date().toISOString(),
            })
          } else if (mode === 'active-json-only') {
            const controlDir = join(homeDir, '.omnimux-dev-upgrade-control')
            mkdirSync(controlDir, { recursive: true })
            writeFileSync(join(controlDir, 'active.json'), '{"id":"sw","recoveryDir":"/nas/r4"}\n')
          }

          const env = {
            ...cleanEnv(),
            HOME: homeDir,
            PATH: `${fakeBin}:/usr/bin:/bin`,
            OMNIMUX_LOCK_TRACE: traceFile,
          }
          delete env.DSH_AGENT_SESSION
          delete env.AGENT_ROLE
          delete env.CI

          const devRes = spawnSync(process.execPath, [join('scripts', 'omnimux.mjs'), 'restart', 'dev'], {
            cwd: appDir,
            env,
            encoding: 'utf8',
          })

          if (mode === 'dead-pid' || mode === 'active-json-only') {
            assert.equal(devRes.status, 0, `${mode}: ${devRes.stderr}`)
            assert.equal(existsSync(traceFile), true)
            assert.equal(readFileSync(traceFile, 'utf8').includes('pkill'), false, `${mode}: restart dev must not call pkill`)
          } else {
            assert.equal(devRes.status, 1, `${mode} should fail: ${devRes.stdout}`)
            assert.match(devRes.stderr, /升级|operation\.lock/u)
            assert.equal(existsSync(traceFile), false, `${mode} must not invoke pkill/open`)
          }

          if (mode === 'active') {
            const prodRes = spawnSync(process.execPath, [join('scripts', 'omnimux.mjs'), 'restart', 'prod'], {
              cwd: appDir,
              env,
              encoding: 'utf8',
            })
            assert.equal(prodRes.status, 0, `prod must remain unblocked: ${prodRes.stderr}`)
          }
        } finally {
          rmSync(scratch, { recursive: true, force: true })
        }
      },
    ),
    { numRuns: 18 },
  )
})

test('omnimux-dev-reset.sh refuses mutations during an active Dev upgrade lock while allowing --help', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'omnimux-dev-reset-lock-'))
  try {
    const homeDir = join(scratch, 'home')
    const profileDir = join(homeDir, '.omnimux-dev', 'profiles', 'omnimux')
    mkdirSync(profileDir, { recursive: true })
    const patchPath = join(profileDir, 'cordis.patch.yml')
    const original = '- id: omnimux\n  config:\n    runtimeMode: local\n'
    writeFileSync(patchPath, original)
    writeUpgradeControlLock(homeDir, {
      id: '33333333-3333-4333-8333-333333333333',
      pid: process.pid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })

    const env = { ...cleanEnv(), HOME: homeDir }
    const helpRes = spawnSync('bash', [join(appDir, 'scripts', 'omnimux-dev-reset.sh'), '--help'], {
      cwd: appDir,
      env,
      encoding: 'utf8',
    })
    assert.equal(helpRes.status, 0, helpRes.stderr)

    const blockedRes = spawnSync('bash', [join(appDir, 'scripts', 'omnimux-dev-reset.sh')], {
      cwd: appDir,
      env,
      encoding: 'utf8',
    })
    assert.equal(blockedRes.status, 3, blockedRes.stdout + blockedRes.stderr)
    assert.match(blockedRes.stderr, /升级|operation\.lock/u)
    assert.equal(readFileSync(patchPath, 'utf8'), original)
    assert.deepEqual(readdirSync(profileDir), ['cordis.patch.yml'])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('real acquireDesktopDataOperationLock interoperates end-to-end with dev-upgrade-lock, omnimux.mjs restart dev, and omnimux-dev-reset.sh', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'dev-upgrade-lock-interop-'))
  try {
    const homeDir = join(scratch, 'home')
    const devHome = join(homeDir, '.omnimux-dev')
    const userDataDir = join(homeDir, '.omnimux-dev-upgrade-control')
    const profileDir = join(devHome, 'profiles', 'omnimux')
    const fakeBin = join(scratch, 'bin')
    const traceFile = join(scratch, 'trace')
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(join(profileDir, 'cordis.patch.yml'), '- id: omnimux\n  config: {}\n')
    for (const cmd of ['pkill', 'sleep', 'open', 'osascript']) {
      const bin = join(fakeBin, cmd)
      writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' '${cmd}' "$@" >> "$OMNIMUX_LOCK_TRACE"\n`)
      chmodSync(bin, 0o700)
    }
    writeFileSync(join(fakeBin, 'pgrep'), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fakeBin, 'pgrep'), 0o700)
    writeFileSync(join(fakeBin, 'ps'), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fakeBin, 'ps'), 0o700)

    const lease = acquireDesktopDataOperationLock(userDataDir, 'Dev profile upgrade')
    try {
      const inspected = inspectDevUpgradeLock({ devHome })
      assert.equal(inspected.busy, true)
      assert.equal(inspected.reason, 'active-lock')
      assert.equal(inspected.owner?.pid, process.pid)

      const env = { ...cleanEnv(), HOME: homeDir, PATH: `${fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`, OMNIMUX_LOCK_TRACE: traceFile }
      delete env.DSH_AGENT_SESSION
      delete env.AGENT_ROLE
      delete env.CI
      const blockedRestart = spawnSync(process.execPath, [join('scripts', 'omnimux.mjs'), 'restart', 'dev'], {
        cwd: appDir,
        env,
        encoding: 'utf8',
      })
      assert.equal(blockedRestart.status, 1)
      assert.match(blockedRestart.stderr, /Dev profile upgrade/)
      assert.equal(existsSync(traceFile), false)

      const blockedReset = spawnSync('bash', [join(appDir, 'scripts', 'omnimux-dev-reset.sh')], {
        cwd: appDir,
        env,
        encoding: 'utf8',
      })
      assert.equal(blockedReset.status, 3)
      assert.match(blockedReset.stderr, /Dev profile upgrade/)
    } finally {
      lease.release()
    }

    assert.equal(inspectDevUpgradeLock({ devHome }).busy, false)
    // Simulate launch confirmation after fake `open` writes to trace file.
    writeFileSync(join(fakeBin, 'pgrep'), '#!/bin/sh\nif [ -f "$OMNIMUX_LOCK_TRACE" ]; then echo 4242; exit 0; fi\nexit 1\n')
    chmodSync(join(fakeBin, 'pgrep'), 0o700)
    writeFileSync(join(fakeBin, 'ps'), '#!/bin/sh\nif [ "$2" = "4242" ]; then echo "/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux"; exit 0; fi\nexit 1\n')
    chmodSync(join(fakeBin, 'ps'), 0o700)
    const envAfter = { ...cleanEnv(), HOME: homeDir, PATH: `${fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`, OMNIMUX_LOCK_TRACE: traceFile }
    delete envAfter.DSH_AGENT_SESSION
    delete envAfter.AGENT_ROLE
    delete envAfter.CI
    const allowedRestart = spawnSync(process.execPath, [join('scripts', 'omnimux.mjs'), 'restart', 'dev'], {
      cwd: appDir,
      env: envAfter,
      encoding: 'utf8',
    })
    assert.equal(allowedRestart.status, 0, allowedRestart.stderr)
    const traceText = readFileSync(traceFile, 'utf8')
    assert.equal(traceText.includes('pkill'), false, 'restart dev must never call pkill')
    assert.equal(traceText.includes('open\n-a\nOmniMux Dev'), true, 'restart dev should launch via open')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('release:mac scripts export vendored pins and both arch env variables to dist:mac', () => {
  const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'))
  const scripts = pkg.scripts ?? {}
  for (const [arch, scriptName, command] of [
    ['arm64', 'release:mac:arm64', scripts['release:mac:arm64']],
    ['x64', 'release:mac:x64', scripts['release:mac:x64']],
  ]) {
    assert.equal(typeof command, 'string', `missing app/package.json script ${scriptName}`)
    const distSegment = command
      .split('&&')
      .map(segment => segment.trim())
      .find(segment => /\byarn\s+workspace\s+dsh-desktop-next\s+dist:mac\b/u.test(segment))
    assert.ok(distSegment, `${scriptName} must invoke yarn workspace dsh-desktop-next dist:mac`)
    for (const token of [
      'DSH_AA_USE_VENDORED=1',
      'DSH_MARKET_USE_VENDORED=1',
      `DSH_MAC_RELEASE_ARCH=${arch}`,
      `DSH_MAC_RELEASE_ARCHS=${arch}`,
      `DSH_MAC_RELEASE_OUTPUT=dist/release-assets/${arch}`,
    ]) {
      assert.ok(
        distSegment.split(/\s+/u).includes(token),
        `${scriptName} dist:mac segment must include ${token}; got: ${distSegment}`,
      )
    }
  }

  const releaseAllSource = readFileSync(join(appDir, 'dsh-desktop-next', 'scripts', 'release-mac-all.ts'), 'utf8')
  assert.match(releaseAllSource, /DSH_AA_USE_VENDORED:\s*'1'/u)
  assert.match(releaseAllSource, /DSH_MARKET_USE_VENDORED:\s*'1'/u)
  assert.match(releaseAllSource, /DSH_MAC_RELEASE_ARCH:\s*arch\b/u)
  assert.match(releaseAllSource, /DSH_MAC_RELEASE_ARCHS:\s*arch\b/u)
})
