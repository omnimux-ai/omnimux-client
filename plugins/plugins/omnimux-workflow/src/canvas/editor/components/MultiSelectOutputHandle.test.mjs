import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const requireHub = createRequire(join(here, '../../../../../package.json'));
const { JSDOM } = requireHub('jsdom');

const bundle = await build({
  stdin: {
    contents: `
      export { MultiSelectOutputHandle } from './MultiSelectOutputHandle.tsx';
      export { setLocale } from '../../i18n';
      export { canvasDismissCoordinator } from '../utils/canvasDismissLayer.ts';
      export { createElement, act } from 'react';
      export { createRoot } from 'react-dom/client';
    `,
    resolveDir: here,
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'handleTestApi',
  platform: 'browser',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"development"' },
});

const componentsCss = readFileSync(join(here, '../../theme/components.css'), 'utf8');

function setupDom() {
  const dom = new JSDOM(
    '<!doctype html><html><head></head><body><div class="wf-canvas-editor" id="stage"></div></body></html>',
    { url: 'http://127.0.0.1/', runScripts: 'outside-only', pretendToBeVisual: true },
  );
  const win = dom.window;
  win.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(win, 'innerWidth', { value: 1440, configurable: true });
  Object.defineProperty(win, 'innerHeight', { value: 900, configurable: true });

  win.eval(bundle.outputFiles[0].text);
  const api = win.handleTestApi;
  api.setLocale('zh');

  const stage = win.document.getElementById('stage');
  stage.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 1440,
    bottom: 900,
    width: 1440,
    height: 900,
  });

  const root = api.createRoot(stage);

  function mockHandleRect() {
    const btn = win.document.querySelector('[data-testid="wf-multi-select-output-handle"]');
    if (btn) {
      btn.getBoundingClientRect = () => ({
        left: 416,
        top: 200,
        right: 444,
        bottom: 228,
        width: 28,
        height: 28,
      });
    }
    return btn;
  }

  function pointerEvent(target, type, init = {}) {
    const evt = new win.MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 430,
      clientY: 214,
      ...init,
    });
    if (init.pointerId !== undefined) {
      Object.defineProperty(evt, 'pointerId', { value: init.pointerId });
    }
    target.dispatchEvent(evt);
    return evt;
  }

  return {
    dom,
    win,
    api,
    stage,
    root,
    mockHandleRect,
    pointerEvent,
    cleanup: () => {
      api.act(() => {
        root.unmount();
      });
      api.canvasDismissCoordinator.destroy();
      win.close();
    },
  };
}

function makeFixtureNodes() {
  const imgNode = {
    id: 'img-1',
    type: 'material',
    selected: true,
    position: { x: 50, y: 40 },
    measured: { width: 350, height: 200 },
    data: { materialType: 'image', nodeKind: 'generate', mediaUrl: 'https://example.com/a.png' },
  };
  const vidNode = {
    id: 'vid-2',
    type: 'material',
    selected: true,
    position: { x: 50, y: 280 },
    measured: { width: 350, height: 200 },
    data: { materialType: 'video', nodeKind: 'generate', mediaUrl: 'https://example.com/b.mp4' },
  };
  const clipTarget = {
    id: 'clip-target',
    type: 'video_composition',
    selected: false,
    position: { x: 700, y: 120 },
    measured: { width: 350, height: 440 },
    data: {},
  };
  const cycleTarget = {
    id: 'cycle-target',
    type: 'material',
    selected: false,
    position: { x: 700, y: 600 },
    measured: { width: 350, height: 220 },
    data: { materialType: 'video', nodeKind: 'generate' },
  };
  return {
    imgNode,
    vidNode,
    clipTarget,
    cycleTarget,
    selectedNodes: [imgNode, vidNode],
    allNodes: [imgNode, vidNode, clipTarget, cycleTarget],
    edges: [
      { id: 'c1', source: 'cycle-target', target: 'img-1' },
      { id: 'c2', source: 'cycle-target', target: 'vid-2' },
    ],
  };
}

