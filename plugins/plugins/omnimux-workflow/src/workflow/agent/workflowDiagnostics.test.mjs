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

test('diagnoseWorkflowWorkspace exempts non-material canvas nodes from generate diagnostics while keeping structural errors', () => {
  const cleanReport = diagnoseWorkflowWorkspace({
    nodes: [
      { id: 't1', type: 'table', position: { x: 0, y: 0 }, data: { title: 'Shots', materialType: 'text' } },
      { id: 'd1', type: 'director', position: { x: 200, y: 0 }, data: {} },
      { id: 'g1', type: 'group', position: { x: 400, y: 0 }, data: { title: 'Stage 1', color: 'default' } },
      { id: 'note1', type: 'note', position: { x: 600, y: 0 }, data: { content: 'Reminder' } },
      { id: 'c1', type: 'comment', position: { x: 800, y: 0 }, data: { text: 'Review me' } },
      { id: 'm1', type: 'material', position: { x: 0, y: 200 }, data: { materialType: 'text', content: 'Brief' } },
      { id: 'm2', type: 'material', position: { x: 200, y: 200 }, data: { materialType: 'image', nodeKind: 'generate', model: 'img-v1' } },
    ],
    edges: [
      { id: 'e1', source: 'm1', target: 'm2' },
    ],
  })
  assert.equal(cleanReport.ok, true)
  assert.equal(cleanReport.errorCount, 0)
  assert.equal(cleanReport.warningCount, 0)
  assert.deepEqual(cleanReport.issues, [])

  const structuralReport = diagnoseWorkflowWorkspace({
    nodes: [
      { id: 't_dup', type: 'table', position: { x: 0, y: 0 }, data: {} },
      { id: 't_dup', type: 'table', position: { x: 50, y: 0 }, data: {} },
      { id: 'd_cyc', type: 'director', position: { x: 200, y: 0 }, data: {} },
      { id: 'legacy_gen', type: '', position: { x: 400, y: 0 }, data: { materialType: 'image', nodeKind: 'generate' } },
      { id: 'out_legacy', type: '', position: { x: 600, y: 0 }, data: { materialType: 'output' } },
      { id: 'out_typed', type: 'output', position: { x: 800, y: 0 }, data: {} },
    ],
    edges: [
      { id: 'e_bad', source: 't_dup', target: 'missing' },
      { id: 'e_c1', source: 't_dup', target: 'd_cyc' },
      { id: 'e_c2', source: 'd_cyc', target: 't_dup' },
    ],
  })
  assert.equal(structuralReport.ok, false)
  const codes = new Set(structuralReport.issues.map((i) => i.code))
  assert.ok(codes.has('duplicate-node-id'))
  assert.ok(codes.has('dangling-edge-target'))
  assert.ok(codes.has('graph-cycle'))
  const legacyGenIssues = structuralReport.issues.filter((i) => i.nodeId === 'legacy_gen').map((i) => i.code)
  assert.ok(legacyGenIssues.includes('orphan-node'))
  assert.ok(legacyGenIssues.includes('missing-generation-input'))
  assert.ok(legacyGenIssues.includes('missing-generation-model'))
  assert.ok(structuralReport.issues.some((i) => i.nodeId === 'out_legacy' && i.code === 'orphan-node'))
  assert.ok(structuralReport.issues.some((i) => i.nodeId === 'out_typed' && i.code === 'orphan-node'))
  assert.equal(structuralReport.issues.some((i) => i.nodeId === 't_dup' && i.code === 'missing-generation-model'), false)
  assert.equal(structuralReport.issues.some((i) => i.nodeId === 'd_cyc' && i.code === 'missing-generation-input'), false)
})
