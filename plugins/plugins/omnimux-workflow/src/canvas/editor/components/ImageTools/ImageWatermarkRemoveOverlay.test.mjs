import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const cssPath = join(pkgRoot, 'src/canvas/theme/image-tools.css');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div class="wf-canvas-root"><div id="root"></div></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  if (typeof dom.window.PointerEvent === 'undefined') {
    dom.window.PointerEvent = class PointerEvent extends dom.window.MouseEvent {
      constructor(type, params = {}) {
        super(type, params);
        this.pointerId = params.pointerId ?? 1;
        this.pointerType = params.pointerType ?? 'mouse';
      }
    };
  }
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadBundle() {
  const i18nStub = `
    export const useT = () => (key) => ({
      'imgTool.watermark.title': '本地去水印',
      'imgTool.watermark.desc': '拖拽框选需要清除的水印或文字区域',
      'imgTool.watermark.count': '已框选 {count} 处',
      'imgTool.watermark.undo': '撤销',
      'imgTool.watermark.redo': '重做',
      'imgTool.watermark.clear': '清空',
      'imgTool.watermark.deleteBox': '删除选框',
      'imgTool.watermark.methodLabel': '修复方式',
      'imgTool.watermark.method.auto': '智能选择',
      'imgTool.watermark.method.delogo': '邻域插值',
      'imgTool.watermark.method.blur': '柔和模糊',
      'imgTool.watermark.cancel': '取消',
      'imgTool.watermark.confirm': '开始去水印',
    }[key] ?? key);
  `;
  const compiled = await esbuild.build({
    stdin: {
      contents: `
        export { ImageWatermarkRemoveOverlay } from './src/canvas/editor/components/ImageTools/ImageWatermarkRemoveOverlay.tsx';
        export { ImageInlineSlotsProvider } from './src/canvas/editor/components/ImageTools/ImageInlineSlotsContext.tsx';
        export { ImageNodeInlineToolHost } from './src/canvas/editor/components/ImageTools/ImageNodeInlineToolHost.tsx';
      `,
      resolveDir: pkgRoot,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react', '@xyflow/react'],
    plugins: [
      {
        name: 'wm-overlay-stubs',
        setup(build) {
          build.onResolve({ filter: /^(lucide-react|@xyflow\/react)$/ }, (args) => ({ path: args.path, namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === '@xyflow/react') {
              return { contents: 'module.exports = { useStore: (fn) => fn({ transform: [0, 0, 1] }) };', loader: 'js' };
            }
            if (args.path === 'lucide-react') {
              return {
                contents: 'export const Redo2 = () => null; export const Trash2 = () => null; export const Undo2 = () => null; export const X = () => null;',
                loader: 'js',
              };
            }
            return { contents: i18nStub, loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports;
}

describe('ImageWatermarkRemoveOverlay', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('renders inline without backdrop or duplicate img, draws/undoes/redoes/clears box, switches method, submits, and restores focus', async () => {
    dom = installDom();
    const { ImageWatermarkRemoveOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost } = await loadBundle();
    const submitted = [];
    let closed = 0;
    const host = document.getElementById('root');
    root = createRoot(host);

    const opener = document.createElement('button');
    opener.id = 'wm-opener';
    document.body.appendChild(opener);
    opener.focus();

    const renderWithOpen = (open) => React.createElement(
      ImageInlineSlotsProvider,
      null,
      React.createElement(ImageNodeInlineToolHost, { mode: 'remove_watermark', slot: 'top-bar', acceptSlotPortal: true }),
      React.createElement(ImageNodeInlineToolHost, {
        mode: 'remove_watermark',
        slot: 'overlay',
        acceptSlotPortal: true,
        onDismiss: () => { closed += 1; },
      }),
      React.createElement(ImageNodeInlineToolHost, { mode: 'remove_watermark', slot: 'bottom-panel', acceptSlotPortal: true }),
      React.createElement(ImageWatermarkRemoveOverlay, {
        open,
        imageUrl: '/sample.png',
        label: '测试图',
        onConfirm: (p) => submitted.push(p),
        onClose: () => { closed += 1; },
      }),
    );

    await act(async () => {
      root.render(renderWithOpen(true));
    });

    assert.equal(document.querySelector('.wf-imgtool-backdrop'), null);
    assert.equal(host.querySelectorAll('img').length, 0);
    assert.ok(host.querySelector('[data-image-inline-top-bar="remove_watermark"] [data-image-watermark-toolbar="true"]'));
    assert.ok(host.querySelector('[data-image-inline-overlay="remove_watermark"] [data-image-watermark-overlay="true"]'));
    assert.ok(host.querySelector('[data-image-inline-bottom-panel="remove_watermark"] [data-image-watermark-panel="true"]'));
    assert.equal(document.querySelector('[data-testid="wf-watermark-submit"]').disabled, true);
    assert.equal(document.querySelector('[data-testid="wf-watermark-count"]').textContent, '已框选 0 处');

    const stage = document.querySelector('[data-testid="wf-watermark-stage"]');
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });

    await act(async () => {
      stage.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 280, clientY: 140, bubbles: true }));
      window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 1, clientX: 380, clientY: 190 }));
      window.dispatchEvent(new window.PointerEvent('pointerup', { pointerId: 1, clientX: 380, clientY: 190 }));
    });

    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 1);
    assert.equal(document.querySelector('[data-testid="wf-watermark-submit"]').disabled, false);

    // Undo / Redo
    await act(async () => { document.querySelector('button[aria-label="撤销"]').click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 0);
    await act(async () => { document.querySelector('button[aria-label="重做"]').click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 1);

    // Switch method to delogo
    const delogoTab = Array.from(document.querySelectorAll('[aria-pressed]')).find((el) => el.textContent === '邻域插值');
    await act(async () => { delogoTab.click(); });

    await act(async () => { document.querySelector('[data-testid="wf-watermark-submit"]').click(); });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].method, 'delogo');
    assert.deepEqual(submitted[0].regions, [{ x: 0.7, y: 0.7, w: 0.25, h: 0.25 }]);

    // Box delete & Clear buttons
    await act(async () => { document.querySelector('button[aria-label="删除选框"]').click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 0);
    await act(async () => { document.querySelector('button[aria-label="撤销"]').click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 1);
    await act(async () => { document.querySelector('button[aria-label="清空"]').click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 0);
    assert.equal(document.querySelector('[data-testid="wf-watermark-submit"]').disabled, true);

    // Host Escape closes and re-render closed restores focus
    await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    assert.equal(closed, 1);
    await act(async () => {
      root.render(renderWithOpen(false));
    });
    assert.equal(document.activeElement, opener);
  });

  it('clears draft box on pointercancel or blur and restores focus on unmount', async () => {
    dom = installDom();
    const { ImageWatermarkRemoveOverlay, ImageInlineSlotsProvider, ImageNodeInlineToolHost } = await loadBundle();
    const host = document.getElementById('root');
    root = createRoot(host);

    const opener = document.createElement('button');
    opener.id = 'wm-opener-unmount';
    document.body.appendChild(opener);
    opener.focus();

    await act(async () => {
      root.render(
        React.createElement(
          ImageInlineSlotsProvider,
          null,
          React.createElement(ImageNodeInlineToolHost, { mode: 'remove_watermark', slot: 'top-bar', acceptSlotPortal: true }),
          React.createElement(ImageNodeInlineToolHost, { mode: 'remove_watermark', slot: 'overlay', acceptSlotPortal: true }),
          React.createElement(ImageNodeInlineToolHost, { mode: 'remove_watermark', slot: 'bottom-panel', acceptSlotPortal: true }),
          React.createElement(ImageWatermarkRemoveOverlay, {
            open: true,
            imageUrl: '/sample.png',
            label: '测试图',
            onConfirm: () => {},
            onClose: () => {},
          }),
        ),
      );
    });

    const stage = document.querySelector('[data-testid="wf-watermark-stage"]');
    stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200 });

    await act(async () => {
      stage.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 2, button: 0, clientX: 40, clientY: 40, bubbles: true }));
      window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 2, clientX: 160, clientY: 120 }));
      window.dispatchEvent(new window.PointerEvent('pointercancel', { pointerId: 2 }));
    });
    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 0);

    await act(async () => {
      stage.dispatchEvent(new window.PointerEvent('pointerdown', { pointerId: 3, button: 0, clientX: 40, clientY: 40, bubbles: true }));
      window.dispatchEvent(new window.PointerEvent('pointermove', { pointerId: 3, clientX: 160, clientY: 120 }));
      window.dispatchEvent(new window.Event('blur'));
    });
    assert.equal(document.querySelectorAll('[data-testid="wf-watermark-box"]').length, 0);

    await act(async () => {
      root.unmount();
      root = null;
    });
    assert.equal(document.activeElement, opener);
  });

  it('image-tools.css inline watermark section uses border-box styling and real accent tokens without modal dialog rules', () => {
    const cssSrc = readFileSync(cssPath, 'utf8');
    const start = cssSrc.indexOf('/* ==================== 本地去水印原节点内联覆盖层 (ImageWatermarkRemoveOverlay) ==================== */');
    assert.ok(start >= 0, 'missing inline ImageWatermarkRemoveOverlay CSS section');
    const slice = cssSrc.slice(start, cssSrc.indexOf('/* ==================== 原节点内联工具宿主', start));
    assert.ok(!slice.includes('.wf-imgtool-watermark-dialog'));
    assert.match(slice, /\.wf-imgtool-watermark-badge[\s\S]*?box-sizing:\s*border-box/);
    assert.match(slice, /\.wf-imgtool-watermark-box-del[\s\S]*?top:\s*4px;[\s\S]*?right:\s*4px;/);
    assert.match(slice, /\.wf-imgtool-watermark-box-del[\s\S]*?color:\s*var\(--dsw-alias-label-on-color,\s*Canvas\)/);
    assert.match(slice, /--omnimux-accent-container/);
    assert.match(slice, /--omnimux-accent-on-container/);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.equal(slice.includes('·'), false);
  });
});
