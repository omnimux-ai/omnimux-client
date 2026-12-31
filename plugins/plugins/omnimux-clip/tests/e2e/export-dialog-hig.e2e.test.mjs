import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs';
import { CLIP_API_PREFIX, createClipDispatcher } from '../../src/http/routes.js';
import { resolveClipPaths } from '../../src/paths.js';
import { createProjectStore } from '../../src/store/projectStore.js';

// Exercises the packaged Clip entry + lazy studio chunk against pinned DSH theme
// tokens in headless Chromium with an isolated temporary project store.
const browserRequire = createRequire(new URL('../../../omnimux-browser/package.json', import.meta.url));
const clipRequire = createRequire(new URL('../../package.json', import.meta.url));
const motionRequire = createRequire(clipRequire.resolve('framer-motion'));
const { chromium } = browserRequire('playwright-core');
const clipBundle = process.env.CLIP_TEST_BUNDLE ?? fileURLToPath(new URL('../../lib/client.js', import.meta.url));
const clipStudioBundle = fileURLToPath(new URL('../../lib/client.studio.js', import.meta.url));
const clipSource = readFileSync(clipBundle, 'utf8');
const clipStudioSource = readFileSync(clipStudioBundle, 'utf8');
const clipBuild = { bytes: Buffer.byteLength(clipSource), sha256: createHash('sha256').update(clipSource).digest('hex') };
const canvasStage = '#canvas .omnimux-clip-stage';
const fixture = {
  canvas: { workspaceId: 'ws_export_hig', nodeId: 'composition', projectId: 'clip_node_export_hig' },
  studioProjectId: 'studio-export-hig',
  sessionId: 'session-export-hig',
  windowId: 'window-export-hig',
};
let browser;
let bindings;
let hostStyles;
let fixtureHome;
let pinnedThemeCss;

const hostMarkup = `<!doctype html>
  <style>
    html,body { margin:0; width:100%; height:100%; }
    #canvas { position:absolute; right:0; top:40px; bottom:0; width:575.5px; overflow:hidden; }
    #canvas[data-visible="false"] { visibility:hidden; }
    #studio { position:absolute; inset:40px 0 0 20%; overflow:hidden; }
  </style>
  <div id="overlay"></div>
  <main id="canvas" data-omnimux-canvas-tab data-canvas-workspace-id="ws_export_hig" data-visible="true"></main>
  <div id="studio" hidden></div>`;

