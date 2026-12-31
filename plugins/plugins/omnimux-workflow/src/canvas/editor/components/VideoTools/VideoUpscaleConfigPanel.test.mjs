import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { managedVideoLinePricingFingerprint } from '../../../../shared/validation/managedVideoExecution.ts';
import { en as videoToolsEn, zh as videoToolsZh } from '../../../i18n/domains/videoTools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const configPanelSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
const panelSrc = readFileSync(join(here, 'VideoUpscaleConfigPanel.tsx'), 'utf8');
const imageUpscalePanelSrc = readFileSync(
  join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/specialPanels/ImageUpscaleConfigPanel.tsx'),
  'utf8',
);

const GROUP_PRO = {
  id: 'line-upscale-pro',
  label: 'Pro Line',
  default: true,
  enabled: true,
  isAvailable: true,
  sourceType: 'official',
  effectiveVersion: 'v1',
  pricing: { unit: 'second', amount: 0.05 },
  effectiveOperations: [
    {
      id: 'video_upscale',
      listed: true,
      output: { type: 'video' },
      inputs: [{ slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
      parameters: {
        resolution: {
          options: [
            { value: '1080p', label: '1080P' },
            { value: '4k', label: '4K' },
          ],
        },
        resolutionLimit: { type: 'integer', range: { min: 360, max: 2160 } },
        enhanceStyle: {
          options: [
            { value: 'hd', label: 'HD' },
            { value: 'natural', label: 'Natural' },
          ],
        },
        scene: {
          options: [
            { value: 'common', label: 'Common' },
            { value: 'short_series', label: 'Short series' },
          ],
        },
        bitrateLevel: {
          options: [
            { value: 'medium', label: 'Medium' },
            { value: 'high', label: 'High' },
          ],
        },
        fps: { type: 'integer', range: { min: 24, max: 60 } },
        bitrate: { type: 'integer', range: { min: 1000, max: 50000 } },
      },
    },
  ],
};

const GROUP_LITE = {
  id: 'line-upscale-lite',
  label: 'Lite Line',
  default: true,
  enabled: true,
  isAvailable: true,
  sourceType: 'official',
  effectiveVersion: 'v1',
  pricing: { unit: 'second', amount: 0.02 },
  effectiveOperations: [
    {
      id: 'video_upscale',
      listed: true,
      output: { type: 'video' },
      inputs: [{ slot: 'source_videos', type: 'video', role: 'source', min: 1, max: 1 }],
      parameters: {
        resolution: {
          options: [{ value: '1080p', label: '1080P' }],
        },
      },
    },
  ],
};

const CATALOG = {
  models: [
    {
      id: 'upscale-pro',
      label: 'Upscale Pro',
      selectable: true,
      visible: true,
      executionStatus: 'live',
      effectiveVideoVersion: 'v1',
      channelGroups: [GROUP_PRO],
    },
    {
      id: 'upscale-lite',
      label: 'Upscale Lite',
      selectable: true,
      visible: true,
      executionStatus: 'live',
      effectiveVideoVersion: 'v1',
      channelGroups: [GROUP_LITE],
    },
  ],
};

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
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadPanel() {
  const entry = join(here, 'VideoUpscaleConfigPanel.tsx');
  const videoToolsDict = join(pkgRoot, 'src/canvas/i18n/domains/videoTools.ts');
  const i18nStub = `
    import { zh } from ${JSON.stringify(videoToolsDict)};
    export const useT = () => (key) => (key in zh ? zh[key] : key);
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
        name: 'upscale-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: [
                  'export const ArrowUp = () => null;',
                  'export const Check = () => null;',
                  'export const ChevronDown = () => null;',
                  'export const Maximize2 = () => null;',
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
  return mod.exports.VideoUpscaleConfigPanel;
}

function fireControlChange(el, value) {
  // React 19 + JSDOM controlled input/select updates do not reliably trigger synthetic onChange via prototype setter;
  // invoke bound React handler directly to exercise controlled state commits.
  const reactPropsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
  assert.ok(reactPropsKey, 'missing react props on control');
  el[reactPropsKey].onChange({ target: { value } });
}

function mountControlled(Panel, { catalog, initialParams, execBusy = false, isSubmitting = false }) {
  const updates = [];
  let generateCount = 0;
  function Harness() {
    const [nodeData, setNodeData] = React.useState({
      label: 'Test',
      materialType: 'video',
      origin: 'video_hd_upscale',
      params: initialParams,
    });
    return React.createElement(Panel, {
      nodeData,
      catalog,
      execBusy,
      isSubmitting,
      onUpdateNodeData: (patch) => {
        updates.push(patch);
        setNodeData((prev) => ({ ...prev, ...patch }));
      },
      onGenerate: () => {
        generateCount += 1;
      },
    });
  }
  const root = createRoot(document.getElementById('root'));
  act(() => {
    root.render(React.createElement(Harness));
  });
  return {
    root,
    updates,
    getGenerateCount: () => generateCount,
  };
}

describe('VideoUpscaleConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('renders live managed schema, commits params with videoLineQuote, enforces mutual exclusion, prunes on model switch, and validates ranges', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const mounted = mountControlled(Panel, {
      catalog: CATALOG,
      initialParams: {
        model: 'upscale-pro',
        operation: 'video_upscale',
        resolution: '1080p',
        enhanceStyle: 'hd',
        bitrateLevel: 'high',
      },
    });
    root = mounted.root;

    const region = document.querySelector('[data-video-upscale-panel="true"]');
    assert.ok(region);
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.getAttribute('aria-label'), videoToolsZh['videoUpscale.title']);
    assert.equal(document.querySelector('[data-video-upscale-res="1080p"]').getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelector('[data-video-upscale-style="hd"]').getAttribute('aria-pressed'), 'true');

    // Verify unique generated IDs are wired to labels and trigger exposes CustomSelect listbox contract.
    const modelTrigger = document.querySelector('[data-video-upscale-model-select="true"]');
    assert.equal(modelTrigger.tagName, 'BUTTON');
    assert.equal(modelTrigger.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(modelTrigger.getAttribute('aria-expanded'), 'false');
    assert.equal(modelTrigger.id.startsWith('wf-upscale-panel-'), false);
    assert.ok(document.querySelector(`label[for="${modelTrigger.id}"]`));
    assert.equal(document.querySelector('select'), null);

    // Click 4K -> updates resolution & canonical routing including videoLineQuote.
    await act(async () => {
      document.querySelector('[data-video-upscale-res="4k"]').click();
    });
    const after4k = mounted.updates.at(-1).params;
    assert.equal(after4k.resolution, '4k');
    assert.equal(after4k.resolutionLimit, undefined);
    assert.equal(after4k.operation, 'video_upscale');
    assert.deepEqual(after4k.routing, {
      strategy: 'auto',
      channelGroupId: 'line-upscale-pro',
      allowedGroups: ['line-upscale-pro'],
      sourceType: 'official',
      videoLineQuote: managedVideoLinePricingFingerprint(GROUP_PRO),
    });

    // Enter resolutionLimit -> clears resolution (mutual exclusion).
    const limitInput = document.querySelector('[data-video-upscale-limit="true"]');
    await act(async () => {
      fireControlChange(limitInput, '1080');
    });
    const afterLimit = mounted.updates.at(-1).params;
    assert.equal(afterLimit.resolutionLimit, 1080);
    assert.equal(afterLimit.resolution, undefined);

    // Click resolution chip again -> clears resolutionLimit.
    await act(async () => {
      document.querySelector('[data-video-upscale-res="1080p"]').click();
    });
    assert.equal(mounted.updates.at(-1).params.resolution, '1080p');
    assert.equal(mounted.updates.at(-1).params.resolutionLimit, undefined);

    // Invalid non-integer / out-of-range fps -> renders error banner & disables submit.
    const fpsInput = document.querySelector('[data-video-upscale-fps="true"]');
    const submitBtn = document.querySelector('[data-video-upscale-submit="true"]');
    await act(async () => {
      fireControlChange(fpsInput, '29.5');
    });
    assert.ok(document.querySelector('[data-video-upscale-error="true"]'));
    assert.equal(submitBtn.disabled, true);

    await act(async () => {
      fireControlChange(fpsInput, '999');
    });
    assert.ok(document.querySelector('[data-video-upscale-error="true"]').textContent.includes('24 - 60'));
    assert.equal(submitBtn.disabled, true);

    // Switch to lite model via CustomSelect listbox (ArrowDown open, Escape close, click option).
    await act(async () => {
      modelTrigger.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    assert.equal(modelTrigger.getAttribute('aria-expanded'), 'true');
    assert.ok(document.querySelector('.wf-custom-select-dropdown'));
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(modelTrigger.getAttribute('aria-expanded'), 'false');
    assert.equal(document.querySelector('.wf-custom-select-dropdown'), null);

    await act(async () => {
      modelTrigger.click();
    });
    const liteOption = [...document.querySelectorAll('.wf-custom-select-dropdown [role="option"]')]
      .find((el) => el.textContent.includes('Upscale Lite'));
    assert.ok(liteOption, 'expected Upscale Lite option in open CustomSelect dropdown');
    await act(async () => {
      liteOption.click();
    });
    assert.equal(document.querySelector('.wf-custom-select-dropdown'), null);
    const afterSwitch = mounted.updates.at(-1).params;
    assert.equal(afterSwitch.model, 'upscale-lite');
    assert.equal(afterSwitch.resolution, '1080p');
    assert.equal(afterSwitch.enhanceStyle, undefined);
    assert.equal(afterSwitch.bitrateLevel, undefined);
    assert.equal(afterSwitch.fps, undefined);
    assert.deepEqual(afterSwitch.routing, {
      strategy: 'auto',
      channelGroupId: 'line-upscale-lite',
      allowedGroups: ['line-upscale-lite'],
      sourceType: 'official',
      videoLineQuote: managedVideoLinePricingFingerprint(GROUP_LITE),
    });
    assert.equal(document.querySelector('[data-video-upscale-error="true"]'), null);
    assert.equal(submitBtn.disabled, false);

    // Submit invokes onGenerate and exposes accurate runGenerate label.
    assert.equal(submitBtn.getAttribute('aria-label'), videoToolsZh['videoUpscale.runGenerate']);
    assert.equal(submitBtn.getAttribute('title'), videoToolsZh['videoUpscale.runGenerate']);
    await act(async () => {
      submitBtn.click();
    });
    assert.equal(mounted.getGenerateCount(), 1);
  });

  it('blocks silent fallback when storedModelId is deprecated and re-enables only after explicit reselection', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const mounted = mountControlled(Panel, {
      catalog: CATALOG,
      initialParams: {
        model: 'deprecated-model-id',
        operation: 'video_upscale',
        resolution: '4k',
      },
    });
    root = mounted.root;

    const modelTrigger = document.querySelector('[data-video-upscale-model-select="true"]');
    const submitBtn = document.querySelector('[data-video-upscale-submit="true"]');
    assert.ok(document.querySelector('[data-video-upscale-stale-model="true"]'));
    assert.ok(modelTrigger.textContent.includes(videoToolsZh['videoUpscale.selectModelPlaceholder']));
    assert.equal(submitBtn.disabled, true);
    assert.equal(document.querySelector('[data-video-upscale-res="1080p"]'), null);

    await act(async () => {
      submitBtn.click();
    });
    assert.equal(mounted.getGenerateCount(), 0);

    await act(async () => {
      modelTrigger.click();
    });
    const proOption = [...document.querySelectorAll('.wf-custom-select-dropdown [role="option"]')]
      .find((el) => el.textContent.includes('Upscale Pro'));
    assert.ok(proOption, 'expected Upscale Pro option in open CustomSelect dropdown');
    await act(async () => {
      proOption.click();
    });
    assert.equal(document.querySelector('[data-video-upscale-stale-model="true"]'), null);
    assert.equal(mounted.updates.at(-1).params.model, 'upscale-pro');
    assert.equal(submitBtn.disabled, false);
  });

  it('shows unavailable alert when catalog has no live video_upscale models and disables all controls while busy', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const emptyMounted = mountControlled(Panel, {
      catalog: { models: [] },
      initialParams: { operation: 'video_upscale' },
    });
    root = emptyMounted.root;
    assert.ok(document.querySelector('[data-video-upscale-unavailable="true"]'));
    assert.equal(document.querySelector('[data-video-upscale-submit="true"]').disabled, true);
    act(() => root.unmount());

    const busyMounted = mountControlled(Panel, {
      catalog: CATALOG,
      execBusy: true,
      initialParams: { model: 'upscale-pro', operation: 'video_upscale', resolution: '1080p' },
    });
    root = busyMounted.root;
    assert.equal(document.querySelector('[data-video-upscale-model-select="true"]').disabled, true);
    assert.equal(document.querySelector('[data-video-upscale-submit="true"]').disabled, true);
    for (const el of document.querySelectorAll('button, input, select')) {
      assert.equal(el.disabled, true);
    }
  });

  it('retires VideoUpscaleModal, preserves shared VideoRetimeModal CSS, and stays free of raw colors or middots', () => {
    assert.equal(existsSync(join(here, 'VideoUpscaleModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoUpscaleModal'), false);
    assert.equal(materialNodeSrc.includes('videoUpscaleOpen'), false);
    assert.equal(materialNodeSrc.includes('spawnUpscaleDraft'), true);
    assert.equal(materialNodeSrc.includes('<VideoUpscaleConfigPanel'), false);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoUpscaleConfigPanel'"), true);
    assert.equal(configPanelSrc.includes('props.catalog ?? getCachedCatalog()'), true);
    assert.equal(panelSrc.includes('registerOriginConfigPanel('), true);
    assert.equal(panelSrc.includes('origin: VIDEO_HD_UPSCALE_ORIGIN'), true);
    assert.equal(panelSrc.includes('CustomSelect'), true);
    assert.equal(/<select\b/.test(panelSrc), false);
    assert.equal(imageUpscalePanelSrc.includes('CustomSelect'), true);
    assert.equal(/<select\b/.test(imageUpscalePanelSrc), false);
    assert.match(cssSrc, /\.wf-custom-select-trigger\.wf-video-upscale-panel__select\s*\{[^}]*border-radius:\s*var\(--dsw-radius-md,\s*12px\)/s);
    assert.match(cssSrc, /\.wf-custom-select-trigger\.wf-video-upscale-panel__select\s*\{[^}]*font-size:\s*13px;/s);

    assert.equal(cssSrc.includes('.wf-video-upscale-source'), true);
    assert.equal(cssSrc.includes('.wf-video-upscale-panel'), true);

    const start = cssSrc.indexOf('/* 视频高清放大底部配置面板');
    assert.ok(start >= 0, 'missing upscale panel css section');
    const end = cssSrc.indexOf('/* 视频智能抠像内联条', start);
    const block = cssSrc.slice(start, end > start ? end : start + 4500);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
    assert.equal(/rgba?\(/.test(block), false);
    assert.equal(block.includes('·'), false);

    for (const [dictName, dict] of [['zh', videoToolsZh], ['en', videoToolsEn]]) {
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('videoUpscale.')) {
          assert.equal(String(v).includes('·'), false, `${dictName}:${k} must not contain middot`);
        }
      }
    }
  });
});
