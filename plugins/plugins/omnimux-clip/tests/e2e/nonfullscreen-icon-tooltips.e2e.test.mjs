import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { CLIP_API_PREFIX, createClipDispatcher } from '../../src/http/routes.js';
import { resolveClipPaths } from '../../src/paths.js';
import { createProjectStore } from '../../src/store/projectStore.js';

const browserRequire = createRequire(new URL('../../../omnimux-browser/package.json', import.meta.url));
const clipRequire = createRequire(new URL('../../package.json', import.meta.url));
const motionRequire = createRequire(clipRequire.resolve('framer-motion'));
const { chromium } = browserRequire('playwright-core');
const clipBundle = process.env.CLIP_TEST_BUNDLE ?? fileURLToPath(new URL('../../lib/client.js', import.meta.url));
const clipSource = readFileSync(clipBundle, 'utf8');
const clipStudioSource = readFileSync(join(dirname(clipBundle), 'client.studio.js'), 'utf8');
const primitivesClientSource = readFileSync(clipRequire.resolve('@deepseek-ai/dsh-client-ui-primitives/client'), 'utf8');
const clipBuild = { bytes: Buffer.byteLength(clipSource), sha256: createHash('sha256').update(clipSource).digest('hex') };
const studioEditor = '#studio .openreel-studio-root';
const fixture = {
  studioProjectId: 'studio-nonfullscreen-icons',
  sessionId: 'session-nonfullscreen-icons',
  windowId: 'window-nonfullscreen-icons',
};

let browser;
let bindings;
let fixtureHome;
let pinnedThemeCss;

const hostMarkup = `<!doctype html>
  <style>
    html,body { margin:0; width:100%; height:100%; }
    #studio { position:absolute; left:0; top:0; width:760px; height:700px; overflow:hidden; }
  </style>
  <div id="overlay"></div>
  <main id="canvas" data-visible="false" hidden></main>
  <div id="studio" hidden></div>`;

