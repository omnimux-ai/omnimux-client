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

test('isMigratedInlineImageToolMode activates crop, annotate, grid_split, element_edit, erase, inpaint, and remove_watermark in PR 4', () => {
  assert.deepEqual(
    [...INLINE_MIGRATED_IMAGE_TOOL_MODES].sort(),
    ['annotate', 'crop', 'element_edit', 'erase', 'grid_split', 'inpaint', 'remove_watermark'],
  );
  for (const mode of ['crop', 'annotate', 'grid_split', 'element_edit', 'erase', 'inpaint', 'remove_watermark']) {
    assert.equal(isMigratedInlineImageToolMode(mode), true, `${mode} should be migrated inline`);
  }
  assert.equal(isMigratedInlineImageToolMode('multi_angle'), false);
  assert.equal(isMigratedInlineImageToolMode('outpaint'), false);
  assert.equal(resolveInlineBottomPanelWidth('crop'), undefined);
  assert.equal(resolveInlineBottomPanelWidth('erase'), undefined);
  assert.equal(resolveInlineBottomPanelWidth('remove_watermark'), undefined);
  assert.equal(resolveInlineBottomPanelWidth('element_edit'), 480);
  assert.equal(resolveInlineBottomPanelWidth('inpaint'), 480);
});
