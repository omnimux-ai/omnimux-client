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
:root,
.agent-codex-e2e-stage[data-theme="dark"] {
  --dsw-alias-bg-base: #141518;
  --dsw-alias-bg-layer-1: #1c1d21;
  --dsw-alias-bg-layer-2: #25272c;
  --dsw-alias-bg-layer-3: #32353c;
  --dsw-alias-bg-layer-4: #3d414a;
  --dsw-specific-menu: #25272c;
  --dsw-menu-surface-fill: #25272c;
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
body[data-menu-theme="light"],
.agent-codex-e2e-stage[data-theme="light"] {
  --dsw-alias-bg-base: #f5f6f8;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #edeff3;
  --dsw-alias-bg-layer-3: #dcdfe6;
  --dsw-alias-bg-layer-4: #cfd3dc;
  --dsw-specific-menu: #ffffff;
  --dsw-menu-surface-fill: #ffffff;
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
.agent-codex-e2e-stage {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 20px;
}
`

function harnessEntrySource() {
  const sectionPath = join(pluginDir, 'src/client/RuntimeModeSection.jsx')
  const localesPath = join(pluginDir, 'src/client/locales.js')
  const stylesPath = join(pluginDir, 'src/client/styles.js')
  return `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { __$dsh_client_module_manifest as primitivesManifest } from '@deepseek-ai/dsh-client-ui-primitives'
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

const primitivesStyle = document.createElement('style')
primitivesStyle.setAttribute('data-harness', 'ui-primitives-css')
primitivesStyle.textContent = Object.values(primitivesManifest?.meta?.()?.stylesheets || {})
  .map((entry) => (typeof entry?.text === 'function' ? entry.text({ asset: (path) => path }) : ''))
  .join('\\n')
document.head.appendChild(primitivesStyle)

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

const OTHER_AGENTS = ${JSON.stringify(KNOWN_AGENTS.filter(({ id }) => id !== 'codex').map(({ id, name }) => ({
  id,
  name,
  installed: id !== 'claude',
  version: id !== 'claude' ? '1.0.0' : '',
  auth: { state: 'signed-in', method: 'acp', loginSupported: id !== 'qwen' },
  cliModels: id !== 'claude' ? [id + '-model-1'] : [],
  cliModelsSource: id !== 'claude' ? 'live' : 'unavailable',
  models: id !== 'claude' ? [id + '-model-1'] : [],
  modelsSource: id !== 'claude' ? 'live' : 'unavailable',
  subscription: {
    supported: id === 'claude' || id === 'kimi',
    providerId: id,
    connected: false,
    isChatDefault: false,
    credentialStored: false,
    oauthMethods: ['browser'],
    cliImport: { supported: id === 'claude' || id === 'kimi', importable: false, source: 'none', reason: 'missing' },
    liveModels: [],
    activeOAuth: null,
  },
})))}

function codexRow(withCliModels) {
  const cliModels = withCliModels ? ['gpt-6.2-sol', 'gpt-6.2-astra'] : []
  return {
    id: 'codex',
    name: 'Codex CLI',
    installed: true,
    version: 'codex-cli 0.167.0',
    auth: { state: 'signed-in', method: 'command', loginSupported: true },
    cliModels,
    cliModelsSource: withCliModels ? 'live' : 'unavailable',
    models: ['gpt-6.1-sol'],
    modelsSource: 'live',
    subscription: {
      supported: true,
      providerId: 'openai-codex',
      connected: true,
      isChatDefault: false,
      credentialStored: true,
      oauthMethods: ['browser', 'device_code'],
      cliImport: { supported: true, importable: true, source: 'file', reason: 'file' },
      liveModels: ['gpt-6.1-sol'],
      activeOAuth: null,
    },
  }
}

const pendingQueue = []
const selectRequests = []
window.__selectRequests = selectRequests
const baseFetch = window.fetch.bind(window)
window.fetch = async (url, init = {}) => {
  const path = typeof url === 'string' ? url : String(url)
  if (path.startsWith('/omnimux/agents/updates')) {
    return Response.json({ checkedAt: 1, updates: {} })
  }
  if (path === '/omnimux/agents/select') {
    const payload = init.body ? JSON.parse(init.body) : {}
    selectRequests.push(payload)
    if (payload.checkOnly) {
      return Response.json({ ok: true, checkType: 'installed-program', saved: false, version: 'codex-cli 0.167.0' })
    }
    return Response.json({ ok: true, checkType: 'installed-program', saved: true, version: 'codex-cli 0.167.0' })
  }
  if (path.startsWith('/omnimux/agents')) {
    const refresh = path.includes('refresh=1')
    return await new Promise((resolve) => {
      pendingQueue.push(() => {
        resolve(Response.json({ agents: [codexRow(refresh), ...OTHER_AGENTS] }))
      })
    })
  }
  return baseFetch(url, init)
}

window.__agentCodexControl = {
  pendingCount: () => pendingQueue.length,
  resolveAll: () => {
    while (pendingQueue.length > 0) pendingQueue.shift()()
  },
}

const noop = () => {}
const emptyScope = {
  getSnapshot: () => ({ status: 'ready', value: { runtimeAgentId: 'codex', runtimeAgentModel: '' }, writable: true }),
  subscribe: () => () => {},
  set: async () => {},
  adoptRevision: async () => {},
}

function StageHarness() {
  const value = { runtimeAgentId: 'codex', runtimeAgentModel: '' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div id="stage-dark-desktop" className="agent-codex-e2e-stage" data-theme="dark" style={{ width: '640px' }}>
        <AgentPanel t={t} scope={emptyScope} value={value} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} />
      </div>
      <div id="stage-light-desktop" className="agent-codex-e2e-stage" data-theme="light" style={{ width: '640px' }}>
        <AgentPanel t={t} scope={emptyScope} value={value} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} />
      </div>
      <div id="stage-dark-narrow" className="agent-codex-e2e-stage" data-theme="dark" style={{ width: '375px' }}>
        <AgentPanel t={t} scope={emptyScope} value={value} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} />
      </div>
      <div id="stage-light-narrow" className="agent-codex-e2e-stage" data-theme="light" style={{ width: '375px' }}>
        <AgentPanel t={t} scope={emptyScope} value={value} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} />
      </div>
    </div>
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
    const headActions = root.querySelector('.omx-agent-head-actions')
    const statusPills = [...root.querySelectorAll('.omx-agent-status')]
    const cards = [...root.querySelectorAll('.omx-agent-card')]
    const hint = root.querySelector('.omx-agent-source-hint')
    const trigger = root.querySelector('#omx-agent-model-codex')
    const shellText = shell?.textContent || ''
    return {
      loadingAttr: root.querySelector('[data-agent-scan-state]')?.getAttribute('data-agent-scan-state') || '',
      headChildCount: headActions ? headActions.children.length : -1,
      statusPillCount: statusPills.length,
      hasCountWords: /已安装\s*\d+\s*\/\s*已知\s*\d+/.test(shellText) || shellText.includes('已知'),
      cardCount: cards.length,
      hintText: hint ? hint.textContent.trim() : null,
      triggerDisabled: trigger ? Boolean(trigger.disabled) : null,
      triggerText: trigger ? trigger.textContent.trim() : '',
      overflowPx: Math.round(root.scrollWidth - root.clientWidth),
    }
  }

  const alphaOf = (bg) => {
    if (!bg || bg === 'transparent') return 0
    const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/.exec(bg.trim())
    if (rgba) return Number(rgba[1])
    return bg.startsWith('rgb(') ? 1 : 0
  }

  const openAndSelectModel = async (selector, menuTheme, modelId) => {
    document.body.setAttribute('data-menu-theme', menuTheme)
    const root = document.querySelector(selector)
    const trigger = root.querySelector('#omx-agent-model-codex')
    trigger.scrollIntoView({ block: 'center' })
    await sleep(30)
    trigger.click()
    let popup = null
    for (let i = 0; i < 30; i += 1) {
      popup = document.querySelector('[data-menu-popup], [role="menu"]')
      if (popup) break
      await sleep(15)
    }
    await sleep(60)
    const items = popup ? [...popup.querySelectorAll('[role="menuitem"]')] : []
    const labels = items.map((el) => el.textContent.trim())
    const popupRect = popup ? popup.getBoundingClientRect() : null
    const surface = popup?.closest('[data-menu-material]') || document.querySelector('[data-menu-material]')
    const materialLayer = surface?.firstElementChild || null
    const backing = document.querySelector('[data-menu-backing]')
    const bgCandidates = [popup, surface, materialLayer, backing].filter(Boolean).map((el) => getComputedStyle(el).backgroundColor)
    const maxBgAlpha = bgCandidates.length ? Math.max(...bgCandidates.map(alphaOf)) : 0
    const targetItem = items.find((el) => el.textContent.trim() === modelId)
    targetItem?.click()
    await sleep(40)
    const afterSelectText = trigger.textContent.trim()

    const saveBtn = root.querySelector('.omx-agent-footer-primary')
    const prevCount = window.__selectRequests.length
    saveBtn?.click()
    for (let i = 0; i < 40; i += 1) {
      if (window.__selectRequests.length >= prevCount + 2) break
      await sleep(15)
    }
    await sleep(30)
    return {
      menuOpened: Boolean(popup),
      labels,
      bgAlpha: maxBgAlpha,
      inViewport: Boolean(popupRect && popupRect.width > 0 && popupRect.height > 0 && popupRect.left >= 0 && popupRect.top >= 0),
      afterSelectText,
      submittedPayloads: window.__selectRequests.slice(prevCount),
    }
  }

  const flow = (async () => {
    for (let i = 0; i < 40; i += 1) {
      if (window.__agentCodexControl?.pendingCount() >= 4) break
      await sleep(15)
    }
    await sleep(30)

    const stages = ['#stage-dark-desktop', '#stage-light-desktop', '#stage-dark-narrow', '#stage-light-narrow']
    const pending = Object.fromEntries(stages.map((sel) => [sel, readStage(sel)]))

    window.__agentCodexControl.resolveAll()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelectorAll('[data-agent-scan-state="ready"]').length === 4) break
      await sleep(15)
    }
    await sleep(40)

    for (const sel of stages) {
      const card = [...document.querySelectorAll(`${sel} .omx-agent-card`)].find((el) => el.textContent.includes('Codex CLI'))
      card?.click()
    }
    await sleep(40)
    const beforeRescan = Object.fromEntries(stages.map((sel) => [sel, readStage(sel)]))

    for (const sel of stages) {
      document.querySelector(`${sel} .omx-agent-head-actions button`)?.click()
    }
    for (let i = 0; i < 40; i += 1) {
      if (window.__agentCodexControl?.pendingCount() >= 4) break
      await sleep(15)
    }
    await sleep(30)
    const rescanning = Object.fromEntries(stages.map((sel) => [sel, readStage(sel)]))

    window.__agentCodexControl.resolveAll()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelectorAll('[data-agent-scan-state="ready"]').length === 4) break
      await sleep(15)
    }
    await sleep(50)
    const afterRescan = Object.fromEntries(stages.map((sel) => [sel, readStage(sel)]))

    const darkDesktopDropdown = await openAndSelectModel('#stage-dark-desktop', 'dark', 'gpt-6.2-sol')
    const lightNarrowDropdown = await openAndSelectModel('#stage-light-narrow', 'light', 'gpt-6.2-astra')

    document.title = 'RESULT:' + JSON.stringify({
      done: true,
      pending,
      beforeRescan,
      rescanning,
      afterRescan,
      darkDesktopDropdown,
      lightNarrowDropdown,
      consoleErrors: window.__consoleErrors || [],
    })
  })().catch((err) => {
    document.title = 'RESULT:' + JSON.stringify({
      done: false,
      error: err?.stack || String(err),
      consoleErrors: window.__consoleErrors || [],
    })
  })
  void flow
  return { done: false, status: 'running' }
}

