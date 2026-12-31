import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zhDict from '../../../i18n/dict.zh.ts';
import enDict from '../../../i18n/dict.en.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');
const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');

let React;
let createRoot;
let act;

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  if (!React) {
    React = req('react');
    ({ createRoot } = req('react-dom/client'));
    ({ act } = React);
  }
  return dom;
}

async function loadPanel(locale = 'zh') {
  const dict = locale === 'en' ? enDict : zhDict;
  const entry = join(here, 'ImageSlideshowConfigPanel.tsx');
  const compiled = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    plugins: [
      {
        name: 'slideshow-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onResolve({ filter: /canvasDismissLayer/ }, () => ({ path: 'dismiss', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: 'export const Film = () => null; export const Check = () => null; export const ChevronDown = () => null; export const AlertCircle = () => null; export const ArrowUp = () => null; export const ArrowDown = () => null; export const Trash2 = () => null;',
                loader: 'js',
              };
            }
            if (args.path === 'i18n') {
              return { contents: `const D = ${JSON.stringify(dict)}; export const useT = () => (k) => D[k] ?? k;`, loader: 'js' };
            }
            if (args.path === 'store') {
              return {
                contents: `
                  const fn = (sel) => sel({ nodes: globalThis.__ssState.nodes, edges: globalThis.__ssState.edges });
                  fn.getState = () => ({
                    nodes: globalThis.__ssState.nodes,
                    edges: globalThis.__ssState.edges,
                    applyCanvasInputMutation: (m, opts) => {
                      globalThis.__ssState.mutations.push({ m, opts });
                      if (m.removeEdgeIds) globalThis.__ssState.edges = globalThis.__ssState.edges.filter((e) => !m.removeEdgeIds.includes(e.id));
                      if (m.addEdges) globalThis.__ssState.edges = [...globalThis.__ssState.edges, ...m.addEdges];
                      if (m.nodePatches) {
                        for (const p of m.nodePatches) {
                          globalThis.__ssState.nodes = globalThis.__ssState.nodes.map((n) => (n.id === p.nodeId ? { ...n, data: { ...n.data, ...p.data } } : n));
                        }
                      }
                      return { status: 'allowed' };
                    },
                  });
                  export const useCanvasStore = fn;
                `,
                loader: 'js',
              };
            }
            return { contents: 'export function useCanvasDismissLayer() {}', loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.ImageSlideshowConfigPanel;
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

describe('ImageSlideshowConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__ssState;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('reorders images, enforces min-2 removal with edge detach, switches CustomSelect BGM without touching image edges, and submits', async () => {
    dom = installDom();
    const Panel = await loadPanel('zh');
    globalThis.__ssState = {
      nodes: [
        { id: 'i1', type: 'material', position: { x: 0, y: 0 }, data: { label: '图一.png', materialType: 'image', dimensions: { width: 1280, height: 720 } } },
        { id: 'i2', type: 'material', position: { x: 0, y: 200 }, data: { label: '图二.png', materialType: 'image', dimensions: { width: 1280, height: 720 } } },
        { id: 'i3', type: 'material', position: { x: 0, y: 400 }, data: { label: '图三.png', materialType: 'image', dimensions: { width: 1280, height: 720 } } },
        { id: 'a1', type: 'material', position: { x: 0, y: 600 }, data: { label: '木吉他.wav', materialType: 'audio', status: 'completed', realPath: '/ws/a1.wav', duration: 8.5 } },
        { id: 'a2', type: 'material', position: { x: 0, y: 740 }, data: { label: '钢琴曲.wav', materialType: 'audio', status: 'completed', realPath: '/ws/a2.wav', duration: 12.0 } },
        {
          id: 'ss_1',
          type: 'material',
          position: { x: 420, y: 0 },
          data: {
            materialType: 'video',
            origin: 'image_slideshow',
            sourceImageNodeIds: ['i1', 'i2', 'i3'],
            sourceImagePaths: ['/ws/1.png', '/ws/2.png', '/ws/3.png'],
            sourceAudioNodeId: 'a1',
            sourceAudioPath: '/ws/a1.wav',
            slideshowDraft: { durationPerImage: 2, resolution: '720p', aspectRatio: 'auto', transitionType: 'fade', audioVolume: 1, frameRate: 30 },
          },
        },
      ],
      edges: [
        { id: 'e_i1', source: 'i1', target: 'ss_1' },
        { id: 'e_i2', source: 'i2', target: 'ss_1' },
        { id: 'e_i3', source: 'i3', target: 'ss_1' },
        { id: 'e_a1', source: 'a1', target: 'ss_1' },
      ],
      mutations: [],
    };

    let runs = 0;
    root = createRoot(document.getElementById('root'));
    const renderCurrent = () => {
      const nodeData = globalThis.__ssState.nodes.find((n) => n.id === 'ss_1').data;
      return root.render(React.createElement(Panel, {
        nodeId: 'ss_1',
        nodeData,
        busy: false,
        onUpdateNodeData: (patch) => {
          globalThis.__ssState.nodes = globalThis.__ssState.nodes.map((n) => (n.id === 'ss_1' ? { ...n, data: { ...n.data, ...patch } } : n));
          renderCurrent();
        },
        onRun: () => { runs += 1; },
      }));
    };
    await act(async () => { renderCurrent(); });

    assert.equal(document.querySelectorAll('select').length, 0, 'must not render native <select>');
    assert.ok(document.querySelector('[data-testid="wf-vslideshow-est"]').textContent.includes('5.0s'));
    assert.ok(Boolean(document.querySelector('[data-testid="wf-vslideshow-volume-row"]')));

    // Reorder first image down and remove third image (detaches e_i3)
    const firstDown = document.querySelectorAll('[data-testid="wf-vslideshow-item"]')[0].querySelectorAll('button')[1];
    await act(async () => { firstDown.click(); });
    const thirdRemove = document.querySelectorAll('[data-testid="wf-vslideshow-item"]')[2].querySelectorAll('button')[2];
    await act(async () => { thirdRemove.click(); });
    await act(async () => { renderCurrent(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-vslideshow-item"]').length, 2);
    assert.equal(globalThis.__ssState.edges.some((e) => e.id === 'e_i3'), false);
    assert.equal(document.querySelectorAll('[data-testid="wf-vslideshow-item"]')[0].querySelectorAll('button')[2].disabled, true);

    // Switch BGM via CustomSelect — must NOT touch remaining image edges e_i1/e_i2
    await act(async () => { document.querySelector('[data-testid="wf-vslideshow-audio-select"]').click(); });
    const a2Option = Array.from(document.querySelectorAll('.wf-custom-select-dropdown [role="option"]'))
      .find((el) => el.textContent.includes('钢琴曲.wav'));
    assert.ok(a2Option, 'expected 钢琴曲.wav option in CustomSelect');
    await act(async () => { a2Option.click(); });
    await act(async () => { renderCurrent(); });
    assert.equal(globalThis.__ssState.edges.some((e) => e.source === 'a1'), false);
    assert.equal(globalThis.__ssState.edges.some((e) => e.source === 'a2'), true);
    assert.equal(globalThis.__ssState.edges.some((e) => e.id === 'e_i1'), true);
    assert.equal(globalThis.__ssState.edges.some((e) => e.id === 'e_i2'), true);

    const pills = Array.from(document.querySelectorAll('.wf-vslideshow-panel__pill-btn'));
    await act(async () => { pills.find((b) => b.textContent === '推进').click(); });
    await act(async () => { pills.find((b) => b.textContent === '9:16').click(); });
    await act(async () => { pills.find((b) => b.textContent === '1080p').click(); });
    await act(async () => { setInputValue(document.querySelector('[data-testid="wf-vslideshow-volume-range"]'), '60'); });
    await act(async () => { document.querySelector('[data-testid="wf-vslideshow-confirm-btn"]').click(); });

    assert.equal(runs, 1);
    const finalData = globalThis.__ssState.nodes.find((n) => n.id === 'ss_1').data;
    assert.deepEqual(finalData.sourceImageNodeIds, ['i2', 'i1']);
    assert.equal(finalData.sourceAudioNodeId, 'a2');
    assert.equal(finalData.slideshowDraft.transitionType, 'zoom');
    assert.equal(finalData.slideshowDraft.aspectRatio, '9:16');
    assert.equal(finalData.slideshowDraft.resolution, '1080p');
    assert.equal(finalData.slideshowDraft.audioVolume, 0.6);
  });

  it('shows localized English alert when total duration exceeds 600s and hides volume when no BGM selected', async () => {
    dom = installDom();
    const Panel = await loadPanel('en');
    const ids = Array.from({ length: 25 }, (_, i) => `i${i}`);
    globalThis.__ssState = {
      nodes: [
        ...ids.map((id, i) => ({ id, type: 'material', position: { x: 0, y: i * 10 }, data: { label: `img-${i}.png`, materialType: 'image' } })),
        {
          id: 'ss_2',
          type: 'material',
          position: { x: 400, y: 0 },
          data: {
            materialType: 'video',
            origin: 'image_slideshow',
            sourceImageNodeIds: ids,
            sourceImagePaths: ids.map((id) => `/ws/${id}.png`),
            slideshowDraft: { durationPerImage: 30, resolution: '720p', aspectRatio: 'auto', transitionType: 'fade', audioVolume: 1, frameRate: 30 },
          },
        },
      ],
      edges: [],
      mutations: [],
    };
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Panel, {
        nodeId: 'ss_2',
        nodeData: globalThis.__ssState.nodes.at(-1).data,
        busy: false,
        onUpdateNodeData: () => {},
        onRun: () => {},
      }));
    });
    assert.equal(Boolean(document.querySelector('[data-testid="wf-vslideshow-volume-row"]')), false);
    assert.equal(document.querySelector('[data-testid="wf-vslideshow-confirm-btn"]').disabled, true);
    const alertText = document.querySelector('[data-testid="wf-vslideshow-alert"]').textContent;
    assert.ok(alertText.includes('600s'));
    assert.equal(/[\u4e00-\u9fa5]/.test(alertText), false);
  });

  it('CSS uses semantic tokens only and zh/en i18n keys match without middot', () => {
    const start = cssSrc.indexOf('/* ==================== 多图合视频配置面板 (ImageSlideshowConfigPanel) ==================== */');
    assert.ok(start >= 0, 'missing ImageSlideshowConfigPanel CSS section');
    const slice = cssSrc.slice(start);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.doesNotMatch(slice, /transition:\s*all\b/i);
    assert.equal(slice.includes('·'), false);
    assert.match(slice, /\.wf-custom-select-trigger\.wf-vslideshow-panel__select/);
    assert.match(slice, /\.wf-custom-select-trigger\.wf-vslideshow-panel__select:hover:not\(:disabled\)/);
    assert.match(slice, /\.wf-custom-select-trigger\.wf-vslideshow-panel__select\.wf-custom-select-trigger--open/);
    assert.match(slice, /\.wf-custom-select-trigger\.wf-vslideshow-panel__select:focus-visible/);
    assert.match(slice, /\.wf-custom-select-trigger\.wf-vslideshow-panel__select:disabled/);
    assert.match(slice, /background:\s*var\(--dsw-alias-card-fill/);
    assert.match(slice, /border:\s*1px solid var\(--dsw-alias-border-l2\)/);
    assert.doesNotMatch(slice, /--wb-/);

    const keys = Object.keys(zhDict).filter((k) => k.startsWith('imageSlideshow.') || k.startsWith('group.float.slideshow') || k === 'multiSelect.toast.needTwoReadyImages');
    assert.ok(keys.length >= 30);
    for (const k of keys) {
      assert.ok(k in enDict, `missing en key ${k}`);
      assert.equal(zhDict[k].includes('·'), false, `zh key ${k} contains middot`);
      assert.equal(enDict[k].includes('·'), false, `en key ${k} contains middot`);
    }
  });
});
