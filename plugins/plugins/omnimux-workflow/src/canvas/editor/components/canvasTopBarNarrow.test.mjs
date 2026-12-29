import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../..');
const canvasEditorSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/CanvasEditor.tsx'), 'utf8');
const componentsCss = readFileSync(join(pkgRoot, 'src/canvas/theme/components.css'), 'utf8');

function getTopLevelRules(root, selector) {
  const matches = [];
  root.nodes.forEach((node) => {
    if (node.type === 'rule' && node.selectors.includes(selector)) {
      const decls = {};
      node.walkDecls((decl) => {
        decls[decl.prop] = decl.value;
      });
      matches.push(decls);
    }
  });
  return matches;
}

function getMergedTopLevelDecls(root, selector) {
  return Object.assign({}, ...getTopLevelRules(root, selector));
}

function getContainerDecls(root, maxWidthPx, selector) {
  const result = {};
  const target = new RegExp(`workflow-canvas\\s*\\(\\s*max-width:\\s*${maxWidthPx}px\\s*\\)`);
  root.walkAtRules('container', (atRule) => {
    if (!target.test(atRule.params)) return;
    atRule.walkRules((rule) => {
      if (rule.selectors.includes(selector)) {
        rule.walkDecls((decl) => {
          result[decl.prop] = decl.value;
        });
      }
    });
  });
  return result;
}

test('CanvasEditor wraps CanvasPageHeader and HeaderControls inside .wf-canvas-top-bar', () => {
  const match = canvasEditorSrc.match(/<div\s+className="wf-canvas-top-bar">([\s\S]*?)<\/div>/);
  assert.ok(match, 'CanvasEditor must wrap top controls inside <div className="wf-canvas-top-bar">');
  const inner = match[1];
  const pageIdx = inner.indexOf('<CanvasPageHeader');
  const headerIdx = inner.indexOf('<HeaderControls');
  assert.ok(pageIdx >= 0, 'CanvasPageHeader must be inside .wf-canvas-top-bar');
  assert.ok(headerIdx > pageIdx, 'HeaderControls must follow CanvasPageHeader inside .wf-canvas-top-bar');
});

test('components.css defines unified flex-wrap top bar with container-query responsive breakpoints', () => {
  const root = postcss.parse(componentsCss);

  // Duplicate .wf-page-header-controls block consolidated
  const pageHeaderRules = getTopLevelRules(root, '.wf-page-header-controls');
  assert.equal(pageHeaderRules.length, 1, 'expected exactly one top-level .wf-page-header-controls rule');
  assert.equal(pageHeaderRules[0]['z-index'], '30');

  const topBar = getTopLevelRules(root, '.wf-canvas-top-bar')[0];
  assert.ok(topBar, 'missing .wf-canvas-top-bar rule');
  assert.equal(topBar.position, 'absolute');
  assert.equal(topBar['pointer-events'], 'none');
  assert.equal(topBar.display, 'flex');
  assert.equal(topBar['flex-wrap'], 'wrap');
  assert.equal(topBar['justify-content'], 'space-between');
  assert.equal(topBar['z-index'], '20');

  const elevated = getTopLevelRules(root, '.wf-canvas-top-bar:has(.wf-page-dropdown-popover, .wf-zoom-popover)')[0];
  assert.ok(elevated, 'missing elevated z-index rule for open top-bar popovers');
  assert.equal(elevated['z-index'], '30');

  const ctrlChild = getMergedTopLevelDecls(root, '.wf-canvas-top-bar > .wf-header-controls');
  assert.ok(Object.keys(ctrlChild).length > 0, 'missing .wf-canvas-top-bar > .wf-header-controls rule');
  assert.equal(ctrlChild['margin-left'], 'auto');
  assert.equal(ctrlChild['max-width'], '100%');
  assert.equal(ctrlChild['box-sizing'], 'border-box');
  assert.equal(ctrlChild.overflow, undefined, 'must not clip .wf-zoom-popover with overflow');
  assert.equal(ctrlChild['overflow-x'], undefined, 'must not clip .wf-zoom-popover with overflow-x');

  const pageChild = getMergedTopLevelDecls(root, '.wf-canvas-top-bar > .wf-page-header-controls');
  assert.ok(Object.keys(pageChild).length > 0, 'missing .wf-canvas-top-bar > .wf-page-header-controls rule');
  assert.equal(pageChild['min-width'], '0');
  assert.equal(pageChild['max-width'], '100%');

  const capsule = getTopLevelRules(root, '.wf-page-header-capsule')[0];
  assert.equal(capsule['max-width'], '100%');
  assert.equal(capsule['min-width'], '0');

  const title = getTopLevelRules(root, '.wf-page-header-title')[0];
  assert.equal(title['min-width'], '0');

  const zoomText = getTopLevelRules(root, '.wf-header-capsule__zoom-text')[0];
  assert.equal(zoomText['box-sizing'], 'border-box');

  // 640px breakpoint
  const bar640 = getContainerDecls(root, 640, '.wf-canvas-top-bar');
  assert.equal(bar640.top, '12px');
  assert.equal(bar640.left, '12px');
  assert.equal(bar640.right, '12px');
  assert.equal(getContainerDecls(root, 640, '.wf-page-dropdown-popover')['max-width'], 'calc(100cqi - 24px)');
  assert.equal(getContainerDecls(root, 640, '.wf-zoom-popover')['max-width'], 'calc(100cqi - 24px)');
  assert.equal(getContainerDecls(root, 640, '.wf-minimap-popover').top, '102px');
  assert.equal(getContainerDecls(root, 640, '.wf-minimap-popover')['max-width'], 'calc(100cqi - 24px)');
  assert.equal(getContainerDecls(root, 640, '.wf-exec-queue')['max-width'], 'calc(100cqi - 24px)');

  // 480px breakpoint
  const ctrl480 = getContainerDecls(root, 480, '.wf-canvas-top-bar > .wf-header-controls');
  assert.equal(ctrl480['margin-left'], '0');
  assert.equal(ctrl480.padding, '2px');
  assert.equal(getContainerDecls(root, 480, '.wf-canvas-top-bar > .wf-header-controls .wf-header-capsule__btn').width, '28px');
  assert.equal(getContainerDecls(root, 480, '.wf-canvas-top-bar > .wf-header-controls .wf-header-capsule__zoom-text')['min-width'], '36px');

  // 359px breakpoint
  const ctrl359 = getContainerDecls(root, 359, '.wf-canvas-top-bar > .wf-header-controls');
  assert.equal(ctrl359['flex-wrap'], 'wrap');
  const cap359 = getContainerDecls(root, 359, '.wf-canvas-top-bar > .wf-header-controls > .wf-header-capsule + .wf-header-capsule');
  assert.equal(cap359['border-left'], '0');
  assert.equal(cap359.width, '100%');
  assert.equal(cap359['box-sizing'], 'border-box');
  assert.equal(getContainerDecls(root, 359, '.wf-minimap-popover').top, '136px');
});
