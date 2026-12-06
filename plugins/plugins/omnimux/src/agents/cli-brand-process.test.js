import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { describe, it } from 'node:test'
import { launchAgentLogin } from './auth.js'
import { getAcpAgent } from './cli-registry.js'
import { getAgentCliAccount, getAgentCliCatalog, probeLocalAgent, resolveVerifiedAgentCliCommand, runAgentText } from './local.js'

describe('brand-specific CLI identity', () => {
  function vendorOptions(aliases) {
    const env = { HOME: '/fixture/home', PATH: '/fixture/bin' }
    const fsImpl = {
      existsSync: (file) => Object.hasOwn(aliases, file),
      realpathSync: (file) => aliases[file],
    }
    return { env, fsImpl, platform: 'darwin' }
  }

  it('keeps a rebranded cursor-agent executable out of the Cursor route', async () => {
    const grok = '/fixture/vendor/grok-1.0.104'
    const options = vendorOptions({ '/fixture/bin/cursor-agent': grok, '/fixture/bin/agent': grok })
    const calls = []
    const run = async (bin, args) => {
      calls.push([bin, args])
      return { stdout: 'grok 1.0.104 (fixture)' }
    }

    assert.deepEqual(await probeLocalAgent('cursor', run, options), { installed: false, version: '' })
    assert.equal(await resolveVerifiedAgentCliCommand('cursor', { ...options, run }), null)
    await assert.rejects(() => runAgentText({ ...options, run, id: 'cursor', prompt: 'test' }, {
      spawnProcess: () => assert.fail('a Grok executable must not receive a Cursor prompt'),
    }), (error) => error.code === 'agent-not-installed')
    assert.deepEqual(await probeLocalAgent('grok', run, options), { installed: true, version: 'grok 1.0.104 (fixture)' })
    const command = await resolveVerifiedAgentCliCommand('grok', { ...options, run })
    assert.equal(command.bin, grok)
    assert.equal(command.env.PATH.split(':')[0], '/fixture/vendor')
    assert.ok(calls.every(([bin, args]) => bin === grok && args.join(' ') === '--version'))
  })

  it('accepts a legacy vendor symlink but does not execute an unrelated generic agent', async () => {
    const cursor = '/fixture/vendor/cursor-agent-legacy'
    const run = async (bin) => {
      assert.equal(bin, cursor)
      return { stdout: '2026.03.11-6dfa30c\n' }
    }
    const options = vendorOptions({ '/fixture/bin/agent': cursor })
    assert.equal((await resolveVerifiedAgentCliCommand('cursor', { ...options, run })).bin, cursor)

    const unrelated = vendorOptions({ '/fixture/bin/agent': '/fixture/vendor/unrelated' })
    let ran = false
    assert.equal(await resolveVerifiedAgentCliCommand('cursor', { ...unrelated, run: async () => { ran = true } }), null)
    assert.equal(ran, false)
  })

  it('shares Grok discovery and auth, and prompts through the same binary and profile', async () => {
    const grok = '/fixture/vendor/grok'
    const base = vendorOptions({ '/fixture/bin/grok': grok })
    const scans = []
    const spawnProcess = (bin, args, options) => {
      assert.equal(bin, grok)
      assert.deepEqual(args, getAcpAgent('grok').args)
      assert.equal(options.env.HOME, base.env.HOME)
      scans.push(options.env.GROK_HOME)
      const fixture = `
        import { createInterface } from 'node:readline'
        const lines = createInterface({ input: process.stdin })
        const configOptions = [{ id: 'model', type: 'select', currentValue: 'vendor-model',
          options: [{ value: 'vendor-model', name: 'Vendor model' }] }]
        let modelSelected = false
        for await (const line of lines) {
          const { id, method, params } = JSON.parse(line)
          let response
          if (method === 'initialize') response = { result: { protocolVersion: 1 } }
          else if (method === 'session/new') response = process.env.GROK_HOME.endsWith('/signed-out')
            ? { error: { code: -32000, message: 'Authentication required' } }
            : { result: { sessionId: 'session', configOptions } }
          else if (method === 'session/set_config_option' && params.configId === 'model' && params.value === 'vendor-model') {
            modelSelected = true
            response = { result: { configOptions } }
          } else if (method === 'session/prompt' && modelSelected && params.prompt[0].text.includes('new CLI prompt')) {
            console.log(JSON.stringify({ jsonrpc: '2.0', method:'session/update', params: {
              sessionId: 'session', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'vendor response' } },
            } }))
            response = { result: { stopReason: 'end_turn' } }
          } else throw new Error('unexpected message')
          console.log(JSON.stringify({ jsonrpc: '2.0', id, ...response }))
        }
      `
      return spawn(process.execPath, ['--input-type=module', '-e', fixture], options)
    }
    const run = async () => ({ stdout: 'grok 1.0.104 (fixture)' })
    const signedIn = { ...base, run, spawnProcess, env: { ...base.env, GROK_HOME: '/fixture/signed-in' } }
    const signedOut = { ...signedIn, env: { ...base.env, GROK_HOME: '/fixture/signed-out' } }

    assert.deepEqual(await Promise.all([getAgentCliCatalog('grok', signedIn), getAgentCliAccount('grok', signedIn)]), [
      [{ id: 'vendor-model', name: 'Vendor model' }],
      'signed-in',
    ])
    assert.deepEqual(await Promise.all([getAgentCliCatalog('grok', signedOut), getAgentCliAccount('grok', signedOut)]), [
      [],
      'signed-out',
    ])
    assert.deepEqual(scans, ['/fixture/signed-in', '/fixture/signed-out'])
    const output = await runAgentText({ ...signedIn, id: 'grok', model: 'vendor-model', prompt: 'new CLI prompt' }, { spawnProcess })
    assert.equal(output, 'vendor response')
    assert.deepEqual(scans, ['/fixture/signed-in', '/fixture/signed-out', '/fixture/signed-in'])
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
