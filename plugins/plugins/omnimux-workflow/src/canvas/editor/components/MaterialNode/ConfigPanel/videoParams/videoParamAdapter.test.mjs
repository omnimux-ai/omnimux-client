/**
 * Unit tests for videoParamAdapter (Issue #467 / W2).
 *
 * Operation resolution is catalog-driven. Without a catalog the adapter still
 * scrubs aspect/duration/resolution/sound using canonical params.operation.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCompatTestCatalog } from '../../../../../../shared/validation/compatTestCatalog.ts';
import { resolveOperationLabel } from '../../../../../../shared/validation/operationLabels.ts';
import { formatVideoSummary } from './summaryFormatter.ts';
import {
  resolveEffectiveVideoParams,
  validateVideoParamsForUi,
} from './videoParamAdapter.ts';

const catalog = createCompatTestCatalog();

it('missing explicit defaults never display an arbitrary first quality or duration', () => {
  const result = resolveEffectiveVideoParams({params:{},schema:{resolution:{options:[{value:'4k'}]},aspectRatio:{options:[{value:'16:9'}]},duration:{options:[{value:10}]}},modelItem:undefined,catalog:null});
  assert.equal(result.resolution,undefined); assert.equal(result.aspectRatio,''); assert.equal(result.duration,'');
});

it('advanced enums without defaults remain unset rather than displaying the first option', () => {
  const schema = Object.fromEntries(['outputFormat', 'referenceTaskType', 'generationType'].map(field => [field, {
    options: [{ value: 'only', label: '唯一' }],
  }]));
  const result = resolveEffectiveVideoParams({ params: {}, schema, catalog: null });
  for (const field of Object.keys(schema)) assert.equal(result[field], undefined, field);
  const explicit = resolveEffectiveVideoParams({ params: { outputFormat: 'only' }, schema, catalog: null });
  assert.equal(explicit.outputFormat, 'only');
  schema.generationType.defaultValue = 'only';
  assert.equal(resolveEffectiveVideoParams({ params: {}, schema, catalog: null }).generationType, 'only');
});

const klingSchema = {
  aspectRatio: {
    options: [
      { value: '16:9', label: '16:9' },
      { value: '9:16', label: '9:16' },
      { value: '1:1', label: '1:1' },
    ],
    defaultValue: '16:9',
  },
  resolution: {
    options: [
      { value: '1080P', label: '1080P' },
      { value: '4K', label: '4K' },
    ],
    defaultValue: '1080P',
  },
  duration: {
    options: [
      { value: 5, label: '5s' },
      { value: 10, label: '10s' },
    ],
    defaultValue: 10,
  },
  sound: { supported: true, defaultValue: true },
};

const veoSchema = {
  aspectRatio: {
    options: [
      { value: '16:9', label: '16:9' },
      { value: '9:16', label: '9:16' },
    ],
    defaultValue: '16:9',
  },
  duration: {
    options: [
      { value: 5, label: '5s' },
      { value: 8, label: '8s' },
    ],
    defaultValue: 8,
  },
};

const klingItem = { id: 'vid-frames', label: 'vid-frames', parameters: klingSchema };
const veoItem = { id: 'vid-frames', label: 'vid-frames', parameters: veoSchema };

describe('videoParamAdapter - resolveEffectiveVideoParams (W2)', () => {
  it('uses the same catalog label for the mode selector and summary across image limits and locales', () => {
    const operation = 'video_multi_ref';
    const cases = [
      { max: 2, modeKind: 'image_reference', label: '图片参考', labelEn: 'Image reference' },
      { max: 10, modeKind: 'image_reference', label: '图片参考', labelEn: 'Image reference' },
      { max: 9, modeKind: 'multimodal_reference', label: '全能参考', labelEn: 'All-reference video' },
      { max: 2, label: '全能参考' },
    ];
    for (const { max, modeKind, label, labelEn } of cases) {
      const modelCatalog = createCompatTestCatalog();
      modelCatalog.models.find(model => model.id === klingItem.id).operations.push({
        id: operation,
        modeKind,
        label,
        labelEn,
        listed: true,
        output: { type: 'video' },
        inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', firstItemRole: 'first_frame', min: 2, max }],
      });
      const result = resolveEffectiveVideoParams({
        params: { model: klingItem.id, operation, aspectRatio: '9:16', duration: 10 },
        schema: klingSchema,
        modelItem: klingItem,
        catalog: modelCatalog,
        upstreams: [0, 1].map(index => ({ materialType: 'image', hasMedia: true, nodeId: `image-${index}` })),
        prompt: 'hi',
      });
      const option = result.effectiveOperations.find(candidate => candidate.id === operation);
      assert.equal(result.operation, operation);
      assert.equal(option?.slots[0]?.max, max);
      assert.equal(resolveOperationLabel(option, 'zh'), label);
      assert.equal(formatVideoSummary(result, 'zh').modeText, label);
      assert.equal(resolveOperationLabel(option, 'en'), labelEn ?? 'All-reference video');
      assert.equal(formatVideoSummary(result, 'en').modeText, labelEn ?? 'All-reference video');
    }
  });

  it('catalog + no media → operation set; schema fields scrubbed', () => {
    const result = resolveEffectiveVideoParams({
      params: { model: 'vid-frames', operation: 'video_multi_ref', aspectRatio: '9:16', duration: 10, sound: true },
      schema: klingSchema,
      modelItem: klingItem,
      catalog,
      upstreams: [],
      prompt: 'hi',
    });
    assert.equal(result.model, 'vid-frames');
    assert.equal(typeof result.operation, 'string');
    assert.ok(result.operation.length > 0);
    // Kernel treats min-unsatisfied as accepts+pending, so multiple listed video
    // ops may still be effective with empty media — mode UI follows count.
    assert.ok(result.effectiveOperations.length >= 1);
    assert.equal(result.showModeUi, result.effectiveOperations.length >= 2);
    assert.equal(result.aspectRatio, '9:16');
    assert.equal(result.duration, 10);
    assert.equal(result.sound, true);
    assert.equal(result.hasSoundSupport, true);
  });

  it('canonical operation without its required media falls back to text_to_video (R6)', () => {
    const result = resolveEffectiveVideoParams({
      params: { model: 'vid-frames', operation: 'first_last_frame', aspectRatio: '16:9' },
      schema: klingSchema,
      modelItem: klingItem,
      catalog,
      upstreams: [],
    });
    assert.equal(result.operation, 'text_to_video');
    assert.equal(typeof result.operationLabel, 'string');
  });

  it('normalizes unsupported saved values before display instead of keeping stale values', () => {
    const result = resolveEffectiveVideoParams({
      params: { model: 'vid-frames', aspectRatio: 'bogus', duration: 99, resolution: '8K' },
      schema: klingSchema,
      modelItem: klingItem,
      catalog,
    });
    assert.equal(result.aspectRatio, '16:9');
    assert.equal(result.duration, 10);
    assert.equal(result.resolution, '1080P');
  });

  it('normalizes an adaptive-only operation before display and does not report a model-level error', () => {
    const adaptiveSchema = {
      ...klingSchema,
      aspectRatio: {
        options: [{ value: 'adaptive', label: '自适应' }],
        defaultValue: 'adaptive',
      },
    };
    const adaptiveItem = { id: 'minimax-h3', label: 'MiniMax H3', parameters: adaptiveSchema };
    const effective = resolveEffectiveVideoParams({
      params: { model: 'minimax-h3', operation: 'first_frame', aspectRatio: '9:16', duration: 5 },
      schema: adaptiveSchema,
      modelItem: adaptiveItem,
      catalog,
      upstreams: [{ materialType: 'image', hasMedia: true, nodeId: 'up-1' }],
    });
    assert.equal(effective.aspectRatio, 'adaptive');

    const errors = validateVideoParamsForUi({
      params: effective,
      rawParams: { model: 'minimax-h3', operation: 'first_frame', aspectRatio: '9:16', duration: 5 },
    });
    assert.equal(errors.some(error => error.includes('aspectRatio')), false);
  });

  it('no catalog → still returns shape; operation may be empty; block via showModeUi false', () => {
    const result = resolveEffectiveVideoParams({
      params: { model: 'x', aspectRatio: '16:9', duration: 5 },
      schema: veoSchema,
      modelItem: veoItem,
      catalog: null,
    });
    assert.equal(result.showModeUi, false);
    assert.equal(result.effectiveOperations.length, 0);
    assert.equal(result.hasSoundSupport, false);
    assert.equal(result.sound, false);
  });
});

describe('videoParamAdapter - immediate combined-duration validation', () => {
  const params = {
    model: 'wan-3.0',
    operation: 'video_multi_ref',
    operationLabel: '全能参考',
    effectiveOperations: [
      {
        id: 'video_multi_ref',
        label: '全能参考',
        slots: [
          {
            slot: 'reference_videos',
            type: 'video',
            role: 'reference',
            source: 'upstream_edge',
            min: 1,
            max: 5,
            combinedOutputMaxDurationSec: 30,
          },
        ],
        bindings: [
          {
            edgeId: 'edge-video',
            sourceNodeId: 'video-1',
            slot: 'reference_videos',
            role: 'reference',
            type: 'video',
          },
        ],
        effective: true,
        ready: true,
      },
    ],
    showModeUi: false,
    schema: {},
    aspectRatio: '16:9',
    duration: 15,
    sound: true,
    hasSoundSupport: true,
  };

  it('accepts a 15s reference plus 15s output', () => {
    assert.deepEqual(validateVideoParamsForUi({
      params,
      upstreams: [{ nodeId: 'video-1', edgeId: 'edge-video', materialType: 'video', durationSec: 15 }],
    }), []);
  });

  it('blocks a 16s reference plus 15s output', () => {
    assert.deepEqual(validateVideoParamsForUi({
      params,
      upstreams: [{ nodeId: 'video-1', edgeId: 'edge-video', materialType: 'video', durationSec: 16 }],
    }), ['参考视频与输出时长合计不能超过 30 秒']);
  });
});

describe('videoParamAdapter - document URL validation', () => {
  const baseParams = {
    model: 'wan-3.0',
    operation: 'document_to_video',
    operationLabel: '文档参考',
    effectiveOperations: [{
      id: 'document_to_video',
      label: '文档参考',
      slots: [{
        slot: 'file_url',
        type: 'document',
        role: 'document',
        source: 'node_field',
        min: 1,
        max: 1,
        allowedMimes: ['application/pdf', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
      }],
      bindings: [],
      effective: true,
      ready: true,
    }],
    showModeUi: true,
    schema: {},
    aspectRatio: '16:9',
    duration: 5,
    sound: true,
    hasSoundSupport: true,
  };

  it('accepts a documented file extension and preserves signed query parameters', () => {
    assert.deepEqual(validateVideoParamsForUi({
      params: { ...baseParams, fileUrl: 'https://cdn.example.com/deck.pptx?signature=fixed' },
    }), []);
  });

  it('reports an empty file URL in the parameter panel message', () => {
    assert.deepEqual(validateVideoParamsForUi({
      params: { ...baseParams, fileUrl: '' },
    }), ['请输入文档地址']);
  });

  it('blocks a document extension outside the contract MIME list', () => {
    assert.deepEqual(validateVideoParamsForUi({
      params: { ...baseParams, fileUrl: 'https://cdn.example.com/archive.zip' },
    }), ['不支持该文档格式：支持 docx、doc、xlsx、xls、pptx、ppt、pdf、txt、key、pages、numbers、md']);
  });
});

describe('videoParamAdapter - multi-variant effectiveVideoChoices duration merging', () => {
  function resolveMergedDuration(durationDefs, params = {}) {
    const modelId = 'h3-choice-test';
    const opId = 'video_multi_ref';
    const effectiveOperations = durationDefs.map((duration, index) => ({
      id: opId,
      modeKind: index === 0 ? 'image_reference' : 'multimodal_reference',
      label: index === 0 ? '图片参考' : '全能参考',
      listed: true,
      output: { type: 'video' },
      inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
      parameters: {
        duration,
        resolution: {
          options: [{ value: `${480 + index * 288}p`, label: `${480 + index * 288}p` }],
          defaultValue: `${480 + index * 288}p`,
        },
        aspectRatio: {
          options: [{ value: '16:9', label: '16:9' }],
          defaultValue: '16:9',
        },
      },
    }));
    const group = {
      id: 'default',
      label: '标准版',
      effectiveOperations,
    };
    const testCatalog = {
      models: [{
        id: modelId,
        label: 'Test Video',
        managementGroup: 'video',
        listed: true,
        effectiveVideoVersion: 'v1',
        channelGroups: [group],
        operations: [effectiveOperations[0]],
        parameters: {},
      }],
      video: [{
        id: modelId,
        label: 'Test Video',
        managementGroup: 'video',
        listed: true,
        effectiveVideoVersion: 'v1',
        channelGroups: [group],
        operations: [effectiveOperations[0]],
        parameters: {},
      }],
    };
    return resolveEffectiveVideoParams({
      params: { model: modelId, operation: opId, ...params },
      schema: effectiveOperations[0].parameters,
      modelItem: testCatalog.video[0],
      catalog: testCatalog,
      effectiveVideoGroup: group,
    }).choiceSchema?.duration;
  }

  it('merges minimax-h3-video style overlapping ranges (1-12s and 1-15s) into one continuous slider range', () => {
    const merged = resolveMergedDuration([
      { range: { min: 1, max: 12, step: 1 } },
      { range: { min: 1, max: 15, step: 1 } },
    ]);
    assert.deepEqual(merged?.range, { min: 1, max: 15, step: 1 });
    assert.equal(merged?.options, undefined);
  });

  it('merges adjacent same-step ranges and large (>120 step) contiguous ranges into one range', () => {
    const adjacentUnit = resolveMergedDuration([
      { range: { min: 1, max: 5, step: 1 } },
      { range: { min: 6, max: 10, step: 1 } },
    ]);
    assert.deepEqual(adjacentUnit?.range, { min: 1, max: 10, step: 1 });
    assert.equal(adjacentUnit?.options, undefined);

    const adjacentEven = resolveMergedDuration([
      { range: { min: 2, max: 6, step: 2 } },
      { range: { min: 8, max: 12, step: 2 } },
    ]);
    assert.deepEqual(adjacentEven?.range, { min: 2, max: 12, step: 2 });
    assert.equal(adjacentEven?.options, undefined);

    const wideRange = resolveMergedDuration([
      { range: { min: 1, max: 180, step: 1 } },
      { range: { min: 1, max: 300, step: 1 } },
    ]);
    assert.deepEqual(wideRange?.range, { min: 1, max: 300, step: 1 });
    assert.equal(wideRange?.options, undefined);
  });

  it('treats omitted step as 1 when merging with explicit step: 1', () => {
    const merged = resolveMergedDuration([
      { range: { min: 1, max: 15 } },
      { range: { min: 1, max: 12, step: 1 } },
    ]);
    assert.deepEqual(merged?.range, { min: 1, max: 15, step: 1 });
    assert.equal(merged?.options, undefined);
  });

  it('merges interleaved phases and range + adjacent discrete option into continuous range', () => {
    const interleaved = resolveMergedDuration([
      { range: { min: 2, max: 6, step: 2 } },
      { range: { min: 3, max: 7, step: 2 } },
    ]);
    assert.deepEqual(interleaved?.range, { min: 2, max: 7, step: 1 });
    assert.equal(interleaved?.options, undefined);

    const rangePlusAdjacentOption = resolveMergedDuration([
      { range: { min: 4, max: 10, step: 1 } },
      { options: [{ value: 11, label: '11s' }] },
    ]);
    assert.deepEqual(rangePlusAdjacentOption?.range, { min: 4, max: 11, step: 1 });
    assert.equal(rangePlusAdjacentOption?.options, undefined);
  });

  it('keeps discrete options when union has genuine gaps or two singletons would coarsen step', () => {
    const gapped = resolveMergedDuration([
      { range: { min: 4, max: 6, step: 1 } },
      { range: { min: 10, max: 12, step: 1 } },
    ]);
    assert.equal(gapped?.range, undefined);
    assert.deepEqual(gapped?.options?.map(opt => opt.value), [4, 5, 6, 10, 11, 12]);

    const mixedStepGap = resolveMergedDuration([
      { range: { min: 4, max: 10, step: 1 } },
      { range: { min: 6, max: 12, step: 2 } },
    ]);
    assert.equal(mixedStepGap?.range, undefined);
    assert.deepEqual(mixedStepGap?.options?.map(opt => opt.value), [4, 5, 6, 7, 8, 9, 10, 12]);

    const twoSingletons = resolveMergedDuration([
      { range: { min: 5, max: 5, step: 1 } },
      { range: { min: 10, max: 10, step: 1 } },
    ]);
    assert.equal(twoSingletons?.range, undefined);
    assert.deepEqual(twoSingletons?.options?.map(opt => opt.value), [5, 10]);
  });

  it('preserves discrete-only variants without converting them into a range', () => {
    const discreteOnly = resolveMergedDuration([
      { options: [{ value: 5, label: '5s' }, { value: 10, label: '10s' }] },
      { options: [{ value: 15, label: '15s' }] },
    ]);
    assert.equal(discreteOnly?.range, undefined);
    assert.deepEqual(discreteOnly?.options?.map(opt => opt.value), [5, 10, 15]);
  });

  it('preserves allowAuto (-1) alongside merged positive continuous range without polluting options', () => {
    const withAllowAutoFlag = resolveMergedDuration([
      { range: { min: 4, max: 12, step: 1 } },
      { range: { min: 4, max: 15, step: 1 }, allowAuto: true },
    ]);
    assert.deepEqual(withAllowAutoFlag?.range, { min: 4, max: 15, step: 1 });
    assert.equal(withAllowAutoFlag?.allowAuto, true);
    assert.equal(withAllowAutoFlag?.options, undefined);

    const withAutoRangeSentinel = resolveMergedDuration([
      { range: { min: 4, max: 12, step: 1 } },
      { range: { min: -1, max: -1 } },
    ]);
    assert.deepEqual(withAutoRangeSentinel?.range, { min: 4, max: 12, step: 1 });
    assert.equal(withAutoRangeSentinel?.allowAuto, true);
    assert.equal(withAutoRangeSentinel?.options, undefined);
  });
});
