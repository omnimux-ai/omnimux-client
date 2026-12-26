import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../../..')
const pluginDir = join(here, '../..')

const T0 = '2026-11-23T05:06:30.445Z'
const T1 = '2026-12-25T20:24:38.000Z'
const T2 = '2026-12-26T02:25:44.000Z'
const T3 = '2026-12-26T02:30:00.000Z'

const THEME_TOKENS_CSS = `
:root,
.sync-ts-stage[data-theme="light"] {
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
.sync-ts-stage {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 20px;
  box-sizing: border-box;
}
.sync-ts-stage[data-theme="dark"] {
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

const T0 = ${JSON.stringify(T0)}
const T1 = ${JSON.stringify(T1)}
const T2 = ${JSON.stringify(T2)}
const T3 = ${JSON.stringify(T3)}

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
  text: [{ id: 'deepseek-flash', label: 'DeepSeek Flash', selectable: true, executionStatus: 'ready' }],
  image: [{ id: 'gpt-image-2.5', label: 'GPT Image 2.5', selectable: true, executionStatus: 'ready' }],
  video: [{ id: 'seedance-2-5', label: 'Seedance 2.5', selectable: true, executionStatus: 'ready' }],
  audio: [{ id: 'suno', label: 'Suno Music', selectable: true, executionStatus: 'ready' }],
  models: [],
  defaults: { text: 'deepseek-flash', image: 'gpt-image-2.5', video: 'seedance-2-5', audio: 'suno' },
  defaultOperations: {},
  tools: [],
}

let mode = 'live'
let refreshCount = 0
let diagnosticsState = {
  snapshot: { source: 'remote', generatedAt: T1, fetchedAt: T1, stale: false },
  refresh: { refresh: 'idle', errorCode: null, fetchedAt: T1, due: false },
}

window.__setHarnessMode = (nextMode) => { mode = nextMode }
window.__getRefreshCount = () => refreshCount

window.fetch = async (url, init = {}) => {
  const path = typeof url === 'string' ? url : String(url)
  const method = (init.method || 'GET').toUpperCase()
  if (path === '/omnimux/model-catalog?view=diagnostics' && method === 'GET') {
    if (mode === 'bundled') {
      return new Response(JSON.stringify({
        snapshot: { source: 'bundled', generatedAt: T0, fetchedAt: null, stale: true },
        refresh: { refresh: 'idle', errorCode: null, fetchedAt: null, due: true },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (mode === 'invalid-fetched') {
      return new Response(JSON.stringify({
        snapshot: { source: 'bundled', generatedAt: T0, fetchedAt: 'not-a-date', stale: true },
        refresh: { refresh: 'idle', errorCode: null, fetchedAt: null, due: true },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify(diagnosticsState), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (path === '/omnimux/model-catalog/refresh' && method === 'POST') {
    refreshCount += 1
    if (refreshCount === 1) {
      diagnosticsState = {
        snapshot: { source: 'remote', generatedAt: T1, fetchedAt: T2, stale: false },
        refresh: { refresh: 'idle', errorCode: null, fetchedAt: T2, due: false },
      }
      return new Response(JSON.stringify({ status: 'ok', changed: false, reason: 'unchanged' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    diagnosticsState = {
      snapshot: { source: 'remote', generatedAt: T1, fetchedAt: T2, stale: true },
      refresh: { refresh: 'failed', errorCode: 'fetch-failed', fetchedAt: T3, due: true },
    }
    return new Response(JSON.stringify({ status: 'failed', reason: 'fetch-failed' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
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

function createScope() {
  const listeners = new Set()
  const snap = {
    status: 'ready',
    writable: true,
    user: {},
    value: {
      defaultTextModel: 'auto',
      defaultImageModel: 'auto',
      defaultVideoModel: 'auto',
      defaultAudioModel: 'auto',
      composerHiddenModels: [],
      scenarioBindings: {},
    },
  }
  return {
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    async set() {},
    async unset() {},
  }
}

function Harness() {
  const [showBundled, setShowBundled] = React.useState(false)
  const [showInvalid, setShowInvalid] = React.useState(false)
  window.__mountBundled = () => {
    window.__setHarnessMode('bundled')
    setShowBundled(true)
  }
  window.__mountInvalidFetched = () => {
    window.__setHarnessMode('invalid-fetched')
    setShowInvalid(true)
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div id="stage-dark-desktop" className="sync-ts-stage" data-theme="dark" style={{ width: '960px' }}>
        <ModelsSettingsCard t={t} scope={createScope()} />
      </div>
      <div id="stage-light-desktop" className="sync-ts-stage" data-theme="light" style={{ width: '960px' }}>
        <ModelsSettingsCard t={t} scope={createScope()} />
      </div>
      <div id="stage-dark-narrow" className="sync-ts-stage" data-theme="dark" style={{ width: '390px' }}>
        <ModelsSettingsCard t={t} scope={createScope()} />
      </div>
      {showBundled ? (
        <div id="stage-bundled" className="sync-ts-stage" data-theme="dark" style={{ width: '640px' }}>
          <ModelsSettingsCard t={t} scope={createScope()} />
        </div>
      ) : null}
      {showInvalid ? (
        <div id="stage-invalid" className="sync-ts-stage" data-theme="dark" style={{ width: '640px' }}>
          <ModelsSettingsCard t={t} scope={createScope()} />
        </div>
      ) : null}
    </div>
  )
}

createRoot(document.getElementById('root')).render(<Harness />)
`
}

