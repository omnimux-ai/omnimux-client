/**
 * Regression & design-system alignment test suite for Issue #632:
 * Ensures all 5 newly added canvas UI surfaces follow OmniMux neutral tokens,
 * borderless/inverted hierarchy, and LibTV-benchmarked spatial restraint.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const WORKFLOW_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRel = (rel) => readFileSync(join(WORKFLOW_ROOT, rel), 'utf8');

function extractCssSection(css, startMarker, endMarker) {
  const start = css.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing CSS marker: ${startMarker}`);
  if (!endMarker) return css.slice(start);
  const end = css.indexOf(endMarker, start);
  assert.notEqual(end, -1, `Missing CSS end marker: ${endMarker}`);
  return css.slice(start, end);
}

test('AC-1 & AC-6: PromptPresetPopover uses native OmniMux modal shell, neutral tabs/cards, and zero bright-blue token spam', () => {
  const presetSrc = readRel('src/canvas/editor/components/MaterialNode/ConfigPanel/PromptPresetPopover.tsx');
  const cssSrc = readRel('src/canvas/theme/components.css');

  assert.match(presetSrc, /className="wf-modal-overlay wf-canvas-root nodrag nopan"/);
  assert.match(presetSrc, /className="wf-modal-card wf-preset-modal nodrag nopan nowheel"/);
  assert.match(presetSrc, /aria-modal="true"/);
  assert.equal(presetSrc.includes('PRESET_THEME_TOKENS'), false, 'Modal inside .wf-canvas-root inherits tokens directly');
  assert.equal(presetSrc.includes('POPOVER_MAX_WIDTH'), false, 'Centered modal must not use old 400px dropdown clamping');

  assert.match(presetSrc, /className="wf-preset-card__surface"/);
  assert.match(presetSrc, /className="wf-preset-card__meta"/);
  assert.match(presetSrc, /data-testid="wf-preset-apply-btn"/);
  assert.match(presetSrc, /data-testid="wf-preset-append-btn"/);
  assert.match(presetSrc, /data-testid="wf-preset-spawn-btn"/);

  const alignedCssTail = extractCssSection(cssSrc, 'PR 2: Canvas Click-to-Pick Reference Mode');
  assert.equal(alignedCssTail.includes('--dsw-alias-brand-primary'), false, 'Aligned surfaces must not spam --dsw-alias-brand-primary');
  assert.equal(alignedCssTail.includes('--wb-accent'), false, 'Aligned surfaces must use neutral tokens instead of --wb-accent');
  assert.equal(alignedCssTail.includes('backdrop-filter'), false);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(alignedCssTail), false, 'Aligned CSS tail must contain zero bare hex/rgb/rgba literals');

  assert.match(alignedCssTail, /\.wf-preset-tab\s*\{[\s\S]*?border:\s*none;/);
  assert.match(alignedCssTail, /\.wf-preset-cat\s*\{[\s\S]*?border:\s*none;/);
  assert.match(alignedCssTail, /\.wf-preset-grid\s*\{[\s\S]*?display:\s*grid;/);
  assert.match(alignedCssTail, /\.wf-preset-card__cta\s*\{[\s\S]*?--dsw-alias-label-primary/);
  assert.match(alignedCssTail, /\.wf-preset-save-btn\s*\{[\s\S]*?--dsw-alias-label-primary/);
});

test('AC-2 & AC-3: ConfigPanel header chips are borderless and CanvasRefPickBanner uses compact neutral bar with icon close', () => {
  const bannerSrc = readRel('src/canvas/editor/components/CanvasRefPickBanner.tsx');
  const cssSrc = readRel('src/canvas/theme/components.css');
  const alignedCssTail = extractCssSection(cssSrc, 'PR 2: Canvas Click-to-Pick Reference Mode');

  assert.match(bannerSrc, /className="wf-ref-pick-banner__close nodrag"/);
  assert.match(bannerSrc, /data-testid="wf-ref-pick-cancel-btn"/);
  assert.equal(bannerSrc.includes('wf-ref-pick-banner__btn--primary'), false);

  assert.match(alignedCssTail, /\.wf-config-panel__header-chip\s*\{[\s\S]*?height:\s*24px;[\s\S]*?border:\s*none;/);
  assert.match(alignedCssTail, /\.wf-ref-pick-banner\s*\{[\s\S]*?flex-wrap:\s*nowrap;/);
  assert.match(alignedCssTail, /\.wf-ref-pick-banner__close\s*\{[\s\S]*?border:\s*none;/);
});

test('AC-4: HeaderControls zoom popover uses inline % input, shortcut hints, and neutral active states without boxed Apply button', () => {
  const headerSrc = readRel('src/canvas/editor/components/HeaderControls.tsx');
  const cssSrc = readRel('src/canvas/theme/components.css');
  const zoomCss = extractCssSection(cssSrc, '.wf-zoom-popover {', '.wf-header-capsule__divider {');

  assert.match(headerSrc, /wf-zoom-popover__input-wrap/);
  assert.match(headerSrc, /wf-zoom-popover__kbd/);
  assert.equal(headerSrc.includes('wf-zoom-apply'), false, 'Boxed Apply button should be replaced by Enter/blur commit');
  assert.match(headerSrc, /const trimmed = zoomInput\.trim\(\);\s*if \(!trimmed\) return;/);

  assert.equal(zoomCss.includes('--wb-accent'), false, 'Zoom popover must use neutral active highlights instead of --wb-accent');
  assert.equal(zoomCss.includes('--dsw-alias-brand-primary'), false);
});

test('AC-5: FloatingSelectionToolbar separates action groups with hairlines, gives Send-to-Clip inverted CTA, and keeps handle hover neutral', () => {
  const floatSrc = readRel('src/canvas/editor/components/FloatingSelectionToolbar.tsx');
  const cssSrc = readRel('src/canvas/theme/components.css');
  const floatCss = extractCssSection(cssSrc, '.wf-floating-selection-bar__divider', '.wf-cursor-spawn-popover');

  assert.match(floatSrc, /wf-floating-selection-bar__divider/);
  assert.match(floatSrc, /wf-floating-selection-bar__btn--cta/);
  assert.equal(floatSrc.includes('wf-floating-selection-bar__btn--accent'), false);

  assert.match(floatCss, /\.wf-floating-selection-bar__btn--cta\s*\{[\s\S]*?--dsw-alias-label-primary/);
  assert.match(floatCss, /\.wf-multi-select-handle:hover\s*\{/);
  assert.equal(floatCss.includes('--wb-accent'), false, 'Multi-select handle hover must use neutral hover tokens');
});
