import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { OMNIMUX_PLUGINS_CATALOG } from '../builtin-plugins-catalog.js'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { findChromePath } from '../../../../scripts/worktree-web-qa.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const marketRoot = join(here, '../..')
const cssSource = readFileSync(join(here, 'css.js'), 'utf8')
const MARKET_CSS = /const CSS = `([\s\S]*)`\s*;/.exec(cssSource)?.[1] || ''

assert.ok(MARKET_CSS.length > 0, '必须提取到 omnimux-market CSS')

const THEME_AND_BASE_CSS = `
html, body {
  margin: 0;
  padding: 0;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
}
:where(#probe-stage, #probe-stage *) {
  box-sizing: content-box;
}
:root {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-bg-layer-1: #f5f6f8;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-layer-3: #e8ecf2;
  --dsw-alias-border-l1: rgba(17, 19, 24, 0.08);
  --dsw-alias-border-l2: rgba(17, 19, 24, 0.14);
  --dsw-alias-border-l3: rgba(17, 19, 24, 0.24);
  --dsw-alias-border-hover: rgba(17, 19, 24, 0.24);
  --dsw-alias-label-primary: #111318;
  --dsw-alias-label-secondary: #5c6168;
  --dsw-alias-label-tertiary: #6e7681;
  --dsw-alias-brand-primary: #2563eb;
  --dsw-alias-markdown-tag: #eef0f4;
  --dsw-alias-state-business-primary: #1d4ed8;
  --dsw-alias-state-business-tertiary: #eff6ff;
  --dsw-alias-state-success-primary: #047857;
  --dsw-alias-state-success-tertiary: #ecfdf5;
  --dsw-alias-state-warn-label: #c2410c;
  --dsw-alias-state-warn-tertiary: #fff7ed;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-bg-layer-1: #1f1f23;
  --dsw-alias-bg-layer-2: #28282d;
  --dsw-alias-bg-layer-3: #313138;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.24);
  --dsw-alias-border-hover: rgba(255, 255, 255, 0.24);
  --dsw-alias-label-primary: #ffffff;
  --dsw-alias-label-secondary: #b8bcc4;
  --dsw-alias-label-tertiary: #8f96a3;
  --dsw-alias-brand-primary: #60a5fa;
  --dsw-alias-markdown-tag: rgba(255, 255, 255, 0.12);
  --dsw-alias-state-business-primary: #93c5fd;
  --dsw-alias-state-business-tertiary: rgba(59, 130, 246, 0.18);
  --dsw-alias-state-success-primary: #6ee7b7;
  --dsw-alias-state-success-tertiary: rgba(16, 185, 129, 0.16);
  --dsw-alias-state-warn-label: #fdba74;
  --dsw-alias-state-warn-tertiary: rgba(249, 115, 22, 0.16);
}
#probe-shell {
  width: 1280px;
  padding: 20px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
`

