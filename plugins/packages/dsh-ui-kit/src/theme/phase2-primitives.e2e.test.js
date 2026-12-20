import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIB_ENTRY = join(HERE, '../../lib/index.js')
const requireFromTheme = createRequire(import.meta.url)
const h = React.createElement

let cachedKit = null

async function loadBuiltKit() {
  if (cachedKit) return cachedKit

  const primitivesStubPlugin = {
    name: 'stub-dsh-client-ui-primitives',
    setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
        path: 'stub-primitives',
        namespace: 'stub-primitives',
      }))
      build.onLoad({ filter: /.*/, namespace: 'stub-primitives' }, () => ({
        contents: `
          export const Modal = ({ children }) => children ?? null;
          export const Tooltip = ({ children }) => children ?? null;
          export const Menu = { Root: ({ children }) => children ?? null };
          export default {};
        `,
        loader: 'js',
      }))
    },
  }

  const result = await esbuild.build({
    entryPoints: [LIB_ENTRY],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    plugins: [primitivesStubPlugin],
  })

  const moduleObj = { exports: {} }
  const loader = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  loader(moduleObj.exports, requireFromTheme, moduleObj)

  const libSource = readFileSync(LIB_ENTRY, 'utf8')
  const extractCss = (name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = libSource.match(new RegExp(`injectCss\\("${escaped}",\\s*("(?:[^"\\\\]|\\\\.)*")\\)`))
    assert.ok(match, `Missing compiled ${name} in lib/index.js`)
    return JSON.parse(match[1])
  }

  cachedKit = {
    kit: moduleObj.exports,
    styles: [
      extractCss('Button.module.css'),
      extractCss('Tabs.module.css'),
      extractCss('Badge.module.css'),
      extractCss('PageHeader.module.css'),
      extractCss('ComposerCard.module.css'),
      extractCss('MediaCard.module.css'),
      moduleObj.exports.MOTION_TOKENS_CSS,
      moduleObj.exports.ACCENT_TOKENS_CSS,
      moduleObj.exports.MATERIAL_TOKENS_CSS,
    ].join('\n'),
  }
  return cachedKit
}

const HOST_TOKENS_CSS = `
:root {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-card-fill: #fafafa;
  --dsw-alias-card-fill-hover: #f5f5f5;
  --dsw-alias-bg-module-platform: #f5f6f7;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-layer-3: #ffffff;
  --dsw-alias-label-primary: #0f1115;
  --dsw-alias-label-secondary: #61666b;
  --dsw-alias-label-tertiary: #81858c;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-label-on-color: #ffffff;
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
  --dsw-alias-button-primary-fill: #0f1115;
  --dsw-alias-button-primary-hover: #262930;
  --dsw-alias-button-info-fill: #2563eb;
  --dsw-alias-button-info-hover: #1d4ed8;
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.10);
  --dsw-alias-interactive-bg-hover-danger: rgba(220, 38, 38, 0.10);
  --dsw-alias-brand-primary: #4f46e5;
  --dsw-alias-state-success-primary: #15803d;
  --dsw-alias-state-success-tertiary: rgba(21, 128, 61, 0.12);
  --dsw-alias-state-warn-label: #b45309;
  --dsw-alias-state-warn-tertiary: rgba(180, 83, 9, 0.12);
  --dsw-alias-state-error-primary: #b91c1c;
  --dsw-alias-state-error-secondary: #991b1b;
  --dsw-alias-state-business-primary: #1d4ed8;
  --dsw-alias-state-business-tertiary: rgba(29, 78, 216, 0.12);
  --dsw-radius-md: 12px;
  --dsw-radius-xl: 20px;
  --dsw-radius-panel: 28px;
  --dsw-elevation-stroke: 0 0 0 0.5px rgba(0, 0, 0, 0.08);
  --dsw-elevation-soft: 0 2px 8px rgba(0, 0, 0, 0.06);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-card-fill: #212123;
  --dsw-alias-card-fill-hover: #292929;
  --dsw-alias-bg-module-platform: #353638;
  --dsw-alias-bg-layer-1: #232324;
  --dsw-alias-bg-layer-2: #2c2c2e;
  --dsw-alias-bg-layer-3: #353638;
  --dsw-alias-label-primary: #f9fafb;
  --dsw-alias-label-secondary: #cfd3d6;
  --dsw-alias-label-tertiary: #adb2b8;
  --dsw-alias-label-primary-foreground: #0f1115;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-button-primary-fill: #f9fafb;
  --dsw-alias-button-primary-hover: #e5e7eb;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-interactive-bg-hover-danger: rgba(248, 113, 113, 0.16);
  --dsw-alias-state-success-primary: #4ade80;
  --dsw-alias-state-success-tertiary: rgba(74, 222, 128, 0.16);
  --dsw-alias-state-warn-label: #fbbf24;
  --dsw-alias-state-warn-tertiary: rgba(251, 191, 36, 0.16);
  --dsw-alias-state-error-primary: #f87171;
  --dsw-alias-state-error-secondary: #ef4444;
  --dsw-alias-state-business-primary: #60a5fa;
  --dsw-alias-state-business-tertiary: rgba(96, 165, 250, 0.16);
  --dsw-elevation-stroke: 0 0 0 0.5px rgba(255, 255, 255, 0.12);
  --dsw-elevation-soft: 0 2px 8px rgba(0, 0, 0, 0.28);
}
`

