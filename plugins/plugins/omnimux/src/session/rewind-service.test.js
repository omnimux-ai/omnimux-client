import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createRewindCheckpointRegistry } from './rewind-checkpoints.js'
import { registerSessionRewindRoutes } from './rewind-http.js'
import { createSessionRewindService } from './rewind-service.js'

function makeEventsLog(items) {
  return items.map((item, idx) => ({ ...item, seq: idx }))
}

function makeFakeSessionQuery(sessions) {
  return {
    async observeSession(sessionId) {
      const s = sessions[sessionId]
      if (!s) {
        throw Object.assign(new Error('missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      }
      return {
        header: s.header,
        persistedEventCount: s.events.length,
        cursor: s.events.length - 1,
        data: {
          async readEvents() {
            return s.events
          },
        },
        [Symbol.dispose]() {},
      }
    },
  }
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-rewind-svc-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('session rewind service and HTTP routes', () => {
  it('previews and executes Turn 2+ rewind via forkSession, restores artifacts, inherits checkpoints, and archives source', async () => {
    await withTempDir(async (homeDir) => {
      const restoredCalls = []
      const checkpoints = createRewindCheckpointRegistry({ homeDir })
      checkpoints.registerProvider({
        id: 'omnimux-workflow',
        kind: 'workflow-canvas',
        capture: ({ messageId }) => [{
          artifactId: 'ws_demo',
          title: 'Main Canvas',
          meta: { version: messageId === 'm1' ? 1 : 4, nodeCount: messageId === 'm1' ? 2 : 5, sessionHashed: true },
          payload: { version: messageId === 'm1' ? 1 : 4 },
        }],
        describeDiff: (entry) => ({
          available: true,
          changed: entry.meta.version < 7,
          fromVersion: 7,
          toVersion: entry.meta.version,
          nodeDelta: 8 - entry.meta.nodeCount,
        }),
        restore: (entry, ctx) => {
          restoredCalls.push({ id: entry.artifactId, childSessionId: ctx.childSessionId })
          return { kind: 'workflow-canvas', id: entry.artifactId, title: entry.title, newVersion: 8, sessionHashed: true }
        },
      })

      const events = makeEventsLog([
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'step/start', data: { turn: 1, step: 1 } },
        { type: 'user/message', data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'first prompt' }] } },
        { type: 'assistant/message', data: { content: [{ type: 'text', text: 'first reply' }] } },
        { type: 'step/end', data: { turn: 1, step: 1 } },
        { type: 'turn/end', data: { turn: 1 } },
        { type: 'turn/start', data: { turn: 2 } },
        { type: 'step/start', data: { turn: 2, step: 1 } },
        { type: 'user/message', data: { id: 'm2', source: { kind: 'user' }, content: [{ type: 'text', text: 'second prompt' }, { type: 'image', attachment: {} }] } },
        { type: 'assistant/message', data: { content: [{ type: 'text', text: 'second reply' }] } },
        { type: 'step/end', data: { turn: 2, step: 1 } },
        { type: 'turn/end', data: { turn: 2 } },
      ])

      await checkpoints.captureForMessage({ sessionId: 's1', messageId: 'm1', seq: 2, cwd: '/home/example/proj' })
      await checkpoints.captureForMessage({ sessionId: 's1', messageId: 'm2', seq: 8, cwd: '/home/example/proj' })

      const forkCalls = []
      const archivedCalls = []
      const service = createSessionRewindService({
        checkpoints,
        getSessionQuery: () => makeFakeSessionQuery({
          s1: { header: { id: 's1', cwd: '/home/example/proj', origin: null }, events },
        }),
        getSessionController: () => ({
          async forkSession(sid, planner) {
            const plan = planner({})
            forkCalls.push({ sid, plan })
            return { sessionId: 's1-rewound' }
          },
        }),
        getWorkspaceRegistry: () => ({
          list: () => [{ id: 'w1', sessionIds: ['s1'] }],
          async archiveSession(sid, opts) {
            archivedCalls.push({ sid, opts })
          },
        }),
        getAgents: () => ({ get: () => ({ status: 'idle' }) }),
      })

      const preview = await service.preview({ sessionId: 's1', messageId: 'm2' })
      assert.equal(preview.mode, 'fork')
      assert.equal(preview.attachmentCount, 1)
      assert.equal(preview.discardedMessageCount, 2)
      assert.equal(preview.hasCheckpoint, true)
      assert.equal(preview.changedArtifactCount, 1)

      const result = await service.execute({
        sessionId: 's1',
        messageId: 'm2',
        restoreArtifacts: true,
      })
      assert.equal(result.childSessionId, 's1-rewound')
      assert.equal(result.returnedText, 'second prompt')
      assert.equal(result.sourceArchived, true)
      assert.equal(result.inheritedWorkspaceId, 'ws_demo')
      assert.equal(forkCalls[0].plan.meta.origin, 'rewind')
      assert.equal(forkCalls[0].plan.meta.parentSession, 's1')
      assert.deepEqual(forkCalls[0].plan.cut, { kind: 'message-before', messageId: 'm2' })
      assert.deepEqual(restoredCalls, [{ id: 'ws_demo', childSessionId: 's1-rewound' }])
      assert.deepEqual(archivedCalls, [{ sid: 's1', opts: { stopActivity: true } }])
      assert.ok(await checkpoints.getCheckpoint('s1-rewound', 'm1'))
      assert.equal(await checkpoints.getCheckpoint('s1-rewound', 'm2'), null)
    })
  })

  it('uses fresh-start on Turn 1 first message and never mutates artifacts when fork fails', async () => {
    await withTempDir(async (homeDir) => {
      let restored = false
      let archived = false
      const checkpoints = createRewindCheckpointRegistry({ homeDir })
      checkpoints.registerProvider({
        id: 'canvas',
        kind: 'workflow-canvas',
        capture: () => [{ artifactId: 'ws_1', title: 'C1', meta: {}, payload: {} }],
        describeDiff: () => ({ available: true, changed: true }),
        restore: () => { restored = true; return {} },
      })

      const turn1Events = makeEventsLog([
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'step/start', data: { turn: 1, step: 1 } },
        { type: 'user/message', data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'start here' }] } },
      ])
      await checkpoints.captureForMessage({ sessionId: 's-t1', messageId: 'm1', seq: 2 })

      const createdCalls = []
      const freshService = createSessionRewindService({
        checkpoints,
        getSessionQuery: () => makeFakeSessionQuery({
          's-t1': { header: { id: 's-t1', cwd: '/home/example/proj', agentPreset: 'ecom-video' }, events: turn1Events },
        }),
        getSessionController: () => ({
          async create(req) {
            createdCalls.push(req)
            return { sessionId: 'fresh-child' }
          },
        }),
        getWorkspaceRegistry: () => ({
          list: () => [{ id: 'workspace-main', sessionIds: ['s-t1'] }],
          async archiveSession() { archived = true },
        }),
      })
      const freshRes = await freshService.execute({ sessionId: 's-t1', messageId: 'm1', restoreArtifacts: false })
      assert.equal(freshRes.mode, 'fresh-start')
      assert.equal(freshRes.childSessionId, 'fresh-child')
      assert.deepEqual(createdCalls, [{ workspaceId: 'workspace-main', agentPreset: 'ecom-video' }])
      assert.equal(restored, false)
      assert.equal(archived, true)

      archived = false
      const turn2Events = makeEventsLog([
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'step/start', data: { turn: 1, step: 1 } },
        { type: 'user/message', data: { id: 'm1', source: { kind: 'user' }, content: [{ type: 'text', text: 'one' }] } },
        { type: 'step/end', data: { turn: 1, step: 1 } },
        { type: 'turn/end', data: { turn: 1 } },
        { type: 'turn/start', data: { turn: 2 } },
        { type: 'step/start', data: { turn: 2, step: 1 } },
        { type: 'user/message', data: { id: 'm2', source: { kind: 'user' }, content: [{ type: 'text', text: 'two' }] } },
      ])
      await checkpoints.captureForMessage({ sessionId: 's-fail', messageId: 'm2', seq: 7 })
      const failingService = createSessionRewindService({
        checkpoints,
        getSessionQuery: () => makeFakeSessionQuery({
          's-fail': { header: { id: 's-fail', origin: null }, events: turn2Events },
        }),
        getSessionController: () => ({
          async forkSession() { throw new Error('fork boom') },
        }),
        getWorkspaceRegistry: () => ({ async archiveSession() { archived = true } }),
      })
      await assert.rejects(
        () => failingService.execute({ sessionId: 's-fail', messageId: 'm2', restoreArtifacts: true }),
        /fork boom/,
      )
      assert.equal(restored, false)
      assert.equal(archived, false)
    })
  })

  it('refuses subagent/side sessions and enforces auth + method checks on HTTP routes', async () => {
    await withTempDir(async (homeDir) => {
      const checkpoints = createRewindCheckpointRegistry({ homeDir })
      const service = createSessionRewindService({
        checkpoints,
        getSessionQuery: () => makeFakeSessionQuery({
          sub: { header: { id: 'sub', origin: 'subagent' }, events: [] },
          side: { header: { id: 'side', origin: 'side' }, events: [] },
        }),
      })
      await assert.rejects(() => service.preview({ sessionId: 'sub', messageId: 'm1' }), /subagent and side/)
      await assert.rejects(() => service.preview({ sessionId: 'side', messageId: 'm1' }), /subagent and side/)

      const routes = new Map()
      const dispose = registerSessionRewindRoutes(
        {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        { service, getConnection: () => ({ requestRejection: () => undefined }) },
      )
      const previewRoute = routes.get('/omnimux/session-rewind/preview')
      const executeRoute = routes.get('/omnimux/session-rewind/execute')
      assert.equal(previewRoute.auth, 'required')
      assert.equal(executeRoute.auth, 'required')

      const invoke = async (route, req, peer) => {
        const out = { status: 0, body: '' }
        await route.handler(req, {
          writeHead(status) { out.status = status },
          end(chunk) { out.body += String(chunk) },
        }, peer)
        return { status: out.status, json: JSON.parse(out.body) }
      }

      const denied = await invoke(previewRoute, { method: 'GET', url: '/omnimux/session-rewind/preview?sessionId=s&messageId=m', headers: { 'sec-fetch-site': 'cross-site' } }, {})
      assert.equal(denied.status, 403)

      const badMethod = await invoke(executeRoute, { method: 'GET', url: '/omnimux/session-rewind/execute', headers: {} }, { principal: { kind: 'owner' } })
      assert.equal(badMethod.status, 405)

      const missingParams = await invoke(executeRoute, Object.assign((async function* () {
        yield Buffer.from(JSON.stringify({ sessionId: '' }))
      })(), { method: 'POST', url: '/omnimux/session-rewind/execute', headers: {} }), { principal: { kind: 'owner' } })
      assert.equal(missingParams.status, 400)

      dispose()
      assert.equal(routes.size, 0)
    })
  })
})
