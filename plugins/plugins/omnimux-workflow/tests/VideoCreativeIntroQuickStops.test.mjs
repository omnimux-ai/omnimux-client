/**
 * Cross-stylesheet regression tests for VideoCreativeIntroModal quick-stop grid (#1539).
 * Prevents host PRODUCT_STAGE_CHROME `[class*="frame"]` grid rules from collapsing the
 * 3-column quick-seek container on the motion tab in fullscreen/split desktop layouts.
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
const REPO_ROOT = join(WORKFLOW_ROOT, '../../..');
const pluginRequire = createRequire(join(WORKFLOW_ROOT, 'package.json'));
const { JSDOM } = pluginRequire('jsdom');
const esbuild = pluginRequire('esbuild');

function extractTemplate(source, anchor) {
  const start = source.indexOf(anchor);
  assert.ok(start >= 0, `missing style anchor: ${anchor}`);
  const bodyStart = start + anchor.length;
  const end = source.indexOf('\n`', bodyStart);
  assert.ok(end > bodyStart, `unterminated style template: ${anchor}`);
  return source.slice(bodyStart, end);
}

function parseGridSelectors(css) {
  const clean = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = re.exec(clean))) {
    const rawHeader = match[1].trim();
    const body = match[2];
    if (!rawHeader || rawHeader.startsWith('@')) continue;
    if (!/grid-template-columns\s*:/i.test(body)) continue;
    for (const part of rawHeader.split(',')) {
      const sel = part.trim();
      if (sel) selectors.push(sel);
    }
  }
  return selectors;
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

async function bundleIntro() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-intro-qs-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        `export { VideoCreativeIntroModal } from './src/canvas/editor/components/VideoTools/VideoCreativeIntroModal.tsx';`,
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
      name: 'intro-qs-stubs',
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
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfIntroQsDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfIntroQsDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfIntroQsDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfIntroQsDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

test('creative intro quick-stops container never matches host PRODUCT_STAGE_CHROME grid rules', async () => {
  const convBoxSrc = readFileSync(join(REPO_ROOT, 'plugins/plugins/omnimux/src/client/conversation-box.js'), 'utf8');
  const chromeCss = extractTemplate(convBoxSrc, 'export const PRODUCT_STAGE_CHROME = `');
  const gridSelectors = parseGridSelectors(chromeCss);
  assert.ok(gridSelectors.length > 0, 'PRODUCT_STAGE_CHROME must yield grid-template-columns selectors');

  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfIntroQsDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };

  const window = installDom();
  let tmpDir;
  let root;

  try {
    const bundled = await bundleIntro();
    tmpDir = bundled.tmpDir;
    const mod = createRequire(import.meta.url)(bundled.outfile);
    mod.setLocale('zh');

    const rootEl = window.document.getElementById('root');
    root = ReactDomClient.createRoot(rootEl);

    await React.act(async () => {
      root.render(React.createElement(mod.VideoCreativeIntroModal, {
        open: true,
        videoUrl: 'https://example.invalid/sample.mp4',
        durationSeconds: 28.1,
        imageModel: {
          modelId: 'img-edit-test',
          label: 'Edit Model',
          routing: { mode: 'gateway', groupId: 'grp-img' },
        },
        videoModel: {
          modelId: 'vid-i2v-test',
          label: 'Motion Model',
          maxImageRefs: 1,
          routing: { mode: 'gateway', groupId: 'grp-vid' },
        },
        onClose: () => {},
        onConfirm: () => {},
      }));
    });

    const motionTab = window.document.querySelector('[data-intro-tab-btn="motion"]');
    assert.ok(motionTab, 'motion tab button must render');
    await React.act(async () => {
      motionTab.click();
    });

    const startBtn = window.document.querySelector('[data-intro-quick-frame="start"]');
    const quarterBtn = window.document.querySelector('[data-intro-quick-frame="quarter"]');
    const middleBtn = window.document.querySelector('[data-intro-quick-frame="middle"]');
    assert.ok(startBtn && quarterBtn && middleBtn, 'all 3 quick-stop buttons must render');

    const container = startBtn.parentElement;
    assert.ok(container, 'quick-stop container must exist');

    const htmlStates = [
      {
        name: 'fullscreen-canvas',
        attrs: {
          'data-omnimux-conversation-collapsed': '',
          'data-omnimux-left-collapsed': '',
          'data-omnimux-sidebar-toggle-topbar': '',
          'data-omnimux-rightbar-open': 'true',
        },
      },
      {
        name: 'split-canvas',
        attrs: {
          'data-omnimux-rightbar-open': 'true',
          'data-omnimux-sidebar-toggle-topbar': '',
        },
      },
    ];

    const html = window.document.documentElement;
    for (const state of htmlStates) {
      for (const attr of [
        'data-omnimux-conversation-collapsed',
        'data-omnimux-left-collapsed',
        'data-omnimux-sidebar-toggle-topbar',
        'data-omnimux-rightbar-open',
      ]) {
        html.removeAttribute(attr);
      }
      for (const [k, v] of Object.entries(state.attrs)) {
        html.setAttribute(k, v);
      }
      for (const sel of gridSelectors) {
        if (sel.includes(':has(')) continue;
        const matched = container.matches(sel);
        assert.equal(
          matched,
          false,
          `in state ${state.name}, host shell rule "${sel}" must not match quick-stop container ".${container.className}"`,
        );
      }
    }

    assert.equal(container.className, 'wf-video-intro-quick-stops');
    assert.equal(/frame/i.test(container.className), false, 'quick-stop container class must avoid substring frame');

    assert.equal(window.document.querySelector('[data-intro-time="true"]')?.textContent, '00:00.0');
    await React.act(async () => {
      quarterBtn.click();
    });
    assert.equal(quarterBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(window.document.querySelector('[data-intro-time="true"]')?.textContent, '00:07.0');
  } finally {
    if (root) {
      await React.act(async () => {
        root.unmount();
      });
    }
    delete globalThis.__wfIntroQsDeps;
    window.close();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('videoTools.css keeps quick-stops 3-column grid and bans display:grid on *frame* selectors', () => {
  const css = readFileSync(join(WORKFLOW_ROOT, 'src/canvas/theme/videoTools.css'), 'utf8');
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let foundQuickStops = false;
  let match;
  while ((match = ruleRe.exec(clean))) {
    const header = match[1].trim();
    const body = match[2];
    if (!header || header.startsWith('@')) continue;
    if (header === '.wf-video-intro-quick-stops') {
      foundQuickStops = true;
      assert.match(body, /display:\s*grid\s*;/);
      assert.match(body, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)\s*;/);
    }
    if (/display:\s*grid\b/i.test(body)) {
      assert.equal(/frame/i.test(header), false, `grid selector "${header}" must avoid substring "frame"`);
    }
  }
  assert.equal(foundQuickStops, true, 'videoTools.css must define .wf-video-intro-quick-stops');
});