function registerClip(React, ReactDOM, createRoot, jsx, isPropValid, primitives, fixture) {
  const dependencies = {
    react: React, 'react-dom': ReactDOM, 'react/jsx-runtime': jsx,
    '@emotion/is-prop-valid': isPropValid, '@deepseek-ai/dsh-client-ui-primitives': primitives,
  };
  const studio = document.getElementById('studio');
  const snapshot = { active: 'en', revision: 0 };
  const studioProjectMeta = { clip: { mode: 'standalone', projectId: fixture.studioProjectId } };
  let studioTab = { id: 'export-hig-studio-tab', meta: studioProjectMeta };
  const listeners = new Set();
  const contributors = new Map();
  window.__omnimuxWorkbench = {
    async open() { return false; },
    getActiveSurface: () => ({
      panelOpen: true, sessionId: fixture.sessionId,
      tabId: studio.hidden ? 'omnimux-workflow:canvas' : 'omnimux-clip:studio',
      instanceId: studio.hidden ? 'export-hig-canvas-tab' : studioTab.id,
    }),
    getCurrentSessionId: () => fixture.sessionId,
    registerContextContributor(tabId, contribute) {
      contributors.set(tabId, contribute);
      return () => { if (contributors.get(tabId) === contribute) contributors.delete(tabId); };
    },
    attachClipContext() {},
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  window.__omnimuxHubEvents = {
    getWindowId: () => fixture.windowId,
    pushViewport: async () => true,
    subscribe: () => () => {},
    registerViewportContributor: () => () => {},
    windowFetch(path, init, id) {
      return fetch(path, { ...init, headers: { ...init.headers, 'x-test-clip-window': id } });
    },
  };
  let messages;
  const chunks = new Map();
  let entryExports = null;
  const req = (id) => {
    if (id === 'omnimux-clip') return entryExports;
    if (!Object.hasOwn(dependencies, id)) throw new Error(`Unexpected Clip dependency ${id}`);
    return dependencies[id];
  };
  req.async = async (spec) => {
    const key = spec.replace(/^\.\//, '');
    if (!chunks.has(key)) await window.__loadClipTestChunk(key);
    const factory = chunks.get(key);
    if (!factory) throw new Error(`Missing chunk ${spec}`);
    return factory(req);
  };
  window.__ModuleLoader__ = { load({ chunk, factory }) {
    if (chunk) { chunks.set(chunk, factory); return; }
    entryExports = factory(req);
    entryExports.apply({
      locale: {
        register: (_namespace, value) => { messages = new Map(Object.entries(value.en)); },
        bind: () => key => messages.get(key) ?? key,
        getSnapshot: () => snapshot,
        subscribe: () => () => {},
      },
      slots: {
        inject: (_seat, register) => register(),
        register: (options, Component) => {
          if (options.name === 'shell.overlay') {
            createRoot(document.getElementById('overlay')).render(React.createElement(Component, options.inject()));
          }
          return () => {};
        },
      },
      inject: (services, register) => {
        if (!services.includes('sidebarRightTabs')) return;
        register({
          sidebarRight: { mounted: { getSnapshot: () => fixture.sessionId, subscribe: () => () => {} } },
          sidebarRightTabs: { register: () => () => {} },
        });
      },
    });
  } };
}

before(async () => {
  fixtureHome = mkdtempSync(join(realpathSync(tmpdir()), 'omnimux-clip-export-hig-'));
  const output = await build({
    stdin: {
      contents: `
        import React from 'react';
        import * as ReactDOM from 'react-dom';
        import { createRoot } from 'react-dom/client';
        import * as jsx from 'react/jsx-runtime';
        import * as isPropValid from ${JSON.stringify(motionRequire.resolve('@emotion/is-prop-valid'))};
        import * as primitives from '@deepseek-ai/dsh-client-ui-primitives';
        (${registerClip})(React, ReactDOM, createRoot, jsx, isPropValid, primitives, ${JSON.stringify(fixture)});
      `,
      resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    },
    bundle: true,
    write: false,
    outfile: 'bindings.js',
    plugins: [dshPrimitivesForTest()],
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  bindings = output.outputFiles.find(file => file.path.endsWith('.js')).text;
  hostStyles = output.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    if (fixtureHome && realpathSync(fixtureHome) === fixtureHome) rmSync(fixtureHome, { recursive: true });
  }
});

function readPinnedThemeCss() {
  const repo = new URL('../../../../../', import.meta.url);
  const { dsh } = JSON.parse(readFileSync(new URL('dsh-version.json', repo), 'utf8'));
  const archive = fileURLToPath(new URL(`app/${dirname(dsh.runtimeSource)}/deepseek-ai-dsh-client-ui-theme-${dsh.runtimePackageVersion}.tgz`, repo));
  const designPlatformCss = execFileSync('tar', ['-xzOf', archive, 'package/src/styles/design-platform.css'], { encoding: 'utf8' });
  const cornerShapeCss = execFileSync('tar', ['-xzOf', archive, 'package/src/styles/corner-shape.css'], { encoding: 'utf8' });
  assert.ok(designPlatformCss.includes('--dsw-alias-bg-base'), 'The pinned DSH theme archive must provide design-platform.css tokens');
  return `${designPlatformCss}\n${cornerShapeCss}`;
}

async function openWorkbench(page, theme) {
  const paths = resolveClipPaths({ homeDir: mkdtempSync(join(fixtureHome, 'page-')) });
  const store = createProjectStore({ paths });
  store.materialize(fixture.studioProjectId, { title: 'Studio project' });
  const workflow = {
    resolveBinding(binding, sessionId) {
      assert.deepEqual(binding, fixture.canvas);
      assert.equal(sessionId, fixture.sessionId);
      return fixture.canvas;
    },
    saveDraft() {},
  };
  const clip = createClipDispatcher({ paths, store, getWorkflowClip: () => workflow });
  const win = { isAlive: () => true, getViewport: () => ({ sessionId: fixture.sessionId }) };
  await page.exposeFunction('__loadClipTestChunk', async key => {
    if (key === 'client.studio.js') await page.addScriptTag({ content: clipStudioSource });
  });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== 'http://127.0.0.1') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: hostMarkup });
    if (url.pathname.startsWith(`${CLIP_API_PREFIX}/`)) {
      const result = await clip.dispatch({
        url: url.pathname + url.search, method: request.method(), body: request.postDataJSON(),
        window: request.headers()['x-test-clip-window'] === fixture.windowId ? win : undefined,
      });
      return route.fulfill({ status: result.status, json: result.body });
    }
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(dark => {
    localStorage.setItem('openreel-onboarding-complete', 'true');
    if (dark) document.addEventListener('DOMContentLoaded', () => {
      document.body.setAttribute('data-ds-dark-theme', '');
    }, { once: true });
  }, theme === 'dark');
  await page.goto('http://127.0.0.1/');
  if (theme) await page.addStyleTag({ content: pinnedThemeCss ??= readPinnedThemeCss() });
  if (hostStyles) await page.addStyleTag({ content: hostStyles });
  await page.addScriptTag({ content: bindings });
  const script = await page.addScriptTag({ content: clipSource });
  const injectedBuild = await script.evaluate(async element => {
    const bytes = new TextEncoder().encode(element.textContent);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { bytes: bytes.length, sha256: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') };
  });
  assert.deepEqual(injectedBuild, clipBuild);
}

async function recordWebm(page, width, height) {
  return page.evaluate(async ({ width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillRect(0, 0, width, height);
    const stream = canvas.captureStream(24);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => recorder.onstop = resolve);
    try {
      recorder.start();
      for (let i = 0; i < 12; i++) {
        ctx.clearRect(0, 0, width, height);
        ctx.fillRect(i, 0, width, height);
        await new Promise(resolve => setTimeout(resolve, 42));
      }
      recorder.stop();
      await stopped;
      return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  }, { width, height });
}

async function openCanvas(page, theme) {
  await openWorkbench(page, theme);
  const bytes = await recordWebm(page, 160, 90);
  await page.evaluate(({ canvasBinding, bytes }) => {
    const videos = [{
      url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'video/webm' })),
      name: 'capture.webm', sourceId: 'capture', sourceVersion: 'v1',
    }];
    window.dispatchEvent(new CustomEvent('omnimux-clip-open', {
      detail: { source: 'canvas', ...canvasBinding, upstreamInputs: { videos } },
    }));
  }, { canvasBinding: fixture.canvas, bytes });
  await page.locator(`${canvasStage} .editor-shell`).waitFor();
  await page.waitForFunction(() => {
    const button = document.querySelector('#canvas .workspace-export');
    return button && !button.disabled;
  });
}