test('#533 property: ready Market columns display precisely the installed items from each active profile snapshot', async () => {
  const marketBootStubPlugin = {
    name: 'market-plugins-column-probe-stub',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^\.\/boot\.js$/ }, (args) => ({
        path: args.path,
        namespace: 'market-plugins-probe-boot',
      }))
      pluginBuild.onLoad({ filter: /.*/, namespace: 'market-plugins-probe-boot' }, () => ({
        contents: `
          export { createElement as h } from 'react';
        `,
        loader: 'js',
        resolveDir: marketRoot,
      }))
    },
  }

  const built = await build({
    absWorkingDir: marketRoot,
    stdin: {
      contents: `
        import { createElement, forwardRef } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { PluginsColumnTab } from './plugins-column.js';

        window.__probeReactCreate = createElement;
        window.__probeButton = forwardRef(({ children, ...rest }, ref) => {
          const { size: _s, variant: _v, ...domProps } = rest || {};
          return createElement('button', { type: 'button', ref, 'data-forward-ref': 'true', ...domProps }, children);
        });
        const container = document.getElementById('probe-stage');
        const root = createRoot(container);
        window.__probeRenderPluginsColumn = (props) => {
          flushSync(() => {
            root.render(createElement(PluginsColumnTab, props));
          });
        };
      `,
      resolveDir: here,
      loader: 'js',
    },
    plugins: [marketBootStubPlugin],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    logLevel: 'warning',
  })

  const scriptText = built.outputFiles[0].text.replace(/<\//g, '<\\/')
  const catalogJson = JSON.stringify(OMNIMUX_PLUGINS_CATALOG).replace(/<\//g, '<\\/')

  const metrics = runStyleDomProbe({
    name: 'market-plugins-column-e2e',
    viewportHeight: 960,
    styles: `${THEME_AND_BASE_CSS}\n${MARKET_CSS}`,
    html: `<div id="probe-shell"><div id="probe-stage"></div></div>
<script>window.__PROBE_DEV_CATALOG = ${catalogJson};</script>
<script>${scriptText}</script>`,
    measure: () => {
      function parseRgb(str) {
        const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(String(str || ''))
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
      }
      function lum(rgb) {
        return rgb.reduce((acc, ch, idx) => {
          const s = ch / 255
          const lin = s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
          return acc + lin * [0.2126, 0.7152, 0.0722][idx]
        }, 0)
      }
      function contrast(fgStr, bgHex) {
        const fg = parseRgb(fgStr)
        if (!fg) return 0
        const bg = [
          parseInt(bgHex.slice(1, 3), 16),
          parseInt(bgHex.slice(3, 5), 16),
          parseInt(bgHex.slice(5, 7), 16),
        ]
        const l1 = lum(fg)
        const l2 = lum(bg)
        return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100
      }

      const shell = document.getElementById('probe-shell')
      const stage = document.getElementById('probe-stage')
      const render = window.__probeRenderPluginsColumn
      const zhTr = (k) => (k === 'locale' ? 'zh' : '')

      // 1. Standalone default / Prod view (10 preview plugins), wide 1280px, dark & light
      shell.style.width = '1280px'
      render({ searchQuery: '', tr: zhTr, isEn: false })
      document.body.removeAttribute('data-ds-dark-theme')
      const prodLightContrast = {
        title: contrast(getComputedStyle(stage.querySelector('.sh-plugin-name')).color, '#f5f6f8'),
        desc: contrast(getComputedStyle(stage.querySelector('.sh-plugin-desc')).color, '#f5f6f8'),
      }
      document.body.setAttribute('data-ds-dark-theme', '')
      const prodDarkContrast = {
        title: contrast(getComputedStyle(stage.querySelector('.sh-plugin-name')).color, '#1f1f23'),
        desc: contrast(getComputedStyle(stage.querySelector('.sh-plugin-desc')).color, '#1f1f23'),
      }
      const prodIds = [...stage.querySelectorAll('.sh-plugin-card')].map((el) => el.getAttribute('data-plugin-id'))
      const prodCategories = [...stage.querySelectorAll('.sh-plugins-category-title')].map((el) => el.textContent)
      const prodWideCols = getComputedStyle(stage.querySelector('.sh-plugins-grid')).gridTemplateColumns.split(' ').filter(Boolean).length

      // 2. Dev view (all catalog plugins including Beta + Alpha), wide 1280px -> 2 cols
      render({
        searchQuery: '',
        tr: zhTr,
        isEn: false,
        pluginsStatus: 'ready',
        releaseChannel: 'development',
        installedPlugins: window.__PROBE_DEV_CATALOG,
      })
      const devIds = [...stage.querySelectorAll('.sh-plugin-card')].map((el) => el.getAttribute('data-plugin-id'))
      const devCategories = [...stage.querySelectorAll('.sh-plugins-category-title')].map((el) => el.textContent)
      const devBadges = [...new Set([...stage.querySelectorAll('.sh-tag')].map((el) => el.textContent))]
      const badgeRectsOk = [...stage.querySelectorAll('.sh-tag')].every((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 12 && r.height > 10
      })

      const catalog = window.__PROBE_DEV_CATALOG
      const snapshots = [
        [catalog.find((entry) => entry.id === 'omnimux')],
        [],
        ...catalog.map((_, index) => catalog.slice(index, index + 2)),
      ]
      const profiles = snapshots.map((installedPlugins) => {
        render({ searchQuery: '', tr: zhTr, isEn: false, pluginsStatus: 'ready', releaseChannel: 'development', installedPlugins })
        return {
          expected: installedPlugins.map((entry) => entry.id).sort(),
          actual: [...stage.querySelectorAll('.sh-plugin-card')].map((el) => el.getAttribute('data-plugin-id')).sort(),
        }
      })

      // 3. Clickable button semantics, chevron contrast & focusability (real viewport resize + CDP Enter/Space covered in the dedicated CDP test below)
      const clickedIds = []
      const renderClickable = () => render({
        searchQuery: '',
        tr: zhTr,
        isEn: false,
        pluginsStatus: 'ready',
        releaseChannel: 'development',
        installedPlugins: window.__PROBE_DEV_CATALOG,
        onOpenPlugin: (plg) => { clickedIds.push(plg.id) },
      })
      document.body.removeAttribute('data-ds-dark-theme')
      renderClickable()
      const lightChevronContrast = contrast(getComputedStyle(stage.querySelector('.sh-plugin-chevron')).color, '#f5f6f8')
      document.body.setAttribute('data-ds-dark-theme', '')
      renderClickable()
      const darkChevronContrast = contrast(getComputedStyle(stage.querySelector('.sh-plugin-chevron')).color, '#1f1f23')
      const clickableCards = [...stage.querySelectorAll('.sh-plugin-card')]
      const allButtons = clickableCards.every((el) => el.tagName === 'BUTTON' && el.getAttribute('type') === 'button')
      const allPointer = clickableCards.every((el) => getComputedStyle(el).cursor === 'pointer')
      const chevronsOk = clickableCards.every((el) => {
        const icon = el.querySelector('.sh-plugin-chevron')
        if (!icon) return false
        const r = icon.getBoundingClientRect()
        return r.width > 10 && r.height > 10
      })
      for (const id of ['omnimux-assets', 'omnimux-tiktok-selection', 'omnimux', 'omnimux-market']) {
        const btn = stage.querySelector(`[data-plugin-id="${id}"]`)
        btn?.click()
      }
      const focusTarget = stage.querySelector('[data-plugin-id="omnimux"]')
      focusTarget?.focus()
      const focusable = Boolean(focusTarget && focusTarget === document.activeElement)
      shell.style.width = '720px'
      const overflow720 = shell.scrollWidth > shell.clientWidth + 1
      shell.style.width = '390px'
      const overflow390 = shell.scrollWidth > shell.clientWidth + 1
      const overflowWideOrNarrow = overflow720 || overflow390

      // 4. Search empty state
      render({
        searchQuery: 'omnimux-studio',
        tr: zhTr,
        isEn: false,
        pluginsStatus: 'ready',
        releaseChannel: 'development',
        installedPlugins: window.__PROBE_DEV_CATALOG,
      })
      const searchEmptyCards = stage.querySelectorAll('.sh-plugin-card').length
      const searchEmptyVisible = Boolean(stage.querySelector('.sh-plugins-empty-container'))

      // 5. Loading skeleton
      render({ searchQuery: '', tr: zhTr, isEn: false, pluginsStatus: 'loading', installedPlugins: null })
      const skeletonRects = [...stage.querySelectorAll('.sh-plugin-card.is-skeleton')].map((el) => el.getBoundingClientRect().height)

      // 6. Error retry
      let retried = 0
      render({
        searchQuery: '',
        tr: zhTr,
        isEn: false,
        pluginsStatus: 'error',
        pluginsError: '读取失败',
        installedPlugins: window.__PROBE_DEV_CATALOG,
        Button: window.__probeButton,
        onRetryPlugins: () => { retried += 1 },
      })
      const retryBtn = stage.querySelector('.sh-plugins-error-retry')
      const retryUsedForwardRef = retryBtn?.getAttribute('data-forward-ref') === 'true'
      const errRole = stage.querySelector('.sh-plugins-error-container')?.getAttribute('role')
      retryBtn?.click()

      return {
        prodLightContrast,
        prodDarkContrast,
        lightChevronContrast,
        darkChevronContrast,
        prodIds,
        prodCategories,
        prodWideCols,
        devIds,
        devCategories,
        devBadges,
        badgeRectsOk,
        allButtons,
        allPointer,
        chevronsOk,
        clickedIds,
        focusable,
        overflowWideOrNarrow,
        overflow720,
        overflow390,
        searchEmptyCards,
        searchEmptyVisible,
        skeletonCount: skeletonRects.length,
        skeletonMinHeight: Math.min(...skeletonRects),
        errRole,
        retryUsedForwardRef,
        retried,
        profiles,
      }
    },
  })

  for (const profile of metrics.profiles) {
    assert.deepEqual(profile.actual, profile.expected, 'Market cards must match the active profile')
  }
  assert.ok(metrics.prodLightContrast.title >= 7, `亮色标题对比度不足: ${metrics.prodLightContrast.title}`)
  assert.ok(metrics.prodLightContrast.desc >= 4.5, `亮色描述对比度不足: ${metrics.prodLightContrast.desc}`)
  assert.ok(metrics.prodDarkContrast.title >= 7, `暗色标题对比度不足: ${metrics.prodDarkContrast.title}`)
  assert.ok(metrics.prodDarkContrast.desc >= 4.5, `暗色描述对比度不足: ${metrics.prodDarkContrast.desc}`)
  assert.ok(metrics.lightChevronContrast >= 3, `亮色箭头对比度不足: ${metrics.lightChevronContrast}`)
  assert.ok(metrics.darkChevronContrast >= 3, `暗色箭头对比度不足: ${metrics.darkChevronContrast}`)
  assert.equal(metrics.prodIds.length, 10)
  assert.deepEqual(metrics.prodCategories, ['内容创作', '视频媒体', '系统能力'])
  assert.equal(metrics.prodWideCols, 2)
  assert.equal(metrics.devIds.length, OMNIMUX_PLUGINS_CATALOG.length)
  assert.deepEqual(metrics.devCategories, ['内容创作', '视频媒体', '社媒运营', '系统能力'])
  assert.deepEqual(metrics.devBadges.sort(), ['内测版', '已内置', '核心内置'].sort())
  assert.equal(metrics.badgeRectsOk, true)
  assert.equal(metrics.allButtons, true)
  assert.equal(metrics.allPointer, true)
  assert.equal(metrics.chevronsOk, true)
  assert.deepEqual(metrics.clickedIds, ['omnimux-assets', 'omnimux-tiktok-selection', 'omnimux', 'omnimux-market'])
  assert.equal(metrics.focusable, true)
  assert.equal(metrics.overflow720, false)
  assert.equal(metrics.overflow390, false)
  assert.equal(metrics.overflowWideOrNarrow, false)
  assert.equal(metrics.searchEmptyCards, 0)
  assert.equal(metrics.searchEmptyVisible, true)
  assert.equal(metrics.skeletonCount, 6)
  assert.ok(metrics.skeletonMinHeight >= 50)
  assert.equal(metrics.errRole, 'alert')
  assert.equal(metrics.retryUsedForwardRef, true)
  assert.equal(metrics.retried, 1)
})

