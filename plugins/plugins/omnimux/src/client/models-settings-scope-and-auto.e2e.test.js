import assert from 'node:assert/strict'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../../..')
const pluginDir = join(here, '../..')

const THEME_TOKENS_CSS = `
:root,
.models-e2e-stage[data-theme="light"] {
  --dsw-alias-bg-base: #f5f6f8;
  --dsw-alias-bg-surface: #ffffff;
  --dsw-alias-bg-elevated: #ffffff;
  --dsw-menu-surface-fill: #ffffff;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #edeff3;
  --dsw-alias-bg-layer-3: #dcdfe6;
  --dsw-alias-border-l1: #e0e3ea;
  --dsw-alias-border-l2: #c6cbd6;
  --dsw-alias-border-selected: #8b93a3;
  --dsw-alias-label-primary: #17191d;
  --dsw-alias-label-secondary: #4e5562;
  --dsw-alias-label-tertiary: #5d6473;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-button-primary-fill: #17191d;
  --dsw-alias-button-primary-hover: #2d3138;
  --dsw-alias-interactive-bg-hover: rgba(0, 0, 0, 0.05);
  --dsw-alias-interactive-bg-active: rgba(0, 0, 0, 0.09);
  --dsw-alias-state-success-primary: #187a3d;
  --dsw-alias-state-warning-primary: #b45309;
  --dsw-alias-state-error-primary: #b42318;
  --dsw-alias-brand-primary: #7c3aed;
}
.models-e2e-stage {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 20px;
  box-sizing: border-box;
}
.models-e2e-stage[data-theme="dark"] {
  --dsw-alias-bg-base: #141518;
  --dsw-alias-bg-surface: #1c1d21;
  --dsw-alias-bg-elevated: #25272c;
  --dsw-menu-surface-fill: #25272c;
  --dsw-alias-bg-layer-1: #1c1d21;
  --dsw-alias-bg-layer-2: #25272c;
  --dsw-alias-bg-layer-3: #32353c;
  --dsw-alias-border-l1: #2b2e35;
  --dsw-alias-border-l2: #3b3f48;
  --dsw-alias-border-selected: #555b67;
  --dsw-alias-label-primary: #f2f4f8;
  --dsw-alias-label-secondary: #b4bac5;
  --dsw-alias-label-tertiary: #8d94a0;
  --dsw-alias-label-primary-foreground: #141518;
  --dsw-alias-button-primary-fill: #f2f4f8;
  --dsw-alias-button-primary-hover: #dce1ea;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-state-success-primary: #44c46f;
  --dsw-alias-state-warning-primary: #f59e0b;
  --dsw-alias-state-error-primary: #ff7b7b;
  --dsw-alias-brand-primary: #a855f7;
}
[data-menu-material="translucent"] {
  background-color: var(--dsw-menu-surface-fill);
}
`

function harnessEntrySource() {
  const cardPath = join(pluginDir, 'src/client/ModelsSettingsCard.jsx')
  const localesPath = join(pluginDir, 'src/client/locales.js')
  const stylesPath = join(pluginDir, 'src/client/styles.js')
  return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { ensureMotionTokens } from 'dsh-ui-kit'
import { ModelsSettingsCard } from ${JSON.stringify(cardPath)}
import { zh } from ${JSON.stringify(localesPath)}
import { HUB_CSS } from ${JSON.stringify(stylesPath)}

const consoleErrors = []
window.__consoleErrors = consoleErrors
const origError = console.error.bind(console)
console.error = (...args) => {
  consoleErrors.push(args.map((item) => (item && item.stack ? item.stack : String(item))).join(' '))
  origError(...args)
}
window.addEventListener('error', (event) => { consoleErrors.push(String(event.message || event.error)) })
window.addEventListener('unhandledrejection', (event) => { consoleErrors.push(String(event.reason)) })

ensureMotionTokens()
const style = document.createElement('style')
style.setAttribute('data-harness', 'hub-css')
style.textContent = HUB_CSS
document.head.appendChild(style)

function t(key, params) {
  let text = zh[key] ?? key
  if (params && typeof text === 'string') {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll('{' + k + '}', String(v ?? ''))
    }
  }
  return text
}

