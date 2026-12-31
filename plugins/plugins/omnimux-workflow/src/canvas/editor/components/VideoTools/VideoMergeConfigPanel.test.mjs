import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zh, en } from '../../../i18n/domains/videoTools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

let React;
let createRoot;
let act;

const cssSrc = readFileSync(join(here, '../../../theme/videoTools.css'), 'utf8');
const canvasEditorSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/CanvasEditor.tsx'), 'utf8');
const configPanelSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
const panelSrc = readFileSync(join(here, 'VideoMergeConfigPanel.tsx'), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'VideoMergeConfigPanel.tsx');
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
        name: 'vmerge-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: 'export const AlertCircle=()=>null;export const ArrowDown=()=>null;export const ArrowUp=()=>null;export const Film=()=>null;export const Trash2=()=>null;',
                loader: 'js',
              };
            }
            if (args.path === 'i18n') {
              return { contents: `const D = ${JSON.stringify(dict)}; export const useT = () => (k) => D[k] ?? k;`, loader: 'js' };
            }
            return {
              contents: `
                const fn = (sel) => sel({ nodes: globalThis.__mockMergeNodes || [], edges: globalThis.__mockMergeEdges || [] });
                fn.getState = () => ({
                  nodes: globalThis.__mockMergeNodes || [],
                  edges: globalThis.__mockMergeEdges || [],
                  applyCanvasInputMutation: (m) => {
                    globalThis.__mergeMutations = globalThis.__mergeMutations || [];
                    globalThis.__mergeMutations.push(m);
                    if (m.removeEdgeIds) globalThis.__mockMergeEdges = (globalThis.__mockMergeEdges || []).filter((e) => !m.removeEdgeIds.includes(e.id));
                    if (m.nodePatches) {
                      for (const p of m.nodePatches) {
                        const target = (globalThis.__mockMergeNodes || []).find((n) => n.id === p.nodeId);
                        if (target) target.data = { ...target.data, ...p.data };
                        globalThis.__onMockPatch?.(p.data);
                      }
                    }
                    return { status: 'allowed' };
                  },
                });
                export const useCanvasStore = fn;
              `,
              loader: 'js',
            };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoMergeConfigPanel;
}

