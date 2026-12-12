import assert from 'node:assert/strict'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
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
.agent-footer-e2e-stage {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", Arial, sans-serif;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 20px;
}
.agent-footer-e2e-stage[data-theme="dark"] {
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
.agent-footer-e2e-stage[data-theme="light"] {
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
  {
    id: 'claude',
    name: 'Claude Code',
    installed: false,
    version: '',
    auth: { state: 'unknown', method: 'none' },
    models: [],
    subscription: {
      supported: true,
      connected: false,
      oauthMethods: ['browser', 'device_code'],
      cliImport: { supported: true, importable: false, source: 'none', reason: 'missing' },
      liveModels: [],
    },
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    installed: true,
    version: 'codex-cli 0.167.0',
    auth: { state: 'signed-in', method: 'command' },
    models: ['gpt-6.2-sol', 'gpt-6.1-sol'],
    modelsSource: 'live',
    subscription: {
      supported: true,
      connected: false,
      oauthMethods: ['browser', 'device_code'],
      cliImport: { supported: true, importable: true, source: 'file', reason: 'file' },
      liveModels: [],
    },
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    installed: false,
    version: '',
    auth: { state: 'signed-out' },
    models: [],
    subscription: {
      supported: true,
      connected: false,
      oauthMethods: ['browser'],
      cliImport: { supported: true, importable: false },
      liveModels: [],
    },
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    installed: false,
    version: '',
    auth: { state: 'unknown' },
    models: [],
    subscription: { supported: false },
  },
]

const baseFetch = window.fetch.bind(window)
window.fetch = async (url, init) => {
  const path = typeof url === 'string' ? url : String(url)
  if (path.startsWith('/omnimux/agents/updates')) {
    return new Response(JSON.stringify({
      checkedAt: 1,
      updates: { codex: { state: 'available', supported: true, latest: '0.173.0' } },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  if (path.startsWith('/omnimux/agents')) {
    return new Response(JSON.stringify({ agents: SAMPLE_AGENTS }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return baseFetch(url, init)
}

const noop = () => {}
const emptyScope = {
  getSnapshot: () => ({ status: 'ready', value: {}, writable: true }),
  subscribe: () => () => {},
  set: async () => {},
}

function StageHarness() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div id="stage-dark-desktop" className="agent-footer-e2e-stage" data-theme="dark" style={{ width: '1280px' }}>
        <div style={{ width: '640px' }}>
          <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} showEmptyState={true} onVerified={noop} />
        </div>
      </div>
      <div id="stage-light-desktop" className="agent-footer-e2e-stage" data-theme="light" style={{ width: '1280px' }}>
        <div style={{ width: '640px' }}>
          <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} showEmptyState={true} onVerified={noop} />
        </div>
      </div>
      <div id="stage-dark-narrow" className="agent-footer-e2e-stage" data-theme="dark" style={{ width: '375px' }}>
        <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} showEmptyState={true} onVerified={noop} />
      </div>
      <div id="stage-light-narrow" className="agent-footer-e2e-stage" data-theme="light" style={{ width: '375px' }}>
        <AgentPanel t={t} scope={emptyScope} value={{}} busy={false} setBusy={noop} error="" setError={noop} notice="" setNotice={noop} active={true} showEmptyState={true} onVerified={noop} />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<StageHarness />)
`
}

function measureProbe() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  const clickAgent = async (root, name) => {
    const card = [...root.querySelectorAll('.omx-agent-card')].find((el) => el.textContent.includes(name))
    card?.click()
    await sleep(30)
  }

  const measureStage = async (selector) => {
    const root = document.querySelector(selector)
    await clickAgent(root, 'Codex CLI')

    const shell = root.querySelector('.omx-agent-shell')
    const model = root.querySelector('#omx-agent-model-codex')
    const footer = root.querySelector('.omx-agent-footer')
    const primary = root.querySelector('.omx-agent-footer-primary')
    const secondaryWrap = root.querySelector('.omx-agent-footer-secondary')
    const secondaryBtns = secondaryWrap ? [...secondaryWrap.querySelectorAll('button')] : []
    const topDetailRow = root.querySelector('.omx-agent-detail-actions')

    const shellRect = shell.getBoundingClientRect()
    const modelRect = model ? model.getBoundingClientRect() : null
    const footerRect = footer ? footer.getBoundingClientRect() : null
    const primaryRect = primary ? primary.getBoundingClientRect() : null
    const secondaryRect = secondaryWrap ? secondaryWrap.getBoundingClientRect() : null

    const codexState = {
      hasTopDetailRow: Boolean(topDetailRow),
      hasModel: Boolean(model),
      hasFooter: Boolean(footer),
      footerKind: footer?.getAttribute('data-footer-kind') || '',
      footerHeight: footerRect ? Math.round(footerRect.height) : 0,
      primaryText: primary?.textContent?.trim() || '',
      secondaryTexts: secondaryBtns.map((btn) => btn.textContent?.trim() || ''),
      modelAboveFooter: Boolean(modelRect && footerRect && modelRect.bottom <= footerRect.top + 1),
      primaryRightAligned: Boolean(
        primaryRect && secondaryRect
          ? primaryRect.right >= secondaryRect.right - 1
          : true,
      ),
      primaryFitsShell: Boolean(primaryRect && shellRect && primaryRect.right <= shellRect.right + 1 && primaryRect.left >= shellRect.left - 1),
      footerFitsShell: Boolean(footerRect && shellRect && footerRect.right <= shellRect.right + 1),
      shellOverflowPx: Math.round(shell.scrollWidth - shell.clientWidth),
      rootOverflowPx: Math.round(root.scrollWidth - root.clientWidth),
    }

    await clickAgent(root, 'Claude Code')
    const claudeModelSection = root.querySelector('.omx-agent-model-section')
    const claudeFooter = root.querySelector('.omx-agent-footer')
    const claudePrimary = root.querySelector('.omx-agent-footer-primary')
    const claudeFooterRect = claudeFooter ? claudeFooter.getBoundingClientRect() : null

    const claudeState = {
      hasEmptyDetailSection: Boolean(claudeModelSection),
      hasFooter: Boolean(claudeFooter),
      footerKind: claudeFooter?.getAttribute('data-footer-kind') || '',
      footerHeight: claudeFooterRect ? Math.round(claudeFooterRect.height) : 0,
      primaryText: claudePrimary?.textContent?.trim() || '',
      shellOverflowPx: Math.round(shell.scrollWidth - shell.clientWidth),
    }

    return { codexState, claudeState }
  }

  const flow = (async () => {
    for (let i = 0; i < 40; i += 1) {
      const readyStages = document.querySelectorAll('[data-agent-scan-state="ready"]').length
      if (readyStages === 4) break
      await sleep(15)
    }
    await sleep(50)

    const results = {
      done: true,
      darkDesktop: await measureStage('#stage-dark-desktop'),
      lightDesktop: await measureStage('#stage-light-desktop'),
      darkNarrow: await measureStage('#stage-dark-narrow'),
      lightNarrow: await measureStage('#stage-light-narrow'),
      consoleErrors: window.__consoleErrors || [],
    }
    document.title = 'RESULT:' + JSON.stringify(results)
  })().catch((err) => {
    document.title = 'RESULT:' + JSON.stringify({ done: false, error: err && err.message ? err.message : String(err) })
  })
  void flow
  return { done: false, status: 'running' }
}

describe('AgentPanel onboarding footer CTA Chrome E2E', () => {
  it('places model selection above anchored footer primary CTA across dark/light themes and 1280px/375px viewports without overflow', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omnimux-agent-footer-e2e-'))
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
        name: 'agent-onboarding-footer-e2e',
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
        ['lightDesktop', result.lightDesktop],
        ['darkNarrow', result.darkNarrow],
        ['lightNarrow', result.lightNarrow],
      ]) {
        const { codexState, claudeState } = stage
        assert.equal(codexState.hasTopDetailRow, false, `${label}: old top .omx-agent-detail-actions row must not exist`)
        assert.equal(codexState.hasModel, true, `${label}: Codex model selector rendered`)
        assert.equal(codexState.hasFooter, true, `${label}: footer stays visible when Codex CLI selected`)
        assert.equal(codexState.footerKind, 'import')
        assert.equal(codexState.footerHeight > 0, true, `${label}: footer height > 0`)
        assert.equal(codexState.primaryText, '复用本机登录并继续')
        assert.deepEqual(codexState.secondaryTexts, ['使用浏览器独立登录', '设备码登录'])
        assert.equal(codexState.modelAboveFooter, true, `${label}: model selector sits strictly above footer`)
        assert.equal(codexState.primaryRightAligned, true, `${label}: primary CTA stays right-aligned`)
        assert.equal(codexState.primaryFitsShell, true, `${label}: primary CTA stays inside card bounds`)
        assert.equal(codexState.footerFitsShell, true, `${label}: footer fits inside card bounds`)
        assert.equal(codexState.shellOverflowPx <= 1, true, `${label}: shell horizontal overflow=${codexState.shellOverflowPx}`)
        assert.equal(codexState.rootOverflowPx <= 1, true, `${label}: root horizontal overflow=${codexState.rootOverflowPx}`)

        assert.equal(claudeState.hasEmptyDetailSection, false, `${label}: Claude uninstalled OAuth state omits empty detail section`)
        assert.equal(claudeState.hasFooter, true, `${label}: Claude footer stays visible`)
        assert.equal(claudeState.footerKind, 'oauth')
        assert.equal(claudeState.footerHeight > 0, true, `${label}: Claude footer height > 0`)
        assert.equal(claudeState.primaryText, '浏览器登录并继续')
        assert.equal(claudeState.shellOverflowPx <= 1, true, `${label}: Claude shell overflow=${claudeState.shellOverflowPx}`)
      }
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
