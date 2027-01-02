import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_ANCHOR_CHARS,
  TASK_ANCHOR_NAME,
  createTaskAnchorStore,
  formatTaskAnchor,
  inspectToolResultFailure,
  mountTaskAnchor,
} from './task-anchor.js'

test('task anchor renders empty on cold-start and bounds length and LRU sessions', () => {
  assert.equal(formatTaskAnchor({}), '')

  const store = createTaskAnchorStore({ maxSessions: 2 })
  store.recordToolResult('s1', { toolName: 'products_search', isError: true, errorHint: 'x'.repeat(400) })
  store.recordToolResult('s2', { toolName: 'assets_list', isError: false })
  store.recordToolResult('s3', { toolName: 'clip_edit', isError: false })
  assert.equal(store.size(), 2)
  assert.equal(store.get('s1'), undefined)

  const long = formatTaskAnchor({
    domains: ['products', 'assets', 'workflow', 'clip', 'market'],
    pinnedModel: 'model-x',
    state: {
      objective: 'o'.repeat(300),
      lastTool: 'workflow_run',
      lastErrorHint: 'e'.repeat(300),
    },
  })
  assert.ok(long.length <= MAX_ANCHOR_CHARS)
  assert.match(long, /^\[OmniMux task anchor\]/)
})

test('mountTaskAnchor registers required interpolate=false context and cleans up on session/disposed', () => {
  let registered = null
  const handlers = new Map()
  const ctx = {
    get: (name) => (name === 'omnimuxToolDomains' ? { getActivatedDomains: () => ['products'] } : undefined),
    systemPrompt: {
      context(spec) {
        registered = spec
        return () => { registered = null }
      },
    },
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
  }
  const anchor = mountTaskAnchor(ctx, {
    sessionModelPreference: { get: (sid) => (sid === 'sess-1' ? { modelId: 'vid-pro' } : null) },
  })
  assert.equal(registered?.name, TASK_ANCHOR_NAME)
  assert.equal(registered?.required, true)
  assert.equal(registered?.interpolate, false)

  const agent = { id: 'sess-1', session: { id: 'sess-1' } }
  assert.equal(registered.text({ agent: undefined }), '')

  handlers.get('tools/result')({ agent, name: 'products_search' }, { isError: true, error: { remediation: 'Retry with query' } })
  const rendered = registered.text({ agent })
  assert.match(rendered, /Active domains: products/)
  assert.match(rendered, /Pinned model: vid-pro/)
  assert.match(rendered, /Recovery hint: Retry with query/)

  handlers.get('session/disposed')({ id: 'sess-1' })
  assert.equal(anchor.store.get('sess-1'), undefined)
  anchor.dispose()
  anchor.dispose()
  assert.equal(registered, null)
})

test('mountTaskAnchor extracts DSH error.info and structured JSON error envelopes', () => {
  const handlers = new Map()
  const systemPrompt = { context: () => () => {} }
  const ctx = {
    get: (name) => (name === 'systemPrompt' ? systemPrompt : undefined),
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
  }
  const anchor = mountTaskAnchor(ctx)
  const agent = { id: 'sess-2', session: { id: 'sess-2' } }

  handlers.get('tools/result')(
    { agent, name: 'gen_video' },
    { isError: true, error: { info: { code: 'E_TEST', message: 'rate limited' } } },
  )
  assert.equal(anchor.store.get('sess-2')?.lastErrorHint, 'rate limited')

  handlers.get('tools/result')(
    { agent, name: 'omnimux_publish_create' },
    {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({ error: { code: 'E_PREFLIGHT', remediation: 'Run dry_run first' } }) }],
    },
  )
  assert.equal(anchor.store.get('sess-2')?.lastErrorHint, 'Run dry_run first')
  anchor.dispose()
})

