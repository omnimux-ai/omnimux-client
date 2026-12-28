import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialVideoUpscaleDraft,
  extractVideoUpscaleSchema,
  listVideoUpscaleModels,
  pruneVideoUpscaleDraftForModel,
  validateVideoUpscaleSelection,
} from './videoUpscaleContract.ts';

const TEST_CATALOG = {
  models: [
    {
      id: 'upscale-std',
      label: 'Standard Upscale',
      selectable: true,
      executionStatus: 'live',
      operations: [
        {
          id: 'video_upscale',
          listed: true,
          output: { type: 'video' },
          inputs: [{ slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
          parameters: {
            resolution: {
              options: [
                { value: '720p', label: '720P' },
                { value: '1080p', label: '1080P' },
                { value: '4k', label: '4K' },
              ],
            },
            resolutionLimit: { type: 'integer', range: { min: 128, max: 2160 } },
            enhanceStyle: { options: [{ value: 'hd', label: 'HD' }, { value: 'natural', label: 'Natural' }] },
            scene: { options: [{ value: 'common', label: 'Common' }, { value: 'aigc', label: 'AIGC' }] },
            bitrateLevel: { options: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
            fps: { type: 'number', range: { min: 15, max: 120 } },
            bitrate: { type: 'integer', range: { min: 10, max: 150000 } },
          },
        },
      ],
    },
    {
      id: 'upscale-gen',
      label: 'Generative Upscale',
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
            bitrateLevel: { options: [{ value: 'medium', label: 'Medium' }] },
            fps: { type: 'integer', range: { min: 24, max: 60 } },
          },
        },
      ],
    },
    {
      id: 'plain-t2v',
      label: 'Text Video Only',
      selectable: true,
      executionStatus: 'live',
      operations: [
        {
          id: 'text_to_video',
          listed: true,
          output: { type: 'video' },
          inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }],
        },
      ],
    },
  ],
};

test('listVideoUpscaleModels returns only live video_upscale models and extracts declared-only schemas', () => {
  assert.deepEqual(listVideoUpscaleModels(null), []);
  const models = listVideoUpscaleModels(TEST_CATALOG);
  assert.deepEqual(models.map((m) => m.modelId), ['upscale-std', 'upscale-gen']);

  const stdSchema = extractVideoUpscaleSchema(models[0]);
  assert.equal(stdSchema.resolution.length, 3);
  assert.equal(stdSchema.enhanceStyle.length, 2);
  assert.equal(stdSchema.scene.length, 2);
  assert.deepEqual(stdSchema.resolutionLimit, { min: 128, max: 2160, integer: true });
  assert.deepEqual(stdSchema.fps, { min: 15, max: 120, integer: false });

  const genSchema = extractVideoUpscaleSchema(models[1]);
  assert.equal(genSchema.enhanceStyle.length, 0);
  assert.equal(genSchema.scene.length, 0);
  assert.equal(genSchema.resolutionLimit, null);
  assert.equal(genSchema.bitrate, null);
  assert.deepEqual(genSchema.fps, { min: 24, max: 60, integer: true });
});

test('validateVideoUpscaleSelection omits unset fields and enforces conflicts, enums, integers, and ranges', () => {
  const [std, gen] = listVideoUpscaleModels(TEST_CATALOG);

  assert.deepEqual(createInitialVideoUpscaleDraft(std), {});
  const emptyRes = validateVideoUpscaleSelection(std, {});
  assert.deepEqual(emptyRes, { ok: true, params: {} });

  const withStd = validateVideoUpscaleSelection(std, {
    resolution: '1080p',
    enhanceStyle: 'hd',
    scene: 'aigc',
    fps: '59.94',
  });
  assert.deepEqual(withStd, {
    ok: true,
    params: { resolution: '1080p', enhanceStyle: 'hd', scene: 'aigc', fps: 59.94 },
  });
  assert.equal('bitrateLevel' in withStd.params, false);
  assert.equal('bitrate' in withStd.params, false);
  assert.equal('resolutionLimit' in withStd.params, false);

  const conflict = validateVideoUpscaleSelection(std, { resolution: '1080p', resolutionLimit: '1080' });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'resolution_conflict');

  const badEnum = validateVideoUpscaleSelection(gen, { enhanceStyle: 'hd' });
  assert.equal(badEnum.ok, false);
  assert.equal(badEnum.reason, 'invalid_option');

  const badInt = validateVideoUpscaleSelection(gen, { fps: '30.5' });
  assert.equal(badInt.ok, false);
  assert.equal(badInt.reason, 'not_integer');

  const outOfRange = validateVideoUpscaleSelection(std, { bitrate: '5' });
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.reason, 'out_of_range');
  assert.equal(outOfRange.min, 10);
  assert.equal(outOfRange.max, 150000);

  const pruned = pruneVideoUpscaleDraftForModel(
    { resolution: '1080p', enhanceStyle: 'hd', scene: 'aigc', resolutionLimit: '720', fps: '30' },
    gen,
  );
  assert.deepEqual(pruned, { resolution: '1080p', fps: '30' });
});
