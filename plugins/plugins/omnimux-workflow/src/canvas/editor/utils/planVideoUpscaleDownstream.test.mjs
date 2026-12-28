import assert from 'node:assert/strict';
import test from 'node:test';
import {
  planCanvasInputMutation,
  validateCanvasInputSelection,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import { managedVideoLinePricingFingerprint } from '../../../shared/validation/managedVideoExecution.ts';
import { listVideoUpscaleModels } from '../../../shared/videoTools/videoUpscaleContract.ts';
import {
  VIDEO_HD_UPSCALE_ORIGIN,
  planVideoUpscaleNode,
} from './planVideoUpscaleDownstream.ts';

const CATALOG = {
  models: [
    {
      id: 'upscale-vid-live',
      label: 'Live Video Upscale',
      selectable: true,
      executionStatus: 'live',
      operations: [
        {
          id: 'video_upscale',
          listed: true,
          output: { type: 'video' },
          inputs: [{ slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
          parameters: {
            resolution: { options: [{ value: '1080p', label: '1080P' }, { value: '4k', label: '4K' }] },
            enhanceStyle: { options: [{ value: 'hd', label: 'HD' }] },
          },
        },
      ],
    },
  ],
};

test('planVideoUpscaleNode builds unsubmitted video_upscale node and binds cleanly through canvasInputMutationGateway', () => {
  const srcNodes = [
    { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
    {
      id: 'vid_1',
      type: 'material',
      parentId: 'grp_1',
      position: { x: 20, y: 20 },
      width: 350,
      data: {
        materialType: 'video',
        nodeKind: 'import',
        status: 'ready',
        mediaUrl: 'https://cdn.example.test/in.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 2048,
        durationSec: 6,
      },
    },
  ];

  const plan = planVideoUpscaleNode({
    sourceVideoNodeId: 'vid_1',
    sourcePosition: { x: 20, y: 20 },
    sourceNodeWidth: 350,
    parentGroupId: 'grp_1',
    label: '街头素材 高清放大',
    model: {
      modelId: 'upscale-vid-live',
      label: 'Live Video Upscale',
      operationId: 'video_upscale',
      routing: { mode: 'gateway', groupId: 'line-a' },
      maxImageRefs: 0,
      maxVideoRefs: 1,
      aspectRatioOptions: [],
      durationOptions: [],
      resolutionOptions: [{ value: '1080p', label: '1080P' }],
      defaultParams: {},
    },
    validatedParams: { resolution: '1080p', enhanceStyle: 'hd' },
    currentNodes: srcNodes,
    createNodeId: () => 'node_vup_1',
  });

  const created = plan.addNodes[0];
  assert.equal(created.parentId, 'grp_1');
  assert.equal(created.extent, 'parent');
  assert.equal(created.data.origin, VIDEO_HD_UPSCALE_ORIGIN);
  assert.equal(created.data.status, 'empty');
  assert.equal(created.data.executionStatus, 'idle');
  assert.equal(created.data.inputBindingVersion, 1);
  assert.deepEqual(created.data.slotBindings, {});
  assert.equal(created.data.autoOperationId, null);
  assert.equal(created.data.prompt, '');
  assert.deepEqual(created.data.params, {
    resolution: '1080p',
    enhanceStyle: 'hd',
    model: 'upscale-vid-live',
    operation: 'video_upscale',
    routing: {
      strategy: 'auto',
      channelGroupId: 'line-a',
      allowedGroups: ['line-a'],
      sourceType: 'official',
    },
  });
  assert.equal(plan.nodePatches.length, 1);
  assert.equal(plan.nodePatches[0].nodeId, 'grp_1');

  // Verify real canvasInputMutationGateway acceptance and slot binding.
  const applied = planCanvasInputMutation(
    { nodes: srcNodes, edges: [] },
    { addNodes: plan.addNodes, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
    { catalog: CATALOG },
  );
  assert.equal(applied.status, 'allowed');
  const persisted = applied.nodes.find((n) => n.id === 'node_vup_1');
  assert.equal(persisted.data.params.operation, 'video_upscale');
  assert.equal(persisted.data.params.resolution, '1080p');
  assert.equal(persisted.data.params.enhanceStyle, 'hd');

  const verdict = validateCanvasInputSelection(
    applied,
    { targetNodeId: 'node_vup_1', chosenOperationId: 'video_upscale' },
    { catalog: CATALOG },
  );
  assert.equal(verdict.accepts, true);
  assert.equal(verdict.ready, true);
  assert.equal(verdict.operationId, 'video_upscale');
  assert.equal(verdict.bindings.source_videos?.length, 1);
});

test('planVideoUpscaleNode emits canonical routing and videoLineQuote for managed effectiveVideoVersion models', () => {
  const managedGroup = {
    id: 'line-upscale-pro',
    label: 'Pro Line',
    default: true,
    enabled: true,
    isAvailable: true,
    sourceType: 'official',
    effectiveVersion: 'v1',
    pricing: { unit: 'second', amount: 0.05 },
    effectiveOperations: [
      {
        id: 'video_upscale',
        listed: true,
        output: { type: 'video' },
        inputs: [{ slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
        parameters: {
          resolution: { options: [{ value: '1080p', label: '1080P' }, { value: '4k', label: '4K' }] },
          enhanceStyle: { options: [{ value: 'hd', label: 'HD' }] },
        },
      },
    ],
  };
  const managedCatalog = {
    models: [
      {
        id: 'managed-vid-upscale',
        label: 'Managed Upscale',
        selectable: true,
        visible: true,
        executionStatus: 'live',
        effectiveVideoVersion: 'v1',
        channelGroups: [managedGroup],
      },
    ],
  };

  const models = listVideoUpscaleModels(managedCatalog);
  assert.equal(models.length, 1);

  const srcNodes = [
    {
      id: 'vid_src',
      type: 'material',
      position: { x: 0, y: 0 },
      width: 350,
      data: {
        materialType: 'video',
        nodeKind: 'import',
        status: 'ready',
        mediaUrl: 'https://cdn.example.test/in.mp4',
        mimeType: 'video/mp4',
        sizeBytes: 2048,
        durationSec: 5,
      },
    },
  ];

  const plan = planVideoUpscaleNode({
    sourceVideoNodeId: 'vid_src',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    label: '托管超分',
    model: models[0],
    catalog: managedCatalog,
    validatedParams: { resolution: '1080p', enhanceStyle: 'hd' },
    currentNodes: srcNodes,
    createNodeId: () => 'node_vup_managed',
  });

  assert.deepEqual(plan.addNodes[0].data.params.routing, {
    strategy: 'auto',
    channelGroupId: 'line-upscale-pro',
    allowedGroups: ['line-upscale-pro'],
    sourceType: 'official',
    videoLineQuote: managedVideoLinePricingFingerprint(managedGroup),
  });

  const applied = planCanvasInputMutation(
    { nodes: srcNodes, edges: [] },
    { addNodes: plan.addNodes, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
    { catalog: managedCatalog },
  );
  assert.equal(applied.status, 'allowed');
  const persisted = applied.nodes.find((n) => n.id === 'node_vup_managed');
  assert.notEqual(persisted.data.compat?.status, 'configuration_error');
  assert.equal(persisted.data.params.operation, 'video_upscale');

  const verdict = validateCanvasInputSelection(
    applied,
    { targetNodeId: 'node_vup_managed', chosenOperationId: 'video_upscale' },
    { catalog: managedCatalog },
  );
  assert.equal(verdict.accepts, true);
  assert.equal(verdict.ready, true);
  assert.equal(verdict.operationId, 'video_upscale');
  assert.equal(verdict.bindings.source_videos?.length, 1);
});
