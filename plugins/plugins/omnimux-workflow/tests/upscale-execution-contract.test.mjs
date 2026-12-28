import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveInputAssignment } from '../src/shared/validation/inputAssignment.ts';
import { buildUpstreamFingerprint } from '../src/shared/validation/compatKernel.ts';
import { planCanvasInputMutation, validateCanvasInputSelection } from '../src/shared/graph/canvasInputMutationGateway.ts';
import { normalizeVideoParamsForSchema } from '../src/shared/validation/videoParamNormalization.ts';
import { resolveEffectiveParameterDefault } from '../src/shared/validation/lineConstraints.ts';
import { listCloudVideoModelsForOperation } from '../src/shared/videoTools/cloudVideoToolCatalog.ts';
import { createMaterialGatewayExecutor } from '../src/workflow/execution/materialGatewayExecutor.ts';
import { createOmnimuxSeamClient } from '../src/workflow/seam/omnimuxGateway.ts';
import {
  assertImageParamWriteKey,
  formatImageSummary,
  resolveEffectiveImageParams,
} from '../src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/imageParamAdapter.ts';
import { formatVideoSummary } from '../src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/summaryFormatter.ts';
import { VIDEO_UPSCALE_PARAM_CONTROL_POLICY } from '../src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/paramControlTable.ts';
import {
  projectParamControl,
  resolveParamControlPolicy,
} from '../src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/paramSchemaFilter.ts';

const MULTI_OP_CATALOG = {
  models: [
    {
      id: 'upscale-img-model',
      label: 'Upscale Image Model',
      selectable: true,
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
          inputs: [
            { slot: 'reference_image', type: 'image', role: 'reference', min: 1, max: 14 },
          ],
          parameters: {
            resolution: { options: [{ value: '2K', label: '2K' }, { value: '4K', label: '4K' }, { value: '8K', label: '8K' }], defaultValue: '2K' },
            outputFormat: { options: [{ value: 'png', label: 'png' }, { value: 'jpeg', label: 'jpeg' }], defaultValue: 'png' },
          },
        },
      ],
    },
    {
      id: 'upscale-vid-model',
      label: 'Upscale Video Model',
      selectable: true,
      executionStatus: 'live',
      operations: [
        {
          id: 'video_upscale',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 },
          ],
          parameters: {
            resolution: { options: [{ value: '720p', label: '720P' }, { value: '1080p', label: '1080P' }, { value: '4k', label: '4K' }] },
            resolutionLimit: { type: 'integer', range: { min: 128, max: 2160 } },
            fps: { type: 'number', range: { min: 15, max: 120 } },
            bitrateLevel: { options: [{ value: 'low', label: 'low' }, { value: 'medium', label: 'medium' }, { value: 'high', label: 'high' }] },
            bitrate: { type: 'integer', range: { min: 10, max: 150000 } },
            scene: { options: [{ value: 'common', label: 'common' }, { value: 'aigc', label: 'aigc' }] },
            enhanceStyle: { options: [{ value: 'hd', label: 'hd' }, { value: 'natural', label: 'natural' }] },
          },
        },
      ],
    },
  ],
};

test('resolveInputAssignment keeps explicit image_upscale selected on multi-op image model', () => {
  const assignment = resolveInputAssignment({
    catalog: MULTI_OP_CATALOG,
    modelId: 'upscale-img-model',
    outputType: 'image',
    preferredOperationId: 'image_upscale',
    autoOperationId: null,
    params: { model: 'upscale-img-model', operation: 'image_upscale' },
    fingerprint: buildUpstreamFingerprint({
      prompt: '',
      assets: [{ sourceNodeId: 'img-1', edgeId: 'e1', type: 'image', url: 'https://cdn.example.test/a.png', availability: 'ready' }],
    }),
  });
  assert.equal(assignment.operationId, 'image_upscale');
  assert.equal(assignment.ready, true);
  assert.equal(assignment.assigned.length, 1);
});