test('MultiSelectOutputHandle click with jitter < 4px reliably opens count-titled menu without double-toggle', async () => {
  const env = setupDom();
  const nodes = makeFixtureNodes();
  const selections = [];

  try {
    env.api.act(() => {
      env.root.render(
        env.api.createElement(env.api.MultiSelectOutputHandle, {
          visible: true,
          selectedNodes: nodes.selectedNodes,
          allNodes: nodes.allNodes,
          allEdges: nodes.edges,
          position: { x: 416, y: 214 },
          viewport: { x: 0, y: 0, zoom: 1 },
          screenToFlowPosition: (p) => p,
          onSelectTarget: (kind, targetPosition) => selections.push({ kind, targetPosition }),
        }),
      );
    });

    const handleBtn = env.mockHandleRect();
    assert.ok(handleBtn, 'handle button should mount');

    // Press, slight 2px jitter (< 4px threshold), release off button onto canvas stage
    // (Chromium suppresses native click on button and instead fires click on backdrop .wf-canvas-editor).
    let stageClickLeaked = false;
    env.stage.addEventListener('click', () => {
      stageClickLeaked = true;
    });
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 1, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 1, clientX: 432, clientY: 215 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 1, clientX: 432, clientY: 215 });
      env.pointerEvent(env.stage, 'click', { clientX: 432, clientY: 215 });
    });
    assert.equal(stageClickLeaked, false, 'trailing backdrop click must be swallowed');

    const menu = env.win.document.querySelector('[data-testid="canvas-node-action-menu"]');
    assert.ok(menu, 'action menu must open on pointerup < 4px even when pointer drifts off button');
    assert.match(menu.textContent, /引用选中的 2 个节点/);

    // Audio item must be disabled because image + video mix is incompatible with audio
    const audioItem = menu.querySelector('[data-testid="menu-item-audio"]');
    assert.equal(audioItem?.disabled, true);

    // Wait next macrotask for click suppression reset, then second click toggles menu closed
    await new Promise((r) => setTimeout(r, 15));
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 10, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 10, clientX: 430, clientY: 214 });
    });
    assert.equal(env.win.document.querySelector('[data-testid="canvas-node-action-menu"]'), null);

    // Re-open via pointer click and pick compatible video option
    await new Promise((r) => setTimeout(r, 15));
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 11, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 11, clientX: 430, clientY: 214 });
    });
    const reopened = env.win.document.querySelector('[data-testid="canvas-node-action-menu"]');
    assert.ok(reopened);
    const videoItem = reopened.querySelector('[data-testid="menu-item-video"]');
    env.api.act(() => {
      videoItem.click();
    });
    assert.equal(selections.length, 1);
    assert.equal(selections[0].kind, 'video');
    assert.equal(selections[0].targetPosition, undefined);
    assert.equal(env.win.document.querySelector('[data-testid="canvas-node-action-menu"]'), null);
  } finally {
    env.cleanup();
  }
});

