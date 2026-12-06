import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planMultiSelectBatchConnectToTarget,
  resolveAbsoluteNodePosition,
  resolveMultiSelectDropSpawnPosition,
  resolveMultiSelectDropTarget,
  resolveNodeLeftHandleAnchor,
  resolveSelectedRightHandleAnchors,
  withAbsolutePositions,
} from './planMultiSelectDragConnect.ts';
import { planMultiSelectFanInMutation, planQuickConnectEdges, resolveMultiSelectFanInOptions } from './planMultiSelectActions.ts';
import { validateConnectionDetailed } from './connectionValidator.ts';
import { resolveSpawnNodeDimensions } from './nodeVisualMath.ts';

function materialNode(id, materialType, x, y, extra = {}, nodePatch = {}) {
  return {
    id,
    type: 'material',
    position: { x, y },
    measured: { width: 350, height: 220 },
    data: {
      materialType,
      nodeKind: 'generate',
      label: id,
      ...extra,
    },
    ...nodePatch,
  };
}

test('resolveAbsoluteNodePosition & withAbsolutePositions: sums ancestor group offsets with cycle guard', () => {
  const groupOuter = { id: 'grp-outer', type: 'group', position: { x: 500, y: 200 }, data: {} };
  const groupInner = {
    id: 'grp-inner',
    type: 'group',
    parentId: 'grp-outer',
    position: { x: 40, y: 60 },
    data: {},
  };
  const child = materialNode('child-1', 'image', 20, 30, {}, { parentId: 'grp-inner' });
  const cycA = { id: 'cyc-a', type: 'group', parentId: 'cyc-b', position: { x: 10, y: 20 }, data: {} };
  const cycB = { id: 'cyc-b', type: 'group', parentId: 'cyc-a', position: { x: 30, y: 40 }, data: {} };

  const allNodes = [groupOuter, groupInner, child, cycA, cycB];
  const [projected] = withAbsolutePositions([child], allNodes);
  assert.deepEqual(projected.position, { x: 560, y: 290 });

  const byId = new Map(allNodes.map((n) => [n.id, n]));
  const cycleAbs = resolveAbsoluteNodePosition(cycA, byId);
  assert.deepEqual(cycleAbs, { x: 40, y: 60 });

  const fanInPlan = planMultiSelectFanInMutation({
    selectedNodes: [
      child,
      materialNode('child-2', 'text', 20, 290, {}, { parentId: 'grp-inner' }),
    ],
    allNodes,
    targetKind: 'video',
  });
  assert.ok(fanInPlan);
  assert.ok(
    fanInPlan.addNodes[0].position.x >= 560 + 350 + 96,
    `expected absolute downstream x >= 1006, got ${fanInPlan.addNodes[0].position.x}`,
  );
});

test('resolveSelectedRightHandleAnchors & resolveNodeLeftHandleAnchor: project grouped and ungrouped handles accurately', () => {
  const groupNode = { id: 'g1', type: 'group', position: { x: 400, y: 100 }, data: {} };
  const groupedChild = materialNode('img-grouped', 'image', 20, 40, {}, { parentId: 'g1' });
  const ungrouped = materialNode('vid-free', 'video', 100, 500);
  const comfy = { id: 'comfy-1', type: 'comfy-page', position: { x: 900, y: 100 }, data: {} };

  const anchors = resolveSelectedRightHandleAnchors(
    [groupNode, groupedChild, ungrouped, comfy],
    [groupNode, groupedChild, ungrouped, comfy],
  );
  assert.deepEqual(anchors, [
    { nodeId: 'img-grouped', x: 400 + 20 + 350, y: 100 + 40 + 110 },
    { nodeId: 'vid-free', x: 100 + 350, y: 500 + 110 },
  ]);

  const leftAnchor = resolveNodeLeftHandleAnchor(groupedChild, [groupNode, groupedChild]);
  assert.deepEqual(leftAnchor, { x: 420, y: 250 });
});