async function measureControls(dialog) {
  await dialog.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
  return dialog.evaluate(element => {
    const pane = element.closest('.omnimux-clip-stage').getBoundingClientRect();
    const inside = ({ left, right, top, bottom, width, height }) =>
      width > 0 && height > 0 && left >= Math.max(0, pane.left) && right <= Math.min(innerWidth, pane.right) &&
      top >= Math.max(0, pane.top) && bottom <= Math.min(innerHeight, pane.bottom);
    const controls = ['Close export dialog', 'Quick Export', 'Cancel', 'Export Video'].map(label => {
      const button = element.querySelector(`button[aria-label="${label}"]`);
      if (!button) return { label, hit: false };
      const rect = button.getBoundingClientRect();
      return {
        label,
        hit: inside(rect) && !button.disabled && [.18, .5, .82].every(x =>
          [.18, .5, .82].every(y => button.contains(document.elementFromPoint(rect.left + x * rect.width, rect.top + y * rect.height)))),
      };
    });
    return { contained: inside(element.getBoundingClientRect()), controls };
  });
}

test('canvas export dialog and all four controls fit local and shifted narrow panes and receive pointers', { timeout: 40_000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  try {
    await openCanvas(page, 'dark');
    const dialog = page.locator(`${canvasStage} [role=dialog]`);
    const open = page.locator(`${canvasStage} .workspace-export`);
    for (const [width, height, paneWidth, right] of [[1280, 840, 575.5, 0], [1480, 840, 675.5, 0], [900, 720, 499.5, 540]]) {
      await page.setViewportSize({ width, height });
      await page.locator('#canvas').evaluate((canvas, [paneWidth, right]) => {
        canvas.style.width = `${paneWidth}px`;
        canvas.style.right = `${right}px`;
      }, [paneWidth, right]);
      await open.click();
      await dialog.waitFor();
      const sample = await measureControls(dialog);
      assert.ok(sample.contained && sample.controls.every(({ hit }) => hit), `${width}×${height}: ${JSON.stringify(sample)}`);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
      await open.click();
      await dialog.getByRole('button', { name: 'Close export dialog' }).click();
      await dialog.waitFor({ state: 'detached' });
    }

    const canvas = page.locator('#canvas');
    await canvas.evaluate(element => { element.style.right = '0px'; });
    await open.click();
    assert.equal((await measureControls(dialog)).contained, true);
    await canvas.evaluate(element => { element.style.right = '540px'; });
    await page.waitForFunction(() => {
      const dialog = document.querySelector('#canvas [role=dialog]');
      return dialog && dialog.getBoundingClientRect().left >= 0;
    }, undefined, { timeout: 3000 });
    const shifted = await measureControls(dialog);
    assert.ok(shifted.contained && shifted.controls.every(({ hit }) => hit), JSON.stringify(shifted));
    await dialog.getByRole('button', { name: 'Close export dialog' }).click();
    await dialog.waitFor({ state: 'detached' });
  } finally {
    await page.close();
  }
});

