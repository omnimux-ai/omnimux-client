/**
 * Horizontal canvas-edge clamping regression tests for FloatingTopPill (#1510).
 * Covers pure clamp math and a mounted FloatingTopPill reacting to pan/zoom/boundary bounds.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as pillClampMod from '../src/canvas/editor/utils/pillClamp.ts';

const here = dirname(fileURLToPath(import.meta.url));
const workflowRoot = join(here, '..');
const workflowRequire = createRequire(join(workflowRoot, 'package.json'));
const React = workflowRequire('react');
const { createRoot } = workflowRequire('react-dom/client');
const { flushSync } = workflowRequire('react-dom');
const { JSDOM } = workflowRequire('jsdom');

function makeRect(left, top, width, height) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top };
    },
  };
}

function parseStyleLeftShiftPx(styleLeft) {
  if (!styleLeft) return 0;
  const plus = /^calc\(50%\s*\+\s*(-?\d+(?:\.\d+)?)px\)$/.exec(styleLeft);
  if (plus) return Number(plus[1]);
  const minus = /^calc\(50%\s*-\s*(-?\d+(?:\.\d+)?)px\)$/.exec(styleLeft);
  if (minus) return -Number(minus[1]);
  return 0;
}

async function loadFloatingTopPill({ zoomRef, storeApi }) {
  const compiled = await build({
    entryPoints: [join(workflowRoot, 'src/canvas/editor/components/FloatingTopPill.tsx')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react-dom', 'react-dom/client', '@xyflow/react', 'lucide-react'],
  });
  const mod = { exports: {} };
  const customRequire = (specifier) => {
    if (specifier === '@xyflow/react') {
      return {
        useStore: (selector) => selector(storeApi.getState()),
        useStoreApi: () => storeApi,
        useViewport: () => ({ x: storeApi.getState().transform[0], y: storeApi.getState().transform[1], zoom: zoomRef.current }),
      };
    }
    if (specifier === 'lucide-react') {
      const Icon = (props) => React.createElement('svg', props);
      return { ChevronDown: Icon, ChevronRight: Icon, Ellipsis: Icon };
    }
    return workflowRequire(specifier);
  };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
    customRequire,
    mod,
    mod.exports,
  );
  return mod.exports.FloatingTopPill;
}

function createMockStore(initialState) {
  let state = initialState;
  const listeners = new Set();
  return {
    getState: () => state,
    setState: (partial) => {
      state = typeof partial === 'function' ? partial(state) : { ...state, ...partial };
      for (const listener of listeners) listener(state);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notifyUnchanged: () => {
      for (const listener of listeners) listener(state);
    },
  };
}

async function flushRaf(win) {
  await new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));
}

describe('computePillHorizontalClampShift', () => {
  it('shifts pill right when overflowing canvas left edge at 0.43 and 0.86 zoom', () => {
    const compute = pillClampMod.computePillHorizontalClampShift;
    assert.equal(typeof compute, 'function', 'computePillHorizontalClampShift must be exported');

    const shift86 = compute({
      pillLeft: 10,
      pillRight: 370,
      boundaryLeft: 40,
      boundaryRight: 1366,
      nodeLeft: 70,
      nodeRight: 310,
      zoom: 0.86,
    });
    assert.ok(shift86 > 0);
    assert.ok(Math.abs(10 + shift86 * 0.86 - 48) < 1e-9);

    const shift43 = compute({
      pillLeft: -12,
      pillRight: 300,
      boundaryLeft: 40,
      boundaryRight: 1366,
      nodeLeft: 64,
      nodeRight: 214,
      zoom: 0.43,
    });
    assert.ok(shift43 > 0);
    assert.ok(Math.abs(-12 + shift43 * 0.43 - 48) < 1e-9);
  });

  it('shifts pill left when overflowing canvas right edge and stays zero when centered', () => {
    const compute = pillClampMod.computePillHorizontalClampShift;
    assert.equal(typeof compute, 'function', 'computePillHorizontalClampShift must be exported');

    const shiftRight = compute({
      pillLeft: 1040,
      pillRight: 1400,
      boundaryLeft: 40,
      boundaryRight: 1366,
      nodeLeft: 1120,
      nodeRight: 1320,
      zoom: 0.86,
    });
    assert.ok(shiftRight < 0);
    assert.ok(Math.abs(1400 + shiftRight * 0.86 - 1358) < 1e-9);

    assert.equal(
      compute({
        pillLeft: 420,
        pillRight: 780,
        boundaryLeft: 40,
        boundaryRight: 1366,
        nodeLeft: 460,
        nodeRight: 740,
        zoom: 0.86,
      }),
      0,
    );
  });

  it('is idempotent when subtracting applied shift before recomputing', () => {
    const compute = pillClampMod.computePillHorizontalClampShift;
    assert.equal(typeof compute, 'function', 'computePillHorizontalClampShift must be exported');

    const zoom = 0.86;
    const baseLeft = -5;
    const baseRight = 355;
    const shift1 = compute({
      pillLeft: baseLeft,
      pillRight: baseRight,
      boundaryLeft: 40,
      boundaryRight: 1366,
      nodeLeft: 60,
      nodeRight: 290,
      zoom,
    });
    const renderedLeft = baseLeft + shift1 * zoom;
    const renderedRight = baseRight + shift1 * zoom;
    const shift2 = compute({
      pillLeft: renderedLeft - shift1 * zoom,
      pillRight: renderedRight - shift1 * zoom,
      boundaryLeft: 40,
      boundaryRight: 1366,
      nodeLeft: 60,
      nodeRight: 290,
      zoom,
    });
    assert.ok(Math.abs(shift2 - shift1) < 1e-9);
  });

  it('handles narrow viewports, off-screen nodes, and invalid inputs deterministically', () => {
    const compute = pillClampMod.computePillHorizontalClampShift;
    assert.equal(typeof compute, 'function', 'computePillHorizontalClampShift must be exported');

    // Narrow viewport (pill width 400 >= available 300 - 16 = 284): align left edge to boundaryLeft + margin.
    const narrowShift = compute({
      pillLeft: 10,
      pillRight: 410,
      boundaryLeft: 40,
      boundaryRight: 340,
      nodeLeft: 80,
      nodeRight: 220,
      zoom: 1,
    });
    assert.equal(narrowShift, 38);

    // Completely off-screen nodes return 0.
    assert.equal(
      compute({
        pillLeft: -400,
        pillRight: -40,
        boundaryLeft: 40,
        boundaryRight: 1366,
        nodeLeft: -320,
        nodeRight: 40,
        zoom: 0.86,
      }),
      0,
    );
    assert.equal(
      compute({
        pillLeft: 1380,
        pillRight: 1740,
        boundaryLeft: 40,
        boundaryRight: 1366,
        nodeLeft: 1366,
        nodeRight: 1620,
        zoom: 0.86,
      }),
      0,
    );

    // Invalid inputs return 0; invalid zoom falls back to 1.
    assert.equal(compute({ pillLeft: Number.NaN, pillRight: 200, boundaryLeft: 40, boundaryRight: 1366, zoom: 1 }), 0);
    assert.equal(compute({ pillLeft: 200, pillRight: 200, boundaryLeft: 40, boundaryRight: 1366, zoom: 1 }), 0);
    assert.equal(compute({ pillLeft: 10, pillRight: 200, boundaryLeft: 40, boundaryRight: 40, zoom: 1 }), 0);
    assert.equal(compute({ pillLeft: 10, pillRight: 200, boundaryLeft: 40, boundaryRight: 1366, zoom: 0 }), 38);
    assert.equal(compute({ pillLeft: 10, pillRight: 200, boundaryLeft: 40, boundaryRight: 1366, zoom: Number.NaN }), 38);
  });
});

describe('FloatingTopPill horizontal clamp mounted behavior', () => {
  it('clamps left and right edges at 0.86 and 0.43 zoom, updates on pan, ignores unrelated store ticks, and clears off-screen', async () => {
    const zoomRef = { current: 0.86 };
    const storeApi = createMockStore({
      transform: [0, 0, 0.86],
      nodeLookup: new Map([['n-1', { internals: { positionAbsolute: { x: 40, y: 120 } }, position: { x: 40, y: 120 } }]]),
    });
    const FloatingTopPill = await loadFloatingTopPill({ zoomRef, storeApi });

    const dom = new JSDOM(
      `<!doctype html><html><body>
        <div class="wf-canvas-root">
          <div class="react-flow">
            <div class="react-flow__node selected" data-id="n-1">
              <div class="wf-material-node">
                <div id="mount"></div>
              </div>
            </div>
          </div>
        </div>
      </body></html>`,
      { url: 'http://127.0.0.1/' },
    );

    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;
    const prevRO = globalThis.ResizeObserver;
    const prevHTMLElement = globalThis.HTMLElement;
    const prevElement = globalThis.Element;
    const prevNode = globalThis.Node;

    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
    dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };

    const boundaryRect = makeRect(40, 44, 1326, 742);
    const geometry = {
      nodeLeft: 70,
      nodeRight: 310,
      basePillLeft: 5,
      pillWidth: 370,
      pillTop: 90,
      pillRectCalls: 0,
    };

    const flowEl = dom.window.document.querySelector('.react-flow');
    const flowNodeEl = dom.window.document.querySelector('.react-flow__node');
    const nodeEl = dom.window.document.querySelector('.wf-material-node');
    const mountEl = dom.window.document.getElementById('mount');
    flowEl.getBoundingClientRect = () => boundaryRect;
    const nodeRectImpl = () => makeRect(geometry.nodeLeft, 130, geometry.nodeRight - geometry.nodeLeft, 400);
    flowNodeEl.getBoundingClientRect = nodeRectImpl;
    nodeEl.getBoundingClientRect = nodeRectImpl;

    const actions = [
      { key: 'deconstruct', label: '内容拆解', section: 'primary' },
      { key: 'storyboard', label: '分镜表', section: 'primary' },
      { key: 'extract', label: '提取音频', section: 'primary' },
      { key: 'depth', label: '深度视频', section: 'primary' },
    ];

    const root = createRoot(mountEl);
    const attachPillRectMock = (pillEl) => {
      pillEl.getBoundingClientRect = () => {
        geometry.pillRectCalls += 1;
        const shiftPx = parseStyleLeftShiftPx(pillEl.style.left);
        return makeRect(geometry.basePillLeft + shiftPx * zoomRef.current, geometry.pillTop, geometry.pillWidth, 36);
      };
    };

    try {
      flushSync(() => {
        root.render(React.createElement(FloatingTopPill, { actions, visible: true }));
      });
      const pillEl = dom.window.document.querySelector('.wf-floating-top-pill');
      assert.ok(pillEl, 'FloatingTopPill must mount');
      attachPillRectMock(pillEl);

      // Re-trigger resize so mock geometry is measured at 0.86 zoom.
      flushSync(() => {
        dom.window.dispatchEvent(new dom.window.Event('resize'));
      });
      const shiftX86 = Number(pillEl.getAttribute('data-pill-clamp-shift-x'));
      assert.ok(Number.isFinite(shiftX86) && shiftX86 > 0, `expected positive left clamp shift at 0.86 zoom, got ${pillEl.getAttribute('data-pill-clamp-shift-x')}`);
      assert.match(pillEl.style.left, /^calc\(50% \+ \d+(\.\d+)?px\)$/);
      const renderedLeft86 = geometry.basePillLeft + parseStyleLeftShiftPx(pillEl.style.left) * zoomRef.current;
      assert.ok(renderedLeft86 >= boundaryRect.left + 8 - 0.5, `rendered left ${renderedLeft86} must be >= ${boundaryRect.left + 8}`);

      // Verify left-edge clamp at 0.43 zoom.
      zoomRef.current = 0.43;
      geometry.nodeLeft = 64;
      geometry.nodeRight = 214;
      geometry.basePillLeft = -12;
      storeApi.setState((prev) => ({ ...prev, transform: [0, 0, 0.43] }));
      flushSync(() => {
        root.render(React.createElement(FloatingTopPill, { actions, visible: true }));
      });
      const renderedLeft43 = geometry.basePillLeft + parseStyleLeftShiftPx(pillEl.style.left) * zoomRef.current;
      assert.ok(Number(pillEl.getAttribute('data-pill-clamp-shift-x')) > 0);
      assert.ok(Math.abs(renderedLeft43 - (boundaryRect.left + 8)) < 1, `rendered left ${renderedLeft43} at 0.43 zoom must align near ${boundaryRect.left + 8}`);

      // Verify right-edge clamp.
      zoomRef.current = 0.86;
      geometry.nodeLeft = 1120;
      geometry.nodeRight = 1320;
      geometry.basePillLeft = 1040;
      storeApi.setState((prev) => ({ ...prev, transform: [0, 0, 0.86] }));
      flushSync(() => {
        root.render(React.createElement(FloatingTopPill, { actions, visible: true }));
      });
      const shiftXRight = Number(pillEl.getAttribute('data-pill-clamp-shift-x'));
      assert.ok(Number.isFinite(shiftXRight) && shiftXRight < 0, `expected negative right clamp shift, got ${shiftXRight}`);
      assert.match(pillEl.style.left, /^calc\(50% - \d+(\.\d+)?px\)$/);
      const renderedRight = geometry.basePillLeft + parseStyleLeftShiftPx(pillEl.style.left) * zoomRef.current + geometry.pillWidth;
      assert.ok(renderedRight <= boundaryRect.right - 8 + 0.5, `rendered right ${renderedRight} must be <= ${boundaryRect.right - 8}`);

      // Panning via store subscription: centered -> pan left -> unrelated tick -> pan back -> off-screen left.
      geometry.nodeLeft = 500;
      geometry.nodeRight = 740;
      geometry.basePillLeft = 435;
      storeApi.setState((prev) => ({ ...prev, transform: [100, 0, 0.86] }));
      await flushRaf(dom.window);
      assert.equal(pillEl.getAttribute('data-pill-clamp-shift-x'), null);
      assert.equal(pillEl.style.left, '');

      geometry.nodeLeft = 65;
      geometry.nodeRight = 305;
      geometry.basePillLeft = 0;
      storeApi.setState((prev) => ({ ...prev, transform: [-300, 0, 0.86] }));
      await flushRaf(dom.window);
      assert.ok(Number(pillEl.getAttribute('data-pill-clamp-shift-x')) > 0);
      assert.match(pillEl.style.left, /^calc\(50% \+ \d+(\.\d+)?px\)$/);

      const callsBeforeUnrelated = geometry.pillRectCalls;
      storeApi.notifyUnchanged();
      await flushRaf(dom.window);
      assert.equal(geometry.pillRectCalls, callsBeforeUnrelated, 'unrelated store notification must not re-measure');

      geometry.nodeLeft = 500;
      geometry.nodeRight = 740;
      geometry.basePillLeft = 435;
      storeApi.setState((prev) => ({ ...prev, transform: [100, 0, 0.86] }));
      await flushRaf(dom.window);
      assert.equal(pillEl.getAttribute('data-pill-clamp-shift-x'), null);
      assert.equal(pillEl.style.left, '');

      geometry.nodeLeft = 65;
      geometry.nodeRight = 305;
      geometry.basePillLeft = 0;
      storeApi.setState((prev) => ({
        ...prev,
        nodeLookup: new Map([['n-1', { internals: { positionAbsolute: { x: 10, y: 120 } }, position: { x: 10, y: 120 } }]]),
      }));
      await flushRaf(dom.window);
      assert.ok(Number(pillEl.getAttribute('data-pill-clamp-shift-x')) > 0);
      assert.match(pillEl.style.left, /^calc\(50% \+ \d+(\.\d+)?px\)$/);

      geometry.nodeLeft = 500;
      geometry.nodeRight = 740;
      geometry.basePillLeft = 435;
      storeApi.setState((prev) => ({
        ...prev,
        nodeLookup: new Map([['n-1', { internals: { positionAbsolute: { x: 500, y: 120 } }, position: { x: 500, y: 120 } }]]),
      }));
      await flushRaf(dom.window);
      assert.equal(pillEl.getAttribute('data-pill-clamp-shift-x'), null);
      assert.equal(pillEl.style.left, '');

      geometry.nodeLeft = -320;
      geometry.nodeRight = 40;
      geometry.basePillLeft = -325;
      storeApi.setState((prev) => ({ ...prev, transform: [-900, 0, 0.86] }));
      await flushRaf(dom.window);
      assert.equal(pillEl.getAttribute('data-pill-clamp-shift-x'), null);
      assert.equal(pillEl.style.left, '');
    } finally {
      flushSync(() => root.unmount());
      await new Promise((resolve) => setTimeout(resolve, 20));
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.requestAnimationFrame = prevRAF;
      globalThis.cancelAnimationFrame = prevCAF;
      globalThis.ResizeObserver = prevRO;
      globalThis.HTMLElement = prevHTMLElement;
      globalThis.Element = prevElement;
      globalThis.Node = prevNode;
      dom.window.close();
    }
  });
});
