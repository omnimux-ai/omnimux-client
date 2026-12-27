import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESET_WORKFLOWS,
  listPresetWorkflowsByGroup,
  resolvePresetLaunchConfig,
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