function measureProbe() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (pred, label) => {
    for (let i = 0; i < 80; i += 1) {
      if (pred()) return
      await sleep(25)
    }
    throw new Error('timed out waiting for: ' + label)
  }

  const fmt = (raw) => new Date(Date.parse(raw)).toLocaleString()
  const T0 = '2026-11-23T05:06:30.445Z'
  const T1 = '2026-12-25T20:24:38.000Z'
  const T2 = '2026-12-26T02:25:44.000Z'
  const T3 = '2026-12-26T02:30:00.000Z'

  const statusText = (selector) => (
    document.querySelector(`${selector} [data-section="catalog-sync"] .omnimux-models-card__status`)?.textContent?.trim() || ''
  )
  const alertTexts = (selector) => (
    [...document.querySelectorAll(`${selector} [data-section="catalog-sync"] [role="alert"]`)].map((el) => el.textContent?.trim() || '')
  )
  const overflowOf = (selector) => {
    const el = document.querySelector(selector)
    return el ? Math.max(0, el.scrollWidth - el.clientWidth) : 999
  }

  const flow = (async () => {
    const expectedT0 = fmt(T0)
    const expectedT1 = fmt(T1)
    const expectedT2 = fmt(T2)
    const expectedT3 = fmt(T3)

    await until(
      () => statusText('#stage-dark-desktop') === expectedT1
        && statusText('#stage-light-desktop') === expectedT1
        && statusText('#stage-dark-narrow') === expectedT1,
      'initial fetchedAt T1 rendered',
    )

    const initial = {
      dark: statusText('#stage-dark-desktop'),
      light: statusText('#stage-light-desktop'),
      narrow: statusText('#stage-dark-narrow'),
      darkAlerts: alertTexts('#stage-dark-desktop'),
      darkOverflow: overflowOf('#stage-dark-desktop'),
      lightOverflow: overflowOf('#stage-light-desktop'),
      narrowOverflow: overflowOf('#stage-dark-narrow'),
    }

    const syncButton = document.querySelector('#stage-dark-desktop [data-section="catalog-sync"] button')
    syncButton.click()
    await until(() => window.__getRefreshCount() === 1 && !syncButton.disabled, 'unchanged refresh completed')
    await sleep(60)

    const afterUnchanged = {
      dark: statusText('#stage-dark-desktop'),
      light: statusText('#stage-light-desktop'),
      narrow: statusText('#stage-dark-narrow'),
      darkAlerts: alertTexts('#stage-dark-desktop'),
      darkOverflow: overflowOf('#stage-dark-desktop'),
      lightOverflow: overflowOf('#stage-light-desktop'),
      narrowOverflow: overflowOf('#stage-dark-narrow'),
    }

    syncButton.click()
    await until(() => window.__getRefreshCount() === 2 && !syncButton.disabled, 'failed refresh completed')
    await sleep(60)

    const afterFailure = {
      dark: statusText('#stage-dark-desktop'),
      darkAlerts: alertTexts('#stage-dark-desktop'),
    }

    window.dispatchEvent(new CustomEvent('omnimux:model-catalog-updated'))
    await until(() => statusText('#stage-dark-desktop').includes('(已过期)'), 'stale diagnostics reloaded after failure')
    const afterFailureReload = {
      dark: statusText('#stage-dark-desktop'),
      darkAlerts: alertTexts('#stage-dark-desktop'),
    }

    window.__mountBundled()
    await until(() => statusText('#stage-bundled').includes(expectedT0), 'bundled fallback rendered')
    const bundled = {
      text: statusText('#stage-bundled'),
      overflow: overflowOf('#stage-bundled'),
    }

    window.__mountInvalidFetched()
    await until(() => statusText('#stage-invalid').includes(expectedT0), 'invalid fetchedAt fallback rendered')
    const invalidFetched = {
      text: statusText('#stage-invalid'),
    }

    document.title = 'RESULT:' + JSON.stringify({
      done: true,
      consoleErrors: window.__consoleErrors || [],
      expected: { T0: expectedT0, T1: expectedT1, T2: expectedT2, T3: expectedT3 },
      initial,
      afterUnchanged,
      afterFailure,
      afterFailureReload,
      bundled,
      invalidFetched,
    })
  })().catch((err) => {
    document.title = 'RESULT:' + JSON.stringify({ done: false, error: err && err.message ? err.message : String(err) })
  })
  void flow
  return { done: false, status: 'running' }
}

