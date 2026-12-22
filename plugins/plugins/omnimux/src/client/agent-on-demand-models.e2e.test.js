import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { KNOWN_AGENTS } from '../agents/cli-registry.js'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../../..')
const pluginDir = join(here, '../..')

const THEME_TOKENS_CSS = `
:root,
.agent-od-stage[data-theme="dark"] {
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
.agent-od-stage[data-theme="light"] {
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
.agent-od-stage {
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

const FAST_AGENTS = ${JSON.stringify(KNOWN_AGENTS.map(({ id, name }) => {
  if (id === 'codex') {
    return {
      id,
      name,
      installed: true,
      version: 'codex-cli 0.167.0',
      auth: { state: 'signed-in', method: 'command', loginSupported: true },
      cliModels: [],
      cliModelsSource: 'pending',
      models: [],
      modelsSource: 'pending',
      subscription: {
        supported: true,
        providerId: 'openai-codex',
        connected: false,
        isChatDefault: false,
        credentialStored: false,
        oauthMethods: ['browser', 'device_code'],
        cliImport: { supported: true, importable: true, source: 'file', reason: 'file' },
        liveModels: [],
        activeOAuth: null,
      },
    }
  }
  return {
    id,
    name,
    installed: false,
    version: '',
    auth: { state: 'unknown', method: 'none', loginSupported: id !== 'qwen' },
    models: [],
    modelsSource: 'unavailable',
    subscription: {
      supported: id === 'claude' || id === 'kimi',
      providerId: '',
      connected: false,
      isChatDefault: false,
      credentialStored: false,
      oauthMethods: ['browser'],
      cliImport: { supported: id === 'claude' || id === 'kimi', importable: false, source: 'none', reason: 'missing' },
      liveModels: [],
      activeOAuth: null,
    },
  }
}))}

const RESOLVED_CODEX = {
  ...FAST_AGENTS.find((row) => row.id === 'codex'),
  cliModels: ['gpt-6.3-astra', 'gpt-6.2-sol'],
  cliModelsSource: 'live',
  models: ['gpt-6.3-astra', 'gpt-6.2-sol'],
  modelsSource: 'live',
}

const requests = []
const pendingModelCalls = []
let failNextModelProbe = false
window.__odControl = {
  requests,
  pendingModelCount: () => pendingModelCalls.length,
  resolveModels: () => {
    while (pendingModelCalls.length > 0) pendingModelCalls.shift()()
  },
  setFailNextModelProbe: (flag) => { failNextModelProbe = Boolean(flag) },
}

const baseFetch = window.fetch.bind(window)
window.fetch = async (url, init) => {
  const path = typeof url === 'string' ? url : String(url)
  requests.push(path)
  if (path.startsWith('/omnimux/agents/updates')) {
    return Response.json({ checkedAt: 1, updates: {} })
  }
  if (path.startsWith('/omnimux/agents/models')) {
    if (failNextModelProbe) {
      failNextModelProbe = false
      return new Response(JSON.stringify({ error: 'probe failed' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      })
    }
    return await new Promise((resolve) => {
      pendingModelCalls.push(() => resolve(Response.json({ ok: true, agent: RESOLVED_CODEX })))
    })
  }
  if (path.startsWith('/omnimux/agents')) {
    return Response.json({ agents: FAST_AGENTS })
  }
  return baseFetch(url, init)
}

const noop = () => {}
const emptyScope = {
  getSnapshot: () => ({ status: 'ready', value: {}, writable: true }),
  subscribe: () => () => {},
  set: async () => {},
}

function Harness() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div id="stage-dark-desktop" className="agent-od-stage" data-theme="dark" style={{ width: '640px' }}>
        <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} onVerified={noop} active={true} />
      </div>
      <div id="stage-light-narrow" className="agent-od-stage" data-theme="light" style={{ width: '390px' }}>
        <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} onVerified={noop} active={true} />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<Harness />)
`
}