test('imageParamAdapter isolates image_upscale schema and omits synthetic aspectRatio in summary', () => {
  assert.doesNotThrow(() => assertImageParamWriteKey('outputFormat'));
  const resolved = resolveEffectiveImageParams({
    params: { model: 'upscale-img-model', operation: 'image_upscale', resolution: '4K', outputFormat: 'jpeg' },
    schema: MULTI_OP_CATALOG.models[0].parameters,
    modelItem: MULTI_OP_CATALOG.models[0],
    catalog: MULTI_OP_CATALOG,
    upstreams: [{ nodeId: 'img-1', materialType: 'image', url: 'https://cdn.example.test/a.png' }],
    prompt: '',
  });
  assert.equal(resolved.operation, 'image_upscale');
  assert.equal(resolved.aspectRatio, '');
  assert.equal(resolved.resolution, '4K');
  assert.equal(resolved.outputFormat, 'jpeg');
  const summary = formatImageSummary(resolved);
  assert.equal(summary.ratioText, '');
  assert.equal(summary.fullText, '4K JPEG');
});

test('videoParamNormalization preserves optional upscale params unset without synthesizing minimums', () => {
  assert.equal(resolveEffectiveParameterDefault('resolutionLimit', { type: 'integer', range: { min: 128, max: 2160 } }), undefined);
  assert.equal(resolveEffectiveParameterDefault('fps', { type: 'number', range: { min: 15, max: 120 } }), undefined);
  assert.equal(resolveEffectiveParameterDefault('bitrate', { type: 'integer', range: { min: 10, max: 150000 } }), undefined);

  const normalized = normalizeVideoParamsForSchema({
    catalog: MULTI_OP_CATALOG,
    params: { model: 'upscale-vid-model', operation: 'video_upscale', resolution: '1080p' },
  });
  assert.equal(normalized.params.resolution, '1080p');
  assert.equal(normalized.params.bitrateLevel, undefined);
  assert.equal(normalized.params.scene, undefined);
  assert.equal(normalized.params.enhanceStyle, undefined);
  assert.equal(normalized.params.fps, undefined);
  assert.equal(normalized.params.bitrate, undefined);
  assert.equal(normalized.params.resolutionLimit, undefined);

  const withLimit = normalizeVideoParamsForSchema({
    catalog: MULTI_OP_CATALOG,
    params: { model: 'upscale-vid-model', operation: 'video_upscale', resolutionLimit: 1080, fps: 60 },
  });
  assert.equal(withLimit.params.resolution, undefined);
  assert.equal(withLimit.params.resolutionLimit, 1080);
  assert.equal(withLimit.params.fps, 60);

  const summary = formatVideoSummary({
    model: 'upscale-vid-model',
    operation: 'video_upscale',
    operationLabel: '高清放大',
    effectiveOperations: [],
    showModeUi: false,
    schema: {},
    blocked: [],
    aspectRatio: '',
    duration: '',
    sound: false,
    hasSoundSupport: false,
    resolution: '4k',
    fps: 60,
  });
  assert.equal(summary.fullText, '4K 60fps');
});

test('listCloudVideoModelsForOperation discovers video_upscale and exposes operationParameters', () => {
  const models = listCloudVideoModelsForOperation(MULTI_OP_CATALOG, 'video_upscale');
  assert.equal(models.length, 1);
  assert.equal(models[0].modelId, 'upscale-vid-model');
  assert.equal(models[0].operationId, 'video_upscale');
  assert.ok(models[0].operationParameters?.scene);
  assert.ok(models[0].operationParameters?.enhanceStyle);
});

