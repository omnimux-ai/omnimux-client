import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openCanvasClipNode } from '../../canvas/bridge/canvasClipActions.ts'
import { OMNIMUX_CLIP_OPEN, isCloseClipEditorPayload } from '../../shared/clip/clipEvents.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORKFLOW_SRC = join(HERE, '..', '..')

test('openCanvasClipNode includes sessionId on OMNIMUX_CLIP_OPEN when provided', async () => {
  const binding = { workspaceId: 'ws_iso', nodeId: 'clip-1', projectId: 'clip_node_1' }
  const graph = {
    nodes: [{ id: 'clip-1', type: 'video_composition', position: { x: 0, y: 0 }, data: { title: 'Demo', projectId: 'clip_node_1', status: 'idle' } }],
    edges: [],
  }
  const events = []
  const target = new EventTarget()
  target.addEventListener(OMNIMUX_CLIP_OPEN, (e) => events.push(e.detail))

  await openCanvasClipNode({
    workspaceId: 'ws_iso',
    nodeId: 'clip-1',
    sessionId: 'sess-alpha',
    expectedProjectId: 'clip_node_1',
    readGraph: () => graph,
    updateNode: () => {},
    stillCurrent: () => true,
    target,
    defaultTitle: '视频合成',
  })

  assert.equal(events.length, 1)
  assert.equal(events[0].sessionId, 'sess-alpha')
  assert.equal(isCloseClipEditorPayload({ ...binding, sessionId: 'sess-alpha' }), true)
  assert.equal(isCloseClipEditorPayload({ ...binding, sessionId: '' }), false)
})

test('CanvasTab, CanvasBridge, App, and videoComposition wire per-session canvas clip isolation', () => {
  const canvasTab = readFileSync(join(HERE, 'CanvasTab.jsx'), 'utf8')
  const canvasBridge = readFileSync(join(WORKFLOW_SRC, 'client/CanvasBridge.jsx'), 'utf8')
  const canvasApp = readFileSync(join(WORKFLOW_SRC, 'canvas/App.tsx'), 'utf8')
  const videoNode = readFileSync(join(WORKFLOW_SRC, 'canvas/nodes/definitions/videoComposition.tsx'), 'utf8')

  assert.match(canvasTab, /data-canvas-session-id=\{sessionId \|\| ''\}/)
  assert.match(canvasTab, /sessionId=\{sessionId\}/)
  assert.match(canvasBridge, /sessionId/)
  assert.match(canvasApp, /sessionId: clipScope\.current\.sessionId/)
  assert.match(videoNode, /isEditingInCurrentSession/)
  assert.match(videoNode, /__omnimuxClipStageStore/)
})
