import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESET_WORKFLOWS,
  buildPortraitPresetPrompt,
  listPresetWorkflowsByGroup,
  resolvePresetLaunchConfig,
  resolvePresetNodeDimensions,
} from './presetWorkflows.ts';

test('contains 11 nine-grid, 1 portrait, and 1 panorama preset with unique ids and prompts', () => {
  assert.equal(PRESET_WORKFLOWS.length, 13);
  assert.equal(listPresetWorkflowsByGroup('nine_grid').length, 11);
  assert.equal(listPresetWorkflowsByGroup('portrait').length, 1);
  assert.equal(listPresetWorkflowsByGroup('panorama').length, 1);
  const ids = new Set(PRESET_WORKFLOWS.map((p) => p.id));
  assert.equal(ids.size, 13);
  for (const preset of PRESET_WORKFLOWS) {
    assert.ok(preset.prompt.trim().length >= 20, `${preset.id} prompt too short`);
  }
});

test('resolvePresetLaunchConfig snaps preferred ratio strictly to live model options', () => {
  const panorama = listPresetWorkflowsByGroup('panorama')[0];
  const narrowModel = {
    modelId: 'm1',
    label: 'M1',
    operationId: 'image_to_image',
    maxReferences: 1,
    aspectRatioOptions: [
      { value: '1:1', label: '1:1' },
      { value: '16:9', label: '16:9' },
    ],
    resolutionOptions: [],
  };
  const snapped = resolvePresetLaunchConfig(panorama, narrowModel);
  assert.equal(snapped.aspectRatio, '16:9');
  assert.equal(snapped.origin, 'image_preset_panorama_720');

  const noRatioModel = { ...narrowModel, aspectRatioOptions: [] };
  const omitted = resolvePresetLaunchConfig(panorama, noRatioModel);
  assert.equal('aspectRatio' in omitted, false);
});

test('resolvePresetLaunchConfig populates presetMeta, fallback notice, wide 2:1 dims, and portrait intensity prompt', () => {
  const panorama = listPresetWorkflowsByGroup('panorama')[0];
  const wideModel = {
    modelId: 'm1',
    label: 'M1',
    operationId: 'image_to_image',
    maxReferences: 1,
    aspectRatioOptions: [
      { value: '16:9', label: '16:9' },
      { value: '2:1', label: '2:1' },
    ],
    resolutionOptions: [],
  };
  const exactPanorama = resolvePresetLaunchConfig(panorama, wideModel);
  assert.equal(exactPanorama.aspectRatio, '2:1');
  assert.equal(exactPanorama.aspectRatioSnappedFrom, undefined);
  assert.equal(exactPanorama.nodeWidth, 420);
  assert.equal(exactPanorama.nodeHeight, 210);
  assert.equal(exactPanorama.presetMeta.presetId, 'panorama_720');
  assert.equal(exactPanorama.presetMeta.preferredAspectRatio, '2:1');

  const narrowModel = {
    ...wideModel,
    aspectRatioOptions: [{ value: '16:9', label: '16:9' }],
  };
  const snappedPanorama = resolvePresetLaunchConfig(panorama, narrowModel);
  assert.equal(snappedPanorama.aspectRatioSnappedFrom, '2:1');
  assert.equal(snappedPanorama.presetMeta.aspectRatioSnappedFrom, '2:1');

  const portrait = listPresetWorkflowsByGroup('portrait')[0];
  const portraitCfg = resolvePresetLaunchConfig(portrait, wideModel);
  assert.equal(portraitCfg.presetMeta.portraitIntensity, 'natural');
  assert.equal(portraitCfg.prompt, buildPortraitPresetPrompt(portrait.prompt, 'natural'));
  assert.notEqual(
    buildPortraitPresetPrompt(portrait.prompt, 'light'),
    buildPortraitPresetPrompt(portrait.prompt, 'hd'),
  );
  assert.deepEqual(resolvePresetNodeDimensions('16:9', 350), { width: 350, height: 197 });
  assert.deepEqual(resolvePresetNodeDimensions('3:4', 350), { width: 350, height: 467 });
  assert.deepEqual(resolvePresetNodeDimensions('invalid', 350), { width: 350, height: 350 });
  assert.ok(buildPortraitPresetPrompt('   ', 'hd').includes('高清'));
});