test('executor and seam client forward video_upscale params and strip undeclared aspectRatio/duration/prompt', async () => {
  const mediaDir = mkdtempSync(join(tmpdir(), 'upscale-exec-'));
  const captured = [];
  const seamClient = createOmnimuxSeamClient({
    getSeam: (name) => {
      if (name === 'videoGenerate' || name === 'imageGenerate') {
        return {
          execute: async (req) => {
            captured.push({ name, req });
            return {
              mode: 'live',
              taskId: 't1',
              type: name === 'videoGenerate' ? 'video' : 'image',
              url: name === 'videoGenerate' ? 'https://cdn.example.test/out.mp4' : 'https://cdn.example.test/out.png',
            };
          },
        };
      }
      return {
        list: () => catalogWithBuckets,
      };
    },
  });
  const executor = createMaterialGatewayExecutor({ gateway: seamClient });
  const catalogWithBuckets = {
    ...MULTI_OP_CATALOG,
    video: MULTI_OP_CATALOG.models.filter((m) => m.id === 'upscale-vid-model'),
    image: MULTI_OP_CATALOG.models.filter((m) => m.id === 'upscale-img-model'),
  };
  try {
    await executor.execute(
      {
        id: 'vid-up',
        type: 'material',
        data: {
          materialType: 'video',
          prompt: 'should be cleared',
          params: {
            model: 'upscale-vid-model',
            operation: 'video_upscale',
            resolutionLimit: 1080,
            fps: 60,
            bitrateLevel: 'high',
            bitrate: 12000,
            scene: 'aigc',
            enhanceStyle: 'hd',
            duration: 5,
            aspectRatio: '16:9',
          },
        },
      },
      {
        catalog: catalogWithBuckets,
        mediaDir,
        upstreamOutputs: new Map(),
        upstreamBindings: [
          {
            sourceNodeId: 'src-vid',
            edgeId: 'e-vid',
            targetSlot: 'source_videos',
            role: 'source',
            output: { mediaAssets: [{ type: 'video', url: 'https://cdn.example.test/in.mp4', mimeType: 'video/mp4', sizeBytes: 1024, durationSec: 5 }] },
          },
        ],
      },
    );
    await executor.execute(
      {
        id: 'img-up',
        type: 'material',
        data: {
          materialType: 'image',
          prompt: 'should be cleared',
          params: {
            model: 'upscale-img-model',
            operation: 'image_upscale',
            resolution: '4K',
            outputFormat: 'jpeg',
            aspectRatio: '16:9',
            quality: 'high',
          },
        },
      },
      {
        catalog: catalogWithBuckets,
        mediaDir,
        upstreamOutputs: new Map(),
        upstreamBindings: [
          {
            sourceNodeId: 'src-img',
            edgeId: 'e-img',
            targetSlot: 'reference_image',
            role: 'reference',
            output: { mediaAssets: [{ type: 'image', url: 'https://cdn.example.test/in.png', mimeType: 'image/png', sizeBytes: 1024 }] },
          },
        ],
      },
    );
    assert.equal(captured.length, 2);
    const vidReq = captured[0].req;
    assert.equal(captured[0].name, 'videoGenerate');
    assert.equal(vidReq.resolutionLimit, 1080);
    assert.equal(vidReq.fps, 60);
    assert.equal(vidReq.bitrateLevel, 'high');
    assert.equal(vidReq.bitrate, 12000);
    assert.equal(vidReq.scene, 'aigc');
    assert.equal(vidReq.enhanceStyle, 'hd');
    assert.equal(vidReq.duration, undefined);
    assert.equal(vidReq.aspectRatio, undefined);
    assert.equal(vidReq.prompt, '');

    const imgReq = captured[1].req;
    assert.equal(captured[1].name, 'imageGenerate');
    assert.equal(imgReq.resolution, '4K');
    assert.equal(imgReq.outputFormat, 'jpeg');
    assert.equal(imgReq.aspectRatio, undefined);
    assert.equal(imgReq.quality, undefined);
    assert.equal(imgReq.prompt, '');
  } finally {
    rmSync(mediaDir, { recursive: true, force: true });
  }
});

