import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { en, zh } from './locales.js'
import { STYLES as SOCIAL_STYLES } from './styles.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGES_DIR = join(HERE, '../../../../packages')
const TABS_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/tabs/Tabs.module.css'), 'utf8')
const PAGE_HEADER_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/stage/PageHeader.module.css'), 'utf8')
const BUTTON_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/button/Button.module.css'), 'utf8')
const require = createRequire(import.meta.url)

const HOST_THEME_CSS = `
:where(.probe-host, .probe-host *) {
  box-sizing: border-box;
}
.probe-host[data-theme="dark"] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-bg-layer-1: #232324;
  --dsw-alias-bg-layer-2: #2c2c2e;
  --dsw-alias-bg-module-platform: #353638;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-label-primary: #f9fafb;
  --dsw-alias-label-secondary: #cfd3d6;
  --dsw-alias-label-tertiary: #adb2b8;
  --dsw-alias-state-success-primary: #22c55e;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
}
.probe-host[data-theme="light"] {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-module-platform: #f5f6f7;
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
  --dsw-alias-label-primary: #0f1115;
  --dsw-alias-label-secondary: #61666b;
  --dsw-alias-label-tertiary: #81858c;
  --dsw-alias-state-success-primary: #16a34a;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
}
`

function buildProbeMarkup(width, theme, id) {
  return `
  <div id="${id}" class="probe-host" data-theme="${theme}" style="width:${width}px;height:160px;">
    <div class="omnimux-social-stage" data-visible="true">
      <div class="omnimux-social-stage-body omx-stage-scroll">
        <header class="pageHeader">
          <div class="heading">
            <div class="titleRow">
              <h1 class="title">社媒运营</h1>
              <span
                class="omnimux-social-status-dot"
                data-tone="success"
                data-icon-only="true"
                role="status"
                aria-label="内核就绪"
              ><span class="omnimux-social-dot" aria-hidden="true"></span></span>
            </div>
          </div>
          <div class="controls">
            <div class="omnimux-social-header-actions">
              <button type="button" class="button tonal sm">环境设置</button>
            </div>
          </div>
        </header>
      </div>
    </div>
  </div>`
}