async function buildPluginsColumnBundle() {
  const marketBootStubPlugin = {
    name: 'market-plugins-column-cdp-stub',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^\.\/boot\.js$/ }, (args) => ({
        path: args.path,
        namespace: 'market-plugins-cdp-boot',
      }))
      pluginBuild.onLoad({ filter: /.*/, namespace: 'market-plugins-cdp-boot' }, () => ({
        contents: `export { createElement as h } from 'react';`,
        loader: 'js',
        resolveDir: marketRoot,
      }))
    },
  }
  const built = await build({
    absWorkingDir: marketRoot,
    stdin: {
      contents: `
        import { createElement } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { PluginsColumnTab } from './plugins-column.js';
        const root = createRoot(document.getElementById('probe-stage'));
        window.__cdpClickedIds = [];
        window.__cdpRender = (props) => {
          flushSync(() => root.render(createElement(PluginsColumnTab, props)));
        };
      `,
      resolveDir: here,
      loader: 'js',
    },
    plugins: [marketBootStubPlugin],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    logLevel: 'warning',
  })
  return built.outputFiles[0].text.replace(/<\//g, '<\\/')
}

async function openCdpClient(port) {
  const targetsResp = await fetch(`http://127.0.0.1:${port}/json/list`)
  const targets = await targetsResp.json()
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!pageTarget) throw new Error('No page CDP target found')
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data))
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  return { send, close: () => ws.close() }
}

