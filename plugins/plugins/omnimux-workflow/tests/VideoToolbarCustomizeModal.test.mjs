/**
 * Interactive JSDOM and CSS contract tests for VideoToolbarCustomizeModal
 * (Phase 1 WYSIWYG horizontal 5-slot capsule preview stage).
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

async function bundleCustomizeModule() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-customize-p1-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        `export { VideoToolbarCustomizeModal } from './src/canvas/editor/components/VideoTools/VideoToolbarCustomizeModal.tsx';`,
        `export { DEFAULT_PINNED_VIDEO_TOOLS, MAX_PINNED_VIDEO_TOOLS } from './src/shared/videoTools/registry.ts';`,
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
      name: 'customize-p1-stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons' }));
        build.onResolve({ filter: /^react(-dom(\/client)?|\/jsx-runtime)?$/ }, (args) => ({ path: args.path, namespace: 'stub-react' }));
        build.onLoad({ filter: /./, namespace: 'stub-icons' }, () => ({
          contents: [
            `const React = require('react');`,
            `const icon = (name) => function StubIcon(props) { return React.createElement('span', { 'data-icon': name, className: props.className, 'aria-hidden': props['aria-hidden'] }); };`,
            `export const ChevronLeft = icon('ChevronLeft');`,
            `export const GripVertical = icon('GripVertical');`,
            `export const Plus = icon('Plus');`,
            `export const RotateCcw = icon('RotateCcw');`,
            `export const X = icon('X');`,
          ].join('\n'),
          loader: 'js',
        }));
        build.onLoad({ filter: /./, namespace: 'stub-react' }, (args) => {
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfCustomDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfCustomDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfCustomDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfCustomDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

test('VideoToolbarCustomizeModal renders horizontal 5-slot rail and supports reorder, remove, add, reset, save, and backdrop guard', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfCustomDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleCustomizeModule();
  const mod = createRequire(import.meta.url)(outfile);
  const { VideoToolbarCustomizeModal, DEFAULT_PINNED_VIDEO_TOOLS, MAX_PINNED_VIDEO_TOOLS, setLocale } = mod;

  const saved = [];
  let closeCount = 0;
  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);
  const openerBtn = window.document.createElement('button');
  openerBtn.type = 'button';
  openerBtn.textContent = 'Open';
  window.document.body.appendChild(openerBtn);
  openerBtn.focus();

  const initialPinned = DEFAULT_PINNED_VIDEO_TOOLS.slice(0, 3);
  const render = async (pinned = initialPinned, open = true) => {
    await act(async () => {
      root.render(React.createElement(VideoToolbarCustomizeModal, {
        open,
        pinnedTools: pinned,
        onSave: (next) => saved.push(next),
        onClose: () => { closeCount += 1; },
      }));
    });
  };

  try {
    setLocale('zh');
    await render();

    const dialog = window.document.body.querySelector('[data-video-toolbar-customize="true"]');
    assert.ok(dialog, 'Dialog must mount in portal');
    assert.ok(dialog.querySelector('.wf-video-tools-stage'), 'Horizontal darkroom preview stage must render');
    assert.ok(dialog.querySelector('.wf-video-tools-rail'), 'Horizontal capsule rail must render');
    assert.ok(dialog.querySelector('.wf-video-tools-rail__more'), 'Trailing More preview pill must render');

    const getPinnedIds = () => Array.from(dialog.querySelectorAll('[data-pinned-slot-id]')).map((el) => el.getAttribute('data-pinned-slot-id'));
    assert.deepEqual(getPinnedIds(), initialPinned);
    assert.equal(dialog.querySelectorAll('[data-empty-slot-index]').length, MAX_PINNED_VIDEO_TOOLS - 3);
    assert.equal(dialog.querySelector('[data-video-toolbar-counter="true"]').textContent.trim(), '3 / 5');

    // First slot move-left is disabled; last slot move-right is disabled
    const firstSlot = dialog.querySelector(`[data-pinned-slot-id="${initialPinned[0]}"]`);
    const lastSlot = dialog.querySelector(`[data-pinned-slot-id="${initialPinned[2]}"]`);
    assert.equal(firstSlot.querySelector('button[aria-label="左移"]').disabled, true);
    assert.equal(lastSlot.querySelector('button[aria-label="右移"]').disabled, true);

    // Move first slot right via button, then reorder back via HTML5 drag-and-drop
    await act(async () => {
      firstSlot.querySelector('button[aria-label="右移"]').click();
    });
    assert.deepEqual(getPinnedIds(), [initialPinned[1], initialPinned[0], initialPinned[2]]);

    const dragSource = dialog.querySelector(`[data-pinned-slot-id="${initialPinned[0]}"]`);
    const dropTarget = dialog.querySelector(`[data-pinned-slot-id="${initialPinned[1]}"]`);
    await act(async () => {
      dragSource.dispatchEvent(new window.Event('dragstart', { bubbles: true }));
    });
    await act(async () => {
      dropTarget.dispatchEvent(new window.Event('dragover', { bubbles: true, cancelable: true }));
      dropTarget.dispatchEvent(new window.Event('drop', { bubbles: true, cancelable: true }));
      dragSource.dispatchEvent(new window.Event('dragend', { bubbles: true }));
    });
    assert.deepEqual(getPinnedIds(), [initialPinned[0], initialPinned[1], initialPinned[2]]);

    // Remove middle slot -> empty slots grow to 3
    await act(async () => {
      dialog.querySelector(`[data-pinned-slot-id="${initialPinned[1]}"] button[aria-label="移除"]`).click();
    });
    assert.equal(getPinnedIds().length, 2);
    assert.equal(dialog.querySelectorAll('[data-empty-slot-index]').length, 3);
    assert.equal(dialog.querySelector('[data-video-toolbar-counter="true"]').textContent.trim(), '2 / 5');

    // Add candidates until 5 / 5 -> remaining candidates disabled
    for (let i = 0; i < 3; i += 1) {
      const candidate = dialog.querySelector('[data-candidate-tool-id]:not(:disabled)');
      assert.ok(candidate, `Expected enabled candidate #${i + 1}`);
      await act(async () => { candidate.click(); });
    }
    assert.equal(getPinnedIds().length, MAX_PINNED_VIDEO_TOOLS);
    assert.equal(dialog.querySelectorAll('[data-empty-slot-index]').length, 0);
    assert.equal(dialog.querySelector('[data-video-toolbar-counter="true"]').textContent.trim(), '5 / 5');
    const remainingEnabled = dialog.querySelectorAll('[data-candidate-tool-id]:not(:disabled)');
    assert.equal(remainingEnabled.length, 0, 'Remaining candidates must disable at 5/5');

    // Drag-out from dialog to backdrop must NOT close
    const backdrop = window.document.body.querySelector('.wf-video-tools-backdrop');
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closeCount, 0, 'Drag-out release on backdrop must not close modal');

    // Reset restores defaults
    await act(async () => {
      const resetBtn = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent.includes('恢复默认'));
      assert.ok(resetBtn, 'Reset button must exist');
      resetBtn.click();
    });
    assert.deepEqual(getPinnedIds(), [...DEFAULT_PINNED_VIDEO_TOOLS]);

    // Save passes exact default order and closes
    await act(async () => {
      const saveBtn = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent.trim() === '保存');
      assert.ok(saveBtn, 'Save button must exist');
      saveBtn.click();
    });
    assert.deepEqual(saved, [[...DEFAULT_PINNED_VIDEO_TOOLS]]);
    assert.equal(closeCount, 1);

    // Direct click on backdrop closes modal
    await act(async () => {
      backdrop.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closeCount, 2);

    // Escape closes modal via canvasDismissLayer and closing restores focus to opener
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closeCount, 3);
    await render(initialPinned, false);
    assert.equal(window.document.activeElement, openerBtn, 'Closing modal must restore focus to opener');
  } finally {
    await act(async () => { root.unmount(); });
    openerBtn.remove();
    delete globalThis.__wfCustomDeps;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1 video toolbar customizer copy and CSS obey DESIGN.md v3.0 invariants', () => {
  const i18nSrc = readRel('src/canvas/i18n/domains/videoTools.ts');
  for (const key of [
    'videoTools.customize.previewLabel',
    'videoTools.customize.moveLeft',
    'videoTools.customize.moveRight',
    'videoTools.customize.morePreview',
  ]) {
    const matches = i18nSrc.split(`"${key}"`).length - 1;
    assert.equal(matches, 2, `${key} must be defined in both zh and en locales`);
  }
  const customLines = i18nSrc.split('\n').filter((line) => line.includes('videoTools.customize.'));
  for (const line of customLines) {
    assert.equal(line.includes('·'), false, `Middot forbidden in copy: ${line}`);
  }

  const cssSrc = readRel('src/canvas/theme/videoTools.css');
  assert.match(cssSrc, /\.wf-video-tools-stage\s*\{[\s\S]*?var\(--dsw-alias-bg-mask-photo/);
  assert.match(cssSrc, /\.wf-video-tools-slot-pill\s*\{[\s\S]*?corner-shape:\s*round;/);
  assert.match(cssSrc, /\.wf-video-tools-chip\s*\{[\s\S]*?border:\s*none;/);
  assert.match(cssSrc, /\.wf-video-tools-slot-mini-btn\s*\{[\s\S]*?width:\s*24px;[\s\S]*?height:\s*24px;/);
  assert.doesNotMatch(cssSrc, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(cssSrc, /rgba?\(/i);
  assert.doesNotMatch(cssSrc, /backdrop-filter/i);
  assert.doesNotMatch(cssSrc, /transition:\s*all\b/i);
});
