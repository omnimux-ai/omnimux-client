/**
 * Interactive JSDOM and contract tests for Phase 2A:
 * videoFilmstripExtractor, darkroom VideoRangeScrubber, single-row VideoTrimBar,
 * and non-darkroom VideoReshootConfigPanel scrubber regression.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_ROOT = join(here, '..');
const pluginRequire = createRequire(join(WORKFLOW_ROOT, 'package.json'));
const { JSDOM } = pluginRequire('jsdom');
const esbuild = pluginRequire('esbuild');

const readRel = (rel) => readFileSync(join(WORKFLOW_ROOT, rel), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.HTMLInputElement = window.HTMLInputElement;
  globalThis.Element = window.Element;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;
  globalThis.PointerEvent = window.PointerEvent ?? window.MouseEvent;
  globalThis.KeyboardEvent = window.KeyboardEvent;
  globalThis.FocusEvent = window.FocusEvent;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return window;
}

async function bundleTrimModule() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-trim-p2a-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        `export { VideoTrimBar } from './src/canvas/editor/components/VideoTools/VideoTrimBar.tsx';`,
        `export { VideoRangeScrubber } from './src/canvas/editor/components/VideoTools/VideoRangeScrubber.tsx';`,
        `export { VideoReshootConfigPanel } from './src/canvas/editor/components/VideoTools/VideoReshootConfigPanel.tsx';`,
        `export {`,
        `  DEFAULT_FILMSTRIP_FRAME_COUNT,`,
        `  MAX_FILMSTRIP_CACHE_ENTRIES,`,
        `  computeFilmstripTimestamps,`,
        `  buildFilmstripCacheKey,`,
        `  getCachedFilmstrip,`,
        `  setCachedFilmstrip,`,
        `  clearFilmstripCacheForTest,`,
        `  extractVideoFilmstripFrames,`,
        `} from './src/canvas/editor/components/VideoTools/videoFilmstripExtractor.ts';`,
        `export { setLocale } from './src/canvas/i18n/index.ts';`,
      ].join('\n'),
      resolveDir: WORKFLOW_ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    outfile,
    logLevel: 'silent',
    plugins: [{
      name: 'trim-p2a-stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons' }));
        build.onResolve({ filter: /^react(-dom(\/client)?|\/jsx-runtime)?$/ }, (args) => ({ path: args.path, namespace: 'stub-react' }));
        build.onLoad({ filter: /./, namespace: 'stub-icons' }, () => ({
          contents: [
            `const React = require('react');`,
            `const icon = (name) => function StubIcon(props) { return React.createElement('span', { 'data-icon': name, className: props.className, 'aria-hidden': props['aria-hidden'] }); };`,
            `export const Check = icon('Check');`,
            `export const Hash = icon('Hash');`,
            `export const Loader2 = icon('Loader2');`,
            `export const ArrowUp = icon('ArrowUp');`,
            `export const RefreshCw = icon('RefreshCw');`,
            `export const Volume2 = icon('Volume2');`,
            `export const VolumeX = icon('VolumeX');`,
            `export const X = icon('X');`,
          ].join('\n'),
          loader: 'js',
        }));
        build.onLoad({ filter: /./, namespace: 'stub-react' }, (args) => {
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfTrimDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfTrimDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfTrimDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfTrimDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

test('filmstrip pure helpers compute timestamps, enforce LRU bound, and fall back safely in JSDOM', async () => {
  installDom();
  const React = pluginRequire('react');
  globalThis.__wfTrimDeps = {
    react: React,
    reactDom: pluginRequire('react-dom'),
    reactDomClient: pluginRequire('react-dom/client'),
    jsxRuntime: pluginRequire('react/jsx-runtime'),
  };
  const { tmpDir, outfile } = await bundleTrimModule();
  try {
    const mod = createRequire(import.meta.url)(outfile);
    const {
      DEFAULT_FILMSTRIP_FRAME_COUNT,
      MAX_FILMSTRIP_CACHE_ENTRIES,
      computeFilmstripTimestamps,
      buildFilmstripCacheKey,
      getCachedFilmstrip,
      setCachedFilmstrip,
      clearFilmstripCacheForTest,
      extractVideoFilmstripFrames,
    } = mod;

    assert.deepEqual(computeFilmstripTimestamps(0, 8), []);
    assert.deepEqual(computeFilmstripTimestamps(Number.NaN, 8), []);
    assert.deepEqual(computeFilmstripTimestamps(10, 0), []);
    const samples = computeFilmstripTimestamps(8, DEFAULT_FILMSTRIP_FRAME_COUNT);
    assert.equal(samples.length, 8);
    assert.equal(samples[0], 0.5);
    assert.equal(samples[7], 7.5);
    assert.ok(computeFilmstripTimestamps(0.1, 4).every((ts) => ts >= 0 && ts <= 0.06));

    clearFilmstripCacheForTest();
    for (let i = 0; i < MAX_FILMSTRIP_CACHE_ENTRIES + 3; i += 1) {
      setCachedFilmstrip(buildFilmstripCacheKey(`video-${i}.mp4`, 10, 8), [`data:image/jpeg;base64,${i}`]);
      if (i === 0) {
        // Touch entry 0 after adding entry 1 later via getCachedFilmstrip
      }
    }
    assert.equal(getCachedFilmstrip(buildFilmstripCacheKey('video-0.mp4', 10, 8)), null, 'Oldest entry evicted');
    assert.deepEqual(
      getCachedFilmstrip(buildFilmstripCacheKey(`video-${MAX_FILMSTRIP_CACHE_ENTRIES + 2}.mp4`, 10, 8)),
      [`data:image/jpeg;base64,${MAX_FILMSTRIP_CACHE_ENTRIES + 2}`],
    );

    const aborted = new AbortController();
    aborted.abort();
    assert.equal(await extractVideoFilmstripFrames({ src: 'demo.mp4', duration: 5, signal: aborted.signal }), null);
    // JSDOM has no canvas 2D backend; must return null without throwing
    assert.equal(await extractVideoFilmstripFrames({ src: 'demo.mp4', duration: 5 }), null);
    assert.equal(await extractVideoFilmstripFrames({ src: '', duration: 5 }), null);
    clearFilmstripCacheForTest();
  } finally {
    delete globalThis.__wfTrimDeps;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('VideoTrimBar renders single-row darkroom capsule, filmstrip or ticks fallback, exact inputs, and preserves VideoReshootConfigPanel', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfTrimDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleTrimModule();
  const mod = createRequire(import.meta.url)(outfile);
  const { VideoTrimBar, VideoRangeScrubber, VideoReshootConfigPanel, setLocale } = mod;

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');

    // 1. Direct darkroom VideoRangeScrubber with decoded data-URI frames
    const seeks = [];
    const changes = [];
    await act(async () => {
      root.render(React.createElement(VideoRangeScrubber, {
        duration: 10,
        start: 2,
        end: 7.5,
        frames: ['data:image/jpeg;base64,AAA', 'data:image/jpeg;base64,BBB', null],
        darkroom: true,
        showInlineDurationPill: true,
        onChange: (ns, ne) => changes.push([ns, ne]),
        onSeekPreview: (s) => seeks.push(s),
      }));
    });
    assert.equal(container.querySelectorAll('[data-filmstrip-frame="ready"] img').length, 2);
    assert.equal(container.querySelectorAll('[data-filmstrip-frame="pending"]').length, 1);
    assert.equal(container.querySelector('[data-scrubber-duration="true"]').textContent.trim(), '5.50 s');
    assert.equal(container.querySelector('.wf-video-scrubber__readout'), null, 'Single-row darkroom hides bottom readout');

    // 2. Full VideoTrimBar without frames renders clean darkroom ticks fallback + single row + interactions
    const trimConfirms = [];
    let trimCancels = 0;
    const trimSeeks = [];
    await act(async () => {
      root.render(React.createElement(VideoTrimBar, {
        duration: 8,
        onSeekPreview: (s) => trimSeeks.push(s),
        onConfirm: (params) => trimConfirms.push(params),
        onCancel: () => { trimCancels += 1; },
      }));
    });

    const bar = container.querySelector('[data-video-trim-bar="true"]');
    assert.ok(bar, 'Trim bar must render');
    assert.ok(bar.classList.contains('wf-video-darkroom-bar'));
    assert.ok(bar.classList.contains('wf-video-trim-bar--darkroom'));
    assert.ok(bar.querySelector('[data-filmstrip-fallback="true"]'), 'Ticks fallback renders when frames unavailable');
    assert.equal(bar.querySelector('[data-scrubber-duration="true"]').textContent.trim(), '8.00 s');
    assert.ok(bar.querySelector('.wf-video-tools-btn--darkroom-ink'), 'Darkroom ink confirm button required');

    // Keyboard ArrowRight + Shift on start handle nudges +1s
    const startHandle = bar.querySelector('[data-scrubber-handle="start"]');
    await act(async () => {
      startHandle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }));
    });
    assert.equal(bar.querySelector('[data-scrubber-duration="true"]').textContent.trim(), '7.00 s');
    assert.equal(trimSeeks[trimSeeks.length - 1], 1);

    // Toggle exact seconds sub-strip and update end via Enter
    const exactBtn = bar.querySelector('button[aria-label="精确秒数"]');
    assert.ok(exactBtn, 'Exact seconds toggle button must exist');
    await act(async () => { exactBtn.click(); });
    assert.ok(bar.classList.contains('wf-video-trim-bar--expanded'));
    const inputs = bar.querySelectorAll('.wf-video-trim-bar__exact input[type="number"]');
    assert.equal(inputs.length, 2);

    const endInput = inputs[1];
    const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      valueSetter.call(endInput, '6');
      endInput.dispatchEvent(new window.Event('input', { bubbles: true }));
      endInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await act(async () => {
      endInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });

    // Toggle audio mute
    await act(async () => {
      bar.querySelector('[data-trim-audio-toggle="true"]').click();
    });

    // Confirm emits exact updated payload
    await act(async () => {
      bar.querySelector('[data-trim-confirm="true"]').click();
    });
    assert.deepEqual(trimConfirms, [{ startSeconds: 1, endSeconds: 6, keepAudio: false }]);

    // Escape cancels cleanly
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(trimCancels, 1);

    // 3. Regression check: VideoReshootConfigPanel keeps non-darkroom scrubber & bottom readout
    await act(async () => {
      root.render(React.createElement(VideoReshootConfigPanel, {
        nodeData: { materialType: 'video', origin: 'video_reshoot', sourceDurationSeconds: 6, reshootStartSeconds: 0, reshootEndSeconds: 6, prompt: '' },
        resolvedModel: null,
        onUpdateNodeData: () => {},
        onConfirm: () => {},
      }));
    });
    const reshootPanel = container.querySelector('[data-video-reshoot-panel="true"]');
    assert.ok(reshootPanel, 'Reshoot config panel must render');
    assert.equal(reshootPanel.classList.contains('wf-video-trim-bar--darkroom'), false);
    assert.ok(reshootPanel.querySelector('.wf-video-scrubber__readout'), 'Reshoot keeps classic bottom readout');
    assert.equal(reshootPanel.querySelector('[data-scrubber-duration="true"]'), null);
  } finally {
    await act(async () => { root.unmount(); });
    delete globalThis.__wfTrimDeps;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 2A darkroom CSS obeys DESIGN.md v3.0 and videoTools.css invariants', () => {
  const cssSrc = readRel('src/canvas/theme/videoTools.css');
  assert.match(cssSrc, /\.wf-video-darkroom-bar\s*\{[\s\S]*?--dsw-static-neutral-850[\s\S]*?corner-shape:\s*round;/);
  assert.match(cssSrc, /\.wf-video-tools-btn--darkroom-ink\s*\{[\s\S]*?--dsw-static-neutral-00[\s\S]*?--dsw-static-neutral-900/);
  assert.match(cssSrc, /\.wf-video-scrubber--darkroom\s+\.wf-video-scrubber__track\s*\{[\s\S]*?height:\s*36px;/);
  assert.match(cssSrc, /\.wf-video-scrubber__center-badge\s*\{[\s\S]*?font-variant-numeric:\s*tabular-nums;/);
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(cssSrc, /rgba?\(/i);
  assert.doesNotMatch(cssSrc, /backdrop-filter/i);
  assert.doesNotMatch(cssSrc, /transition:\s*all\b/i);
});
