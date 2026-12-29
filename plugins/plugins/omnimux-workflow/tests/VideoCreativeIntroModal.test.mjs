/**
 * Interactive JSDOM and CSS/i18n contract tests for VideoCreativeIntroModal
 * (Phase 3A split studio with 8 visual CSS-typographic preset cards, live darkroom
 * title/motion preview, accessible role="switch" toggle, and quick frame jumps).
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
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true, writable: true });
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.HTMLInputElement = window.HTMLInputElement;
  globalThis.HTMLTextAreaElement = window.HTMLTextAreaElement;
  globalThis.Element = window.Element;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;
  globalThis.PointerEvent = window.PointerEvent ?? window.MouseEvent;
  globalThis.KeyboardEvent = window.KeyboardEvent;
  globalThis.FocusEvent = window.FocusEvent;
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.requestAnimationFrame = window.requestAnimationFrame;
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return window;
}

async function bundleIntroModule() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-intro-p3a-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        `export { VideoCreativeIntroModal } from './src/canvas/editor/components/VideoTools/VideoCreativeIntroModal.tsx';`,
        `export { CREATIVE_INTRO_PRESETS } from './src/shared/videoTools/creativeIntroPresets.ts';`,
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
      name: 'intro-p3a-stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons' }));
        build.onResolve({ filter: /^react(-dom(\/client)?|\/jsx-runtime)?$/ }, (args) => ({ path: args.path, namespace: 'stub-react' }));
        build.onLoad({ filter: /./, namespace: 'stub-icons' }, () => ({
          contents: [
            `const React = require('react');`,
            `const icon = (name) => function StubIcon(props) { return React.createElement('span', { 'data-icon': name, className: props.className, 'aria-hidden': props['aria-hidden'] }); };`,
            `export const Loader2 = icon('Loader2');`,
            `export const Sparkles = icon('Sparkles');`,
            `export const X = icon('X');`,
          ].join('\n'),
          loader: 'js',
        }));
        build.onLoad({ filter: /./, namespace: 'stub-react' }, (args) => {
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfIntroDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfIntroDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfIntroDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfIntroDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

function setNativeValue(el, value) {
  const proto = el.tagName === 'TEXTAREA'
    ? globalThis.HTMLTextAreaElement.prototype
    : globalThis.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new globalThis.Event('input', { bubbles: true }));
  el.dispatchEvent(new globalThis.Event('change', { bubbles: true }));
}

const LIVE_IMAGE_MODEL = {
  modelId: 'img-edit-test',
  label: 'Edit Model',
  routing: { mode: 'gateway', groupId: 'grp-img' },
};

const LIVE_VIDEO_MODEL = {
  modelId: 'vid-i2v-test',
  label: 'Motion Model',
  maxImageRefs: 1,
  routing: { mode: 'gateway', groupId: 'grp-vid' },
};

test('VideoCreativeIntroModal renders unified split studio with live title preview, 8 presets, motion switch, and exact payload', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfIntroDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleIntroModule();
  const mod = createRequire(import.meta.url)(outfile);
  const { VideoCreativeIntroModal, CREATIVE_INTRO_PRESETS, setLocale } = mod;

  const payloads = [];
  let closeCount = 0;

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoCreativeIntroModal, {
        open: true,
        durationSeconds: 12,
        videoUrl: 'https://example.invalid/sample.mp4',
        imageModel: LIVE_IMAGE_MODEL,
        videoModel: LIVE_VIDEO_MODEL,
        onConfirm: async (payload) => {
          payloads.push(payload);
          return { ok: true };
        },
        onClose: () => { closeCount += 1; },
      }));
    });

    const dialog = window.document.querySelector('[data-video-intro-modal="true"]');
    assert.ok(dialog, 'dialog should render in split studio mode');

    const presets = [...dialog.querySelectorAll('[data-intro-preset]')];
    assert.equal(presets.length, CREATIVE_INTRO_PRESETS.length, 'all 8 presets render simultaneously');
    assert.equal(presets.length, 8);
    assert.equal(dialog.querySelector('[data-intro-next="true"]'), null, 'legacy step-1 blocking button removed');

    const liveTitle = dialog.querySelector('[data-intro-live-title="true"]');
    assert.ok(liveTitle);
    assert.equal(liveTitle.getAttribute('data-intro-preview-preset'), 'smart_match');

    const titleInput = dialog.querySelector('[data-intro-title-input="true"]');
    const confirmBtn = dialog.querySelector('[data-intro-confirm="true"]');
    assert.equal(confirmBtn.disabled, true, 'submit stays disabled until user enters title');

    await act(async () => {
      setNativeValue(titleInput, '星河漫游');
    });
    assert.equal(dialog.querySelector('[data-intro-live-title="true"]').textContent, '星河漫游');
    assert.equal(confirmBtn.disabled, false);

    // Select custom preset to reveal custom style textarea.
    const customBtn = dialog.querySelector('[data-intro-preset="custom"]');
    await act(async () => { customBtn.click(); });
    assert.equal(customBtn.getAttribute('aria-checked'), 'true');
    assert.equal(dialog.querySelector('[data-intro-live-title="true"]').getAttribute('data-intro-preview-preset'), 'custom');
    const customTextarea = dialog.querySelector('[data-intro-custom-style="true"]');
    assert.ok(customTextarea, 'custom style textarea appears immediately');
    await act(async () => {
      setNativeValue(customTextarea, '金属拉丝与暖金边光');
    });

    // Replay preview motion pill.
    const pushBtn = dialog.querySelector('[data-intro-preview-motion-btn="push"]');
    await act(async () => { pushBtn.click(); });
    assert.equal(pushBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(dialog.querySelector('[data-intro-live-title="true"]').getAttribute('data-intro-preview-motion'), 'push');

    // Switch to Motion & Frame tab: check role="switch" and quick frame jump.
    const motionTab = dialog.querySelector('[data-intro-tab-btn="motion"]');
    await act(async () => { motionTab.click(); });
    assert.equal(dialog.getAttribute('data-intro-tab'), 'motion');

    const motionSwitch = dialog.querySelector('[data-intro-motion-toggle="true"]');
    assert.equal(motionSwitch.getAttribute('role'), 'switch');
    assert.equal(motionSwitch.getAttribute('aria-checked'), 'true');
    await act(async () => { motionSwitch.click(); });
    assert.equal(motionSwitch.getAttribute('aria-checked'), 'false');

    const quarterBtn = dialog.querySelector('[data-intro-quick-frame="quarter"]');
    await act(async () => { quarterBtn.click(); });
    assert.equal(dialog.querySelector('[data-intro-time="true"]').textContent, '00:03.0');

    // Drag-out from dialog to backdrop must NOT close modal.
    const backdrop = window.document.querySelector('.wf-video-tools-backdrop');
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }));
    });
    assert.equal(closeCount, 0, 'drag-out backdrop release must not dismiss dialog');

    // Confirm submits exact backend payload contract.
    await act(async () => { confirmBtn.click(); });
    assert.equal(payloads.length, 1);
    assert.deepEqual(payloads[0], {
      timeSeconds: 3,
      title: '星河漫游',
      presetId: 'custom',
      customStyle: '金属拉丝与暖金边光',
      includeMotionVideo: false,
    });

    // Escape dismisses when idle.
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closeCount, 1);
  } finally {
    await act(async () => { root.unmount(); });
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfIntroDeps;
  }
});

test('VideoCreativeIntroModal enforces model guards and blocks Escape while submitting', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfIntroDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleIntroModule();
  const mod = createRequire(import.meta.url)(outfile);
  const { VideoCreativeIntroModal, setLocale } = mod;

  let closeCount = 0;
  let resolveSubmit;
  const received = [];

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoCreativeIntroModal, {
        open: true,
        durationSeconds: 10,
        imageModel: null,
        videoModel: null,
        onConfirm: async () => ({ ok: true }),
        onClose: () => { closeCount += 1; },
      }));
    });
    assert.ok(window.document.querySelector('[data-intro-image-unavailable="true"]'));
    assert.equal(window.document.querySelector('[data-intro-confirm="true"]').disabled, true);
    await act(async () => {
      window.document.querySelector('[data-intro-tab-btn="motion"]').click();
    });
    const disabledSwitch = window.document.querySelector('[data-intro-motion-toggle="true"]');
    assert.equal(disabledSwitch.disabled, true);
    assert.equal(disabledSwitch.getAttribute('aria-checked'), 'false');

    // Re-render closed then open with live imageModel, null videoModel to verify Escape lock while submitting.
    await act(async () => {
      root.render(React.createElement(VideoCreativeIntroModal, {
        open: false,
        durationSeconds: 10,
        imageModel: LIVE_IMAGE_MODEL,
        videoModel: null,
        onConfirm: async () => ({ ok: true }),
        onClose: () => { closeCount += 1; },
      }));
    });
    await act(async () => {
      root.render(React.createElement(VideoCreativeIntroModal, {
        open: true,
        durationSeconds: 10,
        imageModel: LIVE_IMAGE_MODEL,
        videoModel: null,
        onConfirm: (payload) => new Promise((resolve) => {
          received.push(payload);
          resolveSubmit = resolve;
        }),
        onClose: () => { closeCount += 1; },
      }));
    });

    await act(async () => {
      setNativeValue(window.document.querySelector('[data-intro-title-input="true"]'), '浮光掠影');
    });
    await act(async () => {
      window.document.querySelector('[data-intro-confirm="true"]').click();
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].includeMotionVideo, false);

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closeCount, 0, 'Escape must be blocked while submitting');

    await act(async () => {
      resolveSubmit({ ok: true });
    });
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closeCount, 1);
  } finally {
    await act(async () => { root.unmount(); });
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfIntroDeps;
  }
});

test('videoTools.css and videoCreativeIntro i18n uphold DESIGN.md v3.0 and shared checkbox contracts', () => {
  const cssSrc = readRel('src/canvas/theme/videoTools.css');
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/, 'no bare hex colors');
  assert.doesNotMatch(cssSrc, /rgba?\(/i, 'no bare rgb/rgba colors');
  assert.doesNotMatch(cssSrc, /backdrop-filter/i, 'no backdrop-filter');
  assert.doesNotMatch(cssSrc, /transition:\s*all\b/i, 'no transition: all');
  assert.match(cssSrc, /\.wf-video-intro-checkbox\b/, 'preserve shared checkbox class for VideoMattingModal');
  assert.match(cssSrc, /\.wf-video-intro-stage__title--motion-fade,\s*\.wf-video-intro-stage__title--motion-lift,\s*\.wf-video-intro-stage__title--motion-push\s*\{\s*animation:\s*none;/, 'reduced-motion disables intro animations');

  const i18nSrc = readRel('src/canvas/i18n/domains/videoTools.ts');
  const introLines = i18nSrc.split('\n').filter((line) => line.includes('"videoCreativeIntro.'));
  assert.ok(introLines.length >= 40);
  for (const line of introLines) {
    assert.ok(!line.includes('·'), `middot forbidden in i18n: ${line}`);
  }
  assert.doesNotMatch(cssSrc, /display:\s*contents\b/, 'avoid display: contents reordering that breaks WCAG focus order');
});

test('VideoCreativeIntroModal applies pending seek on metadata load and highlights a single nearest quick-frame stop on short clips', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfIntroDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleIntroModule();
  const mod = createRequire(import.meta.url)(outfile);
  const { VideoCreativeIntroModal, setLocale } = mod;

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoCreativeIntroModal, {
        open: true,
        durationSeconds: 0.4,
        videoUrl: 'https://example.invalid/short.mp4',
        imageModel: LIVE_IMAGE_MODEL,
        videoModel: LIVE_VIDEO_MODEL,
        onConfirm: async () => ({ ok: true }),
        onClose: () => {},
      }));
    });

    await act(async () => {
      window.document.querySelector('[data-intro-tab-btn="motion"]').click();
    });
    const pressedBtns = [...window.document.querySelectorAll('[data-intro-quick-frame][aria-pressed="true"]')];
    assert.equal(pressedBtns.length, 1, 'only one nearest quick-frame stop should be pressed on very short clips');

    // Jump before metadata loads, then fire loadedmetadata and confirm video.currentTime seeks cleanly.
    await act(async () => {
      window.document.querySelector('[data-intro-quick-frame="middle"]').click();
    });
    const videoEl = window.document.querySelector('video');
    Object.defineProperty(videoEl, 'duration', { value: 10, configurable: true });
    await act(async () => {
      videoEl.dispatchEvent(new window.Event('loadedmetadata'));
    });
    assert.equal(videoEl.currentTime, 0.2, 'loadedmetadata must apply the pending timeSeconds seek');
  } finally {
    await act(async () => { root.unmount(); });
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfIntroDeps;
  }
});
