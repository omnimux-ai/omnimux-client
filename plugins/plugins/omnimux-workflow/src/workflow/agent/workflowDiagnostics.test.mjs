import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnoseWorkflowWorkspace } from './workflowDiagnostics.ts'

test('diagnoseWorkflowWorkspace passes a valid connected DAG generate graph', () => {
  const report = diagnoseWorkflowWorkspace({
    nodes: [
      { id: 'n1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'text', content: 'A quiet lake' } },
      { id: 'n2', type: 'material', position: { x: 200, y: 0 }, data: { materialType: 'image', nodeKind: 'generate', model: 'img-v1' } },
    ],
    edges: [
      { id: 'e1', source: 'n1', target: 'n2' },
    ],
  })
  assert.equal(report.ok, true)
  assert.equal(report.errorCount, 0)
  assert.equal(report.warningCount, 0)
  assert.deepEqual(report.issues, [])
})

test('diagnoseWorkflowWorkspace detects duplicates, dangling edges, cycles, orphans, and missing prompt/model', () => {
  const report = diagnoseWorkflowWorkspace({
    nodes: [
      { id: 'a', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', nodeKind: 'generate' } },
      { id: 'a', type: 'material', position: { x: 50, y: 0 }, data: { materialType: 'image', nodeKind: 'generate' } },
      { id: 'b', type: 'material', position: { x: 200, y: 0 }, data: { materialType: 'video', nodeKind: 'generate', model: 'vid-v1' } },
      { id: 'orphan', type: 'material', position: { x: 400, y: 0 }, data: { materialType: 'image', nodeKind: 'generate' } },
    ],
    edges: [
      { id: 'e_cycle_1', source: 'a', target: 'b' },
      { id: 'e_cycle_2', source: 'b', target: 'a' },
      { id: 'e_dangling', source: 'a', target: 'missing' },
      { id: 'e_empty', source: '', target: 'b' },
    ],
  })
  assert.equal(report.ok, false)
  const codes = new Set(report.issues.map((item) => item.code))
  assert.ok(codes.has('duplicate-node-id'))
  assert.ok(codes.has('invalid-edge-reference'))
  assert.ok(codes.has('dangling-edge-target'))
  assert.ok(codes.has('graph-cycle'))
  assert.ok(codes.has('orphan-node'))
  assert.ok(codes.has('missing-generation-input'))
  assert.ok(codes.has('missing-generation-model'))
  assert.ok(report.issues.every((item) => typeof item.remediation === 'string' && item.remediation.length > 0))
})
