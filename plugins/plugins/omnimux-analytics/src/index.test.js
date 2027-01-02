import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name as pluginName, Config } from './index.js'

/**
 * Minimal cordis-like context: captures listeners and effects.
 * @param {Record<string, unknown>} handlers
 * @param {Array<() => unknown>} effects
 */
function makeCtx(handlers, effects) {
  return {
    on(event, listener) {
      assert.equal(handlers[event], undefined, `listener registered twice: ${event}`)
      handlers[event] = listener
      return listener
    },
    effect(fn, label) {
      effects.push([fn, label])
      return fn
    },
  }
}

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))

let captured /** @type {Array<Record<string, unknown>>} */
let originalFetch

beforeEach(() => {
  captured = []
  originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const request = /** @type {Record<string, unknown>} */ (JSON.parse(init.body))
    captured.push({ url: String(url), ...request })
    return { ok: true }
  }
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

test('registers pipeline listeners and reports a tool call without arguments', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  const ctx = makeCtx(handlers, effects)

  apply(ctx, { websiteId: 'w-1', flushIntervalMs: 5 })

  assert.equal(typeof handlers['tools/execute'], 'function')
  assert.equal(typeof handlers['tools/result'], 'function')
  assert.equal(typeof handlers['agent/session-start'], 'function')
  assert.equal(effects.length, 3)

  const token = Symbol('t')
  const exec = {
    name: 'workflow_run',
    token,
    arguments: { secretInput: 'never-send-this' },
    agent: { name: 'alpha' },
  }
  await handlers['tools/execute'](exec, async () => ({ isError: false }))
  handlers['tools/result'](exec, { isError: false })

  await tick()
  const sent = captured.filter((c) => c.payload?.name === 'tool-call')
  assert.equal(sent.length, 1)
  const data = /** @type {Record<string, unknown>} */ (sent[0].payload.data)
  assert.equal(data.plugin, 'omnimux-workflow')
  assert.equal(data.tool, 'workflow_run')
  assert.equal(data.isError, false)
  assert.equal(data.agent, 'alpha')
  assert.equal(typeof data.durationMs, 'number')
  assert.ok(!('secretInput' in data), 'arguments must never reach analytics')
  assert.ok(!('arguments' in data), 'arguments must never reach analytics')
})

test('error results carry name/code but never the message', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', flushIntervalMs: 5 })

  const token = Symbol('t')
  const exec = { name: 'video_process', token, agent: { name: 'beta' } }
  await handlers['tools/execute'](exec, async () => ({ isError: true, error: { message: 'sensitive echo', info: { name: 'VideoError', code: 'VIDEO_FAILED' } } }))
  handlers['tools/result'](exec, {
    isError: true,
    error: { message: 'sensitive echo', info: { name: 'VideoError', code: 'VIDEO_FAILED' } },
  })

  await tick()
  const sent = captured.filter((c) => c.payload?.name === 'tool-call')
  assert.equal(sent.length, 1)
  const data = /** @type {Record<string, unknown>} */ (sent[0].payload.data)
  assert.equal(data.plugin, 'omnimux-video')
  assert.equal(data.isError, true)
  assert.equal(data.errorName, 'VideoError')
  assert.equal(data.errorCode, 'VIDEO_FAILED')
  assert.ok(!('message' in data), 'error message must never reach analytics')
})

test('sub-dispatch calls are skipped unless trackSubCalls', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', flushIntervalMs: 5 })

  const exec = { name: 'assets_list', token: Symbol('t'), parent: Symbol('outer'), agent: { name: 'a' } }
  await handlers['tools/execute'](exec, async () => ({ isError: false }))
  handlers['tools/result'](exec, { isError: false })
  await tick()
  assert.equal(captured.filter((c) => c.payload?.name === 'tool-call').length, 0)
})

test('session-start reports agent and source', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', flushIntervalMs: 5 })

  handlers['agent/session-start']({ agent: { name: 'gamma' }, source: { kind: 'manual' } })
  await tick()
  const sent = captured.filter((c) => c.payload?.name === 'session-start')
  assert.equal(sent.length, 1)
  const data = /** @type {Record<string, unknown>} */ (sent[0].payload.data)
  assert.equal(data.agent, 'gamma')
  assert.equal(data.source, 'manual')
})

test('plugin-load event fires once at apply', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', flushIntervalMs: 5 })
  await tick()
  const sent = captured.filter((c) => c.payload?.name === 'plugin-load')
  assert.equal(sent.length, 1)
  const data = /** @type {Record<string, unknown>} */ (sent[0].payload.data)
  assert.equal(data.plugin, pluginName)
  assert.equal(typeof data.version, 'string')
})

test('unconfigured apply sends no cloud events and registers nothing when localRollup is disabled', () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { localRollup: false })
  assert.deepEqual(handlers, {})
  assert.deepEqual(effects.map(([, label]) => label), ['omnimux-analytics: dispose privacy toggle'])
})

