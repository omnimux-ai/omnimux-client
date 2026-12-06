import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { describe, it } from 'node:test'
import { launchAgentLogin, probeAgentAuth } from './auth.js'

const HOME = '/home/test'

/**
 * execFile-shaped rejection: a non-zero exit surfaces as an error carrying the
 * numeric exit code, exactly what `promisify(execFile)` produces.
 * @param {number} code
 * @param {{ stdout?: string, stderr?: string }} [output]
 */
function exitError(code, { stdout = '', stderr = '' } = {}) {
  const error = new Error(`Command failed with exit code ${code}`)
  error.code = code
  error.stdout = stdout
  error.stderr = stderr
  return error
}

/**
 * A read-only `node:fs` stand-in over an in-memory file map, so credential
 * probing never touches the developer machine's real home directory.
 * @param {Array<[string, string]>} entries
 */
function virtualFs(entries) {
  const files = new Map(entries)
  const dirs = new Set()
  for (const file of files.keys()) {
    let dir = path.dirname(file)
    while (dir && dir !== path.dirname(dir)) {
      dirs.add(dir)
      dir = path.dirname(dir)
    }
  }
  const existsSync = (target) => files.has(String(target)) || dirs.has(String(target))
  const readFileSync = (target) => {
    const key = String(target)
    if (!files.has(key)) throw Object.assign(new Error(`ENOENT: no such file '${key}'`), { code: 'ENOENT' })
    return files.get(key)
  }
  const readdirSync = (target, options) => {
    const dir = String(target)
    const names = [...files.keys()]
      .filter((file) => path.dirname(file) === dir)
      .map((file) => path.basename(file))
    if (!dirs.has(dir) && names.length === 0) {
      throw Object.assign(new Error(`ENOENT: no such directory '${dir}'`), { code: 'ENOENT' })
    }
    if (options && options.withFileTypes) {
      return names.map((name) => ({ name, isFile: () => true, isDirectory: () => false }))
    }
    return names
  }
  return {
    existsSync,
    readFileSync,
    readdirSync,
    statSync: (target) => ({
      isFile: () => files.has(String(target)),
      isDirectory: () => dirs.has(String(target)),
    }),
    promises: {
      readFile: async (target) => readFileSync(target),
      readdir: async (target, options) => readdirSync(target, options),
    },
  }
}

const KIMI_CREDENTIALS = path.join(HOME, '.kimi-code', 'credentials', 'kimi-code.json')
const QWEN_CREDENTIALS = path.join(HOME, '.qwen', 'oauth_creds.json')

describe('probeAgentAuth · claude (command probe)', () => {
  it('reports signed-in on exit 0', async () => {
    const calls = []
    const result = await probeAgentAuth('claude', {
      home: HOME,
      fsImpl: virtualFs([]),
      run: async (bin, args, opts) => {
        calls.push({ bin, args, opts })
        return { stdout: '{"loggedIn":true,"authMethod":"oauth"}\n', stderr: '' }
      },
    })
    assert.deepEqual(result, { state: 'signed-in', method: 'command' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].bin, 'claude')
    assert.deepEqual(calls[0].args, ['auth', 'status'])
    assert.equal(calls[0].opts.timeout, 5000, 'the command probe must time out at 5 s')
  })

  it('honours an explicit timeoutMs', async () => {
    const calls = []
    await probeAgentAuth('claude', {
      home: HOME,
      timeoutMs: 1234,
      run: async (bin, args, opts) => {
        calls.push({ bin, args, opts })
        return { stdout: '{"loggedIn":true}', stderr: '' }
      },
    })
    assert.equal(calls[0].opts.timeout, 1234)
  })

  it('reports signed-out on exit 1', async () => {
    const result = await probeAgentAuth('claude', {
      home: HOME,
      run: async () => {
        throw exitError(1, { stderr: 'Not logged in. Run claude auth login to authenticate.' })
      },
    })
    assert.deepEqual(result, { state: 'signed-out', method: 'command' })
  })

  it('reports unknown — never signed-out — when the process cannot be spawned', async () => {
    const result = await probeAgentAuth('claude', {
      home: HOME,
      run: async () => {
        throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' })
      },
    })
    assert.equal(result.state, 'unknown')
    assert.equal(result.method, 'command')
    assert.notEqual(result.state, 'signed-out', 'a spawn failure is not proof of being signed out')
  })

  it('reports unknown — never signed-out — on a timeout', async () => {
    const result = await probeAgentAuth('claude', {
      home: HOME,
      run: async () => {
        throw Object.assign(new Error('Command failed: ETIMEDOUT'), {
          code: 'ETIMEDOUT',
          killed: true,
          signal: 'SIGTERM',
        })
      },
    })
    assert.equal(result.state, 'unknown')
    assert.notEqual(result.state, 'signed-out', 'a timeout is not proof of being signed out')
  })

  it('reports unknown for an exit code that is neither 0 nor 1', async () => {
    const result = await probeAgentAuth('claude', {
      home: HOME,
      run: async () => {
        throw exitError(2, { stderr: 'unexpected failure' })
      },
    })
    assert.equal(result.state, 'unknown')
    assert.notEqual(result.state, 'signed-out')
  })
})

