import assert from 'node:assert/strict'
import test from 'node:test'
import { createCatalogTelemetry, mountCatalogTelemetry } from './catalog-telemetry.js'

function jsonResult(payload, isError = false) {
  return {
    isError,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  }
}

test('createCatalogTelemetry tracks search hits, zero-hit, detail, instantiate, brief, and cold generation without PII', () => {
  const logs = []
  const preboundSet = new Set(['sess-prebound'])
  const telemetry = createCatalogTelemetry({
    maxSessions: 3,
    hasPreboundTemplate: (sid) => preboundSet.has(sid),
    logger: { debug: (msg, data) => logs.push({ msg, data }) },
  })

  // Cold generation on sess-cold increments skippedDiscoveryGenerations
  telemetry.recordToolResult('sess-cold', 'omnimux_video_submit', jsonResult({ ok: true, prompt: 'SECRET_PROMPT_XYZ' }))
  assert.equal(telemetry.getSessionStats('sess-cold')?.skippedDiscoveryGenerations, 1)
  assert.equal(telemetry.getSessionStats('sess-cold')?.discoveryBeforeGenRate, 0)

  // Search -> detail -> generation on sess-search does NOT count as skipped
  telemetry.recordToolResult(
    'sess-search',
    'omnimux_catalog_search',
    jsonResult({ ok: true, mode: 'search', query: 'PRIVATE_QUERY_TOKEN', total_hits: 0, items: [] }),
  )
  telemetry.recordToolResult(
    'sess-search',
    'omnimux_catalog_search',
    jsonResult({ ok: true, mode: 'search', query: 'ANOTHER_PRIVATE_QUERY', total_hits: 4 }),
  )
  telemetry.recordToolResult(
    'sess-search',
    'omnimux_catalog_search',
    jsonResult({ ok: true, mode: 'detail', source: 'template', item: { prompt: 'SECRET_TPL' } }),
  )
  telemetry.recordToolResult(
    'sess-search',
    'workflow_templates',
    jsonResult({ ok: true, action: 'get', template: { id: 'app-builtin-product-video' } }),
  )
  telemetry.recordToolResult(
    'sess-search',
    'workflow_templates',
    jsonResult({ ok: true, action: 'instantiate', templateId: 'app-builtin-product-video' }),
  )
  telemetry.recordToolResult(
    'sess-search',
    'workflow_templates',
    jsonResult({ ok: true, action: 'list', total: 10, items: [{ id: 'a' }] }),
  )
  // Save/delete should not be counted as search
  telemetry.recordToolResult(
    'sess-search',
    'workflow_templates',
    jsonResult({ ok: true, action: 'save', template: { id: 'tmpl_1' } }),
  )
  telemetry.recordToolResult('sess-search', 'omnimux_ask_creative_brief', jsonResult({ ok: true, status: 'submitted' }))
  telemetry.recordToolResult('sess-search', 'omnimux_ask_creative_brief', jsonResult({ ok: true, status: 'cancelled' }))
  telemetry.recordToolResult('sess-search', 'workflow_run', jsonResult({ ok: true }))

  const searchStats = telemetry.getSessionStats('sess-search')
  assert.equal(searchStats?.searchCalls, 3)
  assert.equal(searchStats?.zeroHitCalls, 1)
  assert.equal(searchStats?.zeroHitRate, 0.3333)
  assert.equal(searchStats?.detailReads, 2)
  assert.equal(searchStats?.templateInstantiations, 1)
  assert.equal(searchStats?.briefCalls, 2)
  assert.equal(searchStats?.briefSubmitted, 1)
  assert.equal(searchStats?.briefCancelled, 1)
  assert.equal(searchStats?.briefSubmitRate, 0.5)
  assert.equal(searchStats?.generationCalls, 1)
  assert.equal(searchStats?.skippedDiscoveryGenerations, 0)
  assert.equal(searchStats?.discoveryBeforeGenRate, 1)

  // Pre-bound template session counts as discovered before generating
  telemetry.recordToolResult('sess-prebound', 'omnimux_image_submit', jsonResult({ ok: true }))
  const preboundStats = telemetry.getSessionStats('sess-prebound')
  assert.equal(preboundStats?.preboundSessions, 1)
  assert.equal(preboundStats?.skippedDiscoveryGenerations, 0)
  assert.equal(preboundStats?.discoveryBeforeGenRate, 1)

  // Aggregate across all 3 sessions
  const agg = telemetry.getAggregateStats()
  assert.equal(agg.generationCalls, 3)
  assert.equal(agg.skippedDiscoveryGenerations, 1)
  assert.equal(agg.discoveryBeforeGenRate, 0.6667)
  assert.equal(agg.preboundSessions, 1)

  // LRU eviction
  telemetry.recordToolResult('sess-4', 'omnimux_video_submit', jsonResult({ ok: true }))
  assert.equal(telemetry.sessionCount(), 3)
  assert.equal(telemetry.getSessionStats('sess-cold'), null)

  // Zero-PII assertion: no query strings, prompts, or raw payloads in logs
  const serializedLogs = JSON.stringify(logs)
  assert.equal(serializedLogs.includes('PRIVATE_QUERY_TOKEN'), false)
  assert.equal(serializedLogs.includes('ANOTHER_PRIVATE_QUERY'), false)
  assert.equal(serializedLogs.includes('SECRET_PROMPT_XYZ'), false)
  assert.equal(serializedLogs.includes('SECRET_TPL'), false)

  // Failed workflow_templates, omnimux_catalog_search, and creative_brief calls are ignored
  assert.equal(
    telemetry.recordToolResult('sess-fail', 'workflow_templates', jsonResult({ error: 'confirmation-required', message: 'need confirm' })),
    null,
  )
  assert.equal(
    telemetry.recordToolResult('sess-fail', 'omnimux_catalog_search', jsonResult({ ok: false, error: 'invalid-limit' })),
    null,
  )
  assert.equal(
    telemetry.recordToolResult('sess-fail', 'omnimux_ask_creative_brief', jsonResult({ ok: false, error: 'no-interactive-client' })),
    null,
  )
  telemetry.recordToolResult('sess-fail', 'omnimux_video_submit', jsonResult({ ok: true }))
  const failStats = telemetry.getSessionStats('sess-fail')
  assert.equal(failStats?.searchCalls, 0)
  assert.equal(failStats?.briefCalls, 0)
  assert.equal(failStats?.skippedDiscoveryGenerations, 1)
})

