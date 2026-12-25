import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cascadePath = join(here, '../../src/canvas/editor/components/MaterialNode/ConfigPanel/ModelCascadeMenu.tsx');
const cssPath = join(here, '../../src/canvas/theme/components.css');
const aimPath = join(here, '../../src/canvas/editor/components/MaterialNode/ConfigPanel/cascadeMenuAim.ts');
const viewerPath = join(here, '../../../omnimux-viewer/src/media-viewer/MediaConfigControls.jsx');

const cascadeSrc = readFileSync(cascadePath, 'utf8');
const cssSrc = readFileSync(cssPath, 'utf8');
const aimSrc = readFileSync(aimPath, 'utf8');
const viewerSrc = readFileSync(viewerPath, 'utf8');

function extractRule(source, selector) {
  const start = source.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `Missing CSS rule ${selector}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`Unclosed CSS rule ${selector}`);
}

test('e2e: ModelCascadeMenu uses unified zero-gap Apple Miller-column popover with opaque L2 surface', () => {
  const popoverRule = extractRule(cssSrc, '.wf-loomi-popover');
  assert.match(popoverRule, /gap:\s*0;/);
  assert.match(popoverRule, /border-radius:\s*16px;/);
  assert.match(popoverRule, /background:\s*var\(--dsw-alias-bg-layer-1,/);
  assert.doesNotMatch(popoverRule, /backdrop-filter/);

  const colRule = extractRule(cssSrc, '.wf-loomi-col');
  assert.match(colRule, /border:\s*none;/);
  assert.match(colRule, /border-radius:\s*0;/);
  assert.match(colRule, /min-height:\s*160px;/);
  assert.match(colRule, /max-height:\s*min\(400px,\s*calc\(100vh\s*-\s*120px\)\);/);

  const dividerRule = extractRule(cssSrc, '.wf-loomi-col + .wf-loomi-col');
  assert.match(dividerRule, /border-left:\s*1px solid var\(--wf-cascade-divider\);/);

  const brandRule = extractRule(cssSrc, '.wf-cascade-brand-item');
  assert.match(brandRule, /border-radius:\s*10px;/);
  assert.match(brandRule, /border:\s*1px solid transparent;/);

  const modelRule = extractRule(cssSrc, '.wf-cascade-model-item');
  assert.match(modelRule, /border-radius:\s*10px;/);
  assert.match(modelRule, /border:\s*1px solid transparent;/);

  assert.doesNotMatch(cascadeSrc, /rgb\(0,\s*230,\s*118\)/);
  assert.doesNotMatch(cascadeSrc, /--dsw-alias-bg-elevated/);
});

test('e2e: safe-triangle aiming, non-resetting edge leave, disclosure chevrons, and keyboard nav are wired in both menus', () => {
  assert.match(aimSrc, /export function isMovingTowardSubmenu/);
  assert.match(aimSrc, /export function createCascadeAimController/);
  assert.match(cascadeSrc, /createCascadeAimController/);
  assert.match(cascadeSrc, /onMouseMove=\{\(event\) => aimRef\.current\?\.recordPointer\(event\.clientX, event\.clientY\)\}/);
  assert.match(cascadeSrc, /onMouseEnter=\{\(\) => aimRef\.current\?\.cancel\('brand'\)\}/);
  assert.match(cascadeSrc, /onMouseEnter=\{\(\) => aimRef\.current\?\.cancel\('model'\)\}/);
  assert.match(cascadeSrc, /aim\.cancel\('model'\)/);
  assert.match(cascadeSrc, /onKeyDown=\{handlePopoverKeyDown\}/);
  assert.match(cascadeSrc, /ChevronRight/);
  const leaveBlock = cascadeSrc.slice(cascadeSrc.indexOf('const handlePopoverLeave'), cascadeSrc.indexOf('const handleSelectModel'));
  assert.match(leaveBlock, /aimRef\.current\?\.reset\(\)/);
  assert.doesNotMatch(leaveBlock, /setHoverBrandId\(null\)|setHoverModelId\(null\)/);

  // Sibling omnimux-viewer MediaModelCascade carries identical safe-triangle wiring.
  assert.match(viewerSrc, /createCascadeAimController/);
  assert.match(viewerSrc, /onMouseMove=\{\(event\) => aimRef\.current\?\.recordPointer\(event\.clientX, event\.clientY\)\}/);
  assert.match(viewerSrc, /onMouseLeave=\{\(\) => aimRef\.current\?\.reset\(\)\}/);
  assert.match(viewerSrc, /aim\?\.cancel\('model'\)/);
  assert.match(viewerSrc, /onMouseEnter=\{\(\) => aimRef\.current\?\.cancel\('brand'\)\}/);
  assert.match(viewerSrc, /onMouseEnter=\{\(\) => aimRef\.current\?\.cancel\('model'\)\}/);
  assert.match(viewerSrc, /DisclosureChevron/);
});
