/**
 * Pure placement tests, interactive JSDOM tests, and DESIGN.md v3.0 CSS guard tests
 * for Phase 3B canvas-anchored VideoBreakdownModal and VideoElementReplaceModal.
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

function installDom(width = 1280, height = 800) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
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

async function bundleCardsModule() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-anchor-cards-p3b-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        `export { computeAnchorCardPosition } from './src/canvas/editor/components/VideoTools/videoAnchorCardPosition.ts';`,
        `export { VideoBreakdownModal } from './src/canvas/editor/components/VideoTools/VideoBreakdownModal.tsx';`,
        `export { VideoElementReplaceModal } from './src/canvas/editor/components/VideoTools/VideoElementReplaceModal.tsx';`,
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
      name: 'anchor-cards-p3b-stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons' }));
        build.onResolve({ filter: /^react(-dom(\/client)?|\/jsx-runtime)?$/ }, (args) => ({ path: args.path, namespace: 'stub-react' }));
        build.onLoad({ filter: /./, namespace: 'stub-icons' }, () => ({
          contents: [
            `const React = require('react');`,
            `const icon = (name) => function StubIcon(props) { return React.createElement('span', { 'data-icon': name, className: props.className, 'aria-hidden': props['aria-hidden'] }); };`,
            `export const ArrowLeftRight = icon('ArrowLeftRight');`,
            `export const Check = icon('Check');`,
            `export const Film = icon('Film');`,
            `export const X = icon('X');`,
          ].join('\n'),
          loader: 'js',
        }));
        build.onLoad({ filter: /./, namespace: 'stub-react' }, (args) => {
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfCardDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfCardDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfCardDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfCardDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

test('computeAnchorCardPosition handles right placement, left flip, clamping, and centered fallback', async () => {
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfCardDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { tmpDir, outfile } = await bundleCardsModule();
  const { computeAnchorCardPosition } = createRequire(import.meta.url)(outfile);
  try {
    const right = computeAnchorCardPosition({
      anchorRect: { left: 100, right: 500, top: 200, bottom: 425, width: 400, height: 225 },
      viewportWidth: 1280,
      viewportHeight: 800,
      cardWidth: 380,
      cardHeight: 500,
    });
    assert.deepEqual({ mode: right.mode, side: right.side, left: right.left }, { mode: 'anchored', side: 'right', left: 516 });
    assert.ok(right.top >= 16 && right.top <= 800 - 500 - 16);

    const flippedLeft = computeAnchorCardPosition({
      anchorRect: { left: 780, right: 1180, top: 240, bottom: 465, width: 400, height: 225 },
      viewportWidth: 1280,
      viewportHeight: 800,
      cardWidth: 380,
      cardHeight: 400,
    });
    assert.deepEqual({ mode: flippedLeft.mode, side: flippedLeft.side, left: flippedLeft.left }, { mode: 'anchored', side: 'left', left: 384 });

    const topClamped = computeAnchorCardPosition({
      anchorRect: { left: 100, right: 420, top: 0, bottom: 120, width: 320, height: 120 },
      viewportWidth: 1280,
      viewportHeight: 800,
      cardWidth: 360,
      cardHeight: 500,
    });
    assert.equal(topClamped.top, 16);
    assert.ok(topClamped.connectorOffsetY >= 32 && topClamped.connectorOffsetY <= 468);

    const bottomClamped = computeAnchorCardPosition({
      anchorRect: { left: 100, right: 420, top: 680, bottom: 800, width: 320, height: 120 },
      viewportWidth: 1280,
      viewportHeight: 800,
      cardWidth: 360,
      cardHeight: 500,
    });
    assert.equal(bottomClamped.top, 284);
    assert.ok(bottomClamped.connectorOffsetY >= 32 && bottomClamped.connectorOffsetY <= 468);

    assert.equal(computeAnchorCardPosition({
      anchorRect: null,
      viewportWidth: 1280,
      viewportHeight: 800,
      cardWidth: 360,
      cardHeight: 400,
    }).mode, 'centered');

    assert.equal(computeAnchorCardPosition({
      anchorRect: { left: 40, right: 320, top: 100, bottom: 260, width: 280, height: 160 },
      viewportWidth: 640,
      viewportHeight: 800,
      cardWidth: 360,
      cardHeight: 400,
    }).mode, 'centered');

    assert.equal(computeAnchorCardPosition({
      anchorRect: { left: 260, right: 640, top: 100, bottom: 320, width: 380, height: 220 },
      viewportWidth: 900,
      viewportHeight: 800,
      cardWidth: 380,
      cardHeight: 400,
    }).mode, 'centered');

    assert.equal(computeAnchorCardPosition({
      anchorRect: { left: -450, right: -50, top: 200, bottom: 420, width: 400, height: 220 },
      viewportWidth: 1280,
      viewportHeight: 800,
      cardWidth: 360,
      cardHeight: 400,
    }).mode, 'centered');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfCardDeps;
  }
});

test('VideoBreakdownModal anchors beside source node with zero backdrop veil, toggles dims, and falls back centered without anchorRef', async () => {
  const window = installDom(1280, 800);
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfCardDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleCardsModule();
  const { VideoBreakdownModal, setLocale } = createRequire(import.meta.url)(outfile);

  const anchorEl = window.document.createElement('div');
  anchorEl.getBoundingClientRect = () => ({ left: 100, right: 480, top: 200, bottom: 414, width: 380, height: 214, x: 100, y: 200, toJSON() {} });
  window.document.body.appendChild(anchorEl);
  const anchorRef = { current: anchorEl };

  const confirmed = [];
  let closes = 0;

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoBreakdownModal, {
        open: true,
        durationSeconds: 8.4,
        width: 1920,
        height: 1080,
        anchorRef,
        videoUrl: 'https://example.invalid/source.mp4',
        onConfirm: (dims) => confirmed.push(dims),
        onClose: () => { closes += 1; },
      }));
    });

    const card = window.document.querySelector('[data-video-breakdown-modal="true"]');
    assert.ok(card);
    assert.equal(card.getAttribute('data-anchor-mode'), 'anchored');
    assert.equal(card.getAttribute('data-anchor-side'), 'right');
    assert.equal(card.getAttribute('aria-modal'), 'false');
    assert.equal(window.document.querySelector('.wf-video-anchor-backdrop'), null, 'no dimming veil in anchored mode');
    assert.equal(card.querySelector('video')?.getAttribute('src'), 'https://example.invalid/source.mp4');

    // Toggle off all three dimensions -> confirm disabled.
    for (const dim of ['shots', 'motion', 'music']) {
      await act(async () => { card.querySelector(`[data-breakdown-dim="${dim}"]`).click(); });
    }
    const confirmBtn = card.querySelector('[data-breakdown-confirm="true"]');
    assert.equal(confirmBtn.disabled, true);

    await act(async () => { card.querySelector('[data-breakdown-dim="shots"]').click(); });
    assert.equal(confirmBtn.disabled, false);
    await act(async () => { confirmBtn.click(); });
    assert.deepEqual(confirmed, [['shots']]);
    assert.equal(closes, 1);

    // Outside pointer click dismisses anchored card.
    await act(async () => {
      window.document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    assert.equal(closes, 2);

    // Centered fallback when anchorRef is omitted.
    await act(async () => {
      root.render(React.createElement(VideoBreakdownModal, {
        open: true,
        durationSeconds: 8.4,
        onConfirm: () => {},
        onClose: () => { closes += 1; },
      }));
    });
    const centeredCard = window.document.querySelector('[data-video-breakdown-modal="true"]');
    assert.equal(centeredCard.getAttribute('data-anchor-mode'), 'centered');
    assert.ok(window.document.querySelector('.wf-video-anchor-backdrop'));

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closes, 3);
  } finally {
    await act(async () => { root.unmount(); });
    anchorEl.remove();
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfCardDeps;
  }
});

test('VideoElementReplaceModal anchors beside node, removes header model badge, enforces maxRefs across tabs, and keeps unavailable notice', async () => {
  const window = installDom(1280, 800);
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfCardDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleCardsModule();
  const { VideoElementReplaceModal, setLocale } = createRequire(import.meta.url)(outfile);

  const anchorEl = window.document.createElement('div');
  anchorEl.getBoundingClientRect = () => ({ left: 820, right: 1180, top: 200, bottom: 403, width: 360, height: 203, x: 820, y: 200, toJSON() {} });
  window.document.body.appendChild(anchorEl);
  const anchorRef = { current: anchorEl };

  const candidates = [
    { id: 'img-a', label: '人物 A', url: 'https://example.invalid/a.png' },
    { id: 'img-b', label: '产品 B', url: 'https://example.invalid/b.png' },
    { id: 'img-c', label: '服装 C', url: 'https://example.invalid/c.png' },
  ];
  const models = {
    element_replace: { modelId: 'rep-m', label: 'Replace Model', maxImageRefs: 2, routing: { mode: 'gateway', groupId: 'g1' } },
    motion_transfer: null,
  };
  const payloads = [];
  let closes = 0;

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoElementReplaceModal, {
        open: true,
        durationSeconds: 10,
        width: 1280,
        height: 720,
        anchorRef,
        videoUrl: 'https://example.invalid/clip.mp4',
        candidates,
        models,
        onConfirm: (p) => payloads.push(p),
        onClose: () => { closes += 1; },
      }));
    });

    const card = window.document.querySelector('[data-video-elrep-modal="true"]');
    assert.ok(card);
    assert.equal(card.getAttribute('data-anchor-mode'), 'anchored');
    assert.equal(card.getAttribute('data-anchor-side'), 'left', 'auto-flips to left when source node is near right edge');
    assert.equal(card.querySelector('[data-elrep-model]'), null, 'noisy header model pill removed');
    assert.equal(card.querySelector('video')?.getAttribute('src'), 'https://example.invalid/clip.mp4');

    // Select 2 candidates (cap=2), third disabled.
    await act(async () => { card.querySelector('[data-elrep-img="img-a"]').click(); });
    await act(async () => { card.querySelector('[data-elrep-img="img-b"]').click(); });
    assert.equal(card.querySelector('[data-elrep-img="img-c"]').disabled, true);
    assert.equal(card.querySelector('[data-elrep-count="true"]').textContent, '2 / 2');

    // Quick template fills textarea.
    const firstTpl = card.querySelector('.wf-video-elrep-templates button');
    assert.ok(firstTpl);
    await act(async () => { firstTpl.click(); });
    assert.ok(card.querySelector('textarea').value.length > 0);

    await act(async () => { card.querySelector('[data-elrep-confirm="true"]').click(); });
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].mode, 'element_replace');
    assert.deepEqual(payloads[0].selectedImageIds, ['img-a', 'img-b']);
    assert.ok(payloads[0].description.length > 0);

    // Switch to motion_transfer with cap=1 to confirm cross-tab trimming from 2 -> 1.
    await act(async () => {
      root.render(React.createElement(VideoElementReplaceModal, {
        open: true,
        durationSeconds: 10,
        width: 1280,
        height: 720,
        anchorRef,
        videoUrl: 'https://example.invalid/clip.mp4',
        candidates,
        models: {
          element_replace: { modelId: 'rep-m', label: 'Replace Model', maxImageRefs: 2, routing: { mode: 'gateway', groupId: 'g1' } },
          motion_transfer: { modelId: 'mot-m', label: 'Motion Model', maxImageRefs: 1, routing: { mode: 'gateway', groupId: 'g2' } },
        },
        onConfirm: (p) => payloads.push(p),
        onClose: () => { closes += 1; },
      }));
    });
    await act(async () => { card.querySelector('[data-elrep-tab="motion_transfer"]').click(); });
    assert.equal(card.querySelector('[data-elrep-count="true"]').textContent, '1 / 1');

    // Switch back with null motion_transfer model -> honest unavailable notice + confirm disabled.
    await act(async () => {
      root.render(React.createElement(VideoElementReplaceModal, {
        open: true,
        durationSeconds: 10,
        width: 1280,
        height: 720,
        anchorRef,
        videoUrl: 'https://example.invalid/clip.mp4',
        candidates,
        models,
        onConfirm: (p) => payloads.push(p),
        onClose: () => { closes += 1; },
      }));
    });
    assert.ok(card.querySelector('[data-elrep-unavailable="true"]'));
    assert.equal(card.querySelector('[data-elrep-confirm="true"]').disabled, true);

    await act(async () => {
      window.document.body.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    assert.equal(closes, 1);
  } finally {
    await act(async () => { root.unmount(); });
    anchorEl.remove();
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfCardDeps;
  }
});

test('videoTools.css preserves DESIGN.md v3.0 invariants and shared classes after Phase 3B', () => {
  const cssSrc = readRel('src/canvas/theme/videoTools.css');
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/, 'no bare hex colors');
  assert.doesNotMatch(cssSrc, /rgba?\(/i, 'no bare rgb/rgba colors');
  assert.doesNotMatch(cssSrc, /backdrop-filter/i, 'no backdrop-filter');
  assert.doesNotMatch(cssSrc, /transition:\s*all\b/i, 'no transition: all');
  assert.match(cssSrc, /\.wf-video-intro-checkbox\b/);
  assert.match(cssSrc, /\.wf-video-reshoot-bar__model\b/);
  assert.match(cssSrc, /\.wf-video-reshoot-bar__prompt\b/);
  assert.match(cssSrc, /\.wf-video-reshoot-bar__notice\b/);
  assert.match(cssSrc, /\.wf-video-anchor-chip,\s*\.wf-video-elrep-tab,\s*\.wf-video-elrep-card,/);
});
