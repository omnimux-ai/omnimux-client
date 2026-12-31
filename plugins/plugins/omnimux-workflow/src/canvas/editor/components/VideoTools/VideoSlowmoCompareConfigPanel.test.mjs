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
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const configPanelSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
const panelSrc = readFileSync(join(here, 'VideoSlowmoCompareConfigPanel.tsx'), 'utf8');
const originSrc = readFileSync(join(here, 'VideoCompareOriginPanel.tsx'), 'utf8');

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

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

async function loadPanel(locale = 'zh') {
  const dict = locale === 'en' ? enDict : zhDict;
  const entry = join(here, 'VideoSlowmoCompareConfigPanel.tsx');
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
        name: 'slowmo-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return { contents: 'export const AlertCircle=()=>null;export const ArrowUp=()=>null;export const Clock3=()=>null;', loader: 'js' };
            }
            return { contents: `const D = ${JSON.stringify(dict)}; export const useT = () => (k) => D[k] ?? k;`, loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoSlowmoCompareConfigPanel;
}

describe('VideoSlowmoCompareConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('validates interval bounds in English, updates presets, disables while busy, and submits via onRun', async () => {
    dom = installDom();
    const Panel = await loadPanel('en');
    let runs = 0;
    const patches = [];

    function Harness({ busy = false }) {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: 'video_compare',
        compareMode: 'reveal_slowmo',
        sourceVideoDuration: 10,
        sourceVideoDimensions: { width: 1280, height: 720 },
        compareDraft: {
          mode: 'reveal_slowmo',
          revealStartSeconds: 3,
          revealEndSeconds: 5,
          leadInSeconds: 1,
          reactionSeconds: 1,
          frameHoldSeconds: 0.2,
          freezeSeconds: 0.8,
          zoomFactor: 1.25,
          focusX: 0.5,
          focusY: 0.5,
        },
      });
      return React.createElement(Panel, {
        nodeData: nd,
        busy,
        onUpdateNodeData: (patch) => {
          patches.push(patch);
          setNd((prev) => ({ ...prev, ...patch }));
        },
        onRun: () => { runs += 1; },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => { root.render(React.createElement(Harness)); });

    assert.ok(document.querySelector('[data-testid="wf-vslowmo-summary"]').textContent.includes('14.8s'));

    const endInput = document.querySelector('[data-testid="wf-vslowmo-end"]');
    await act(async () => { setInputValue(endInput, '12'); });
    assert.equal(document.querySelector('[data-testid="wf-vslowmo-confirm-btn"]').disabled, true);
    assert.ok(document.querySelector('[data-testid="wf-vslowmo-alert"]').textContent.includes('exceeds source video duration'));

    await act(async () => { setInputValue(endInput, '5.5'); });
    const presets = Array.from(document.querySelectorAll('.wf-vslowmo-panel__preset'));
    await act(async () => { presets.find((b) => b.textContent === '2x').click(); });
    await act(async () => { presets.find((b) => b.textContent === 'None').click(); });
    assert.equal(document.querySelector('[data-testid="wf-vslowmo-confirm-btn"]').disabled, false);

    await act(async () => { document.querySelector('[data-testid="wf-vslowmo-confirm-btn"]').click(); });
    assert.equal(runs, 1);
    assert.equal(patches.at(-1).compareDraft.zoomFactor, 2);
    assert.equal(patches.at(-1).compareDraft.freezeSeconds, 0);
    assert.equal(patches.at(-1).compareDraft.revealEndSeconds, 5.5);

    await act(async () => { root.render(React.createElement(Harness, { busy: true })); });
    for (const el of document.querySelectorAll('button, input')) assert.equal(el.disabled, true);
    await act(async () => { document.querySelector('[data-testid="wf-vslowmo-confirm-btn"]').click(); });
    assert.equal(runs, 1);
  });

  it('retires VideoSlowmoCompareModal, registers VideoCompareOriginPanel, and keeps CSS clean without raw colors/middots/select', () => {
    assert.equal(existsSync(join(here, 'VideoSlowmoCompareModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoSlowmoCompareModal'), false);
    assert.equal(materialNodeSrc.includes('slowmoCompareOpen'), false);
    assert.equal(materialNodeSrc.includes('spawnRevealSlowmoDraft'), true);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoCompareOriginPanel'"), true);
    assert.equal(originSrc.includes('registerOriginConfigPanel('), true);
    assert.equal(originSrc.includes('VIDEO_COMPARE_ORIGIN'), true);
    assert.equal(/<select\b/.test(panelSrc), false);
    assert.equal(cssSrc.includes('.wf-vcompare-dialog'), true, 'preserve dual compare modal CSS until PR 2-5');

    const start = cssSrc.indexOf('/* 单视频慢放对比底部配置面板 (VideoSlowmoCompareConfigPanel) */');
    assert.ok(start >= 0, 'missing VideoSlowmoCompareConfigPanel CSS section');
    const end = cssSrc.indexOf('/* ==================== 多图合成配乐视频弹窗', start);
    const slice = cssSrc.slice(start, end > start ? end : start + 4500);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.equal(slice.includes('·'), false);
  });
});
