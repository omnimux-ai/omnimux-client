import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { en, zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ children }) => children,
  Input: (props) => h('input', props),
  Modal: ({ open, title, description, children, footer }) => (open
    ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer)
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => h(
    'div',
    null,
    anchor,
    children,
    open ? h('div', { role: 'menu' }, items.map((item) => h('button', {
      key: item.id,
      type: 'button',
      role: 'menuitem',
      onClick: () => onSelect?.(item.id),
    }, item.label))) : null,
  ),
}
const primitives = new Proxy(basePrimitives, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

function loadSocialStage() {
  const entry = resolve(here, './SocialStage.jsx')
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: 'jsx' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    loader: { '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(
    mod,
    mod.exports,
    (id) => (id === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : require(id)),
  )
  return mod.exports.SocialStage
}

const SocialStage = loadSocialStage()
function translator(locale) {
  const strings = new Map(Object.entries(locale).filter(([, value]) => typeof value === 'string'))
  return (key) => strings.get(key) ?? key
}
const tZh = translator(zh)
const tEn = translator(en)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

describe('SocialStage runtime auto-start, one-click bootstrap progress & RuntimeEnvTab toggles', () => {
  it('auto-starts stopped sidecar once when opening SocialStage with discovered runtime and hides setup banner cleanly', async () => {
    const prevFetch = globalThis.fetch
    let runtimeCalls = []
    let sidecarRunning = false

    globalThis.fetch = async (rawUrl, init) => {
      const url = String(rawUrl)
      if (url.endsWith('/runtime') && init?.method === 'POST') {
        const body = JSON.parse(init.body || '{}')
        runtimeCalls.push(body)
        if (body.action === 'ensure_ready') sidecarRunning = true
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, ready: true }) }
      }
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            config: { autoStartSidecar: false },
            agent: { installed: true, source: 'standalone', path: '/mock/PiBrowse/fury-agent' },
            core: { installed: true, source: 'legacy-pibrowse', path: '/mock/core/PiBrowse' },
            widevine: { available: false },
            sidecar: { running: sidecarRunning, state: sidecarRunning ? 'running' : 'stopped', userStopped: false },
            mcp: { registered: sidecarRunning, liveToolsCount: sidecarRunning ? 19 : 0, expectedToolsCount: 19 },
            installer: { agent: { status: 'idle' }, core: { status: 'idle' } },
            bootstrap: { status: sidecarRunning ? 'ready' : 'idle' },
            paths: { socketPath: '/mock/soc.sock', dataDir: '/mock/data' },
            team: { signedIn: false },
            accountStats: { accountsTotal: 0, loggedInAccounts: 0, agentUsableAccounts: 0, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], groups: [] }) }
      if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      if (url.includes('/risk/overview')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profiles: [], proxies: [], blocklists: [], extensions: [] }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      assert.equal(runtimeCalls.length, 1)
      assert.deepEqual(runtimeCalls[0], { action: 'ensure_ready', autoInstall: false })
      const headerEl = host.querySelector('header')
      const headerDot = host.querySelector('header .omnimux-social-status-dot[data-tone="success"][data-icon-only="true"]')
      assert.ok(headerDot, 'header must render icon-only running status dot')
      assert.equal(headerDot.getAttribute('role'), 'status')
      assert.equal(headerDot.getAttribute('aria-label'), zh.statusRunning)
      assert.equal(headerDot.textContent.trim(), '')
      assert.equal(headerEl?.textContent.includes(zh.statusRunning), false)
      assert.equal(host.textContent.includes(zh.setupReadyHint), false)
      assert.equal(host.textContent.includes(zh.setupOneClick), false)
      assert.equal(host.querySelectorAll('.omnimux-social-toast').length, 0)

      // Open EnvSettingsDrawer and verify source badges, autoStartSidecar switch & visible RuntimeEnvTab status text
      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()
      assert.equal(document.body.querySelector('[data-env-settings-drawer="true"]')?.textContent.includes(zh.statusRunning), true)
      assert.ok(document.body.textContent.includes(zh.sourceStandalone))
      assert.ok(document.body.textContent.includes(zh.sourceLegacy))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('respects userStopped without auto-restarting and renders one-click progress/cancel + autoStartSidecar toggle', async () => {
    const prevFetch = globalThis.fetch
    let runtimeCalls = []
    let pathCalls = []
    let autoStartCfg = false
    let userStopped = true
    let installedState = { agent: false, core: false, downloading: false }

    globalThis.fetch = async (rawUrl, init) => {
      const url = String(rawUrl)
      if (url.endsWith('/runtime/paths') && init?.method === 'POST') {
        const body = JSON.parse(init.body || '{}')
        pathCalls.push(body)
        if (typeof body.autoStartSidecar === 'boolean') autoStartCfg = body.autoStartSidecar
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, config: { autoStartSidecar: autoStartCfg } }) }
      }
      if (url.endsWith('/runtime') && init?.method === 'POST') {
        const body = JSON.parse(init.body || '{}')
        runtimeCalls.push(body)
        if (body.action === 'ensure_ready' && body.autoInstall) {
          installedState.downloading = true
        }
        if (body.action === 'cancel_install') {
          installedState.downloading = false
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            config: { autoStartSidecar: autoStartCfg },
            agent: installedState.agent ? { installed: true, source: 'managed', path: '/mock/fury-agent' } : { installed: false, source: 'none', path: null },
            core: installedState.core ? { installed: true, source: 'managed', path: '/mock/core' } : { installed: false, source: 'missing', path: null },
            widevine: { available: false },
            sidecar: { running: false, state: 'stopped', userStopped },
            mcp: { registered: false, liveToolsCount: 0, expectedToolsCount: 19 },
            installer: {
              agent: installedState.downloading ? { status: 'downloading', progress: { percent: 42 } } : { status: 'idle' },
              core: { status: 'idle' },
            },
            bootstrap: { status: installedState.downloading ? 'installing_agent' : 'needs_install' },
            paths: { socketPath: '/mock/soc.sock', dataDir: '/mock/data' },
            team: { signedIn: false },
            accountStats: { accountsTotal: 0, loggedInAccounts: 0, agentUsableAccounts: 0, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], groups: [] }) }
      if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      if (url.includes('/risk/overview')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      assert.equal(runtimeCalls.length, 0, 'must NOT auto-start when userStopped is true or agent missing')
      const oneClickBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.setupOneClick))
      assert.ok(oneClickBtn, 'missing-agent view must render One-Click Prepare button')

      await act(async () => { oneClickBtn.click() })
      await flushUi()
      assert.ok(runtimeCalls.some((c) => c.action === 'ensure_ready' && c.autoInstall === true && c.force === true))
      assert.ok(host.textContent.includes(`${zh.downloadingAgent} 42%`))

      const cancelBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.cancelDownload))
      assert.ok(cancelBtn)
      await act(async () => { cancelBtn.click() })
      await flushUi()
      assert.ok(runtimeCalls.some((c) => c.action === 'cancel_install'))

      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()
      const autoSwitch = document.body.querySelector('[role="switch"]')
      assert.ok(autoSwitch)
      await act(async () => { autoSwitch.click() })
      await flushUi()
      assert.ok(pathCalls.some((p) => p.autoStartSidecar === true && p.confirm === true))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('shows unavailable MCP as an error and restores the real empty count after refresh', async () => {
    const prevFetch = globalThis.fetch
    let mcpState = 'unavailable'
    globalThis.fetch = async (rawUrl) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(String(rawUrl).endsWith('/overview') && !String(rawUrl).endsWith('/risk/overview')
        ? {
            driver: 'pibrowse',
            agent: { installed: true, source: 'managed' },
            core: { installed: true, source: 'managed' },
            sidecar: { running: true, state: 'running' },
            mcp: { state: mcpState, registered: true, liveToolsCount: 0, expectedToolsCount: 19 },
          }
        : { ok: true }),
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const render = async (t, visible = true) => {
      await act(async () => { root.render(h(SocialStage, { t, visible })) })
      await flushUi()
    }
    const readMcp = (summary, locale) => {
      const label = [...summary.parentElement.querySelectorAll('.omnimux-social-kv-k')]
        .find((el) => el.textContent === locale.envMcpCard)
      return [summary.querySelector('.omnimux-social-muted-tag').textContent, label?.nextElementSibling?.textContent]
    }

    try {
      await render(tZh)
      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()
      const summary = [...document.body.querySelectorAll('details > summary')].find((el) => el.textContent.includes(zh.envAdvancedTitle))
      assert.ok(summary)
      await act(async () => { summary.click() })
      assert.ok(summary.parentElement.open)
      assert.deepEqual(readMcp(summary, zh), [`MCP ${zh.statusError}`, zh.statusError])

      await render(tEn)
      assert.deepEqual(readMcp(summary, en), [`MCP ${en.statusError}`, en.statusError])

      mcpState = 'registered'
      assert.equal(host.querySelector(`header button[aria-label="${en.refresh}"]`), null)
      assert.equal(host.querySelector(`header button[aria-label="${en.close}"]`), null)
      await render(tEn, false)
      await render(tEn, true)
      const reopenEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      if (reopenEnvBtn) {
        await act(async () => { reopenEnvBtn.click() })
        await flushUi()
      }
      const summary2 = [...document.body.querySelectorAll('details > summary')].find((el) => el.textContent.includes(en.envAdvancedTitle))
      assert.ok(summary2)
      if (!summary2.parentElement.open) await act(async () => { summary2.click() })
      assert.deepEqual(readMcp(summary2, en), ['MCP 0 / 19', '0 / 19'])
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('renders resident session controls in RuntimeEnvTab and triggers configurePaths & session release', async () => {
    const prevFetch = globalThis.fetch
    const pathCalls = []
    const releaseCalls = []
    let residentCount = 2

    globalThis.fetch = async (input, init = {}) => {
      const url = String(typeof input === 'string' ? input : input?.url || '')
      if (url.includes('/runtime/paths')) {
        pathCalls.push(JSON.parse(String(init.body || '{}')))
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.includes('/runtime/sessions/release')) {
        releaseCalls.push(JSON.parse(String(init.body || '{}')))
        residentCount = 0
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, releasedCount: 2, residentSessions: { count: 0, sessions: [] } }) }
      }
      if (url.includes('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { os: 'darwin', prebuiltSupported: true },
            agent: { installed: true, source: 'managed' },
            core: { installed: true, source: 'managed' },
            sidecar: { running: true, state: 'running', userStopped: false },
            config: { autoStartSidecar: true, residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 },
            residentSessions: { count: residentCount, sessions: [] },
            team: { signedIn: false },
            accountStats: { accountsTotal: 0, loggedInAccounts: 0, agentUsableAccounts: 0, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], groups: [] }) }
      if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      if (url.includes('/risk/overview')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()

      assert.ok(document.body.textContent.includes('常驻 2 / 4'))
      const releaseBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent.includes(zh.releaseSessions))
      assert.ok(releaseBtn && !releaseBtn.disabled)

      await act(async () => { releaseBtn.click() })
      await flushUi()
      assert.equal(releaseCalls.length, 1)
      assert.ok(document.body.textContent.includes('常驻 0 / 4'))

      const residentSwitch = document.body.querySelector(`[aria-label="${zh.residentSessionsLabel}"]`)
      assert.ok(residentSwitch)
      await act(async () => { residentSwitch.click() })
      await flushUi()
      assert.ok(pathCalls.some((p) => p.residentSessions === false && p.confirm === true))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