describe('VideoMergeConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__mockMergeNodes;
    delete globalThis.__mockMergeEdges;
    delete globalThis.__mergeMutations;
    delete globalThis.__onMockPatch;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('reorders clips, detaches edge on remove with min-2 guard, toggles mode/audio, and submits via onRun', async () => {
    dom = installDom();
    const Panel = await loadPanel('zh');
    globalThis.__mockMergeNodes = [
      { id: 'c1', data: { label: 'A.mp4', duration: 2, dimensions: { width: 640, height: 360 } } },
      { id: 'c2', data: { label: 'B.mp4', duration: 3, dimensions: { width: 640, height: 360 } } },
      { id: 'c3', data: { label: 'C.mp4', duration: 4, dimensions: { width: 640, height: 360 } } },
      { id: 'merge_1', data: {} },
    ];
    globalThis.__mockMergeEdges = [
      { id: 'e1', source: 'c1', target: 'merge_1' },
      { id: 'e2', source: 'c2', target: 'merge_1' },
      { id: 'e3', source: 'c3', target: 'merge_1' },
    ];

    let runs = 0;
    function Harness() {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: 'video_merge',
        sourceVideoNodeIds: ['c1', 'c2', 'c3'],
        sourceVideoPaths: ['/a.mp4', '/b.mp4', '/c.mp4'],
        mergeDraft: { mode: 'auto', keepAudio: true },
      });
      globalThis.__onMockPatch = (patch) => setNd((prev) => ({ ...prev, ...patch }));
      return React.createElement(Panel, {
        nodeId: 'merge_1',
        nodeData: nd,
        busy: false,
        onUpdateNodeData: (patch) => setNd((prev) => ({ ...prev, ...patch })),
        onRun: () => { runs += 1; },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(Harness)); });

    const getNames = () => Array.from(document.querySelectorAll('[data-testid="wf-vmerge-item"] .wf-vmerge-panel__name')).map((el) => el.textContent);
    assert.deepEqual(getNames(), ['A.mp4', 'B.mp4', 'C.mp4']);

    await act(async () => {
      document.querySelectorAll('[data-testid="wf-vmerge-item"]')[1].querySelector('button[aria-label="上移"]').click();
    });
    assert.deepEqual(getNames(), ['B.mp4', 'A.mp4', 'C.mp4']);

    await act(async () => {
      document.querySelectorAll('[data-testid="wf-vmerge-item"]')[2].querySelector('button[aria-label="移除"]').click();
    });
    assert.deepEqual(getNames(), ['B.mp4', 'A.mp4']);
    assert.deepEqual(globalThis.__mergeMutations[0].removeEdgeIds, ['e3']);
    assert.ok(Array.from(document.querySelectorAll('button[aria-label="移除"]')).every((b) => b.disabled));

    await act(async () => {
      Array.from(document.querySelectorAll('.wf-vmerge-panel__seg-btn')).find((b) => b.textContent === '仅无损直拼').click();
      document.querySelector('[data-testid="wf-vmerge-keep-audio"]').click();
    });
    await act(async () => {
      document.querySelector('[data-testid="wf-vmerge-confirm-btn"]').click();
    });
    assert.equal(runs, 1);
  });

  it('blocks auto-mode over-limit duration in English locale', async () => {
    dom = installDom();
    const Panel = await loadPanel('en');
    globalThis.__mockMergeNodes = [
      { id: 'l1', data: { label: 'Long1.mp4', duration: 360 } },
      { id: 'l2', data: { label: 'Long2.mp4', duration: 300 } },
      { id: 'merge_2', data: {} },
    ];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Panel, {
        nodeId: 'merge_2',
        nodeData: {
          materialType: 'video',
          origin: 'video_merge',
          sourceVideoNodeIds: ['l1', 'l2'],
          sourceVideoPaths: ['/l1.mp4', '/l2.mp4'],
          mergeDraft: { mode: 'auto', keepAudio: true },
        },
        busy: false,
        onUpdateNodeData: () => {},
        onRun: () => {},
      }));
    });
    const alertText = document.querySelector('[data-testid="wf-vmerge-alert"]')?.textContent ?? '';
    assert.equal(alertText, en['videoMerge.err.tooLongAuto']);
    assert.equal(/[\u4e00-\u9fff]/.test(alertText), false);
    assert.equal(document.querySelector('[data-testid="wf-vmerge-confirm-btn"]').disabled, true);
  });

  it('retires VideoMergeModal, registers panel, keeps CSS clean without bare hex/rgba/middots/select', () => {
    assert.equal(existsSync(join(here, 'VideoMergeModal.tsx')), false);
    assert.equal(canvasEditorSrc.includes('VideoMergeModal'), false);
    assert.equal(canvasEditorSrc.includes('spawnMergeDraft'), true);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoMergeConfigPanel'"), true);
    assert.equal(panelSrc.includes('registerOriginConfigPanel('), true);
    assert.equal(/<select\b/.test(panelSrc), false);

    const start = cssSrc.indexOf('/* 多选视频拼接底部配置面板 (VideoMergeConfigPanel) */');
    assert.ok(start >= 0, 'missing VideoMergeConfigPanel CSS section');
    const end = cssSrc.indexOf('/* 视频按镜头自动拆段', start);
    const section = cssSrc.slice(start, end > start ? end : start + 4500);
    assert.match(section, /\.wf-vmerge-panel__segmented\s*\{[^}]*--dsw-alias-bg-module-platform/s);
    assert.match(section, /\.wf-vmerge-panel__seg-btn--active\s*\{[^}]*border-color:\s*var\(--dsw-alias-border-l2\)/s);
    assert.match(section, /\.wf-vmerge-panel__submit:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--omnimux-accent-hover/s);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(section), false);
    assert.equal(/\brgba?\(/.test(section), false);
    assert.doesNotMatch(section, /backdrop-filter/i);
    assert.equal(section.includes('·'), false);

    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('videoMerge.'));
    for (const key of zhKeys) {
      assert.ok(key in en, `missing en key ${key}`);
      assert.equal(zh[key].includes('\u00b7'), false);
      assert.equal(en[key].includes('\u00b7'), false);
    }
  });
});
