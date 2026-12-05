import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { probeClaudeCliModels, probeKimiCliModels } from './cli-subscription-models.js'

function claudeProcess(subtype, models) {
  const call = { signals: [], requests: [] }
  const spawn = (bin, args, options) => {
    Object.assign(call, { bin, args, options })
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.kill = (signal) => {
      call.signals.push(signal)
      queueMicrotask(() => child.emit('close'))
    }
    child.stdin.on('data', (data) => {
      const value = JSON.parse(data.toString())
      call.requests.push(value)
      const response = JSON.stringify({
        type: 'control_response',
        response: {
          request_id: value.request_id,
          subtype,
          response: { models, unrelated: { session: 'other control data' } },
        },
      })
      queueMicrotask(() => {
        child.stdout.write('banner\n' + response.slice(0, 23))
        child.stdout.write(response.slice(23) + '\n')
      })
    })
    return child
  }
  return { call, spawn }
}

test('Claude initialize exposes exact API model IDs without sending a user turn', async () => {
  const { call, spawn } = claudeProcess('success', [
    { value: 'sonnet', resolvedModel: 'claude-sonnet-fixture', displayName: 'Sonnet' },
    { value: 'sonnet[1m]', resolvedModel: 'claude-sonnet-fixture', displayName: 'Sonnet extended' },
    { value: 'opus', displayName: 'Unresolved alias' },
    { value: 'default', resolvedModel: 'claude-default-fixture', displayName: 'Default' },
    { value: 'claude-haiku-fixture', displayName: 'Haiku' },
    { value: 'claude-invalid\narg' },
  ])
  assert.deepEqual(await probeClaudeCliModels({ bin: 'claude', env: { OMNIMUX_TEST: '1' } }, spawn), [
    { id: 'claude-sonnet-fixture', name: 'Sonnet' },
    { id: 'claude-default-fixture' },
    { id: 'claude-haiku-fixture', name: 'Haiku' },
  ])
  assert.equal(call.bin, 'claude')
  assert.ok(call.args.includes('--no-session-persistence'))
  assert.ok(call.args.includes('--strict-mcp-config'))
  assert.deepEqual(JSON.parse(call.args[call.args.indexOf('--settings') + 1]), { disableAllHooks: true })
  assert.deepEqual(JSON.parse(call.args[call.args.indexOf('--mcp-config') + 1]), { mcpServers: {} })
  assert.deepEqual(call.options.stdio, ['pipe', 'pipe', 'ignore'])
  assert.equal(call.options.env.OMNIMUX_TEST, '1')
  assert.equal(call.options.env.PATH, process.env.PATH)
  assert.deepEqual(call.requests.map(({ type, request }) => ({ type, request })), [
    { type: 'control_request', request: { subtype: 'initialize' } },
  ])
  assert.deepEqual(call.signals, ['SIGTERM'])
})

test('Claude refuses a rejected initialize or absent CLI', async () => {
  const { spawn } = claudeProcess('error', [{ value: 'claude-fixture' }])
  assert.deepEqual(await probeClaudeCliModels({ bin: 'claude' }, spawn), [])
  assert.deepEqual(await probeClaudeCliModels({ bin: '', env: {} }, spawn), [])
  assert.deepEqual(await probeClaudeCliModels({ bin: 'omnimux-test-claude-not-installed' }), [])
})

test('Claude stops a runaway CLI before exposing any models', async () => {
  const { call, spawn } = claudeProcess('success', [
    { value: 'claude-fixture', description: 'a'.repeat(2 * 1024 * 1024) },
  ])
  assert.deepEqual(await probeClaudeCliModels({ bin: 'claude' }, spawn), [])
  assert.deepEqual(call.signals, ['SIGTERM'])
})

test('Kimi projects only the installed CLI managed route with its canonical model IDs', async () => {
  const list = {
    providers: {
      'managed:kimi-code': { type: 'kimi', oauth: { storage: 'file', key: 'oauth/kimi-code' }, additional: 'private config value' },
      custom: { type: 'kimi' },
    },
    models: {
      'kimi-code/fixture': { provider: 'managed:kimi-code', model: 'kimi-fixture', displayName: 'Kimi fixture' },
      'fixture-alias': { provider: 'managed:kimi-code', model: 'kimi-fixture', displayName: 'Other alias' },
      'other': { provider: 'custom', model: 'not-this-route' },
      'invalid': { provider: 'managed:kimi-code', model: '--invalid' },
      'kimi-code/new': { provider: 'managed:kimi-code', model: 'kimi-new-fixture', displayName: 'line\nbreak' },
    },
  }
  const models = await probeKimiCliModels({ bin: 'kimi', env: { OMNIMUX_TEST: '1' } }, async (bin, args, options) => {
    assert.equal(bin, 'kimi')
    assert.deepEqual(args, ['provider', 'list', '--json'])
    assert.equal(options.env.OMNIMUX_TEST, '1')
    assert.equal(options.env.PATH, process.env.PATH)
    assert.equal(options.timeout > 0 && options.maxBuffer > 0, true)
    return { stdout: JSON.stringify(list) }
  })
  assert.deepEqual(models, [{ id: 'kimi-fixture', name: 'Kimi fixture' }, { id: 'kimi-new-fixture' }])
})

test('Missing and malformed Kimi managed catalogues stay empty', async () => {
  for (const stdout of [
    'provider: unknown command',
    '{}',
    '{"providers":{"managed:kimi-code":{"type":"openai"}},"models":{"x":{"provider":"managed:kimi-code","model":"private-model"}}}',
    '{"providers":{"managed:kimi-code":{"type":"kimi","oauth":{"storage":"file","key":"oauth/other"}}},"models":{"x":{"provider":"managed:kimi-code","model":"different-slot"}}}',
  ]) {
    assert.deepEqual(await probeKimiCliModels({ bin: 'kimi' }, async () => ({ stdout })), [])
  }
})
