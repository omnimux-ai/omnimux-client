import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planDagTidyLayout } from './planDagTidyLayout.ts';

function makeNode(id, x, y, materialType = 'image', extra = {}) {
  return {
    id,
    type: 'material',
    position: { x, y },
    data: { materialType, label: id },
    ...extra,
  };
}

test('planDagTidyLayout: lays out DAG strictly left-to-right by topological layer without overlap', () => {
  const nodes = [
    makeNode('t1', 600, 400, 'text'),
    makeNode('i1', 50, 200, 'image'),
    makeNode('v1', 200, 100, 'video'),
    makeNode('iso', 900, 20, 'audio'),
  ];
  const edges = [
    { source: 't1', target: 'i1' },
    { source: 'i1', target: 'v1' },
  ];

  const out = planDagTidyLayout(nodes, edges);
  const byId = new Map(out.map((n) => [n.id, n]));

  assert.ok(byId.get('t1').position.x < byId.get('i1').position.x, 'layer 0 strictly left of layer 1');
  assert.ok(byId.get('i1').position.x < byId.get('v1').position.x, 'layer 1 strictly left of layer 2');
  assert.ok(byId.get('iso').position.y > byId.get('t1').position.y, 'isolated node placed below connected component');
});

test('planDagTidyLayout: keeps group children relative positions intact and lifts group-child edges', () => {
  const nodes = [
    {
      id: 'g1',
      type: 'group',
      position: { x: 700, y: 120 },
      width: 400,
      height: 300,
      data: { title: 'Group 1', isCollapsed: false },
    },
    makeNode('child-a', 20, 40, 'text', { parentId: 'g1' }),
    makeNode('out-video', 100, 120, 'video'),
  ];
  const edges = [{ source: 'child-a', target: 'out-video' }];

  const out = planDagTidyLayout(nodes, edges);
  const byId = new Map(out.map((n) => [n.id, n]));

  assert.deepEqual(byId.get('child-a').position, { x: 20, y: 40 }, 'child relative coords stay untouched');
  assert.ok(byId.get('g1').position.x < byId.get('out-video').position.x, 'group placed upstream of target video');
});

test('planDagTidyLayout: breaks residual cycles cleanly and aligns edgeless graphs as a grid', () => {
  const cyclic = [
    makeNode('a', 300, 100, 'text'),
    makeNode('b', 100, 100, 'image'),
  ];
  const cyclicOut = planDagTidyLayout(cyclic, [
    { source: 'a', target: 'b' },
    { source: 'b', target: 'a' },
  ]);
  assert.equal(cyclicOut.length, 2);
  assert.ok(Number.isFinite(cyclicOut[0].position.x) && Number.isFinite(cyclicOut[1].position.x));

  const edgeless = [
    makeNode('n1', 500, 300, 'text'),
    makeNode('n2', 100, 50, 'image'),
    makeNode('n3', 400, 50, 'video'),
  ];
  const gridOut = planDagTidyLayout(edgeless, []);
  const byId = new Map(gridOut.map((n) => [n.id, n]));
  assert.equal(byId.get('n2').position.x < byId.get('n3').position.x, true);
});