test('export dialog converges to Apple HIG progressive disclosure across themes and split panes', { timeout: 40_000 }, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  try {
    await openCanvas(page, 'dark');
    await page.locator(`${canvasStage} .workspace-export`).click();
    const dialog = page.locator(`${canvasStage} [role=dialog][data-state=open]`);
    await dialog.waitFor();
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));

    const initial = await dialog.evaluate(el => {
      const header = el.querySelector('.clip-export-header');
      const track = el.querySelector('.clip-export-mode-tabs');
      const activeTab = el.querySelector('.clip-export-mode-tabs [data-state="active"]');
      return {
        hasMiddleDot: /[·•]/.test(el.innerText),
        scrollOverflow: el.scrollWidth > el.clientWidth + 1,
        presetManagerCount: el.querySelectorAll('[data-testid="export-preset-manager"]').length,
        burnInCount: el.querySelectorAll('[data-testid="export-timecode-burn-in"]').length,
        saveVideoCount: el.querySelectorAll('#export-save-video').length,
        activeChipCount: el.querySelectorAll('.clip-export-active-chip').length,
        dialogBg: getComputedStyle(el).backgroundColor,
        headerBg: header ? getComputedStyle(header).backgroundColor : null,
        trackBg: track ? getComputedStyle(track).backgroundColor : null,
        activeTabBg: activeTab ? getComputedStyle(activeTab).backgroundColor : null,
      };
    });
    assert.equal(initial.hasMiddleDot, false, 'Export dialog must not render middle dots or bullets');
    assert.equal(initial.scrollOverflow, false, 'Export dialog must not overflow horizontally on wide viewport');
    assert.equal(initial.presetManagerCount, 0, 'Preset manager must start collapsed');
    assert.equal(initial.burnInCount, 0, 'Burn-in timecode must start collapsed');
    assert.equal(initial.saveVideoCount, 0, 'Save video selector must start collapsed');
    assert.equal(initial.activeChipCount, 0, 'Default state must not render extra status chips on More options bar');
    assert.notEqual(initial.dialogBg, initial.headerBg, 'Dark theme dialog body and header must have distinct tonal surfaces');
    assert.notEqual(initial.trackBg, initial.activeTabBg, 'Dark theme mode segmented track and active pill must differ');

    const pmToggle = dialog.locator('[data-testid="export-preset-manager-toggle"]');
    await pmToggle.click();
    await dialog.locator('[data-testid="export-preset-manager"]').waitFor();
    assert.equal(await pmToggle.getAttribute('aria-expanded'), 'true');
    await pmToggle.click();
    assert.equal(await dialog.locator('[data-testid="export-preset-manager"]').count(), 0);

    const moreToggle = dialog.locator('[data-testid="export-more-options-toggle"]');
    await moreToggle.click();
    await dialog.locator('[data-testid="export-timecode-burn-in"]').waitFor();
    assert.equal(await moreToggle.getAttribute('aria-expanded'), 'true');
    await dialog.locator('#export-burn-in-timecode').click();
    await dialog.locator('#export-burn-in-source').waitFor();
    await dialog.locator('#export-burn-in-position').waitFor();
    const switchContrast = await dialog.evaluate(() => {
      const sw = document.querySelector('#export-use-previews');
      const thumb = sw?.querySelector('span');
      if (!sw || !thumb) return null;
      return {
        checked: sw.getAttribute('data-state'),
        trackBg: getComputedStyle(sw).backgroundColor,
        thumbBg: getComputedStyle(thumb).backgroundColor,
      };
    });
    assert.ok(switchContrast && switchContrast.checked === 'checked', 'Use previews switch must default to checked');
    assert.notEqual(switchContrast.trackBg, switchContrast.thumbBg, 'Checked switch thumb must contrast with its track');
    await dialog.locator('#export-burn-in-timecode').click();
    await moreToggle.click();
    assert.equal(await dialog.locator('[data-testid="export-timecode-burn-in"]').count(), 0);

    await dialog.getByRole('tab', { name: 'Custom', exact: true }).click();
    for (const key of ['encoding', 'audio', 'captions', 'enhance']) {
      const toggle = dialog.locator(`[data-testid="export-custom-toggle-${key}"]`);
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false', `${key} accordion must start collapsed`);
    }
    assert.equal(await dialog.locator('[data-testid="encoder-picker"]').count(), 1, 'EncoderPicker must stay mounted while collapsed so encoderBlocked stays active');
    assert.equal(await dialog.locator('#export-codec').isVisible(), false, 'Encoding controls must be visually hidden while collapsed');
    await dialog.locator('[data-testid="export-custom-toggle-encoding"]').click();
    assert.equal(await dialog.locator('[data-testid="export-custom-toggle-encoding"]').getAttribute('aria-expanded'), 'true');
    await dialog.locator('#export-codec').waitFor({ state: 'visible' });

    await dialog.getByRole('tab', { name: 'Presets', exact: true }).click();
    await page.evaluate(() => {
      document.body.removeAttribute('data-ds-dark-theme');
      document.querySelectorAll('.openreel-studio-root').forEach(el => {
        el.setAttribute('data-theme', 'light');
        el.classList.remove('dark');
      });
    });
    const light = await dialog.evaluate(el => {
      const header = el.querySelector('.clip-export-header');
      const track = el.querySelector('.clip-export-mode-tabs');
      const activeTab = el.querySelector('.clip-export-mode-tabs [data-state="active"]');
      return {
        dialogBg: getComputedStyle(el).backgroundColor,
        headerBg: header ? getComputedStyle(header).backgroundColor : null,
        trackBg: track ? getComputedStyle(track).backgroundColor : null,
        activeTabBg: activeTab ? getComputedStyle(activeTab).backgroundColor : null,
      };
    });
    assert.notEqual(light.dialogBg, light.headerBg, 'Light theme dialog body and header must have distinct tonal surfaces');
    assert.notEqual(light.trackBg, light.activeTabBg, 'Light theme mode segmented track and active pill must differ');

    await page.locator('#canvas').evaluate(pane => { pane.style.width = '499.5px'; });
    await page.waitForFunction(() => {
      const el = document.querySelector('#canvas [role=dialog][data-state=open]');
      return el && el.getBoundingClientRect().width <= 470;
    }, undefined, { timeout: 3000 });
    const split = await dialog.evaluate(el => {
      const plats = el.querySelector('.export-platforms');
      const platRect = plats ? plats.getBoundingClientRect() : null;
      return {
        scrollOverflow: el.scrollWidth > el.clientWidth + 1,
        dialogWidth: Math.round(el.getBoundingClientRect().width),
        platWidth: platRect ? Math.round(platRect.width) : 0,
        platScrollWidth: plats ? plats.scrollWidth : 0,
        platDisplay: plats ? getComputedStyle(plats).flexDirection : '',
      };
    });
    assert.equal(split.scrollOverflow, false, 'Split-pane export dialog must not overflow horizontally');
    assert.equal(split.platDisplay, 'row', 'Split-pane platform browser must switch to horizontal strip');
    assert.ok(split.platWidth >= split.dialogWidth - 6, `Expected full-width horizontal platform strip (${split.platWidth} vs ${split.dialogWidth})`);
    assert.ok(split.platScrollWidth >= split.platWidth, 'Horizontal platform strip must hold all platform pills cleanly');
    const controls = await measureControls(dialog);
    assert.equal(controls.contained && controls.controls.every(({ hit }) => hit), true, JSON.stringify(controls));
  } finally {
    await page.close();
  }
});
