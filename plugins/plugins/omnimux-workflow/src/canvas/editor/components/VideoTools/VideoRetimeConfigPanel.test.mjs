import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { en as videoToolsEn, zh as videoToolsZh } from '../../../i18n/domains/videoTools.ts';
import { VIDEO_RETIME_ORIGIN } from '../../utils/planVideoRetimeDownstream.ts';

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
const panelSrc = readFileSync(join(here, 'VideoRetimeConfigPanel.tsx'), 'utf8');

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

function setInputValue(el, value) {
  const proto = window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(el, String(value));
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
}

async function loadPanel() {
  const entry = join(here, 'VideoRetimeConfigPanel.tsx');
  const videoToolsDict = join(pkgRoot, 'src/canvas/i18n/domains/videoTools.ts');
  const i18nStub = `
    import { zh } from ${JSON.stringify(videoToolsDict)};
    export const useT = () => (key) => {
      if (!(key in zh)) throw new Error('Missing i18n key: ' + key);
      return zh[key];
    };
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
        name: 'retime-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: [
                  'export const ArrowUp = () => null;',
                  'export const Gauge = () => null;',
                ].join('\n'),
                loader: 'js',
              };
            }
            return { contents: i18nStub, loader: 'js', resolveDir: pkgRoot };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoRetimeConfigPanel;
}

describe('VideoRetimeConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('switches mode automatically on preset change, honors manual override, toggles keepAudio, and submits', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const patches = [];
    let runs = 0;

    function Harness({ busy = false }) {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: VIDEO_RETIME_ORIGIN,
        sourceVideoDuration: 4,
        sourceVideoDimensions: { width: 1280, height: 720 },
        retimeDraft: { speed: 0.5, mode: 'smooth', keepAudio: true },
        retimeManualMode: false,
      });
      return React.createElement(Panel, {
        nodeData: nd,
        busy,
        onUpdateNodeData: (patch) => {
          patches.push(patch);
          setNd((prev) => ({ ...prev, ...patch }));
        },
        onRun: () => {
          runs += 1;
        },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Harness));
    });

    const region = document.querySelector('[data-video-retime-panel="true"]');
    assert.ok(region);
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.textContent.includes('·'), false);
    assert.equal(document.querySelector('[data-testid="wf-video-retime-duration"]').textContent, '1280×720  4.0s → 8.0s');

    const tabs = () => Array.from(document.querySelectorAll('[role="tab"]'));
    assert.equal(tabs()[0].getAttribute('aria-selected'), 'true');

    const preset2x = Array.from(document.querySelectorAll('.wf-video-retime-panel__preset')).find((b) => b.textContent === '2x');
    await act(async () => { preset2x.click(); });
    assert.equal(tabs()[1].getAttribute('aria-selected'), 'true');
    assert.equal(document.querySelector('[data-testid="wf-video-retime-duration"]').textContent, '1280×720  4.0s → 2.0s');

    // Manual override stays sticky when switching speed again.
    await act(async () => { tabs()[0].click(); });
    const preset3x = Array.from(document.querySelectorAll('.wf-video-retime-panel__preset')).find((b) => b.textContent === '3x');
    await act(async () => { preset3x.click(); });
    assert.equal(tabs()[0].getAttribute('aria-selected'), 'true');

    const keepAudioSwitch = document.querySelector('[data-testid="wf-video-retime-keep-audio"]');
    assert.equal(keepAudioSwitch.getAttribute('aria-checked'), 'true');
    await act(async () => { keepAudioSwitch.click(); });
    assert.equal(keepAudioSwitch.getAttribute('aria-checked'), 'false');

    await act(async () => {
      document.querySelector('[data-testid="wf-video-retime-submit"]').click();
    });
    assert.equal(runs, 1);
    assert.deepEqual(patches.at(-1), {
      retimeDraft: { speed: 3, mode: 'smooth', keepAudio: false },
      retimeManualMode: true,
    });

    await act(async () => {
      root.render(React.createElement(Harness, { busy: true }));
    });
    for (const el of document.querySelectorAll('button, input')) {
      assert.equal(el.disabled, true);
    }
    await act(async () => {
      document.querySelector('[data-testid="wf-video-retime-submit"]').click();
    });
    assert.equal(runs, 1);
  });

  it('disables submit and shows inline alert when projected duration exceeds 600s or input is blank/noop', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    let runs = 0;

    function Harness() {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: VIDEO_RETIME_ORIGIN,
        sourceVideoDuration: 300,
        retimeDraft: { speed: 0.5, mode: 'smooth', keepAudio: true },
        retimeManualMode: false,
      });
      return React.createElement(Panel, {
        nodeData: nd,
        busy: false,
        onUpdateNodeData: (patch) => setNd((prev) => ({ ...prev, ...patch })),
        onRun: () => { runs += 1; },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Harness));
    });

    const preset025 = Array.from(document.querySelectorAll('.wf-video-retime-panel__preset')).find((b) => b.textContent === '0.25x');
    await act(async () => { preset025.click(); });
    assert.equal(document.querySelector('[data-testid="wf-video-retime-submit"]').disabled, true);
    assert.ok(document.querySelector('[data-testid="wf-video-retime-alert"]').textContent.includes('600s'));

    const numInput = document.querySelector('[data-testid="wf-video-retime-num-input"]');
    await act(async () => { setInputValue(numInput, '1'); });
    assert.equal(document.querySelector('[data-testid="wf-video-retime-submit"]').disabled, true);
    const noopAlert = document.querySelector('[data-testid="wf-video-retime-alert"]')?.textContent; assert.ok(noopAlert?.includes('1x'), 'expected 1x alert, got: ' + noopAlert);

    await act(async () => { setInputValue(numInput, ''); });
    assert.equal(document.querySelector('[data-testid="wf-video-retime-submit"]').disabled, true);
    assert.ok(document.querySelector('[data-testid="wf-video-retime-alert"]').textContent.includes('0.25x'));

    await act(async () => {
      document.querySelector('[data-testid="wf-video-retime-submit"]').click();
    });
    assert.equal(runs, 0);
  });

  it('retires VideoRetimeModal, preserves shared upscale CSS, avoids native select/raw colors/middots', () => {
    assert.equal(existsSync(join(here, 'VideoRetimeModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoRetimeModal'), false);
    assert.equal(materialNodeSrc.includes('videoRetimeOpen'), false);
    assert.equal(materialNodeSrc.includes('spawnRetimeDraft'), true);
    assert.equal(materialNodeSrc.includes('nodeData.origin === VIDEO_RETIME_ORIGIN'), true);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoRetimeConfigPanel'"), true);
    assert.equal(panelSrc.includes('registerOriginConfigPanel('), true);
    assert.equal(panelSrc.includes('origin: VIDEO_RETIME_ORIGIN'), true);
    assert.equal(/<select\b/.test(panelSrc), false);
    assert.equal(cssSrc.includes('.wf-video-upscale-source'), true);

    const start = cssSrc.indexOf('/* 视频变速慢放底部配置面板 (VideoRetimeConfigPanel) */');
    assert.ok(start >= 0, 'missing VideoRetimeConfigPanel CSS section');
    const end = cssSrc.indexOf('/* ==================== 多选视频拼接弹窗', start);
    const slice = cssSrc.slice(start, end > start ? end : start + 4500);
    assert.match(slice, /\.wf-video-retime-panel__num-input[\s\S]*?box-sizing:\s*border-box/);
    assert.match(slice, /--omnimux-accent-container/);
    assert.match(slice, /--omnimux-accent-on-container/);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.equal(slice.includes('·'), false);

    for (const [dictName, dict] of [['zh', videoToolsZh], ['en', videoToolsEn]]) {
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('videoRetime.')) {
          assert.equal(String(v).includes('·'), false, `${dictName}:${k} must not contain middot`);
        }
      }
    }
  });
});
