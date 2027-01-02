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
  DEFAULT_HEADER_CLEARANCE_PX,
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

test('planToolViewportPan: overflowing tall inline stack zooms out slightly while anchoring screen center X', () => {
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
  const topAndBottomModes = [
    'emotion',
    'element_edit',
    'erase',
    'inpaint',
    'outpaint',
    'layer_separation',
  ];
  for (const mode of topAndBottomModes) {
    const a = estimateInlineImageToolVerticalAllowances(mode);
    assert.equal(a.topPx, 84, `expected 84px top allowance for ${mode}`);
    assert.ok(a.bottomPx > 0, `expected positive bottom allowance for ${mode}`);
  }
  for (const mode of ['multi_angle', 'relight', 'grid_split']) {
    const a = estimateInlineImageToolVerticalAllowances(mode);
    assert.equal(a.topPx, DEFAULT_HEADER_CLEARANCE_PX, `expected header clearance only for ${mode}`);
    assert.ok(a.bottomPx > 0, `expected positive bottom allowance for ${mode}`);
  }
  for (const mode of ['crop', 'annotate', 'remove_watermark']) {
    const a = estimateInlineImageToolVerticalAllowances(mode);
    assert.equal(a.topPx, 84, `expected 84px top allowance for ${mode}`);
    assert.equal(a.bottomPx, 0, `expected zero bottom fallback for top-only ${mode}`);
  }
  assert.deepEqual(estimateInlineImageToolVerticalAllowances('idle'), { topPx: 0, bottomPx: 0 });
  assert.deepEqual(estimateInlineImageToolVerticalAllowances('customize'), { topPx: 0, bottomPx: 0 });
  assert.deepEqual(estimateInlineImageToolVerticalAllowances('lightbox'), { topPx: 0, bottomPx: 0 });
});

function withMockDom(mock, fn) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = mock.document;
  globalThis.window = mock.window;
  try {
    fn();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
}

const makeRect = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

test('panViewportForTool respects measured inline panel bounds, exact math, and prefers-reduced-motion', () => {
  const bottomPanel = { getBoundingClientRect: () => makeRect(340, 560, 480, 220) };
  const topBar = { getBoundingClientRect: () => makeRect(460, 140, 240, 44) };
  const editorEl = { getBoundingClientRect: () => makeRect(0, 0, 1280, 720) };
  const nodeEl = {
    getBoundingClientRect: () => makeRect(405, 200, 350, 350),
    closest: (sel) => (sel === '.wf-canvas-editor' ? editorEl : null),
    querySelector: (sel) => {
      if (sel === '[data-image-inline-top-bar]') return topBar;
      if (sel === '[data-image-inline-bottom-panel]') return bottomPanel;
      return null;
    },
  };

  withMockDom(
    {
      document: {
        querySelector: (sel) => {
          if (sel.includes('[data-id="n1"]')) return nodeEl;
          if (sel === '.wf-canvas-editor') return editorEl;
          return null;
        },
      },
      window: { matchMedia: (q) => ({ matches: q.includes('prefers-reduced-motion') }) },
    },
    () => {
      const calls = [];
      const didPan = panViewportForTool({
        target: { nodeId: 'n1', carrier: 'inline', imageMode: 'layer_separation' },
        nodes: [{ id: 'n1', position: { x: 405, y: 200 }, data: { nodeWidth: 350, nodeHeight: 350 } }],
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: (vp, opts) => calls.push({ vp, opts }),
      });
      // measuredTop = 200 - 140 = 60, measuredBottom = 780 - 550 = 230, availH = 620 -> zoom = 330/350
      const expectedZoom = 330 / 350;
      const expectedY = DEFAULT_SAFE_TOP_PX + 60 - 200 * expectedZoom;
      assert.equal(didPan, true);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].opts.duration, 0);
      assert.ok(Math.abs(calls[0].vp.zoom - expectedZoom) < 0.0001);
      assert.ok(Math.abs(calls[0].vp.y - expectedY) < 0.001);
    },
  );
});