test('planMultiSelectBatchConnectToTarget: covers valid, partial, duplicate, cycle, and invalid cases', () => {
  const img = materialNode('img-1', 'image', 0, 0, { mediaUrl: 'a.png' });
  const vid = materialNode('vid-1', 'video', 0, 300, { mediaUrl: 'b.mp4' });
  const txt = materialNode('txt-1', 'text', 0, 600, { content: 'prompt' });

  const clipTarget = {
    id: 'clip-1',
    type: 'video_composition',
    position: { x: 600, y: 200 },
    measured: { width: 350, height: 440 },
    data: {},
  };
  const imgTarget = materialNode('img-target', 'image', 600, 0);
  const audioTarget = materialNode('audio-target', 'audio', 600, 300);

  const allNodes = [img, vid, txt, clipTarget, imgTarget, audioTarget];

  // 1. All valid into clipTarget
  const validPlan = planMultiSelectBatchConnectToTarget({
    selectedNodes: [vid, img],
    targetNodeId: 'clip-1',
    allNodes,
    allEdges: [],
  });
  assert.equal(validPlan.compatibility, 'valid');
  assert.equal(validPlan.connectedCount, 2);
  assert.equal(validPlan.skippedCount, 0);
  assert.deepEqual(
    validPlan.addEdges.map((e) => `${e.source}->${e.target}`),
    ['img-1->clip-1', 'vid-1->clip-1'],
  );

  // 2. Partial compatibility: image accepts image & text, rejects video
  const partialPlan = planMultiSelectBatchConnectToTarget({
    selectedNodes: [img, vid],
    targetNodeId: 'img-target',
    allNodes,
    allEdges: [],
  });
  assert.equal(partialPlan.compatibility, 'partial');
  assert.equal(partialPlan.connectedCount, 1);
  assert.equal(partialPlan.skippedCount, 1);
  assert.equal(partialPlan.reasonCode, 'type_contract');
  assert.deepEqual(partialPlan.addEdges.map((e) => e.source), ['img-1']);

  // 3. Partial due to existing edge deduplication
  const dedupePlan = planMultiSelectBatchConnectToTarget({
    selectedNodes: [img, vid],
    targetNodeId: 'clip-1',
    allNodes,
    allEdges: [{ id: 'e-existing', source: 'img-1', target: 'clip-1' }],
  });
  assert.equal(dedupePlan.compatibility, 'partial');
  assert.equal(dedupePlan.reasonCode, 'duplicate_edge');
  assert.deepEqual(dedupePlan.addEdges.map((e) => e.source), ['vid-1']);

  // 4. All invalid due to type contract (image target rejects both video and audio)
  const aud = materialNode('aud-1', 'audio', 0, 900, { mediaUrl: 'c.mp3' });
  const invalidTypePlan = planMultiSelectBatchConnectToTarget({
    selectedNodes: [vid, aud],
    targetNodeId: 'img-target',
    allNodes: [...allNodes, aud],
    allEdges: [],
  });
  assert.equal(invalidTypePlan.compatibility, 'invalid');
  assert.equal(invalidTypePlan.connectedCount, 0);
  assert.equal(invalidTypePlan.reasonCode, 'type_contract');

  // 5. All invalid due to cycle (target downstream -> selected source)
  const cycleEdges = [
    { id: 'c1', source: 'img-target', target: 'img-1' },
    { id: 'c2', source: 'img-target', target: 'txt-1' },
  ];
  const cyclePlan = planMultiSelectBatchConnectToTarget({
    selectedNodes: [img, txt],
    targetNodeId: 'img-target',
    allNodes,
    allEdges: cycleEdges,
  });
  assert.equal(cyclePlan.compatibility, 'invalid');
  assert.equal(cyclePlan.connectedCount, 0);
  assert.equal(cyclePlan.reasonCode, 'cycle');
});

test('planMultiSelectBatchConnectToTarget property sweep: all emitted edges satisfy validateConnectionDetailed sequentially', () => {
  const sourceTypes = ['text', 'image', 'video', 'audio'];
  const targetKinds = [
    { id: 't-text', type: 'material', data: { materialType: 'text', nodeKind: 'generate' } },
    { id: 't-img', type: 'material', data: { materialType: 'image', nodeKind: 'generate' } },
    { id: 't-vid', type: 'material', data: { materialType: 'video', nodeKind: 'generate' } },
    { id: 't-aud', type: 'material', data: { materialType: 'audio', nodeKind: 'generate' } },
    { id: 't-clip', type: 'video_composition', data: {} },
  ];

  for (let i = 0; i < sourceTypes.length; i += 1) {
    for (let j = i; j < sourceTypes.length; j += 1) {
      const s1 = materialNode(`s1-${i}`, sourceTypes[i], 0, 0);
      const s2 = materialNode(`s2-${j}`, sourceTypes[j], 0, 300);
      for (const tgt of targetKinds) {
        const targetNode = { ...tgt, position: { x: 600, y: 100 } };
        const allNodes = [s1, s2, targetNode];
        const plan = planMultiSelectBatchConnectToTarget({
          selectedNodes: [s1, s2],
          targetNodeId: targetNode.id,
          allNodes,
          allEdges: [],
        });

        let simEdges = [];
        for (const draft of plan.addEdges) {
          const check = validateConnectionDetailed(draft, allNodes, simEdges);
          assert.equal(check.valid, true, `expected ${draft.source}->${draft.target} to stay valid`);
          assert.notEqual(draft.source, draft.target);
          simEdges.push({ id: `e_${draft.source}_${draft.target}`, ...draft });
        }
      }
    }
  }
});