function runGeometryProbe(width) {
  const cases = ['dark', 'light'].map((theme) => ({ theme, id: `hdr-dot-${width}-${theme}` }))
  const probeHtml = cases.map((c) => buildProbeMarkup(width, c.theme, c.id)).join('\n')
  const measured = runStyleDomProbe({
    name: `social-header-dot-${width}`,
    styles: [HOST_THEME_CSS, SOCIAL_STYLES, PAGE_HEADER_CSS, TABS_CSS, BUTTON_CSS].join('\n'),
    html: width <= 820
      ? `<template id="narrow-tpl">${probeHtml}</template><iframe id="narrow-frame" style="width:${width}px;height:400px;border:0;"></iframe>`
      : probeHtml,
    viewportHeight: 600,
    measure: function () {
      const frame = document.getElementById('narrow-frame')
      let rootDoc = document
      if (frame) {
        const tpl = document.getElementById('narrow-tpl')
        const cssText = Array.from(document.querySelectorAll('style'), (s) => s.textContent).join('\n')
        rootDoc = frame.contentDocument
        rootDoc.open()
        rootDoc.write(`<!doctype html><html><head><style>${cssText}</style></head><body>${tpl.innerHTML}</body></html>`)
        rootDoc.close()
        void rootDoc.body.offsetHeight
      }
      const round = (n) => Math.round(n * 10) / 10
      return Array.from(rootDoc.querySelectorAll('.probe-host'), (host) => {
        const scroll = host.querySelector('.omx-stage-scroll')
        const header = host.querySelector('header')
        const title = host.querySelector('.title')
        const dotWrap = host.querySelector('.omnimux-social-status-dot[data-icon-only="true"]')
        const dot = dotWrap.querySelector('.omnimux-social-dot')
        const tr = title.getBoundingClientRect()
        const wr = dotWrap.getBoundingClientRect()
        const dr = dot.getBoundingClientRect()
        const cs = rootDoc.defaultView.getComputedStyle(dotWrap)
        return {
          id: host.id,
          headerHasRunningText: header.textContent.includes('内核就绪'),
          dotText: dotWrap.textContent.trim(),
          role: dotWrap.getAttribute('role'),
          ariaLabel: dotWrap.getAttribute('aria-label'),
          nativeTitle: dotWrap.getAttribute('title'),
          dotWidth: round(dr.width),
          dotHeight: round(dr.height),
          wrapWidth: round(wr.width),
          wrapHeight: round(wr.height),
          gapFromTitle: round(dr.left - tr.right),
          midDiff: round(Math.abs((dr.top + dr.height / 2) - (tr.top + tr.height / 2))),
          webkitAppRegion: cs.webkitAppRegion || cs.getPropertyValue('-webkit-app-region'),
          overflowX: scroll.scrollWidth > scroll.clientWidth + 1,
        }
      })
    },
  })
  return { measured, expectedCount: cases.length }
}

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
]) {
  if (dom.window[key]) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const capturedTooltips = []
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ label, side, delayMs, portal, children }) => {
    capturedTooltips.push({ label, side, delayMs, portal })
    return children
  },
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
  const entry = resolve(HERE, './SocialStage.jsx')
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
const makeTranslator = (locale) => {
  const strings = new Map(Object.entries(locale).filter(([, v]) => typeof v === 'string'))
  return (key) => strings.get(key) ?? key
}

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function makeOverview({ running = true, sidecarState = 'running', coreInstalled = true, agentInstalled = true, bootstrapStatus = 'ready' } = {}) {
  return {
    driver: 'pibrowse',
    platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
    config: { autoStartSidecar: false },
    agent: { installed: agentInstalled, source: 'standalone', path: '/mock/agent' },
    core: { installed: coreInstalled, source: 'managed', path: '/mock/core' },
    widevine: { available: false },
    sidecar: { running, state: sidecarState, userStopped: !running },
    mcp: { registered: running, liveToolsCount: running ? 19 : 0, expectedToolsCount: 19 },
    installer: { agent: { status: 'idle' }, core: { status: 'idle' } },
    bootstrap: { status: bootstrapStatus },
    paths: { socketPath: '/mock/soc.sock', dataDir: '/mock/data' },
    team: { signedIn: false },
    accountStats: { accountsTotal: 0, loggedInAccounts: 0, agentUsableAccounts: 0, highRiskAccounts: 0, warnAccounts: 0 },
  }
}

function installFetch(overview) {
  globalThis.fetch = async (rawUrl) => {
    const url = String(rawUrl)
    if (url.endsWith('/overview')) {
      return { ok: true, status: 200, text: async () => JSON.stringify(overview) }
    }
    if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], groups: [] }) }
    if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
    if (url.includes('/risk/overview')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }) }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profiles: [], proxies: [], blocklists: [], extensions: [] }) }
  }
}