function registerClip(React, ReactDOM, createRoot, jsx, isPropValid, dshStore, fixture) {
  const dependencies = {
    react: React, 'react-dom': ReactDOM, 'react/jsx-runtime': jsx,
    '@emotion/is-prop-valid': isPropValid, '@deepseek-ai/dsh-client-store': dshStore,
  };
  const studio = document.getElementById('studio');
  let snapshot = { active: 'en', revision: 0 };
  const localeListeners = new Set();
  const studioProjectMeta = { clip: { mode: 'standalone', projectId: fixture.studioProjectId } };
  let studioTab = { id: 'nonfullscreen-studio-tab', meta: studioProjectMeta };
  const listeners = new Set();
  const contributors = new Map();
  let renderStudio;
  let dicts;
  const pluginExports = new Map();
  const chunkModules = new Map();
  const chunkResolvers = new Map();

  const mountIconSprite = (symbols) => {
    if (!symbols || document.getElementById('dsw-test-icon-sprite')) return;
    const svgNs = 'http://www.w3.org/2000/svg';
    const dropped = new Set(['xmlns', 'width', 'height', 'class', 'aria-hidden']);
    const sprite = document.createElementNS(svgNs, 'svg');
    sprite.id = 'dsw-test-icon-sprite';
    sprite.setAttribute('aria-hidden', 'true');
    sprite.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    const parser = new DOMParser();
    for (const [id, markup] of Object.entries(symbols)) {
      const root = parser.parseFromString(markup, 'image/svg+xml').documentElement;
      const symbol = document.createElementNS(svgNs, 'symbol');
      for (const { name, value } of root.attributes) {
        if (!dropped.has(name)) symbol.setAttribute(name, value);
      }
      symbol.id = id;
      symbol.append(...[...root.childNodes].map(node => document.importNode(node, true)));
      sprite.append(symbol);
    }
    document.body.prepend(sprite);
  };

  window.setTestLocale = (lang) => {
    snapshot = { active: lang, revision: snapshot.revision + 1 };
    for (const listener of localeListeners) listener();
  };

  window.__omnimuxWorkbench = {
    async open() { return true; },
    getActiveSurface: () => ({
      panelOpen: true, sessionId: fixture.sessionId,
      tabId: 'omnimux-clip:studio', instanceId: studioTab.id,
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

  const makeRequire = (ownerId) => {
    const req = (id) => {
      if (typeof id === 'string' && id.startsWith('./') && ownerId) {
        const key = `${ownerId}:${id.slice(2)}`;
        if (chunkModules.has(key)) return chunkModules.get(key);
      }
      if (pluginExports.has(id)) return pluginExports.get(id);
      if (!Object.hasOwn(dependencies, id)) throw new Error(`Unexpected Clip dependency ${id}`);
      return dependencies[id];
    };
    req.async = (spec) => {
      const chunk = String(spec).replace(/^\.\//, '');
      const key = `${ownerId}:${chunk}`;
      if (chunkModules.has(key)) return Promise.resolve(chunkModules.get(key));
      if (chunkResolvers.has(key)) return chunkResolvers.get(key).promise;
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      chunkResolvers.set(key, { promise, resolve, reject });
      const script = document.createElement('script');
      script.src = `/__clip_chunk__/${encodeURIComponent(chunk)}`;
      script.onerror = () => {
        chunkResolvers.delete(key);
        reject(new Error(`Failed to load Clip chunk ${chunk}`));
      };
      document.head.appendChild(script);
      return promise;
    };
    return req;
  };

  window.setStudioVisible = (visible) => {
    studio.hidden = !visible;
    renderStudio(visible, studioTab);
    for (const listener of listeners) listener();
  };

  window.__ModuleLoader__ = { load({ id, chunk, factory }) {
    const req = makeRequire(id);
    if (chunk) {
      const key = `${id}:${chunk}`;
      const mod = factory(req);
      chunkModules.set(key, mod);
      const pending = chunkResolvers.get(key);
      if (pending) {
        chunkResolvers.delete(key);
        pending.resolve(mod);
      }
      return;
    }
    const mod = factory(req);
    if (id) pluginExports.set(id, mod);
    if (id === '@deepseek-ai/dsh-client-ui-primitives') {
      dependencies[id] = mod;
      mountIconSprite(mod.ICON_SYMBOLS);
      return;
    }
    mod.apply({
      locale: {
        register: (_namespace, value) => { dicts = value; },
        bind: () => key => {
          const table = snapshot.active.startsWith('zh') ? dicts?.zh : dicts?.en;
          return table?.[key] ?? dicts?.en?.[key] ?? key;
        },
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          localeListeners.add(listener);
          return () => localeListeners.delete(listener);
        },
      },
      slots: {
        inject: (_seat, register) => register(),
        register: (options, Component) => {
          if (options.name === 'sidebar.right.pane.tab' && options.key === 'omnimux-tab:omnimux-clip:studio') {
            const root = createRoot(studio);
            renderStudio = (visible, tab) => {
              const useTabInfo = () => ({
                tab: {
                  id: tab.id,
                  kind: 'omnimux-clip:studio',
                  title: tab.title,
                  visible,
                  navigation: { revision: 0, params: { meta: tab.meta } },
                  signal: new AbortController().signal,
                  actions: { close() {} },
                },
              });
              root.render(React.createElement(Component, { key: tab.id, sessionId: fixture.sessionId, useTabInfo }));
            };
            return () => root.unmount();
          }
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

function readPinnedThemeCss() {
  const repo = new URL('../../../../../', import.meta.url);
  const { dsh } = JSON.parse(readFileSync(new URL('dsh-version.json', repo), 'utf8'));
  const archive = new URL(`app/${dirname(dsh.runtimeSource)}/deepseek-ai-dsh-client-ui-theme-${dsh.runtimePackageVersion}.tgz`, repo);
  const tar = gunzipSync(readFileSync(archive));
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const rawName = header.subarray(0, 100).toString('utf8');
    const nameEnd = rawName.indexOf('\0');
    const name = nameEnd >= 0 ? rawName.slice(0, nameEnd) : rawName;
    const rawSize = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const size = rawSize ? parseInt(rawSize, 8) : 0;
    const dataStart = offset + 512;
    if (name === 'package/src/styles/design-platform.css') {
      const css = tar.subarray(dataStart, dataStart + size).toString('utf8');
      assert.ok(css.includes('--dsw-alias-bg-base'), 'design-platform.css must define --dsw-alias-bg-base');
      return css;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  throw new Error('Could not find package/src/styles/design-platform.css in pinned theme archive');
}

before(async () => {
  fixtureHome = mkdtempSync(join(realpathSync(tmpdir()), 'omnimux-clip-icons-'));
  const output = await build({
    stdin: {
      contents: `
        import React from 'react';
        import * as ReactDOM from 'react-dom';
        import { createRoot } from 'react-dom/client';
        import * as jsx from 'react/jsx-runtime';
        import * as isPropValid from ${JSON.stringify(motionRequire.resolve('@emotion/is-prop-valid'))};
        import * as dshStore from ${JSON.stringify(clipRequire.resolve('@deepseek-ai/dsh-client-store'))};
        (${registerClip})(React, ReactDOM, createRoot, jsx, isPropValid, dshStore, ${JSON.stringify(fixture)});
      `,
      resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
    },
    bundle: true,
    write: false,
    outfile: 'bindings.js',
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  bindings = output.outputFiles.find(file => file.path.endsWith('.js')).text;
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    if (fixtureHome && realpathSync(fixtureHome) === fixtureHome) rmSync(fixtureHome, { recursive: true });
  }
});

async function openStudio(page, { theme = 'dark', width = 760, height = 700, fullscreen = false } = {}) {
  const paths = resolveClipPaths({ homeDir: mkdtempSync(join(fixtureHome, 'page-')) });
  const store = createProjectStore({ paths });
  store.materialize(fixture.studioProjectId, { title: 'Studio project' });
  const clip = createClipDispatcher({ paths, store });
  const win = { isAlive: () => true, getViewport: () => ({ sessionId: fixture.sessionId }) };
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== 'http://127.0.0.1') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: hostMarkup });
    if (url.pathname === '/__clip_chunk__/client.studio.js') {
      return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: clipStudioSource });
    }
    if (url.pathname.startsWith(`${CLIP_API_PREFIX}/`)) {
      const contentType = request.headers()['content-type'] ?? '';
      const body = contentType.includes('application/json') ? request.postDataJSON() : undefined;
      const result = await clip.dispatch({
        url: url.pathname + url.search, method: request.method(), body,
        window: request.headers()['x-test-clip-window'] === fixture.windowId ? win : undefined,
      });
      return route.fulfill({ status: result.status, json: result.body });
    }
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(dark => {
    localStorage.setItem('openreel-onboarding-complete', 'true');
    if (dark) {
      document.addEventListener('DOMContentLoaded', () => {
        document.body.setAttribute('data-ds-dark-theme', '');
      }, { once: true });
    }
  }, theme === 'dark');
  await page.goto('http://127.0.0.1/');
  await page.addStyleTag({ content: pinnedThemeCss ??= readPinnedThemeCss() });
  await page.addScriptTag({ content: bindings });
  await page.addScriptTag({ content: primitivesClientSource });
  const script = await page.addScriptTag({ content: clipSource });
  const injectedBuild = await script.evaluate(async element => {
    const bytes = new TextEncoder().encode(element.textContent);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { bytes: bytes.length, sha256: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') };
  });
  assert.deepEqual(injectedBuild, clipBuild);

  await page.evaluate(({ w, h, fs }) => {
    const studio = document.getElementById('studio');
    studio.style.width = `${w}px`;
    studio.style.height = `${h}px`;
    document.documentElement.setAttribute('data-omnimux-rightbar-open', 'true');
    if (fs) document.documentElement.setAttribute('data-omnimux-rightbar-fullscreen', 'true');
    else document.documentElement.removeAttribute('data-omnimux-rightbar-fullscreen');
    window.setStudioVisible(true);
  }, { w: width, h: height, fs: fullscreen });

  const studio = page.locator(studioEditor);
  await studio.locator('.editor-workspace').waitFor();
  return studio;
}

async function readTooltipInBounds(page, studio, label) {
  const tip = studio.locator('.clip-tooltip-content').last();
  await tip.waitFor({ state: 'visible', timeout: 3000 });
  const info = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    const tips = [...root.querySelectorAll('.clip-tooltip-content')];
    const visibleTips = tips.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    });
    const tipEl = visibleTips.at(-1);
    const rr = root.getBoundingClientRect();
    const tr = tipEl.getBoundingClientRect();
    return {
      count: visibleTips.length,
      text: tipEl.textContent.trim(),
      width: tr.width,
      height: tr.height,
      inBounds: tr.left >= rr.left - 1 && tr.right <= rr.right + 1 && tr.top >= rr.top - 1 && tr.bottom <= rr.bottom + 1,
      rr: { l: rr.left, r: rr.right, t: rr.top, b: rr.bottom },
      tr: { l: tr.left, r: tr.right, t: tr.top, b: tr.bottom },
      bg: getComputedStyle(tipEl).backgroundColor,
      animationName: getComputedStyle(tipEl).animationName,
      truncated: tipEl.scrollWidth > tipEl.clientWidth + 1,
    };
  }, studioEditor);
  assert.equal(info.count, 1, `expected single tooltip for ${label}, got ${info.count}`);
  assert.equal(info.inBounds, true, `tooltip clipped outside editor bounds for ${label}: ${JSON.stringify(info)}`);
  assert.equal(info.truncated, false, `tooltip text truncated horizontally for ${label}: ${JSON.stringify(info)}`);
  assert.ok(info.text.length > 0, `tooltip text empty for ${label}`);
  assert.notEqual(info.bg, 'rgba(0, 0, 0, 0)', `tooltip must have opaque background for ${label}`);
  return info;
}

test('non-fullscreen 760px and 1040px icon-first controls, menus, tooltips, and focus work cleanly', async (t) => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, colorScheme: 'dark' });
  try {
    const studio = await openStudio(page, { theme: 'dark', width: 760, height: 700, fullscreen: false });
    await studio.locator('.editor-shell.editor-compact').waitFor();

    const sizes760 = await studio.evaluate((el) => {
      const rectW = (sel) => el.querySelector(sel)?.getBoundingClientRect().width ?? 0;
      const disp = (sel) => {
        const node = el.querySelector(sel);
        return node ? getComputedStyle(node).display : 'none';
      };
      return {
        drawerDisplay: disp('.clip-drawer-toggle'),
        aiW: rectW('.omnimux-clip-ai-edit'),
        recipeW: rectW('.omnimux-clip-export-recipe'),
        exportW: rectW('.workspace-export[data-export-state="idle"]'),
        savedW: rectW('.workspace-saved'),
        trackW: rectW('.workspace-timeline-track-trigger'),
        dockW: rectW('.editor-workspace-tabs-track'),
        modeW: rectW('.clip-ui-mode-toggle'),
      };
    });
    assert.equal(sizes760.drawerDisplay, 'none');
    assert.ok(sizes760.aiW <= 29, `aiW=${sizes760.aiW}`);
    assert.ok(sizes760.recipeW <= 29, `recipeW=${sizes760.recipeW}`);
    assert.ok(sizes760.exportW <= 29, `exportW=${sizes760.exportW}`);
    assert.ok(sizes760.savedW <= 28, `savedW=${sizes760.savedW}`);
    assert.ok(sizes760.trackW <= 27, `trackW=${sizes760.trackW}`);
    assert.ok(sizes760.dockW <= 289, `dockW=${sizes760.dockW}`);
    assert.ok(sizes760.modeW > 40, `mode toggle must remain visible with labels, got ${sizes760.modeW}`);

    // Simple Mode must hide disabled pro-only tooltip wrappers so no phantom flex gaps remain
    const visibleProWraps = await studio.evaluate((el) => {
      const wraps = [...el.querySelectorAll('[data-preview-playback] .clip-tooltip-disabled-wrap[data-clip-pro-only="true"], [data-preview-tools] .clip-tooltip-disabled-wrap[data-clip-pro-only="true"]')];
      return {
        total: wraps.length,
        visible: wraps.filter((n) => getComputedStyle(n).display !== 'none').length,
      };
    });
    assert.ok(visibleProWraps.total >= 4, `expected disabled pro-only wrappers on empty timeline, got ${JSON.stringify(visibleProWraps)}`);
    assert.equal(visibleProWraps.visible, 0, `Simple Mode must hide pro-only tooltip wrappers: ${JSON.stringify(visibleProWraps)}`);

    // English hover tooltips
    const aiBtn = studio.locator('.omnimux-clip-ai-edit');
    await aiBtn.hover();
    assert.match((await readTooltipInBounds(page, studio, 'AI Edit')).text, /AI Edit/);

    const recipeWrap = studio.locator('.clip-tooltip-disabled-wrap').filter({ has: page.locator('.omnimux-clip-export-recipe') });
    await recipeWrap.hover();
    assert.match((await readTooltipInBounds(page, studio, 'Save as recipe')).text, /Add clips before saving as a recipe/);

    const exportWrap = studio.locator('.clip-tooltip-disabled-wrap').filter({ has: page.locator('.workspace-export') });
    await exportWrap.hover();
    assert.match((await readTooltipInBounds(page, studio, 'Export')).text, /Add media or text to the timeline to export/);

    const selectTool = studio.locator('.workspace-timeline-toolbar button').first();
    await selectTool.hover();
    const selectTip = (await readTooltipInBounds(page, studio, 'Selection tool')).text;
    assert.match(selectTip, /Selection tool/);
    assert.match(selectTip, /V/);

    // Disabled wrapped TLTool must keep identical 28x28 and 7px radius parity with enabled siblings
    const disabledToolParity = await studio.evaluate((el) => {
      const btn = el.querySelector('.workspace-timeline-toolbar > .clip-tooltip-disabled-wrap > button');
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), radius: getComputedStyle(btn).borderRadius };
    });
    assert.deepEqual(disabledToolParity, { w: 28, h: 28, radius: '7px' }, 'Disabled wrapped TLTool must match 28x28 and 7px radius');

    const addTrackBtn = studio.locator('.workspace-timeline-track-trigger');
    await addTrackBtn.hover();
    assert.match((await readTooltipInBounds(page, studio, 'Add track')).text, /Add track/);
    const trackRadius760 = await addTrackBtn.evaluate((btn) => getComputedStyle(btn).borderRadius);
    assert.equal(trackRadius760, '9999px', `Add track must retain circular 9999px radius in compact mode, got ${trackRadius760}`);

    const mediaTab = studio.locator('.editor-workspace-tabs-track button').nth(1);
    await mediaTab.hover();
    assert.match((await readTooltipInBounds(page, studio, 'Media tab')).text, /Media/);

    // Clicking Add track still opens its dropdown menu and preserves data-state="open"
    await addTrackBtn.click();
    const menu = studio.locator('[role="menu"]').last();
    await menu.waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await addTrackBtn.getAttribute('data-state'), 'open', 'DropdownMenuTrigger must retain data-state="open" inside ClipTooltip');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden', timeout: 3000 });

    // Focus reveals tooltip and Escape dismisses it
    await page.mouse.move(1, 1);
    await page.waitForTimeout(120);
    await addTrackBtn.focus();
    await readTooltipInBounds(page, studio, 'Add track focus');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const afterEscCount = await studio.evaluate((el) =>
      [...el.querySelectorAll('.clip-tooltip-content')].filter((n) => n.getBoundingClientRect().width > 0).length);
    assert.equal(afterEscCount, 0, 'Escape must dismiss active tooltip');

    // Reduced motion suppresses keyframe animation on tooltip content
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await aiBtn.hover();
    const reducedTip = await readTooltipInBounds(page, studio, 'AI Edit reduced motion');
    assert.equal(reducedTip.animationName, 'none', 'prefers-reduced-motion must disable tooltip keyframe animation');
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    // AI Edit keeps keyboard focus-visible state inside ClipTooltip
    await aiBtn.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const aiFocus = await aiBtn.evaluate((btn) => ({
      active: document.activeElement === btn,
      focusVisible: btn.matches(':focus-visible'),
    }));
    assert.deepEqual(aiFocus, { active: true, focusVisible: true });

    // 1040px non-fullscreen keeps drawer toggle visible and topbar actions pure icon
    await page.evaluate(() => {
      document.getElementById('studio').style.width = '1040px';
    });
    await page.waitForTimeout(200);
    const sizes1040 = await studio.evaluate((el) => {
      const rectW = (sel) => el.querySelector(sel)?.getBoundingClientRect().width ?? 0;
      const drawer = el.querySelector('.clip-drawer-toggle');
      return {
        nonFsAttr: el.getAttribute('data-clip-non-fullscreen'),
        drawerDisplay: drawer ? getComputedStyle(drawer).display : 'none',
        aiW: rectW('.omnimux-clip-ai-edit'),
        recipeW: rectW('.omnimux-clip-export-recipe'),
        exportW: rectW('.workspace-export[data-export-state="idle"]'),
      };
    });
    assert.equal(sizes1040.nonFsAttr, 'true');
    assert.notEqual(sizes1040.drawerDisplay, 'none', 'drawer toggle must stay visible at 1040px non-fullscreen');
    assert.ok(sizes1040.aiW <= 29, `1040px aiW=${sizes1040.aiW}`);
    assert.ok(sizes1040.recipeW <= 29, `1040px recipeW=${sizes1040.recipeW}`);
    assert.ok(sizes1040.exportW <= 29, `1040px exportW=${sizes1040.exportW}`);

    const drawerBtn = studio.locator('.clip-drawer-toggle');
    await drawerBtn.hover();
    assert.match((await readTooltipInBounds(page, studio, 'Drawer toggle')).text, /library sidebar/i);

    t.diagnostic(JSON.stringify({ injectedBuild: clipBuild, sizes760, sizes1040 }));
  } finally {
    await page.close();
  }
});