const CATALOG_RESPONSE = {
  text: [
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', selectable: true, executionStatus: 'ready', operations: [{ id: 'chat', listed: true, output: { type: 'text' } }] },
  ],
  image: [
    { id: 'gpt-image-2.5', label: 'GPT Image 2.5', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_image', listed: true, output: { type: 'image' } }] },
    { id: 'muse-image', label: 'Muse Image', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_image', listed: true, output: { type: 'image' } }] },
  ],
  video: [
    { id: 'seedance-2-5', label: 'Seedance 2.5', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_video', listed: true, output: { type: 'video' } }] },
    { id: 'minimax-h3', label: 'MiniMax H3', selectable: false, listed: false, operations: [] },
  ],
  audio: [
    { id: 'suno', label: 'Suno', selectable: true, executionStatus: 'ready', operations: [{ id: 'text_to_music', listed: true, output: { type: 'audio' } }] },
  ],
  models: [
    { id: 'gpt-image-2.5', label: 'GPT Image 2.5', operations: [{ id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' } }] },
    { id: 'muse-image', label: 'Muse Image', operations: [{ id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' } }] },
    { id: 'seedance-2-5', label: 'Seedance 2.5', operations: [{ id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' } }] },
    { id: 'minimax-h3', label: 'MiniMax H3', listed: false, operations: [] },
  ],
  defaults: {
    text: 'gemini-3.8-flash',
    analysis: 'gemini-3.8-flash',
    image: 'gpt-image-2.5',
    video: 'seedance-2-5',
    audio: 'suno',
  },
  defaultsMeta: {
    image: { modelId: 'gpt-image-2.5', source: 'gateway-recommended' },
    video: { modelId: 'seedance-2-5', source: 'gateway-recommended', savedUnavailable: true, savedModelId: 'minimax-h3', fallbackModelId: 'seedance-2-5' },
  },
  defaultOperations: {
    image: { modelId: 'gpt-image-2.5', operationId: 'text_to_image' },
    video: { modelId: 'seedance-2-5', operationId: 'text_to_video' },
  },
  tools: [],
}

window.fetch = async (url) => {
  const path = typeof url === 'string' ? url : String(url)
  if (path === '/omnimux/model-catalog?view=diagnostics') {
    return new Response(JSON.stringify({ snapshot: { source: 'bundled', generatedAt: '2026-11-23T05:06:30.445Z', stale: false }, refresh: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (path === '/omnimux/model-catalog') {
    return new Response(JSON.stringify(CATALOG_RESPONSE), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (path === '/omnimux/byok/config') {
    return new Response(JSON.stringify({ revision: 1, providers: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (path === '/omnimux/agents' || path === '/omnimux/agents?models=cached') {
    return new Response(JSON.stringify({ agents: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (path === '/omnimux/agents/updates') {
    return new Response(JSON.stringify({ updates: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (path === '/omnimux/auth/status') {
    return new Response(JSON.stringify({ logged_in: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } })
}

function createScope(initialValue, initialUser = {}) {
  const listeners = new Set()
  const writes = []
  let snap = { status: 'ready', writable: true, user: initialUser, value: initialValue }
  return {
    writes,
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    async set(field, value) {
      writes.push({ field, value })
      snap = {
        ...snap,
        user: { ...snap.user, [field]: value },
        value: { ...snap.value, [field]: value },
      }
      for (const fn of listeners) fn()
    },
    async unset(field) {
      writes.push({ unset: field })
      const nextValue = { ...snap.value }
      const nextUser = { ...snap.user }
      delete nextValue[field]
      delete nextUser[field]
      snap = { ...snap, user: nextUser, value: nextValue }
      for (const fn of listeners) fn()
    },
  }
}

const lightScope = createScope({
  defaultTextModel: 'auto',
  defaultImageModel: 'auto',
  defaultVideoModel: 'minimax-h3',
  defaultAudioModel: 'auto',
  scenarioBindings: {},
}, { defaultVideoModel: 'minimax-h3' })
window.__lightScope = lightScope

const darkScope = createScope({
  defaultTextModel: 'auto',
  defaultImageModel: 'auto',
  defaultVideoModel: 'auto',
  defaultAudioModel: 'auto',
  scenarioBindings: {},
})

const narrowScope = createScope({
  defaultTextModel: 'auto',
  defaultImageModel: 'auto',
  defaultVideoModel: 'minimax-h3',
  defaultAudioModel: 'auto',
  scenarioBindings: {},
}, { defaultVideoModel: 'minimax-h3' })

function Harness() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div id="stage-dark-desktop" className="models-e2e-stage" data-theme="dark" style={{ width: '960px' }}>
        <ModelsSettingsCard t={t} scope={darkScope} />
      </div>
      <div id="stage-light-desktop" className="models-e2e-stage" data-theme="light" style={{ width: '960px' }}>
        <ModelsSettingsCard t={t} scope={lightScope} />
      </div>
      <div id="stage-dark-narrow" className="models-e2e-stage" data-theme="dark" style={{ width: '430px' }}>
        <ModelsSettingsCard t={t} scope={narrowScope} />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<Harness />)
`
}

function measureProbe() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (pred, label) => {
    for (let i = 0; i < 60; i += 1) {
      if (pred()) return
      await sleep(25)
    }
    throw new Error('timed out waiting for: ' + label)
  }

  const flow = (async () => {
    await until(
      () => document.querySelector('#stage-light-desktop [data-unavailable-hint="defaultVideoModel"]')?.textContent?.trim(),
      'catalog loaded and delisted hint rendered',
    )
    await until(
      () => document.querySelector('#stage-dark-desktop #omnimux-defaultImageModel')?.textContent?.includes('GPT Image 2.5'),
      'auto resolved model preview rendered',
    )

    const parseAlpha = (bg) => {
      if (!bg || bg === 'transparent') return 0
      const rgba = bg.match(/^rgba\([^)]*,\s*([\d.]+)\)$/i)
      if (rgba) return Number(rgba[1])
      return 1
    }

    const inspectStage = (selector) => {
      const root = document.querySelector(selector)
      const imageTrigger = root.querySelector('#omnimux-defaultImageModel')
      const hint = root.querySelector('[data-unavailable-hint="defaultVideoModel"]')
      const cardText = root.textContent || ''
      const cardEl = root.querySelector('.omnimux-models-card__group-card') || root
      const cardBg = getComputedStyle(cardEl).backgroundColor
      return {
        overflowPx: Math.max(0, root.scrollWidth - root.clientWidth),
        cardBg,
        cardAlpha: parseAlpha(cardBg),
        imageText: imageTrigger?.textContent?.trim() || '',
        hintText: hint?.textContent?.trim() || '',
        hasMiddleDot: cardText.includes('·'),
        hasGlobalHeading: cardText.includes('默认模型'),
      }
    }

    const darkDesktop = inspectStage('#stage-dark-desktop')
    const darkNarrow = inspectStage('#stage-dark-narrow')
    const lightBeforeOpen = inspectStage('#stage-light-desktop')

    // Open dropdown menu on light stage & check opaque surface + Auto item label.
    const lightRoot = document.querySelector('#stage-light-desktop')
    const imgTrigger = lightRoot.querySelector('#omnimux-defaultImageModel')
    imgTrigger.click()
    await until(() => document.querySelector('[role="menu"]') || document.querySelectorAll('[role="menuitem"]').length > 0, 'dropdown menu open')
    const menuEl = document.querySelector('[role="menu"]') || document.querySelector('[role="menuitem"]')?.parentElement
    const menuSurfaceEl = (menuEl?.firstElementChild?.getAttribute('aria-hidden') === 'true' ? menuEl.firstElementChild : null) || menuEl
    const menuBg = menuSurfaceEl ? getComputedStyle(menuSurfaceEl).backgroundColor : ''
    const fallbackMenuBg = menuEl ? getComputedStyle(menuEl).backgroundColor : ''
    const resolvedBg = parseAlpha(menuBg) > 0 ? menuBg : fallbackMenuBg
    const menuItems = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim() || '')

    // Select Auto option to close menu, then click Reset + Save on the delisted video row.
    const autoItem = document.querySelector('[role="menuitem"]')
    autoItem?.click()
    await sleep(20)
    const resetBtn = lightRoot.querySelector('.omnimux-models-card__reset')
    let resetClicked = false
    if (resetBtn) {
      resetBtn.click()
      resetClicked = true
      await until(() => Boolean(lightRoot.querySelector('.omnimux-settings-savebar')), 'savebar rendered')
      const saveButtons = lightRoot.querySelectorAll('.omnimux-settings-savebar button')
      saveButtons[saveButtons.length - 1]?.click()
      await until(() => (window.__lightScope?.writes?.length || 0) > 0, 'reset write persisted')
      await sleep(20)
    }
    const lightAfterReset = inspectStage('#stage-light-desktop')

    const results = {
      done: true,
      consoleErrors: window.__consoleErrors || [],
      darkDesktop,
      darkNarrow,
      lightBeforeOpen,
      openDropdown: {
        menuBg: resolvedBg,
        menuAlpha: parseAlpha(resolvedBg),
        menuItems,
      },
      resetClicked,
      lightAfterReset,
      resetWrites: window.__lightScope?.writes || [],
    }
    document.title = 'RESULT:' + JSON.stringify(results)
  })().catch((err) => {
    document.title = 'RESULT:' + JSON.stringify({ done: false, error: err && err.message ? err.message : String(err) })
  })
  void flow
  return { done: false, status: 'running' }
}

describe('ModelsSettingsCard scope wording, Auto preview, and delisted recovery Chromium E2E', () => {
  it('renders global scope, Auto (current model), opaque open menu, delisted hint/reset across themes and narrow viewport', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omnimux-models-settings-e2e-'))
    try {
      const entryFile = join(dir, 'entry.jsx')
      await writeFile(entryFile, harnessEntrySource(), 'utf8')
      const bundle = await esbuild.build({
        plugins: [dshPrimitivesForTest()],
        absWorkingDir: dir,
        entryPoints: [entryFile],
        outdir: dir,
        bundle: true,
        format: 'iife',
        platform: 'browser',
        jsx: 'automatic',
        loader: { '.css': 'local-css', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty', '.eot': 'empty' },
        nodePaths: [join(repoRoot, 'node_modules'), join(pluginDir, 'node_modules'), join(repoRoot, 'plugins/node_modules')],
        define: { 'process.env.NODE_ENV': '"production"' },
        logLevel: 'silent',
      })
      assert.equal(bundle.errors.length, 0)
      const bundleJsUrl = pathToFileURL(join(dir, 'entry.js')).href
      const cssFile = join(dir, 'entry.css')
      const cssLink = existsSync(cssFile) ? `<link rel="stylesheet" href="${pathToFileURL(cssFile).href}">` : ''
      const html = `${cssLink}<div id="root"></div><script src="${bundleJsUrl}"></script>`

      const result = runStyleDomProbe({
        name: 'models-settings-scope-auto-e2e',
        styles: THEME_TOKENS_CSS,
        html,
        measure: measureProbe,
        viewportHeight: 1600,
        waitForCompletion: true,
      })

      assert.equal(result.done, true, `probe failed: ${JSON.stringify(result)}`)
      assert.deepEqual(result.consoleErrors, [], `unexpected browser console errors: ${JSON.stringify(result.consoleErrors)}`)

      for (const [label, stage] of [
        ['darkDesktop', result.darkDesktop],
        ['lightBeforeOpen', result.lightBeforeOpen],
        ['darkNarrow', result.darkNarrow],
      ]) {
        assert.equal(stage.hasGlobalHeading, true, `${label}: expected global heading 默认模型`)
        assert.equal(stage.hasMiddleDot, false, `${label}: UI copy must not contain middle dot`)
        assert.equal(stage.overflowPx <= 1, true, `${label}: horizontal overflow=${stage.overflowPx}`)
        assert.ok(stage.cardAlpha > 0, `${label}: card surface must be opaque, got ${stage.cardBg}`)
        assert.ok(stage.imageText.includes('自动（当前：GPT Image 2.5）'), `${label}: got ${stage.imageText}`)
      }

      assert.ok(result.lightBeforeOpen.hintText.includes('Seedance 2.5'), `delisted hint must mention recommendation: ${result.lightBeforeOpen.hintText}`)
      assert.ok(result.openDropdown.menuAlpha > 0, `open dropdown menu must have opaque background, got ${result.openDropdown.menuBg}`)
      assert.ok(result.openDropdown.menuItems.some((item) => item.includes('自动（当前：GPT Image 2.5）')), `menu items: ${JSON.stringify(result.openDropdown.menuItems)}`)
      assert.equal(result.resetClicked, true, 'reset button must be clickable on delisted row')
      assert.equal(result.resetWrites.length > 0, true, 'reset click must persist setting change')
      assert.equal(result.lightAfterReset.hintText, '', 'delisted hint disappears after reset')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
