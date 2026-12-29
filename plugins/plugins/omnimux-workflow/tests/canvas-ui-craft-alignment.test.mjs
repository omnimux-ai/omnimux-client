/**
 * Behavioral JSDOM + design-system alignment test suite for Issue #632:
 * Mounts real React components (PromptPresetPopover, CanvasRefPickBanner,
 * HeaderControls, FloatingSelectionToolbar) in JSDOM via esbuild and verifies
 * interactive contracts alongside neutral token/popover CSS gates.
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

function extractCssSection(css, startMarker, endMarker) {
  const start = css.indexOf(startMarker);
  assert.notEqual(start, -1, `Missing CSS marker: ${startMarker}`);
  if (!endMarker) return css.slice(start);
  const end = css.indexOf(endMarker, start);
  assert.notEqual(end, -1, `Missing CSS end marker: ${endMarker}`);
  return css.slice(start, end);
}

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
  for (const name of [
    'HTMLElement',
    'HTMLInputElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'FocusEvent',
  ]) {
    if (window[name]) {
      globalThis[name] = window[name];
    }
  }
  const matchMediaMock = () => ({
    matches: false,
    media: '',
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
  window.matchMedia = matchMediaMock;
  globalThis.matchMedia = matchMediaMock;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return window;
}

const moduleCache = new Map();

async function loadBundledComponent(relEntry, exportName = 'default') {
  if (!moduleCache.has(relEntry)) {
    const stubPlugin = {
      name: 'canvas-ui-craft-stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons' }));
        build.onResolve({ filter: /^@xyflow\/react$/ }, (args) => ({ path: args.path, namespace: 'stub-xyflow' }));
        build.onResolve({ filter: /(^|\/)ui(\/index(\.ts)?)?$/ }, (args) => ({ path: args.path, namespace: 'stub-ui' }));

        build.onLoad({ filter: /./, namespace: 'stub-icons' }, () => ({
          contents: [
            "const React = require('react');",
            'const icon = (name) => function StubIcon(props) {',
            "  return React.createElement('span', { 'data-icon': name, 'aria-hidden': props['aria-hidden'] });",
            '};',
            'const names = [',
            "  'AlignHorizontalDistributeCenter', 'AlignVerticalDistributeCenter', 'ArrowLeftRight', 'ArrowUpRight',",
            "  'BookMarked', 'Check', 'ChevronDown', 'Clapperboard', 'Copy', 'Crosshair', 'Ellipsis', 'Eye', 'EyeOff', 'Film',",
            "  'FolderPlus', 'Grid', 'Layers', 'LayoutGrid', 'ListOrdered', 'ListPlus', 'Map', 'Maximize',",
            "  'MessageSquarePlus', 'Mic', 'Minus', 'PackagePlus', 'Pause', 'Play', 'Plus', 'Redo2',",
            "  'RotateCcw', 'Search', 'SplitSquareVertical', 'Trash2', 'Undo2', 'X',",
            '];',
            'const exportsObj = {};',
            'for (const n of names) exportsObj[n] = icon(n);',
            'module.exports = exportsObj;',
          ].join('\n'),
          loader: 'js',
        }));

        build.onLoad({ filter: /./, namespace: 'stub-xyflow' }, () => ({
          contents: [
            'module.exports = {',
            '  useReactFlow: () => globalThis.__wfXyflowStub.flow,',
            '  useStore: (selector) => selector(globalThis.__wfXyflowStub.storeState),',
            '};',
          ].join('\n'),
          loader: 'js',
        }));

        build.onLoad({ filter: /./, namespace: 'stub-ui' }, () => ({
          contents: [
            "const React = require('react');",
            'module.exports = {',
            '  CustomDropdown: (props) => React.createElement("div", { "data-testid": "stub-dropdown" }, props.children),',
            '};',
          ].join('\n'),
          loader: 'js',
        }));
      },
    };

    const result = await esbuild.build({
      entryPoints: [join(WORKFLOW_ROOT, relEntry)],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      jsx: 'automatic',
      write: false,
      logLevel: 'silent',
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
      plugins: [stubPlugin],
    });
    const mod = { exports: {} };
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', 'exports', result.outputFiles[0].text)(pluginRequire, mod, mod.exports);
    moduleCache.set(relEntry, mod.exports);
  }
  return moduleCache.get(relEntry)[exportName];
}

function setInputValue(window, input, nextValue) {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
  descriptor.set.call(input, nextValue);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
}

function clickEl(window, el) {
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

test('AC-1: PromptPresetPopover renders centered modal portal, filters tabs/categories, preserves @ref tokens, and dismisses via Escape/overlay', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;
  const PromptPresetPopover = await loadBundledComponent(
    'src/canvas/editor/components/MaterialNode/ConfigPanel/PromptPresetPopover.tsx',
  );

  const container = window.document.getElementById('root');
  const root = createRoot(container);
  const applied = [];
  const spawned = [];

  try {
    await act(async () => {
      root.render(React.createElement(PromptPresetPopover, {
        currentPrompt: '@ref[node-img-1:1:候选尾帧] initial prompt body',
        materialType: 'video',
        onApplyPrompt: (nextPrompt) => applied.push(nextPrompt),
        onSpawnTextNode: (title, content) => spawned.push({ title, content }),
      }));
    });

    const trigger = container.querySelector('[data-testid="wf-prompt-preset-btn"]');
    assert.ok(trigger, 'Preset trigger button rendered');
    assert.equal(window.document.querySelector('[data-testid="wf-prompt-preset-popover"]'), null, 'Closed initially');

    await act(async () => {
      clickEl(window, trigger);
    });

    const modal = window.document.querySelector('[data-testid="wf-prompt-preset-popover"]');
    assert.ok(modal, 'Modal mounted when opened');
    const overlay = modal.parentElement;
    assert.equal(overlay?.parentElement, window.document.body, 'Portaled directly into document.body');
    assert.equal(overlay?.className, 'wf-modal-overlay wf-canvas-root nodrag nopan');
    assert.equal(modal.className, 'wf-modal-card wf-preset-modal nodrag nopan nowheel');
    assert.equal(modal.getAttribute('aria-modal'), 'true');
    assert.equal(modal.getAttribute('role'), 'dialog');

    const officialCount = modal.querySelectorAll('[data-testid="wf-preset-item"]').length;
    assert.ok(officialCount >= 5, `Expected built-in official presets, got ${officialCount}`);

    // Switch to custom tab (empty before saving) and back to official
    await act(async () => {
      clickEl(window, modal.querySelector('[data-testid="wf-preset-tab-custom"]'));
    });
    assert.ok(modal.querySelector('[data-testid="wf-preset-empty"]'), 'Custom tab shows empty state initially');

    await act(async () => {
      clickEl(window, modal.querySelector('[data-testid="wf-preset-tab-official"]'));
    });

    // Category filter & search query narrow cards
    await act(async () => {
      clickEl(window, modal.querySelector('[data-preset-cat="ecommerce-hero"]'));
    });
    const catFilteredCount = modal.querySelectorAll('[data-testid="wf-preset-item"]').length;
    assert.ok(catFilteredCount > 0 && catFilteredCount < officialCount, 'Category filter narrows visible presets');

    const firstCardTitle = modal.querySelector('.wf-preset-card__title')?.textContent?.trim();
    const searchInput = modal.querySelector('[data-testid="wf-preset-search-input"]');
    await act(async () => {
      setInputValue(window, searchInput, firstCardTitle.slice(0, 4));
    });
    const searchFilteredCount = modal.querySelectorAll('[data-testid="wf-preset-item"]').length;
    assert.ok(searchFilteredCount >= 1 && searchFilteredCount <= catFilteredCount, 'Search input narrows cards cleanly');

    // Append mode preserves both @ref and existing prompt body
    await act(async () => {
      clickEl(window, modal.querySelector('[data-testid="wf-preset-append-btn"]'));
    });
    assert.equal(applied.length, 1);
    assert.match(applied[0], /^@ref\[node-img-1:1:候选尾帧\] initial prompt body\n\n/, 'Append preserves existing @ref and text');
    assert.equal(window.document.querySelector('[data-testid="wf-prompt-preset-popover"]'), null, 'Closes after append');

    // Re-open, apply (replace mode) preserves @ref[node-img-1:1:候选尾帧] and replaces text
    await act(async () => {
      clickEl(window, trigger);
    });
    const modal2 = window.document.querySelector('[data-testid="wf-prompt-preset-popover"]');
    await act(async () => {
      clickEl(window, modal2.querySelector('[data-testid="wf-preset-apply-btn"]'));
    });
    assert.equal(applied.length, 2);
    assert.match(applied[1], /^@ref\[node-img-1:1:候选尾帧\] /, 'Replace preserves @ref[node-img-1:1:候选尾帧] prefix');
    assert.equal(applied[1].includes('initial prompt body'), false, 'Replace swaps body text');

    // Dismiss via Escape and via overlay click
    await act(async () => {
      clickEl(window, trigger);
    });
    assert.ok(window.document.querySelector('[data-testid="wf-prompt-preset-popover"]'));
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(window.document.querySelector('[data-testid="wf-prompt-preset-popover"]'), null, 'Escape dismisses modal');

    await act(async () => {
      clickEl(window, trigger);
    });
    const overlayReopened = window.document.querySelector('[data-testid="wf-prompt-preset-popover"]')?.parentElement;
    await act(async () => {
      clickEl(window, overlayReopened);
    });
    assert.equal(window.document.querySelector('[data-testid="wf-prompt-preset-popover"]'), null, 'Overlay click dismisses modal');
  } finally {
    await act(async () => {
      root.unmount();
    });
    window.document.body.innerHTML = '';
    window.localStorage.clear();
  }
});

test('AC-3: CanvasRefPickBanner renders close icon button, handles return/close clicks, and yields Escape when modal dialog is open', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;
  const CanvasRefPickBanner = await loadBundledComponent(
    'src/canvas/editor/components/CanvasRefPickBanner.tsx',
    'CanvasRefPickBanner',
  );

  const container = window.document.getElementById('root');
  const root = createRoot(container);
  let returnClicks = 0;
  let cancelClicks = 0;

  try {
    await act(async () => {
      root.render(React.createElement(CanvasRefPickBanner, {
        targetLabel: '成片视频',
        pickedCount: 2,
        onReturnToTarget: () => { returnClicks += 1; },
        onCancel: () => { cancelClicks += 1; },
      }));
    });

    const cancelBtn = container.querySelector('[data-testid="wf-ref-pick-cancel-btn"]');
    const returnBtn = container.querySelector('[data-testid="wf-ref-pick-return-btn"]');
    const countBadge = container.querySelector('[data-testid="wf-ref-pick-count"]');
    assert.ok(cancelBtn?.classList.contains('wf-ref-pick-banner__close'), 'Cancel button uses compact close icon class');
    assert.ok((cancelBtn?.getAttribute('aria-label') ?? '').length > 0, 'Close icon button preserves accessible aria-label');
    assert.ok((countBadge?.textContent ?? '').includes('2'), 'Shows picked count');

    await act(async () => {
      clickEl(window, returnBtn);
    });
    assert.equal(returnClicks, 1);

    // Yield Escape while a higher modal dialog is present
    const blockerModal = window.document.createElement('div');
    blockerModal.setAttribute('role', 'dialog');
    blockerModal.setAttribute('aria-modal', 'true');
    window.document.body.appendChild(blockerModal);

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(cancelClicks, 0, 'Escape yields when an aria-modal dialog is open');

    blockerModal.remove();
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(cancelClicks, 1, 'Escape cancels banner once no modal is open');

    await act(async () => {
      clickEl(window, cancelBtn);
    });
    assert.equal(cancelClicks, 2, 'Clicking close button cancels banner');
  } finally {
    await act(async () => {
      root.unmount();
    });
    window.document.body.innerHTML = '';
  }
});

test('AC-4: HeaderControls zoom popover commits Enter/blur with [25, 200] clamp, avoids redundant blur zoomTo, and closes cleanly on Escape', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;

  const zoomToCalls = [];
  globalThis.__wfXyflowStub = {
    storeState: { transform: [0, 0, 1] },
    flow: {
      zoomIn: () => {},
      zoomOut: () => {},
      fitView: () => {},
      zoomTo: (ratio) => zoomToCalls.push(ratio),
    },
  };

  const HeaderControls = await loadBundledComponent('src/canvas/editor/components/HeaderControls.tsx');
  const container = window.document.getElementById('root');
  const root = createRoot(container);

  try {
    await act(async () => {
      root.render(React.createElement(HeaderControls, {
        isMinimapOpen: false,
        onToggleMinimap: () => {},
      }));
    });

    const trigger = container.querySelector('[data-testid="wf-zoom-trigger"]');
    assert.equal(trigger?.textContent?.trim(), '100%');

    await act(async () => {
      clickEl(window, trigger);
    });

    const inputWrap = container.querySelector('.wf-zoom-popover__input-wrap');
    const zoomInput = container.querySelector('[data-testid="wf-zoom-input"]');
    assert.ok(inputWrap, 'Rendered inline % input wrapper');
    assert.ok(zoomInput, 'Rendered zoom input');
    assert.equal(container.querySelector('.wf-zoom-apply'), null, 'No boxed Apply button');
    assert.equal(container.querySelectorAll('.wf-zoom-popover__kbd').length, 3, 'Rendered 3 shortcut hints');

    // Unchanged value on blur should not trigger zoomTo
    await act(async () => {
      zoomInput.focus();
      zoomInput.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
    });
    assert.equal(zoomToCalls.length, 0, 'Blurring unchanged zoom input skips redundant zoomTo');

    // Empty blur reverts input to current zoomPercent without calling zoomTo
    await act(async () => {
      setInputValue(window, zoomInput, '   ');
      zoomInput.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
    });
    assert.equal(zoomInput.value, '100', 'Empty blur reverts zoom input to zoomPercent');
    assert.equal(zoomToCalls.length, 0);

    // Out-of-range low blur clamps 10 -> 25 and keeps popover open
    await act(async () => {
      setInputValue(window, zoomInput, '10');
      zoomInput.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
    });
    assert.deepEqual(zoomToCalls, [0.25], 'Low blur clamps to 25% (0.25)');
    assert.equal(zoomInput.value, '25');
    assert.ok(container.querySelector('.wf-zoom-popover'), 'Popover remains open after blur commit');

    // Escape closes popover when input handles Escape
    await act(async () => {
      zoomInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(container.querySelector('.wf-zoom-popover'), null, 'Escape on zoom input closes popover');

    // Re-open, type 300 + Enter -> clamps to 200 (2.0) and closes
    await act(async () => {
      clickEl(window, trigger);
    });
    const zoomInput2 = container.querySelector('[data-testid="wf-zoom-input"]');
    await act(async () => {
      setInputValue(window, zoomInput2, '300');
    });
    await act(async () => {
      zoomInput2.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    assert.deepEqual(zoomToCalls, [0.25, 2], 'Enter clamps 300 -> 200% (2.0)');
    assert.equal(container.querySelector('.wf-zoom-popover'), null, 'Enter commit closes zoom popover');
  } finally {
    await act(async () => {
      root.unmount();
    });
    window.document.body.innerHTML = '';
    delete globalThis.__wfXyflowStub;
  }
});

test('zoom blur property: changed values send one clamped zoom and unchanged or empty values send none (#632)', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;
  const HeaderControls = await loadBundledComponent('src/canvas/editor/components/HeaderControls.tsx');
  const container = window.document.getElementById('root');
  const root = createRoot(container);
  const zooms = [];
  try {
    for (const current of [100, 25, 200]) {
      globalThis.__wfXyflowStub = {
        storeState: { transform: [0, 0, current / 100] },
        flow: {
          zoomIn() {}, zoomOut() {}, fitView() {},
          zoomTo: ratio => zooms.push(ratio),
        },
      };
      for (const raw of ['10', '24.6', '25', '42.4', '100', '199.6', '200', '300', '']) {
        const expected = raw ? Math.min(200, Math.max(25, Math.round(Number(raw)))) : current;
        zooms.length = 0;
        await act(async () => {
          root.render(React.createElement(HeaderControls, {
            key: `${current}:${raw}`,
            isMinimapOpen: false,
            onToggleMinimap() {},
          }));
        });
        const trigger = container.querySelector('[data-testid="wf-zoom-trigger"]');
        await act(async () => clickEl(window, trigger));
        const input = container.querySelector('[data-testid="wf-zoom-input"]');
        assert.ok(input);
        await act(async () => setInputValue(window, input, raw));
        await act(async () => input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })));
        assert.deepEqual(zooms, expected === current ? [] : [expected / 100], `current=${current} draft=${raw}`);
        assert.equal(input.value, String(expected));
      }
    }
  } finally {
    await act(async () => root.unmount());
    window.close();
    delete globalThis.__wfXyflowStub;
  }
});

test('AC-5: FloatingSelectionToolbar renders group dividers and switches Send-to-Clip inverted CTA strictly on canSendToClip', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;
  const FloatingSelectionToolbar = await loadBundledComponent(
    'src/canvas/editor/components/FloatingSelectionToolbar.tsx',
    'FloatingSelectionToolbar',
  );

  const container = window.document.getElementById('root');
  const root = createRoot(container);
  let sendClipClicks = 0;

  try {
    await act(async () => {
      root.render(React.createElement(FloatingSelectionToolbar, {
        visible: true,
        selectedCount: 2,
        position: { x: 100, y: 80 },
        onGroup: () => {},
        onCreateAsset: () => {},
        onLayout: () => {},
        onDuplicate: () => {},
        onAddToConversation: () => {},
        canAddToConversation: true,
        onSendToClip: () => { sendClipClicks += 1; },
        canSendToClip: false,
      }));
    });

    assert.equal(container.querySelectorAll('.wf-floating-selection-bar__divider').length, 2, 'Two vertical dividers rendered');
    const clipBtnDisabled = container.querySelector('[data-testid="wf-float-send-clip-btn"]');
    assert.equal(clipBtnDisabled?.disabled, true, 'Disabled when canSendToClip=false');
    assert.equal(clipBtnDisabled?.classList.contains('wf-floating-selection-bar__btn--cta'), false, 'No CTA highlight when disabled');
    assert.equal(clipBtnDisabled?.classList.contains('wf-floating-selection-bar__btn--accent'), false);

    await act(async () => {
      root.render(React.createElement(FloatingSelectionToolbar, {
        visible: true,
        selectedCount: 2,
        position: { x: 100, y: 80 },
        onGroup: () => {},
        onCreateAsset: () => {},
        onLayout: () => {},
        onDuplicate: () => {},
        onAddToConversation: () => {},
        canAddToConversation: true,
        onSendToClip: () => { sendClipClicks += 1; },
        canSendToClip: true,
      }));
    });

    const clipBtnEnabled = container.querySelector('[data-testid="wf-float-send-clip-btn"]');
    assert.equal(clipBtnEnabled?.disabled, false, 'Enabled when canSendToClip=true');
    assert.equal(clipBtnEnabled?.classList.contains('wf-floating-selection-bar__btn--cta'), true, 'Inverted CTA class when enabled');
    await act(async () => {
      clickEl(window, clipBtnEnabled);
    });
    assert.equal(sendClipClicks, 1);
  } finally {
    await act(async () => {
      root.unmount();
    });
    window.document.body.innerHTML = '';
  }
});

test('AC-5b: FloatingSelectionToolbar folds secondary and conditional media actions into More menu with mutual exclusivity and Escape dismissal', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;
  const FloatingSelectionToolbar = await loadBundledComponent(
    'src/canvas/editor/components/FloatingSelectionToolbar.tsx',
    'FloatingSelectionToolbar',
  );

  const container = window.document.getElementById('root');
  const root = createRoot(container);
  const calls = { createAsset: 0, duplicate: 0, merge: 0, slideshow: 0 };

  try {
    await act(async () => {
      root.render(React.createElement(FloatingSelectionToolbar, {
        visible: true,
        selectedCount: 2,
        position: { x: 200, y: 120 },
        onGroup: () => {},
        onCreateAsset: () => { calls.createAsset += 1; },
        onLayout: () => {},
        onDuplicate: () => { calls.duplicate += 1; },
        onAddToConversation: () => {},
        canAddToConversation: true,
        onSendToClip: () => {},
        canSendToClip: true,
        showMergeVideos: true,
        canMergeVideos: false,
        onMergeVideos: () => { calls.merge += 1; },
        showSlideshow: true,
        canSlideshow: true,
        onSlideshow: () => { calls.slideshow += 1; },
      }));
    });

    assert.equal(container.querySelectorAll('.wf-floating-selection-bar__divider').length, 2);
    assert.ok(container.querySelector('[data-testid="wf-float-add-chat-btn"]'));
    assert.ok(container.querySelector('[data-testid="wf-float-send-clip-btn"]'));
    assert.ok(container.querySelector('[data-testid="wf-float-layout-btn"]'));
    assert.ok(container.querySelector('[data-testid="wf-float-more-btn"]'));
    assert.equal(container.textContent?.includes('·'), false, 'No middot in compact selection bar');
    assert.equal(container.querySelector('[data-testid="wf-float-create-asset-btn"]'), null);
    assert.equal(container.querySelector('[data-testid="wf-float-duplicate-btn"]'), null);
    assert.equal(container.querySelector('[data-testid="wf-float-merge-videos-btn"]'), null);
    assert.equal(container.querySelector('[data-testid="wf-float-slideshow-btn"]'), null);

    const moreBtn = container.querySelector('[data-testid="wf-float-more-btn"]');
    await act(async () => { clickEl(window, moreBtn); });
    assert.equal(moreBtn.getAttribute('aria-expanded'), 'true');
    const moreMenu = container.querySelector('[data-testid="wf-float-more-menu"]');
    assert.ok(moreMenu);
    assert.equal(moreMenu.textContent?.includes('·'), false, 'No middot in More menu');
    assert.ok(moreMenu.querySelector('.wf-floating-selection-bar__menu-divider'));

    // Disabled item does not fire callback or close menu
    const mergeBtn = moreMenu.querySelector('[data-testid="wf-float-merge-videos-btn"]');
    assert.equal(mergeBtn.disabled, true);
    await act(async () => { clickEl(window, mergeBtn); });
    assert.equal(calls.merge, 0);
    assert.ok(container.querySelector('[data-testid="wf-float-more-menu"]'));

    // Enabled media item fires callback and closes menu
    const slideshowBtn = moreMenu.querySelector('[data-testid="wf-float-slideshow-btn"]');
    await act(async () => { clickEl(window, slideshowBtn); });
    assert.equal(calls.slideshow, 1);
    assert.equal(container.querySelector('[data-testid="wf-float-more-menu"]'), null);

    // Layout and More are mutually exclusive
    await act(async () => { clickEl(window, moreBtn); });
    assert.ok(container.querySelector('[data-testid="wf-float-more-menu"]'));
    const layoutBtn = container.querySelector('[data-testid="wf-float-layout-btn"]');
    await act(async () => { clickEl(window, layoutBtn); });
    assert.equal(container.querySelector('[data-testid="wf-float-more-menu"]'), null);
    assert.equal(layoutBtn.getAttribute('aria-expanded'), 'true');

    // Escape closes active menu
    await act(async () => {
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(layoutBtn.getAttribute('aria-expanded'), 'false');

    // Create asset fires and closes menu
    await act(async () => { clickEl(window, moreBtn); });
    await act(async () => { clickEl(window, container.querySelector('[data-testid="wf-float-create-asset-btn"]')); });
    assert.equal(calls.createAsset, 1);
    assert.equal(container.querySelector('[data-testid="wf-float-more-menu"]'), null);
  } finally {
    await act(async () => {
      root.unmount();
    });
    window.document.body.innerHTML = '';
  }
});

test('AC-1..AC-6: All aligned CSS slices enforce neutral tokens, zero backdrop-filter, zero bare colors, and zero dead accent selectors', () => {
  const cssSrc = readRel('src/canvas/theme/components.css');
  const alignedCssTail = extractCssSection(cssSrc, 'PR 2: Canvas Click-to-Pick Reference Mode');
  const zoomCss = extractCssSection(cssSrc, '.wf-zoom-popover {', '.wf-header-capsule__divider {');
  const floatCss = extractCssSection(cssSrc, '.wf-floating-selection-bar__divider', '.wf-cursor-spawn-popover');

  for (const [label, slice] of [
    ['alignedCssTail', alignedCssTail],
    ['zoomCss', zoomCss],
    ['floatCss', floatCss],
  ]) {
    assert.equal(slice.includes('--dsw-alias-brand-primary'), false, `${label}: must not use --dsw-alias-brand-primary`);
    assert.equal(slice.includes('--wb-accent'), false, `${label}: must not use --wb-accent`);
    assert.equal(slice.includes('backdrop-filter'), false, `${label}: must not use backdrop-filter`);
    assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(slice), false, `${label}: must not contain bare hex/rgb/rgba literals`);
  }

  assert.equal(cssSrc.includes('.wf-floating-selection-bar__btn--accent'), false, 'Dead --accent selection bar rule removed');
  assert.match(alignedCssTail, /\.wf-preset-tab\s*\{[\s\S]*?border:\s*none;/);
  assert.match(alignedCssTail, /\.wf-preset-cat\s*\{[\s\S]*?border:\s*none;/);
  assert.match(alignedCssTail, /\.wf-preset-grid\s*\{[\s\S]*?display:\s*grid;/);
  assert.match(alignedCssTail, /\.wf-preset-card__cta\s*\{[\s\S]*?--dsw-alias-label-primary/);
  assert.match(alignedCssTail, /\.wf-preset-save-btn\s*\{[\s\S]*?--dsw-alias-label-primary/);
  assert.match(alignedCssTail, /\.wf-config-panel__header-chip\s*\{[\s\S]*?height:\s*28px;[\s\S]*?border:\s*none;/);
  assert.match(alignedCssTail, /\.wf-ref-pick-banner\s*\{[\s\S]*?flex-wrap:\s*nowrap;/);
  assert.match(alignedCssTail, /\.wf-ref-pick-banner__close\s*\{[\s\S]*?border:\s*none;/);
  assert.match(floatCss, /\.wf-floating-selection-bar__btn--cta\s*\{[\s\S]*?--dsw-alias-label-primary/);
  assert.match(floatCss, /\.wf-multi-select-handle:hover\s*\{/);
});

test('AC-1 (#799): PromptPresetPopover displays Prompt Presets and English templates when locale is en', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;

  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-en-preset-'));
  const outfile = join(tmpDir, 'en-preset.cjs');
  let root = null;
  let setLocaleFn = null;
  globalThis.__wfEnDeps = {
    react: React,
    'react-dom': pluginRequire('react-dom'),
    'react-dom/client': pluginRequire('react-dom/client'),
    'react/jsx-runtime': pluginRequire('react/jsx-runtime'),
  };
  try {
    await esbuild.build({
      stdin: {
        contents: [
          `export { default as PromptPresetPopover } from './src/canvas/editor/components/MaterialNode/ConfigPanel/PromptPresetPopover.tsx';`,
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
        name: 'en-preset-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons-en' }));
          build.onResolve({ filter: /^react(-dom(\/client)?|\/jsx-runtime)?$/ }, (args) => ({
            path: args.path,
            namespace: 'stub-react-en',
          }));
          build.onLoad({ filter: /./, namespace: 'stub-react-en' }, (args) => ({
            contents: `module.exports = globalThis.__wfEnDeps[${JSON.stringify(args.path)}];`,
            loader: 'js',
          }));
          build.onLoad({ filter: /./, namespace: 'stub-icons-en' }, () => ({
            contents: [
              'const React = globalThis.__wfEnDeps.react;',
              "const icon = (name) => (props) => React.createElement('span', { 'data-icon': name, 'aria-hidden': props['aria-hidden'] });",
              "module.exports = { ArrowUpRight: icon('ArrowUpRight'), BookMarked: icon('BookMarked'), ListPlus: icon('ListPlus'), Search: icon('Search'), Trash2: icon('Trash2'), X: icon('X') };",
            ].join('\n'),
            loader: 'js',
          }));
        },
      }],
    });
    const { PromptPresetPopover, setLocale } = pluginRequire(outfile);
    setLocaleFn = setLocale;

    const container = window.document.getElementById('root');
    root = createRoot(container);
    setLocale('en');
    await act(async () => {
      root.render(React.createElement(PromptPresetPopover, {
        currentPrompt: '',
        materialType: 'video',
        onApplyPrompt: () => {},
        onSpawnTextNode: () => {},
      }));
    });
    const trigger = container.querySelector('[data-testid="wf-prompt-preset-btn"]');
    assert.equal(trigger?.textContent?.trim(), 'Prompt Presets');
    await act(async () => {
      clickEl(window, trigger);
    });
    const modal = window.document.querySelector('[data-testid="wf-prompt-preset-popover"]');
    assert.equal(modal?.getAttribute('aria-label'), 'Prompt Presets');
    const firstCat = modal?.querySelector('.wf-preset-cat')?.textContent?.trim();
    assert.ok(firstCat && !/[\u4e00-\u9fa5]/.test(firstCat), `Expected English category label, got "${firstCat}"`);
    const firstTitle = modal?.querySelector('.wf-preset-card__title')?.textContent?.trim();
    assert.ok(firstTitle && !/[\u4e00-\u9fa5]/.test(firstTitle), `Expected English preset title, got "${firstTitle}"`);
  } finally {
    if (root) {
      await act(async () => {
        root.unmount();
      });
    }
    setLocaleFn?.('zh');
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    delete globalThis.__wfEnDeps;
    window.document.body.innerHTML = '';
    window.localStorage.clear();
  }
});