describe('ModelsSettingsCard catalog sync timestamp E2E', () => {
  it('displays fetchedAt after unchanged sync, keeps fetchedAt on failure, and falls back to generatedAt for bundled floor', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omnimux-sync-ts-e2e-'))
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
        name: 'catalog-sync-timestamp-e2e',
        styles: THEME_TOKENS_CSS,
        html,
        measure: measureProbe,
        viewportHeight: 1600,
        waitForCompletion: true,
      })

      assert.equal(result.done, true, `probe failed: ${JSON.stringify(result)}`)
      assert.deepEqual(result.consoleErrors, [], `unexpected console errors: ${JSON.stringify(result.consoleErrors)}`)

      assert.equal(result.initial.dark, result.expected.T1)
      assert.equal(result.initial.light, result.expected.T1)
      assert.equal(result.initial.narrow, result.expected.T1)
      assert.deepEqual(result.initial.darkAlerts, [])
      assert.equal(result.initial.darkOverflow <= 1, true)
      assert.equal(result.initial.lightOverflow <= 1, true)
      assert.equal(result.initial.narrowOverflow <= 1, true)

      assert.equal(result.afterUnchanged.dark, result.expected.T2, 'unchanged sync must advance displayed timestamp to T2')
      assert.equal(result.afterUnchanged.light, result.expected.T2)
      assert.equal(result.afterUnchanged.narrow, result.expected.T2)
      assert.notEqual(result.afterUnchanged.dark, result.expected.T1)
      assert.deepEqual(result.afterUnchanged.darkAlerts, [])
      assert.equal(result.afterUnchanged.darkOverflow <= 1, true)
      assert.equal(result.afterUnchanged.lightOverflow <= 1, true)
      assert.equal(result.afterUnchanged.narrowOverflow <= 1, true)

      assert.equal(result.afterFailure.dark, result.expected.T2, 'failed sync must keep snapshot fetchedAt at T2')
      assert.equal(result.afterFailure.dark.includes(result.expected.T3), false, 'failed sync must never show refresh.fetchedAt T3')
      assert.equal(result.afterFailure.darkAlerts.length > 0, true, 'failed sync must surface an alert')

      assert.equal(result.afterFailureReload.dark, `${result.expected.T2} (已过期)`, 'reloaded diagnostics after failure must keep snapshot fetchedAt at T2')
      assert.equal(result.afterFailureReload.dark.includes(result.expected.T3), false, 'reloaded diagnostics must never show refresh.fetchedAt T3')
      assert.equal(result.afterFailureReload.darkAlerts.length > 0, true, 'reloaded diagnostics must retain error alert')

      assert.equal(result.bundled.text, `${result.expected.T0} (已过期)`, 'bundled floor without fetchedAt must fall back to generatedAt')
      assert.equal(result.bundled.overflow <= 1, true)
      assert.equal(result.invalidFetched.text, `${result.expected.T0} (已过期)`, 'unparseable fetchedAt must fall back to generatedAt')
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
