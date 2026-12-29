/**
 * Interactive JSDOM and CSS contract tests for Phase 2B:
 * Single-row darkroom VideoCropBar, VideoCropOverlay, VideoSubtitleRemoveBar,
 * and VideoSubtitleRemoveOverlay.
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

async function bundleCropAndSubModule() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-cropsub-p2b-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        `export { VideoCropBar } from './src/canvas/editor/components/VideoTools/VideoCropBar.tsx';`,
        `export { VideoCropOverlay } from './src/canvas/editor/components/VideoTools/VideoCropOverlay.tsx';`,
        `export { VideoSubtitleRemoveBar } from './src/canvas/editor/components/VideoTools/VideoSubtitleRemoveBar.tsx';`,
        `export { VideoSubtitleRemoveOverlay } from './src/canvas/editor/components/VideoTools/VideoSubtitleRemoveOverlay.tsx';`,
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
      name: 'cropsub-p2b-stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons' }));
        build.onResolve({ filter: /^react(-dom(\/client)?|\/jsx-runtime)?$/ }, (args) => ({ path: args.path, namespace: 'stub-react' }));
        build.onLoad({ filter: /./, namespace: 'stub-icons' }, () => ({
          contents: [
            `const React = require('react');`,
            `const icon = (name) => function StubIcon(props) { return React.createElement('span', { 'data-icon': name, className: props.className, 'aria-hidden': props['aria-hidden'] }); };`,
            `export const Check = icon('Check');`,
            `export const Eraser = icon('Eraser');`,
            `export const Redo2 = icon('Redo2');`,
            `export const RotateCcw = icon('RotateCcw');`,
            `export const Undo2 = icon('Undo2');`,
            `export const Volume2 = icon('Volume2');`,
            `export const VolumeX = icon('VolumeX');`,
            `export const X = icon('X');`,
          ].join('\n'),
          loader: 'js',
        }));
        build.onLoad({ filter: /./, namespace: 'stub-react' }, (args) => {
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfCropSubDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfCropSubDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfCropSubDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfCropSubDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

test('VideoCropBar and VideoSubtitleRemoveBar render single-row darkroom capsules and preserve all controls', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfCropSubDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleCropAndSubModule();
  const mod = createRequire(import.meta.url)(outfile);
  const {
    VideoCropBar,
    VideoCropOverlay,
    VideoSubtitleRemoveBar,
    VideoSubtitleRemoveOverlay,
    setLocale,
  } = mod;

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');

    // 1. Single-row darkroom VideoCropBar + VideoCropOverlay
    const presetCalls = [];
    let cropAudio = 0;
    let cropConfirm = 0;
    let cropCancel = 0;
    await act(async () => {
      root.render(React.createElement('div', null,
        React.createElement(VideoCropOverlay, {
          crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          sourceWidth: 1920,
          sourceHeight: 1080,
          onChange: () => {},
        }),
        React.createElement(VideoCropBar, {
          crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
          preset: '16:9',
          keepAudio: true,
          sourceWidth: 1920,
          sourceHeight: 1080,
          onSelectPreset: (id, ratio) => presetCalls.push([id, ratio]),
          onToggleKeepAudio: () => { cropAudio += 1; },
          onConfirm: () => { cropConfirm += 1; },
          onCancel: () => { cropCancel += 1; },
        }),
      ));
    });

    const cropBar = container.querySelector('[data-video-crop-bar="true"]');
    assert.ok(cropBar, 'Crop bar must render');
    assert.ok(cropBar.classList.contains('wf-video-darkroom-bar'));
    assert.ok(cropBar.querySelector('.wf-video-tools-btn--darkroom-ink[data-crop-confirm="true"]'));
    assert.equal(cropBar.querySelector('[data-crop-bar-readout="true"]').textContent.trim(), '1536 x 864');
    assert.equal(cropBar.querySelector('[data-crop-preset="16:9"]').getAttribute('aria-pressed'), 'true');
    // Presets live inside the single main row
    assert.ok(cropBar.querySelector('.wf-video-crop-bar__row .wf-video-crop-bar__presets'));

    await act(async () => { cropBar.querySelector('[data-crop-preset="9:16"]').click(); });
    assert.equal(presetCalls.length, 1);
    assert.equal(presetCalls[0][0], '9:16');
    await act(async () => { cropBar.querySelector('[data-crop-audio-toggle="true"]').click(); });
    assert.equal(cropAudio, 1);
    await act(async () => { cropBar.querySelector('[data-crop-confirm="true"]').click(); });
    assert.equal(cropConfirm, 1);
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(cropCancel, 1);

    // 2. Subtitle remove box mode with 0 boxes disables confirm
    await act(async () => {
      root.render(React.createElement(VideoSubtitleRemoveBar, {
        mode: 'box',
        boxCount: 0,
        canUndo: false,
        canRedo: false,
        keepAudio: true,
        onUndo: () => {},
        onRedo: () => {},
        onClear: () => {},
        onToggleKeepAudio: () => {},
        onConfirm: () => {},
        onCancel: () => {},
      }));
    });
    const subBarEmpty = container.querySelector('[data-video-sub-bar="box"]');
    assert.ok(subBarEmpty.classList.contains('wf-video-darkroom-bar'));
    assert.equal(subBarEmpty.querySelector('[data-sub-confirm="true"]').disabled, true);
    assert.equal(subBarEmpty.querySelector('[data-sub-box-count="true"]'), null);

    // 3. Subtitle remove box mode with 2 boxes + overlay remove click
    let undoCount = 0;
    let redoCount = 0;
    let clearCount = 0;
    let subConfirm = 0;
    const removedIds = [];
    await act(async () => {
      root.render(React.createElement('div', null,
        React.createElement(VideoSubtitleRemoveOverlay, {
          regions: [
            { id: 'r1', box: { x: 0.1, y: 0.72, w: 0.8, h: 0.12 } },
            { id: 'r2', box: { x: 0.2, y: 0.08, w: 0.3, h: 0.1 } },
          ],
          sourceWidth: 1280,
          sourceHeight: 720,
          onAddRegion: () => {},
          onMoveRegion: () => {},
          onRemoveRegion: (id) => removedIds.push(id),
        }),
        React.createElement(VideoSubtitleRemoveBar, {
          mode: 'box',
          boxCount: 2,
          canUndo: true,
          canRedo: true,
          keepAudio: false,
          onUndo: () => { undoCount += 1; },
          onRedo: () => { redoCount += 1; },
          onClear: () => { clearCount += 1; },
          onToggleKeepAudio: () => {},
          onConfirm: () => { subConfirm += 1; },
          onCancel: () => {},
        }),
      ));
    });

    const subBar = container.querySelector('[data-video-sub-bar="box"]');
    assert.equal(subBar.querySelector('[data-sub-box-count="true"]').textContent.trim(), '2');
    assert.equal(subBar.querySelector('[data-sub-confirm="true"]').disabled, false);
    assert.ok(subBar.querySelector('.wf-video-tools-btn--darkroom-ink[data-sub-confirm="true"]'));

    await act(async () => { subBar.querySelector('[data-sub-undo="true"]').click(); });
    await act(async () => { subBar.querySelector('[data-sub-redo="true"]').click(); });
    await act(async () => { subBar.querySelector('[data-sub-reset="true"]').click(); });
    await act(async () => { subBar.querySelector('[data-sub-confirm="true"]').click(); });
    await act(async () => { container.querySelector('[data-sub-box-remove="0"]').click(); });

    assert.equal(undoCount, 1);
    assert.equal(redoCount, 1);
    assert.equal(clearCount, 1);
    assert.equal(subConfirm, 1);
    assert.deepEqual(removedIds, ['r1']);

    // 4. Subtitle remove auto mode enables confirm without box controls
    await act(async () => {
      root.render(React.createElement(VideoSubtitleRemoveBar, {
        mode: 'auto',
        boxCount: 0,
        canUndo: false,
        canRedo: false,
        keepAudio: true,
        onUndo: () => {},
        onRedo: () => {},
        onClear: () => {},
        onToggleKeepAudio: () => {},
        onConfirm: () => {},
        onCancel: () => {},
      }));
    });
    const autoBar = container.querySelector('[data-video-sub-bar="auto"]');
    assert.ok(autoBar.classList.contains('wf-video-darkroom-bar'));
    assert.equal(autoBar.querySelector('[data-sub-confirm="true"]').disabled, false);
    assert.equal(autoBar.querySelector('[data-sub-undo="true"]'), null);
  } finally {
    await act(async () => { root.unmount(); });
    delete globalThis.__wfCropSubDeps;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 2B crop and subtitle darkroom CSS satisfies DESIGN.md v3.0 invariants', () => {
  const cssSrc = readRel('src/canvas/theme/videoTools.css');
  assert.match(cssSrc, /\.wf-video-crop-bar__preset\s*\{[\s\S]*?corner-shape:\s*round;[\s\S]*?border:\s*none;/);
  assert.match(cssSrc, /\.wf-video-sub-overlay__remove\s*\{[\s\S]*?border:\s*none;/);
  assert.match(cssSrc, /\.wf-video-trim-bar:not\(\.wf-video-darkroom-bar\)\s*\{[\s\S]*?border-radius:\s*12px;[\s\S]*?background:\s*var\(--dsw-alias-bg-layer-2/);
  assert.match(cssSrc, /\.wf-video-trim-bar:not\(\.wf-video-darkroom-bar\)\s+\.wf-video-trim-bar__confirm\s*\{[\s\S]*?padding:\s*0 10px;/);
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(cssSrc, /rgba?\(/i);
  assert.doesNotMatch(cssSrc, /backdrop-filter/i);
  assert.doesNotMatch(cssSrc, /transition:\s*all\b/i);
});

test('filmstrip LRU cache promotes hits before evicting least-recently-used entries', async () => {
  installDom();
  const React = pluginRequire('react');
  globalThis.__wfCropSubDeps = {
    react: React,
    reactDom: pluginRequire('react-dom'),
    reactDomClient: pluginRequire('react-dom/client'),
    jsxRuntime: pluginRequire('react/jsx-runtime'),
  };
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-lru-p2b-'));
  const outfile = join(tmpDir, 'lru.cjs');
  try {
    await esbuild.build({
      stdin: {
        contents: `export { MAX_FILMSTRIP_CACHE_ENTRIES, buildFilmstripCacheKey, getCachedFilmstrip, setCachedFilmstrip, clearFilmstripCacheForTest } from './src/canvas/editor/components/VideoTools/videoFilmstripExtractor.ts';`,
        resolveDir: WORKFLOW_ROOT,
        loader: 'ts',
      },
      bundle: true,
      format: 'cjs',
      platform: 'node',
      outfile,
      logLevel: 'silent',
      plugins: [{
        name: 'lru-react-stub',
        setup(build) {
          build.onResolve({ filter: /^react$/ }, (args) => ({ path: args.path, namespace: 'stub-react-lru' }));
          build.onLoad({ filter: /./, namespace: 'stub-react-lru' }, () => ({
            contents: 'module.exports = globalThis.__wfCropSubDeps.react;',
            loader: 'js',
          }));
        },
      }],
    });
    const mod = createRequire(import.meta.url)(outfile);
    const {
      MAX_FILMSTRIP_CACHE_ENTRIES,
      buildFilmstripCacheKey,
      getCachedFilmstrip,
      setCachedFilmstrip,
      clearFilmstripCacheForTest,
    } = mod;
    clearFilmstripCacheForTest();
    setCachedFilmstrip(buildFilmstripCacheKey('video-0.mp4', 10, 8), ['data:image/jpeg;base64,0']);
    setCachedFilmstrip(buildFilmstripCacheKey('video-1.mp4', 10, 8), ['data:image/jpeg;base64,1']);
    assert.deepEqual(getCachedFilmstrip(buildFilmstripCacheKey('video-0.mp4', 10, 8)), ['data:image/jpeg;base64,0']);
    for (let i = 2; i < MAX_FILMSTRIP_CACHE_ENTRIES + 1; i += 1) {
      setCachedFilmstrip(buildFilmstripCacheKey(`video-${i}.mp4`, 10, 8), [`data:image/jpeg;base64,${i}`]);
    }
    assert.equal(getCachedFilmstrip(buildFilmstripCacheKey('video-1.mp4', 10, 8)), null);
    assert.deepEqual(getCachedFilmstrip(buildFilmstripCacheKey('video-0.mp4', 10, 8)), ['data:image/jpeg;base64,0']);
    clearFilmstripCacheForTest();
  } finally {
    delete globalThis.__wfCropSubDeps;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