test('MultiSelectOutputHandle drag >= 4px renders converging Bezier preview, snaps to valid node, and drops to batch-connect', () => {
  const env = setupDom();
  const nodes = makeFixtureNodes();
  const hoverTransitions = [];
  const nodeDrops = [];

  try {
    env.api.act(() => {
      env.root.render(
        env.api.createElement(env.api.MultiSelectOutputHandle, {
          visible: true,
          selectedNodes: nodes.selectedNodes,
          allNodes: nodes.allNodes,
          allEdges: nodes.edges,
          position: { x: 416, y: 214 },
          viewport: { x: 0, y: 0, zoom: 1 },
          screenToFlowPosition: (p) => p,
          onSelectTarget: () => {},
          onHoverTargetChange: (t) => hoverTransitions.push(t),
          onDropOnNode: (hit) => nodeDrops.push(hit),
        }),
      );
    });

    const handleBtn = env.mockHandleRect();

    // Drag across blank space first
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 2, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 2, clientX: 540, clientY: 260 });
    });

    const svg = env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]');
    const endpoint = env.win.document.querySelector('[data-testid="wf-multi-connect-endpoint"]');
    assert.ok(svg, 'converging SVG preview should appear during drag >= 4px');
    assert.ok(endpoint, 'floating + endpoint badge should render during drag');
    const paths = [...svg.querySelectorAll('path')];
    assert.equal(paths.length, 2, 'one converging Bezier path per selected node');
    assert.equal(handleBtn.classList.contains('wf-multi-select-handle--dragging'), true);
    assert.equal(endpoint.style.left, '540px');
    assert.equal(endpoint.style.top, '260px');

    // Drag into clipTarget left handle snap zone (clipTarget left handle is at 700, 340)
    env.api.act(() => {
      env.pointerEvent(env.win, 'pointermove', { pointerId: 2, clientX: 675, clientY: 340 });
    });
    const lastValidHover = hoverTransitions[hoverTransitions.length - 1];
    assert.equal(lastValidHover?.nodeId, 'clip-target');
    assert.equal(lastValidHover?.compatibility, 'valid');
    assert.equal(endpoint.style.left, '700px');
    assert.equal(endpoint.style.top, '340px');
    assert.ok(endpoint.classList.contains('wf-multi-connect-endpoint--valid'));

    // Drag into cycleTarget (incompatible due to cycle back to both sources)
    env.api.act(() => {
      env.pointerEvent(env.win, 'pointermove', { pointerId: 2, clientX: 750, clientY: 660 });
    });
    const lastInvalidHover = hoverTransitions[hoverTransitions.length - 1];
    assert.equal(lastInvalidHover?.nodeId, 'cycle-target');
    assert.equal(lastInvalidHover?.compatibility, 'invalid');
    assert.ok(endpoint.classList.contains('wf-multi-connect-endpoint--invalid'));

    // Move back onto clipTarget and release
    env.api.act(() => {
      env.pointerEvent(env.win, 'pointermove', { pointerId: 2, clientX: 740, clientY: 340 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 2, clientX: 740, clientY: 340 });
    });

    assert.equal(nodeDrops.length, 1);
    assert.equal(nodeDrops[0].nodeId, 'clip-target');
    assert.equal(nodeDrops[0].compatibility, 'valid');
    assert.equal(nodeDrops[0].connectedCount, 2);
    assert.equal(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'), null);
    assert.equal(hoverTransitions[hoverTransitions.length - 1], null);
  } finally {
    env.cleanup();
  }
});

