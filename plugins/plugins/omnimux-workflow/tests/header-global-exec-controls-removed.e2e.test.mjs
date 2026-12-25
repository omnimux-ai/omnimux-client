/**
 * 端到端回归：画布顶栏 HeaderControls 移除全局执行控制胶囊（Issue #1188）。
 *
 * 在 JSDOM 中通过 esbuild 打包真实 HeaderControls 与真实 executionStore，
 * 覆盖 idle / pending / running (0/1) / 多任务并发 running (1/3) / paused /
 * completed / error / cancelled 全状态，确认不再渲染任何全局状态药丸或
 * 暂停/恢复/取消/重置按钮，且视口缩放与辅助工具两段胶囊及交互保持可用。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const pluginRequire = createRequire(join(pluginRoot, 'package.json'));

const XYFLOW_STUB_CODE = `
  export const useReactFlow = () => ({
    zoomIn: () => globalThis.__wfXyflowStub?.flow?.zoomIn?.(),
    zoomOut: () => globalThis.__wfXyflowStub?.flow?.zoomOut?.(),
    fitView: () => globalThis.__wfXyflowStub?.flow?.fitView?.(),
    zoomTo: (ratio) => globalThis.__wfXyflowStub?.flow?.zoomTo?.(ratio),
  });
  export const useStore = (selector) => selector(globalThis.__wfXyflowStub?.storeState ?? { transform: [0, 0, 1] });
`;

async function loadHeaderHarness() {
  const result = await build({
    stdin: {
      contents: `
        export { default as HeaderControls } from './src/canvas/editor/components/HeaderControls.tsx';
        export { useExecutionStore } from './src/canvas/store/executionStore.ts';
        export { setLocale } from './src/canvas/i18n/index.ts';
      `,
      resolveDir: pluginRoot,
      sourcefile: 'header-exec-removed-entry.ts',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    packages: 'external',
    plugins: [
      {
        name: 'xyflow-stub',
        setup(api) {
          api.onResolve({ filter: /^@xyflow\/react$/ }, () => ({ path: 'xyflow-stub', namespace: 'xyflow-stub' }));
          api.onLoad({ filter: /.*/, namespace: 'xyflow-stub' }, () => ({ contents: XYFLOW_STUB_CODE, loader: 'js' }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(pluginRequire, mod, mod.exports);
  return mod.exports;
}

