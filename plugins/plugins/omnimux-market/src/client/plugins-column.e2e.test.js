import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { OMNIMUX_PLUGINS_CATALOG } from '../builtin-plugins-catalog.js'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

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
  --dsw-alias-border-l1: rgba(17, 19, 24, 0.08);
  --dsw-alias-border-l2: rgba(17, 19, 24, 0.14);
  --dsw-alias-border-hover: rgba(17, 19, 24, 0.24);
  --dsw-alias-label-primary: #111318;
  --dsw-alias-label-secondary: #5c6168;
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
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-border-hover: rgba(255, 255, 255, 0.24);
  --dsw-alias-label-primary: #ffffff;
  --dsw-alias-label-secondary: #b8bcc4;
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

      // 3. Narrow 720px and 390px overflow checks + clickable button semantics / Enter activation
      const clickedIds = []
      render({
        searchQuery: '',
        tr: zhTr,
        isEn: false,
        pluginsStatus: 'ready',
        releaseChannel: 'development',
        installedPlugins: window.__PROBE_DEV_CATALOG,
        onOpenPlugin: (plg) => { clickedIds.push(plg.id) },
      })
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
      const enterTarget = stage.querySelector('[data-plugin-id="omnimux"]')
      enterTarget?.focus()
      const enterActivated = Boolean(enterTarget && enterTarget === document.activeElement)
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
        enterActivated,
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
  assert.equal(metrics.enterActivated, true)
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