describe('AgentPanel Codex model discovery recovery and status pill removal Chrome E2E', () => {
  it('removes the install-count pill across all viewports/themes and enables Codex model selection after rescan', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omnimux-agent-codex-e2e-'))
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
        name: 'agent-codex-models-status-e2e',
        styles: THEME_TOKENS_CSS,
        html,
        measure: measureProbe,
        viewportHeight: 1600,
        waitForCompletion: true,
      })

      assert.equal(result.done, true, `probe failed: ${JSON.stringify(result)}`)
      assert.deepEqual(result.consoleErrors, [], `unexpected browser console errors: ${JSON.stringify(result.consoleErrors)}`)

      const stages = ['#stage-dark-desktop', '#stage-light-desktop', '#stage-dark-narrow', '#stage-light-narrow']
      for (const sel of stages) {
        for (const [phase, snap] of [
          ['pending', result.pending[sel]],
          ['beforeRescan', result.beforeRescan[sel]],
          ['rescanning', result.rescanning[sel]],
          ['afterRescan', result.afterRescan[sel]],
        ]) {
          assert.equal(snap.statusPillCount, 0, `${sel} ${phase}: .omx-agent-status pill must be absent`)
          assert.equal(snap.headChildCount, 1, `${sel} ${phase}: header actions must contain only the scan button`)
          assert.equal(snap.hasCountWords, false, `${sel} ${phase}: must not render 已安装/已知 count text`)
          assert.equal(snap.overflowPx <= 1, true, `${sel} ${phase}: overflow ${snap.overflowPx}px`)
        }

        assert.equal(result.beforeRescan[sel].cardCount, KNOWN_AGENTS.length, `${sel}: renders all known CLIs`)
        assert.equal(result.beforeRescan[sel].hintText, '未取得模型，请重新扫描', `${sel}: shows unavailable hint before rescan`)
        assert.equal(result.beforeRescan[sel].triggerDisabled, true, `${sel}: disables dropdown when cliModels is empty`)

        assert.equal(result.afterRescan[sel].hintText, null, `${sel}: hides unavailable hint after rescan returns models`)
        assert.equal(result.afterRescan[sel].triggerDisabled, false, `${sel}: enables dropdown once live cliModels arrive`)
      }

      assert.equal(result.darkDesktopDropdown.menuOpened, true)
      assert.deepEqual(result.darkDesktopDropdown.labels, ['CLI 默认设置', 'gpt-6.2-sol', 'gpt-6.2-astra'])
      assert.equal(result.darkDesktopDropdown.bgAlpha > 0, true, 'dark dropdown menu must have opaque background')
      assert.equal(result.darkDesktopDropdown.inViewport, true)
      assert.equal(result.darkDesktopDropdown.afterSelectText, 'gpt-6.2-sol')
      assert.deepEqual(result.darkDesktopDropdown.submittedPayloads, [
        { id: 'codex', checkOnly: true },
        { id: 'codex', requireComposer: false, model: 'gpt-6.2-sol' },
      ])

      assert.equal(result.lightNarrowDropdown.menuOpened, true)
      assert.deepEqual(result.lightNarrowDropdown.labels, ['CLI 默认设置', 'gpt-6.2-sol', 'gpt-6.2-astra'])
      assert.equal(result.lightNarrowDropdown.bgAlpha > 0, true, 'light dropdown menu must have opaque background')
      assert.equal(result.lightNarrowDropdown.inViewport, true)
      assert.equal(result.lightNarrowDropdown.afterSelectText, 'gpt-6.2-astra')
      assert.deepEqual(result.lightNarrowDropdown.submittedPayloads, [
        { id: 'codex', checkOnly: true },
        { id: 'codex', requireComposer: false, model: 'gpt-6.2-astra' },
      ])
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