test('mountTaskAnchor recognizes non-throwing failure envelopes without misclassifying ok:true payloads', () => {
  const handlers = new Map()
  const systemPrompt = { context: () => () => {} }
  const ctx = {
    get: (name) => (name === 'systemPrompt' ? systemPrompt : undefined),
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
  }
  const anchor = mountTaskAnchor(ctx)
  const agent = { id: 'sess-3', session: { id: 'sess-3' } }

  handlers.get('tools/result')(
    { agent, name: 'social_publish_manage' },
    { isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'confirmation-required', message: 'Set confirm=true' }) }] },
  )
  assert.equal(anchor.store.get('sess-3')?.lastErrorHint, 'Set confirm=true')

  handlers.get('tools/result')(
    { agent, name: 'workflow_snapshot' },
    { isError: false, content: [{ type: 'text', text: JSON.stringify({ error: 'not-found', message: 'Workspace missing' }) }] },
  )
  assert.equal(anchor.store.get('sess-3')?.lastErrorHint, 'Workspace missing')

  handlers.get('tools/result')(
    { agent, name: 'workbench_open_tab' },
    { isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, applied: false, code: 'unknown-tab', message: 'Tab unsupported' }) }] },
  )
  assert.equal(anchor.store.get('sess-3')?.lastErrorHint, 'Tab unsupported')

  handlers.get('tools/result')(
    { agent, name: 'analytics_query_metrics' },
    { isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, errors: [] }) }] },
  )
  assert.equal(anchor.store.get('sess-3')?.lastErrorHint, undefined)

  handlers.get('tools/result')(
    { agent, name: 'ok_null_error' },
    { isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, error: null }) }] },
  )
  assert.equal(anchor.store.get('sess-3')?.lastErrorHint, undefined)

  handlers.get('tools/result')(
    { agent, name: 'ok_applied_false_no_code' },
    { isError: false, content: [{ type: 'text', text: JSON.stringify({ ok: true, applied: false }) }] },
  )
  assert.equal(anchor.store.get('sess-3')?.lastErrorHint, undefined)
  anchor.dispose()
})

test('inspectToolResultFailure ignores healthy diagnostic reports with ok:false while flagging real failure envelopes', () => {
  const basicDiagnosticsReport = {
    projectId: 'clip_demo_01',
    revision: 2,
    ok: false,
    issueCount: 1,
    issues: [{ code: 'timeline_gap', message: 'No visible video covers this interval.', fromSec: 1, toSec: 3 }],
  }
  const basicResult = {
    isError: false,
    content: [{ type: 'text', text: JSON.stringify(basicDiagnosticsReport) }],
  }

  const basicFailure = inspectToolResultFailure(basicResult)
  assert.equal(basicFailure.isError, false)
  assert.equal(basicFailure.errorHint, '')

  const handlers = new Map()
  const systemPrompt = { context: () => () => {} }
  const ctx = {
    get: (name) => (name === 'systemPrompt' ? systemPrompt : undefined),
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
  }
  const anchor = mountTaskAnchor(ctx)
  const agent = { id: 'sess-diag', session: { id: 'sess-diag' } }
  handlers.get('tools/result')({ agent, name: 'clip_diagnostics' }, basicResult)
  assert.equal(anchor.store.get('sess-diag')?.lastErrorHint, undefined)
  anchor.dispose()

  const relinkReport = {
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
  }
  const relinkResult = {
    isError: false,
    content: [{ type: 'text', text: JSON.stringify(relinkReport) }],
  }
  assert.equal(inspectToolResultFailure(relinkResult).isError, false)

  const multiBlockResult = {
    isError: false,
    content: [
      { type: 'text', text: JSON.stringify(basicDiagnosticsReport) },
      { type: 'text', text: JSON.stringify({ ok: false, error: 'secondary-failure' }) },
    ],
  }
  const multiBlockFailure = inspectToolResultFailure(multiBlockResult)
  assert.equal(multiBlockFailure.isError, true)
  assert.equal(multiBlockFailure.errorCode, 'secondary-failure')

  const prettyBasicResult = {
    isError: false,
    content: [{ type: 'text', text: JSON.stringify(basicDiagnosticsReport, null, 2) }],
  }
  assert.equal(inspectToolResultFailure(prettyBasicResult).isError, false)

  const failureEnvelopes = [
    { ok: false },
    { ok: false, issueCount: 0, issues: [] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 2, issues: [{ code: 'timeline_gap' }] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1.5, issues: [{ code: 'timeline_gap' }] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: '1', issues: [{ code: 'timeline_gap' }] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: ['bad arg'] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{}] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: '   ' }] },
    { revision: 2, ok: false, issueCount: 1, issues: [{ code: 'timeline_gap' }] },
    { projectId: 'clip_demo_01', ok: false, issueCount: 1, issues: [{ code: 'timeline_gap' }] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], error: 'bad-request' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], error: '' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], message: 'failed' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], code: 'E_FAIL' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], reason: 'denied' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], remediation: 'retry' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], errors: ['boom'] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], errors: 'boom' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], errors: [] },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], status: 'failed' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], status: 'ok' },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], applied: false },
    { projectId: 'clip_demo_01', revision: 2, ok: false, issueCount: 1, issues: [{ code: 'x' }], applied: 'partial' },
  ]
  for (const envelope of failureEnvelopes) {
    const result = {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(envelope) }],
    }
    assert.equal(
      inspectToolResultFailure(result).isError,
      true,
      `expected error envelope to be flagged: ${JSON.stringify(envelope)}`,
    )
  }
})