function buildFixtureMarkup(kit) {
  const { Badge, Button, ComposerCard, IconButton, MediaCard, PageHeader, Tabs } = kit
  return renderToStaticMarkup(
    h(
      'div',
      { id: 'phase2-root', style: { padding: 16, display: 'flex', flexDirection: 'column', gap: 16 } },
      h(PageHeader, {
        title: '设计系统',
        surface: 'glass',
        'data-probe': 'page-header',
      }),
      h(
        'div',
        { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
        h(Button, { variant: 'primary', 'data-probe': 'btn-primary' }, '创建'),
        h(Button, { variant: 'ink', 'data-probe': 'btn-ink' }, '暗房'),
        h(Button, { variant: 'tonal', 'data-probe': 'btn-tonal' }, '次级'),
        h(Button, { variant: 'danger', 'data-probe': 'btn-danger' }, '删除'),
        h(Button, { variant: 'secondary', 'data-probe': 'btn-secondary' }, '兼容'),
        h(Button, { variant: 'ghost', shape: 'default', 'data-probe': 'btn-ghost-squircle' }, '方角幽灵'),
        h(IconButton, { variant: 'primary', shape: 'default', 'aria-label': '方角图标', 'data-probe': 'icon-primary-squircle' }, '+'),
      ),
      h(
        'div',
        { 'data-surface': 'platform', style: { display: 'flex', gap: 8 } },
        h(Button, { variant: 'tonal', 'aria-pressed': 'true', 'data-probe': 'btn-tonal-pressed-platform' }, '平台选中'),
        h(Button, { variant: 'tonal', 'data-probe': 'btn-tonal-idle-platform' }, '平台未选'),
      ),
      h(Tabs, {
        variant: 'pill',
        'data-probe': 'tabs-pill',
        items: [
          { id: 'all', label: '全部' },
          { id: 'ready', label: '已完成' },
        ],
        activeId: 'all',
        onChange: () => {},
      }),
      h(
        'div',
        { style: { display: 'flex', gap: 8 } },
        h(Badge, { variant: 'brand', 'data-probe': 'badge-brand' }, '默认'),
        h(Badge, { variant: 'success', 'data-probe': 'badge-success' }, '就绪'),
        h(Badge, { variant: 'warning', 'data-probe': 'badge-warning' }, '待定'),
        h(Badge, { variant: 'error', 'data-probe': 'badge-error' }, '失败'),
        h(Badge, { variant: 'info', 'data-probe': 'badge-info' }, '说明'),
      ),
      h(
        ComposerCard,
        {
          surface: 'glass',
          primaryAction: { mode: 'send', label: '发送', disabled: false },
        },
        h('textarea', { rows: 1, placeholder: '输入内容' }),
      ),
      h(
        'div',
        { style: { width: 280 } },
        h(MediaCard, {
          variant: 'tray',
          aspectRatio: '16:10',
          title: '成片预览',
          coverUrl: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="%234f46e5"/></svg>',
        }),
      ),
    ),
  )
}

function measurePhase2() {
  const cs = (sel) => getComputedStyle(document.querySelector(sel))
  const byProbe = (name) => cs(`[data-probe="${name}"]`)
  const headerEl = document.querySelector('[data-probe="page-header"]')
  const composerEl = document.querySelector('[data-dsh-ui-kit-composer-card]')
  const tabsEl = document.querySelector('[data-probe="tabs-pill"]')
  const tabsIndicator = tabsEl.querySelector('.dshUk-Tabs-indicator')
  const trayWrapper = document.querySelector('.dshUk-MediaCard-coverWrapper')
  const trayImg = document.querySelector('.dshUk-MediaCard-coverImage')

  const primaryBtn = document.querySelector('[data-probe="btn-primary"]')
  const defaultPrimaryBg = getComputedStyle(primaryBtn).backgroundColor
  const prevTransition = primaryBtn.style.transition
  const accentSolidByPreset = {}
  const accentVarByPreset = {}
  primaryBtn.style.transition = 'none'
  for (const preset of ['indigo', 'sky', 'mint', 'coral']) {
    document.documentElement.setAttribute('data-omnimux-accent', preset)
    void primaryBtn.offsetHeight
    accentSolidByPreset[preset] = getComputedStyle(primaryBtn).backgroundColor
    const varTarget = document.body.hasAttribute('data-ds-dark-theme') ? document.body : document.documentElement
    accentVarByPreset[preset] = getComputedStyle(varTarget).getPropertyValue('--omnimux-accent-solid').trim()
  }
  document.documentElement.removeAttribute('data-omnimux-accent')
  primaryBtn.style.transition = prevTransition
  void primaryBtn.offsetHeight

  const rootBodyDarkThemeProbe = (() => {
    const prevAttr = document.body.getAttribute('data-ds-dark-theme')
    const prevDataTheme = document.body.getAttribute('data-theme')
    document.body.removeAttribute('data-ds-dark-theme')
    document.body.setAttribute('data-theme', 'dark')
    document.documentElement.setAttribute('data-omnimux-accent', 'sky')
    const htmlRootBodyDataTheme = getComputedStyle(document.body).getPropertyValue('--omnimux-accent-solid').trim()
    document.body.removeAttribute('data-theme')
    document.body.setAttribute('data-ds-dark-theme', '')
    document.documentElement.removeAttribute('data-omnimux-accent')
    document.body.setAttribute('data-omnimux-accent', 'sky')
    const bodyBothAttrs = getComputedStyle(document.body).getPropertyValue('--omnimux-accent-solid').trim()
    document.body.removeAttribute('data-omnimux-accent')
    if (prevAttr === null) document.body.removeAttribute('data-ds-dark-theme')
    if (prevDataTheme !== null) document.body.setAttribute('data-theme', prevDataTheme)
    return { htmlRootBodyDataTheme, bodyBothAttrs }
  })()

  return {
    defaultPrimaryBg,
    accentSolidByPreset,
    accentVarByPreset,
    darkCascadeEdges: rootBodyDarkThemeProbe,
    radii: {
      primary: byProbe('btn-primary').borderRadius,
      ink: byProbe('btn-ink').borderRadius,
      tonal: byProbe('btn-tonal').borderRadius,
      danger: byProbe('btn-danger').borderRadius,
      secondary: byProbe('btn-secondary').borderRadius,
      ghostSquircle: byProbe('btn-ghost-squircle').borderRadius,
      iconPrimarySquircle: byProbe('icon-primary-squircle').borderRadius,
    },
    iconPrimarySquircleBox: {
      padding: byProbe('icon-primary-squircle').padding,
      width: byProbe('icon-primary-squircle').width,
    },
    tonalPlatformPressedBg: byProbe('btn-tonal-pressed-platform').backgroundColor,
    tonalPlatformIdleBg: byProbe('btn-tonal-idle-platform').backgroundColor,
    heights: {
      primary: byProbe('btn-primary').height,
      ink: byProbe('btn-ink').height,
      tonal: byProbe('btn-tonal').height,
    },
    tabsTrackBg: getComputedStyle(tabsEl).backgroundColor,
    tabsIndicatorBg: getComputedStyle(tabsIndicator).backgroundColor,
    badgeBorders: {
      brand: byProbe('badge-brand').borderTopColor,
      success: byProbe('badge-success').borderTopColor,
      warning: byProbe('badge-warning').borderTopColor,
      error: byProbe('badge-error').borderTopColor,
      info: byProbe('badge-info').borderTopColor,
    },
    headerSurface: headerEl.getAttribute('data-omnimux-surface'),
    headerBackdrop: getComputedStyle(headerEl).backdropFilter,
    composerSurface: composerEl.getAttribute('data-omnimux-surface'),
    composerBackdrop: getComputedStyle(composerEl).backdropFilter,
    trayOuterRadius: getComputedStyle(trayWrapper).borderRadius,
    trayInnerRadius: getComputedStyle(trayImg).borderRadius,
  }
}

describe('dsh-ui-kit Phase 2 real Chromium primitive contracts (e2e)', () => {
  const scenarios = [
    {
      name: 'lightDesktop',
      dark: false,
      width: 1280,
      expectedDefault: 'rgb(79, 70, 229)',
      expectedPresets: {
        indigo: 'rgb(79, 70, 229)',
        sky: 'rgb(37, 99, 235)',
        mint: 'rgb(4, 120, 87)',
        coral: 'rgb(194, 65, 12)',
      },
      expectedPresetVars: {
        indigo: '#4f46e5',
        sky: '#2563eb',
        mint: '#047857',
        coral: '#c2410c',
      },
      expectedTabsTrack: 'rgb(245, 246, 247)',
      expectedTabsIndicator: 'rgb(255, 255, 255)',
    },
    {
      name: 'darkNarrow',
      dark: true,
      width: 390,
      expectedDefault: 'rgb(176, 178, 255)',
      expectedPresets: {
        indigo: 'rgb(176, 178, 255)',
        sky: 'rgb(140, 194, 255)',
        mint: 'rgb(110, 231, 183)',
        coral: 'rgb(253, 186, 116)',
      },
      expectedPresetVars: {
        indigo: '#b0b2ff',
        sky: '#8cc2ff',
        mint: '#6ee7b7',
        coral: '#fdba74',
      },
      expectedTabsTrack: 'rgb(33, 33, 35)',
      expectedTabsIndicator: 'rgb(53, 54, 56)',
    },
  ]

  for (const scenario of scenarios) {
    it(`verifies accent cascade, pill/tonal shapes, glass surfaces, and concentric tray in ${scenario.name}`, async () => {
      const { kit, styles } = await loadBuiltKit()
      const markup = buildFixtureMarkup(kit)
      const themeScript = scenario.dark
        ? `<script>document.body.setAttribute('data-ds-dark-theme','');</script>`
        : ''

      const m = runStyleDomProbe({
        name: `phase2-primitives-${scenario.name}`,
        styles: `${HOST_TOKENS_CSS}\n${styles}`,
        html: `${themeScript}<div style="width:${scenario.width}px;box-sizing:border-box">${markup}</div>`,
        viewportHeight: 960,
        measure: measurePhase2,
      })

      assert.equal(m.defaultPrimaryBg, scenario.expectedDefault)
      assert.deepEqual(m.accentSolidByPreset, scenario.expectedPresets)
      assert.deepEqual(m.accentVarByPreset, scenario.expectedPresetVars)
      assert.equal(m.radii.primary, '9999px')
      assert.equal(m.radii.ink, '9999px')
      assert.equal(m.radii.tonal, '9999px')
      assert.equal(m.radii.danger, '9999px')
      assert.equal(m.radii.secondary, '8px')
      assert.equal(m.radii.ghostSquircle, '8px')
      assert.equal(m.radii.iconPrimarySquircle, '8px')
      assert.equal(m.iconPrimarySquircleBox.padding, '0px')
      assert.equal(m.iconPrimarySquircleBox.width, '32px')
      assert.notEqual(m.tonalPlatformPressedBg, m.tonalPlatformIdleBg)
      assert.equal(m.darkCascadeEdges.htmlRootBodyDataTheme, '#8cc2ff')
      assert.equal(m.darkCascadeEdges.bodyBothAttrs, '#8cc2ff')
      assert.equal(m.heights.primary, '32px')
      assert.equal(m.heights.ink, '32px')
      assert.equal(m.heights.tonal, '32px')

      assert.equal(m.tabsTrackBg, scenario.expectedTabsTrack)
      assert.equal(m.tabsIndicatorBg, scenario.expectedTabsIndicator)
      assert.notEqual(m.tabsTrackBg, m.tabsIndicatorBg)

      for (const [variant, borderColor] of Object.entries(m.badgeBorders)) {
        assert.equal(borderColor, 'rgba(0, 0, 0, 0)', `Badge ${variant} should have no hard border`)
      }

      assert.equal(m.headerSurface, 'l1-glass')
      assert.match(m.headerBackdrop, /blur\(20px\)/)
      assert.equal(m.composerSurface, 'l1-glass')
      assert.match(m.composerBackdrop, /blur\(20px\)/)

      assert.equal(m.trayOuterRadius, '20px')
      assert.equal(m.trayInnerRadius, '12px')
    })
  }
})
