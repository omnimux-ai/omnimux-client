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
.apple-ui-stage[data-theme="light"] {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-card-fill: #fafafa;
  --dsw-alias-card-fill-hover: #f5f5f5;
  --dsw-alias-bg-module-platform: #f5f6f7;
  --dsw-specific-menu: rgba(248, 249, 250, 0.94);
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-layer-3: #ffffff;
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
  --dsw-alias-border-l4: rgba(0, 0, 0, 0.18);
  --dsw-alias-label-primary: #0f1115;
  --dsw-alias-label-secondary: #4e545f;
  --dsw-alias-label-tertiary: #606772;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-button-primary-fill: #0f1115;
  --dsw-alias-button-primary-hover: #262930;
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.10);
  --dsw-alias-state-success-primary: #047857;
  --dsw-alias-state-warn-label: #9a3412;
  --dsw-alias-state-error-primary: #b42318;
  --dsw-alias-switch-thumb: #ffffff;
  --dsw-alias-brand-primary: #0f1115;
  --dsw-elevation-soft: 0 1px 2px rgba(0, 0, 0, 0.06);
  --dsw-elevation-panel: 0 10px 28px rgba(15, 17, 21, 0.12);
}
.apple-ui-stage {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 20px;
  box-sizing: border-box;
}
.apple-ui-stage[data-theme="dark"] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-card-fill: #212123;
  --dsw-alias-card-fill-hover: #292929;
  --dsw-alias-bg-module-platform: #353638;
  --dsw-specific-menu: rgba(48, 49, 54, 0.94);
  --dsw-alias-bg-layer-1: #232324;
  --dsw-alias-bg-layer-2: #2c2c2e;
  --dsw-alias-bg-layer-3: #353638;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.24);
  --dsw-alias-label-primary: #f9fafb;
  --dsw-alias-label-secondary: #cfd3d6;
  --dsw-alias-label-tertiary: #adb2b8;
  --dsw-alias-label-primary-foreground: #151517;
  --dsw-alias-button-primary-fill: #f9fafb;
  --dsw-alias-button-primary-hover: #e5e7eb;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-state-success-primary: #6ee7b7;
  --dsw-alias-state-warn-label: #fdba74;
  --dsw-alias-state-error-primary: #fca5a5;
  --dsw-alias-switch-thumb: #cfd3d6;
  --dsw-alias-brand-primary: #f9fafb;
  --dsw-elevation-soft: 0 1px 2px rgba(0, 0, 0, 0.35);
  --dsw-elevation-panel: 0 12px 32px rgba(0, 0, 0, 0.52);
}
`

function harnessEntrySource() {
  const cardPath = join(pluginDir, 'src/client/ModelsSettingsCard.jsx')
  const localesPath = join(pluginDir, 'src/client/locales.js')
  const stylesPath = join(pluginDir, 'src/client/styles.js')
  return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { ensureAccentTokens, ensureMotionTokens } from 'dsh-ui-kit'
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

ensureAccentTokens()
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

const CATALOG = {
  text: [
    { id: 'deepseek-flash', label: 'DeepSeek Flash', selectable: true, executionStatus: 'ready' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', selectable: true, executionStatus: 'ready' },
  ],
  image: [
    { id: 'gpt-image-2.5', label: 'GPT Image 2.5', selectable: true, executionStatus: 'ready' },
  ],
  video: [
    { id: 'seedance-2-5', label: 'Seedance 2.5', selectable: true, executionStatus: 'ready' },
  ],
  audio: [
    { id: 'suno', label: 'Suno Music', selectable: true, executionStatus: 'ready' },
  ],
  models: [
    { id: 'gpt-image-2.5', label: 'GPT Image 2.5', operations: [{ id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' } }] },
    { id: 'seedance-2-5', label: 'Seedance 2.5', operations: [{ id: 'video_multi_ref', label: '全能参考', listed: true, output: { type: 'video' } }] },
  ],
  defaults: { text: 'deepseek-flash', analysis: 'gemini-4-neon', image: 'gpt-image-2.5', video: 'seedance-2-5', audio: 'suno' },
  defaultOperations: {
    image: { modelId: 'gpt-image-2.5', operationId: 'text_to_image' },
    video: { modelId: 'seedance-2-5', operationId: 'video_multi_ref' },
  },
  tools: [],
}

window.fetch = async (url) => {
  const path = typeof url === 'string' ? url : String(url)
  if (path === '/omnimux/model-catalog?view=diagnostics') {
    return new Response(JSON.stringify({ snapshot: { source: 'bundled', generatedAt: '2026-12-25T00:26:56.000Z', stale: false }, refresh: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (path === '/omnimux/model-catalog') {
    return new Response(JSON.stringify(CATALOG), { status: 200, headers: { 'content-type': 'application/json' } })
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

function createScope(initialValue, options = {}) {
  const listeners = new Set()
  let snap = { status: 'ready', writable: options.writable ?? true, user: {}, value: initialValue }
  return {
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    async set(field, value) {
      snap = { ...snap, user: { ...snap.user, [field]: value }, value: { ...snap.value, [field]: value } }
      for (const fn of listeners) fn()
    },
    async unset(field) {
      const nextValue = { ...snap.value }
      const nextUser = { ...snap.user }
      delete nextValue[field]
      delete nextUser[field]
      snap = { ...snap, user: nextUser, value: nextValue }
      for (const fn of listeners) fn()
    },
  }
}

const baseValue = {
  defaultTextModel: 'auto',
  defaultImageModel: 'auto',
  defaultVideoModel: 'auto',
  defaultAudioModel: 'auto',
  composerHiddenModels: [],
  scenarioBindings: {},
}

function Harness() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div id="stage-dark-desktop" className="apple-ui-stage" data-theme="dark" style={{ width: '960px' }}>
        <ModelsSettingsCard t={t} scope={createScope({ ...baseValue })} />
      </div>
      <div id="stage-light-desktop" className="apple-ui-stage" data-theme="light" style={{ width: '960px' }}>
        <ModelsSettingsCard t={t} scope={createScope({ ...baseValue })} />
      </div>
      <div id="stage-dark-narrow" className="apple-ui-stage" data-theme="dark" style={{ width: '390px' }}>
        <ModelsSettingsCard t={t} scope={createScope({ ...baseValue })} />
      </div>
      <div id="stage-dark-narrow-pane" className="apple-ui-stage" data-theme="dark" style={{ width: '420px' }}>
        <ModelsSettingsCard t={t} scope={createScope({ ...baseValue })} />
      </div>
      <div id="stage-dark-readonly" className="apple-ui-stage" data-theme="dark" style={{ width: '640px' }}>
        <ModelsSettingsCard t={t} scope={createScope({ ...baseValue }, { writable: false })} />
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
      () => document.querySelectorAll('#stage-dark-desktop [data-group="composer-models"] [role="switch"]').length === 2,
      'composer switches rendered',
    )
    await until(
      () => document.querySelector('#stage-dark-desktop [data-section="catalog-sync"] .omnimux-models-card__status')?.textContent?.includes('2026'),
      'catalog sync timestamp rendered',
    )

    await until(
      () => document.querySelectorAll('#stage-dark-readonly [data-group="composer-models"] [role="switch"]').length === 2,
      'readonly composer switches rendered',
    )

    const inspectStage = (selector) => {
      const root = document.querySelector(selector)
      const composerGroup = root.querySelector('[data-group="composer-models"]')
      const switches = [...composerGroup.querySelectorAll('[role="switch"]')]
      const checkboxTiles = composerGroup.querySelectorAll('[role="checkbox"]')
      const syncCard = root.querySelector('[data-section="catalog-sync"] .omnimux-models-card__group-card')
      const syncBtn = syncCard?.querySelector('button')
      const syncStatus = syncCard?.querySelector('.omnimux-models-card__status')
      const cardRect = composerGroup.querySelector('.omnimux-models-card__group-card')
      const triggerEl = root.querySelector('.omnimux-models-card__group-card [aria-haspopup="listbox"]')
      const rowBorderWidths = [...composerGroup.querySelectorAll('[data-composer-model]')].map((el) => getComputedStyle(el).borderTopWidth)
      return {
        overflowPx: Math.max(0, root.scrollWidth - root.clientWidth),
        switchCount: switches.length,
        checkboxCount: checkboxTiles.length,
        cardBg: getComputedStyle(cardRect).backgroundColor,
        triggerBg: triggerEl ? getComputedStyle(triggerEl).backgroundColor : '',
        rowBorderWidths,
        hasSyncCard: Boolean(syncCard),
        syncBtnWidth: syncBtn ? Math.round(syncBtn.getBoundingClientRect().width) : 0,
        syncTabular: syncStatus ? getComputedStyle(syncStatus).fontVariantNumeric : '',
        hasMiddleDot: (root.textContent || '').includes('·'),
      }
    }

    const darkDesktop = inspectStage('#stage-dark-desktop')
    const lightDesktop = inspectStage('#stage-light-desktop')
    const darkNarrow = inspectStage('#stage-dark-narrow')
    const darkNarrowPane = inspectStage('#stage-dark-narrow-pane')

    const roRow = document.querySelector('#stage-dark-readonly [data-group="composer-models"] .omnimux-models-card__toggle-row--disabled')
    const roLabel = roRow?.querySelector('.omnimux-models-card__toggle-label')
    const roSwitch = roRow?.querySelector('[role="switch"]')
    const readonlyRow = {
      rowOpacity: roRow ? getComputedStyle(roRow).opacity : '',
      labelOpacity: roLabel ? getComputedStyle(roLabel).opacity : '',
      switchOpacity: roSwitch ? getComputedStyle(roSwitch).opacity : '',
      switchDisabled: Boolean(roSwitch?.disabled),
    }

    // Toggle off the first switch -> savebar appears. Toggle off the last one -> stays true & inline alert appears.
    const darkRoot = document.querySelector('#stage-dark-desktop')
    const firstSwitch = darkRoot.querySelector('#omnimux-composer-deepseek-flash')
    const secondSwitch = darkRoot.querySelector('#omnimux-composer-gemini-4-neon')
    firstSwitch.click()
    await sleep(40)
    const savebarEl = darkRoot.querySelector('.omnimux-settings-savebar')
    const afterFirst = {
      firstChecked: firstSwitch.getAttribute('aria-checked'),
      savebarVisible: Boolean(savebarEl),
      savebarBg: savebarEl ? getComputedStyle(savebarEl).backgroundColor : '',
    }
    secondSwitch.click()
    await sleep(40)
    const alertEl = darkRoot.querySelector('[data-group="composer-models"] [role="alert"]')
    const afterLastAttempt = {
      secondChecked: secondSwitch.getAttribute('aria-checked'),
      alertText: alertEl?.textContent?.trim() || '',
    }

    const results = {
      done: true,
      consoleErrors: window.__consoleErrors || [],
      darkDesktop,
      lightDesktop,
      darkNarrow,
      darkNarrowPane,
      readonlyRow,
      afterFirst,
      afterLastAttempt,
    }
    document.title = 'RESULT:' + JSON.stringify(results)
  })().catch((err) => {
    document.title = 'RESULT:' + JSON.stringify({ done: false, error: err && err.message ? err.message : String(err) })
  })
  void flow
  return { done: false, status: 'running' }
}

describe('ModelsSettingsCard Apple macOS UI & Switch E2E', () => {
  it('renders inset grouped Switch rows, compact sync card, keeps last model with inline alert, and holds zero overflow', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omnimux-models-apple-ui-e2e-'))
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
        name: 'models-settings-apple-ui-e2e',
        styles: THEME_TOKENS_CSS,
        html,
        measure: measureProbe,
        viewportHeight: 1600,
        waitForCompletion: true,
      })

      assert.equal(result.done, true, `probe failed: ${JSON.stringify(result)}`)
      assert.deepEqual(result.consoleErrors, [], `unexpected console errors: ${JSON.stringify(result.consoleErrors)}`)

      for (const [label, stage] of [
        ['darkDesktop', result.darkDesktop],
        ['lightDesktop', result.lightDesktop],
        ['darkNarrow', result.darkNarrow],
        ['darkNarrowPane', result.darkNarrowPane],
      ]) {
        assert.equal(stage.overflowPx <= 1, true, `${label}: overflow=${stage.overflowPx}`)
        assert.equal(stage.switchCount, 2, `${label}: expected 2 switch rows`)
        assert.equal(stage.checkboxCount, 0, `${label}: must not render legacy checkbox tiles`)
        assert.deepEqual(stage.rowBorderWidths, ['0px', '0px'], `${label}: toggle rows must stay borderless`)
        assert.equal(stage.hasSyncCard, true, `${label}: sync row must be wrapped in group card`)
        assert.ok(stage.syncBtnWidth > 0 && stage.syncBtnWidth < 140, `${label}: sync button width=${stage.syncBtnWidth}`)
        assert.match(stage.syncTabular, /tabular-nums/, `${label}: sync timestamp must use tabular-nums`)
        assert.equal(stage.hasMiddleDot, false, `${label}: no middle dots allowed`)
      }

      assert.equal(result.lightDesktop.cardBg, 'rgb(250, 250, 250)', 'light mode card must use --dsw-alias-card-fill')
      assert.equal(result.darkDesktop.cardBg, 'rgb(33, 33, 35)', 'dark mode card must use --dsw-alias-card-fill')
      assert.equal(result.lightDesktop.triggerBg, 'rgb(255, 255, 255)', 'light mode listbox trigger must use --dsw-alias-bg-base')
      assert.equal(result.darkDesktop.triggerBg, 'rgb(44, 44, 46)', 'dark mode listbox trigger must use --dsw-alias-bg-layer-2')
      assert.equal(result.readonlyRow.switchDisabled, true, 'readonly stage switch must be disabled')
      assert.equal(result.readonlyRow.rowOpacity, '1', 'disabled row wrapper must not stack opacity over Switch')
      assert.ok(Math.abs(parseFloat(result.readonlyRow.labelOpacity) - 0.48) < 0.02, `labelOpacity=${result.readonlyRow.labelOpacity}`)
      assert.ok(Math.abs(parseFloat(result.readonlyRow.switchOpacity) - 0.45) < 0.02, `switchOpacity=${result.readonlyRow.switchOpacity}`)
      assert.equal(result.afterFirst.firstChecked, 'false')
      assert.equal(result.afterFirst.savebarVisible, true)
      assert.equal(result.afterFirst.savebarBg, 'rgb(44, 44, 46)', 'sticky savebar must use opaque --dsw-alias-bg-layer-2')
      assert.equal(result.afterLastAttempt.secondChecked, 'true')
      assert.ok(result.afterLastAttempt.alertText.includes('至少保留一个模型'), `unexpected alert: ${result.afterLastAttempt.alertText}`)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