test('panViewportForTool gates absent top-bar in emotion step 2 to 32px header clearance and top-only crop to 0 bottom', () => {
  const editorEl = { getBoundingClientRect: () => makeRect(0, 0, 1280, 720) };
  const emotionPanel = { getBoundingClientRect: () => makeRect(300, 562, 528, 300) };
  const emotionNodeEl = {
    getBoundingClientRect: () => makeRect(400, 150, 350, 400),
    closest: () => editorEl,
    querySelector: (sel) => (sel === '[data-image-inline-bottom-panel]' ? emotionPanel : null),
  };

  withMockDom(
    {
      document: {
        querySelector: (sel) => (sel.includes('[data-id="n-emo"]') ? emotionNodeEl : editorEl),
      },
      window: { matchMedia: () => ({ matches: false }) },
    },
    () => {
      const calls = [];
      const didPan = panViewportForTool({
        target: { nodeId: 'n-emo', carrier: 'inline', imageMode: 'emotion' },
        nodes: [{ id: 'n-emo', position: { x: 400, y: 150 }, data: { nodeWidth: 350, nodeHeight: 400 } }],
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: (vp, opts) => calls.push({ vp, opts }),
      });
      // No top bar -> topAllowance = 32, bottomAllowance = 862 - 550 = 312, zoom = (620 - 32 - 312) / 400 = 0.69
      assert.equal(didPan, true);
      assert.ok(Math.abs(calls[0].vp.zoom - 0.69) < 0.0001);
      const bottomScreen = 550 * calls[0].vp.zoom + calls[0].vp.y + 312;
      assert.ok(Math.abs(bottomScreen - (720 - DEFAULT_SAFE_BOTTOM_INLINE_PX)) < 1);
    },
  );

  const cropTopBar = { getBoundingClientRect: () => makeRect(455, 76, 240, 44) };
  const cropNodeEl = {
    getBoundingClientRect: () => makeRect(400, 120, 350, 520),
    closest: () => editorEl,
    querySelector: (sel) => (sel === '[data-image-inline-top-bar]' ? cropTopBar : null),
  };
  withMockDom(
    {
      document: {
        querySelector: (sel) => (sel.includes('[data-id="n-crop"]') ? cropNodeEl : editorEl),
      },
      window: { matchMedia: () => ({ matches: false }) },
    },
    () => {
      const didPan = panViewportForTool({
        target: { nodeId: 'n-crop', carrier: 'inline', imageMode: 'crop' },
        nodes: [{ id: 'n-crop', position: { x: 400, y: 120 }, data: { nodeWidth: 350, nodeHeight: 520 } }],
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: () => { throw new Error('should not pan when top-only crop fits'); },
      });
      assert.equal(didPan, false);
    },
  );
});

