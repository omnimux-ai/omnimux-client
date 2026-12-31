/**
 * Tests for viewport auto-pan planning, DOM bridge behavior, and global dock
 * stacking-context yielding rules in workbench-theme.css.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_MIN_FIT_ZOOM,
  DEFAULT_SAFE_BOTTOM_DOCK_PX,
  DEFAULT_SAFE_BOTTOM_INLINE_PX,
  DEFAULT_SAFE_TOP_PX,
  DEFAULT_TOOL_PAN_DURATION,
  estimateInlineImageToolVerticalAllowances,
  planToolViewportPan,
  resolveAbsoluteNodeBounds,
} from './planToolViewportPan.ts';
import { panViewportForTool } from './runToolViewportPan.ts';

const here = dirname(fileURLToPath(import.meta.url));
const themeCss = readFileSync(join(here, '../../theme/workbench-theme.css'), 'utf8');

test('planToolViewportPan: already-visible stack is a no-op', () => {
  const plan = planToolViewportPan({
    nodeBounds: { x: 300, y: 180, width: 320, height: 220 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1280,
    containerHeight: 720,
    topAllowancePx: 60,
    bottomAllowancePx: 100,
    panelWidthPx: 480,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
  });
  assert.deepEqual(plan, { pan: false });
});

test('planToolViewportPan: overflowing bottom panel performs minimal upward pan', () => {
  const plan = planToolViewportPan({
    nodeBounds: { x: 400, y: 200, width: 350, height: 350 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1280,
    containerHeight: 720,
    topAllowancePx: 84,
    bottomAllowancePx: 220,
    panelWidthPx: 480,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
  });
  assert.equal(plan.pan, true);
  assert.equal(plan.duration, DEFAULT_TOOL_PAN_DURATION);
  // Zooming out anchors the node's on-screen center X (400 + 175 = 575) so it does not jump sideways.
  const expectedZoom = (620 - 84 - 220) / 350;
  assert.ok(Math.abs(plan.viewport.zoom - expectedZoom) < 0.001);
  const screenCenterX = 575 * plan.viewport.zoom + plan.viewport.x;
  assert.ok(Math.abs(screenCenterX - 575) < 1);
  const topScreen = 200 * plan.viewport.zoom + plan.viewport.y - 84;
  const bottomScreen = 550 * plan.viewport.zoom + plan.viewport.y + 220;
  assert.ok(Math.abs(topScreen - DEFAULT_SAFE_TOP_PX) < 1);
  assert.ok(Math.abs(bottomScreen - (720 - DEFAULT_SAFE_BOTTOM_INLINE_PX)) < 1);
});

test('planToolViewportPan: small bottom overflow preserves zoom and shifts minimally upward', () => {
  const plan = planToolViewportPan({
    nodeBounds: { x: 400, y: 300, width: 350, height: 250 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1280,
    containerHeight: 720,
    topAllowancePx: 60,
    bottomAllowancePx: 190,
    panelWidthPx: 420,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_DOCK_PX,
  });
  assert.equal(plan.pan, true);
  assert.equal(plan.viewport.zoom, 1);
  assert.equal(plan.viewport.x, 0);
  // bottom edge 550 + 190 = 740 vs safeBottomEdge 720 - 92 = 628 -> dy = -112
  assert.equal(plan.viewport.y, -112);
});

test('planToolViewportPan: narrow 390px viewport centers 366px panel horizontally', () => {
  const plan = planToolViewportPan({
    nodeBounds: { x: 200, y: 200, width: 350, height: 300 },
    viewport: { x: -100, y: 0, zoom: 1 },
    containerWidth: 390,
    containerHeight: 844,
    topAllowancePx: 84,
    bottomAllowancePx: 220,
    panelWidthPx: 366,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
  });
  assert.equal(plan.pan, true);
  // node center in flow coords = 375; at targetZoom, screen center must be 195
  const screenCenter = 375 * plan.viewport.zoom + plan.viewport.x;
  assert.ok(Math.abs(screenCenter - 195) < 1);
});

test('planToolViewportPan: tall stack clamps zoom at 0.65 and pins top edge to safeTopPx', () => {
  const plan = planToolViewportPan({
    nodeBounds: { x: 200, y: 120, width: 350, height: 600 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1280,
    containerHeight: 640,
    topAllowancePx: 84,
    bottomAllowancePx: 300,
    panelWidthPx: 528,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
  });
  assert.equal(plan.pan, true);
  assert.equal(plan.viewport.zoom, DEFAULT_MIN_FIT_ZOOM);
  const topScreen = 120 * plan.viewport.zoom + plan.viewport.y - 84;
  assert.ok(Math.abs(topScreen - DEFAULT_SAFE_TOP_PX) < 1);
});

test('planToolViewportPan: never zooms in when user is already below minFitZoom', () => {
  const plan = planToolViewportPan({
    nodeBounds: { x: 200, y: 120, width: 350, height: 600 },
    viewport: { x: 0, y: 0, zoom: 0.5 },
    containerWidth: 1280,
    containerHeight: 640,
    topAllowancePx: 84,
    bottomAllowancePx: 300,
    panelWidthPx: 528,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
  });
  assert.equal(plan.pan, true);
  assert.equal(plan.viewport.zoom, 0.5);
});

test('planToolViewportPan: downstream card yields to bottom dock (safeBottomPx=92)', () => {
  // Card bottom 550 + ConfigPanel 100 = 650; inline safeBottom (24) fits 696, dock safeBottom (92) requires pan to 628.
  const inlinePlan = planToolViewportPan({
    nodeBounds: { x: 400, y: 250, width: 350, height: 300 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1280,
    containerHeight: 720,
    topAllowancePx: 48,
    bottomAllowancePx: 100,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
  });
  assert.deepEqual(inlinePlan, { pan: false });

  const dockPlan = planToolViewportPan({
    nodeBounds: { x: 400, y: 250, width: 350, height: 300 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1280,
    containerHeight: 720,
    topAllowancePx: 48,
    bottomAllowancePx: 100,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_DOCK_PX,
  });
  assert.equal(dockPlan.pan, true);
  assert.equal(dockPlan.viewport.y, -22);
});

test('planToolViewportPan: invalid inputs return pan false', () => {
  assert.deepEqual(
    planToolViewportPan({
      nodeBounds: { x: 0, y: 0, width: 0, height: 100 },
      viewport: { x: 0, y: 0, zoom: 1 },
      containerWidth: 1280,
      containerHeight: 720,
    }),
    { pan: false },
  );
  assert.deepEqual(
    planToolViewportPan({
      nodeBounds: { x: 0, y: 0, width: 100, height: 100 },
      viewport: { x: 0, y: 0, zoom: 0 },
      containerWidth: 1280,
      containerHeight: 720,
    }),
    { pan: false },
  );
  assert.deepEqual(
    planToolViewportPan({
      nodeBounds: { x: 0, y: 0, width: 100, height: 100 },
      viewport: { x: 0, y: 0, zoom: 1 },
      containerWidth: 0,
      containerHeight: 720,
    }),
    { pan: false },
  );
});

test('resolveAbsoluteNodeBounds: accumulates parentId chain and guards cycles', () => {
  const nodes = [
    { id: 'grp-outer', position: { x: 100, y: 50 } },
    { id: 'grp-inner', parentId: 'grp-outer', position: { x: 20, y: 30 } },
    {
      id: 'leaf',
      parentId: 'grp-inner',
      position: { x: 10, y: 15 },
      data: { nodeWidth: 420, nodeHeight: 210 },
    },
    { id: 'cyc-a', parentId: 'cyc-b', position: { x: 5, y: 10 } },
    { id: 'cyc-b', parentId: 'cyc-a', position: { x: 15, y: 20 }, measured: { width: 300, height: 200 } },
  ];

  assert.deepEqual(resolveAbsoluteNodeBounds(nodes, 'leaf'), {
    x: 130,
    y: 95,
    width: 420,
    height: 210,
  });

  // Cycle stops once revisited without infinite loop
  assert.deepEqual(resolveAbsoluteNodeBounds(nodes, 'cyc-b'), {
    x: 20,
    y: 30,
    width: 300,
    height: 200,
  });

  assert.equal(resolveAbsoluteNodeBounds(nodes, 'missing'), null);
});

test('estimateInlineImageToolVerticalAllowances covers inline vs non-inline modes', () => {
  const inlineModes = [
    'crop',
    'annotate',
    'grid_split',
    'remove_watermark',
    'element_edit',
    'erase',
    'inpaint',
    'outpaint',
    'multi_angle',
    'relight',
    'emotion',
    'layer_separation',
  ];
  for (const mode of inlineModes) {
    const a = estimateInlineImageToolVerticalAllowances(mode);
    assert.ok(a.topPx > 0 && a.bottomPx > 0, `expected positive allowances for ${mode}`);
  }
  assert.deepEqual(estimateInlineImageToolVerticalAllowances('idle'), { topPx: 0, bottomPx: 0 });
  assert.deepEqual(estimateInlineImageToolVerticalAllowances('customize'), { topPx: 0, bottomPx: 0 });
  assert.deepEqual(estimateInlineImageToolVerticalAllowances('lightbox'), { topPx: 0, bottomPx: 0 });
});

test('panViewportForTool respects measured inline panel bounds and prefers-reduced-motion', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const rect = (left, top, width, height) => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  });

  const bottomPanel = {
    getBoundingClientRect: () => rect(340, 560, 480, 220),
  };
  const topBar = {
    getBoundingClientRect: () => rect(460, 140, 240, 44),
  };
  const editorEl = {
    getBoundingClientRect: () => rect(0, 0, 1280, 720),
  };
  const nodeEl = {
    getBoundingClientRect: () => rect(405, 200, 350, 350),
    closest: (sel) => (sel === '.wf-canvas-editor' ? editorEl : null),
    querySelector: (sel) => {
      if (sel === '[data-image-inline-top-bar]') return topBar;
      if (sel === '[data-image-inline-bottom-panel]') return bottomPanel;
      return null;
    },
  };

  globalThis.document = {
    querySelector: (sel) => {
      if (sel.includes('[data-id="n1"]')) return nodeEl;
      if (sel === '.wf-canvas-editor') return editorEl;
      return null;
    },
  };
  globalThis.window = {
    matchMedia: (q) => ({ matches: q.includes('prefers-reduced-motion') }),
  };

  try {
    const calls = [];
    const didPan = panViewportForTool({
      target: { nodeId: 'n1', carrier: 'inline', imageMode: 'layer_separation' },
      nodes: [{ id: 'n1', position: { x: 405, y: 200 }, data: { nodeWidth: 350, nodeHeight: 350 } }],
      getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
      setViewport: (vp, opts) => calls.push({ vp, opts }),
    });
    assert.equal(didPan, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.duration, 0);
    assert.ok(calls[0].vp.y < 0);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('workbench-theme.css yields .wf-canvas-toolbar below active inline tools without affecting comfy fullscreen', () => {
  const baseBlock = themeCss.match(/\.wf-canvas-toolbar\s*\{[^}]+\}/);
  assert.ok(baseBlock, 'missing base .wf-canvas-toolbar block');
  assert.match(baseBlock[0], /z-index:\s*20\s*;/);
  assert.match(baseBlock[0], /pointer-events:\s*auto\s*;/);

  for (const attr of [
    'data-image-inline-top-bar',
    'data-image-inline-bottom-panel',
    'data-image-inline-overlay',
    'data-video-inline-bar',
    'data-video-inline-overlay',
  ]) {
    assert.ok(themeCss.includes(`[${attr}]`), `missing :has() trigger for ${attr}`);
  }

  assert.match(
    themeCss,
    /\.wf-canvas-root:not\(\.wf-canvas-root--comfy-fullscreen\)[\s\S]*?\.react-flow\s*\{[^}]*z-index:\s*15\s*!important\s*;/,
  );
  assert.match(
    themeCss,
    /\.wf-canvas-root:not\(\.wf-canvas-root--comfy-fullscreen\)[\s\S]*?\.wf-canvas-toolbar\s*\{[^}]*z-index:\s*5\s*;[^}]*opacity:\s*0\s*;[^}]*pointer-events:\s*none\s*;[^}]*visibility:\s*hidden\s*;/,
  );

  const reducedMotionBlocks = [...themeCss.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g)].map((m) => m[0]);
  assert.ok(reducedMotionBlocks.length > 0, 'missing prefers-reduced-motion block');
  assert.ok(
    reducedMotionBlocks.some((block) => /\.wf-canvas-toolbar,/.test(block) && /transition:\s*none;/.test(block)),
    'expected prefers-reduced-motion block to disable transitions on .wf-canvas-toolbar',
  );
});
