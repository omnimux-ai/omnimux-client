import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveInputAssignment } from '../src/shared/validation/inputAssignment.ts';
import { buildUpstreamFingerprint } from '../src/shared/validation/compatKernel.ts';
import { normalizeVideoParamsForSchema } from '../src/shared/validation/videoParamNormalization.ts';
import { resolveEffectiveParameterDefault } from '../src/shared/validation/lineConstraints.ts';
import { listCloudVideoModelsForOperation } from '../src/shared/videoTools/cloudVideoToolCatalog.ts';
import {
  assertImageParamWriteKey,
  formatImageSummary,
  resolveEffectiveImageParams,
} from '../src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/imageParamAdapter.ts';
import { formatVideoSummary } from '../src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/summaryFormatter.ts';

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