test('panViewportForTool handles containerRect offset, zoom != 1, normal-flow video bar, downstream panel, and missing nodeEl', () => {
  // 1. Non-zero containerRect + zoom = 0.8
  const offsetEditor = { getBoundingClientRect: () => makeRect(120, 60, 1000, 600) };
  const offsetBottomPanel = { getBoundingClientRect: () => makeRect(320, 492, 480, 200) };
  const offsetNodeEl = {
    getBoundingClientRect: () => makeRect(290, 240, 280, 240),
    closest: () => offsetEditor,
    querySelector: (sel) => (sel === '[data-image-inline-bottom-panel]' ? offsetBottomPanel : null),
  };
  withMockDom(
    {
      document: {
        querySelector: (sel) => (sel.includes('[data-id="n-zoom"]') ? offsetNodeEl : offsetEditor),
      },
      window: { matchMedia: () => ({ matches: false }) },
    },
    () => {
      const calls = [];
      const didPan = panViewportForTool({
        target: { nodeId: 'n-zoom', carrier: 'inline', imageMode: 'relight' },
        nodes: [{ id: 'n-zoom', position: { x: 200, y: 200 }, data: { nodeWidth: 350, nodeHeight: 300 } }],
        getViewport: () => ({ x: 10, y: 20, zoom: 0.8 }),
        setViewport: (vp, opts) => calls.push({ vp, opts }),
      });
      assert.equal(didPan, true);
      assert.equal(calls[0].vp.zoom, 0.8);
      assert.equal(calls[0].vp.y, -36);
    },
  );

  // 2. Normal-flow video inline bar produces identical pan with or without updated measured.height
  const plainEditor = { getBoundingClientRect: () => makeRect(0, 0, 1280, 720) };
  const videoBar = { getBoundingClientRect: () => makeRect(400, 638, 350, 88) };
  const videoNodeEl = {
    getBoundingClientRect: () => makeRect(400, 430, 350, 296),
    closest: () => plainEditor,
    querySelector: (sel) => (sel === '[data-video-inline-bar]' ? videoBar : null),
  };
  const results = [];
  for (const node of [
    { id: 'n-vid', position: { x: 400, y: 430 }, data: { nodeWidth: 350, nodeHeight: 200 } },
    { id: 'n-vid', position: { x: 400, y: 430 }, measured: { width: 350, height: 296 }, data: { nodeWidth: 350, nodeHeight: 200 } },
  ]) {
    withMockDom(
      {
        document: { querySelector: (sel) => (sel.includes('[data-id="n-vid"]') ? videoNodeEl : plainEditor) },
        window: { matchMedia: () => ({ matches: false }) },
      },
      () => {
        panViewportForTool({
          target: { nodeId: 'n-vid', carrier: 'inline' },
          nodes: [node],
          getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
          setViewport: (vp) => results.push(vp.y),
        });
      },
    );
  }
  assert.deepEqual(results, [-30, -30]);

  // 3. Downstream ConfigPanelShell yields the global dock (safeBottomPx = 24); missing nodeEl falls back cleanly
  const configPanel = { getBoundingClientRect: () => makeRect(365, 562, 420, 140) };
  const downstreamNodeEl = {
    getBoundingClientRect: () => makeRect(400, 250, 350, 300),
    closest: () => plainEditor,
    querySelector: (sel) => (sel === '.wf-panel-shell' ? configPanel : null),
  };
  withMockDom(
    {
      document: { querySelector: (sel) => (sel.includes('[data-id="n-down"]') ? downstreamNodeEl : plainEditor) },
      window: { matchMedia: () => ({ matches: false }) },
    },
    () => {
      const calls = [];
      panViewportForTool({
        target: { nodeId: 'n-down', carrier: 'downstream', panelWidthPx: 420 },
        nodes: [{ id: 'n-down', position: { x: 400, y: 250 }, data: { nodeWidth: 350, nodeHeight: 300 } }],
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: (vp) => calls.push(vp),
      });
      // bottom = 702 vs safeBottomEdge = 720 - 24 = 696 -> dy = -6
      assert.equal(calls[0].y, -6);
    },
  );

  withMockDom(
    {
      document: { querySelector: (sel) => (sel === '.wf-canvas-editor' ? plainEditor : null) },
      window: { matchMedia: () => ({ matches: false }) },
    },
    () => {
      const calls = [];
      const didPan = panViewportForTool({
        target: { nodeId: 'n-offscreen', carrier: 'downstream', panelWidthPx: 600 },
        nodes: [{ id: 'n-offscreen', position: { x: 400, y: 250 }, data: { nodeWidth: 350, nodeHeight: 300 } }],
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: (vp) => calls.push(vp),
      });
      // Fallback bottomAllowance = 180 -> bottom = 550 + 180 = 730 vs 696 -> dy = -34
      assert.equal(didPan, true);
      assert.equal(calls[0].y, -34);
    },
  );
});