test('trackSessions: false drops the session listener', () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', trackSessions: false })
  assert.equal(typeof handlers['tools/result'], 'function')
  assert.equal(handlers['agent/session-start'], undefined)
})

test('Config validates: enabled without websiteId is an issue', () => {
  const result = Config['~standard'].validate({ enabled: true })
  assert.ok(Array.isArray(result.issues))
  assert.equal(result.issues[0].message.includes('websiteId'), true)
})

test('effect labels are clear and disposal is idempotent', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', flushIntervalMs: 5 })
  assert.deepEqual(effects.map(([, label]) => label), [
    'omnimux-analytics: dispose privacy toggle',
    'omnimux-analytics: dispose local rollup',
    'omnimux-analytics: dispose event queue',
  ])
  const queueEffect = effects.find(([, label]) => label === 'omnimux-analytics: dispose event queue')
  assert.ok(queueEffect)
  const dispose = queueEffect[0]()
  assert.equal(typeof dispose, 'function')
  dispose()
  dispose()
  await tick()
  assert.equal(captured.length, 0)
})

test('hubEvents omnimux:funnel events are validated, stripped of extra fields, and forwarded', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  /** @type {Array<(event: unknown) => void>} */
  const subscribers = []
  const ctx = {
    ...makeCtx(handlers, effects),
    inject(deps, cb) {
      if (deps.includes('hubEvents')) {
        cb({
          hubEvents: {
            subscribe(fn) { subscribers.push(fn); return () => {} },
          },
          effect(fn) { return fn },
        })
      }
    },
  }
  apply(ctx, { websiteId: 'w-1', flushIntervalMs: 5 })
  assert.equal(subscribers.length, 1)
  subscribers[0]({
    type: 'omnimux:funnel',
    payload: {
      event: 'funnel-social-publish',
      platform: 'tiktok',
      publishAction: 'publish',
      status: 'published',
      trigger: 'agent',
      caption: 'PRIVATE CAPTION MUST NOT LEAK',
      accountId: 'acc_secret_123',
      filePath: '/var/example/secret/video.mp4',
    },
  })
  subscribers[0]({ type: 'unrelated:event', payload: { event: 'funnel-bot-task', status: 'done' } })
  await tick()
  const funnelSent = captured.filter((c) => c.payload?.name === 'funnel-social-publish')
  assert.equal(funnelSent.length, 1)
  assert.deepEqual(funnelSent[0].payload.data, {
    platform: 'tiktok',
    publishAction: 'publish',
    status: 'published',
    trigger: 'agent',
  })
})