function removeDirWithRetry(dir) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (err) {
      if (attempt === 4) throw err
    }
  }
}

test('#1094 real CDP: @media(max-width:860px) single-column layout at 720px/390px and Enter/Space keyboard activation', async () => {
  const chromePath = findChromePath()
  assert.ok(chromePath, '[environment-unavailable] Chrome binary not found')
  const scriptText = await buildPluginsColumnBundle()
  const catalogJson = JSON.stringify(OMNIMUX_PLUGINS_CATALOG).replace(/<\//g, '<\\/')
  const workDir = mkdtempSync(join(tmpdir(), 'omx-plugins-col-cdp-'))
  const htmlPath = join(workDir, 'index.html')
  const userDataDir = join(workDir, 'profile')
  writeFileSync(htmlPath, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
${THEME_AND_BASE_CSS}
#probe-shell { width: auto; max-width: 100%; box-sizing: border-box; padding: 16px; }
${MARKET_CSS}
</style></head><body data-ds-dark-theme><div id="probe-shell"><div id="probe-stage"></div></div>
<script>window.__PROBE_DEV_CATALOG = ${catalogJson};</script>
<script>${scriptText}</script>
<script>
window.__cdpRender({
  searchQuery: '',
  tr: (k) => (k === 'locale' ? 'zh' : ''),
  isEn: false,
  pluginsStatus: 'ready',
  releaseChannel: 'development',
  installedPlugins: window.__PROBE_DEV_CATALOG,
  onOpenPlugin: (plg) => window.__cdpClickedIds.push(plg.id),
});
</script></body></html>`)

  const proc = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  let cdp = null
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome DevTools port')), 15_000)
      let buf = ''
      proc.stderr.on('data', (chunk) => {
        buf += String(chunk)
        const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buf)
        if (m) {
          clearTimeout(timer)
          resolve(Number(m[1]))
        }
      })
      proc.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`Chrome exited before DevTools port ready (code=${code}): ${buf}`))
      })
    })
    cdp = await openCdpClient(port)
    await cdp.send('Page.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await cdp.send('Page.navigate', { url: pathToFileURL(htmlPath).href })
    const evalJson = async (expression) => {
      const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'Runtime evaluate failed')
      return res.result?.value
    }

    // Wait for React render
    for (let i = 0; i < 40; i += 1) {
      if (await evalJson(`document.querySelectorAll('.sh-plugin-card').length > 0`)) break
      await new Promise((r) => setTimeout(r, 50))
    }

    // 1. Wide 1280px -> 2 columns, no overflow
    const wide = await evalJson(`({
      cols: getComputedStyle(document.querySelector('.sh-plugins-grid')).gridTemplateColumns.split(' ').filter(Boolean).length,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    })`)
    assert.equal(wide.cols, 2, '1280px viewport must render 2 columns')
    assert.equal(wide.overflow, false, '1280px viewport must not overflow horizontally')

    // 2. Real Enter & Space key activation via CDP Input.dispatchKeyEvent
    await evalJson(`document.querySelector('[data-plugin-id="omnimux"]').focus()`)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })

    await evalJson(`document.querySelector('[data-plugin-id="omnimux-assets"]').focus()`)
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })

    const clickedAfterKeys = await evalJson(`window.__cdpClickedIds`)
    assert.deepEqual(clickedAfterKeys, ['omnimux', 'omnimux-assets'], 'real Enter and Space keys must activate plugin cards')

    // 3. Real 720px and 390px viewports -> @media (max-width: 860px) single column, zero horizontal overflow
    for (const width of [720, 390]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width <= 480 })
      const metrics = await evalJson(`({
        viewport: window.innerWidth,
        cols: getComputedStyle(document.querySelector('.sh-plugins-grid')).gridTemplateColumns.split(' ').filter(Boolean).length,
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      })`)
      assert.equal(metrics.viewport, width)
      assert.equal(metrics.cols, 1, `${width}px viewport must activate @media (max-width: 860px) single-column grid`)
      assert.equal(metrics.overflow, false, `${width}px viewport must not overflow horizontally`)
    }
  } finally {
    try { cdp?.close() } catch (err) { console.debug('cdp close ignored:', err) }
    if (proc.exitCode === null) {
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try { proc.kill('SIGKILL') } catch (err) { console.debug('chrome kill ignored:', err) }
          resolve()
        }, 3000)
        killTimer.unref?.()
        proc.once('exit', () => {
          clearTimeout(killTimer)
          resolve()
        })
        proc.kill('SIGTERM')
      })
    }
    removeDirWithRetry(workDir)
  }
})
