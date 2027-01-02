import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { findUndefinedPaths } from '../../../../scripts/agent-tools-suite/execution-guard.mjs'
import { validateToolContract } from '../../../../scripts/agent-tools-suite/schema-lint.mjs'
import { JSON_TOOL_OUTPUT } from './schema.js'
import {
  CREATIVE_BRIEF_REQUESTED_EVENT,
  CREATIVE_BRIEF_RESOLVED_EVENT,
  CREATIVE_BRIEF_TOOL_NAME,
  createCreativeBriefCoordinator,
  mountCreativeBriefTool,
  sanitizePreviewUrl,
} from './creative-brief.js'
import { registerCreativeBriefRoutes } from './creative-brief-http.js'

function createMockWebServer() {
  const routes = []
  return {
    register(route) {
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
    match(pathname) {
      const exact = routes.find((r) => r.kind === 'exact' && r.path === pathname)
      if (exact) return exact
      return routes.find((r) => r.kind === 'prefix' && pathname.startsWith(r.path)) || null
    },
  }
}

async function callRoute(webServer, { method, url, body, peer = {}, requestRejection }) {
  const pathname = new URL(url, 'http://127.0.0.1').pathname
  const route = webServer.match(pathname)
  assert.ok(route, `expected route for ${pathname}`)
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Object.assign(Readable.from(payload ? [payload] : []), {
    method,
    url,
    headers: payload ? { 'content-type': 'application/json' } : {},
  })
  let status = 0
  let rawBody = ''
  const res = {
    destroyed: false,
    writableEnded: false,
    headersSent: false,
    headers: {},
    writeHead(code, headers = {}) {
      status = code
      this.headersSent = true
      Object.assign(this.headers, headers)
    },
    end(chunk) {
      if (chunk) rawBody += String(chunk)
      this.writableEnded = true
    },
  }
  await route.handler(req, res, peer)
  return {
    status,
    headers: res.headers,
    json: rawBody ? JSON.parse(rawBody) : null,
    getConnection: () => ({ requestRejection: () => requestRejection }),
  }
}

function setupTool({ hubEvents, mediaResolver } = {}) {
  const registered = new Map()
  const coordinator = createCreativeBriefCoordinator({ hubEvents })
  mountCreativeBriefTool(
    { tools: { register: (def) => registered.set(def.name, def) } },
    { coordinator, mediaResolver, jsonOut: JSON_TOOL_OUTPUT },
  )
  const tool = registered.get(CREATIVE_BRIEF_TOOL_NAME)
  assert.ok(tool)
  return { tool, coordinator }
}

describe('sanitizePreviewUrl', () => {
  it('accepts managed relative routes and https URLs', () => {
    assert.equal(sanitizePreviewUrl('/omnimux/api/media/file?name=shot1.png'), '/omnimux/api/media/file?name=shot1.png')
    assert.equal(sanitizePreviewUrl('/omnimux-assets/api/assets/a1/files/f1'), '/omnimux-assets/api/assets/a1/files/f1')
    assert.equal(sanitizePreviewUrl('/omnimux-products/api/products/p1/media/m1'), '/omnimux-products/api/products/p1/media/m1')
    assert.equal(sanitizePreviewUrl('https://cdn.example.com/look.png'), 'https://cdn.example.com/look.png')
  })

  it('rejects unsafe schemes, host paths, traversal, and non-https origins', () => {
    const bad = [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:image/svg+xml,<svg/>',
      'blob:https://example.com/abc',
      '/home/example/secret.png',
      '/tmp/foo.png',
      'C:\\Windows\\system32\\x.png',
      '~/Pictures/a.png',
      '//evil.example/a.png',
      '/omnimux/../../etc/passwd',
      '/omnimux/%2e%2e/secret',
      'http://insecure.example/a.png',
      'https://user:pass@cdn.example.com/a.png',
      '',
      null,
    ]
    for (const item of bad) {
      assert.equal(sanitizePreviewUrl(item), null, `expected rejection for ${String(item)}`)
    }
  })
})

describe('omnimux_ask_creative_brief tool contract & host flow', () => {
  it('satisfies DSH schema-lint and 2000-char context budget', () => {
    const { tool } = setupTool()
    const lint = validateToolContract(tool)
    assert.equal(lint.valid, true, lint.errors.join('; '))
    assert.equal(tool.output, JSON_TOOL_OUTPUT)
    const size = JSON.stringify({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }).length
    assert.ok(size <= 2000, `expected <= 2000 chars, got ${size}`)
  })

  it('handles null, empty, invalid, and headless calls cleanly with lossless JSON', async () => {
    const hubEvents = createHubEventBus()
    const { tool } = setupTool({ hubEvents })

    for (const args of [null, {}, { question: 'Choose look', options: [] }]) {
      const res = await tool.execute(args, { agent: { session: { id: 's-1' } } })
      assert.equal(res.ok, false)
      assert.deepEqual(findUndefinedPaths(res), [])
    }

    const headless = await tool.execute(
      {
        question: 'Choose visual mood',
        options: [{ id: 'warm', label: 'Warm sunlight' }],
      },
      { agent: { session: { id: 's-1' } } },
    )
    assert.equal(headless.ok, false)
    assert.equal(headless.error, 'no-interactive-client')
    assert.deepEqual(findUndefinedPaths(headless), [])
  })

  it('rejects unsafe previewUrl/previewAssetId and maps mediaResolver handles without leaking local paths', async () => {
    const hubEvents = createHubEventBus()
    const events = []
    hubEvents.subscribe((ev) => events.push(ev))
    const { tool, coordinator } = setupTool({
      hubEvents,
      mediaResolver: {
        async resolveReference(ref) {
          if (ref === '@asset/a1') {
            return {
              ok: true,
              scope: 'library-file',
              path: '/private/host/path/never-leak.png',
              handle: { v: 1, scope: 'library-file', libraryAssetId: 'a1', fileId: 'f1' },
            }
          }
          return { ok: false, reason: 'not-found' }
        },
      },
    })

    const badUrl = await tool.execute(
      {
        question: 'Pick frame',
        options: [{ id: 'o1', label: 'Bad', previewUrl: '/home/example/private.png' }],
      },
      { agent: { session: { id: 's-sec' } } },
    )
    assert.equal(badUrl.ok, false)
    assert.equal(badUrl.error, 'invalid-preview-url')
    assert.equal(JSON.stringify(badUrl).includes('/home/example'), false)

    const badAsset = await tool.execute(
      {
        question: 'Pick frame',
        options: [{ id: 'o1', label: 'Bad', previewAssetId: 'file:///etc/hosts' }],
      },
      { agent: { session: { id: 's-sec' } } },
    )
    assert.equal(badAsset.ok, false)
    assert.equal(badAsset.error, 'invalid-preview-asset')

    const pendingPromise = tool.execute(
      {
        question: 'Pick frame',
        options: [
          { id: 'resolved', label: 'Managed Asset', previewAssetId: '@asset/a1' },
          { id: 'missing', label: 'Missing Asset', previewAssetId: '@asset/missing' },
        ],
      },
      { agent: { session: { id: 's-sec' } } },
    )

    await new Promise((r) => setImmediate(r))
    const reqEvent = events.find((e) => e.type === CREATIVE_BRIEF_REQUESTED_EVENT)
    assert.ok(reqEvent)
    const serialized = JSON.stringify(reqEvent.payload)
    assert.equal(serialized.includes('/private/host/path'), false)
    assert.equal(reqEvent.payload.options[0].previewUrl, '/omnimux-assets/api/assets/a1/files/f1')
    assert.equal(reqEvent.payload.options[0].previewStatus, 'ready')
    assert.equal(reqEvent.payload.options[1].previewUrl, null)
    assert.equal(reqEvent.payload.options[1].previewStatus, 'unavailable')

    const resolved = coordinator.resolve(reqEvent.payload.id, { selected: ['resolved'] })
    assert.equal(resolved.ok, true)
    const result = await pendingPromise
    assert.equal(result.ok, true)
    assert.deepEqual(result.selected, ['resolved'])
    assert.deepEqual(findUndefinedPaths(result), [])
  })

  it('serves authenticated HTTP pending/resolve routes with one-shot tokens and safe attachments', async () => {
    const hubEvents = createHubEventBus()
    const events = []
    hubEvents.subscribe((ev) => events.push(ev))
    const { tool, coordinator } = setupTool({ hubEvents })
    const webServer = createMockWebServer()
    const disposeRoutes = registerCreativeBriefRoutes(webServer, {
      creativeBrief: coordinator,
      getConnection: () => ({ requestRejection: () => 401 }),
    })

    try {
      const deniedPending = await callRoute(webServer, {
        method: 'GET',
        url: '/omnimux/creative-briefs/pending',
        peer: null,
      })
      assert.equal(deniedPending.status, 401)

      const toolPromise = tool.execute(
        {
          question: 'Pick opening shot directions',
          multiSelect: true,
          options: [
            { id: 'close', label: 'Close-up macro' },
            { id: 'life', label: 'Lifestyle desk' },
          ],
        },
        { agent: { session: { id: 'sess-http' } } },
      )

      const pendingRes = await callRoute(webServer, {
        method: 'GET',
        url: '/omnimux/creative-briefs/pending?sessionId=sess-http',
      })
      assert.equal(pendingRes.status, 200)
      assert.equal(pendingRes.headers['cache-control'], 'no-store')
      assert.equal(pendingRes.json.briefs.length, 1)
      const briefId = pendingRes.json.briefs[0].id

      const resolveRes = await callRoute(webServer, {
        method: 'POST',
        url: `/omnimux/creative-briefs/${briefId}/resolve`,
        body: {
          selected: ['close', 'life', 'unknown-id'],
          custom: 'Keep warm amber tones',
          attachments: [
            { kind: 'product', id: 'p1', name: 'Espresso Mini', refToken: '@product/p1', previewUrl: '/omnimux-products/api/products/p1/media/m1' },
            { kind: 'local-file', id: 'loc1', name: 'ref.png', mimeType: 'image/png', size: 2048, previewUrl: 'file:///home/example/ref.png' },
          ],
        },
      })
      assert.equal(resolveRes.status, 200)
      assert.equal(resolveRes.json.status, 'submitted')

      const secondResolve = await callRoute(webServer, {
        method: 'POST',
        url: `/omnimux/creative-briefs/${briefId}/resolve`,
        body: { selected: ['close'] },
      })
      assert.equal(secondResolve.status, 404)

      const out = await toolPromise
      assert.equal(out.ok, true)
      assert.equal(out.status, 'submitted')
      assert.deepEqual(out.selected, ['close', 'life'])
      assert.deepEqual(out.selectedLabels, ['Close-up macro', 'Lifestyle desk'])
      assert.equal(out.custom, 'Keep warm amber tones')
      assert.equal(out.attachments.length, 2)
      assert.equal(out.attachments[1].previewUrl, undefined)
      assert.deepEqual(findUndefinedPaths(out), [])
      assert.ok(events.some((e) => e.type === CREATIVE_BRIEF_RESOLVED_EVENT))
    } finally {
      disposeRoutes()
      coordinator.disposeAll()
    }
  })

  it('cancels pending brief on AbortSignal and disposeSession', async () => {
    const hubEvents = createHubEventBus()
    hubEvents.subscribe(() => {})
    const { tool, coordinator } = setupTool({ hubEvents })

    const ac = new AbortController()
    const p1 = tool.execute(
      { question: 'Abort me', options: [{ id: 'a', label: 'A' }] },
      { agent: { session: { id: 's-abort' } }, signal: ac.signal },
    )
    ac.abort()
    const r1 = await p1
    assert.equal(r1.ok, true)
    assert.equal(r1.status, 'cancelled')
    assert.equal(coordinator.listPending('s-abort').length, 0)

    const p2 = tool.execute(
      { question: 'Dispose me', options: [{ id: 'b', label: 'B' }] },
      { agent: { session: { id: 's-dispose' } } },
    )
    assert.equal(coordinator.listPending('s-dispose').length, 1)
    coordinator.disposeSession('s-dispose')
    const r2 = await p2
    assert.equal(r2.ok, true)
    assert.equal(r2.status, 'cancelled')
    assert.equal(coordinator.listPending('s-dispose').length, 0)
  })

  it('registers prefix route without trailing slash matching DSH WebServer segment semantics', async () => {
    const routes = []
    const dshLikeWebServer = {
      routes,
      register(route) {
        routes.push(route)
        return () => {
          const idx = routes.indexOf(route)
          if (idx >= 0) routes.splice(idx, 1)
        }
      },
      match(pathname) {
        const exact = routes.find((r) => r.kind === 'exact' && r.path === pathname)
        if (exact) return exact
        return routes.find((r) => (
          r.kind === 'prefix' && (pathname === r.path || pathname.startsWith(`${r.path}/`))
        )) || null
      },
    }
    const hubEvents = createHubEventBus()
    hubEvents.subscribe(() => {})
    const { tool, coordinator } = setupTool({ hubEvents })
    const disposeRoutes = registerCreativeBriefRoutes(dshLikeWebServer, {
      creativeBrief: coordinator,
      getConnection: () => ({ requestRejection: () => undefined }),
    })

    try {
      for (const route of routes) {
        if (route.kind === 'prefix') {
          assert.equal(route.path.endsWith('/'), false, `prefix route must not end with '/': ${route.path}`)
        }
      }

      const submitPromise = tool.execute(
        {
          question: 'Confirm direction',
          options: [{ id: 'warm', label: 'Warm tea room' }],
        },
        { agent: { session: { id: 'sess-dsh-submit' } } },
      )
      const pendingRes = await callRoute(dshLikeWebServer, {
        method: 'GET',
        url: '/omnimux/creative-briefs/pending?sessionId=sess-dsh-submit',
      })
      assert.equal(pendingRes.status, 200)
      const briefId = pendingRes.json.briefs[0].id
      const submitRes = await callRoute(dshLikeWebServer, {
        method: 'POST',
        url: `/omnimux/creative-briefs/${briefId}/resolve`,
        body: { selected: ['warm'], cancelled: false },
      })
      assert.equal(submitRes.status, 200)
      assert.equal(submitRes.json.status, 'submitted')
      const submitOut = await submitPromise
      assert.equal(submitOut.status, 'submitted')

      const cancelPromise = tool.execute(
        {
          question: 'Confirm cancel direction',
          options: [{ id: 'cool', label: 'Cool studio' }],
        },
        { agent: { session: { id: 'sess-dsh-cancel' } } },
      )
      const cancelPending = await callRoute(dshLikeWebServer, {
        method: 'GET',
        url: '/omnimux/creative-briefs/pending?sessionId=sess-dsh-cancel',
      })
      assert.equal(cancelPending.status, 200)
      const cancelId = cancelPending.json.briefs[0].id
      const cancelRes = await callRoute(dshLikeWebServer, {
        method: 'POST',
        url: `/omnimux/creative-briefs/${cancelId}/resolve`,
        body: { selected: [], custom: '', attachments: [], cancelled: true },
      })
      assert.equal(cancelRes.status, 200)
      assert.equal(cancelRes.json.status, 'cancelled')
      const cancelOut = await cancelPromise
      assert.equal(cancelOut.status, 'cancelled')
    } finally {
      disposeRoutes()
      coordinator.disposeAll()
    }
  })
})
