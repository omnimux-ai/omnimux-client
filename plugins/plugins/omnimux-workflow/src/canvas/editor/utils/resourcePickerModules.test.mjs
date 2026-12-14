/**
 * ResourcePicker 模块拆分一致性与分层单元测试。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readNodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
import * as policy from './resourcePickerPolicy.ts';
import * as shared from './resourcePickerShared.ts';
import * as pickerImport from './resourcePickerImport.ts';
import * as layout from './resourcePickerLayout.ts';
import * as named from './resourcePickerNamed.ts';
import * as commit from './resourcePickerCommit.ts';
import * as selection from './resourcePickerSelection.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

test('resourcePickerPolicy facade re-exports exact references from owning sub-modules', () => {
  assert.equal(policy.pickerCandidateAvailability, shared.pickerCandidateAvailability);
  assert.equal(policy.updatePickerLocalDrafts, shared.updatePickerLocalDrafts);
  assert.equal(policy.evaluateResourcePickerAvailability, shared.evaluateResourcePickerAvailability);
  assert.equal(policy.mimeToMaterialType, shared.mimeToMaterialType);
  assert.equal(policy.formatFileSize, shared.formatFileSize);
  assert.equal(policy.canvasResourceDisplayName, shared.canvasResourceDisplayName);
  assert.equal(policy.pickerReasonKey, shared.pickerReasonKey);
  assert.equal(policy.filterCanvasResources, shared.filterCanvasResources);

  assert.equal(policy.planStandaloneImportNodes, pickerImport.planStandaloneImportNodes);
  assert.equal(policy.planImportNodeFill, pickerImport.planImportNodeFill);

  assert.equal(policy.usesQualifiedResourcePicker, layout.usesQualifiedResourcePicker);
  assert.equal(policy.acceptsPickerFile, layout.acceptsPickerFile);
  assert.equal(policy.resourcePickerSlot, layout.resourcePickerSlot);
  assert.equal(policy.resourcePickerReferenceGroup, layout.resourcePickerReferenceGroup);
  assert.equal(policy.routePickerReferences, layout.routePickerReferences);
  assert.equal(policy.validatesNamedPickerSelection, layout.validatesNamedPickerSelection);
  assert.equal(policy.resourcePickerContextKey, layout.resourcePickerContextKey);

  assert.equal(policy.namedPickerState, named.namedPickerState);
  assert.equal(policy.openNamedPicker, named.openNamedPicker);
  assert.equal(policy.checkNamedPickerSelection, named.checkNamedPickerSelection);
  assert.equal(policy.planNamedPickerMutation, named.planNamedPickerMutation);

  assert.equal(policy.planResourcePickerReplaceCommit, commit.planResourcePickerReplaceCommit);
  assert.equal(policy.planResourcePickerCommit, commit.planResourcePickerCommit);

  assert.equal(policy.listCanvasResources, selection.listCanvasResources);
  assert.equal(policy.planPickerSelectionMutation, selection.planPickerSelectionMutation);
});

test('source contract: all resourcePicker modules forbid createObjectURL and middot joins while import uses buildImportedMediaData', () => {
  const moduleNames = [
    'resourcePickerPolicy.ts',
    'resourcePickerShared.ts',
    'resourcePickerImport.ts',
    'resourcePickerLayout.ts',
    'resourcePickerNamed.ts',
    'resourcePickerCommit.ts',
    'resourcePickerSelection.ts',
  ];
  for (const name of moduleNames) {
    const src = readFileSync(join(HERE, name), 'utf8');
    assert.equal(/createObjectURL/.test(src), false, `${name} must not call createObjectURL`);
    assert.equal(/parts\.join\(' · '\)/.test(src), false, `${name} must not join parts with middot`);
  }
  const importSrc = readFileSync(join(HERE, 'resourcePickerImport.ts'), 'utf8');
  assert.match(importSrc, /buildImportedMediaData\(/);
});

test('resourcePickerShared formatting, availability, drafts, and filtering behave consistently', () => {
  assert.equal(shared.mimeToMaterialType('image/png', 'photo.png'), 'image');
  assert.equal(shared.mimeToMaterialType('application/pdf', 'doc.pdf'), null);
  assert.equal(shared.formatFileSize(512), '512 B');
  assert.equal(shared.formatFileSize(2048), '2.0 KB');
  assert.equal(shared.formatFileSize(3 * 1024 * 1024), '3.0 MB');
  assert.equal(shared.formatFileSize(-1), '');

  const draftA = { id: 'a', name: 'a.png', mime: 'image/png', size: 100, realPath: '/tmp/a.png', materialType: 'image' };
  const draftB = { id: 'b', name: 'b.png', mime: 'image/png', size: 100, realPath: '/tmp/b.png', materialType: 'image' };
  assert.deepEqual(shared.updatePickerLocalDrafts('replace', ['n1'], [draftA], [draftB]), { selectedIds: [], localFiles: [draftB] });
  assert.deepEqual(shared.updatePickerLocalDrafts('add', ['n1'], [draftA], []), { selectedIds: ['n1'], localFiles: [draftA] });

  const slotState = {
    activeSlots: [{ slotId: 'slot_0', slotIndex: 0, sourceNodeId: 'n1', edgeId: 'e1', materialType: 'image' }],
    overflowPool: [{ sourceNodeId: 'n2', edgeId: 'e2', materialType: 'image', addedAt: 1 }],
  };
  assert.equal(shared.evaluateResourcePickerAvailability({ item: { nodeId: 'n1' }, mode: 'replace', targetSlotIndex: 0, slotState }).isCurrentSlot, true);
  assert.equal(shared.evaluateResourcePickerAvailability({ item: { nodeId: 'n1' }, mode: 'replace', targetSlotIndex: 1, slotState }).isAssigned, true);
  assert.equal(shared.evaluateResourcePickerAvailability({ item: { nodeId: 'n2' }, mode: 'add', slotState }).badgeLabel, '候选池中');
  assert.equal(shared.evaluateResourcePickerAvailability({ item: { nodeId: 'n3' }, mode: 'add', slotState }).disabled, false);

  assert.equal(shared.pickerReasonKey('slot_capacity'), 'input.reason.capacity');
  assert.equal(shared.pickerReasonKey('unknown_custom'), 'input.reason.incompatible');

  const items = [
    { nodeId: 'img-1', materialType: 'image', title: 'Hero Sunset', alreadyConnected: false, subtitle: '1024 × 768' },
    { nodeId: 'vid-1', materialType: 'video', title: 'Intro Clip', alreadyConnected: true, subtitle: '1920 × 1080' },
  ];
  assert.deepEqual(shared.filterCanvasResources(items, 'hero', 'image').map(i => i.nodeId), ['img-1']);
  assert.deepEqual(shared.filterCanvasResources(items, '1080', 'all').map(i => i.nodeId), ['vid-1']);
});

test('resourcePickerImport validates paths and preserves downstream edges on fill', () => {
  const rejected = [];
  const validLocal = { id: 'f1', name: 'pic.png', mime: 'image/png', size: 120, realPath: '/assets/pic.png', materialType: 'image' };
  const relLocal = { id: 'f2', name: 'rel.png', mime: 'image/png', size: 120, realPath: 'relative/pic.png', materialType: 'image' };
  const badProject = { id: 'f3', name: 'escape.png', mime: 'image/png', size: 120, relativePath: '../escape.png', workspaceId: 'ws-1', materialType: 'image' };
  const usable = pickerImport.usableMediaFiles([validLocal, relLocal, badProject], rejected);
  assert.deepEqual(usable.map(f => f.id), ['f1']);
  assert.deepEqual(rejected.map(r => r.id), ['f2', 'f3']);

  assert.equal(pickerImport.planStandaloneImportNodes({ files: [relLocal], origin: { x: 0, y: 0 } }).hasWork, false);
  const standalone = pickerImport.planStandaloneImportNodes({ files: [validLocal], origin: { x: 100, y: 200 } });
  assert.equal(standalone.hasWork, true);
  assert.equal(standalone.addNodes?.length, 1);

  const filled = pickerImport.planImportNodeFill({
    nodes: [{ id: 'target', type: 'material', position: { x: 10, y: 20 }, data: { materialType: 'text', taskId: 'old-task' } }],
    targetNodeId: 'target',
    files: [validLocal],
    edges: [
      { id: 'in-1', source: 'up', target: 'target' },
      { id: 'out-1', source: 'target', target: 'down' },
    ],
  });
  assert.equal(filled.hasWork, true);
  assert.deepEqual(filled.removeEdgeIds, ['in-1']);
  assert.equal(filled.nodePatches?.[0]?.data.taskId, undefined);
  assert.equal(filled.nodePatches?.[0]?.data.materialType, 'image');
});

test('resourcePickerLayout validates file specs and routes reference batches via bipartite assignment', () => {
  const spec = { slot: 'ref_img', type: 'image', role: 'reference', allowedMimes: ['image/png'], maxSizeMb: 1, min: 0, max: 2 };
  assert.equal(layout.acceptsPickerFile(spec, { id: 'ok', name: 'a.png', mime: 'image/png', size: 1024, realPath: '/a.png', materialType: 'image' }), true);
  assert.equal(layout.acceptsPickerFile(spec, { id: 'big', name: 'b.png', mime: 'image/png', size: 2 * 1024 * 1024, realPath: '/b.png', materialType: 'image' }), false);

  const slots = [
    { spec: { slot: 'image_ref', type: 'image', role: 'reference', allowedMimes: ['image/png'], min: 0, max: 1 }, remaining: 1 },
    { spec: { slot: 'video_ref', type: 'video', role: 'reference', allowedMimes: ['video/mp4'], min: 0, max: 1 }, remaining: 1 },
  ];
  const nodes = [
    { id: 'n-img', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://fixtures.invalid/a.png', mimeType: 'image/png' } },
    { id: 'n-img-2', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://fixtures.invalid/b.png', mimeType: 'image/png' } },
  ];
  const src1 = readNodeInputSource(nodes[0]);
  const src2 = readNodeInputSource(nodes[1]);
  assert.ok(src1.outputId && src2.outputId);

  const dup = layout.routePickerReferences(slots, nodes, new Set(['n-img']), [{ sourceNodeId: 'n-img', outputId: src1.outputId }], []);
  assert.equal(dup.reasonCode, 'input_already_bound');

  const routed = layout.routePickerReferences(
    slots,
    nodes,
    new Set(),
    [{ sourceNodeId: 'n-img', outputId: src1.outputId }],
    [{ id: 'v1', name: 'c.mp4', mime: 'video/mp4', size: 100, realPath: '/c.mp4', materialType: 'video' }],
  );
  assert.deepEqual(routed.slotNames, ['image_ref', 'video_ref']);

  const overCap = layout.routePickerReferences(
    slots,
    nodes,
    new Set(),
    [
      { sourceNodeId: 'n-img', outputId: src1.outputId },
      { sourceNodeId: 'n-img-2', outputId: src2.outputId },
    ],
    [],
  );
  assert.equal(overCap.reasonCode, 'slot_capacity');
});

test('resourcePickerCommit handles missing/self guards and overflow replacement', () => {
  const nodes = [
    { id: 'target', type: 'material', position: { x: 300, y: 0 }, data: { materialType: 'video', nodeKind: 'generate' } },
    { id: 'img-a', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', label: 'A', mediaUrl: 'https://fixtures.invalid/a.png' } },
    { id: 'img-b', type: 'material', position: { x: 0, y: 120 }, data: { materialType: 'image', label: 'B', mediaUrl: 'https://fixtures.invalid/b.png' } },
  ];

  const selfRejected = commit.planResourcePickerReplaceCommit({
    nodes,
    edges: [],
    targetNodeId: 'target',
    targetSlotIndex: 0,
    selectedCanvasNodeId: 'target',
  });
  assert.deepEqual(selfRejected, { hasWork: false, rejected: [{ id: 'target', reason: 'self' }] });

  const promoted = commit.planResourcePickerCommit({
    nodes,
    edges: [],
    targetNodeId: 'target',
    selectedCanvasNodeIds: ['img-b'],
    localFiles: [],
    mode: 'replace',
    targetSlotIndex: 0,
    slotState: {
      activeSlots: [{ slotId: 'slot_0', slotIndex: 0, sourceNodeId: 'img-a', edgeId: 'edge-a', materialType: 'image' }],
      overflowPool: [{ sourceNodeId: 'img-b', edgeId: 'edge-b', materialType: 'image', addedAt: 10 }],
    },
  });
  assert.equal(promoted.hasWork, true);
  assert.equal(promoted.nodePatches?.[0]?.data.slotState.activeSlots[0].sourceNodeId, 'img-b');
  assert.equal(promoted.nodePatches?.[0]?.data.slotState.overflowPool[0].sourceNodeId, 'img-a');
});