function installDom() {
  const { JSDOM } = pluginRequire('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.Element = window.Element;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;
  globalThis.KeyboardEvent = window.KeyboardEvent;
  globalThis.FocusEvent = window.FocusEvent;
  globalThis.SVGElement = window.SVGElement;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
  return window;
}

function clickEl(window, el) {
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

const FORBIDDEN_TITLE_RE = /暂停执行|恢复执行|取消执行|清除执行状态|Pause execution|Resume execution|Cancel execution|Clear execution state/;
const FORBIDDEN_TEXT_RE = /执行中|启动中|已暂停|已完成|执行失败|已取消|\(0\/1\)|\(1\/2\)|\(1\/3\)|Running|Starting\.\.\.|Paused|Completed|Failed|Cancelled/;

test('E2E: HeaderControls 在所有执行状态下均不渲染全局执行控制胶囊，且保留其余两段控件', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;

  let zoomToggleCount = 0;
  let undoCount = 0;
  let redoCount = 0;
  let tidyCount = 0;
  let queueToggleCount = 0;
  let minimapToggleCount = 0;
  let edgesToggleCount = 0;

  globalThis.__wfXyflowStub = {
    storeState: { transform: [0, 0, 1] },
    flow: {
      zoomIn: () => {},
      zoomOut: () => {},
      fitView: () => {},
      zoomTo: () => {},
    },
  };

  const { HeaderControls, useExecutionStore, setLocale } = await loadHeaderHarness();

  const container = window.document.getElementById('root');
  const root = createRoot(container);

  const scenarios = [
    {
      name: 'idle',
      setup: () => {
        useExecutionStore.getState().resetExecution();
      },
    },
    {
      name: 'pending (0/1)',
      setup: () => {
        useExecutionStore.getState().resetExecution();
        useExecutionStore.getState().ensureRun('exec-pending');
        useExecutionStore.getState().patchRun('exec-pending', {
          status: 'pending',
          progress: { total: 1, completed: 0, running: 0, pending: 1, percentage: 0 },
        });
      },
    },
    {
      name: 'running (0/1)',
      setup: () => {
        useExecutionStore.getState().resetExecution();
        useExecutionStore.getState().ensureRun('exec-running-1');
        useExecutionStore.getState().patchRun('exec-running-1', {
          status: 'running',
          progress: { total: 1, completed: 0, running: 1, pending: 0, percentage: 0 },
        });
      },
    },
    {
      name: 'concurrent running (1/3)',
      setup: () => {
        useExecutionStore.getState().resetExecution();
        useExecutionStore.getState().ensureRun('exec-r1');
        useExecutionStore.getState().patchRun('exec-r1', {
          status: 'running',
          progress: { total: 2, completed: 1, running: 1, pending: 0, percentage: 50 },
        });
        useExecutionStore.getState().ensureRun('exec-r2');
        useExecutionStore.getState().patchRun('exec-r2', {
          status: 'running',
          progress: { total: 1, completed: 0, running: 1, pending: 0, percentage: 0 },
        });
      },
    },
    {
      name: 'paused (1/2)',
      setup: () => {
        useExecutionStore.getState().resetExecution();
        useExecutionStore.getState().ensureRun('exec-paused');
        useExecutionStore.getState().patchRun('exec-paused', {
          status: 'paused',
          progress: { total: 2, completed: 1, running: 0, pending: 1, percentage: 50 },
        });
      },
    },
    {
      name: 'completed',
      setup: () => {
        useExecutionStore.getState().resetExecution();
        useExecutionStore.getState().ensureRun('exec-done');
        useExecutionStore.getState().patchRun('exec-done', {
          status: 'completed',
          progress: { total: 1, completed: 1, running: 0, pending: 0, percentage: 100 },
        });
      },
    },
    {
      name: 'error',
      setup: () => {
        useExecutionStore.getState().resetExecution();
        useExecutionStore.getState().ensureRun('exec-err');
        useExecutionStore.getState().patchRun('exec-err', {
          status: 'error',
          error: 'provider timeout',
          progress: { total: 1, completed: 0, running: 0, pending: 0, percentage: 0 },
        });
      },
    },
    {
      name: 'cancelled',
      setup: () => {
        useExecutionStore.getState().resetExecution();
        useExecutionStore.getState().ensureRun('exec-cancel');
        useExecutionStore.getState().patchRun('exec-cancel', {
          status: 'cancelled',
          progress: { total: 1, completed: 0, running: 0, pending: 0, percentage: 0 },
        });
      },
    },
  ];

  try {
    for (const locale of ['zh', 'en']) {
      await act(async () => {
        setLocale(locale);
      });
      for (const scenario of scenarios) {
        await act(async () => {
          scenario.setup();
          root.render(React.createElement(HeaderControls, {
            key: `${locale}:${scenario.name}`,
            isMinimapOpen: false,
            onToggleMinimap: () => { minimapToggleCount += 1; },
            onAlignGrid: () => { tidyCount += 1; },
            edgesHidden: false,
            onToggleEdgesHidden: () => { edgesToggleCount += 1; },
            isQueueOpen: false,
            onToggleQueue: () => { queueToggleCount += 1; },
            canUndo: true,
            canRedo: true,
            onUndo: () => { undoCount += 1; },
            onRedo: () => { redoCount += 1; },
            onLayoutModeChange: () => {},
          }));
        });

        const rootBar = container.querySelector('.wf-header-controls');
        assert.notEqual(rootBar, null, `${locale}/${scenario.name}: 顶栏必须挂载`);
        const capsules = rootBar.querySelectorAll('.wf-header-capsule');
        assert.equal(capsules.length, 2, `${locale}/${scenario.name}: 必须仅保留视口缩放与辅助工具 2 段胶囊`);
        assert.equal(rootBar.querySelector('.wf-header-capsule--exec'), null, `${locale}/${scenario.name}: 不得渲染执行控制胶囊`);
        assert.equal(rootBar.querySelector('.wf-header-capsule--busy'), null, `${locale}/${scenario.name}: 不得渲染 busy 状态胶囊`);
        assert.equal(rootBar.querySelector('.wf-header-capsule--terminal'), null, `${locale}/${scenario.name}: 不得渲染 terminal 状态胶囊`);
        assert.equal(rootBar.querySelector('.wf-header-capsule__status-pill'), null, `${locale}/${scenario.name}: 不得渲染状态药丸`);

        const buttons = [...rootBar.querySelectorAll('button')];
        const titles = buttons.map((btn) => btn.getAttribute('title') || '');
        assert.equal(
          titles.some((title) => FORBIDDEN_TITLE_RE.test(title)),
          false,
          `${locale}/${scenario.name}: 不得包含暂停/恢复/取消/重置按钮 (${titles.join(', ')})`,
        );
        assert.equal(
          FORBIDDEN_TEXT_RE.test(rootBar.textContent || ''),
          false,
          `${locale}/${scenario.name}: 顶栏文案不得包含执行状态 (${rootBar.textContent})`,
        );
        assert.equal(rootBar.querySelector('[data-testid="wf-zoom-trigger"]')?.textContent?.trim(), '100%');
        assert.equal(rootBar.querySelector('[data-testid="wf-toggle-edges-btn"]') !== null, true);
        assert.equal(rootBar.querySelector('[data-testid="wf-tidy-layout-btn"]') !== null, true);
      }
    }

    // 确认保留按钮仍可正常触发回调与打开缩放弹层
    await act(async () => {
      setLocale('zh');
      root.render(React.createElement(HeaderControls, {
        key: 'zh:interactions',
        isMinimapOpen: false,
        onToggleMinimap: () => { minimapToggleCount += 1; },
        onAlignGrid: () => { tidyCount += 1; },
        edgesHidden: false,
        onToggleEdgesHidden: () => { edgesToggleCount += 1; },
        isQueueOpen: false,
        onToggleQueue: () => { queueToggleCount += 1; },
        canUndo: true,
        canRedo: true,
        onUndo: () => { undoCount += 1; },
        onRedo: () => { redoCount += 1; },
        onLayoutModeChange: () => {},
      }));
    });
    await act(async () => {
      clickEl(window, container.querySelector('button[aria-label="撤销"]'));
      clickEl(window, container.querySelector('button[aria-label="重做"]'));
      clickEl(window, container.querySelector('[data-testid="wf-toggle-edges-btn"]'));
      clickEl(window, container.querySelector('[data-testid="wf-tidy-layout-btn"]'));
      clickEl(window, container.querySelector('button[title="执行队列"]'));
      clickEl(window, container.querySelector('button[title="小地图"]'));
      clickEl(window, container.querySelector('[data-testid="wf-zoom-trigger"]'));
      zoomToggleCount += 1;
    });

    assert.equal(undoCount, 1);
    assert.equal(redoCount, 1);
    assert.equal(edgesToggleCount, 1);
    assert.equal(tidyCount, 1);
    assert.equal(queueToggleCount, 1);
    assert.equal(minimapToggleCount, 1);
    assert.equal(zoomToggleCount, 1);
    assert.notEqual(container.querySelector('.wf-zoom-popover'), null, '点击缩放百分比必须展开预设弹层');
  } finally {
    await act(async () => {
      root.unmount();
    });
    useExecutionStore.getState().resetExecution();
    window.close();
    delete globalThis.__wfXyflowStub;
  }
});
