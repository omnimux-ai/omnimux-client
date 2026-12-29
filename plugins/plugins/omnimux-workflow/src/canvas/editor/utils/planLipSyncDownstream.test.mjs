import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildModelCatalog } from '../../../../../omnimux/src/catalog/list.js';
import { listLipSyncModels } from '../../../shared/videoTools/lipSyncContract.ts';
import { planCanvasInputMutation } from '../../../shared/graph/canvasInputMutationGateway.ts';
import { prepareExecutionSlotGraph } from '../../../shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import { findExecutionReadinessFailure } from '../../../shared/validation/executionReadiness.ts';
import { visualLineSelectionMessage } from '../../../shared/validation/lineConstraints.ts';
import { LIP_SYNC_ORIGIN, planLipSyncDownstreamNode } from './planLipSyncDownstream.ts';

const snapshot = JSON.parse(
  readFileSync(new URL('../../../../../omnimux/src/catalog/cloud/bundled/pricing.json', import.meta.url), 'utf8'),
);
const rawCat = buildModelCatalog({ snapshot, env: {} });
const catalog = {
  ...rawCat,
  models: [...(rawCat.video || []), ...(rawCat.image || []), ...(rawCat.audio || []), ...(rawCat.text || [])],
};
const h3Model = listLipSyncModels(catalog)[0];

test('planLipSyncDownstreamNode wires pinned slotBindings passing real H3 readiness in all 3 modes', () => {
  assert.ok(h3Model, 'bundled catalog must expose minimax-h3-video digital_human');
  const img = {
    id: 'img1',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { materialType: 'image', nodeKind: 'import', mediaUrl: 'https://example.test/portrait.png' },
  };
  const aud = {
    id: 'aud1',
    type: 'material',
    position: { x: 0, y: 260 },
    data: { materialType: 'audio', nodeKind: 'import', mediaUrl: 'https://example.test/voice.wav' },
  };

  // Mode 1: Image + Audio both pinned -> immediately ready to Run
  const pairPlan = planLipSyncDownstreamNode({
    imageSource: { nodeId: 'img1', position: img.position },
    audioSource: { nodeId: 'aud1', position: aud.position },
    label: '对口型',
    model: h3Model,
    catalog,
    validatedParams: { resolution: '768p', aspectRatio: '16:9', duration: 5 },
    currentNodes: [img, aud],
    createNodeId: () => 'lip_pair',
    createEdgeId: (kind) => `e_pair_${kind}`,
  });
  assert.ok(pairPlan);
  assert.equal(pairPlan.addNodes[0].data.status, 'empty');
  assert.equal(pairPlan.addNodes[0].data.executionStatus, 'idle');
  assert.equal(pairPlan.addNodes[0].data.prompt, '');
  assert.equal(pairPlan.addNodes[0].data.autoOperationId, null);
  assert.equal(pairPlan.addNodes[0].data.origin, LIP_SYNC_ORIGIN);
  const m1 = planCanvasInputMutation(
    { nodes: [img, aud], edges: [] },
    { addNodes: pairPlan.addNodes, addEdges: pairPlan.addEdges },
    { catalog },
  );
  assert.equal(m1.status, 'allowed');
  const g1 = prepareExecutionSlotGraph(m1.nodes, m1.edges, catalog);
  assert.equal(findExecutionReadinessFailure([g1.nodes.find((n) => n.id === 'lip_pair')], catalog, g1), null);

  // Mode 2: Image-only -> asks for reference_audio, ready after wiring audio later
  const imgPlan = planLipSyncDownstreamNode({
    imageSource: { nodeId: 'img1', position: img.position },
    label: '对口型',
    model: h3Model,
    catalog,
    validatedParams: { resolution: '768p', aspectRatio: '16:9', duration: 5 },
    currentNodes: [img, aud],
    createNodeId: () => 'lip_img',
    createEdgeId: (kind) => `e_img_${kind}`,
  });
  const m2a = planCanvasInputMutation(
    { nodes: [img, aud], edges: [] },
    { addNodes: imgPlan.addNodes, addEdges: imgPlan.addEdges },
    { catalog },
  );
  assert.equal(m2a.status, 'allowed');
  const g2a = prepareExecutionSlotGraph(m2a.nodes, m2a.edges, catalog);
  assert.equal(findExecutionReadinessFailure([g2a.nodes.find((n) => n.id === 'lip_img')], catalog, g2a)?.slot, 'reference_audio');

  const m2b = planCanvasInputMutation(
    { nodes: m2a.nodes, edges: m2a.edges },
    { addEdges: [{ id: 'e_aud_late', source: 'aud1', target: 'lip_img', sourceHandle: 'out', targetHandle: 'in' }] },
    { catalog },
  );
  const g2b = prepareExecutionSlotGraph(m2b.nodes, m2b.edges, catalog);
  const n2b = g2b.nodes.find((n) => n.id === 'lip_img');
  assert.equal(n2b.data.params.operation, 'digital_human');
  assert.equal(findExecutionReadinessFailure([n2b], catalog, g2b), null);

  // Mode 3: Audio-only -> asks for reference_image, ready after wiring image later
  const audPlan = planLipSyncDownstreamNode({
    audioSource: { nodeId: 'aud1', position: aud.position },
    label: '对口型',
    model: h3Model,
    catalog,
    validatedParams: { resolution: '768p', aspectRatio: '16:9', duration: 5 },
    currentNodes: [img, aud],
    createNodeId: () => 'lip_aud',
    createEdgeId: (kind) => `e_aud_${kind}`,
  });
  const m3a = planCanvasInputMutation(
    { nodes: [img, aud], edges: [] },
    { addNodes: audPlan.addNodes, addEdges: audPlan.addEdges },
    { catalog },
  );
  const g3a = prepareExecutionSlotGraph(m3a.nodes, m3a.edges, catalog);
  assert.equal(findExecutionReadinessFailure([g3a.nodes.find((n) => n.id === 'lip_aud')], catalog, g3a)?.slot, 'reference_image');

  const m3b = planCanvasInputMutation(
    { nodes: m3a.nodes, edges: m3a.edges },
    { addEdges: [{ id: 'e_img_late', source: 'img1', target: 'lip_aud', sourceHandle: 'out', targetHandle: 'in' }] },
    { catalog },
  );
  const g3b = prepareExecutionSlotGraph(m3b.nodes, m3b.edges, catalog);
  assert.equal(findExecutionReadinessFailure([g3b.nodes.find((n) => n.id === 'lip_aud')], catalog, g3b), null);
});

