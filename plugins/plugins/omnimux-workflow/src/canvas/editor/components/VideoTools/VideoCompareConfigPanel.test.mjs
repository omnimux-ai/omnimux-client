import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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

let React;
let createRoot;
let act;

const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
const canvasEditorSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/CanvasEditor.tsx'), 'utf8');
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const panelSrc = readFileSync(join(here, 'VideoCompareConfigPanel.tsx'), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent']) {
    globalThis[k] = dom.window[k];
  }
  if (!React) {
    React = req('react');
    ({ createRoot } = req('react-dom/client'));
    ({ act } = React);
  }
  return dom;
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

async function loadPanel(locale = 'zh') {
  const dict = locale === 'en' ? enDict : zhDict;
  const entry = join(here, 'VideoCompareConfigPanel.tsx');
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
        name: 'vcompare-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return { contents: 'export const AlertCircle=()=>null;export const ArrowLeftRight=()=>null;export const ArrowUp=()=>null;export const Layers=()=>null;', loader: 'js' };
            }
            if (args.path === 'i18n') {
              return { contents: `const D = ${JSON.stringify(dict)}; export const useT = () => (k) => D[k] ?? k;`, loader: 'js' };
            }
            return { contents: 'export const useCanvasStore = (sel) => sel({ nodes: globalThis.__mockCompareNodes || [] });', loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoCompareConfigPanel;
}

