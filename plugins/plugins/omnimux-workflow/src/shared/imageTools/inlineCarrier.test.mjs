import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_MODAL_TOOL_MODES,
  INLINE_MIGRATED_IMAGE_TOOL_MODES,
  isInlineImageToolMode,
  isMigratedInlineImageToolMode,
  resolveImageToolCarrier,
  resolveInlineBottomPanelWidth,
  resolveInlinePanelWidth,
} from './inlineCarrier.ts';

test('resolveImageToolCarrier keeps only customize and lightbox as modals', () => {
  assert.deepEqual([...IMAGE_MODAL_TOOL_MODES].sort(), ['customize', 'lightbox']);
  assert.equal(resolveImageToolCarrier('idle'), 'idle');
  assert.equal(resolveImageToolCarrier('customize'), 'modal');
  assert.equal(resolveImageToolCarrier('lightbox'), 'modal');

  for (const mode of [
    'crop',
    'annotate',
    'multi_angle',
    'relight',
    'emotion',
    'erase',
    'inpaint',
    'element_edit',
    'outpaint',
    'grid_split',
    'layer_separation',
    'hd_upscale',
    'remove_background',
    'remove_watermark',
    'lip_sync',
  ]) {
    assert.equal(resolveImageToolCarrier(mode), 'inline', `${mode} must resolve to inline carrier`);
    assert.equal(isInlineImageToolMode(mode), true);
  }
  assert.equal(isInlineImageToolMode('idle'), false);
  assert.equal(isInlineImageToolMode('customize'), false);
  assert.equal(isInlineImageToolMode('lightbox'), false);
});

test('resolveInlinePanelWidth clamps cleanly for narrow viewports and guards invalid widths', () => {
  assert.equal(resolveInlinePanelWidth(480, 1440), 480);
  assert.equal(resolveInlinePanelWidth(480, 390), 366);
  assert.equal(resolveInlinePanelWidth(480, 280), 320);
  assert.equal(resolveInlinePanelWidth(0, 1440), 320);
  assert.equal(resolveInlinePanelWidth(420, undefined), 420);
});

test('isMigratedInlineImageToolMode activates all 12 B-class inline tools including layer_separation', () => {
  const expected = [
    'annotate',
    'crop',
    'element_edit',
    'emotion',
    'erase',
    'grid_split',
    'inpaint',
    'layer_separation',
    'multi_angle',
    'outpaint',
    'relight',
    'remove_watermark',
  ];
  assert.deepEqual([...INLINE_MIGRATED_IMAGE_TOOL_MODES].sort(), expected);
  for (const mode of expected) {
    assert.equal(isMigratedInlineImageToolMode(mode), true, `${mode} should be migrated inline`);
  }
  assert.equal(isMigratedInlineImageToolMode('hd_upscale'), false);
  assert.equal(isMigratedInlineImageToolMode('remove_background'), false);
  assert.equal(isMigratedInlineImageToolMode('lip_sync'), false);
  assert.equal(resolveInlineBottomPanelWidth('crop'), undefined);
  assert.equal(resolveInlineBottomPanelWidth('erase'), undefined);
  assert.equal(resolveInlineBottomPanelWidth('remove_watermark'), undefined);
  assert.equal(resolveInlineBottomPanelWidth('element_edit'), 480);
  assert.equal(resolveInlineBottomPanelWidth('inpaint'), 480);
  assert.equal(resolveInlineBottomPanelWidth('outpaint'), 480);
  assert.equal(resolveInlineBottomPanelWidth('multi_angle'), 480);
  assert.equal(resolveInlineBottomPanelWidth('relight'), 460);
  assert.equal(resolveInlineBottomPanelWidth('emotion'), 528);
  assert.equal(resolveInlineBottomPanelWidth('layer_separation'), 480);
});
