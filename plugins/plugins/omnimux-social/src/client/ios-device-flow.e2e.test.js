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
import { SOCIAL_TAB_ID } from './nav-constants.js'
import { zh } from './locales.js'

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
    open ? h('div', { role: 'menu' }, items.filter((item) => item.type !== 'separator').map((item) => h('button', {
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
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)
const originalFetch = globalThis.fetch

async function flushUi(rounds = 10) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolveFn) => setTimeout(resolveFn, 0))
    })
  }
}

async function waitForText(el, needle, maxRounds = 40) {
  for (let i = 0; i < maxRounds; i += 1) {
    if (el.textContent.includes(needle)) return
    await act(async () => {
      await new Promise((resolveFn) => setTimeout(resolveFn, 5))
    })
  }
}

const dirs = []
const disposables = []

async function makeTempDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-ios-flow-'))
  dirs.push(d)
  return d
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

describe('End-to-end iOS local device account, login, publish, and UI flow', () => {
  it('completes device registration, dual-account lease conflict & switch, login confirm, media push publish, safe detach delete, and renders UI even with sidecar stopped', async () => {
    const dir = await makeTempDir()
    const dshHome = join(dir, 'dsh')
    const home = join(dir, 'home')

    const wdaCalls = []
    const mockedWdaFetch = async (url, init = {}) => {
      const u = new URL(String(url))
      wdaCalls.push({ path: u.pathname, method: init.method || 'GET' })
      if (u.pathname === '/status') {
        return new Response(JSON.stringify({ value: { ready: true }, sessionId: 'wda-s1' }), { status: 200 })
      }
      if (u.pathname === '/wda/locked') return new Response(JSON.stringify({ value: false }), { status: 200 })
      if (u.pathname === '/wda/screen') return new Response(JSON.stringify({ value: { width: 390, height: 844 } }), { status: 200 })
      if (u.pathname === '/wda/activeAppInfo') return new Response(JSON.stringify({ value: { bundleId: 'com.zhiliaoapp.musically' } }), { status: 200 })
      if (u.pathname === '/session') return new Response(JSON.stringify({ sessionId: 'wda-s1' }), { status: 200 })
      if (u.pathname === '/wda/import-media') return new Response(JSON.stringify({ value: { assetCount: 1, localIdentifier: 'PH-1' } }), { status: 200 })
      if (u.pathname === '/screenshot') return new Response(JSON.stringify({ value: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') }), { status: 200 })
      return new Response(JSON.stringify({ value: null }), { status: 200 })
    }

    const registeredTools = new Map()
    const registeredWebRoutes = []
    const lifecycleCleanups = []
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      tools: { register: (tool) => registeredTools.set(tool.name, tool), list: () => [...registeredTools.values()] },
      webServer: {
        register: (entry) => {
          registeredWebRoutes.push(entry)
          return () => {}
        },
      },
      get: (name) => (name === 'tools' ? ctx.tools : name === 'webServer' ? ctx.webServer : null),
      effect: (fn) => {
        const cleanup = fn()
        if (typeof cleanup === 'function') lifecycleCleanups.push(cleanup)
      },
    }

    const applied = apply(ctx, {
      releaseChannel: 'development',
      home,
      dshHome,
      platform: 'darwin',
      execFileImpl: async (cmd, args) => {
        if (cmd === 'iproxy') return { stdout: 'iproxy 2.1.1', stderr: '' }
        if (cmd === 'xcrun' && args.includes('--json-output')) {
          const outIdx = args.indexOf('--json-output') + 1
          await writeFile(
            args[outIdx],
            JSON.stringify({
              result: {
                devices: [
                  {
                    identifier: 'CD-FLOW-01',
                    properties: {
                      hardware: { reality: 'physical', platform: 'iOS', udid: '00008110-FLOW-0001' },
                      connection: { transportType: 'wired', state: 'connected', pairingState: 'paired' },
                      software: { osVersionNumber: '18.2' },
                      state: { name: 'Bench iPhone 14', developerModeStatus: { enabled: {} } },
                    },
                  },
                ],
              },
            }),
          )
          return { stdout: '', stderr: '' }
        }
        return { stdout: 'ok', stderr: '' }
      },
      spawnImpl: () => {
        const child = new EventEmitter()
        child.exitCode = null
        child.signalCode = null
        child.killed = false
        child.kill = () => { child.killed = true; child.exitCode = 0 }
        return child
      },
      fetchImpl: mockedWdaFetch,
    })
    disposables.push(async () => {
      for (const cleanup of lifecycleCleanups) await cleanup()
      await applied.deviceDriver.dispose()
      await applied.publishOrchestrator.dispose({ waitMs: 1000 })
    })

    assert.equal(registeredWebRoutes[0]?.auth, 'required')
    const http = createHttpHandler(applied.dispatcher, ctx.logger)

    // 1. Cloud provider is rejected by backend
    const cloudRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/devices',
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { provider: 'cloud', transport: 'usb', udid: 'CLOUD-001' },
    })
    assert.equal(cloudRes.status, 400)
    assert.equal(cloudRes.body.error, 'provider-unavailable')

    // 2. Register local USB iPhone via HTTP + verify tool exists
    assert.equal(registeredTools.has('social_devices_manage'), true)
    const regRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/devices',
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: {
        provider: 'local',
        os: 'ios',
        transport: 'usb',
        udid: '00008110-FLOW-0001',
        coreDeviceId: 'CD-FLOW-01',
        name: 'Bench iPhone 14',
        networkNote: 'Home Fiber A',
        exitTag: 'exit-home-a',
        autoConnect: true,
      },
    })
    assert.equal(regRes.status, 200)
    const devId = regRes.body.device.id
    assert.equal(regRes.body.device.wdaReady, true)

    // 3. Start device login -> waiting_device_login -> confirm_device_login creates logged-in account #1
    const loginStart = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/login/start',
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { runtimeKind: 'device', deviceId: devId, platform: 'tiktok' },
    })
    assert.equal(loginStart.status, 200)
    assert.equal(loginStart.body.session.status, 'waiting_device_login')

    const loginConfirm = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/login/${encodeURIComponent(loginStart.body.session.id)}/confirm`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { handle: '@bench_creator_1', displayName: 'Bench Creator 1' },
    })
    assert.equal(loginConfirm.status, 200)
    const acc1 = loginConfirm.body.account
    assert.equal(acc1.runtimeKind, 'device')
    assert.equal(acc1.loginState, 'logged_in')

    // 4. Bind second account to same physical phone; verify launch & lease conflict + forceSwitch
    const acc2Res = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts',
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { runtimeKind: 'device', deviceId: devId, platform: 'xhs', handle: '@bench_xhs_2' },
    })
    assert.equal(acc2Res.status, 200)
    const acc2 = acc2Res.body.account

    const launch1 = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${acc1.id}/launch`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: {},
    })
    assert.equal(launch1.status, 200)
    assert.equal(launch1.body.runtimeKind, 'device')

    const launch2Busy = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${acc2.id}/launch`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: {},
    })
    assert.equal(launch2Busy.status, 409)
    assert.equal(launch2Busy.body.error, 'device-busy')
    assert.equal(launch2Busy.body.details?.canForceSwitch, true)

    const launch2Force = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${acc2.id}/launch`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { forceSwitch: true },
    })
    assert.equal(launch2Force.status, 200)

    const relLease = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/devices/${devId}/release-lease`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { accountId: acc2.id },
    })
    assert.equal(relLease.status, 200)

    // 5. Stage PNG, create draft on device account acc1, run sync publish -> awaiting_confirm -> confirm
    const imgPath = join(dir, 'clip.png')
    await writeFile(
      imgPath,
      Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
      ]),
    )
    const stagedRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/media/stage',
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { sourcePath: imgPath },
    })
    assert.equal(stagedRes.status, 200)
    const media = stagedRes.body.media

    const draftRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/records',
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: {
        platform: 'tiktok',
        accountIds: [acc1.id],
        mode: 'image',
        title: 'Phone Post',
        caption: 'Shipped via iOS WDA',
        tags: ['localios'],
        mediaHashes: [media.sha256],
      },
    })
    assert.equal(draftRes.status, 200)
    const recordId = draftRes.body.record.id

    const pubRes = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/publish/records/${recordId}/publish-now`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { confirm: true, async: false },
    })
    assert.equal(pubRes.status, 200)
    assert.equal(pubRes.body.record.tasks[0].status, 'awaiting_confirm')
    assert.ok(wdaCalls.some((c) => c.path === '/wda/import-media'))

    const confirmPub = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/publish/records/${recordId}/confirm`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: {
        confirm: true,
        async: false,
        publishedUrl: 'https://www.tiktok.com/@bench_creator_1/video/99',
      },
    })
    assert.equal(confirmPub.status, 200)
    assert.equal(confirmPub.body.record.status, 'published')
    assert.equal(
      confirmPub.body.record.tasks[0].publishedUrl,
      'https://www.tiktok.com/@bench_creator_1/video/99',
    )

    // 6. Verify SocialStage renders device accounts and local iOS RuntimeEnvTab card while sidecar is stopped
    globalThis.fetch = async (url, init = {}) => {
      const parsed = new URL(String(url), 'http://127.0.0.1:4312')
      const method = init.method || 'GET'
      const body = typeof init.body === 'string' && init.body ? JSON.parse(init.body) : undefined
      const out = await http.dispatch({
        method,
        url: parsed.pathname + parsed.search,
        host: '127.0.0.1:4312',
        origin: 'http://127.0.0.1:4312',
        body,
      })
      return new Response(JSON.stringify(out.body), {
        status: out.status,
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
    const accountsTab = [...hostEl.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
    assert.ok(accountsTab)
    await act(async () => { accountsTab.click() })
    await waitForText(hostEl, 'Bench Creator 1')
    assert.ok(hostEl.textContent.includes('Bench Creator 1'))
    assert.ok(hostEl.textContent.includes('Bench iPhone 14'))

    const devicesTab = [...hostEl.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubDevices))
    assert.ok(devicesTab)
    await act(async () => { devicesTab.click() })
    await flushUi()
    await waitForText(hostEl, 'Bench iPhone 14')

    assert.ok(hostEl.textContent.includes('Bench iPhone 14'))
    assert.equal(hostEl.textContent.includes(zh.sidecarStoppedBannerTitle), false, 'devices tab must suppress PiBrowse sidecar stopped banner')
    assert.equal(hostEl.textContent.includes(zh.deviceCloudSectionTitle), false)

    // 7. Device delete conflict when bound, then clean detach delete
    const delConflict = await http.dispatch({
      method: 'DELETE',
      url: `/omnimux/social/devices/${devId}`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { confirm: true },
    })
    assert.equal(delConflict.status, 409)
    assert.equal(delConflict.body.error, 'conflict')
    assert.equal(delConflict.body.details.boundAccounts.length, 2)

    const delOk = await http.dispatch({
      method: 'DELETE',
      url: `/omnimux/social/devices/${devId}`,
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: { confirm: true, detachAccounts: true },
    })
    assert.equal(delOk.status, 200)
    assert.equal(delOk.body.detachedCount, 2)
  })
})
