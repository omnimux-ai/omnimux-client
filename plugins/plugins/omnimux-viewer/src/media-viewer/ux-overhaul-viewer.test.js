import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeVideoDuration, videoParameterOptions } from './MediaViewerComposerData.js';
import { createMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(HERE, rel), 'utf8');

describe('UX overhaul regression: omnimux-viewer', () => {
  it('keeps the reference limits legible as plain text', () => {
    const [, declarations] = read('./styles.js').match(/\.omx-ref-picker-contract-chip\s*\{([^}]+)\}/) ?? [];
    assert.ok(declarations);
    assert.match(declarations, /color:\s*var\(--dsw-alias-label-secondary\)/);
    assert.doesNotMatch(declarations, /(?:background|border):/);
  });

  it('ReferencePickerPopover removes fake 1x1 PNG presets and exposes retryable error + outside dismiss + tab-scoped filter', () => {
    const src = read('./ReferencePickerPopover.jsx');
    assert.doesNotMatch(src, /PRESET_REFERENCE_ASSETS/, 'must not fall back to fake 1x1 PNG presets on error');
    assert.match(src, /ensureReferenceTab\(activeTab,\s*fetchTabAssets\)/, 'error state must expose a retry button wired to ensureReferenceTab');
    assert.match(src, /showOnlyMineToggle\s*=\s*activeTab\s*===\s*'product'/);
    assert.match(src, /pointerdown/, 'popover must dismiss on pointerdown outside panelRef');
    assert.match(src, /暂无本地素材，点击左侧上传/, 'local empty tab must explain how to add media');
  });

  it('MediaViewerTab guards clearAnnotations with danger ConfirmModal and replaces invisible broken thumbs/dead buttons', () => {
    const src = read('./MediaViewerTab.jsx');
    assert.match(src, /import\s*\{[^}]*ConfirmModal[^}]*\}\s*from\s*'dsh-ui-kit'/);
    assert.match(src, /<ConfirmModal[\s\S]*?confirmVariant="danger"/);
    assert.match(src, /setClearAnnotationsConfirm\(\{\s*id:\s*activeItem\.id,\s*count:\s*savedAnnotations\.length\s*\}\)/);
    assert.match(src, /store\.clearAnnotations\(clearAnnotationsConfirm\.id\)/);
    assert.doesNotMatch(src, /style\.display\s*=\s*'none'/, 'broken thumbnail must render fallback state instead of display:none hole');
    assert.doesNotMatch(src, /\bbrokenThumbIds\b/, 'broken thumbnail cache must include URL rather than bare item.id');
    assert.match(src, /brokenThumbKeys\.has\(thumbKey\)/);
    assert.match(src, /const thumbKey = `\$\{item\.id\}\\0\$\{item\.url \|\| ''\}`;/);
    assert.match(src, /<img[\s\S]*?key=\{thumbKey\}/);
    assert.match(src, /disabled=\{!activeItem\?\.url \|\| activeItem\?\.status === 'generating' \|\| activeItem\?\.status === 'failed'\}/);
    assert.match(src, /stageMediaError/);
  });

  it('MediaViewerComposer eliminates Show-Dont-Tell notices & fake @ mention text, rejects local A/V early, and keeps per-second video cost hidden', () => {
    const src = read('./MediaViewerComposer.jsx');
    for (const redundant of ['已无缝迁移至视频模式', '已切换模式', '已切换至图像模式', '已入槽']) {
      assert.equal(src.includes(redundant), false, `must not broadcast redundant notice: ${redundant}`);
    }
    assert.equal(src.includes('输入 @ 引用'), false, 'must not promise unimplemented @ mention');
    assert.equal(src.includes('使用 @ 指定参考图或参考视频'), false, 'must not promise unimplemented @ mention');
    assert.match(src, /if\s*\(asset\.file\s*&&\s*!asset\.assetId\s*&&\s*\(activeSlot\.type\s*===\s*'video'\s*\|\|\s*activeSlot\.type\s*===\s*'audio'\)\)/);
    assert.match(src, /pricing:\s*config\.catalogLive\?\.\[mode\]\s*\?\s*config\.channel\?\.pricing\s*:\s*null/);
    assert.match(src, /duration:\s*mode === 'video'\s*\?\s*config\.params\?\.duration\s*:\s*undefined/);
  });

  it('MediaConfigControls & ViewerCard contain zero middle dots and project video parameters from contract', () => {
    const cfg = read('./MediaConfigControls.jsx');
    const card = read('../client/ViewerCard.tsx');
    assert.doesNotMatch(cfg, /omx-dot|·/);
    assert.doesNotMatch(card, /' · '/);
    assert.match(card, /lightboxClose/);
    assert.match(card, /headStatic/);
    assert.match(card, /className=\{`\$\{CSS\}-lightboxClose`\}[\s\S]*?<svg\b/);
    assert.doesNotMatch(card, /lightboxClose[\s\S]*?>\s*×\s*</);

    const videoOpts = videoParameterOptions({
      raw: {
        operations: [{ id: 'first_frame' }],
        parameters: {
          aspectRatio: { defaultValue: '9:16', options: ['9:16', '1:1'] },
          resolution: { defaultValue: '1080p', options: ['720p', '1080p'] },
          duration: { defaultValue: 8, range: { min: 5, max: 10, step: 1 } },
        },
      },
    });
    assert.deepEqual(videoOpts.operations, ['首帧']);
    assert.deepEqual(videoOpts.aspectRatio.options.map((o) => o.value), ['9:16', '1:1']);
    assert.equal(videoOpts.resolution.defaultValue, '1080p');
    assert.equal(videoOpts.duration.min, 5);
    assert.equal(videoOpts.duration.max, 10);
  });

  it('store.clearAnnotations clears only the captured target item even if activeId changes before confirmation', () => {
    const store = createMediaViewerStore();
    store.addMedia({ id: 'item-a', type: 'image', url: 'https://example.com/a.png', title: 'A' });
    store.addMedia({ id: 'item-b', type: 'image', url: 'https://example.com/b.png', title: 'B' });

    const draftA = store.addDraftAnnotation('item-a', { xPercent: 10, yPercent: 20 });
    store.commitAnnotation('item-a', draftA.id, '注释 A');
    const draftB = store.addDraftAnnotation('item-b', { xPercent: 30, yPercent: 40 });
    store.commitAnnotation('item-b', draftB.id, '注释 B');

    store.setActiveId('item-a');
    const capturedTargetId = store.getSnapshot().activeId;
    store.setActiveId('item-b');

    store.clearAnnotations(capturedTargetId);
    assert.equal(store.getAnnotations('item-a').length, 0);
    assert.equal(store.getAnnotations('item-b').length, 1);
    assert.equal(store.getAnnotations('item-b')[0].text, '注释 B');
  });

  it('videoParameterOptions preserves discrete duration options and narrows range/discrete channels from contract fixtures', () => {
    const controls = read('./MediaConfigControls.jsx');
    assert.match(controls, /videoOptions\.duration\.options\.map/);
    assert.match(controls, /effectiveDuration/);

    const discrete = videoParameterOptions({
      raw: {
        operations: [{ id: 'first_frame' }],
        parameters: {
          duration: { defaultValue: 4, options: [15, 5, 10] },
        },
      },
    });
    assert.deepEqual(discrete.duration.options, [5, 10, 15]);
    assert.equal(discrete.duration.min, 5);
    assert.equal(discrete.duration.max, 15);
    assert.equal(discrete.duration.defaultValue, 5);

    const fixtures = JSON.parse(read('./test-fixtures/duration-constraints-catalog.json'));

    const constrained = videoParameterOptions(fixtures.discreteConstrained.model, fixtures.discreteConstrained.channel);
    assert.deepEqual(constrained.duration.options, [5, 10]);
    assert.equal(constrained.duration.defaultValue, 5);

    const rangeFixed = videoParameterOptions(fixtures.rangeFixed.model, fixtures.rangeFixed.channel);
    assert.deepEqual(rangeFixed.duration.options, [8]);
    assert.equal(rangeFixed.duration.min, 8);
    assert.equal(rangeFixed.duration.max, 8);
    assert.equal(rangeFixed.duration.defaultValue, 8);

    const rangeLimited = videoParameterOptions(fixtures.rangeOnly.model, fixtures.rangeOnly.channel);
    assert.deepEqual(rangeLimited.duration.options, [6, 8]);
    assert.equal(rangeLimited.duration.min, 6);
    assert.equal(rangeLimited.duration.max, 8);
    assert.equal(rangeLimited.duration.defaultValue, 6);

    const rangeFixedOut = videoParameterOptions(fixtures.rangeFixedOutOfBounds.model, fixtures.rangeFixedOutOfBounds.channel);
    assert.deepEqual(rangeFixedOut.duration.options, []);
    assert.equal(rangeFixedOut.duration.defaultValue, null);

    const rangeNarrowed = videoParameterOptions(fixtures.rangeNarrowed.model, fixtures.rangeNarrowed.channel);
    assert.equal(rangeNarrowed.duration.options, null);
    assert.equal(rangeNarrowed.duration.min, 6);
    assert.equal(rangeNarrowed.duration.max, 8);
    assert.equal(rangeNarrowed.duration.defaultValue, 6);

    const rangeImpossible = videoParameterOptions(fixtures.rangeImpossible.model, fixtures.rangeImpossible.channel);
    assert.deepEqual(rangeImpossible.duration.options, []);
    assert.equal(rangeImpossible.duration.defaultValue, null);

    const overConstrained = videoParameterOptions(
      {
        raw: {
          operations: [{ id: 'first_frame' }],
          parameters: {
            duration: { defaultValue: 5, options: [5, 10] },
          },
        },
      },
      { constraints: { parameters: { duration: { min: 6, max: 8 } } } },
    );
    assert.deepEqual(overConstrained.duration.options, []);
    assert.equal(overConstrained.duration.defaultValue, null);

    const seedanceAutoRange = videoParameterOptions(fixtures.seedance25AutoRange.model, fixtures.seedance25AutoRange.channel);
    assert.equal(seedanceAutoRange.duration.options, null);
    assert.equal(seedanceAutoRange.duration.min, 4);
    assert.equal(seedanceAutoRange.duration.max, 30);
    assert.equal(seedanceAutoRange.duration.defaultValue, 5);
    assert.equal(seedanceAutoRange.duration.allowAuto, true);
    assert.equal(normalizeVideoDuration(-1, seedanceAutoRange.duration), -1);

    const fixedAuto = videoParameterOptions(fixtures.seedance25FixedAuto.model, fixtures.seedance25FixedAuto.channel);
    assert.deepEqual(fixedAuto.duration.options, [-1]);
    assert.equal(fixedAuto.duration.allowAuto, true);
    assert.equal(fixedAuto.duration.defaultValue, -1);
    assert.equal(normalizeVideoDuration(undefined, fixedAuto.duration), -1);

    const nonAutoRejected = videoParameterOptions(
      { raw: { operations: [{ id: 'first_frame' }], parameters: { duration: { defaultValue: 5, range: { min: 4, max: 10, step: 1 } } } } },
      { constraints: { parameters: { duration: { fixed: -1 } } } },
    );
    assert.deepEqual(nonAutoRejected.duration.options, []);
    assert.equal(nonAutoRejected.duration.allowAuto, false);
    assert.equal(nonAutoRejected.duration.defaultValue, null);

    const stepInvalid = videoParameterOptions(fixtures.rangeStepFixedInvalid.model, fixtures.rangeStepFixedInvalid.channel);
    assert.deepEqual(stepInvalid.duration.options, []);
    assert.equal(stepInvalid.duration.defaultValue, null);

    const stepValid = videoParameterOptions(fixtures.rangeStepFixedValid.model, fixtures.rangeStepFixedValid.channel);
    assert.deepEqual(stepValid.duration.options, [8]);
    assert.equal(stepValid.duration.min, 8);
    assert.equal(stepValid.duration.max, 8);
    assert.equal(stepValid.duration.defaultValue, 8);

    const stepNarrowed = videoParameterOptions(fixtures.rangeStepNarrowed.model, fixtures.rangeStepNarrowed.channel);
    assert.equal(stepNarrowed.duration.options, null);
    assert.equal(stepNarrowed.duration.min, 6);
    assert.equal(stepNarrowed.duration.max, 8);
    assert.equal(stepNarrowed.duration.defaultValue, 6);

    const unionRangePlusOption = videoParameterOptions(fixtures.unionRangeAndOffLatticeOption.model, fixtures.unionRangeAndOffLatticeOption.channel);
    assert.ok(Array.isArray(unionRangePlusOption.duration.options));
    assert.equal(unionRangePlusOption.duration.options.includes(5), true);
    assert.equal(unionRangePlusOption.duration.options.includes(4), true);
    assert.equal(unionRangePlusOption.duration.options.includes(6), true);
    assert.equal(unionRangePlusOption.duration.options.includes(30), true);
    assert.equal(unionRangePlusOption.duration.options.includes(7), false);

    const oneSided = videoParameterOptions(fixtures.oneSidedRangeWithOption.model, fixtures.oneSidedRangeWithOption.channel);
    assert.deepEqual(oneSided.duration.options, [4, 5, 6, 8, 10, 12]);
    assert.equal(oneSided.duration.min, 4);
    assert.equal(oneSided.duration.max, 12);
    assert.equal(oneSided.duration.defaultValue, 5);

    const fixedAbove15 = videoParameterOptions(fixtures.oneSidedRangeFixedAbove15.model, fixtures.oneSidedRangeFixedAbove15.channel);
    assert.deepEqual(fixedAbove15.duration.options, [20]);
    assert.equal(fixedAbove15.duration.min, 20);
    assert.equal(fixedAbove15.duration.max, 20);
    assert.equal(fixedAbove15.duration.defaultValue, 20);

    const onlyAbove15 = videoParameterOptions(fixtures.oneSidedRangeOnlyAbove15.model, fixtures.oneSidedRangeOnlyAbove15.channel);
    assert.deepEqual(onlyAbove15.duration.options, [5, 20]);
    assert.equal(onlyAbove15.duration.min, 5);
    assert.equal(onlyAbove15.duration.max, 20);
    assert.equal(onlyAbove15.duration.defaultValue, 5);

    const defaultAbove15 = videoParameterOptions(fixtures.oneSidedRangeDefaultAbove15.model, fixtures.oneSidedRangeDefaultAbove15.channel);
    assert.deepEqual(defaultAbove15.duration.options, [4, 5, 6, 8, 10, 12, 14, 16, 18, 20]);
    assert.equal(defaultAbove15.duration.min, 4);
    assert.equal(defaultAbove15.duration.max, 20);
    assert.equal(defaultAbove15.duration.defaultValue, 20);
    assert.equal(normalizeVideoDuration(undefined, defaultAbove15.duration), 20);
    assert.equal(normalizeVideoDuration(null, defaultAbove15.duration), 20);

    assert.match(controls, /normalizeVideoDuration/);
    const snapped = normalizeVideoDuration(7, stepNarrowed.duration);
    assert.notEqual(snapped, 7);
    assert.equal(snapped >= 6 && snapped <= 8 && (snapped - 6) % 2 === 0, true);

    for (const fixtureKey of ['rangeStepImpossibleWithAuto', 'rangeDisjointWithAuto']) {
      const autoFallback = videoParameterOptions(fixtures[fixtureKey].model, fixtures[fixtureKey].channel);
      assert.deepEqual(autoFallback.duration.options, [-1]);
      assert.equal(autoFallback.duration.min, -1);
      assert.equal(autoFallback.duration.max, -1);
      assert.equal(autoFallback.duration.defaultValue, -1);
      assert.equal(autoFallback.duration.allowAuto, true);
      assert.equal(normalizeVideoDuration(undefined, autoFallback.duration), -1);
      assert.equal(normalizeVideoDuration(5, autoFallback.duration), -1);
    }
  });
});