test('zh-CN dark/light tooltips, sprite icons, 390px narrow dock menu, and 1440px fullscreen restoration', async (t) => {
  const shotsDir = process.env.CLIP_UI_SHOTS_DIR || '';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  try {
    const studio = await openStudio(page, { theme: 'dark', width: 760, height: 700, fullscreen: false });
    await studio.locator('.editor-shell.editor-compact').waitFor();
    await page.evaluate(() => window.setTestLocale('zh-CN'));
    await page.waitForTimeout(150);

    // Confirm real host icon sprite symbol backs IconSparkleMedium
    const spriteCheck = await page.evaluate(() => {
      const use = document.querySelector('.omnimux-clip-ai-edit svg use');
      const href = use?.getAttribute('href') || '';
      const symbol = href ? document.querySelector(href) : null;
      return { href, hasSymbol: Boolean(symbol) };
    });
    assert.equal(spriteCheck.hasSymbol, true, `expected sprite symbol for AI Edit icon, got ${JSON.stringify(spriteCheck)}`);

    // 760px dark AI Edit tooltip
    const aiBtn = studio.locator('.omnimux-clip-ai-edit');
    await aiBtn.hover();
    assert.match((await readTooltipInBounds(page, studio, 'zh AI 剪辑')).text, /AI 剪辑/);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-dark-760-ai-tooltip.png'), clip: { x: 0, y: 0, width: 760, height: 700 } });

    // Disabled Save as recipe & Add track & disabled Go to start
    const recipeWrap = studio.locator('.clip-tooltip-disabled-wrap').filter({ has: page.locator('.omnimux-clip-export-recipe') });
    await recipeWrap.hover();
    assert.match((await readTooltipInBounds(page, studio, 'zh 保存配方')).text, /请先在时间轴添加片段后再保存配方/);

    const addTrackBtn = studio.locator('.workspace-timeline-track-trigger');
    await addTrackBtn.hover();
    assert.match((await readTooltipInBounds(page, studio, 'zh 添加轨道')).text, /添加轨道/);

    const goToStartWrap = studio.locator('.clip-tooltip-disabled-wrap').filter({ has: page.locator('[aria-label="跳至开头"]') });
    await goToStartWrap.hover();
    const zhStartTip = (await readTooltipInBounds(page, studio, 'zh 跳至开头')).text;
    assert.match(zhStartTip, /跳至开头/);
    assert.match(zhStartTip, /Home/);

    // 760px light Selection tool tooltip
    await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'));
    await page.waitForTimeout(150);
    const selectTool = studio.locator('.workspace-timeline-toolbar button').first();
    await selectTool.hover();
    const zhSelectTip = (await readTooltipInBounds(page, studio, 'zh Light 选择工具')).text;
    assert.match(zhSelectTip, /选择工具/);
    assert.match(zhSelectTip, /V/);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-light-760-select-tooltip.png'), clip: { x: 0, y: 0, width: 760, height: 700 } });

    // 390px dark narrow dock pure icons + Import dropdown click
    await page.evaluate(() => {
      document.body.setAttribute('data-ds-dark-theme', '');
      document.getElementById('studio').style.width = '390px';
    });
    await page.waitForTimeout(150);
    const narrow = await studio.evaluate((el) => ({
      dockW: el.querySelector('.editor-workspace-tabs-track')?.getBoundingClientRect().width ?? 0,
      labelW: el.querySelector('.editor-workspace-tab-label')?.getBoundingClientRect().width ?? 0,
    }));
    assert.ok(narrow.dockW <= 193, `390px dockW=${narrow.dockW}`);
    assert.ok(narrow.labelW <= 2, `390px tab label must be hidden, got ${narrow.labelW}`);

    const mediaTab = studio.locator('.editor-workspace-tabs-track button').nth(1);
    await mediaTab.hover();
    assert.match((await readTooltipInBounds(page, studio, 'zh 390px 素材')).text, /素材/);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-dark-390-media-tooltip.png'), clip: { x: 0, y: 0, width: 390, height: 700 } });

    await mediaTab.click();
    const importBtn = studio.locator('button[aria-label="导入媒体"]').first();
    await importBtn.waitFor({ state: 'visible', timeout: 3000 });
    const importOverflow = await importBtn.evaluate((btn) => ({
      scrollW: btn.scrollWidth,
      clientW: btn.clientWidth,
      width: btn.getBoundingClientRect().width,
    }));
    assert.ok(importOverflow.scrollW <= importOverflow.clientW + 1, `Import button overflows horizontally: ${JSON.stringify(importOverflow)}`);
    await importBtn.click();
    const importMenu = studio.locator('[role="menu"]').last();
    await importMenu.waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await importBtn.getAttribute('data-state'), 'open', 'Import DropdownMenuTrigger must retain data-state="open" inside ClipTooltip');
    await page.keyboard.press('Escape');
    await importMenu.waitFor({ state: 'hidden', timeout: 3000 });

    // 1440px fullscreen restores full text labels
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-omnimux-rightbar-fullscreen', 'true');
      const studioEl = document.getElementById('studio');
      studioEl.style.width = '1440px';
      studioEl.style.height = '900px';
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.mouse.move(1, 1);
    await page.waitForTimeout(200);
    const full = await studio.evaluate((el) => ({
      nonFsAttr: el.getAttribute('data-clip-non-fullscreen'),
      aiW: el.querySelector('.omnimux-clip-ai-edit')?.getBoundingClientRect().width ?? 0,
      recipeW: el.querySelector('.omnimux-clip-export-recipe')?.getBoundingClientRect().width ?? 0,
      exportW: el.querySelector('.workspace-export')?.getBoundingClientRect().width ?? 0,
      trackW: el.querySelector('.workspace-timeline-track-trigger')?.getBoundingClientRect().width ?? 0,
    }));
    assert.equal(full.nonFsAttr, null);
    assert.ok(full.aiW > 50, `fullscreen aiW=${full.aiW}`);
    assert.ok(full.recipeW > 56, `fullscreen recipeW=${full.recipeW}`);
    assert.ok(full.exportW > 50, `fullscreen exportW=${full.exportW}`);
    assert.ok(full.trackW > 40, `fullscreen trackW=${full.trackW}`);
    const mediaParity = await studio.evaluate((el) => {
      const search = el.querySelector('.workspace-media-toolbar .workspace-search');
      const imp = el.querySelector('.workspace-media-toolbar [data-media-action="import"]');
      if (!search || !imp) return null;
      return {
        searchH: search.getBoundingClientRect().height,
        importH: imp.getBoundingClientRect().height,
        importRadius: getComputedStyle(imp).borderRadius,
      };
    });
    assert.ok(mediaParity, 'Expected search box and Import button in fullscreen Media panel');
    assert.ok(Math.abs(mediaParity.importH - mediaParity.searchH) <= 1, `Import height must match search box: ${JSON.stringify(mediaParity)}`);
    assert.equal(Math.round(mediaParity.importH), 30, `Import height must be 30px: ${JSON.stringify(mediaParity)}`);
    assert.equal(mediaParity.importRadius, '7px', `Import border-radius must be 7px: ${JSON.stringify(mediaParity)}`);
    const importBtnFull = studio.locator('.workspace-media-toolbar [data-media-action="import"]').first();
    const importIdleBg = await importBtnFull.evaluate((btn) => getComputedStyle(btn).backgroundColor);
    await importBtnFull.hover();
    const importHoverBg = await importBtnFull.evaluate(async (btn, idle) => {
      const deadline = performance.now() + 500;
      let bg = getComputedStyle(btn).backgroundColor;
      while (bg === idle && performance.now() < deadline) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        bg = getComputedStyle(btn).backgroundColor;
      }
      return bg;
    }, importIdleBg);
    assert.notEqual(importHoverBg, importIdleBg, `Import button must preserve hover background feedback (${importIdleBg} -> ${importHoverBg})`);
    const trackRadiusFull = await studio.locator('.workspace-timeline-track-trigger').evaluate((btn) => getComputedStyle(btn).borderRadius);
    assert.equal(trackRadiusFull, '9999px', `Add track must retain pill 9999px radius in fullscreen, got ${trackRadiusFull}`);
    await page.mouse.move(1, 1);
    await page.waitForTimeout(150);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-dark-1440-fullscreen.png'), clip: { x: 0, y: 0, width: 1440, height: 900 } });

    t.diagnostic(JSON.stringify({ spriteCheck, narrow, full, mediaParity }));
  } finally {
    await page.close();
  }
});