describe('probeAgentAuth · codex (exit code is the only verdict)', () => {
  it('reports signed-in on exit 0 with empty stdout', async () => {
    const calls = []
    const result = await probeAgentAuth('codex', {
      home: HOME,
      fsImpl: virtualFs([]),
      run: async (bin, args) => {
        calls.push({ bin, args })
        return { stdout: '', stderr: 'Logged in using ChatGPT\n' }
      },
    })
    assert.deepEqual(result, { state: 'signed-in', method: 'command' })
    assert.equal(calls[0].bin, 'codex')
    assert.deepEqual(calls[0].args, ['login', 'status'])
  })

  it('reports signed-out on exit 1 with empty stdout', async () => {
    const result = await probeAgentAuth('codex', {
      home: HOME,
      run: async () => {
        throw exitError(1, { stderr: 'Not logged in\n' })
      },
    })
    assert.deepEqual(result, { state: 'signed-out', method: 'command' })
  })

  it('never parses stdout: a loggedIn:false payload on exit 0 stays signed-in', async () => {
    const result = await probeAgentAuth('codex', {
      home: HOME,
      run: async () => ({ stdout: '{"loggedIn":false}', stderr: '' }),
    })
    assert.equal(result.state, 'signed-in', 'codex has no JSON verdict; only the exit code decides')
  })

  it('resolves codex from extra GUI bin dirs and passes widened PATH under minimal Electron PATH', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-auth-path-'))
    const localBin = path.join(dir, '.local', 'bin')
    fs.mkdirSync(localBin, { recursive: true })
    const fakeCodex = path.join(localBin, 'codex')
    fs.writeFileSync(fakeCodex, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    try {
      const calls = []
      const result = await probeAgentAuth('codex', {
        home: dir,
        env: { HOME: dir, PATH: '/usr/bin:/bin' },
        run: async (bin, args, opts) => {
          calls.push({ bin, args, opts })
          return { stdout: '', stderr: 'Logged in using ChatGPT\n' }
        },
      })
      assert.deepEqual(result, { state: 'signed-in', method: 'command' })
      assert.equal(calls.length, 1)
      assert.equal(calls[0].bin, fs.realpathSync(fakeCodex))
      assert.ok(String(calls[0].opts?.env?.PATH || '').includes(path.dirname(fs.realpathSync(fakeCodex))))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('probeAgentAuth · kimi (file probe)', () => {
  it('reports signed-in when both token keys are non-empty', async () => {
    const fsImpl = virtualFs([[
      KIMI_CREDENTIALS,
      JSON.stringify({ access_token: 'access-value', refresh_token: 'refresh-value' }),
    ]])
    const result = await probeAgentAuth('kimi', { home: HOME, fsImpl })
    assert.deepEqual(result, { state: 'signed-in', method: 'file' })
  })

  it('checks the configured Kimi profile for sign-in status', async () => {
    const configured = path.join(HOME, 'kimi-profile')
    const credential = path.join(configured, 'credentials', 'kimi-code.json')
    const fixture = JSON.stringify({ access_token: 'access-value', refresh_token: 'refresh-value' })
    const options = { home: HOME, env: { HOME, KIMI_CODE_HOME: configured } }
    const defaultOnly = virtualFs([[KIMI_CREDENTIALS, fixture]])
    assert.deepEqual(await probeAgentAuth('kimi', { ...options, fsImpl: defaultOnly }), { state: 'signed-out', method: 'file' })
    const selected = virtualFs([[credential, fixture]])
    assert.deepEqual(await probeAgentAuth('kimi', { ...options, fsImpl: selected }), { state: 'signed-in', method: 'file' })
  })

  it('reports signed-out when the credentials file is missing', async () => {
    const result = await probeAgentAuth('kimi', { home: HOME, fsImpl: virtualFs([]) })
    assert.deepEqual(result, { state: 'signed-out', method: 'file' })
  })

  it('reports unknown — never signed-out — for malformed JSON', async () => {
    const fsImpl = virtualFs([[KIMI_CREDENTIALS, '{ this is not json']])
    const result = await probeAgentAuth('kimi', { home: HOME, fsImpl })
    assert.equal(result.state, 'unknown')
    assert.equal(result.method, 'file')
    assert.notEqual(result.state, 'signed-out', 'an unreadable credential file is not a signed-out verdict')
  })

  it('reports signed-out when a required token is present but empty', async () => {
    const fsImpl = virtualFs([[
      KIMI_CREDENTIALS,
      JSON.stringify({ access_token: '', refresh_token: 'refresh-value' }),
    ]])
    const result = await probeAgentAuth('kimi', { home: HOME, fsImpl })
    assert.deepEqual(result, { state: 'signed-out', method: 'file' })
  })
})

describe('probeAgentAuth · qwen (file probe)', () => {
  it('reports signed-out when oauth_creds.json is missing', async () => {
    const result = await probeAgentAuth('qwen', { home: HOME, fsImpl: virtualFs([]) })
    assert.deepEqual(result, { state: 'signed-out', method: 'file' })
  })

  it('reports signed-in when access_token is non-empty', async () => {
    const fsImpl = virtualFs([[QWEN_CREDENTIALS, JSON.stringify({ access_token: 'qwen-access' })]])
    const result = await probeAgentAuth('qwen', { home: HOME, fsImpl })
    assert.deepEqual(result, { state: 'signed-in', method: 'file' })
  })

  it('reads the Qwen configuration in the CLI environment home', async () => {
    const fsImpl = virtualFs([[QWEN_CREDENTIALS, JSON.stringify({ access_token: 'qwen-access' })]])
    const result = await probeAgentAuth('qwen', { env: { HOME }, fsImpl })
    assert.deepEqual(result, { state: 'signed-in', method: 'file' })
  })
})

describe('probeAgentAuth · unknown agent', () => {
  it('answers unknown/none without running or reading anything', async () => {
    let ran = false
    const result = await probeAgentAuth('nope', {
      home: HOME,
      run: async () => {
        ran = true
        return { stdout: '', stderr: '' }
      },
      fsImpl: virtualFs([]),
    })
    assert.deepEqual(result, { state: 'unknown', method: 'none' })
    assert.equal(ran, false)
  })
})

describe('probeAgentAuth · token secrecy', () => {
  const SENTINEL = 'sk-ant-SENTINEL-TOKEN-DO-NOT-LEAK-4f9c2b7e'

  it('never echoes a token read from a credential file', async () => {
    const fsImpl = virtualFs([[
      KIMI_CREDENTIALS,
      JSON.stringify({ access_token: SENTINEL, refresh_token: `${SENTINEL}-refresh` }),
    ]])
    const result = await probeAgentAuth('kimi', { home: HOME, fsImpl })
    assert.equal(result.state, 'signed-in')
    const serialized = JSON.stringify(result)
    assert.equal(serialized.includes(SENTINEL), false, 'the token value must never reach the result')
    assert.equal(serialized.includes('access_token'), false, 'credential key names must not be echoed')
    assert.equal(serialized.includes('refresh_token'), false, 'credential key names must not be echoed')
  })

  it('never echoes a token printed by a command probe', async () => {
    const result = await probeAgentAuth('claude', {
      home: HOME,
      run: async () => ({ stdout: JSON.stringify({ loggedIn: true, accessToken: SENTINEL }), stderr: '' }),
    })
    assert.equal(result.state, 'signed-in')
    assert.equal(JSON.stringify(result).includes(SENTINEL), false, 'the token value must never reach the result')
  })
})

describe('launchAgentLogin', () => {
  it('refuses a non-darwin platform without running anything', async () => {
    let ran = false
    const result = await launchAgentLogin('claude', {
      platform: 'linux',
      home: HOME,
      run: async () => {
        ran = true
        return { stdout: '', stderr: '' }
      },
    })
    assert.deepEqual(result, { ok: false, error: 'unsupported-platform' })
    assert.equal(ran, false)
  })

  it('refuses an agent that has no account login entry point', async () => {
    let ran = false
    const result = await launchAgentLogin('qwen', {
      platform: 'darwin',
      home: HOME,
      run: async () => {
        ran = true
        return { stdout: '', stderr: '' }
      },
    })
    assert.deepEqual(result, { ok: false, error: 'login-unsupported' })
    assert.equal(ran, false)
  })

  it('refuses an unknown agent id', async () => {
    const result = await launchAgentLogin('nope', {
      platform: 'darwin',
      home: HOME,
      run: async () => ({ stdout: '', stderr: '' }),
    })
    assert.deepEqual(result, { ok: false, error: 'unknown-agent' })
  })

  it('opens a terminal on darwin with a script built only from the capability table', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-agent-login-'))
    // Anything a request body could smuggle in must never reach the script.
    const HOSTILE = 'rm -rf / #request-supplied'
    try {
      const calls = []
      const result = await launchAgentLogin('claude', {
        platform: 'darwin',
        mode: 'terminal',
        home: HOME,
        scriptDir: dir,
        run: async (bin, args, opts) => {
          calls.push({ bin, args, opts })
          return { stdout: '', stderr: '' }
        },
        bin: HOSTILE,
        args: [HOSTILE],
        command: HOSTILE,
        body: { id: 'claude', args: [HOSTILE] },
      })
      assert.deepEqual(result, { ok: true, launched: true, mode: 'terminal' })

      const opener = calls.find((call) => call.bin === 'open')
      assert.ok(opener, 'darwin launch must use the `open` platform opener')
      assert.ok(opener.args.includes('Terminal'), 'the opener must target a real Terminal window')
      assert.ok(
        opener.args.some((arg) => String(arg).includes(dir)),
        'the opener must point at the generated login script',
      )

      const script = fs.readdirSync(dir)
        .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'))
        .join('\n')
      assert.match(script, /claude/, 'the script must invoke the CLI login binary')
      assert.match(script, /auth\s+login/, 'the script must carry the CLI login arguments')
      assert.equal(script.includes('rm -rf'), false, 'the script is assembled from server constants only')
      assert.equal(
        opener.args.some((arg) => String(arg).includes('rm -rf')),
        false,
        'request-supplied data must never reach the opener',
      )
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
      assert.equal(fs.existsSync(dir), false, 'temporary directory must be cleaned up')
    }
  })
  it('runs the login in a background pseudo-terminal without opening Terminal', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-agent-login-bg-'))
    try {
      const calls = []
      let unrefed = false
      const result = await launchAgentLogin('codex', {
        platform: 'darwin',
        home: dir,
        scriptDir: dir,
        run: async () => { throw new Error('background mode must not call open') },
        spawnImpl: (bin, args, opts) => {
          calls.push({ bin, args, opts })
          return { unref: () => { unrefed = true } }
        },
      })
      assert.equal(result.ok, true)
      assert.equal(result.mode, 'background')
      assert.match(result.logPath, /omnimux-codex-login\.log$/)
      assert.equal(fs.existsSync(result.logPath), true, 'the background login log must be created')
      assert.equal(calls.length, 1)
      assert.equal(calls[0].bin, '/usr/bin/script')
      assert.deepEqual(calls[0].args.slice(0, 2), ['-q', '/dev/null'])
      assert.equal(path.basename(calls[0].args[2]), 'codex')
      assert.deepEqual(calls[0].args.slice(3), ['login'])
      assert.equal(calls[0].opts.detached, true)
      assert.equal(calls[0].opts.cwd, dir)
      assert.equal(typeof calls[0].opts.stdio[1], 'number')
      assert.equal(calls[0].opts.stdio[1], calls[0].opts.stdio[2])
      assert.equal(calls[0].opts.env.OMNIMUX_ACCESS_TOKEN, undefined, 'host secrets must not leak to the CLI')
      assert.equal(calls[0].opts.env.HOME, dir)
      assert.equal(unrefed, true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('launches a GUI-discovered CLI by absolute path in both login modes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omnimux cli's login-"))
    try {
      const binDir = path.join(dir, '.local', 'bin')
      fs.mkdirSync(binDir, { recursive: true })
      const binPath = path.join(binDir, 'codex')
      fs.writeFileSync(binPath, '', { mode: 0o700 })
      const expected = fs.realpathSync(binPath)
      const env = {
        ...process.env,
        HOME: dir,
        PATH: '/usr/bin:/bin',
        CODEX_HOME: undefined,
        CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
        KIMI_CODE_HOME: path.join(dir, 'kimi'),
      }
      const options = { platform: 'darwin', home: dir, scriptDir: dir, env }
      let spawned
      const background = await launchAgentLogin('codex', {
        ...options,
        spawnImpl: (bin, args, spawnOptions) => {
          spawned = { bin, args, env: spawnOptions.env }
          return { unref() {} }
        },
      })
      assert.equal(background.ok, true)
      assert.deepEqual(spawned.args.slice(2), [expected, 'login'])
      assert.ok(spawned.env.PATH.startsWith(path.dirname(expected) + ':'))
      assert.equal(spawned.env.CLAUDE_CONFIG_DIR, env.CLAUDE_CONFIG_DIR)
      assert.equal(spawned.env.KIMI_CODE_HOME, env.KIMI_CODE_HOME)
      assert.equal(Object.hasOwn(spawned.env, 'CODEX_HOME'), false)

      const terminal = await launchAgentLogin('codex', {
        ...options,
        mode: 'terminal',
        run: async (_bin, args) => {
          const script = fs.readFileSync(args.at(-1), 'utf8')
          const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
          const lines = script.split('\n')
          assert.ok(lines.includes('export HOME=' + quote(dir)))
          assert.ok(lines.includes('export PATH=' + quote(spawned.env.PATH)))
          assert.ok(lines.includes('export CLAUDE_CONFIG_DIR=' + quote(env.CLAUDE_CONFIG_DIR)))
          assert.ok(lines.includes('export KIMI_CODE_HOME=' + quote(env.KIMI_CODE_HOME)))
          assert.ok(lines.includes('unset CODEX_HOME'), 'Terminal must clear its profile override when the Host has none')
          assert.ok(lines.includes(quote(expected) + ' login'))
        },
      })
      assert.equal(terminal.ok, true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports launch-failed when the background spawn throws', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-agent-login-bg-'))
    try {
      const result = await launchAgentLogin('codex', {
        platform: 'darwin',
        home: dir,
        scriptDir: dir,
        spawnImpl: () => { throw new Error('spawn denied') },
      })
      assert.deepEqual(result, { ok: false, error: 'launch-failed' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces an asynchronous spawn error as launch-failed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-agent-login-bg-'))
    try {
      const child = new EventEmitter()
      child.unref = () => {}
      const pending = launchAgentLogin('codex', {
        platform: 'darwin',
        home: dir,
        scriptDir: dir,
        spawnImpl: () => {
          setImmediate(() => child.emit('error', new Error('spawn ENOENT')))
          return child
        },
      })
      const result = await pending
      assert.deepEqual(result, { ok: false, error: 'launch-failed' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('surfaces an early non-zero exit as launch-failed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-agent-login-bg-'))
    try {
      const child = new EventEmitter()
      child.unref = () => {}
      const pending = launchAgentLogin('codex', {
        platform: 'darwin',
        home: dir,
        scriptDir: dir,
        spawnImpl: () => {
          setImmediate(() => child.emit('exit', 1))
          return child
        },
      })
      const result = await pending
      assert.deepEqual(result, { ok: false, error: 'launch-failed' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('honours OMNIMUX_CLI_LOGIN_MODE=terminal', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-agent-login-env-'))
    const previous = process.env.OMNIMUX_CLI_LOGIN_MODE
    process.env.OMNIMUX_CLI_LOGIN_MODE = 'terminal'
    try {
      const calls = []
      const result = await launchAgentLogin('claude', {
        platform: 'darwin',
        home: dir,
        scriptDir: dir,
        run: async (bin, args) => { calls.push({ bin, args }); return { stdout: '', stderr: '' } },
      })
      assert.equal(result.mode, 'terminal')
      assert.equal(calls[0].bin, 'open')
      assert.ok(calls[0].args.includes('Terminal'))
    } finally {
      if (previous === undefined) delete process.env.OMNIMUX_CLI_LOGIN_MODE
      else process.env.OMNIMUX_CLI_LOGIN_MODE = previous
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

})

describe('CLI-owned vendor login', () => {
  it('requires Cursor to report an explicit status and ignores generic exit codes', async () => {
    const fakeBin = path.join(HOME, 'bin', 'cursor-agent')
    const fsImpl = virtualFs([[fakeBin, '']])
    const env = { HOME, PATH: path.dirname(fakeBin) }
    const status = async (probe) => probeAgentAuth('cursor', {
      env, fsImpl, platform: 'darwin',
      async run(bin, args) {
        assert.equal(bin, fakeBin)
        if (args[0] === '--version') return { stdout: '2026.03.11-6dfa30c' }
        assert.deepEqual(args, ['status'])
        return probe()
      },
    })
    assert.deepEqual(await status(() => ({ stdout: '\u001b[32m✓ Logged in as fixture\u001b[0m' })), {
      state: 'signed-in', method: 'command',
    })
    assert.deepEqual(await status(() => { throw exitError(1, { stderr: 'You are not logged in. Run cursor-agent login.' }) }), {
      state: 'signed-out', method: 'command',
    })
    assert.deepEqual(await status(() => { throw exitError(1, { stderr: 'Service unavailable' }) }), {
      state: 'unknown', method: 'command',
    })
    assert.deepEqual(await status(() => ({ stdout: 'Status command is unavailable' })), {
      state: 'unknown', method: 'command',
    })
  })

  it('prints an executable Linux command for an agent-only Grok alias and its actual profile', { skip: process.platform === 'win32' }, async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "omnimux login's "))
    try {
      const vendor = path.join(home, 'grok-build')
      fs.writeFileSync(vendor, '#!/bin/sh\nprintf "%s\\n" "$1" "$HOME" "$PWD" "$PATH" "$GROK_HOME" "${OMNIMUX_TEST_PRIVATE:-unset}"\n', { mode: 0o700 })
      fs.symlinkSync(vendor, path.join(home, 'agent'))
      const env = { HOME: home, PATH: home + ':/usr/bin:/bin', GROK_HOME: "profile's $(printf interpreted)", OMNIMUX_TEST_PRIVATE: 'fixture-private-value' }
      const result = await launchAgentLogin('grok', {
        env, platform: 'linux',
        run: async (bin, args) => {
          assert.equal(bin, fs.realpathSync(vendor))
          assert.deepEqual(args, ['--version'])
          return { stdout: 'grok 1.0.104 (fixture)' }
        },
      })
      assert.equal(result.error, 'unsupported-platform')
      assert.ok(result.manualCommand.includes('grok-build'))
      assert.ok(!result.manualCommand.includes(env.OMNIMUX_TEST_PRIVATE))
      const command = result.manualCommand + '; printf "%s\\n" "$HOME" "$GROK_HOME" "$PATH"'
      const output = execFileSync('/bin/sh', ['-c', command], {
        encoding: 'utf8', env: { HOME: '/tmp', PATH: '/usr/bin:/bin', GROK_HOME: 'old-profile' },
      }).trimEnd().split('\n')
      assert.deepEqual(output.slice(0, 2), ['login', home])
      assert.equal(fs.realpathSync(output[2]), fs.realpathSync(home))
      assert.equal(output[3].split(':')[0], fs.realpathSync(home))
      assert.deepEqual(output.slice(4), [env.GROK_HOME, 'unset', '/tmp', 'old-profile', '/usr/bin:/bin'])
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('quotes the actual Windows executable and profile and restores the PowerShell environment', async () => {
    const home = path.join(HOME, "worker's $profile")
    const alias = path.join(home, 'agent.exe')
    const vendor = path.join(home, "grok-build's.exe")
    const env = { HOME: home, PATH: home, USERPROFILE: home, GROK_HOME: "account's ${HOME} owner’s profile", OMNIMUX_TEST_PRIVATE: 'fixture-private-value' }
    const fsImpl = { ...virtualFs([[alias, '']]), realpathSync: () => vendor }
    const result = await launchAgentLogin('grok', {
      env, fsImpl, platform: 'win32',
      run: async (bin, args) => {
        assert.equal(bin, vendor)
        assert.deepEqual(args, ['--version'])
        return { stdout: 'grok 1.0.104 (fixture)' }
      },
    })
    const quote = (value) => "'" + value.replaceAll("'", "''") + "'"
    assert.equal(result.error, 'unsupported-platform')
    assert.ok(result.manualCommand.includes('& ' + quote(vendor) + " 'login'"))
    assert.ok(result.manualCommand.includes("'account''s ${HOME} owner’’s profile'"))
    assert.ok(result.manualCommand.includes('Push-Location -LiteralPath ' + quote(home)))
    assert.match(result.manualCommand, /finally/)
    assert.match(result.manualCommand, /Pop-Location/)
    assert.ok(!result.manualCommand.includes(env.OMNIMUX_TEST_PRIVATE))
  })

  it('keeps the verified Grok binary and configured profile in the visible login terminal', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omnimux cli's login-"))
    try {
      const guiPath = '/usr/bin:/bin'
      const env = { HOME: dir, PATH: guiPath, GROK_HOME: path.join(dir, "separate ' profile") }
      const dirBin = path.join(dir, '.local', 'bin')
      fs.mkdirSync(dirBin, { recursive: true })
      const grokPath = path.join(dirBin, 'grok')
      fs.writeFileSync(grokPath, '', { mode: 0o700 })
      const verified = fs.realpathSync(grokPath)
      const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
      const calls = []
      let probedPath
      const result = await launchAgentLogin('grok', {
        env, platform: 'darwin', scriptDir: dir, mode: 'background',
        spawnImpl: () => assert.fail('new vendor device prompts must not be logged by the background PTY'),
        async run(bin, args, options) {
          calls.push(bin)
          if (bin === verified) {
            assert.deepEqual(args, ['--version'])
            probedPath = options.env.PATH
            return { stdout: 'grok 1.0.104 (fixture)' }
          }
          assert.equal(bin, 'open')
          assert.deepEqual(args.slice(0, 2), ['-a', 'Terminal'])
          const script = fs.readFileSync(args[2], 'utf8').split('\n')
          assert.ok(script.includes('export GROK_HOME=' + quote(env.GROK_HOME)))
          assert.ok(probedPath.startsWith(path.dirname(verified) + ':'))
          assert.ok(script.includes('export PATH=' + quote(probedPath)))
          assert.ok(script.includes(quote(verified) + ' login'))
          return { stdout: '' }
        },
      })
      assert.deepEqual(result, { ok: true, launched: true, mode: 'terminal' })
      assert.deepEqual(calls, [verified, 'open'])
      assert.equal(fs.readdirSync(dir).some((entry) => entry.endsWith('.log')), false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
