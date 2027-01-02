import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createHttpHandler } from '../http-routes.js'
import { apply } from '../index.js'
import {
  filterDevices,
  resolveDeviceDisplayState,
  sortDevicesPhoneFirst,
  summarizeDeviceConsistency,
} from './device-view-model.js'
import { zh } from './locales.js'
import { SOCIAL_TAB_ID } from './nav-constants.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent',
  'File', 'Blob', 'getComputedStyle',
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
    open ? h('div', { role: 'menu' }, items.filter((item) => item.type !== 'separator').map((item) => h('button', {
      key: item.id,
      type: 'button',
      role: 'menuitem',
      disabled: item.disabled,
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

function loadClientModule(relPath) {
  const entry = resolve(here, relPath)
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: entry.endsWith('.jsx') ? 'jsx' : 'js' },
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
  return mod.exports
}

const { SocialStage } = loadClientModule('./SocialStage.jsx')
const tZh = (k) => (typeof zh[k] === 'string' ? zh[k] : k)

const dirs = []
const disposables = []
const originalFetch = globalThis.fetch

async function makeTempDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-dev-wb-'))
  dirs.push(d)
  return d
}

async function flushUi(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
  }
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

afterEach(async () => {
  globalThis.fetch = originalFetch
  while (disposables.length > 0) {
    await disposables.pop()()
  }
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('device-view-model pure helpers', () => {
  it('enforces 5-tier status priority, multi-field filter, and same-platform/exitTag consistency rollup', () => {
    assert.equal(resolveDeviceDisplayState({ maintenance: true, lease: { purpose: 'publish' }, status: 'ready' }, tZh).key, 'maintenance')
    assert.equal(resolveDeviceDisplayState({ maintenance: false, lease: { purpose: 'interactive' }, status: 'offline' }, tZh).key, 'in_use')
    assert.equal(resolveDeviceDisplayState({ status: 'needs_trust' }, tZh).key, 'needs_action')
    assert.equal(resolveDeviceDisplayState({ status: 'ready' }, tZh).key, 'ready')
    assert.equal(resolveDeviceDisplayState({ status: 'disconnected' }, tZh).key, 'offline')

    const devs = [
      { id: 'd1', name: 'A-15Pro', transport: 'usb', group: 'VIP', exitTag: 'exit-hk', status: 'ready', maintenance: true },
      { id: 'd2', name: 'B-14', transport: 'wifi', group: 'default', exitTag: 'exit-hk', status: 'ready' },
    ]
    const accts = [
      { id: 'a1', deviceId: 'd1', runtimeKind: 'device', platform: 'tiktok', handle: '@alpha', status: 'active' },
      { id: 'a2', deviceId: 'd1', runtimeKind: 'device', platform: 'tiktok', handle: '@alpha2', status: 'active' },
      { id: 'a3', deviceId: 'd2', runtimeKind: 'device', platform: 'xhs', handle: '@beta', status: 'active' },
    ]

    assert.equal(filterDevices(devs, accts, { search: '@beta' }).map((d) => d.id).join(','), 'd2')
    assert.equal(filterDevices(devs, accts, { status: 'maintenance' }).map((d) => d.id).join(','), 'd1')
    assert.equal(filterDevices(devs, accts, { group: 'VIP' }).map((d) => d.id).join(','), 'd1')

    const risk = summarizeDeviceConsistency(devs[0], accts, devs)
    assert.equal(risk.level, 'high')
    assert.equal(risk.samePlatformConflicts.length, 1)
    assert.equal(risk.exitTagCollisions.length, 1)

    const unordered = [
      { id: 'off', status: 'disconnected' },
      { id: 'maint', status: 'ready', maintenance: true },
      { id: 'warn', status: 'needs_trust' },
      { id: 'ready1', status: 'ready' },
      { id: 'busy1', status: 'ready', lease: { purpose: 'publish' } },
      { id: 'ready2', status: 'ready' },
    ]
    assert.equal(
      sortDevicesPhoneFirst(unordered).map((d) => d.id).join(','),
      'busy1,ready1,ready2,warn,maint,off',
    )
    assert.equal(
      filterDevices(unordered, []).map((d) => d.id).join(','),
      'busy1,ready1,ready2,warn,maint,off',
    )
  })
})

describe('End-to-end Devices workbench UI & real backend integration', () => {
  it('completes empty -> Wi-Fi probe & register -> table toggle -> batch 202 -> drawer maintenance/diagnose -> screen media push -> remove', async () => {
    const dir = await makeTempDir()
    const dshHome = join(dir, 'dsh')
    const home = join(dir, 'home')

    const PNG_BYTES = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    ])

    let importedMediaCount = 0
    const wdaFetch = async (url, init = {}) => {
      const u = new URL(String(url))
      if (u.pathname === '/status') return new Response(JSON.stringify({ value: { ready: true }, sessionId: 's1' }), { status: 200 })
      if (u.pathname === '/wda/locked') return new Response(JSON.stringify({ value: false }), { status: 200 })
      if (u.pathname === '/wda/screen') return new Response(JSON.stringify({ value: { width: 390, height: 844 } }), { status: 200 })
      if (u.pathname === '/wda/activeAppInfo') return new Response(JSON.stringify({ value: { bundleId: 'com.zhiliaoapp.musically' } }), { status: 200 })
      if (u.pathname === '/wda/batteryInfo') return new Response(JSON.stringify({ value: { level: 0.87, state: 2 } }), { status: 200 })
      if (u.pathname === '/wda/import-media') {
        importedMediaCount += 1
        return new Response(JSON.stringify({ value: { assetCount: 1 } }), { status: 200 })
      }
      if (u.pathname === '/session') return new Response(JSON.stringify({ sessionId: 's1' }), { status: 200 })
      return new Response(JSON.stringify({ value: null }), { status: 200 })
    }

    const lifecycleCleanups = []
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      tools: { register() {}, list: () => [] },
      webServer: { register: () => () => {} },
      get: (n) => (n === 'tools' ? ctx.tools : n === 'webServer' ? ctx.webServer : null),
      effect: (fn) => {
        const clean = fn()
        if (typeof clean === 'function') lifecycleCleanups.push(clean)
      },
    }

    const applied = apply(ctx, {
      releaseChannel: 'development',
      home,
      dshHome,
      platform: 'darwin',
      execFileImpl: async () => ({ stdout: 'iproxy 2.1.1', stderr: '' }),
      spawnImpl: () => {
        const child = new EventEmitter()
        child.exitCode = null
        child.signalCode = null
        child.killed = false
        child.kill = () => { child.killed = true; child.exitCode = 0 }
        return child
      },
      fetchImpl: wdaFetch,
      lookupImpl: async (hHost) => [{ address: hHost, family: 4 }],
    })
    disposables.push(async () => {
      for (const fn of lifecycleCleanups) await fn()
      await applied.deviceDriver.dispose()
      await applied.publishOrchestrator.dispose({ waitMs: 500 })
    })

    await applied.dispatcher.updateWorkspaceSettings({ localMatrixEnabled: true })
    const http = createHttpHandler(applied.dispatcher, ctx.logger)
    let sawProbe = false
    let sawBatch202 = false

    globalThis.fetch = async (url, init = {}) => {
      const target = String(url)
      const parsed = new URL(target, 'http://127.0.0.1')
      const method = (init.method || 'GET').toUpperCase()
      let parsedBody
      let rawBody
      if (target.includes('/publish/media/upload')) {
        rawBody = PNG_BYTES
      } else if (init.body !== undefined) {
        parsedBody = JSON.parse(String(init.body))
      }
      const res = await http.dispatch({
        method,
        url: `${parsed.pathname}${parsed.search}`,
        host: '127.0.0.1:4312',
        origin: 'http://127.0.0.1:4312',
        body: parsedBody,
        rawBody,
        fileName: 'push-test.png',
      })
      if (parsed.pathname === '/omnimux/social/devices/probe') sawProbe = true
      if (parsed.pathname === '/omnimux/social/devices/batch' && res.status === 202) sawBatch202 = true
      return new Response(JSON.stringify(res.body ?? {}), {
        status: res.status,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const hostEl = document.createElement('div')
    document.body.appendChild(hostEl)
    const root = createRoot(hostEl)
    disposables.push(async () => {
      act(() => { root.unmount() })
      hostEl.remove()
    })

    act(() => {
      root.render(
        h(SocialStage, {
          stage: { get: () => true, set: () => {}, subscribe: () => () => {} },
          store: { isActive: () => true, getSelectedTab: () => SOCIAL_TAB_ID, subscribe: () => () => {} },
          locale: 'zh-CN',
          t: tZh,
        }),
      )
    })
    await flushUi()

    // Switch to 账号矩阵 -> 手机真机 sub-tab (empty state)
    const accountsTab = [...hostEl.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
    assert.ok(accountsTab)
    await act(async () => { accountsTab.click() })
    await flushUi()
    const devTab = [...hostEl.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubDevices))
    assert.ok(devTab)
    await act(async () => { devTab.click() })
    await flushUi()
    assert.ok(hostEl.textContent.includes(zh.deviceEmptyTitle))
    assert.equal(hostEl.textContent.includes(zh.sidecarStoppedBannerTitle), false)

    // Open Add Modal -> Wi-Fi tab -> probe -> register
    const addBtn = hostEl.querySelector('[data-device-add-btn="true"]')
    assert.ok(addBtn)
    await act(async () => { addBtn.click() })
    await flushUi()

    const wifiTab = [...document.body.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.deviceTabWifi))
    assert.ok(wifiTab)
    await act(async () => { wifiTab.click() })
    await flushUi()

    const hostInput = document.body.querySelector(`input[placeholder="${zh.deviceHostPlaceholder}"]`)
    assert.ok(hostInput)
    await act(async () => { setInputValue(hostInput, '192.168.1.88') })
    await flushUi()

    const probeBtn = document.body.querySelector('[data-device-probe-btn="true"]')
    assert.ok(probeBtn)
    await act(async () => { probeBtn.click() })
    await flushUi()
    assert.equal(sawProbe, true)
    assert.ok(document.body.querySelector('[data-device-probe-result="ready"]'))

    const wifiSubmitBtn = document.body.querySelector('[data-device-wifi-submit="true"]')
    assert.ok(wifiSubmitBtn)
    await act(async () => { wifiSubmitBtn.click() })
    await flushUi()

    assert.ok(hostEl.textContent.includes('iPhone (192.168.1.88)'))
    const createdList = await applied.devicesStore.list()
    assert.equal(createdList.length, 1)
    const devId = createdList[0].id
    // Default card face must hide empty placeholders and raw loopback/endpoint strings
    const cardEl = hostEl.querySelector(`[data-device-card="${devId}"]`)
    assert.ok(cardEl)
    assert.equal(cardEl.textContent.includes(zh.deviceNoNetNote), false)
    assert.equal(cardEl.textContent.includes(zh.envDefaultGroupName), false)
    assert.equal(cardEl.textContent.includes('192.168.1.88:8100'), false)
    assert.ok(hostEl.querySelector('[data-device-view="table"]')?.getAttribute('aria-label'))
    assert.ok(hostEl.querySelector('[data-device-check-all="true"]')?.getAttribute('aria-label'))
    assert.ok(cardEl.querySelector(`[data-device-screen-btn="${devId}"]`)?.getAttribute('aria-label'))
    assert.ok(cardEl.querySelector(`[data-device-inspect-btn="${devId}"]`)?.getAttribute('aria-label'))

    // Switch Grid <-> Table view
    await act(async () => { hostEl.querySelector('[data-device-view="table"]')?.click() })
    await flushUi()
    assert.ok(hostEl.querySelector('table'))
    await act(async () => { hostEl.querySelector('[data-device-view="grid"]')?.click() })
    await flushUi()

    // Select device -> trigger async 202 batch health check via batch menu
    const checkBox = hostEl.querySelector(`[data-device-check="${devId}"]`)
    assert.ok(checkBox)
    await act(async () => { checkBox.click() })
    await flushUi()
    assert.ok(hostEl.querySelector('[data-batch-bar="true"]'))
    const batchTrigger = hostEl.querySelector('[data-batch-trigger="true"]')
    assert.ok(batchTrigger)
    await act(async () => { batchTrigger.click() })
    await flushUi()
    const healthItem = [...document.body.querySelectorAll('[role="menuitem"]')].find((el) =>
      el.textContent.includes(zh.deviceBatchHealthBtn),
    )
    assert.ok(healthItem)
    await act(async () => { healthItem.click() })
    await flushUi()
    assert.equal(sawBatch202, true)

    // Open DeviceInspectorDrawer -> toggle maintenance -> run 5-step diagnostics
    await act(async () => { hostEl.querySelector(`[data-device-inspect-btn="${devId}"]`)?.click() })
    await flushUi()
    assert.ok(document.body.querySelector(`[data-device-inspector="${devId}"]`))

    const maintSwitch = document.body.querySelector(`[data-device-maintenance-switch="${devId}"]`)
    assert.ok(maintSwitch)
    await act(async () => { maintSwitch.click() })
    await flushUi()
    assert.equal(maintSwitch.getAttribute('aria-checked'), 'true')

    const diagTab = [...document.body.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.deviceDrawerTabDiagnostics))
    assert.ok(diagTab)
    await act(async () => { diagTab.click() })
    await flushUi()
    await act(async () => { document.body.querySelector(`[data-device-run-diagnose="${devId}"]`)?.click() })
    await flushUi()
    assert.ok(document.body.querySelector('[data-diag-step="wda"]'))

    // Open DeviceScreenModal -> toggle snapshot -> push media
    await act(async () => { hostEl.querySelector(`[data-device-screen-btn="${devId}"]`)?.click() })
    await flushUi()
    await act(async () => { document.body.querySelector('[data-screen-mode="snapshot"]')?.click() })
    await flushUi()

    const fileInput = document.body.querySelector('input[type="file"].omnimux-social-hidden-input')
    assert.ok(fileInput)
    const mockFile = new File([PNG_BYTES], 'push-test.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi(12)
    assert.equal(importedMediaCount, 1)

    // Close Screen modal via top-right icon button -> delete device from drawer Network tab
    const closeScreenBtn = document.body.querySelector('[data-screen-close="true"]')
    assert.ok(closeScreenBtn, 'screen modal close button must exist')
    assert.equal(closeScreenBtn.getAttribute('aria-label'), zh.close)
    await act(async () => { closeScreenBtn.click() })
    await flushUi()

    const netTab = [...document.body.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.deviceDrawerTabNetwork))
    assert.ok(netTab)
    await act(async () => { netTab.click() })
    await flushUi()
    const drawerDelBtn = document.body.querySelector(`[data-device-drawer-delete="${devId}"]`)
    assert.ok(drawerDelBtn, 'drawer delete button must exist in Network tab')
    await act(async () => { drawerDelBtn.click() })
    await flushUi()

    const confirmDialogs = [...document.body.querySelectorAll('[role="dialog"]')].filter(
      (dlg) => dlg.textContent.includes(zh.deviceDeleteConfirmTitle) && !dlg.querySelector(`[data-device-drawer-delete="${devId}"]`),
    )
    assert.ok(confirmDialogs.length >= 1, 'delete confirmation dialog must open')
    const delDialog = confirmDialogs[confirmDialogs.length - 1]
    const delConfirmBtns = [...delDialog.querySelectorAll('button')].filter((b) => b.textContent.trim() === zh.deviceDeleteAction)
    assert.ok(delConfirmBtns.length >= 1, 'delete confirmation action button must exist')
    await act(async () => { delConfirmBtns[delConfirmBtns.length - 1].click() })
    await flushUi(12)
    assert.equal((await applied.devicesStore.list()).length, 0)
  })
})