test('mountCatalogTelemetry subscribes to tools/result and cleans up on session/disposed', () => {
  const handlers = new Map()
  const ctx = {
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
  }
  const tel = mountCatalogTelemetry(ctx)
  const agent = { session: { id: 'sess-mounted-012345' } }

  handlers.get('tools/result')({ agent, name: 'assets_search' }, jsonResult({ ok: true, total: 0, items: [] }))
  assert.equal(tel.getSessionStats('sess-mounted-012345')?.zeroHitCalls, 1)

  handlers.get('session/disposed')({ id: 'sess-mounted-012345' })
  assert.equal(tel.getSessionStats('sess-mounted-012345'), null)

  tel.dispose()
  tel.dispose()
  assert.equal(handlers.size, 0)
})

test('catalog telemetry counts cloud hits for inspiration_search and assets_search envelopes', () => {
  const events = []
  const tel = createCatalogTelemetry({ emit: (name, payload) => events.push({ name, payload }) })

  // inspiration_search: 0 local + 12 cloud => hitCount 12, zeroHit false
  const inspCloud = tel.recordToolResult('sess-cloud-1', 'inspiration_search', {
    content: [{ type: 'text', text: JSON.stringify({ count: 0, items: [], cloud_items: [{ id: '1' }], cloud_total: 12 }) }],
  })
  assert.equal(inspCloud?.hitCount, 12)
  assert.equal(inspCloud?.zeroHit, false)

  // inspiration_search: 0 local + 0 cloud => hitCount 0, zeroHit true
  const inspZero = tel.recordToolResult('sess-cloud-1', 'inspiration_search', {
    content: [{ type: 'text', text: JSON.stringify({ count: 0, items: [], cloud_items: [], cloud_total: 0 }) }],
  })
  assert.equal(inspZero?.hitCount, 0)
  assert.equal(inspZero?.zeroHit, true)

  // assets_search: 0 local + 20 cloud => hitCount 20, zeroHit false
  const assetCloud = tel.recordToolResult('sess-cloud-1', 'assets_search', {
    content: [{ type: 'text', text: JSON.stringify({ assets: [], cloud_assets: [{ id: 'a1' }], cloud_total: 20 }) }],
  })
  assert.equal(assetCloud?.hitCount, 20)
  assert.equal(assetCloud?.zeroHit, false)

  // assets_search: 0 local + cloud_assets array without cloud_total => hitCount 2, zeroHit false
  const assetArr = tel.recordToolResult('sess-cloud-1', 'assets_search', {
    content: [{ type: 'text', text: JSON.stringify({ assets: [], cloud_assets: [{ id: 'a1' }, { id: 'a2' }] }) }],
  })
  assert.equal(assetArr?.hitCount, 2)
  assert.equal(assetArr?.zeroHit, false)

  const snap = tel.getSessionStats('sess-cloud-1')
  assert.equal(snap.searchCalls, 4)
  assert.equal(snap.zeroHitCalls, 1)
  assert.equal(snap.zeroHitRate, 0.25)
  assert.equal(events.length, 4)

  // Cloud timeout with 0 hits must NOT inflate zeroHitCalls
  const timedOut = tel.recordToolResult('sess-cloud-2', 'inspiration_search', {
    content: [{ type: 'text', text: JSON.stringify({ count: 0, items: [], cloud_status: 'timeout', cloud_total: 0 }) }],
  })
  assert.equal(timedOut?.hitCount, undefined)
  assert.equal(timedOut?.zeroHit, undefined)
  assert.equal(tel.getSessionStats('sess-cloud-2')?.zeroHitCalls, 0)

  // Negative cloud_total clamps to 0 and total:0 does not shadow cloud_total:12
  const negClamped = tel.recordToolResult('sess-cloud-2', 'assets_search', {
    content: [{ type: 'text', text: JSON.stringify({ assets: [], cloud_total: -3 }) }],
  })
  assert.equal(negClamped?.hitCount, 0)
  assert.equal(negClamped?.zeroHit, true)

  const unshadowed = tel.recordToolResult('sess-cloud-2', 'inspiration_search', {
    content: [{ type: 'text', text: JSON.stringify({ total: 0, items: [], cloud_total: 12 }) }],
  })
  assert.equal(unshadowed?.hitCount, 12)
  assert.equal(unshadowed?.zeroHit, false)
})