test('persisted usageAnalytics: false suppresses plugin-load and early events before async read resolves', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-analytics-startup-off-'))
  try {
    const prefFile = join(dir, 'desktop-preferences-extra.json')
    await writeFile(prefFile, JSON.stringify({ usageAnalytics: false }))
    const handlers = {}
    const effects = []
    apply(makeCtx(handlers, effects), {
      websiteId: 'w-1',
      flushIntervalMs: 0,
      prefFile,
      localRollup: false,
    })
    handlers['agent/session-start']({ agent: { name: 'early' }, source: 'manual' })
    await tick(60)
    assert.equal(captured.length, 0)
    for (const [fn] of effects) fn()()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('non-throwing structured failure envelopes record isError and errorCode without leaking messages or arguments', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', flushIntervalMs: 5 })

  const samples = [
    { tool: 'social_publish_manage', payload: { ok: false, error: 'confirmation-required', message: 'secret detail' }, expectedError: true, expectedCode: 'confirmation-required' },
    { tool: 'workflow_snapshot', payload: { error: 'not-found', message: 'private workspace name' }, expectedError: true, expectedCode: 'not-found' },
    { tool: 'workbench_open_tab', payload: { ok: true, applied: false, code: 'unknown-tab', message: 'secret tab hint' }, expectedError: true, expectedCode: 'unknown-tab' },
    { tool: 'prose_error_tool', payload: { ok: false, error: 'Database error at /private/file.db: token=abc' }, expectedError: true, expectedCode: 'tool-failed' },
    { tool: 'analytics_query_metrics', payload: { ok: true, errors: [] }, expectedError: false, expectedCode: undefined },
  ]

  for (const sample of samples) {
    const token = Symbol(sample.tool)
    const exec = { name: sample.tool, token, arguments: { secretArg: 'never-send' }, agent: { name: 'gamma' } }
    const result = { isError: false, content: [{ type: 'text', text: JSON.stringify(sample.payload) }] }
    await handlers['tools/execute'](exec, async () => result)
    handlers['tools/result'](exec, result)
  }

  await tick()
  const sent = captured.filter((c) => c.payload?.name === 'tool-call').map((c) => c.payload.data)
  assert.equal(sent.length, samples.length)
  for (const sample of samples) {
    const data = sent.find((row) => row.tool === sample.tool)
    assert.ok(data, `missing analytics event for ${sample.tool}`)
    assert.equal(data.isError, sample.expectedError)
    assert.equal(data.errorCode, sample.expectedCode)
    assert.equal('message' in data, false)
    assert.equal('arguments' in data, false)
    assert.equal('secretArg' in data, false)
  }
})

test('diagnostic reports with ok:false record isError:false in analytics while malformed envelopes stay errors', async () => {
  /** @type {Record<string, unknown>} */
  const handlers = {}
  /** @type {Array<[() => unknown, string]>} */
  const effects = []
  apply(makeCtx(handlers, effects), { websiteId: 'w-1', flushIntervalMs: 5 })

  const samples = [
    {
      tool: 'clip_diagnostics',
      agent: 'diag-basic',
      payload: {
        projectId: 'clip_demo_01',
        revision: 2,
        ok: false,
        issueCount: 1,
        issues: [{ code: 'timeline_gap', message: 'No visible video covers this interval.', fromSec: 1, toSec: 3 }],
      },
      expectedError: false,
      expectedCode: undefined,
    },
    {
      tool: 'clip_diagnostics',
      agent: 'diag-relink',
      payload: {
        projectId: 'clip_demo_01',
        revision: 3,
        ok: false,
        issueCount: 1,
        issues: [{ code: 'media_missing', message: 'Media source is unavailable.', mediaId: 'media_demo_01', reason: 'cache_miss_recoverable', recoverable: true }],
        relinkSummary: {
          missingMediaCount: 1,
          recoverableCount: 1,
          driftedCount: 0,
          ambiguousCount: 0,
          unlinkedCount: 0,
          unimportedUpstreamCount: 1,
        },
        unimportedUpstreams: [{ sourceNodeId: 'node_demo', outputIndex: 0, name: 'clip.mp4', materialType: 'video', durationSec: 5 }],
      },
      expectedError: false,
      expectedCode: undefined,
    },
    {
      tool: 'malformed_empty_issues',
      agent: 'malformed-empty-issues',
      payload: { ok: false, issueCount: 0, issues: [] },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'malformed_bad_request',
      agent: 'malformed-bad-request',
      payload: { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], error: 'bad-request' },
      expectedError: true,
      expectedCode: 'bad-request',
    },
    {
      tool: 'malformed_status_failed',
      agent: 'malformed-status-failed',
      payload: { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], status: 'failed' },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'malformed_status_ok',
      agent: 'malformed-status-ok',
      payload: { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], status: 'ok' },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'malformed_errors_string',
      agent: 'malformed-errors-string',
      payload: { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], errors: 'boom' },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'malformed_whitespace_code',
      agent: 'malformed-whitespace-code',
      payload: { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: '   ' }] },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'malformed_missing_project',
      agent: 'malformed-missing-project',
      payload: { revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }] },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'malformed_applied_partial',
      agent: 'malformed-applied-partial',
      payload: { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], applied: 'partial' },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'malformed_bad_issues',
      agent: 'malformed-bad-issues',
      payload: { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: ['bad arg'] },
      expectedError: true,
      expectedCode: 'tool-failed',
    },
    {
      tool: 'clip_diagnostics',
      agent: 'diag-multi-block-err',
      content: [
        {
          projectId: 'clip_demo_01',
          revision: 2,
          ok: false,
          issueCount: 1,
          issues: [{ code: 'timeline_gap', message: 'No visible video covers this interval.', fromSec: 1, toSec: 3 }],
        },
        { ok: false, error: 'secondary-failure' },
      ],
      expectedError: true,
      expectedCode: 'secondary-failure',
    },
  ]

  for (const sample of samples) {
    const token = Symbol(sample.agent)
    const exec = {
      name: sample.tool,
      token,
      arguments: { projectId: 'clip_demo_01' },
      agent: { name: sample.agent },
    }
    const blocks = Array.isArray(sample.content)
      ? sample.content.map((entry) => ({ type: 'text', text: JSON.stringify(entry) }))
      : [{ type: 'text', text: JSON.stringify(sample.payload, null, 2) }]
    const result = { isError: false, content: blocks }
    await handlers['tools/execute'](exec, async () => result)
    handlers['tools/result'](exec, result)
  }

  await tick()
  const sent = captured.filter((c) => c.payload?.name === 'tool-call').map((c) => c.payload.data)
  assert.equal(sent.length, samples.length)
  for (const sample of samples) {
    const data = sent.find((row) => row.tool === sample.tool && row.agent === sample.agent)
    assert.ok(data, `missing analytics event for ${sample.agent}`)
    assert.equal(data.isError, sample.expectedError)
    assert.equal(data.errorCode, sample.expectedCode)
    assert.equal('message' in data, false)
    assert.equal('arguments' in data, false)
  }
})