test('planCanvasInputMutation preserves image_upscale and binds source_videos for video_upscale', () => {
  const srcImg = {
    id: 'src-img',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://cdn.example.test/a.png', mimeType: 'image/png', sizeBytes: 1024 },
  };
  const dstImg = {
    id: 'dst-img',
    type: 'material',
    position: { x: 400, y: 0 },
    data: {
      materialType: 'image',
      nodeKind: 'generate',
      status: 'empty',
      executionStatus: 'idle',
      inputBindingVersion: 1,
      slotBindings: {},
      autoOperationId: null,
      prompt: '',
      params: { model: 'upscale-img-model', operation: 'image_upscale', resolution: '4K', outputFormat: 'png' },
    },
  };
  const imgPlan = planCanvasInputMutation(
    { nodes: [srcImg], edges: [] },
    { addNodes: [dstImg], addEdges: [{ id: 'e-img', source: 'src-img', target: 'dst-img', sourceHandle: 'out', targetHandle: 'in' }] },
    { catalog: MULTI_OP_CATALOG },
  );
  assert.equal(imgPlan.status, 'allowed');
  const imgTarget = imgPlan.nodes.find((n) => n.id === 'dst-img');
  assert.equal(imgTarget.data.params.operation, 'image_upscale');
  const imgVerdict = validateCanvasInputSelection(
    imgPlan,
    { targetNodeId: 'dst-img', chosenOperationId: 'image_upscale' },
    { catalog: MULTI_OP_CATALOG },
  );
  assert.equal(imgVerdict.accepts, true);
  assert.equal(imgVerdict.ready, true);
  assert.equal(imgVerdict.operationId, 'image_upscale');

  const srcVid = {
    id: 'src-vid',
    type: 'material',
    position: { x: 0, y: 300 },
    data: { materialType: 'video', nodeKind: 'import', status: 'ready', mediaUrl: 'https://cdn.example.test/a.mp4', mimeType: 'video/mp4', sizeBytes: 2048, durationSec: 5 },
  };
  const dstVid = {
    id: 'dst-vid',
    type: 'material',
    position: { x: 400, y: 300 },
    data: {
      materialType: 'video',
      nodeKind: 'generate',
      status: 'empty',
      executionStatus: 'idle',
      inputBindingVersion: 1,
      slotBindings: {},
      autoOperationId: null,
      prompt: '',
      params: { model: 'upscale-vid-model', operation: 'video_upscale', resolution: '1080p', scene: 'aigc' },
    },
  };
  const vidPlan = planCanvasInputMutation(
    { nodes: [srcVid], edges: [] },
    { addNodes: [dstVid], addEdges: [{ id: 'e-vid', source: 'src-vid', target: 'dst-vid', sourceHandle: 'out', targetHandle: 'in' }] },
    { catalog: MULTI_OP_CATALOG },
  );
  assert.equal(vidPlan.status, 'allowed');
  const vidTarget = vidPlan.nodes.find((n) => n.id === 'dst-vid');
  assert.equal(vidTarget.data.params.operation, 'video_upscale');
  const vidVerdict = validateCanvasInputSelection(
    vidPlan,
    { targetNodeId: 'dst-vid', chosenOperationId: 'video_upscale' },
    { catalog: MULTI_OP_CATALOG },
  );
  assert.equal(vidVerdict.accepts, true);
  assert.equal(vidVerdict.ready, true);
  assert.equal(vidVerdict.operationId, 'video_upscale');
  assert.ok(vidVerdict.bindings.source_videos?.length === 1);
});

test('resolveParamControlPolicy and projectParamControl expose declared video_upscale parameters only', () => {
  assert.equal(resolveParamControlPolicy('video_upscale'), VIDEO_UPSCALE_PARAM_CONTROL_POLICY);
  const projected = projectParamControl({
    operationId: 'video_upscale',
    operationCount: 1,
    schema: MULTI_OP_CATALOG.models[1].operations[0].parameters,
  });
  assert.deepEqual(projected.popover, ['resolution', 'enhanceStyle', 'scene', 'bitrateLevel']);
  assert.deepEqual(projected.advanced, ['resolutionLimit', 'fps', 'bitrate']);
});