test('MultiSelectOutputHandle blank-canvas drop freezes preview + opens creation menu, Escape cancels, and selecting spawns at drop point', async () => {
  const env = setupDom();
  const nodes = makeFixtureNodes();
  const selections = [];
  const nodeDrops = [];

  try {
    env.api.act(() => {
      env.root.render(
        env.api.createElement(env.api.MultiSelectOutputHandle, {
          visible: true,
          selectedNodes: nodes.selectedNodes,
          allNodes: nodes.allNodes,
          allEdges: nodes.edges,
          position: { x: 416, y: 214 },
          viewport: { x: 0, y: 0, zoom: 1 },
          screenToFlowPosition: (p) => p,
          onSelectTarget: (kind, targetPosition) => selections.push({ kind, targetPosition }),
          onDropOnNode: (hit) => nodeDrops.push(hit),
        }),
      );
    });

    const handleBtn = env.mockHandleRect();

    // Drag over clipTarget first, then move away to blank canvas (550, 760) and release!
    // Also simulate Chromium's synchronous LCA trailing click on .wf-canvas-editor backdrop:
    let backdropClickReached = false;
    const onBackdropClick = () => {
      backdropClickReached = true;
    };
    env.stage.addEventListener('click', onBackdropClick);
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 3, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 3, clientX: 720, clientY: 340 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 3, clientX: 550, clientY: 760 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 3, clientX: 550, clientY: 760 });
      env.pointerEvent(env.stage, 'click', { clientX: 550, clientY: 760 });
    });
    env.stage.removeEventListener('click', onBackdropClick);
    assert.equal(backdropClickReached, false, 'trailing LCA backdrop click must be swallowed after blank drop');

    assert.equal(nodeDrops.length, 0, 'releasing over empty canvas after leaving a node must not hit stale target');
    assert.ok(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'), 'preview stays frozen on blank drop');
    assert.ok(env.win.document.querySelector('[data-testid="wf-multi-connect-endpoint"]'), 'endpoint stays pinned');
    const menu = env.win.document.querySelector('[data-testid="canvas-node-action-menu"]');
    assert.ok(menu, 'creation menu must open at blank drop location');

    // Press Escape dismisses menu AND clears frozen preview
    env.api.act(() => {
      env.win.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(env.win.document.querySelector('[data-testid="canvas-node-action-menu"]'), null);
    assert.equal(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'), null);

    // Mid-drag Escape cancels preview AND keeps physical pointerup/LCA click guarded against clearSelection
    let midEscBackdropLeaked = false;
    const onMidEscClick = () => {
      midEscBackdropLeaked = true;
    };
    env.stage.addEventListener('click', onMidEscClick);
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 30, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 30, clientX: 520, clientY: 240 });
    });
    assert.ok(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'));
    env.api.act(() => {
      env.win.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'), null);
    env.api.act(() => {
      env.pointerEvent(env.win, 'pointerup', { pointerId: 30, clientX: 520, clientY: 240 });
      env.pointerEvent(env.stage, 'click', { clientX: 520, clientY: 240 });
    });
    env.stage.removeEventListener('click', onMidEscClick);
    assert.equal(midEscBackdropLeaked, false, 'physical pointerup after mid-drag Escape must swallow trailing click');

    // Drag to blank canvas again and verify outside-pointer click dismisses menu + frozen preview
    await new Promise((r) => setTimeout(r, 15));
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 31, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 31, clientX: 540, clientY: 500 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 31, clientX: 540, clientY: 500 });
    });
    assert.ok(env.win.document.querySelector('[data-testid="canvas-node-action-menu"]'));
    assert.ok(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'));
    await new Promise((r) => setTimeout(r, 15));
    env.api.act(() => {
      env.pointerEvent(env.stage, 'pointerdown', { pointerId: 32, clientX: 100, clientY: 100 });
    });
    assert.equal(env.win.document.querySelector('[data-testid="canvas-node-action-menu"]'), null);
    assert.equal(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'), null);

    // Narrow 640px blank drop near right edge flips menu leftward (left < clientX - 278) without overlapping + badge
    Object.defineProperty(env.win, 'innerWidth', { value: 640, configurable: true });
    await new Promise((r) => setTimeout(r, 15));
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 33, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 33, clientX: 500, clientY: 320 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 33, clientX: 500, clientY: 320 });
    });
    const narrowMenu = env.win.document.querySelector('[data-testid="canvas-node-action-menu"]');
    assert.ok(narrowMenu);
    const narrowMenuLeft = parseFloat(narrowMenu.style.left);
    assert.ok(narrowMenuLeft + 292 <= 486, `menu (${narrowMenuLeft}..${narrowMenuLeft + 292}) should flip left of + at 500px`);
    env.api.act(() => {
      env.win.dispatchEvent(new env.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    Object.defineProperty(env.win, 'innerWidth', { value: 1440, configurable: true });

    // Drag to blank canvas again and choose video_composition
    await new Promise((r) => setTimeout(r, 15));
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 4, clientX: 430, clientY: 214 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 4, clientX: 520, clientY: 500 });
      env.pointerEvent(env.win, 'pointerup', { pointerId: 4, clientX: 520, clientY: 500 });
    });
    const clipItem = env.win.document.querySelector('[data-testid="menu-item-video_composition"]');
    assert.ok(clipItem);
    env.api.act(() => {
      clipItem.click();
    });

    assert.equal(selections.length, 1);
    assert.equal(selections[0].kind, 'video_composition');
    assert.equal(selections[0].targetPosition.x, 520);
    assert.ok(selections[0].targetPosition.y < 500, 'new node y should vertically center on drop y=500');
    assert.equal(env.win.document.querySelector('[data-testid="wf-multi-connect-preview"]'), null);
  } finally {
    env.cleanup();
  }
});

