import assert from 'node:assert/strict';
import test from 'node:test';
import {
  planCanvasInputMutation,
  validateCanvasInputSelection,
} from '../graph/canvasInputMutationGateway.ts';
import { listImageUpscaleModels } from './imageUpscaleContract.ts';
import {
  IMAGE_HD_UPSCALE_ORIGIN,
  planImageUpscaleNode,
} from './planImageUpscaleDownstream.ts';

const PLAIN_MULTI_OP_CATALOG = {
  models: [
    {
      id: 'plain-img-up',
      label: 'Plain Image Upscale',
      selectable: true,
      visible: true,
      executionStatus: 'live',
      parameters: {
        aspectRatio: { options: [{ value: '16:9', label: '16:9' }], defaultValue: '16:9' },
        resolution: { options: [{ value: '1K', label: '1K' }], defaultValue: '1K' },
      },
      operations: [
        {
          id: 'text_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }],
        },
        {
          id: 'image_to_image',
          listed: true,
          output: { type: 'image' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 },
            { slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 14 },
          ],
        },
        {
          id: 'image_upscale',
          listed: true,
          output: { type: 'image' },
          inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 14 }],
          parameters: {
            resolution: { options: [{ value: '2K', label: '2K' }, { value: '4K', label: '4K' }], defaultValue: '2K' },
            outputFormat: { options: [{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPEG' }] },
          },
        },
      ],
    },
  ],
};

const GROUPED_MULTI_OP_CATALOG = {
  models: [
    {
      id: 'grouped-img-up',
      label: 'Grouped Image Upscale',
      selectable: true,
      visible: true,
      executionStatus: 'live',
      channelGroups: [
        { id: 'line-i2i-only', enabled: true, isAvailable: true, constraints: { operations: ['image_to_image'] } },
        {
          id: 'line-up-official',
          default: true,
          enabled: true,
          isAvailable: true,
          sourceType: 'official',
          constraints: { operations: ['image_upscale'] },
        },
      ],
      operations: PLAIN_MULTI_OP_CATALOG.models[0].operations,
    },
  ],
};

test('planImageUpscaleNode creates unsubmitted image_upscale node and binds cleanly on plain multi-op model', () => {
  const [model] = listImageUpscaleModels(PLAIN_MULTI_OP_CATALOG);
  const srcNodes = [
    {
      id: 'img_1',
      type: 'material',
      position: { x: 0, y: 0 },
      width: 350,
      data: {
        materialType: 'image',
        nodeKind: 'import',
        status: 'ready',
        mediaUrl: 'https://cdn.example.test/in.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
      },
    },
  ];

  const plan = planImageUpscaleNode({
    sourceImageNodeId: 'img_1',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    label: '产品主图 高清放大',
    model,
    validatedParams: { resolution: '4K', outputFormat: 'jpeg' },
    aspectWidth: 1024,
    aspectHeight: 1024,
    currentNodes: srcNodes,
    createNodeId: () => 'node_iup_plain',
  });

  const created = plan.addNodes[0];
  assert.equal(created.data.origin, IMAGE_HD_UPSCALE_ORIGIN);
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.equal(created.data.inputBindingVersion, 1);
  assert.deepEqual(created.data.slotBindings, {});
  assert.equal(created.data.autoOperationId, null);
  assert.equal(created.data.prompt, '');
  assert.deepEqual(created.data.params, {
    resolution: '4K',
    outputFormat: 'jpeg',
    model: 'plain-img-up',
    operation: 'image_upscale',
  });

  const applied = planCanvasInputMutation(
    { nodes: srcNodes, edges: [] },
    { addNodes: plan.addNodes, addEdges: plan.addEdges },
    { catalog: PLAIN_MULTI_OP_CATALOG },
  );
  assert.equal(applied.status, 'allowed');
  const persisted = applied.nodes.find((n) => n.id === 'node_iup_plain');
  assert.equal(persisted.data.params.operation, 'image_upscale');
  assert.equal(persisted.data.params.resolution, '4K');
  assert.equal(persisted.data.params.outputFormat, 'jpeg');

  const verdict = validateCanvasInputSelection(
    applied,
    { targetNodeId: 'node_iup_plain', chosenOperationId: 'image_upscale' },
    { catalog: PLAIN_MULTI_OP_CATALOG },
  );
  assert.equal(verdict.accepts, true);
  assert.equal(verdict.ready, true);
  assert.equal(verdict.operationId, 'image_upscale');
});

test('planImageUpscaleNode emits canonical routing and binds cleanly on channel-grouped multi-op image model', () => {
  const [model] = listImageUpscaleModels(GROUPED_MULTI_OP_CATALOG);
  const srcNodes = [
    {
      id: 'img_g',
      type: 'material',
      position: { x: 0, y: 0 },
      width: 350,
      data: {
        materialType: 'image',
        nodeKind: 'import',
        status: 'ready',
        mediaUrl: 'https://cdn.example.test/in.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
      },
    },
  ];

  const plan = planImageUpscaleNode({
    sourceImageNodeId: 'img_g',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    label: '渠道图片 高清放大',
    model,
    validatedParams: { resolution: '2K' },
    currentNodes: srcNodes,
    createNodeId: () => 'node_iup_grouped',
  });

  assert.deepEqual(plan.addNodes[0].data.params.routing, {
    strategy: 'auto',
    channelGroupId: 'line-up-official',
    allowedGroups: ['line-up-official'],
    sourceType: 'official',
  });

  const applied = planCanvasInputMutation(
    { nodes: srcNodes, edges: [] },
    { addNodes: plan.addNodes, addEdges: plan.addEdges },
    { catalog: GROUPED_MULTI_OP_CATALOG },
  );
  assert.equal(applied.status, 'allowed');
  const persisted = applied.nodes.find((n) => n.id === 'node_iup_grouped');
  assert.equal(persisted.data.params.operation, 'image_upscale');

  const verdict = validateCanvasInputSelection(
    applied,
    { targetNodeId: 'node_iup_grouped', chosenOperationId: 'image_upscale' },
    { catalog: GROUPED_MULTI_OP_CATALOG },
  );
  assert.equal(verdict.accepts, true);
  assert.equal(verdict.ready, true);
  assert.equal(verdict.operationId, 'image_upscale');
});
