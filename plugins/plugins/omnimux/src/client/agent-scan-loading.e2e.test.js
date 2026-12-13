import assert from 'node:assert/strict'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { KNOWN_AGENTS } from '../agents/cli-registry.js'

import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../../..')
const pluginDir = join(here, '../..')

const THEME_TOKENS_CSS = `
.agent-e2e-stage {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 20px;
}
.agent-e2e-stage[data-theme="dark"] {
  --dsw-alias-bg-base: #141518;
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
  --dsw-alias-interactive-bg-hover-danger: #341d20;
  --dsw-alias-state-success-primary: #44c46f;
  --dsw-alias-state-success-tertiary: #193223;
  --dsw-alias-state-error-primary: #ff7b7b;
  --dsw-alias-brand-primary: #a855f7;
}
.agent-e2e-stage[data-theme="light"] {
  --dsw-alias-bg-base: #f5f6f8;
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
  --dsw-alias-interactive-bg-hover-danger: #fef0ef;
  --dsw-alias-state-success-primary: #187a3d;
  --dsw-alias-state-success-tertiary: #e6f6ec;
  --dsw-alias-state-error-primary: #b42318;
  --dsw-alias-brand-primary: #7c3aed;
}
`

function harnessEntrySource() {
  const sectionPath = join(pluginDir, 'src/client/RuntimeModeSection.jsx')
  const localesPath = join(pluginDir, 'src/client/locales.js')
  const stylesPath = join(pluginDir, 'src/client/styles.js')
  return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { AgentPanel } from ${JSON.stringify(sectionPath)}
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

const style = document.createElement('style')
style.setAttribute('data-harness', 'hub-css')
style.textContent = HUB_CSS
document.head.appendChild(style)

function t(key, params) {
  let text = zh[key] ?? key
  if (params && typeof params === 'object') {
    text = text.replace(/\\{(\\w+)\\}/g, (m, name) => (params[name] === undefined ? m : String(params[name])))
  }
  return text
}

const SAMPLE_AGENTS = [
  { id: 'claude', name: 'Claude', installed: true, version: '2.1.223', auth: { state: 'signed-in' }, models: ['claude-3-7-sonnet'], subscription: { supported: true, connected: false, cliImport: { importable: true } } },
  { id: 'codex', name: 'Codex', installed: true, version: '0.167.0', auth: { state: 'signed-in' }, models: ['gpt-6-sol'], subscription: { supported: true, connected: true, liveModels: ['gpt-6-sol'] } },
  { id: 'kimi', name: 'Kimi', installed: false, version: '', auth: { state: 'signed-out' }, models: [], subscription: { supported: true, connected: false, cliImport: { importable: false } } },
  { id: 'qwen', name: 'Qwen', installed: false, version: '', auth: { state: 'unknown' }, models: [], subscription: { supported: false, usesLocalCli: true } },
  ...${JSON.stringify(KNOWN_AGENTS.filter(({ id }) => !['claude', 'codex', 'kimi', 'qwen'].includes(id))
    .map(({ id, name }) => ({ id, name, installed: false, version: '', auth: { state: 'unknown' }, models: [], subscription: { supported: false, usesLocalCli: true } })))},
]

const pendingQueue = []
let nextErrorMode = false
const baseFetch = window.fetch.bind(window)
window.fetch = async (url, init) => {
  const path = typeof url === 'string' ? url : String(url)
  if (path.startsWith('/omnimux/agents/updates')) {
    return new Response(JSON.stringify({ checkedAt: 1, updates: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  if (path.startsWith('/omnimux/agents')) {
    if (nextErrorMode) {
      nextErrorMode = false
      return new Response(JSON.stringify({ error: 'scan failed cleanly' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })
    }
    return await new Promise((resolve) => {
      pendingQueue.push(() => {
        resolve(new Response(JSON.stringify({ agents: SAMPLE_AGENTS }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }))
      })
    })
  }
  return baseFetch(url, init)
}

window.__agentScanControl = {
  resolveAll: () => {
    while (pendingQueue.length > 0) {
      const fn = pendingQueue.shift()
      fn()
    }
  },
  pendingCount: () => pendingQueue.length,
  setNextError: (flag) => { nextErrorMode = Boolean(flag) },
}

const noop = () => {}
const emptyScope = {
  getSnapshot: () => ({ status: 'ready', value: {}, writable: true }),
  subscribe: () => () => {},
  set: async () => {},
}

function StageHarness() {
  return (
    <div>
      <div id="stage-dark-desktop" className="agent-e2e-stage" data-theme="dark" style={{ width: '640px' }}>
        <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} showEmptyState={true} />
      </div>
      <div id="stage-light-narrow" className="agent-e2e-stage" data-theme="light" style={{ width: '390px' }}>
        <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} showEmptyState={true} />
      </div>
      <div id="stage-error-recovery" className="agent-e2e-stage" data-theme="dark" style={{ width: '640px' }} />
    </div>
  )
}

window.__mountErrorStage = () => {
  nextErrorMode = true
  createRoot(document.getElementById('stage-error-recovery')).render(
    <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} showEmptyState={true} />,
  )
}

createRoot(document.getElementById('root')).render(<StageHarness />)
`
}

function measureProbe() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const readStage = (selector) => {
    const root = document.querySelector(selector)
    const shell = root.querySelector('.omx-agent-shell')
    const skeletons = [...root.querySelectorAll('.omx-agent-skeleton-card')]
    const cards = [...root.querySelectorAll('.omx-agent-card')]
    const scanBtn = root.querySelector('.omx-agent-head-actions button')
    const errorEl = root.querySelector('[data-agent-scan-state="error"][role="alert"]')
    const emptyEl = root.querySelector('[data-agent-scan-state="empty"]')
    const firstIcon = skeletons[0]?.querySelector('.omx-agent-skeleton-icon') || null
    return {
      shellHeight: Math.round(shell.getBoundingClientRect().height),
      overflowPx: Math.round(root.scrollWidth - root.clientWidth),
      skeletonCount: skeletons.length,
      minSkeletonHeight: skeletons.length ? Math.round(Math.min(...skeletons.map((el) => el.getBoundingClientRect().height))) : 0,
      distinctSkeletonCols: new Set(skeletons.map((el) => Math.round(el.getBoundingClientRect().left))).size,
      cardCount: cards.length,
      shimmerAnim: firstIcon ? getComputedStyle(firstIcon, '::after').animationName : '',
      scanBtnText: scanBtn?.textContent?.trim() || '',
      scanBtnDisabled: Boolean(scanBtn?.disabled),
      hasEmpty: Boolean(emptyEl) || root.textContent.includes('未发现已安装的助手程序'),
      hasError: Boolean(errorEl),
      loadingAttr: root.querySelector('[data-agent-scan-state]')?.getAttribute('data-agent-scan-state') || '',
    }
  }

  const flow = (async () => {
    for (let i = 0; i < 40; i += 1) {
      if (window.__agentScanControl && window.__agentScanControl.pendingCount() >= 2) break
      await sleep(10)
    }
    await sleep(30)
    const pendingDarkDesktop = readStage('#stage-dark-desktop')
    const pendingLightNarrow = readStage('#stage-light-narrow')

    window.__agentScanControl.resolveAll()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelectorAll('#stage-dark-desktop .omx-agent-card').length === 4) break
      await sleep(10)
    }
    await sleep(220)
    const loadedDarkDesktop = readStage('#stage-dark-desktop')
    const loadedLightNarrow = readStage('#stage-light-narrow')

    // Trigger manual rescan on loaded stage and inspect rescanning state in Chromium.
    const rescanBtn = document.querySelector('#stage-dark-desktop .omx-agent-head-actions button')
    rescanBtn?.click()
    for (let i = 0; i < 40; i += 1) {
      if (window.__agentScanControl.pendingCount() >= 1) break
      await sleep(10)
    }
    await sleep(200)
    const rescanningDarkDesktop = readStage('#stage-dark-desktop')
    const rescanGrid = document.querySelector('#stage-dark-desktop .omx-agent-grid')
    rescanningDarkDesktop.hasScanningClass = Boolean(rescanGrid?.classList.contains('is-scanning'))
    rescanningDarkDesktop.transitionProp = rescanGrid ? getComputedStyle(rescanGrid).transitionProperty : ''

    window.__agentScanControl.resolveAll()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelector('#stage-dark-desktop [data-agent-scan-state="ready"]')) break
      await sleep(10)
    }
    await sleep(30)
    const afterRescanDarkDesktop = readStage('#stage-dark-desktop')
    const afterGrid = document.querySelector('#stage-dark-desktop .omx-agent-grid')
    afterRescanDarkDesktop.hasScanningClass = Boolean(afterGrid?.classList.contains('is-scanning'))
    afterRescanDarkDesktop.gridOpacity = afterGrid ? parseFloat(getComputedStyle(afterGrid).opacity) : 0

    // Verify prefers-reduced-motion: reduce rules and .is-scanning opacity rule exist intact in parsed stylesheet.
    const hubSheet = document.querySelector('[data-harness="hub-css"]')?.sheet
    const reducedSelectors = []
    let scanningRuleOpacity = ''
    if (hubSheet) {
      for (const rule of hubSheet.cssRules) {
        if (rule.type === CSSRule.STYLE_RULE && rule.selectorText === '.omx-agent-grid.is-scanning') {
          scanningRuleOpacity = rule.style.opacity
        }
        if (rule.type === CSSRule.MEDIA_RULE && String(rule.conditionText || rule.media?.mediaText || '').includes('prefers-reduced-motion')) {
          for (const sub of rule.cssRules) {
            reducedSelectors.push(sub.selectorText)
          }
        }
      }
    }

    window.__mountErrorStage()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelector('#stage-error-recovery [data-agent-scan-state="error"]')) break
      await sleep(10)
    }
    await sleep(20)
    const errorStageBeforeRetry = readStage('#stage-error-recovery')
    const retryBtn = document.querySelector('#stage-error-recovery [data-agent-scan-state="error"] button')
    retryBtn?.click()
    for (let i = 0; i < 40; i += 1) {
      if (window.__agentScanControl.pendingCount() >= 1) break
      await sleep(10)
    }
    window.__agentScanControl.resolveAll()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelectorAll('#stage-error-recovery .omx-agent-card').length === 4) break
      await sleep(10)
    }
    await sleep(20)
    const errorStageAfterRetry = readStage('#stage-error-recovery')

    const payload = {
      done: true,
      pendingDarkDesktop,
      pendingLightNarrow,
      loadedDarkDesktop,
      loadedLightNarrow,
      rescanningDarkDesktop,
      afterRescanDarkDesktop,
      reducedSelectors: reducedSelectors.join(' | '),
      scanningRuleOpacity,
      errorStageBeforeRetry,
      errorStageAfterRetry,
      consoleErrors: window.__consoleErrors || [],
    }
    document.title = 'RESULT:' + JSON.stringify(payload)
  })().catch((err) => {
    document.title = 'RESULT:' + JSON.stringify({ done: false, error: err && err.message ? err.message : String(err) })
  })
  void flow
  return { done: false, status: 'running' }
}

describe('AgentPanel loading skeleton and scan transition Chrome E2E', () => {
  it('reserves 4 skeleton cards during initial scan without empty flash, matches dark/light geometry, and recovers from errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omnimux-agent-scan-e2e-'))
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
      const bundleCssUrl = pathToFileURL(join(dir, 'entry.css')).href
      const html = `<link rel="stylesheet" href="${bundleCssUrl}"><div id="root"></div><script src="${bundleJsUrl}"></script>`

      const result = runStyleDomProbe({
        name: 'agent-scan-loading-e2e',
        styles: THEME_TOKENS_CSS,
        html,
        measure: measureProbe,
        viewportHeight: 1100,
        waitForCompletion: true,
      })

      assert.equal(result.done, true, `probe failed: ${JSON.stringify(result)}`)
      assert.deepEqual(result.consoleErrors, [], `unexpected browser console errors: ${JSON.stringify(result.consoleErrors)}`)

      for (const [label, pending, loaded] of [
        ['darkDesktop', result.pendingDarkDesktop, result.loadedDarkDesktop],
        ['lightNarrow', result.pendingLightNarrow, result.loadedLightNarrow],
      ]) {
        assert.equal(pending.loadingAttr, 'loading', `${label}: must enter loading state while fetch pending`)
        assert.equal(pending.skeletonCount, KNOWN_AGENTS.length, `${label}: reserves one skeleton per brand`)
        assert.equal(pending.cardCount, 0, `${label}: no real cards rendered while pending`)
        assert.ok(pending.minSkeletonHeight >= 78, `${label}: skeleton card height ${pending.minSkeletonHeight} < 78px`)
        assert.equal(pending.shimmerAnim, 'omx-agent-shimmer', `${label}: shimmer animation active`)
        assert.equal(pending.hasEmpty, false, `${label}: must not flash empty text during pending scan`)
        assert.equal(pending.scanBtnDisabled, true, `${label}: scan button disabled while scanning`)
        assert.equal(pending.scanBtnText, '扫描中…', `${label}: scan button reads 扫描中… while pending`)
        assert.ok(pending.overflowPx <= 1, `${label}: pending horizontal overflow ${pending.overflowPx}px`)

        assert.equal(loaded.loadingAttr, 'ready', `${label}: transitions to ready state after fetch resolves`)
        assert.equal(loaded.skeletonCount, 0, `${label}: removes all skeleton cards once loaded`)
        assert.equal(loaded.cardCount, KNOWN_AGENTS.length, `${label}: renders all loaded agent cards`)
        assert.equal(loaded.scanBtnDisabled, false, `${label}: re-enables scan button after completion`)
        assert.equal(loaded.scanBtnText, '重新扫描', `${label}: restores scan button text`)
        assert.ok(loaded.overflowPx <= 1, `${label}: loaded horizontal overflow ${loaded.overflowPx}px`)
      }

      assert.equal(result.pendingDarkDesktop.distinctSkeletonCols, 2, 'desktop renders 2-column skeleton grid')
      const desktopHeightDelta = Math.abs(result.loadedDarkDesktop.shellHeight - result.pendingDarkDesktop.shellHeight)
      assert.ok(
        desktopHeightDelta <= 12,
        `desktop loading (${result.pendingDarkDesktop.shellHeight}px) vs loaded (${result.loadedDarkDesktop.shellHeight}px) height jump ${desktopHeightDelta}px exceeds 12px`,
      )

      assert.equal(result.rescanningDarkDesktop.loadingAttr, 'rescanning')
      assert.equal(result.rescanningDarkDesktop.cardCount, KNOWN_AGENTS.length)
      assert.equal(result.rescanningDarkDesktop.skeletonCount, 0)
      assert.equal(result.rescanningDarkDesktop.scanBtnDisabled, true)
      assert.equal(result.rescanningDarkDesktop.scanBtnText, '扫描中…')
      assert.equal(result.rescanningDarkDesktop.hasScanningClass, true)
      assert.equal(result.rescanningDarkDesktop.transitionProp, 'opacity')
      assert.equal(result.scanningRuleOpacity, '0.62')
      assert.equal(result.afterRescanDarkDesktop.loadingAttr, 'ready')
      assert.equal(result.afterRescanDarkDesktop.hasScanningClass, false)
      assert.equal(result.afterRescanDarkDesktop.scanBtnDisabled, false)
      assert.equal(result.afterRescanDarkDesktop.gridOpacity, 1, `rescan=${JSON.stringify(result.rescanningDarkDesktop)} after=${JSON.stringify(result.afterRescanDarkDesktop)}`)

      for (const expected of ['.omx-agent-skeleton-icon', '.omx-agent-skeleton-bar', '.omx-agent-grid.is-loaded', '.omx-agent-grid.is-scanning']) {
        assert.ok(result.reducedSelectors.includes(expected), `prefers-reduced-motion stylesheet missing rule for ${expected}: ${result.reducedSelectors}`)
      }

      assert.equal(result.errorStageBeforeRetry.loadingAttr, 'error')
      assert.equal(result.errorStageBeforeRetry.skeletonCount, 0)
      assert.equal(result.errorStageBeforeRetry.hasError, true)
      assert.equal(result.errorStageBeforeRetry.hasEmpty, false)

      assert.equal(result.errorStageAfterRetry.loadingAttr, 'ready')
      assert.equal(result.errorStageAfterRetry.cardCount, KNOWN_AGENTS.length)
      assert.equal(result.errorStageAfterRetry.hasError, false)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
