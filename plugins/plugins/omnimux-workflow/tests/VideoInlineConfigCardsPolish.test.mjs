/**
 * Regression tests for PR #1473 polish items:
 * 1. Anchor connector stems match the 16px card-to-node gap without a 1px overhang.
 * 2. Both VideoBreakdownModal and VideoElementReplaceModal keep the same DOM node
 *    instance and active focus element when viewport resizing crosses the 640px breakpoint.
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

async function bundlePolishModule() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-anchor-polish-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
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
      name: 'anchor-polish-stubs',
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
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfPolishDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfPolishDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfPolishDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfPolishDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

test('anchor card connector stems align exactly to the 16px gap without 1px overhang', () => {
  const cssSrc = readRel('src/canvas/theme/videoTools.css');
  const rightRule = cssSrc.match(/\.wf-video-anchor-card__connector--right\s*\{([^}]*)\}/);
  const leftRule = cssSrc.match(/\.wf-video-anchor-card__connector--left\s*\{([^}]*)\}/);
  assert.ok(rightRule, 'right connector rule must exist');
  assert.ok(leftRule, 'left connector rule must exist');
  assert.match(rightRule[1], /(?:^|[;\s])left:\s*-16px;/, 'right connector must offset by exact -16px gap');
  assert.match(leftRule[1], /(?:^|[;\s])right:\s*-16px;/, 'left connector must offset by exact -16px gap');
  assert.doesNotMatch(rightRule[1], /-17px/, 'no -17px overhang on right connector');
  assert.doesNotMatch(leftRule[1], /-17px/, 'no -17px overhang on left connector');
});

test('VideoBreakdownModal preserves DOM node instance and active focus when crossing the 640px breakpoint', async () => {
  const window = installDom(1280, 800);
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfPolishDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundlePolishModule();
  const { VideoBreakdownModal, setLocale } = createRequire(import.meta.url)(outfile);

  const anchorEl = window.document.createElement('div');
  anchorEl.getBoundingClientRect = () => ({ left: 100, right: 480, top: 200, bottom: 414, width: 380, height: 214, x: 100, y: 200, toJSON() {} });
  window.document.body.appendChild(anchorEl);
  const anchorRef = { current: anchorEl };

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoBreakdownModal, {
        open: true,
        durationSeconds: 8,
        width: 1920,
        height: 1080,
        anchorRef,
        onConfirm: () => {},
        onClose: () => {},
      }));
    });

    const cardEl = window.document.querySelector('[data-video-breakdown-modal="true"]');
    const dimBtn = cardEl.querySelector('[data-breakdown-dim="shots"]');
    assert.equal(cardEl.getAttribute('data-anchor-mode'), 'anchored');
    // Flush initial rAF focus timer so it cannot steal focus mid-test under CI load.
    await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    dimBtn.focus();
    assert.ok(window.document.activeElement === dimBtn);

    await act(async () => {
      window.innerWidth = 500;
      window.dispatchEvent(new window.Event('resize'));
    });

    const centeredCard = window.document.querySelector('[data-video-breakdown-modal="true"]');
    assert.equal(centeredCard.getAttribute('data-anchor-mode'), 'centered');
    assert.equal(centeredCard.parentElement.getAttribute('role'), 'presentation');
    assert.equal(centeredCard.parentElement.querySelector('.wf-video-anchor-card__connector'), null);
    assert.equal(centeredCard.parentElement.style.left, '');
    assert.ok(centeredCard === cardEl, 'card DOM node must not remount when flipping anchored -> centered');
    assert.ok(window.document.activeElement === dimBtn, 'active focus must remain on dimension button across anchored -> centered');

    await act(async () => {
      window.innerWidth = 1280;
      window.dispatchEvent(new window.Event('resize'));
    });

    const reAnchoredCard = window.document.querySelector('[data-video-breakdown-modal="true"]');
    assert.equal(reAnchoredCard.getAttribute('data-anchor-mode'), 'anchored');
    assert.equal(reAnchoredCard.parentElement.getAttribute('role'), null);
    assert.ok(reAnchoredCard.parentElement.querySelector('.wf-video-anchor-card__connector'));
    assert.ok(reAnchoredCard.parentElement.style.left !== '');
    assert.ok(reAnchoredCard === cardEl, 'card DOM node must not remount when flipping centered -> anchored');
    assert.ok(window.document.activeElement === dimBtn, 'active focus must remain on dimension button across centered -> anchored');
  } finally {
    await act(async () => { root.unmount(); });
    anchorEl.remove();
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfPolishDeps;
  }
});

test('VideoElementReplaceModal preserves DOM node instance and textarea focus when crossing the 640px breakpoint', async () => {
  const window = installDom(1280, 800);
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfPolishDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundlePolishModule();
  const { VideoElementReplaceModal, setLocale } = createRequire(import.meta.url)(outfile);

  const anchorEl = window.document.createElement('div');
  anchorEl.getBoundingClientRect = () => ({ left: 100, right: 480, top: 200, bottom: 414, width: 380, height: 214, x: 100, y: 200, toJSON() {} });
  window.document.body.appendChild(anchorEl);
  const anchorRef = { current: anchorEl };

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoElementReplaceModal, {
        open: true,
        durationSeconds: 8,
        width: 1920,
        height: 1080,
        anchorRef,
        candidates: [],
        models: {
          element_replace: { modelId: 'rep-m', label: 'Replace Model', maxImageRefs: 2, routing: { mode: 'gateway', groupId: 'g1' } },
          motion_transfer: null,
        },
        onConfirm: () => {},
        onClose: () => {},
      }));
    });

    const cardEl = window.document.querySelector('[data-video-elrep-modal="true"]');
    const textareaEl = cardEl.querySelector('textarea');
    assert.equal(cardEl.getAttribute('data-anchor-mode'), 'anchored');
    // Flush initial rAF focus timer so it cannot steal focus mid-test under CI load.
    await act(async () => { await new Promise((r) => setTimeout(r, 15)); });
    textareaEl.focus();
    assert.ok(window.document.activeElement === textareaEl);

    await act(async () => {
      window.innerWidth = 500;
      window.dispatchEvent(new window.Event('resize'));
    });

    const centeredCard = window.document.querySelector('[data-video-elrep-modal="true"]');
    assert.equal(centeredCard.getAttribute('data-anchor-mode'), 'centered');
    assert.equal(centeredCard.parentElement.getAttribute('role'), 'presentation');
    assert.equal(centeredCard.parentElement.querySelector('.wf-video-anchor-card__connector'), null);
    assert.ok(centeredCard === cardEl, 'card DOM node must not remount when flipping anchored -> centered');
    assert.ok(window.document.activeElement === textareaEl, 'active focus must remain in textarea across anchored -> centered');

    await act(async () => {
      window.innerWidth = 1280;
      window.dispatchEvent(new window.Event('resize'));
    });

    const reAnchoredCard = window.document.querySelector('[data-video-elrep-modal="true"]');
    assert.equal(reAnchoredCard.getAttribute('data-anchor-mode'), 'anchored');
    assert.equal(reAnchoredCard.parentElement.getAttribute('role'), null);
    assert.ok(reAnchoredCard.parentElement.querySelector('.wf-video-anchor-card__connector'));
    assert.ok(reAnchoredCard === cardEl, 'card DOM node must not remount when flipping centered -> anchored');
    assert.ok(window.document.activeElement === textareaEl, 'active focus must remain in textarea across centered -> anchored');
  } finally {
    await act(async () => { root.unmount(); });
    anchorEl.remove();
    rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__wfPolishDeps;
  }
});
