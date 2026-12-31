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
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const configPanelSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
const panelSrc = readFileSync(join(here, 'VideoSceneSplitConfigPanel.tsx'), 'utf8');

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

async function loadPanel(locale = 'zh', detectImplCode = null) {
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'VideoSceneSplitConfigPanel.tsx');
  const defaultDetect = `
    async (wsId, payload) => {
      globalThis.__detectCalls = globalThis.__detectCalls || [];
      globalThis.__detectCalls.push({ wsId, payload });
      const shots = payload.sensitivity === 'high'
        ? [
            { index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 },
            { index: 2, startSeconds: 2, endSeconds: 4, durationSeconds: 2 },
            { index: 3, startSeconds: 4, endSeconds: 6, durationSeconds: 2 },
          ]
        : [
            { index: 1, startSeconds: 0, endSeconds: 3, durationSeconds: 3 },
            { index: 2, startSeconds: 3, endSeconds: 6, durationSeconds: 3 },
          ];
      return { ok: true, body: { data: { shots, durationSeconds: 6, width: 1280, height: 720 } } };
    }
  `;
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
        name: 'vsplit-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /bridge\/apiClient/ }, () => ({ path: 'api', namespace: 'stub' }));
          build.onResolve({ filter: /CanvasRuntimeContext/ }, () => ({ path: 'ctx', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: 'export const AlertCircle=()=>null;export const ArrowUp=()=>null;export const Loader2=()=>null;export const RefreshCw=()=>null;export const Scissors=()=>null;',
                loader: 'js',
              };
            }
            if (args.path === 'i18n') {
              return { contents: `const D = ${JSON.stringify(dict)}; export const useT = () => (k) => D[k] ?? k;`, loader: 'js' };
            }
            if (args.path === 'api') {
              return { contents: `export const detectVideoScenes = ${detectImplCode ?? defaultDetect};`, loader: 'js' };
            }
            if (args.path === 'ctx') {
              return { contents: 'export const useCanvasRuntime = () => ({ workspaceId: "ws_1" });', loader: 'js' };
            }
            return {
              contents: `
                export const useCanvasStore = {
                  getState: () => ({
                    nodes: globalThis.__mockNodes || [],
                    applyCanvasInputMutation: (m) => {
                      globalThis.__mutations = globalThis.__mutations || [];
                      globalThis.__mutations.push(m);
                      return { status: 'allowed' };
                    },
                  }),
                };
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
  return mod.exports.VideoSceneSplitConfigPanel;
}

describe('VideoSceneSplitConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__detectCalls;
    delete globalThis.__mutations;
    delete globalThis.__mockNodes;
    delete globalThis.__pendingResolvers;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('auto-detects shots, re-detects on sensitivity change, preserves unchecked selection across merge, toggles keepAudio, and submits', async () => {
    dom = installDom();
    globalThis.__mockNodes = [{ id: 'draft_1', data: {} }];
    const Panel = await loadPanel('zh');
    const patches = [];
    let runs = 0;
    root = createRoot(document.getElementById('root'));

    await act(async () => {
      root.render(React.createElement(Panel, {
        nodeId: 'draft_1',
        workspaceId: 'ws_1',
        nodeData: {
          materialType: 'video',
          origin: 'video_scene_split_draft',
          sourceVideoNodeId: 'vid_1',
          sourceVideoPath: '/ws/a.mp4',
          sourceVideoDuration: 6,
        },
        busy: false,
        onUpdateNodeData: (p) => patches.push(p),
        onRun: () => { runs += 1; },
      }));
    });
    assert.equal(document.querySelectorAll('[data-testid="wf-vsplit-item"]').length, 2);

    const highBtn = Array.from(document.querySelectorAll('.wf-vsplit-panel__seg-btn')).find((b) => b.textContent === '灵敏');
    await act(async () => { highBtn.click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-vsplit-item"]').length, 3);

    // Uncheck shot 1, merge shot 3 into shot 2 -> shot 1 remains unchecked
    const checkboxes = () => Array.from(document.querySelectorAll('[data-testid="wf-vsplit-item"] input[type="checkbox"]'));
    await act(async () => { checkboxes()[0].click(); });
    assert.equal(checkboxes()[0].checked, false);
    const mergeBtns = Array.from(document.querySelectorAll('.wf-vsplit-panel__item .wf-vsplit-panel__ghost-btn'));
    await act(async () => { mergeBtns[1].click(); });
    assert.equal(document.querySelectorAll('[data-testid="wf-vsplit-item"]').length, 2);
    assert.equal(checkboxes()[0].checked, false);
    assert.equal(checkboxes()[1].checked, true);

    await act(async () => { document.querySelector('[data-testid="wf-vsplit-keep-audio"]').click(); });
    await act(async () => { document.querySelector('[data-testid="wf-vsplit-confirm-btn"]').click(); });
    assert.equal(runs, 1);
    const finalPatch = globalThis.__mutations.at(-1).nodePatches[0].data;
    assert.equal(finalPatch.sceneSplitKeepAudio, false);
    assert.equal(finalPatch.sceneSplitSelectedSegments.length, 1);
    assert.equal(finalPatch.sceneSplitSelectedSegments[0].index, 2);
  });

  it('rejects remote videoPath, shows English over-20-clips error, and aborts stale detect responses', async () => {
    dom = installDom();
    const Over20Panel = await loadPanel(
      'en',
      `async () => ({ ok: true, body: { data: { shots: Array.from({ length: 21 }, (_, i) => ({ index: i + 1, startSeconds: i, endSeconds: i + 1, durationSeconds: 1 })), durationSeconds: 21 } } })`,
    );
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Over20Panel, {
        nodeId: 'd1',
        workspaceId: 'ws_1',
        nodeData: { materialType: 'video', origin: 'video_scene_split_draft', sourceVideoNodeId: 'v1', sourceVideoPath: 'https://example.com/a.mp4' },
        busy: false,
        onUpdateNodeData: () => {},
        onRun: () => {},
      }));
    });
    assert.equal(document.querySelector('[data-testid="wf-vsplit-error"]').textContent, en['videoSceneSplit.noVideo']);

    await act(async () => {
      root.render(React.createElement(Over20Panel, {
        nodeId: 'd2',
        workspaceId: 'ws_1',
        nodeData: { materialType: 'video', origin: 'video_scene_split_draft', sourceVideoNodeId: 'v1', sourceVideoPath: '/a.mp4' },
        busy: false,
        onUpdateNodeData: () => {},
        onRun: () => {},
      }));
    });
    await act(async () => {
      document.querySelector('.wf-vsplit-panel__head .wf-vsplit-panel__ghost-btn').click();
    });
    assert.equal(document.querySelector('[data-testid="wf-vsplit-confirm-btn"]').disabled, true);
    assert.equal(document.querySelector('[data-testid="wf-vsplit-alert"]').textContent, en['videoSceneSplit.err.tooManyClips']);

    // Localize server error code in English and verify AbortSignal
    globalThis.__pendingResolvers = [];
    const ErrPanel = await loadPanel(
      'en',
      `async (_ws, _p, signal) => { globalThis.__pendingResolvers.push(signal); return { ok: false, body: { error: 'ffmpeg-missing' } }; }`,
    );
    await act(async () => {
      root.render(React.createElement(ErrPanel, {
        nodeId: 'd3',
        workspaceId: 'ws_1',
        nodeData: { materialType: 'video', origin: 'video_scene_split_draft', sourceVideoNodeId: 'v1', sourceVideoPath: '/b.mp4' },
        busy: false,
        onUpdateNodeData: () => {},
        onRun: () => {},
      }));
    });
    const errText = document.querySelector('[data-testid="wf-vsplit-error"]')?.textContent ?? '';
    assert.equal(errText, en['videoSceneSplit.errCode.ffmpegMissing']);
    assert.equal(/[\u4e00-\u9fff]/.test(errText), false);
    assert.ok(globalThis.__pendingResolvers.length >= 1);
  });

  it('retires VideoSceneSplitModal, registers draft origin, and keeps CSS/i18n clean without middots or native select', () => {
    assert.equal(existsSync(join(here, 'VideoSceneSplitModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoSceneSplitModal'), false);
    assert.equal(materialNodeSrc.includes('videoSceneSplitOpen'), false);
    assert.equal(materialNodeSrc.includes('spawnSceneSplitDraft'), true);
    assert.equal(materialNodeSrc.includes('executeSceneSplitFromDraft'), true);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoSceneSplitConfigPanel'"), true);
    assert.equal(panelSrc.includes('registerOriginConfigPanel('), true);
    assert.equal(panelSrc.includes('VIDEO_SCENE_SPLIT_DRAFT_ORIGIN'), true);
    assert.equal(/<select\b/.test(panelSrc), false);

    const start = cssSrc.indexOf('/* 视频按镜头自动拆段底部配置面板 (VideoSceneSplitConfigPanel) */');
    assert.ok(start >= 0, 'missing VideoSceneSplitConfigPanel CSS section');
    const end = cssSrc.indexOf('/* ==================== 对口型快捷创建弹窗', start);
    const section = cssSrc.slice(start, end > start ? end : start + 5000);
    assert.match(section, /\.wf-vsplit-panel__segmented\s*\{[^}]*--dsw-alias-bg-module-platform/s);
    assert.match(section, /\.wf-vsplit-panel__seg-btn--active\s*\{[^}]*border-color:\s*var\(--dsw-alias-border-l2\)/s);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(section), false);
    assert.equal(/\brgba?\(/.test(section), false);
    assert.doesNotMatch(section, /backdrop-filter/i);
    assert.equal(section.includes('·'), false);

    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('videoSceneSplit.'));
    assert.ok(zhKeys.length >= 28);
    for (const key of zhKeys) {
      assert.ok(key in en, `missing en key ${key}`);
      assert.equal(zh[key].includes('\u00b7'), false);
      assert.equal(en[key].includes('\u00b7'), false);
    }
  });
});