test('catalog telemetry excludes workflow_run dry_run, charged:false, execution_id polling, and errors while counting real runs', () => {
  const tel = createCatalogTelemetry()
  const sid = 'sess-wf-telemetry'

  assert.equal(tel.recordToolResult(sid, 'workflow_run', jsonResult({ mode: 'dry_run', charged: false })), null)
  assert.equal(tel.recordToolResult(sid, 'workflow_run', jsonResult({ charged: false })), null)
  assert.equal(tel.recordToolResult(sid, 'workflow_run', jsonResult({ executionId: 'exec_1', status: 'running' }), { dry_run: true }), null)
  assert.equal(tel.recordToolResult(sid, 'workflow_run', jsonResult({ executionId: 'exec_1', status: 'running' }), { execution_id: 'exec_1' }), null)
  assert.equal(tel.recordToolResult(sid, 'workflow_run', jsonResult({ error: 'configuration_error' })), null)
  assert.equal(tel.recordToolResult(sid, 'workflow_run', jsonResult({ ok: false })), null)
  assert.equal(tel.recordToolResult(sid, 'workflow_run', jsonResult({ status: 'running' }, true)), null)
  assert.equal(tel.getSessionStats(sid), null)

  // camelCase dryRun=true is NOT implemented by workflow_run, so a real executionId result MUST still be counted
  const camelRun = tel.recordToolResult(sid, 'workflow_run', jsonResult({ executionId: 'exec_camel_1', status: 'running' }), { dryRun: true })
  assert.equal(camelRun?.kind, 'generation')
  const live = tel.recordToolResult(sid, 'workflow_run', jsonResult({ executionId: 'exec_real_1', status: 'running' }), { workspace_id: 'ws_1' })
  assert.equal(live?.kind, 'generation')
  assert.equal(tel.getSessionStats(sid)?.generationCalls, 2)

  // End-to-end mountCatalogTelemetry forwards exec.arguments
  const handlers = new Map()
  const mounted = mountCatalogTelemetry({
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
  })
  const agent = { session: { id: 'sess-wf-mounted' } }
  handlers.get('tools/result')(
    { agent, name: 'workflow_run', arguments: { workspace_id: 'ws_1', dry_run: true } },
    jsonResult({ executionId: 'exec_1', status: 'running' }),
  )
  handlers.get('tools/result')(
    { agent, name: 'workflow_run', arguments: { workspace_id: 'ws_1', execution_id: 'exec_1' } },
    jsonResult({ executionId: 'exec_1', status: 'running' }),
  )
  assert.equal(mounted.getSessionStats('sess-wf-mounted'), null)
  handlers.get('tools/result')(
    { agent, name: 'workflow_run', arguments: { workspace_id: 'ws_1' } },
    jsonResult({ executionId: 'exec_real_2', status: 'running' }),
  )
  assert.equal(mounted.getSessionStats('sess-wf-mounted')?.generationCalls, 1)
  mounted.dispose()
})
