import assert from 'node:assert/strict'
import test from 'node:test'
import { OMNIMUX_CLIP_OPEN } from './clip-events.js'
import { createAndMountCanvasBridge } from './CanvasBridge.js'

test('cold mediaReturn falls back to acceptMediaReturnAsync before calling openFromCanvas', async () => {
  const target = new EventTarget()
  const opened = []
  let asyncCalls = 0
  let resolveAsync
  const stage = {
    openFromCanvas(payload) { opened.push(payload) },
    set() {},
    getSessionSnapshot() { return null },
  }
  const dispose = createAndMountCanvasBridge({
    stage,
    target,
    root: globalThis.document,
    acceptMediaReturn: () => false,
    acceptMediaReturnAsync: (detail) => {
      asyncCalls += 1
      assert.equal(detail.mediaReturn.requestId, 'req-cold-1')
      return new Promise((resolve) => { resolveAsync = resolve })
    },
  })
  try {
    target.dispatchEvent(new CustomEvent(OMNIMUX_CLIP_OPEN, {
      detail: {
        source: 'canvas',
        workspaceId: 'ws_1',
        nodeId: 'node-1',
        projectId: 'proj-1',
        sessionId: 'sess-1',
        queued: true,
        mediaReturn: { requestId: 'req-cold-1', upstreamInputs: { videos: [], images: [], audios: [] } },
      },
    }))
    assert.equal(asyncCalls, 1)
    assert.equal(opened.length, 0)
    resolveAsync(true)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(opened.length, 1)
    assert.equal(opened[0].sessionId, 'sess-1')
  } finally {
    dispose()
  }
})