test('MultiSelectOutputHandle scales preview under non-identity viewport and forwards partial drops', () => {
  const env = setupDom();
  const imgNode = {
    id: 'img-1',
    type: 'material',
    selected: true,
    position: { x: 0, y: 0 },
    measured: { width: 300, height: 200 },
    data: { materialType: 'image', nodeKind: 'generate' },
  };
  const vidNode = {
    id: 'vid-2',
    type: 'material',
    selected: true,
    position: { x: 0, y: 300 },
    measured: { width: 300, height: 200 },
    data: { materialType: 'video', nodeKind: 'generate' },
  };
  const imgTarget = {
    id: 'img-target',
    type: 'material',
    selected: false,
    position: { x: 500, y: 100 },
    measured: { width: 300, height: 200 },
    data: { materialType: 'image', nodeKind: 'generate' },
  };
  const drops = [];
  const vp = { x: 100, y: 50, zoom: 1.5 };

  try {
    env.api.act(() => {
      env.root.render(
        env.api.createElement(env.api.MultiSelectOutputHandle, {
          visible: true,
          selectedNodes: [imgNode, vidNode],
          allNodes: [imgNode, vidNode, imgTarget],
          allEdges: [],
          position: { x: 566, y: 350 },
          viewport: vp,
          screenToFlowPosition: (p) => ({ x: (p.x - vp.x) / vp.zoom, y: (p.y - vp.y) / vp.zoom }),
          onSelectTarget: () => {},
          onDropOnNode: (hit) => drops.push(hit),
        }),
      );
    });

    const handleBtn = env.mockHandleRect();
    // Move onto imgTarget left handle flow (500, 200) -> screen (100 + 500*1.5, 50 + 200*1.5) = (850, 350)
    env.api.act(() => {
      env.pointerEvent(handleBtn, 'pointerdown', { pointerId: 40, clientX: 566, clientY: 350 });
      env.pointerEvent(env.win, 'pointermove', { pointerId: 40, clientX: 850, clientY: 350 });
    });

    const endpoint = env.win.document.querySelector('[data-testid="wf-multi-connect-endpoint"]');
    assert.equal(endpoint.style.left, '850px');
    assert.equal(endpoint.style.top, '350px');

    env.api.act(() => {
      env.pointerEvent(env.win, 'pointerup', { pointerId: 40, clientX: 850, clientY: 350 });
    });
    assert.equal(drops.length, 1);
    assert.equal(drops[0].nodeId, 'img-target');
    assert.equal(drops[0].compatibility, 'partial');
    assert.equal(drops[0].connectedCount, 1);
  } finally {
    env.cleanup();
  }
});

test('CSS contracts: .wf-action-menu z-index 9999, canvas clips endpoints, neutral tokens, single reject notice', () => {
  const actionMenuMatch = componentsCss.match(/\.wf-action-menu\s*\{[^}]*\}/);
  assert.ok(actionMenuMatch, '.wf-action-menu rule must exist');
  assert.match(actionMenuMatch[0], /z-index:\s*9999\s*;/);

  const canvasEditorMatch = componentsCss.match(/\.wf-canvas-editor\s*\{[^}]*\}/);
  assert.ok(canvasEditorMatch, '.wf-canvas-editor rule must exist');
  assert.match(canvasEditorMatch[0], /overflow:\s*hidden\s*;/);

  const canvasEditorSrc = readFileSync(join(here, '../CanvasEditor.tsx'), 'utf8');
  const dropFnStart = canvasEditorSrc.indexOf('const handleMultiSelectDropOnNode');
  const dropFnEnd = canvasEditorSrc.indexOf('const handleQuickConnect');
  const dropFnSrc = canvasEditorSrc.slice(dropFnStart, dropFnEnd);
  assert.match(dropFnSrc, /publishStructureReject/);
  assert.doesNotMatch(dropFnSrc, /toast\.warning/, 'drop rejection must emit single CanvasNoticeHost notice');

  const sliceStart = componentsCss.indexOf('.wf-multi-select-handle--dragging');
  const sliceEnd = componentsCss.indexOf('.wf-cursor-spawn-popover');
  assert.ok(sliceStart !== -1 && sliceEnd > sliceStart);
  const newCssSlice = componentsCss.slice(sliceStart, sliceEnd);

  assert.doesNotMatch(newCssSlice, /#[0-9a-fA-F]{3,8}\b|rgba?\s*\(/, 'new CSS must use design tokens only');
  assert.doesNotMatch(newCssSlice, /backdrop-filter/i, 'new CSS must remain opaque without backdrop-filter');
  assert.doesNotMatch(newCssSlice, /--dsw-alias-brand-primary|--wb-accent/, 'neutral controls avoid brand accent');
});
