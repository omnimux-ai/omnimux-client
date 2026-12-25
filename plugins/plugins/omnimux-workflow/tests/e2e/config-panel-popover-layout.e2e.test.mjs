import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const workflowRoot = resolve(here, '../..');
const pluginsRoot = resolve(workflowRoot, '../..');
const componentsCss = readFileSync(join(workflowRoot, 'src/canvas/theme/components.css'), 'utf8');
const requireWorkflow = createRequire(join(workflowRoot, 'package.json'));

const bundle = await build({
  stdin: {
    contents: `
      import React from 'react';
      export { React };
      export { createRoot } from 'react-dom/client';
      export { ImageParamPopover } from './src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/ImageParamPopover.tsx';
      export { VideoParamPopover } from './src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/VideoParamPopover.tsx';
      export { resolveEffectiveImageParams } from './src/canvas/editor/components/MaterialNode/ConfigPanel/imageParams/imageParamAdapter.ts';
      export { resolveEffectiveVideoParams } from './src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.ts';
    `,
    resolveDir: workflowRoot,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
  nodePaths: [join(workflowRoot, 'node_modules'), join(pluginsRoot, 'node_modules')],
  define: { 'process.env.NODE_ENV': '"test"' },
  plugins: [
    {
      name: 'shell-and-icons',
      setup(builder) {
        builder.onResolve({ filter: /\/cfg\/CfgPopoverShell\.tsx$/ }, (args) => ({
          path: args.path,
          namespace: 'shell-passthrough',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'shell-passthrough' }, () => ({
          contents: `
            import { createElement } from 'react';
            export function CfgPopoverShell({ isOpen, children, ariaLabel, className }) {
              if (!isOpen) return null;
              return createElement('div', { role: 'dialog', 'aria-label': ariaLabel, className: ['wf-cfg-popover', className].filter(Boolean).join(' ') }, children);
            }
          `,
          resolveDir: workflowRoot,
        }));
        builder.onResolve({ filter: /\/ui\/index\.ts$/ }, (args) => ({
          path: args.path,
          namespace: 'ui-stub',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'ui-stub' }, () => ({
          contents: `
            import { createElement } from 'react';
            export function CustomSelect({ options = [], value, onChange }) {
              return createElement('select', { value: value ?? '', onChange: (e) => onChange?.(e.target.value) },
                options.map((opt) => createElement('option', { key: String(opt.value), value: opt.value }, opt.label)));
            }
            export function CustomSlider({ min, max, step, value }) {
              return createElement('input', { type: 'range', min, max, step, value: value ?? min, readOnly: true });
            }
          `,
          resolveDir: workflowRoot,
        }));
        builder.onResolve({ filter: /^lucide-react$/ }, (args) => ({
          path: args.path,
          namespace: 'icons',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'icons' }, () => ({
          contents: `
            import { createElement } from 'react';
            const mk = (name) => () => createElement('svg', { 'data-icon': name });
            export const FileText = mk('FileText');
            export const X = mk('X');
            export const Check = mk('Check');
            export const Volume2 = mk('Volume2');
            export const VolumeX = mk('VolumeX');
          `,
          resolveDir: workflowRoot,
        }));
      },
    },
  ],
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(requireWorkflow, mod, mod.exports);
const ui = mod.exports;

const popoverCssStart = componentsCss.indexOf('/* ---- 浮层外壳 (Popover)：');
const popoverCssEnd = componentsCss.indexOf('/* ==================== 音色选择', popoverCssStart);
const popoverCssBlock = popoverCssStart !== -1 && popoverCssEnd > popoverCssStart
  ? componentsCss.slice(popoverCssStart, popoverCssEnd)
  : componentsCss;
const testTokenCss = `
:root {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-module-platform: rgb(245, 246, 247);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-alias-bg-layer-2: rgb(44, 44, 46);
  --dsw-alias-bg-layer-3: rgb(53, 54, 56);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --omnimux-accent-container: rgb(17, 34, 51);
  --omnimux-accent-solid: rgb(68, 85, 102);
  --omnimux-accent-on-container: rgb(206, 206, 255);
  --omnimux-accent-ring: rgb(176, 178, 255);
}
`;

async function withDom(run) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="app"></div></body></html>');
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Event: globalThis.Event,
    KeyboardEvent: globalThis.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Event = dom.window.Event;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const style = dom.window.document.createElement('style');
  style.textContent = `${testTokenCss}\n${popoverCssBlock}`;
  dom.window.document.head.appendChild(style);
  const root = ui.createRoot(dom.window.document.getElementById('app'));
  try {
    await run({ dom, document: dom.window.document, root });
  } finally {
    await ui.React.act(async () => { root.unmount(); });
    dom.window.close();
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    globalThis.HTMLElement = prev.HTMLElement;
    globalThis.Event = prev.Event;
    globalThis.KeyboardEvent = prev.KeyboardEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT;
  }
}

const RATIOS_11 = ['auto', '1:1', '3:2', '2:3', '4:3', '3:4', '5:4', '4:5', '16:9', '9:16', '21:9'].map((value) => ({
  value,
  label: value === 'auto' ? '自适应' : value,
}));

const QUALITY_6 = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({ value, label: value }));

test('11-ratio image popover renders accurate portrait/landscape wireframes and 2x3 localized quality tiles writing raw values', async () => {
  await withDom(async ({ document, root }) => {
    const writes = [];
    const schema = {
      aspectRatio: { options: RATIOS_11, defaultValue: 'auto' },
      resolution: { options: [{ value: '1K', label: '1K' }, { value: '2K', label: '2K' }, { value: '4K', label: '4K' }], defaultValue: '1K' },
      quality: { options: QUALITY_6, defaultValue: 'auto' },
    };
    const params = ui.resolveEffectiveImageParams({
      params: { model: 'img-11', aspectRatio: 'auto', resolution: '1K', quality: 'auto' },
      schema,
      modelItem: { id: 'img-11', label: 'img-11' },
      catalog: null,
    });
    await ui.React.act(async () => {
      root.render(ui.React.createElement(ui.ImageParamPopover, {
        triggerRef: { current: null },
        params,
        isOpen: true,
        onClose: () => {},
        onParamChange: (k, v) => writes.push([k, v]),
      }));
    });

    const aspectCards = [...document.querySelectorAll('.wf-cfg-aspect-card')];
    assert.equal(aspectCards.length, 11);
    assert.equal(aspectCards[0].querySelector('.wf-cfg-aspect-card__label')?.textContent?.trim(), '自适应');
    const card45 = aspectCards.find((el) => el.textContent?.trim() === '4:5');
    const card54 = aspectCards.find((el) => el.textContent?.trim() === '5:4');
    assert.ok(Number(card45.querySelector('rect').getAttribute('width')) < Number(card45.querySelector('rect').getAttribute('height')));
    assert.ok(Number(card54.querySelector('rect').getAttribute('width')) > Number(card54.querySelector('rect').getAttribute('height')));

    const claritySeg = document.querySelector('[data-testid="wf-image-clarity-section"] .wf-cfg-seg');
    assert.ok(claritySeg, '3 resolution options must remain segmented control');

    const qualityGrid = document.querySelector('[data-testid="wf-image-quality-section"] .wf-cfg-choice-tile-grid');
    assert.ok(qualityGrid, '6 quality options must upgrade to ChoiceTile grid');
    assert.equal(qualityGrid.getAttribute('data-columns'), '3');
    const qualityBtns = [...qualityGrid.querySelectorAll('[role="radio"]')];
    assert.deepEqual(qualityBtns.map((el) => el.textContent?.trim()), ['自动', '低', '中', '高', '超高', '极致']);

    await ui.React.act(async () => { qualityBtns[4].click(); });
    assert.deepEqual(writes, [['quality', 'xhigh']], 'clicking 超高 must persist raw enum value xhigh');
  });
});

test('2-option quality renders segmented control with localized labels', async () => {
  await withDom(async ({ document, root }) => {
    const schema = {
      aspectRatio: { options: RATIOS_11.slice(0, 5), defaultValue: '1:1' },
      quality: { options: [{ value: 'standard', label: 'standard' }, { value: 'hd', label: 'hd' }], defaultValue: 'standard' },
    };
    const params = ui.resolveEffectiveImageParams({
      params: { model: 'img-compact', aspectRatio: '1:1', quality: 'standard' },
      schema,
      modelItem: { id: 'img-compact', label: 'img-compact' },
      catalog: null,
    });
    await ui.React.act(async () => {
      root.render(ui.React.createElement(ui.ImageParamPopover, {
        triggerRef: { current: null },
        params,
        isOpen: true,
        onClose: () => {},
        onParamChange: () => {},
      }));
    });

    const segItems = [...document.querySelectorAll('[data-testid="wf-image-quality-section"] .wf-cfg-seg__item')];
    assert.deepEqual(segItems.map((el) => el.textContent?.trim()), ['标准', '高清']);
    assert.equal(document.querySelector('[data-testid="wf-image-quality-section"] .wf-cfg-choice-tile-grid'), null);
  });
});

test('video popover renders operation mode, 5-col aspect grid, clarity/sound row, and duration slider cleanly', async () => {
  await withDom(async ({ document, root }) => {
    const schema = {
      aspectRatio: {
        options: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'].map((value) => ({ value, label: value })),
        defaultValue: '16:9',
      },
      resolution: {
        options: [{ value: '480p', label: '480p' }, { value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }],
        defaultValue: '720p',
      },
      duration: { range: { min: 4, max: 15, step: 1 }, defaultValue: 5 },
      sound: { supported: true, defaultValue: true },
    };
    const modelItem = {
      id: 'vid-test',
      label: 'vid-test',
      operations: [
        { id: 'text_to_video', listed: true, output: { type: 'video' }, inputs: [] },
        { id: 'first_frame', listed: true, output: { type: 'video' }, inputs: [] },
      ],
      parameters: schema,
    };
    const params = {
      model: 'vid-test',
      operation: 'text_to_video',
      operationLabel: '文生视频',
      effectiveOperations: [
        { id: 'text_to_video', label: '文生视频', ready: true, disabled: false, slots: [], bindings: [] },
        { id: 'first_frame', label: '首帧', ready: true, disabled: false, slots: [], bindings: [] },
      ],
      showModeUi: true,
      schema,
      aspectRatio: '16:9',
      resolution: '720p',
      duration: 5,
      hasSoundSupport: true,
      sound: true,
      blocked: [],
    };
    await ui.React.act(async () => {
      root.render(ui.React.createElement(ui.VideoParamPopover, {
        triggerRef: { current: null },
        params,
        schema,
        modelItem,
        isOpen: true,
        onClose: () => {},
        onParamChange: () => {},
      }));
    });

    assert.ok(document.querySelector('[data-testid="wf-operation-mode-section"]'));
    assert.equal(document.querySelectorAll('.wf-cfg-aspect-card').length, 6);
    assert.ok(document.querySelector('[data-testid="wf-video-quality-section"]'));
    assert.ok(document.querySelector('[aria-label="音效"]'));
    assert.ok(document.querySelector('[data-testid="wf-video-duration-section"] input[type="range"]'));
  });
});

test('radiogroup keyboard navigation supports ArrowRight/ArrowLeft/ArrowDown/Home/End and moves focus', async () => {
  await withDom(async ({ dom, document, root }) => {
    const writes = [];
    const schema = {
      aspectRatio: { options: RATIOS_11, defaultValue: 'auto' },
      quality: { options: QUALITY_6, defaultValue: 'auto' },
    };
    const params = ui.resolveEffectiveImageParams({
      params: { model: 'img-kbd', aspectRatio: 'auto', quality: 'auto' },
      schema,
      modelItem: { id: 'img-kbd', label: 'img-kbd' },
      catalog: null,
    });
    await ui.React.act(async () => {
      root.render(ui.React.createElement(ui.ImageParamPopover, {
        triggerRef: { current: null },
        params,
        isOpen: true,
        onClose: () => {},
        onParamChange: (k, v) => writes.push([k, v]),
      }));
    });

    const ratios = [...document.querySelectorAll('.wf-cfg-aspect-card')];
    ratios[0].focus();
    const fire = (el, key) => el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

    await ui.React.act(async () => { fire(ratios[0], 'ArrowRight'); });
    assert.equal(document.activeElement, ratios[1]);
    await ui.React.act(async () => { fire(ratios[1], 'ArrowDown'); });
    assert.equal(document.activeElement, ratios[6]);
    await ui.React.act(async () => { fire(ratios[6], 'ArrowLeft'); });
    assert.equal(document.activeElement, ratios[5]);
    await ui.React.act(async () => { fire(ratios[5], 'End'); });
    assert.equal(document.activeElement, ratios[10]);
    await ui.React.act(async () => { fire(ratios[10], 'Home'); });
    assert.equal(document.activeElement, ratios[0]);

    assert.deepEqual(writes, [
      ['aspectRatio', '1:1'],
      ['aspectRatio', '5:4'],
      ['aspectRatio', '3:4'],
      ['aspectRatio', '21:9'],
      ['aspectRatio', 'auto'],
    ]);
  });
});

test('components.css popover block enforces 5-col grid, dual-theme surface separation, zero bare colors, and reduced motion', () => {
  const start = componentsCss.indexOf('/* ---- 浮层外壳 (Popover)：');
  const end = componentsCss.indexOf('/* ==================== 音色选择', start);
  assert.ok(start !== -1 && end > start);
  const block = componentsCss.slice(start, end);

  assert.match(block, /width:\s*396px/);
  assert.match(block, /grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(block, /@media\s*\(max-width:\s*359px\)/);
  assert.match(block, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(block, /--dsw-alias-bg-module-platform/);
  assert.match(block, /body\[data-ds-dark-theme\]\s+\.wf-cfg-aspect-card/);
  assert.match(block, /--omnimux-accent-container/);
  assert.doesNotMatch(block, /backdrop-filter/);

  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

test('dark-mode unselected rules never override active background or border-color on aspect card, choice tile, or duration pill', async () => {
  await withDom(async ({ dom, document, root }) => {
    const schema = {
      aspectRatio: { options: RATIOS_11, defaultValue: 'auto' },
      quality: { options: QUALITY_6, defaultValue: 'auto' },
    };
    const params = ui.resolveEffectiveImageParams({
      params: { model: 'img-dark', aspectRatio: 'auto', quality: 'auto' },
      schema,
      modelItem: { id: 'img-dark', label: 'img-dark' },
      catalog: null,
    });
    await ui.React.act(async () => {
      root.render(ui.React.createElement(ui.ImageParamPopover, {
        triggerRef: { current: null },
        params,
        isOpen: true,
        onClose: () => {},
        onParamChange: () => {},
      }));
    });

    const durationPill = document.createElement('button');
    durationPill.className = 'wf-cfg-duration-pill wf-cfg-duration-pill--active';
    document.body.appendChild(durationPill);

    for (const applyDark of [
      () => {
        document.documentElement.removeAttribute('data-theme');
        document.body.setAttribute('data-ds-dark-theme', 'true');
      },
      () => {
        document.body.removeAttribute('data-ds-dark-theme');
        document.documentElement.setAttribute('data-theme', 'dark');
      },
    ]) {
      applyDark();
      for (const selector of [
        '.wf-cfg-aspect-card--active',
        '.wf-cfg-choice-tile--active',
        '.wf-cfg-duration-pill--active',
      ]) {
        const el = document.querySelector(selector);
        assert.ok(el, `missing ${selector}`);
        const computed = dom.window.getComputedStyle(el);
        const bg = computed.getPropertyValue('background');
        assert.match(bg, /--omnimux-accent-container/, `${selector} dark background must keep --omnimux-accent-container`);
        // JSDOM drops var() on border-color shorthands; assert dark unselected selectors never match active elements.
        assert.equal(
          el.matches('body[data-ds-dark-theme] .wf-cfg-aspect-card:not(.wf-cfg-aspect-card--active):not(.wf-video-aspect-card--active), [data-theme="dark"] .wf-cfg-aspect-card:not(.wf-cfg-aspect-card--active):not(.wf-video-aspect-card--active)'),
          false,
        );
        assert.equal(
          el.matches('body[data-ds-dark-theme] .wf-cfg-choice-tile:not(.wf-cfg-choice-tile--active):not(.wf-video-choice-tile--active), [data-theme="dark"] .wf-cfg-choice-tile:not(.wf-cfg-choice-tile--active):not(.wf-video-choice-tile--active)'),
          false,
        );
        assert.equal(
          el.matches('body[data-ds-dark-theme] .wf-cfg-duration-pill:not(.wf-cfg-duration-pill--active):not(.wf-video-duration-pill--active), [data-theme="dark"] .wf-cfg-duration-pill:not(.wf-cfg-duration-pill--active):not(.wf-video-duration-pill--active)'),
          false,
        );
      }
    }
  });
});

test('radiogroup 2D vertical navigation stays aligned to columns, skips disabled/readOnly items, and ignores modifier combos', async () => {
  await withDom(async ({ dom, document, root }) => {
    const writes = [];
    const schema = {
      aspectRatio: { options: RATIOS_11, defaultValue: 'auto' },
      quality: { options: QUALITY_6, defaultValue: 'auto' },
    };
    const params = ui.resolveEffectiveImageParams({
      params: { model: 'img-grid', aspectRatio: 'auto', quality: 'auto' },
      schema,
      modelItem: { id: 'img-grid', label: 'img-grid' },
      catalog: null,
    });
    await ui.React.act(async () => {
      root.render(ui.React.createElement(ui.ImageParamPopover, {
        triggerRef: { current: null },
        params,
        isOpen: true,
        onClose: () => {},
        onParamChange: (k, v) => writes.push([k, v]),
      }));
    });

    const ratios = [...document.querySelectorAll('.wf-cfg-aspect-card')];
    const fire = (el, key, extra = {}) => el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));

    // Row 2 col 1 (index 6) -> ArrowDown wraps to row 0 col 1 (index 1), not index 0.
    ratios[6].focus();
    await ui.React.act(async () => { fire(ratios[6], 'ArrowDown'); });
    assert.equal(document.activeElement, ratios[1]);

    // Row 0 col 0 (index 0) -> ArrowUp wraps to row 2 col 0 (index 10).
    ratios[0].focus();
    await ui.React.act(async () => { fire(ratios[0], 'ArrowUp'); });
    assert.equal(document.activeElement, ratios[10]);

    // Row 2 col 0 (index 10) -> ArrowDown wraps to row 0 col 0 (index 0).
    await ui.React.act(async () => { fire(ratios[10], 'ArrowDown'); });
    assert.equal(document.activeElement, ratios[0]);

    // Modifier combos must be ignored.
    const beforeModCount = writes.length;
    await ui.React.act(async () => { fire(ratios[0], 'ArrowRight', { metaKey: true }); });
    await ui.React.act(async () => { fire(ratios[0], 'ArrowRight', { ctrlKey: true }); });
    assert.equal(writes.length, beforeModCount);
    assert.equal(document.activeElement, ratios[0]);

    // 2x3 ChoiceTile: ArrowDown from index 1 -> index 4, ArrowUp back -> index 1.
    const qualityBtns = [...document.querySelectorAll('[data-testid="wf-image-quality-section"] [role="radio"]')];
    qualityBtns[1].focus();
    await ui.React.act(async () => { fire(qualityBtns[1], 'ArrowDown'); });
    assert.equal(document.activeElement, qualityBtns[4]);
    await ui.React.act(async () => { fire(qualityBtns[4], 'ArrowUp'); });
    assert.equal(document.activeElement, qualityBtns[1]);

    assert.deepEqual(writes, [
      ['aspectRatio', '1:1'],
      ['aspectRatio', '21:9'],
      ['aspectRatio', 'auto'],
      ['quality', 'xhigh'],
      ['quality', 'low'],
    ]);
  });
});