test('planToolViewportPan: preferBottomVisible keeps tall portrait node ConfigPanel footer inside viewport', () => {
  // Portrait card (600px) + tall ConfigPanel (529px) on 860px canvas at zoom 1 -> clamps to 0.65 (boxH = 967 > availH = 760)
  const planBottom = planToolViewportPan({
    nodeBounds: { x: 300, y: 120, width: 350, height: 600 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1440,
    containerHeight: 860,
    topAllowancePx: 48,
    bottomAllowancePx: 529,
    panelWidthPx: 600,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
    preferBottomVisible: true,
  });
  assert.equal(planBottom.pan, true);
  assert.equal(planBottom.viewport.zoom, DEFAULT_MIN_FIT_ZOOM);
  const bottomEdge = (120 + 600) * planBottom.viewport.zoom + planBottom.viewport.y + 529;
  assert.ok(Math.abs(bottomEdge - (860 - DEFAULT_SAFE_BOTTOM_INLINE_PX)) < 1);

  // Default inline mode (preferBottomVisible: false) stays top-pinned at safeTopPx
  const planTop = planToolViewportPan({
    nodeBounds: { x: 300, y: 120, width: 350, height: 600 },
    viewport: { x: 0, y: 0, zoom: 1 },
    containerWidth: 1440,
    containerHeight: 860,
    topAllowancePx: 48,
    bottomAllowancePx: 529,
    panelWidthPx: 600,
    safeBottomPx: DEFAULT_SAFE_BOTTOM_INLINE_PX,
  });
  assert.equal(planTop.pan, true);
  const topEdge = 120 * planTop.viewport.zoom + planTop.viewport.y - 48;
  assert.ok(Math.abs(topEdge - DEFAULT_SAFE_TOP_PX) < 1);
});

test('panViewportForTool derives draft node height from DOM rect when measured/nodeHeight are absent', () => {
  const plainEditor = { getBoundingClientRect: () => makeRect(0, 0, 1440, 860) };
  // Actual rendered draft card is 180px tall (not fallback 350px) at zoom 1, with 500px panel directly below it
  const draftPanel = { getBoundingClientRect: () => makeRect(300, 692, 600, 500) };
  const draftNodeEl = {
    getBoundingClientRect: () => makeRect(425, 500, 350, 180),
    closest: () => plainEditor,
    querySelector: (sel) => (sel === '.wf-panel-shell' ? draftPanel : null),
  };
  withMockDom(
    {
      document: { querySelector: (sel) => (sel.includes('[data-id="n-draft"]') ? draftNodeEl : plainEditor) },
      window: { matchMedia: () => ({ matches: false }) },
    },
    () => {
      const calls = [];
      const didPan = panViewportForTool({
        target: { nodeId: 'n-draft', carrier: 'downstream', panelWidthPx: 600 },
        nodes: [{ id: 'n-draft', position: { x: 425, y: 500 }, data: {} }],
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: (vp) => calls.push(vp),
      });
      assert.equal(didPan, true);
      // node bottom 680 + measured allowance (1192 - 680 = 512) -> boxBottom = 1192 vs safeBottomEdge = 836 -> dy = -356
      assert.equal(calls[0].y, -356);
    },
  );
});

test('panViewportForTool keeps fallback dimensions when nodeRect has a zero axis or non-finite zoom', () => {
  const plainEditor = { getBoundingClientRect: () => makeRect(0, 0, 1440, 860) };
  // Zero width on nodeRect must not overwrite the 350 fallback width; height 180 is valid.
  const draftNodeEl = {
    getBoundingClientRect: () => makeRect(425, 500, 0, 180),
    closest: () => plainEditor,
    querySelector: () => null,
  };
  withMockDom(
    {
      document: { querySelector: (sel) => (sel.includes('[data-id="n-zero-w"]') ? draftNodeEl : plainEditor) },
      window: { matchMedia: () => ({ matches: false }) },
    },
    () => {
      const calls = [];
      const didPan = panViewportForTool({
        target: { nodeId: 'n-zero-w', carrier: 'downstream', panelWidthPx: 600 },
        nodes: [{ id: 'n-zero-w', position: { x: 425, y: 500 }, data: {} }],
        getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
        setViewport: (vp) => calls.push(vp),
      });
      assert.equal(didPan, true);
      // node bottom 680 + fallback bottomAllowance 180 = 860 vs safeBottomEdge 836 -> dy = -24
      assert.equal(calls[0].y, -24);
    },
  );
});

test('workbench-theme.css yields .wf-canvas-toolbar below active inline tools and .wf-panel-shell while keeping dock menus visible', () => {
  const baseBlock = themeCss.match(/\.wf-canvas-toolbar\s*\{[^}]+\}/);
  assert.ok(baseBlock, 'missing base .wf-canvas-toolbar block');
  assert.match(baseBlock[0], /z-index:\s*20\s*;/);
  assert.match(baseBlock[0], /pointer-events:\s*auto\s*;/);

  const expectedGuard = ':not(:has(.wf-canvas-toolbar .wf-node-menu--dock, .wf-canvas-toolbar__mode-menu, .wf-canvas-toolbar .wf-template-panel))';
  const expectedInlineAttrs = [
    'data-image-inline-top-bar',
    'data-image-inline-bottom-panel',
    'data-image-inline-overlay',
    'data-video-inline-bar',
    'data-video-inline-overlay',
  ];

  // Extract individual rules so selector assertions cannot span across rule boundaries.
  const yieldRules = themeCss.split('}').filter((chunk) => chunk.includes('.wf-canvas-root--comfy-fullscreen'));
  const reactFlowRule = yieldRules.find((rule) => /\.react-flow\s*\{[^}]*z-index:\s*15\s*!important\s*;/.test(rule));
  const toolbarRule = yieldRules.find((rule) => /\.wf-canvas-toolbar\s*\{[^}]*z-index:\s*5\s*;[^}]*opacity:\s*0\s*;[^}]*pointer-events:\s*none\s*;[^}]*visibility:\s*hidden\s*;/.test(rule));
  assert.ok(reactFlowRule, 'missing yielded .react-flow z-index: 15 rule');
  assert.ok(toolbarRule, 'missing yielded .wf-canvas-toolbar hidden rule');

  for (const [label, rule] of [['.react-flow', reactFlowRule], ['.wf-canvas-toolbar', toolbarRule]]) {
    const selector = rule.split('{')[0];
    for (const attr of expectedInlineAttrs) {
      assert.ok(selector.includes(`[${attr}]`), `${label} missing :has() trigger for ${attr}`);
    }
    assert.ok(selector.includes('.wf-panel-shell'), `${label} missing :has() trigger for .wf-panel-shell`);
    assert.ok(selector.includes(expectedGuard), `${label} missing dock menu + template panel open guard`);
  }

  const reducedMotionBlocks = [...themeCss.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g)].map((m) => m[0]);
  assert.ok(reducedMotionBlocks.length > 0, 'missing prefers-reduced-motion block');
  assert.ok(
    reducedMotionBlocks.some(
      (block) =>
        /\.wf-canvas-toolbar,/.test(block)
        && /\.wf-canvas-root:not\(\.wf-canvas-root--comfy-fullscreen\)/.test(block)
        && /\.wf-panel-shell/.test(block)
        && block.includes(expectedGuard)
        && /transition:\s*none;/.test(block),
    ),
    'expected prefers-reduced-motion block to disable transitions on base and yielded .wf-canvas-toolbar including .wf-panel-shell and dock guards',
  );
});