test('planLipSyncDownstreamNode inherits group only when all sources share one group and returns null with no source', () => {
  assert.equal(planLipSyncDownstreamNode({ label: '空', model: h3Model, validatedParams: {}, currentNodes: [] }), null);

  const grp = { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 500, height: 600, data: {} };
  const img = { id: 'img1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 40 }, data: {} };
  const aud = { id: 'aud1', type: 'material', parentId: 'grp_1', position: { x: 40, y: 240 }, data: {} };
  const same = planLipSyncDownstreamNode({
    imageSource: { nodeId: 'img1', position: img.position, parentId: 'grp_1' },
    audioSource: { nodeId: 'aud1', position: aud.position, parentId: 'grp_1' },
    label: '同组',
    model: h3Model,
    validatedParams: {},
    currentNodes: [grp, img, aud],
  });
  assert.equal(same.addNodes[0].parentId, 'grp_1');
  assert.equal(same.nodePatches.length, 1);

  const audOther = { id: 'aud2', type: 'material', position: { x: 40, y: 240 }, data: {} };
  const mixed = planLipSyncDownstreamNode({
    imageSource: { nodeId: 'img1', position: img.position, parentId: 'grp_1' },
    audioSource: { nodeId: 'aud2', position: audOther.position },
    label: '跨组',
    model: h3Model,
    validatedParams: {},
    currentNodes: [grp, img, audOther],
  });
  assert.equal(mixed.addNodes[0].parentId, undefined);
});

test('planLipSyncDownstreamNode selects managed digital_human group, stamps videoLineQuote, and clears line validation', () => {
  const digitalHumanOp = {
    id: 'digital_human',
    label: '对口型',
    listed: true,
    output: { type: 'video' },
    inputs: [
      { slot: 'reference_image', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 1, valueSources: ['upstream_output'] },
      { slot: 'reference_audio', type: 'audio', role: 'audio_track', source: 'upstream_edge', min: 1, max: 1, valueSources: ['upstream_output'] },
    ],
    parameters: {
      resolution: { type: 'string', options: [{ value: '480p', label: '480p' }, { value: '768p', label: '768p' }], defaultValue: '768p' },
      aspectRatio: { type: 'string', options: [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }], defaultValue: '16:9' },
      duration: { type: 'integer', range: { min: 1, max: 15, step: 1 }, defaultValue: 5 },
    },
  };
  const textToVideoOp = {
    id: 'text_to_video',
    label: '文生视频',
    listed: true,
    output: { type: 'video' },
    inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1, valueSources: ['local_field'] }],
    parameters: digitalHumanOp.parameters,
  };
  const managedModel = {
    id: 'minimax-h3-video',
    label: 'MiniMax H3 Video',
    family: 'minimax',
    selectable: true,
    visible: true,
    effectiveVideoVersion: 'v-h3',
    operations: [textToVideoOp, digitalHumanOp],
    channelGroups: [
      {
        id: 'default',
        label: '标准版',
        wireGroup: 'default',
        enabled: true,
        default: true,
        effectiveVersion: 'v-h3',
        effectiveOperations: [textToVideoOp],
        pricing: { billingMode: 'per_second', unitPriceUsd: 0.025, groupRatio: 1, pointsEstimate: 1.25 },
      },
      {
        id: 'minimax-h3-video-digital-human',
        label: 'H3 数字人口播',
        wireGroup: 'minimax-h3-video-digital-human',
        enabled: true,
        effectiveVersion: 'v-h3',
        effectiveOperations: [digitalHumanOp],
        pricing: { billingMode: 'per_second', unitPriceUsd: 0.025, groupRatio: 1, pointsEstimate: 1.25 },
      },
    ],
  };
  const managedCatalog = { source: 'omnimux', models: [managedModel], video: [managedModel], image: [], audio: [], text: [] };
  const resolved = listLipSyncModels(managedCatalog);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].routing?.groupId, 'minimax-h3-video-digital-human');

  const img = { id: 'img1', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', nodeKind: 'import', mediaUrl: 'https://example.test/portrait.png' } };
  const aud = { id: 'aud1', type: 'material', position: { x: 0, y: 260 }, data: { materialType: 'audio', nodeKind: 'import', mediaUrl: 'https://example.test/voice.wav' } };
  const plan = planLipSyncDownstreamNode({
    imageSource: { nodeId: 'img1', position: img.position },
    audioSource: { nodeId: 'aud1', position: aud.position },
    label: '对口型',
    model: resolved[0],
    catalog: managedCatalog,
    validatedParams: { resolution: '768p', aspectRatio: '16:9', duration: 5 },
    currentNodes: [img, aud],
    createNodeId: () => 'lip_managed',
    createEdgeId: (kind) => `e_managed_${kind}`,
  });
  assert.ok(plan);
  const params = plan.addNodes[0].data.params;
  assert.equal(params.routing.channelGroupId, 'minimax-h3-video-digital-human');
  assert.equal(typeof params.routing.videoLineQuote, 'string');
  assert.equal(visualLineSelectionMessage(managedCatalog, params), undefined);

  const mutated = planCanvasInputMutation(
    { nodes: [img, aud], edges: [] },
    { addNodes: plan.addNodes, addEdges: plan.addEdges },
    { catalog: managedCatalog },
  );
  assert.equal(mutated.status, 'allowed');
  const graph = prepareExecutionSlotGraph(mutated.nodes, mutated.edges, managedCatalog);
  assert.equal(findExecutionReadinessFailure([graph.nodes.find((n) => n.id === 'lip_managed')], managedCatalog, graph), null);
});