describe('omnimux-social header icon-only running status dot', () => {
  it('renders 7px dot with 17px non-drag hover target, 8px title gap, and zero overflow across desktop and narrow themes', () => {
    for (const width of [1280, 390]) {
      const { measured, expectedCount } = runGeometryProbe(width)
      assert.equal(measured.length, expectedCount)
      for (const m of measured) {
        assert.equal(m.headerHasRunningText, false, `${m.id}: header must omit running label`)
        assert.equal(m.dotText, '', `${m.id}: dot wrapper must contain no visible text`)
        assert.equal(m.role, 'status', `${m.id}: dot wrapper must expose status role`)
        assert.equal(m.ariaLabel, '内核就绪', `${m.id}: dot wrapper must expose localized aria-label`)
        assert.equal(m.nativeTitle, null, `${m.id}: native title must stay omitted when Tooltip is used`)
        assert.equal(m.dotWidth, 7, `${m.id}: dot width must remain 7px`)
        assert.equal(m.dotHeight, 7, `${m.id}: dot height must remain 7px`)
        assert.equal(m.wrapWidth, 17, `${m.id}: hover target width must be 17px`)
        assert.equal(m.wrapHeight, 17, `${m.id}: hover target height must be 17px`)
        assert.equal(m.gapFromTitle, 8, `${m.id}: dot must sit 8px from title`)
        assert.equal(m.midDiff <= 1, true, `${m.id}: dot must align vertically with title`)
        assert.equal(m.webkitAppRegion, 'no-drag', `${m.id}: dot wrapper must opt out of header window drag`)
        assert.equal(m.overflowX, false, `${m.id}: stage scroll must not overflow horizontally`)
      }
    }
  })

  it('wires Tooltip and a11y label in zh/en, keeps drawer text, and preserves non-running header badges', async () => {
    const prevFetch = globalThis.fetch
    try {
      for (const locale of [zh, en]) {
        capturedTooltips.length = 0
        installFetch(makeOverview({ running: true, sidecarState: 'running' }))
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        try {
          act(() => { root.render(h(SocialStage, { t: makeTranslator(locale), visible: true })) })
          await flushUi()

          const header = host.querySelector('header')
          const dot = header?.querySelector('.omnimux-social-status-dot[data-tone="success"][data-icon-only="true"]')
          assert.equal(Boolean(dot), true, 'running header must render icon-only success dot')
          assert.equal(dot.getAttribute('role'), 'status')
          assert.equal(dot.getAttribute('aria-label'), locale.statusRunning)
          assert.equal(dot.getAttribute('title'), null)
          assert.equal(dot.textContent.trim(), '')
          assert.equal(header.textContent.includes(locale.statusRunning), false)
          const tip = capturedTooltips.find((item) => item.label === locale.statusRunning)
          assert.deepEqual(tip, {
            label: locale.statusRunning,
            side: 'right',
            delayMs: 240,
            portal: true,
          })

          const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
          await act(async () => { openEnvBtn.click() })
          await flushUi()
          const drawerBody = document.body.querySelector('[data-env-settings-drawer="true"]')
          assert.equal(drawerBody?.textContent.includes(locale.envDriverCard), true)
          assert.equal(drawerBody?.textContent.includes(locale.statusRunning), true)
        } finally {
          act(() => { root.unmount() })
          host.remove()
        }
      }

      const nonRunningCases = [
        { name: 'stopped', overview: makeOverview({ running: false, sidecarState: 'stopped' }), expected: zh.statusStopped },
        { name: 'error', overview: makeOverview({ running: false, sidecarState: 'error' }), expected: zh.statusError },
        { name: 'needs-setup', overview: makeOverview({ running: false, sidecarState: 'stopped', coreInstalled: false }), expected: zh.statusNeedsSetup },
        { name: 'starting', overview: makeOverview({ running: false, sidecarState: 'starting' }), expected: zh.statusStarting },
        { name: 'preparing', overview: makeOverview({ running: false, sidecarState: 'stopped', bootstrapStatus: 'starting' }), expected: zh.statusPreparing },
      ]

      for (const tc of nonRunningCases) {
        installFetch(tc.overview)
        const host = document.createElement('div')
        document.body.append(host)
        const root = createRoot(host)
        try {
          act(() => { root.render(h(SocialStage, { t: makeTranslator(zh), visible: true })) })
          await flushUi()
          const header = host.querySelector('header')
          assert.equal(header?.querySelector('[data-icon-only="true"]'), null, `${tc.name} must not render icon-only dot`)
          assert.equal(header?.textContent.includes(tc.expected), true, `${tc.name} must keep visible badge label`)
        } finally {
          act(() => { root.unmount() })
          host.remove()
        }
      }

      globalThis.fetch = () => new Promise(() => {})
      const waitingHost = document.createElement('div')
      document.body.append(waitingHost)
      const waitingRoot = createRoot(waitingHost)
      try {
        act(() => { waitingRoot.render(h(SocialStage, { t: makeTranslator(zh), visible: true })) })
        const waitingHeader = waitingHost.querySelector('header')
        assert.equal(waitingHeader?.querySelector('[data-icon-only="true"]'), null, 'waiting must not render icon-only dot')
        assert.equal(waitingHeader?.textContent.includes(zh.statusWaitingInit), true, 'waiting must keep visible badge label')
      } finally {
        act(() => { waitingRoot.unmount() })
        waitingHost.remove()
      }
    } finally {
      globalThis.fetch = prevFetch
    }
  })
})
