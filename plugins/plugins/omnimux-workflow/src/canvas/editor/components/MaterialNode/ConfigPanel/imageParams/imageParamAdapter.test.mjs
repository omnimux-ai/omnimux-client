/**
 * Unit tests for imageParamAdapter（2026-09-07 全模态收敛 / T04）。
 *
 * 真值断言（非源码正则）：
 * - 非法 aspectRatio / resolution 展示回退 schema default，且不回写 params；
 * - resolution 无 options → undefined（摘要与浮层都不渲染该槽）；
 * - quality 仅当无 resolution.options 时占据清晰度槽；
 * - 图片生成方式由参考图槽派生，原模式选择不再暴露；
 * - fullText 空格拼接、无中点 `·`；
 * - assertImageParamWriteKey 白名单防御（generationMode / 未知 key 抛错）。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCompatTestCatalog } from '../../../../../../shared/validation/compatTestCatalog.ts';
import {
  assertImageParamWriteKey,
  formatImageBackgroundLabel,
  formatImageQualityLabel,
  formatImageSummary,
  resolveEffectiveImageParams,
  shouldUseQualityChoiceTile,
} from './imageParamAdapter.ts';

const catalog = createCompatTestCatalog();

const IMAGE_SCHEMA = {
  aspectRatio: {
    options: [
      { value: 'auto', label: '自适应' },
      { value: '1:1', label: '1:1' },
      { value: '16:9', label: '16:9' },
      { value: '9:16', label: '9:16' },
    ],
    defaultValue: '16:9',
  },
  resolution: {
    options: [{ value: '2K', label: '2K' }, { value: '1K', label: '1K' }],
    defaultValue: '2K',
  },
};

describe('imageParamAdapter - 读侧清洗回退', () => {
  it('合法 aspectRatio 保留；非法值展示回退 schema default（不回写 params）', () => {
    const kept = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', aspectRatio: '9:16' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(kept.aspectRatio, '9:16');

    const rawParams = { model: 'img-prompt-only', aspectRatio: '9:9' };
    const fallback = resolveEffectiveImageParams({
      params: rawParams,
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(fallback.aspectRatio, '16:9');
    // 展示回退不得改提交载荷：原始 params 保持原样
    assert.equal(rawParams.aspectRatio, '9:9');
  });

  it('缺省 aspectRatio → schema default；无 schema → 16:9 兜底', () => {
    const resolved = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(resolved.aspectRatio, '16:9');

    const bare = resolveEffectiveImageParams({
      params: undefined,
      schema: undefined,
      modelItem: undefined,
      catalog: null,
    });
    assert.equal(bare.aspectRatio, '16:9');
    assert.equal(bare.showModeUi, false);
    assert.equal(bare.effectiveOperations.length, 0);
  });

  it('resolution：无 options → undefined；非法值 → defaultValue', () => {
    const noResolution = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', resolution: '4K' },
      schema: { aspectRatio: IMAGE_SCHEMA.aspectRatio },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(noResolution.resolution, undefined);

    const invalid = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', resolution: '8K' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(invalid.resolution, '2K');

    const kept = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', resolution: '1k' === '1k' ? '1K' : '2K' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(kept.resolution, '1K');
  });

  it('quality 独立于 resolution 解析并支持合法值保留与回退', () => {
    const withResolution = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', quality: 'hd' },
      schema: {
        ...IMAGE_SCHEMA,
        quality: { options: [{ value: 'hd', label: 'HD' }], defaultValue: 'hd' },
      },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(withResolution.quality, 'hd');

    const noResolution = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', quality: 'bogus' },
      schema: {
        aspectRatio: IMAGE_SCHEMA.aspectRatio,
        quality: { options: [{ value: 'hd', label: 'HD' }], defaultValue: 'hd' },
      },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(noResolution.quality, 'hd');
  });

  it('图片生成方式不再作为可切换 UI 暴露，摘要不显示模式文案', () => {
    const twoOps = resolveEffectiveImageParams({
      params: { model: 'img-ref' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-ref', label: 'img-ref' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(twoOps.showModeUi, false);
    assert.ok(twoOps.effectiveOperations.length >= 2);
    assert.equal(formatImageSummary(twoOps).modeText, '');

    const oneOp = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(oneOp.showModeUi, false);
    assert.equal(formatImageSummary(oneOp).modeText, '');
  });
});

describe('formatImageSummary - 摘要格式化', () => {
  it('fullText 空格拼接、无中点；auto 比例显示「自适应」；resolution 大写', () => {
    const resolved = resolveEffectiveImageParams({
      params: { model: 'img-ref', aspectRatio: 'auto', resolution: '1K' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'img-ref', label: 'img-ref' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    const summary = formatImageSummary(resolved);
    assert.equal(summary.ratioText, '自适应');
    assert.equal(summary.resolutionText, '1K');
    assert.ok(!summary.fullText.includes('·'));
    assert.ok(!summary.fullText.includes('  '));
    const parts = summary.fullText.split(' ');
    assert.ok(parts.includes('自适应'));
    assert.ok(parts.includes('1K'));
  });

  it('无 resolution 槽时 fullText 不含清晰度段', () => {
    const resolved = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', aspectRatio: '1:1' },
      schema: { aspectRatio: IMAGE_SCHEMA.aspectRatio },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    const summary = formatImageSummary(resolved);
    assert.equal(summary.resolutionText, null);
    assert.equal(summary.fullText, '1:1');
  });

  it('含 quality 时正常格式化 qualityText（hd 映射为「高」、standard 映射为「标准」）', () => {
    const hd = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', aspectRatio: '1:1', resolution: '1K', quality: 'hd' },
      schema: {
        ...IMAGE_SCHEMA,
        quality: { options: [{ value: 'hd', label: '高清 HD' }, { value: 'standard', label: '标准' }], defaultValue: 'standard' },
      },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    const hdSummary = formatImageSummary(hd);
    assert.equal(hdSummary.qualityText, '高');
    assert.equal(hdSummary.ratioText, '1:1');
    assert.equal(hdSummary.resolutionText, '1K');
    assert.equal(hdSummary.fullText, '1:1 1K 高');

    const std = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', aspectRatio: '16:9', quality: 'standard' },
      schema: {
        ...IMAGE_SCHEMA,
        quality: { options: [{ value: 'standard', label: '标准' }], defaultValue: 'standard' },
      },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    const stdSummary = formatImageSummary(std);
    assert.equal(stdSummary.qualityText, '标准');
    assert.ok(stdSummary.fullText.includes('标准'));
  });
});

describe('assertImageParamWriteKey - 写入白名单防御', () => {
  it('白名单 key 不抛错', () => {
    for (const key of ['operation', 'aspectRatio', 'resolution', 'quality', 'background', 'outputFormat', 'seed']) {
      assert.doesNotThrow(() => assertImageParamWriteKey(key));
    }
  });

  it('generationMode 被明确禁止', () => {
    assert.throws(() => assertImageParamWriteKey('generationMode'), /generationMode/);
  });

  it('未知 key 抛错', () => {
    assert.throws(() => assertImageParamWriteKey('duration'), /duration/);
    assert.throws(() => assertImageParamWriteKey('bogusField'), /bogusField/);
  });
});

describe('imageParamAdapter - 通用线路约束收窄', () => {
  it('任何声明了 channelGroups[].constraints.parameters 的图片模型都按线路收窄', () => {
    const lineNarrowedCatalog = {
      models: [
        {
          id: 'seedream-5-0-pro',
          label: 'Seedream 5.0 Pro',
          family: 'bytedance',
          listed: true,
          operations: [{ id: 'text_to_image', output: { type: 'image' }, inputs: [], parameters: IMAGE_SCHEMA }],
          parameters: IMAGE_SCHEMA,
          channelGroups: [
            {
              id: 'economy',
              label: '经济版',
              default: true,
              enabled: true,
              constraints: {
                parameters: {
                  resolution: { fixed: '1K' },
                  aspectRatio: { fixed: '16:9' },
                },
              },
            },
          ],
        },
      ],
      image: [
        {
          id: 'seedream-5-0-pro',
          label: 'Seedream 5.0 Pro',
          channelGroups: [
            {
              id: 'economy',
              label: '经济版',
              default: true,
              enabled: true,
              constraints: {
                parameters: {
                  resolution: { fixed: '1K' },
                  aspectRatio: { fixed: '16:9' },
                },
              },
            },
          ],
        },
      ],
    };

    const resolved = resolveEffectiveImageParams({
      params: { model: 'seedream-5-0-pro', resolution: '2K', aspectRatio: '9:16' },
      schema: IMAGE_SCHEMA,
      modelItem: { id: 'seedream-5-0-pro', label: 'Seedream 5.0 Pro' },
      catalog: lineNarrowedCatalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(resolved.resolution, '1K');
    assert.equal(resolved.aspectRatio, '16:9');
    assert.deepEqual(resolved.schema.resolution?.options?.map((o) => o.value), ['1K']);
    assert.deepEqual(resolved.schema.aspectRatio?.options?.map((o) => o.value), ['16:9']);
  });
});

describe('formatImageQualityLabel & shouldUseQualityChoiceTile', () => {
  it('maps raw English quality enum labels to concise Chinese while preserving custom and unknown labels', () => {
    assert.equal(formatImageQualityLabel('auto', 'auto', 'popover'), '自动');
    assert.equal(formatImageQualityLabel('low', 'low', 'popover'), '低');
    assert.equal(formatImageQualityLabel('medium', 'medium', 'popover'), '中');
    assert.equal(formatImageQualityLabel('standard', 'standard', 'popover'), '标准');
    assert.equal(formatImageQualityLabel('high', 'high', 'popover'), '高');
    assert.equal(formatImageQualityLabel('hd', 'hd', 'popover'), '高清');
    assert.equal(formatImageQualityLabel('hd', '高清 HD', 'popover'), '高清 HD');
    assert.equal(formatImageQualityLabel('hd', '高清 HD', 'summary'), '高');
    assert.equal(formatImageQualityLabel('xhigh', 'xhigh', 'popover'), '超高');
    assert.equal(formatImageQualityLabel('ultra', 'ultra', 'popover'), '超高');
    assert.equal(formatImageQualityLabel('max', 'max', 'popover'), '极致');
    assert.equal(formatImageQualityLabel('custom_tier', '自定义精修', 'popover'), '自定义精修');
    assert.equal(formatImageQualityLabel('experimental_v2', 'experimental_v2', 'popover'), 'experimental_v2');
    assert.equal(formatImageQualityLabel('xhigh', 'ultra_hd', 'summary'), '超高');
  });

  it('adaptive aspectRatio summary renders 自适应', () => {
    const resolved = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', aspectRatio: 'adaptive' },
      schema: { aspectRatio: { options: [{ value: 'adaptive', label: 'adaptive' }], defaultValue: 'adaptive' } },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
      upstreams: [],
      prompt: '',
    });
    assert.equal(formatImageSummary(resolved).ratioText, '自适应');
  });

  it('upgrades to choice tiles when cardinality >= 5, long labels exist, or segment overflows', () => {
    assert.equal(shouldUseQualityChoiceTile([{ label: '标准' }, { label: '高清' }]), false);
    assert.equal(shouldUseQualityChoiceTile([{ label: '1K' }, { label: '2K' }, { label: '4K' }]), false);
    assert.equal(shouldUseQualityChoiceTile([{ label: '自动' }, { label: '低' }, { label: '中' }, { label: '高' }, { label: '超高' }]), true);
    assert.equal(shouldUseQualityChoiceTile([{ label: '超精细渲染模式' }, { label: '普通' }]), true);
  });
});

describe('imageParamAdapter - background 参数隔离、线路收窄与摘要展示', () => {
  it('formatImageBackgroundLabel maps opaque/transparent and preserves unknown labels', () => {
    assert.equal(formatImageBackgroundLabel('opaque', 'opaque'), '不透明');
    assert.equal(formatImageBackgroundLabel('transparent', 'transparent'), '透明');
    assert.equal(formatImageBackgroundLabel('custom', '自定义背景'), '自定义背景');
    assert.equal(formatImageBackgroundLabel('alpha_matte', 'alpha_matte'), 'alpha_matte');
  });

  it('summary emits 透明背景 only when background === transparent', () => {
    const schemaWithBg = {
      ...IMAGE_SCHEMA,
      background: {
        options: [{ value: 'opaque', label: 'opaque' }, { value: 'transparent', label: 'transparent' }],
        defaultValue: 'opaque',
      },
    };
    const opaque = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', aspectRatio: '1:1', resolution: '1K', background: 'opaque' },
      schema: schemaWithBg,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
    });
    assert.equal(opaque.background, 'opaque');
    assert.equal(formatImageSummary(opaque).backgroundText, null);
    assert.equal(formatImageSummary(opaque).fullText, '1:1 1K');

    const transparent = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', aspectRatio: '1:1', resolution: '1K', background: 'transparent' },
      schema: schemaWithBg,
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
    });
    assert.equal(transparent.background, 'transparent');
    assert.equal(formatImageSummary(transparent).backgroundText, '透明背景');
    assert.equal(formatImageSummary(transparent).fullText, '1:1 1K 透明背景');
  });

  it('isolates operation-level background and honors line constraints', () => {
    const multiOpCatalog = {
      source: 'omnimux',
      text: [],
      image: [{ id: 'bg-model', label: 'BG Model' }],
      video: [],
      audio: [],
      models: [{
        id: 'bg-model',
        label: 'BG Model',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'text_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
            parameters: {
              background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
            },
          },
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [{ slot: 'image', type: 'image', role: 'source', source: 'upstream_edge', min: 1, max: 1 }],
            parameters: {
              resolution: { options: [{ value: '1K' }], defaultValue: '1K' },
            },
          },
        ],
        channelGroups: [
          {
            id: 'std',
            label: 'Standard',
            enabled: true,
            default: true,
            constraints: { parameters: { background: { supported: false } } },
          },
          {
            id: 'pro',
            label: 'Pro',
            enabled: true,
          },
        ],
      }],
    };
    const modelSchema = {
      background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
    };

    const i2i = resolveEffectiveImageParams({
      params: { model: 'bg-model', operation: 'image_to_image', background: 'transparent', routing: { allowedGroups: ['pro'] } },
      schema: modelSchema,
      modelItem: { id: 'bg-model', label: 'BG Model' },
      catalog: multiOpCatalog,
      upstreams: [{ type: 'image', url: '/a.png', availability: 'ready' }],
      prompt: '',
    });
    assert.equal(i2i.background, undefined);
    assert.equal(i2i.schema.background, undefined);

    const stdLine = resolveEffectiveImageParams({
      params: { model: 'bg-model', operation: 'text_to_image', background: 'transparent', routing: { allowedGroups: ['std'] } },
      schema: modelSchema,
      modelItem: { id: 'bg-model', label: 'BG Model' },
      catalog: multiOpCatalog,
      upstreams: [],
      prompt: 'hi',
    });
    assert.equal(stdLine.background, undefined);
    assert.deepEqual(stdLine.schema.background?.options ?? [], []);

    const proLine = resolveEffectiveImageParams({
      params: { model: 'bg-model', operation: 'text_to_image', background: 'transparent', routing: { allowedGroups: ['pro'] } },
      schema: modelSchema,
      modelItem: { id: 'bg-model', label: 'BG Model' },
      catalog: multiOpCatalog,
      upstreams: [],
      prompt: 'hi',
    });
    assert.equal(proLine.background, 'transparent');
  });

  it('strips model-level background on parameterless sibling op and handles supported=false/fixed', () => {
    const modelCatalog = {
      source: 'omnimux',
      text: [],
      image: [{ id: 'strict-model', label: 'Strict Model' }],
      video: [],
      audio: [],
      models: [{
        id: 'strict-model',
        label: 'Strict Model',
        visible: true,
        selectable: true,
        operations: [
          {
            id: 'text_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
            parameters: {
              background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
            },
          },
          {
            id: 'image_to_image',
            listed: true,
            output: { type: 'image' },
            inputs: [{ slot: 'image', type: 'image', role: 'source', source: 'upstream_edge', min: 1, max: 1 }],
          },
        ],
      }],
    };
    const modelSchema = {
      background: { options: [{ value: 'opaque' }, { value: 'transparent' }], defaultValue: 'opaque' },
    };
    const bareI2i = resolveEffectiveImageParams({
      params: { model: 'strict-model', operation: 'image_to_image', background: 'transparent' },
      schema: modelSchema,
      modelItem: { id: 'strict-model', label: 'Strict Model' },
      catalog: modelCatalog,
      upstreams: [{ type: 'image', url: '/a.png', availability: 'ready' }],
      prompt: '',
    });
    assert.equal(bareI2i.background, undefined);
    assert.equal(bareI2i.schema.background, undefined);

    const unsupported = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', background: 'transparent' },
      schema: {
        background: { supported: false, options: [{ value: 'opaque' }, { value: 'transparent' }] },
      },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
    });
    assert.equal(unsupported.background, undefined);
    assert.deepEqual(unsupported.schema.background?.options ?? [], []);

    const malformedFixed = resolveEffectiveImageParams({
      params: { model: 'img-prompt-only', background: 'transparent' },
      schema: {
        background: { fixed: 'opaque', options: [{ value: 'opaque' }, { value: 'transparent' }] },
      },
      modelItem: { id: 'img-prompt-only', label: 'img-prompt-only' },
      catalog,
    });
    assert.equal(malformedFixed.background, 'opaque');
    assert.deepEqual(malformedFixed.schema.background?.options.map((o) => o.value), ['opaque']);
  });
});
