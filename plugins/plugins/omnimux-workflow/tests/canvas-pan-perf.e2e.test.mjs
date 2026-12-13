/**
 * 画布平移/拖拽/悬停性能优化 E2E 验证（Issue #923）：
 * 1. `CanvasZoomSync` 在仅平移时跳过写操作，缩放时命令式同步 `--wf-zoom` 与 `--wf-inv-scale`（不重渲染节点）。
 * 2. `useUpstreamMedia` 在无关节点与上游源节点仅发生位移/拖拽/选中时返回严格相同数组引用，仅上游 `data` 变更时重算。
 * 3. `MediaPreview` 静止态延迟挂载 `<video controls>` 并保留轻播放徽标，选中/点击后挂载原生控制条，且 `<img>` 启用 `decoding="async"`。
 * 4. `AnimatedEdge` 静止态不渲染 `.wf-edge-disconnect` `<foreignObject>`，仅在悬停或选中边时按需挂载。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, '..');
const pkgRequire = createRequire(join(pkgRoot, 'package.json'));
const React = pkgRequire('react');
const { createElement, useRef } = React;
const { createRoot } = pkgRequire('react-dom/client');
const { flushSync } = pkgRequire('react-dom');
const { JSDOM } = pkgRequire('jsdom');

async function withDom(html, fn) {
  const dom = new JSDOM(html, { url: 'http://127.0.0.1/', pretendToBeVisual: true });
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
  };
  Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true, writable: true });
  if (saved.navigator === undefined) {
    Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  }
  try {
    return await fn(dom);
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 25));
    Object.defineProperty(globalThis, 'window', { value: saved.window, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: saved.document, configurable: true, writable: true });
    if (saved.navigator === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', { value: saved.navigator, configurable: true, writable: true });
    }
    dom.window.close();
  }
}

async function bundleCjs(entryCode, resolverPlugin) {
  const compiled = await build({
    stdin: {
      contents: entryCode,
      resolveDir: pkgRoot,
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react-dom', '@xyflow/react'],
    ...(resolverPlugin ? { plugins: [resolverPlugin] } : {}),
  });
  return compiled.outputFiles[0].text;
}

function evalCjs(code, overrides = {}) {
  const mod = { exports: {} };
  const customRequire = (id) => {
    if (id in overrides) return overrides[id];
    return pkgRequire(id);
  };
  new Function('require', 'module', 'exports', code)(customRequire, mod, mod.exports);
  return mod.exports;
}

describe('canvas pan & drag perf runtime E2E (#923)', () => {
  it('CanvasZoomSync writes --wf-inv-scale imperatively on zoom and skips pan-only notifications', async () => {
    const code = await bundleCjs(`export { CanvasZoomSync } from './src/canvas/editor/components/CanvasZoomSync.tsx';`);
    const listeners = new Set();
    let transform = [0, 0, 1];
    const storeApi = {
      getState: () => ({ transform }),
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    const { CanvasZoomSync } = evalCjs(code, {
      '@xyflow/react': { useStoreApi: () => storeApi },
    });

    await withDom('<!doctype html><html><body><div id="c"></div><div id="r"></div></body></html>', (dom) => {
      const container = dom.window.document.getElementById('c');
      const rootEl = dom.window.document.getElementById('r');
      let setCount = 0;
      const origSet = container.style.setProperty.bind(container.style);
      container.style.setProperty = (k, v) => {
        setCount += 1;
        return origSet(k, v);
      };
      const containerRef = { current: container };
      const root = createRoot(rootEl);
      flushSync(() => root.render(createElement(CanvasZoomSync, { containerRef })));

      assert.equal(container.style.getPropertyValue('--wf-zoom'), '1');
      assert.equal(container.style.getPropertyValue('--wf-inv-scale'), '1');
      const countAfterMount = setCount;

      // Pan-only updates (zoom stays 1) must not write CSS vars
      for (let i = 1; i <= 10; i++) {
        transform = [i * 25, i * 10, 1];
        for (const fn of listeners) fn();
      }
      assert.equal(setCount, countAfterMount, 'pan-only transform updates must not rewrite CSS vars');

      // Zoom change to 0.25 updates --wf-inv-scale cleanly to 4
      transform = [250, 100, 0.25];
      for (const fn of listeners) fn();
      assert.equal(container.style.getPropertyValue('--wf-zoom'), '0.25');
      assert.equal(container.style.getPropertyValue('--wf-inv-scale'), '4');

      flushSync(() => root.unmount());
    });
  });

  it('useUpstreamMedia preserves output reference across upstream/unrelated drag and recomputes on upstream data edit', async () => {
    const code = await bundleCjs(`
      export { useUpstreamMedia, toUpstreamSnapshots } from './src/canvas/editor/hooks/useUpstreamMedia.ts';
      export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
    `);
    const { useUpstreamMedia, toUpstreamSnapshots, useCanvasStore } = evalCjs(code);

    const store = useCanvasStore.getState();
    store.resetStore();
    store.hydrateGraph(
      [
        {
          id: 'src',
          type: 'material',
          position: { x: 0, y: 0 },
          data: { materialType: 'image', label: 'Source', mediaUrl: 'https://example.test/a.png' },
        },
        {
          id: 'dst',
          type: 'material',
          position: { x: 300, y: 0 },
          data: { materialType: 'video', label: 'Target' },
        },
        {
          id: 'other',
          type: 'material',
          position: { x: 600, y: 0 },
          data: { materialType: 'text', label: 'Other', content: 'hi' },
        },
      ],
      [{ id: 'e1', source: 'src', target: 'dst', type: 'animated' }],
    );

    await withDom('<!doctype html><html><body><div id="r"></div></body></html>', (dom) => {
      const captured = [];
      function Probe() {
        const items = useUpstreamMedia('dst');
        captured.push(items);
        return createElement('div', { 'data-len': String(items.length) });
      }
      const root = createRoot(dom.window.document.getElementById('r'));
      flushSync(() => root.render(createElement(Probe)));

      assert.equal(captured.length, 1);
      assert.equal(captured[0][0].url, 'https://example.test/a.png');
      const initialRef = captured[0];

      // Dragging the upstream source node or an unrelated node must NOT re-render Probe
      flushSync(() => {
        useCanvasStore.getState().onNodesChange([
          { id: 'src', type: 'position', position: { x: 80, y: 60 }, dragging: true },
          { id: 'other', type: 'position', position: { x: 700, y: 40 }, dragging: true },
        ]);
      });
      assert.equal(captured.length, 1, 'position/dragging changes must not re-render downstream consumer');

      flushSync(() => {
        useCanvasStore.getState().onNodesChange([
          { id: 'src', type: 'position', position: { x: 120, y: 90 }, dragging: false },
        ]);
      });
      assert.equal(captured.length, 1);
      assert.strictEqual(captured[0], initialRef);

      // Mutating upstream source data MUST recompute and deliver updated URL
      flushSync(() => {
        useCanvasStore.getState().setNodes((nodes) =>
          nodes.map((n) =>
            n.id === 'src'
              ? { ...n, data: { ...n.data, mediaUrl: 'https://example.test/b.png' } }
              : n,
          ),
        );
      });
      assert.equal(captured.length, 2);
      assert.notStrictEqual(captured[1], initialRef);
      assert.equal(captured[1][0].url, 'https://example.test/b.png');
      const snapshots = toUpstreamSnapshots(captured[1]);
      assert.equal(snapshots[0].edgeId, 'e1');
      assert.equal('hasMedia' in snapshots[0], false);

      flushSync(() => root.unmount());
    });
  });

  it('MediaPreview hides video native controls at rest, mounts controls on select/click, and enables img decoding="async"', async () => {
    const code = await bundleCjs(`
      export { default as MediaPreview } from './src/canvas/editor/components/MaterialNode/MediaPreview.tsx';
    `);
    const { MediaPreview } = evalCjs(code);

    await withDom('<!doctype html><html><body><div id="r"></div></body></html>', (dom) => {
      const rootEl = dom.window.document.getElementById('r');
      const root = createRoot(rootEl);

      // Image branch: decoding="async"
      flushSync(() =>
        root.render(
          createElement(MediaPreview, {
            materialType: 'image',
            mediaUrl: 'https://example.test/frame.jpg',
            label: 'Keyframe',
          }),
        ),
      );
      const img = rootEl.querySelector('img');
      assert.ok(img);
      assert.equal(img.getAttribute('decoding'), 'async');

      // Video branch at rest (selected=false): no native controls, play badge visible
      flushSync(() =>
        root.render(
          createElement(MediaPreview, {
            materialType: 'video',
            mediaUrl: 'https://example.test/clip.mp4',
            label: 'Clip',
            selected: false,
          }),
        ),
      );
      assert.equal(rootEl.querySelectorAll('video[controls]').length, 0);
      const badge = rootEl.querySelector('.wf-media-preview__play-badge');
      assert.ok(badge, 'play badge must render at rest');

      // Selecting node mounts native controls and removes play badge
      flushSync(() =>
        root.render(
          createElement(MediaPreview, {
            materialType: 'video',
            mediaUrl: 'https://example.test/clip.mp4',
            label: 'Clip',
            selected: true,
          }),
        ),
      );
      assert.equal(rootEl.querySelectorAll('video[controls]').length, 1);
      assert.equal(rootEl.querySelectorAll('.wf-media-preview__play-badge').length, 0);

      // Clicking play badge from unselected rest state activates native controls
      flushSync(() =>
        root.render(
          createElement(MediaPreview, {
            materialType: 'video',
            mediaUrl: 'https://example.test/clip2.mp4',
            label: 'Clip 2',
            selected: false,
          }),
        ),
      );
      const videoEl = rootEl.querySelector('video');
      videoEl.play = () => Promise.resolve();
      const badge2 = rootEl.querySelector('.wf-media-preview__play-badge');
      assert.ok(badge2);
      flushSync(() => badge2.click());
      assert.equal(rootEl.querySelectorAll('video[controls]').length, 1);
      assert.equal(rootEl.querySelectorAll('.wf-media-preview__play-badge').length, 0);

      flushSync(() => root.unmount());
    });
  });

  it('AnimatedEdge mounts EdgeDisconnectControl foreignObject only when hovered or selected', async () => {
    const code = await bundleCjs(`
      export { default as AnimatedEdge } from './src/canvas/editor/components/AnimatedEdge.tsx';
      export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
    `);
    const { AnimatedEdge, useCanvasStore } = evalCjs(code, {
      '@xyflow/react': {
        BaseEdge: ({ id, path }) => createElement('path', { id, d: path, className: 'react-flow__edge-path' }),
        getBezierPath: () => ['M0,0 C50,0 50,100 100,100', 50, 50],
      },
    });
    useCanvasStore.getState().resetStore();

    await withDom('<!doctype html><html><body><svg id="svg"></svg></body></html>', (dom) => {
      const svg = dom.window.document.getElementById('svg');
      const root = createRoot(svg);
      const baseProps = {
        id: 'edge-1',
        source: 'n1',
        target: 'n2',
        sourceX: 0,
        sourceY: 0,
        targetX: 100,
        targetY: 100,
        sourcePosition: 'right',
        targetPosition: 'left',
        selected: false,
        animated: false,
      };

      // Resting edge omits foreignObject
      flushSync(() => root.render(createElement(AnimatedEdge, baseProps)));
      assert.equal(svg.querySelectorAll('foreignObject.wf-edge-disconnect').length, 0);

      // Selected edge mounts EdgeDisconnectControl foreignObject
      flushSync(() => root.render(createElement(AnimatedEdge, { ...baseProps, selected: true })));
      assert.equal(svg.querySelectorAll('foreignObject.wf-edge-disconnect').length, 1);

      flushSync(() => root.unmount());
    });
  });
});