test('MaterialNode wires centralized showConfigPanel auto-pan and rAF-deferred ResizeObserver', () => {
  const materialNodeSrc = readFileSync(join(here, '../components/MaterialNode/index.tsx'), 'utf8');
  assert.match(materialNodeSrc, /const showConfigPanel = Boolean\(panelVisible && !isSrtSubtitle && !hasImageInlineSlots\);/);
  assert.match(materialNodeSrc, /revealedPanelNodeIdRef\.current !== id/);
  assert.match(materialNodeSrc, /carrier:\s*'downstream',\s*panelWidthPx:\s*configPanelWidthRef\.current/);
  assert.match(materialNodeSrc, /findCanvasNodeElement\(id\)\?\.querySelector<HTMLElement>\('\.wf-panel-shell'\)/);
  assert.match(materialNodeSrc, /if \(nextHeight < lastHeight \|\| primaryPointerDown \|\| draggingRef\.current\) \{\s*lastHeight = nextHeight;\s*return;\s*\}/);
  assert.match(materialNodeSrc, /if \(nextHeight > lastHeight \+ 24\)[\s\S]*?resizeRaf = requestAnimationFrame\(/);
  assert.match(materialNodeSrc, /\}, \[showConfigPanel, dragging, id, handleRevealNodeForTool\]\);/);
});