test('Pro mode wraps >320px loop tooltip without truncation and opens Manage track layers popover', async (t) => {
  const shotsDir = process.env.CLIP_UI_SHOTS_DIR || '';
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, colorScheme: 'dark' });
  try {
    const studio = await openStudio(page, { theme: 'dark', width: 760, height: 700, fullscreen: false });
    await studio.locator('.editor-shell.editor-compact').waitFor();
    await studio.locator('button[data-clip-mode-option="pro"]').click();
    await page.locator('#studio .openreel-studio-root[data-clip-ui-mode="pro"]').waitFor();

    const loopWrap = studio.locator('[data-preview-tools] .clip-tooltip-disabled-wrap[data-clip-pro-only="true"]').first();
    await loopWrap.waitFor({ state: 'visible', timeout: 3000 });
    await loopWrap.hover();
    const enLoopTip = await readTooltipInBounds(page, studio, 'EN Pro Loop multiline');
    assert.match(enLoopTip.text, /Loop 00:00:00:00 to \d{2}:\d{2}:\d{2}:\d{2}/);
    assert.match(enLoopTip.text, /Shift\+L: toggle/);
    assert.ok(enLoopTip.width <= 321, `EN loop tooltip exceeded max-width 320px: ${enLoopTip.width}`);
    assert.ok(enLoopTip.height >= 28, `EN loop tooltip should wrap across multiple lines: ${enLoopTip.height}`);

    await page.evaluate(() => window.setTestLocale('zh-CN'));
    await page.mouse.move(1, 1);
    await page.waitForTimeout(120);
    await loopWrap.hover();
    const zhLoopTip = await readTooltipInBounds(page, studio, 'ZH Pro Loop multiline');
    assert.match(zhLoopTip.text, /循环 00:00:00:00 至 \d{2}:\d{2}:\d{2}:\d{2}/);
    assert.match(zhLoopTip.text, /Shift\+L 切换循环/);
    assert.ok(zhLoopTip.width <= 321, `ZH loop tooltip exceeded max-width 320px: ${zhLoopTip.width}`);
    assert.ok(zhLoopTip.height >= 28, `ZH loop tooltip should wrap across multiple lines: ${zhLoopTip.height}`);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-pro-760-loop-multiline.png'), clip: { x: 0, y: 0, width: 760, height: 700 } });

    // Keep host viewport at 1200x800 while the editor pane stays 760x700 so Radix Popover
    // must clamp against the editor container instead of the wider host window.
    const measureInPane = async (locator, label) => locator.evaluate((el, tag) => {
      const root = document.querySelector('#studio .openreel-studio-root');
      const r = root.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      return {
        tag,
        rr: { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height },
        el: {
          l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height,
          scrollW: el.scrollWidth, clientW: el.clientWidth,
        },
      };
    }, label);

    const assertInPane = (m, pad = 4) => {
      assert.ok(m.el.l >= m.rr.l + pad - 0.5, `${m.tag} left overflows pane: ${JSON.stringify(m)}`);
      assert.ok(m.el.r <= m.rr.r - pad + 0.5, `${m.tag} right overflows pane: ${JSON.stringify(m)}`);
      assert.ok(m.el.t >= m.rr.t - 0.5, `${m.tag} top overflows pane: ${JSON.stringify(m)}`);
      assert.ok(m.el.b <= m.rr.b + 0.5, `${m.tag} bottom overflows pane: ${JSON.stringify(m)}`);
      assert.ok(m.el.scrollW <= m.el.clientW + 1, `${m.tag} overflows horizontally: ${JSON.stringify(m)}`);
    };

    const assertNoVerticalClip = async (label) => {
      const check = await studio.evaluate((el, tag) => {
        const pop = el.querySelector('[role="dialog"][aria-label="更多时间工具"]');
        const adv = pop?.querySelector('.workspace-timeline-advanced');
        const zoom = pop?.querySelector('.workspace-timeline-advanced-zoom');
        if (!pop || !adv || !zoom) return null;
        const r = el.getBoundingClientRect();
        const pb = pop.getBoundingClientRect();
        const zb = zoom.getBoundingClientRect();
        return {
          tag,
          advScrollH: adv.scrollHeight,
          advClientH: adv.clientHeight,
          pop: { l: pb.left, r: pb.right, t: pb.top, b: pb.bottom },
          zoom: { l: zb.left, r: zb.right, t: zb.top, b: zb.bottom },
          pane: { l: r.left, r: r.right, t: r.top, b: r.bottom },
        };
      }, label);
      assert.ok(check, `${label}: expected popover, advanced wrapper, and zoom slider`);
      assert.ok(check.advScrollH <= check.advClientH + 1, `${label}: vertical clip inside .workspace-timeline-advanced: ${JSON.stringify(check)}`);
      assert.ok(check.zoom.t >= check.pop.t - 0.5 && check.zoom.b <= check.pop.b + 0.5, `${label}: zoom slider clipped vertically: ${JSON.stringify(check)}`);
      assert.ok(check.zoom.l >= check.pop.l - 0.5 && check.zoom.r <= check.pop.r + 0.5, `${label}: zoom slider clipped horizontally: ${JSON.stringify(check)}`);
      assert.ok(check.zoom.l >= check.pane.l - 0.5 && check.zoom.r <= check.pane.r + 0.5, `${label}: zoom slider outside pane: ${JSON.stringify(check)}`);
      return check;
    };

    const assertOpaqueBg = (bg, label) => {
      assert.ok(bg && !bg.includes('/') && !bg.startsWith('rgba(') && bg !== 'transparent', `${label} background must be opaque, got ${bg}`);
    };

    const waitForStudioState = async ({ theme, width }) => {
      await page.waitForFunction(
        ({ expectedTheme, expectedWidth }) => {
          const root = document.querySelector('#studio .openreel-studio-root');
          if (!root) return false;
          if (expectedTheme && root.getAttribute('data-theme') !== expectedTheme) return false;
          if (expectedWidth && Math.round(root.getBoundingClientRect().width) !== expectedWidth) return false;
          return true;
        },
        { expectedTheme: theme, expectedWidth: width },
        { timeout: 3000 },
      );
    };

    const waitForSettledRect = async (locator) => {
      const handle = await locator.elementHandle();
      assert.ok(handle, 'Expected visible element handle for geometry settle check');
      try {
        await page.waitForFunction(
          (el) => {
            if (!el.isConnected) return false;
            const style = getComputedStyle(el);
            if (parseFloat(style.opacity) < 0.99) return false;
            const r = el.getBoundingClientRect();
            const sig = [r.left, r.right, r.top, r.bottom, r.width, r.height].map((n) => n.toFixed(2)).join(',');
            const prev = el.__clipSettledSig;
            el.__clipSettledSig = sig;
            return sig === prev && r.width > 0 && r.height > 0;
          },
          handle,
          { timeout: 3000 },
        );
      } finally {
        await handle.evaluate((el) => { delete el.__clipSettledSig; });
        await handle.dispose();
      }
    };

    await waitForStudioState({ theme: 'dark', width: 760 });
    const moreBtn = studio.locator('button[aria-label="更多时间工具"]').first();
    await moreBtn.click();
    const morePopover = studio.locator('[role="dialog"][aria-label="更多时间工具"]').first();
    await morePopover.waitFor({ state: 'visible', timeout: 3000 });
    await waitForSettledRect(morePopover);
    const more760 = await measureInPane(morePopover, 'morePopover 760px dark');
    assertInPane(more760, 4);
    const clip760 = await assertNoVerticalClip('morePopover 760px dark');
    const darkMoreBg = await morePopover.evaluate((el) => getComputedStyle(el).backgroundColor);
    assertOpaqueBg(darkMoreBg, 'morePopover 760px dark');

    const layersBtn = studio.locator('button[aria-label="管理轨道图层"]').first();
    await layersBtn.waitFor({ state: 'visible', timeout: 3000 });
    const layersBtn760 = await measureInPane(layersBtn, 'layersBtn 760px dark');
    assertInPane(layersBtn760, 0);
    await layersBtn.hover();
    assert.match((await readTooltipInBounds(page, studio, 'Manage track layers 760px')).text, /管理轨道图层/);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-pro-760-more-tools-popover.png'), clip: { x: 0, y: 0, width: 760, height: 700 } });

    await layersBtn.click();
    const layersPopover = studio.locator('[role="dialog"][aria-label="轨道图层"]').first();
    await layersPopover.waitFor({ state: 'visible', timeout: 3000 });
    await waitForSettledRect(layersPopover);
    assert.equal(await layersBtn.getAttribute('data-state'), 'open', 'PopoverTrigger must retain data-state="open" inside ClipTooltip');
    const layers760 = await measureInPane(layersPopover, 'layersPopover 760px dark');
    assertInPane(layers760, 4);
    const layers760Bg = await layersPopover.evaluate((el) => getComputedStyle(el).backgroundColor);
    assertOpaqueBg(layers760Bg, 'layersPopover 760px dark');
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-pro-760-track-layers-popover.png'), clip: { x: 0, y: 0, width: 760, height: 700 } });

    await page.keyboard.press('Escape');
    await layersPopover.waitFor({ state: 'hidden', timeout: 3000 });
    // Closing the inner popover restores focus to layersBtn and opens its tooltip;
    // Escape dismisses stacked layers top-down (inner popover -> tooltip -> outer popover).
    const layersFocusTip = studio.locator('.clip-tooltip-content').filter({ hasText: /管理轨道图层/ }).first();
    await layersFocusTip.waitFor({ state: 'visible', timeout: 3000 });
    await page.keyboard.press('Escape');
    await layersFocusTip.waitFor({ state: 'hidden', timeout: 3000 });
    await page.keyboard.press('Escape');
    await layersBtn.waitFor({ state: 'hidden', timeout: 3000 });
    await morePopover.waitFor({ state: 'hidden', timeout: 3000 });

    // Light theme at 760x700 inside 1200x800 viewport (toggle host theme attribute as Test 2 does)
    await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'));
    await waitForStudioState({ theme: 'light', width: 760 });
    await moreBtn.click();
    await morePopover.waitFor({ state: 'visible', timeout: 3000 });
    await waitForSettledRect(morePopover);
    const more760Light = await measureInPane(morePopover, 'morePopover 760px light');
    assertInPane(more760Light, 4);
    const clip760Light = await assertNoVerticalClip('morePopover 760px light');
    const lightMoreBg = await morePopover.evaluate((el) => getComputedStyle(el).backgroundColor);
    assertOpaqueBg(lightMoreBg, 'morePopover 760px light');
    assert.notEqual(lightMoreBg, darkMoreBg, `Light-mode popover background must change from dark (${darkMoreBg} -> ${lightMoreBg})`);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-pro-light-760-more-tools-popover.png'), clip: { x: 0, y: 0, width: 760, height: 700 } });
    await page.keyboard.press('Escape');
    await morePopover.waitFor({ state: 'hidden', timeout: 3000 });

    // Narrow 560x700 split pane inside 1200x800 viewport (dark theme restored)
    await page.evaluate(() => {
      document.body.setAttribute('data-ds-dark-theme', '');
      document.getElementById('studio').style.width = '560px';
    });
    await waitForStudioState({ theme: 'dark', width: 560 });
    await moreBtn.scrollIntoViewIfNeeded();
    await moreBtn.click();
    await morePopover.waitFor({ state: 'visible', timeout: 3000 });
    await waitForSettledRect(morePopover);
    const more560 = await measureInPane(morePopover, 'morePopover 560px dark');
    assert.ok(more560.el.w <= 537, `560px popover exceeded calc(100cqi - 24px): ${JSON.stringify(more560)}`);
    assertInPane(more560, 4);
    const clip560 = await assertNoVerticalClip('morePopover 560px dark');
    const dark560Bg = await morePopover.evaluate((el) => getComputedStyle(el).backgroundColor);
    assertOpaqueBg(dark560Bg, 'morePopover 560px dark');
    assert.equal(dark560Bg, darkMoreBg, `560px dark popover background must match 760px dark (${darkMoreBg} vs ${dark560Bg})`);
    const layersBtn560 = await measureInPane(layersBtn, 'layersBtn 560px dark');
    assertInPane(layersBtn560, 0);
    if (shotsDir) await page.screenshot({ path: join(shotsDir, 'verify-pro-560-more-tools-popover.png'), clip: { x: 0, y: 0, width: 560, height: 700 } });
    await page.keyboard.press('Escape');
    await morePopover.waitFor({ state: 'hidden', timeout: 3000 });

    t.diagnostic(JSON.stringify({ enLoopTip, zhLoopTip, more760, clip760, layers760, layers760Bg, more760Light, clip760Light, darkMoreBg, lightMoreBg, more560, clip560, dark560Bg }));
  } finally {
    await page.close();
  }
});