function measureProbe() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const snap = (selector) => {
    const root = document.querySelector(selector)
    const cards = [...root.querySelectorAll('.omx-agent-card')]
    const sourceEl = root.querySelector('.omx-agent-source')
    const hintEl = root.querySelector('.omx-agent-source-hint')
    const trigger = root.querySelector('#omx-agent-model-codex')
    const primary = root.querySelector('.omx-agent-footer-primary')
    return {
      cardCount: cards.length,
      sourceState: sourceEl?.getAttribute('data-source') || '',
      sourceText: sourceEl?.textContent?.trim() || '',
      hintText: hintEl?.textContent?.trim() || '',
      triggerDisabled: trigger ? Boolean(trigger.disabled) : null,
      triggerText: trigger?.textContent?.trim() || '',
      primaryDisabled: primary ? Boolean(primary.disabled) : null,
      primaryText: primary?.textContent?.trim() || '',
      overflowPx: Math.round(root.scrollWidth - root.clientWidth),
    }
  }

  const flow = (async () => {
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelectorAll('#stage-dark-desktop .omx-agent-card').length === 7) break
      await sleep(15)
    }
    await sleep(30)
    const initialUrls = [...window.__odControl.requests]
    const initialDark = snap('#stage-dark-desktop')
    const initialLight = snap('#stage-light-narrow')

    // Click Codex CLI on both viewports -> should fetch ONLY /omnimux/agents/models?id=codex
    for (const sel of ['#stage-dark-desktop', '#stage-light-narrow']) {
      const card = [...document.querySelectorAll(`${sel} .omx-agent-card`)].find((el) => el.textContent.includes('Codex'))
      card?.click()
    }
    for (let i = 0; i < 40; i += 1) {
      if (window.__odControl.pendingModelCount() >= 2) break
      await sleep(15)
    }
    await sleep(30)
    const loadingDark = snap('#stage-dark-desktop')
    const loadingLight = snap('#stage-light-narrow')

    window.__odControl.resolveModels()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelector('#stage-dark-desktop .omx-agent-source[data-source="live"]')) break
      await sleep(15)
    }
    await sleep(40)
    const readyDark = snap('#stage-dark-desktop')
    const readyLight = snap('#stage-light-narrow')

    // Now test error recovery on narrow light stage when rescan triggers a failing model probe.
    window.__odControl.setFailNextModelProbe(true)
    document.querySelector('#stage-light-narrow .omx-agent-head-actions button')?.click()
    for (let i = 0; i < 40; i += 1) {
      if (document.querySelector('#stage-light-narrow .omx-agent-source-hint')) break
      await sleep(15)
    }
    await sleep(30)
    const errorLight = snap('#stage-light-narrow')

    document.title = 'RESULT:' + JSON.stringify({
      done: true,
      initialUrls,
      allUrls: [...window.__odControl.requests],
      initialDark,
      initialLight,
      loadingDark,
      loadingLight,
      readyDark,
      readyLight,
      errorLight,
      consoleErrors: window.__consoleErrors || [],
    })
  })().catch((err) => {
    document.title = 'RESULT:' + JSON.stringify({ done: false, error: err?.stack || String(err), consoleErrors: window.__consoleErrors || [] })
  })
  void flow
  return { done: false, status: 'running' }
}

describe('AgentPanel fast scan and on-demand model loading Chrome E2E', () => {
  it('renders cached cards immediately, probes selected agent models on demand, and recovers from probe failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omnimux-agent-od-e2e-'))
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
      const html = `<link rel="stylesheet" href="${pathToFileURL(join(dir, 'entry.css')).href}"><div id="root"></div><script src="${pathToFileURL(join(dir, 'entry.js')).href}"></script>`
      const result = runStyleDomProbe({
        name: 'agent-on-demand-models-e2e',
        styles: THEME_TOKENS_CSS,
        html,
        measure: measureProbe,
        viewportHeight: 1400,
        waitForCompletion: true,
      })

      assert.equal(result.done, true, `probe failed: ${JSON.stringify(result)}`)
      assert.deepEqual(result.consoleErrors, [], `unexpected console errors: ${JSON.stringify(result.consoleErrors)}`)
      assert.equal(result.initialUrls.every((url) => url === '/omnimux/agents?models=cached' || url.startsWith('/omnimux/agents/updates')), true, JSON.stringify(result.initialUrls))
      assert.equal(result.initialUrls.some((url) => url.startsWith('/omnimux/agents/models')), false, 'must not probe codex models before selecting the card')

      for (const [label, snap] of [['darkDesktop', result.initialDark], ['lightNarrow', result.initialLight]]) {
        assert.equal(snap.cardCount, KNOWN_AGENTS.length, label)
        assert.equal(snap.overflowPx <= 1, true, `${label} overflow ${snap.overflowPx}px`)
      }

      for (const [label, snap] of [['darkDesktop', result.loadingDark], ['lightNarrow', result.loadingLight]]) {
        assert.equal(snap.sourceState, 'loading', label)
        assert.equal(snap.sourceText, '正在读取模型…', label)
        assert.equal(snap.hintText, '', `${label}: must not flash unavailable hint while loading`)
        assert.equal(snap.triggerDisabled, true, label)
        assert.equal(snap.primaryText, '复用本机登录并继续', label)
        assert.equal(snap.primaryDisabled, false, `${label}: primary import CTA must stay enabled while models load`)
        assert.equal(snap.overflowPx <= 1, true, `${label} overflow ${snap.overflowPx}px`)
      }

      assert.equal(result.allUrls.some((url) => url === '/omnimux/agents/models?id=codex'), true)

      for (const [label, snap] of [['darkDesktop', result.readyDark], ['lightNarrow', result.readyLight]]) {
        assert.equal(snap.sourceState, 'live', label)
        assert.equal(snap.sourceText, '来自 CLI', label)
        assert.equal(snap.hintText, '', label)
        assert.equal(snap.triggerDisabled, false, label)
        assert.equal(snap.overflowPx <= 1, true, `${label} overflow ${snap.overflowPx}px`)
      }

      assert.equal(result.allUrls.filter((url) => url === '/omnimux/agents/models?id=codex').length, 2, `unexpected duplicate non-refresh probe: ${JSON.stringify(result.allUrls)}`)
      assert.equal(result.allUrls.filter((url) => url === '/omnimux/agents/models?id=codex&refresh=1').length, 1, `unexpected duplicate refresh probe: ${JSON.stringify(result.allUrls)}`)
      assert.equal(result.errorLight.sourceState, '')
      assert.equal(result.errorLight.hintText, '未取得模型，请重新扫描')
      assert.equal(result.errorLight.triggerDisabled, true)
      assert.equal(result.errorLight.primaryDisabled, false)
      assert.equal(result.errorLight.overflowPx <= 1, true)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
