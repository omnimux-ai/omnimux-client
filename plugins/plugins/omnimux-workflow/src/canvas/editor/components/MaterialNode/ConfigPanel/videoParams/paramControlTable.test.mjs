import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_PARAM_CONTROL_POLICY,
  PARAM_CONTROL_TABLE,
  VIDEO_UPSCALE_PARAM_CONTROL_POLICY,
} from './paramControlTable.ts';

test('all five base modes share catalog-intersected controls, video_upscale uses upscale controls, and legacy generationMode writes are excluded', () => {
  assert.deepEqual(Object.keys(PARAM_CONTROL_TABLE), [
    'text_to_video', 'first_frame', 'first_last_frame', 'video_multi_ref', 'digital_human', 'video_upscale',
  ]);
  for (const key of ['text_to_video', 'first_frame', 'first_last_frame', 'video_multi_ref', 'digital_human']) {
    const policy = PARAM_CONTROL_TABLE[key];
    assert.equal(policy, DEFAULT_PARAM_CONTROL_POLICY);
    assert.deepEqual(policy.trigger, ['operation', 'aspectRatio', 'resolution', 'duration']);
    assert.deepEqual(policy.popover, [...policy.trigger, 'sound']);
    assert.equal(policy.hidden.includes('generationMode'), true);
    assert.equal(policy.writeAllowlist.includes('generationMode'), false);
    assert.deepEqual(new Set([...policy.popover, ...policy.advanced]), new Set(policy.writeAllowlist));
    assert.ok(Object.isFrozen(policy)); assert.ok(Object.isFrozen(policy.writeAllowlist));
  }
  const upscalePolicy = PARAM_CONTROL_TABLE.video_upscale;
  assert.equal(upscalePolicy, VIDEO_UPSCALE_PARAM_CONTROL_POLICY);
  assert.deepEqual(upscalePolicy.trigger, ['operation', 'resolution']);
  assert.equal(upscalePolicy.writeAllowlist.includes('generationMode'), false);
  assert.deepEqual(new Set([...upscalePolicy.popover, ...upscalePolicy.advanced]), new Set(upscalePolicy.writeAllowlist));
  assert.ok(Object.isFrozen(upscalePolicy)); assert.ok(Object.isFrozen(upscalePolicy.writeAllowlist));
});