describe('VideoCompareConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__mockCompareNodes;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('swaps A/B atomically, updates layout schematic & options, toggles labels switch, and submits via onRun', async () => {
    dom = installDom();
    const Panel = await loadPanel('zh');
    globalThis.__mockCompareNodes = [
      { id: 'va', data: { label: '原片.mp4', duration: 6.4, dimensions: { width: 1280, height: 720 } } },
      { id: 'vb', data: { label: '重拍.mp4', duration: 5.2, dimensions: { width: 1280, height: 720 } } },
    ];
    let runs = 0;
    function Harness() {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: 'video_compare',
        compareMode: 'compare',
        sourceVideoNodeIds: ['va', 'vb'],
        sourceVideoPaths: ['/ws/a.mp4', '/ws/b.mp4'],
        compareDraft: {
          mode: 'compare',
          layout: 'side_by_side',
          audioSource: 'original',
          durationMode: 'shortest',
          showLabels: true,
          originalLabel: '原片',
          remakeLabel: '新版',
        },
      });
      globalThis.__lastCompareNodeData = nd;
      return React.createElement(Panel, {
        nodeData: nd,
        busy: false,
        onUpdateNodeData: (patch) => setNd((prev) => ({ ...prev, ...patch })),
        onRun: () => { runs += 1; },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(Harness)); });

    assert.ok(document.querySelector('[data-testid="wf-vcompare-card-a"]').textContent.includes('原片.mp4'));
    await act(async () => { document.querySelector('[data-testid="wf-vcompare-swap-btn"]').click(); });
    assert.ok(document.querySelector('[data-testid="wf-vcompare-card-a"]').textContent.includes('重拍.mp4'));
    assert.equal(document.querySelector('[data-testid="wf-vcompare-label-a"]').value, '新版');
    assert.deepEqual(globalThis.__lastCompareNodeData.sourceVideoNodeIds, ['vb', 'va']);
    assert.deepEqual(globalThis.__lastCompareNodeData.sourceVideoPaths, ['/ws/b.mp4', '/ws/a.mp4']);

    const segs = Array.from(document.querySelectorAll('.wf-vcompare-panel__seg-btn'));
    await act(async () => { segs.find((b) => b.textContent === '上下分屏').click(); });
    await act(async () => { segs.find((b) => b.textContent === '定格对齐较长').click(); });
    await act(async () => { segs.find((b) => b.textContent === '静音').click(); });
    assert.ok(document.querySelector('[data-testid="wf-vcompare-schematic"]').className.includes('top_bottom'));

    await act(async () => { document.querySelector('[data-testid="wf-vcompare-show-labels"]').click(); });
    assert.equal(Boolean(document.querySelector('[data-testid="wf-vcompare-label-a"]')), false);

    await act(async () => { document.querySelector('[data-testid="wf-vcompare-confirm-btn"]').click(); });
    assert.equal(runs, 1);
    assert.equal(globalThis.__lastCompareNodeData.compareDraft.layout, 'top_bottom');
    assert.equal(globalThis.__lastCompareNodeData.compareDraft.durationMode, 'longest');
    assert.equal(globalThis.__lastCompareNodeData.compareDraft.audioSource, 'none');
    assert.equal(globalThis.__lastCompareNodeData.compareDraft.showLabels, false);
  });

  it('preserves empty and trailing-space corner labels while editing, disables controls when busy, and renders need_two_clips alert', async () => {
    dom = installDom();
    const Panel = await loadPanel('en');
    globalThis.__mockCompareNodes = [
      { id: 'va', data: { label: 'a.mp4', duration: 6 } },
      { id: 'vb', data: { label: 'b.mp4', duration: 5 } },
    ];

    function Harness({ busy = false, sourceVideoNodeIds = ['va', 'vb'], sourceVideoPaths = ['/ws/a.mp4', '/ws/b.mp4'] }) {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: 'video_compare',
        compareMode: 'compare',
        sourceVideoNodeIds,
        sourceVideoPaths,
        compareDraft: {
          mode: 'compare',
          layout: 'side_by_side',
          audioSource: 'original',
          durationMode: 'shortest',
          showLabels: true,
          originalLabel: 'Original',
          remakeLabel: 'Remake',
        },
      });
      return React.createElement(Panel, {
        nodeData: { ...nd, sourceVideoNodeIds, sourceVideoPaths },
        busy,
        onUpdateNodeData: (patch) => setNd((prev) => ({ ...prev, ...patch })),
        onRun: () => {},
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(Harness)); });

    const labelA = document.querySelector('[data-testid="wf-vcompare-label-a"]');
    await act(async () => { setInputValue(labelA, ''); });
    assert.equal(labelA.value, '', 'clearing label must not snap back to fallback A');
    await act(async () => { setInputValue(labelA, 'Take '); });
    assert.equal(labelA.value, 'Take ', 'trailing space must be preserved while typing');
    await act(async () => { setInputValue(labelA, 'Take 1'); });
    assert.equal(labelA.value, 'Take 1');

    await act(async () => { root.render(React.createElement(Harness, { busy: true })); });
    for (const el of document.querySelectorAll('button, input')) assert.equal(el.disabled, true);

    await act(async () => { root.render(React.createElement(Harness, { busy: false, sourceVideoNodeIds: ['va'], sourceVideoPaths: ['/ws/a.mp4'] })); });
    assert.equal(document.querySelector('[data-testid="wf-vcompare-confirm-btn"]').disabled, true);
    assert.ok(Boolean(document.querySelector('[data-testid="wf-vcompare-alert"]')));
  });

  it('retires VideoCompareModal, keeps CSS tokens semantic without bare hex/rgba/middots/select, and maintains i18n parity', () => {
    assert.equal(existsSync(join(here, 'VideoCompareModal.tsx')), false);
    assert.equal(canvasEditorSrc.includes('VideoCompareModal'), false);
    assert.equal(canvasEditorSrc.includes('spawnCompareDualDraft'), true);
    assert.equal(materialNodeSrc.includes('nodeData.origin === VIDEO_COMPARE_ORIGIN'), true);
    assert.equal(/<select\b/.test(panelSrc), false);

    const start = cssSrc.indexOf('/* 双视频分屏对比底部配置面板 (VideoCompareConfigPanel) */');
    assert.ok(start >= 0, 'missing VideoCompareConfigPanel CSS section');
    const end = cssSrc.indexOf('/* ==================== 多图合成配乐视频弹窗', start);
    const slice = cssSrc.slice(start, end > start ? end : start + 5000);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.doesNotMatch(slice, /transition:\s*all\b/i);
    assert.equal(slice.includes('·'), false);

    const keys = Object.keys(zhDict).filter((k) => k.startsWith('videoCompare.') || k.startsWith('group.float.compareVideos') || k === 'pill.videoCompareSlowmo');
    assert.ok(keys.length >= 40);
    for (const k of keys) {
      assert.ok(k in enDict, `missing en key ${k}`);
      assert.equal(zhDict[k].includes('·'), false, `zh key ${k} contains middot`);
      assert.equal(enDict[k].includes('·'), false, `en key ${k} contains middot`);
    }
  });
});