test('resolveMultiSelectDropTarget: snaps to left handle, prefers card bounds, and excludes selected/group/comfy nodes', () => {
  const s1 = materialNode('s1', 'image', 0, 0);
  const s2 = materialNode('s2', 'video', 0, 300);
  const groupNode = { id: 'grp', type: 'group', position: { x: 600, y: 0 }, measured: { width: 500, height: 500 }, data: {} };
  const comfyNode = { id: 'comfy', type: 'comfy-page', position: { x: 650, y: 600 }, measured: { width: 350, height: 220 }, data: {} };
  const clipTarget = {
    id: 'clip-target',
    type: 'video_composition',
    position: { x: 700, y: 100 },
    measured: { width: 350, height: 440 },
    data: {},
  };
  const hiddenTarget = materialNode('hidden-vid', 'video', 700, 100, {}, { hidden: false });
  const allNodes = [s1, s2, groupNode, comfyNode, clipTarget, hiddenTarget];
  const hiddenNodeIds = new Set(['hidden-vid']);

  // Proximity snap within 64px of left handle (700, 320)
  const nearHandle = resolveMultiSelectDropTarget({
    cursorFlowPos: { x: 655, y: 320 },
    selectedNodes: [s1, s2],
    allNodes,
    allEdges: [],
    hiddenNodeIds,
  });
  assert.ok(nearHandle);
  assert.equal(nearHandle.nodeId, 'clip-target');
  assert.equal(nearHandle.compatibility, 'valid');
  assert.deepEqual(nearHandle.snapPoint, { x: 700, y: 320 });

  // Inside card body hits clipTarget
  const insideCard = resolveMultiSelectDropTarget({
    cursorFlowPos: { x: 850, y: 300 },
    selectedNodes: [s1, s2],
    allNodes,
    allEdges: [],
    hiddenNodeIds,
  });
  assert.equal(insideCard?.nodeId, 'clip-target');

  // Over comfy-page or empty canvas returns null
  assert.equal(
    resolveMultiSelectDropTarget({
      cursorFlowPos: { x: 750, y: 700 },
      selectedNodes: [s1, s2],
      allNodes,
      allEdges: [],
      hiddenNodeIds,
    }),
    null,
  );

  // Over selected node returns null
  assert.equal(
    resolveMultiSelectDropTarget({
      cursorFlowPos: { x: 100, y: 100 },
      selectedNodes: [s1, s2],
      allNodes,
      allEdges: [],
      hiddenNodeIds,
    }),
    null,
  );
});

test('resolveMultiSelectDropSpawnPosition: vertically centers new node left handle on dropFlowPos', () => {
  const drop = { x: 740, y: 380 };
  const clipDims = resolveSpawnNodeDimensions('video_composition');
  const pos = resolveMultiSelectDropSpawnPosition({ dropFlowPos: drop, targetKind: 'video_composition' });
  assert.deepEqual(pos, {
    x: 740,
    y: Math.round(380 - clipDims.height / 2),
  });
});

test('planQuickConnectEdges & comfy-page parity: uses absolute group coords and excludes comfy-page ports', () => {
  const grpLeft = { id: 'grp-l', type: 'group', position: { x: 600, y: 0 }, data: {} };
  const groupedChild = materialNode('grouped-src', 'text', 20, 100, { content: 'hi' }, { parentId: 'grp-l' });
  const ungroupedLeft = materialNode('left-img', 'image', 100, 100, { mediaUrl: 'a.png' });
  const ungroupedMid = materialNode('mid-img', 'image', 360, 100, { mediaUrl: 'b.png' });
  const allNodes = [grpLeft, groupedChild, ungroupedLeft, ungroupedMid];

  // Raw groupedChild.position.x (20) would incorrectly put groupedChild left of ungroupedLeft (100);
  // with absolute position (620), groupedChild is the rightmost sink (620 > 360).
  const quick = planQuickConnectEdges([groupedChild, ungroupedLeft, ungroupedMid], allNodes, []);
  assert.deepEqual(
    quick.addEdges.map((e) => `${e.source}->${e.target}`),
    ['left-img->grouped-src', 'mid-img->grouped-src'],
  );

  const comfy = { id: 'comfy-1', type: 'comfy-page', position: { x: 100, y: 400 }, data: {} };
  assert.deepEqual(resolveMultiSelectFanInOptions([ungroupedLeft, comfy]), []);
  assert.equal(planMultiSelectFanInMutation({ selectedNodes: [ungroupedLeft, comfy], targetKind: 'video' }), null);
});
