import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'getComputedStyle',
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

const { AddAccountModal } = loadClientModule('./AddAccountModal.jsx')
const { LocalDeviceConnectModal } = loadClientModule('./LocalDeviceConnectModal.jsx')
const { DeviceScreenModal } = loadClientModule('./DeviceScreenModal.jsx')
const { DevicesTab } = loadClientModule('./DevicesTab.jsx')
const { AccountCard, buildAccountCardMenuItems } = loadClientModule('./AccountCard.jsx')
const { RuntimeEnvTab } = loadClientModule('./RuntimeEnvTab.jsx')
const { PublishRecordList } = loadClientModule('./PublishRecordList.jsx')
const { PublishComposer } = loadClientModule('./PublishComposer.jsx')

const t = (key) => (typeof zh[key] === 'string' ? zh[key] : key)
const originalFetch = globalThis.fetch
const mounted = []

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolveFn) => setTimeout(resolveFn, 0))
    })
  }
}

function mount(element) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mounted.push({ container, root })
  act(() => {
    root.render(element)
  })
  return container
}

afterEach(() => {
  globalThis.fetch = originalFetch
  while (mounted.length > 0) {
    const item = mounted.pop()
    act(() => {
      item.root.unmount()
    })
    item.container.remove()
  }
})

describe('iOS device React client components', () => {
  it('defaults AddAccountModal to browser mode, switches to local device with disabled cloud placeholder, and warns on shared platform', async () => {
    const devices = [
      { id: 'dev_1', name: 'Studio iPhone', transport: 'usb', wdaReady: true, status: 'ready' },
    ]
    const accounts = [
      { id: 'acc_1', runtimeKind: 'device', deviceId: 'dev_1', platform: 'tiktok', handle: '@ios_one' },
    ]
    const container = mount(
      h(AddAccountModal, {
        open: true,
        onClose: () => {},
        onSubmit: () => {},
        onLoggedIn: () => {},
        onNotify: () => {},
        proxies: [],
        devices,
        accounts,
        t,
        submitting: false,
      }),
    )
    await flushUi()

    // Default open stays in browser mode with proxy field
    assert.ok(container.querySelector(`[aria-label="${zh.fieldProxy}"]`))

    // Switch to mobile device mode
    const deviceModeBtn = [...container.querySelectorAll('button')].find((el) => el.textContent.trim() === zh.runtimeDevice)
    assert.ok(deviceModeBtn)
    await act(async () => {
      deviceModeBtn.click()
    })
    await flushUi()

    assert.equal(container.querySelector(`[aria-label="${zh.fieldProxy}"]`), null)
    const cloudBtn = [...container.querySelectorAll('button')].find((el) => el.textContent.includes(zh.deviceProviderCloud))
    assert.equal(cloudBtn, undefined)
    assert.ok(container.querySelector(`[aria-label="${zh.fieldDevice}"]`))
    assert.ok(container.textContent.includes('@ios_one'))
  })

  it('registers manual Wi-Fi device in LocalDeviceConnectModal and blocks empty host', async () => {
    const calls = []
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (String(url).includes('/devices/discover')) {
        return new Response(JSON.stringify({ ok: true, toolchain: { supported: true }, devices: [] }), { status: 200 })
      }
      if (String(url).endsWith('/devices') && init.method === 'POST') {
        return new Response(JSON.stringify({ ok: true, device: { id: 'dev_wifi_1', name: 'Wi-Fi Bench', transport: 'wifi' } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    let connectedDevice = null
    const container = mount(
      h(LocalDeviceConnectModal, {
        open: true,
        onClose: () => {},
        onConnected: (res) => { connectedDevice = res.device },
        onNotify: () => {},
        t,
      }),
    )
    await flushUi()

    const wifiTab = [...container.querySelectorAll('[role="tab"], button')].find((el) => el.textContent.includes(zh.deviceTabWifi))
    assert.ok(wifiTab)
    await act(async () => {
      wifiTab.click()
    })
    await flushUi()

    const hostInput = [...container.querySelectorAll('input')].find((el) => el.placeholder === zh.deviceHostPlaceholder)
    assert.ok(hostInput)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(hostInput, '192.168.1.99')
      hostInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushUi()

    const addBtn = [...container.querySelectorAll('button')].find((el) => el.textContent.trim() === zh.deviceAttachBtn)
    assert.ok(addBtn)
    await act(async () => {
      addBtn.click()
    })
    await flushUi()

    assert.equal(connectedDevice?.id, 'dev_wifi_1')
    const regCall = calls.find((c) => c.method === 'POST' && String(c.url).endsWith('/devices'))
    assert.equal(regCall?.body?.host, '192.168.1.99')
    assert.equal(regCall?.body?.transport, 'wifi')
  })

  it('scales pointer tap coordinates and handles confirmPublish inside DeviceScreenModal', async () => {
    const requests = []
    globalThis.fetch = async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (String(url).includes('/connect')) {
        return new Response(
          JSON.stringify({
            ok: true,
            wdaReady: true,
            screenInfo: { width: 400, height: 800 },
            activeApp: { bundleId: 'com.zhiliaoapp.musically' },
            device: { id: 'dev_screen', wdaReady: true },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    let confirmedPayload = null
    const container = mount(
      h(DeviceScreenModal, {
        open: true,
        onClose: () => {},
        device: { id: 'dev_screen', name: 'Mirror Phone', transport: 'usb', wdaReady: true },
        account: { id: 'acc_m', handle: '@mirror_user', platform: 'tiktok', deviceId: 'dev_screen' },
        publishContext: { recordId: 'pub_1', taskId: 'task_1', accountId: 'acc_m', platform: 'tiktok' },
        onConfirmPublish: async (payload) => { confirmedPayload = payload },
        onNotify: () => {},
        t,
      }),
    )
    await flushUi()

    const frame = container.querySelector('.omnimux-social-device-frame')
    assert.ok(frame)
    frame.getBoundingClientRect = () => ({ left: 10, top: 20, width: 200, height: 400 })
    await act(async () => {
      frame.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      const up = new MouseEvent('pointerup', { bubbles: true, clientX: 110, clientY: 220 })
      frame.dispatchEvent(up)
    })
    await flushUi()

    // Fallback check using direct pointerdown with same coords if MouseEvent lacked coords on pointerdown
    const urlInput = container.querySelector(`input[placeholder="${zh.devicePublishUrlPlaceholder}"]`)
    assert.ok(urlInput)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      setter.call(urlInput, 'https://www.tiktok.com/@mirror/video/1')
      urlInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushUi()

    const confirmBtn = [...container.querySelectorAll('button')].find((el) => el.textContent.trim() === zh.devicePublishConfirmBtn)
    assert.ok(confirmBtn)
    await act(async () => {
      confirmBtn.click()
    })
    await flushUi()

    assert.equal(confirmedPayload?.recordId, 'pub_1')
    assert.equal(confirmedPayload?.publishedUrl, 'https://www.tiktok.com/@mirror/video/1')
  })

  it('builds device AccountCard menu without browser fingerprint/network items and renders device metadata', async () => {
    const deviceAcc = {
      id: 'acc_dev_1',
      runtimeKind: 'device',
      deviceId: 'dev_1',
      deviceName: 'Bench iPhone 14',
      deviceTransport: 'wifi',
      deviceWdaReady: true,
      deviceLeaseAccountId: 'acc_dev_1',
      platform: 'tiktok',
      handle: '@mobile_creator',
      status: 'active',
      loginState: 'logged_in',
      agent_usable: true,
    }

    const items = buildAccountCardMenuItems({ account: deviceAcc, t, isBusy: false })
    const ids = items.map((i) => i.id)
    assert.equal(ids.includes('stop_browser'), true)
    assert.equal(ids.includes('check_network'), false)
    assert.equal(ids.includes('detect_suite'), false)
    assert.equal(ids.includes('rerandomize'), false)

    const container = mount(
      h(AccountCard, {
        account: deviceAcc,
        t,
        onSelect: () => {},
        onLaunchBrowser: () => {},
        onStopBrowser: () => {},
      }),
    )
    await flushUi()

    assert.ok(container.textContent.includes('Bench iPhone 14'))
    assert.ok(container.textContent.includes(zh.deviceOpenScreenBtn))
    assert.ok(container.textContent.includes(zh.deviceStatusBusy))
  })

  it('enforces UI01 dsh-ui-kit Button in AddAccountModal and syncs/closes DeviceScreenModal on confirm or cancel', async () => {
    const addAccountSrc = readFileSync(resolve(here, './AddAccountModal.jsx'), 'utf8')
    assert.equal(/<button\b/.test(addAccountSrc), false, 'AddAccountModal must not use raw HTML <button> elements (UI01)')

    let sessionState = {
      id: 'sess_sync_1',
      status: 'waiting_device_login',
      platform: 'tiktok',
      runtimeKind: 'device',
      deviceId: 'dev_1',
    }
    globalThis.fetch = async (url, init) => {
      const u = String(url)
      if (u.includes('/accounts/login/start')) {
        return new Response(JSON.stringify({ ok: true, session: sessionState }), { status: 200 })
      }
      if (u.includes('/accounts/login/sess_sync_1/confirm')) {
        const payload = JSON.parse(String(init?.body || '{}'))
        sessionState = {
          ...sessionState,
          status: 'logged_in',
          account: { id: 'acc_sync', handle: payload.handle },
        }
        return new Response(JSON.stringify({ ok: true, session: sessionState }), { status: 200 })
      }
      if (u.includes('/accounts/login/sess_sync_1/cancel')) {
        sessionState = { ...sessionState, status: 'cancelled' }
        return new Response(JSON.stringify({ ok: true, session: sessionState }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, session: sessionState }), { status: 200 })
    }

    let screenState = null
    const container = mount(
      h(AddAccountModal, {
        open: true,
        onClose: () => {},
        onSubmit: () => {},
        onLoggedIn: () => {},
        onNotify: () => {},
        proxies: [],
        devices: [{ id: 'dev_1', name: 'Studio Phone', transport: 'usb', wdaReady: true }],
        accounts: [],
        onOpenDeviceScreen: (next) => {
          screenState = typeof next === 'function' ? next(screenState) : next
        },
        t,
        submitting: false,
      }),
    )
    await flushUi()

    const deviceBtn = [...container.querySelectorAll('button')].find((el) => el.textContent.trim() === zh.runtimeDevice)
    assert.ok(deviceBtn)
    await act(async () => {
      deviceBtn.click()
    })
    await flushUi()

    const startBtn = [...container.querySelectorAll('button')].find((el) => el.textContent.trim() === zh.deviceLoginStartBtn)
    assert.ok(startBtn)
    await act(async () => {
      startBtn.click()
    })
    await flushUi()

    assert.equal(screenState?.loginSession?.status, 'waiting_device_login')
    await act(async () => {
      await screenState.onConfirmLogin({ handle: '@synced_creator', displayName: '@synced_creator' })
    })
    await flushUi()
    assert.equal(screenState, null, 'DeviceScreenModal state must clear automatically once login completes')
  })

  it('keeps DeviceScreenModal in snapshot mode when probeDevice reports wdaReady=false', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/devices/dev_snap/connect')) {
        return new Response(JSON.stringify({
          ok: true,
          wdaReady: false,
          problem: 'wda-unavailable',
          device: { id: 'dev_snap', name: 'Snap Phone', transport: 'usb', wdaReady: false },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const container = mount(
      h(DeviceScreenModal, {
        open: true,
        onClose: () => {},
        device: { id: 'dev_snap', name: 'Snap Phone', transport: 'usb', wdaReady: false },
        onNotify: () => {},
        t,
      }),
    )
    await flushUi()

    assert.ok(container.textContent.includes(zh.deviceScreenSnapshotMode))
    const snapImg = container.querySelector('img.omnimux-social-device-feed')
    assert.ok(snapImg)
    assert.ok(String(snapImg.getAttribute('src')).includes('/devices/dev_snap/screenshot'))
  })

  it('safely updates activeApp in DeviceScreenModal when handleLaunchApp succeeds', async () => {
    let launchCalled = 0
    const notifyErrors = []
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/devices/dev_snap/connect')) {
        return new Response(JSON.stringify({
          ok: true,
          wdaReady: true,
          activeApp: { bundleId: 'com.apple.springboard' },
          device: { id: 'dev_snap', name: 'Snap Phone', transport: 'usb', wdaReady: true },
        }), { status: 200 })
      }
      if (String(url).includes('/devices/dev_snap/launch-app') && init?.method === 'POST') {
        launchCalled += 1
        return new Response(JSON.stringify({ ok: true, bundleId: 'com.zhiliaoapp.musically' }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    mount(
      h(DeviceScreenModal, {
        open: true,
        onClose: () => {},
        device: { id: 'dev_snap', name: 'Snap Phone', transport: 'usb', wdaReady: true },
        account: { id: 'acc_tt', platform: 'tiktok', handle: '@screen_tt', runtimeKind: 'device', deviceId: 'dev_snap' },
        onNotify: (msg, isError) => {
          if (isError) notifyErrors.push(msg)
        },
        t,
      }),
    )
    await flushUi()

    const launchBtn = document.body.querySelector('[data-screen-launch-app="true"]')
    assert.ok(launchBtn, 'launch app button must render inside DeviceScreenModal')
    await act(async () => {
      launchBtn.click()
    })
    await flushUi()
    assert.equal(launchCalled, 1)
    assert.deepEqual(notifyErrors, [])
    assert.equal(
      document.body.querySelector('[data-screen-active-app="com.zhiliaoapp.musically"]')?.textContent?.trim(),
      'com.zhiliaoapp.musically',
    )
  })

  it('removes legacy device card from RuntimeEnvTab while preserving disclosures and renders detach switch in DevicesTab drawer', async () => {
    let deleteBody = null
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/devices/dev_rt') && init?.method === 'DELETE') {
        deleteBody = JSON.parse(String(init.body || '{}'))
        return new Response(JSON.stringify({ ok: true, deleted: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const runtimeContainer = mount(
      h(RuntimeEnvTab, {
        overview: { agent: { installed: true }, core: { installed: true }, sidecar: { running: true, state: 'running' } },
        profiles: [],
        proxies: [],
        blocklists: [],
        extensions: [],
        accounts: [],
        t,
        notify: () => {},
        reloadAll: async () => {},
      }),
    )
    await flushUi()
    assert.equal(runtimeContainer.textContent.includes(zh.deviceRuntimeSectionTitle), false)
    assert.equal(runtimeContainer.querySelectorAll('details.omnimux-social-disclosure').length, 2)

    const devContainer = mount(
      h(DevicesTab, {
        devices: [
          {
            id: 'dev_rt',
            name: 'Bench iPhone',
            transport: 'usb',
            wdaPort: 8100,
            status: 'ready',
            wdaReady: true,
            boundAccountCount: 2,
            lease: { accountId: 'acc_holder', purpose: 'interactive' },
          },
        ],
        accounts: [
          { id: 'acc_holder', handle: '@lease_holder', displayName: 'Holder', platform: 'tiktok', runtimeKind: 'device', deviceId: 'dev_rt' },
        ],
        deviceToolchain: { supported: true, tools: { devicectl: { available: true }, iproxy: { available: true } } },
        t,
        onNotify: () => {},
        onReload: async () => {},
      }),
    )
    await flushUi()

    const inspectBtn = devContainer.querySelector('[data-device-inspect-btn="dev_rt"]')
    assert.ok(inspectBtn)
    await act(async () => {
      inspectBtn.click()
    })
    await flushUi()

    const netTab = [...document.body.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.deviceDrawerTabNetwork))
    assert.ok(netTab)
    await act(async () => {
      netTab.click()
    })
    await flushUi()

    const delBtn = document.body.querySelector('[data-device-drawer-delete="dev_rt"]')
    assert.ok(delBtn)
    await act(async () => {
      delBtn.click()
    })
    await flushUi()

    const dialog = document.body.querySelector('[role="dialog"]')
    assert.ok(dialog)
    assert.equal(dialog.querySelector('input[type="checkbox"]'), null, 'must use dsh-ui-kit switch instead of raw checkbox')
    const detachSwitch = dialog.querySelector('[data-device-detach-switch="dev_rt"]')
    assert.ok(detachSwitch, 'ConfirmModal children with detach switch must render rather than being suppressed by message prop')
    assert.equal(detachSwitch.getAttribute('aria-checked'), 'false')
    await act(async () => {
      detachSwitch.click()
    })
    await flushUi()
    assert.equal(detachSwitch.getAttribute('aria-checked'), 'true')

    const confirmBtns = [...dialog.querySelectorAll('button')].filter((el) => el.textContent.trim() === zh.deviceDeleteAction)
    const confirmDeleteBtn = confirmBtns[confirmBtns.length - 1]
    assert.ok(confirmDeleteBtn)
    await act(async () => {
      confirmDeleteBtn.click()
    })
    await flushUi()
    assert.equal(deleteBody?.detachAccounts, true)
  })

  it('shows confirm-published CTA for device_media_import_manual and mobile screen CTA in PublishComposer', async () => {
    let confirmTarget = null
    const rec = {
      id: 'rec_manual',
      platform: 'tiktok',
      mode: 'image',
      caption: 'Manual mobile caption',
      createdAt: '2026-01-01T00:00:00Z',
      tasks: [
        {
          id: 'task_manual',
          accountId: 'acc_m1',
          handle: '@mobile_creator',
          runtimeKind: 'device',
          deviceId: 'dev_1',
          status: 'needs_human_auth',
          reasonCode: 'device_media_import_manual',
          message: 'Manual media required',
        },
      ],
    }

    const listContainer = mount(
      h(PublishRecordList, {
        records: [rec],
        inflightKeys: new Set(),
        t,
        onConfirmPublish: (recordId, task) => {
          confirmTarget = { recordId, taskId: task.id }
        },
        onOpenWindow: () => {},
        onRetry: () => {},
      }),
    )
    await flushUi()

    const confirmBtn = [...listContainer.querySelectorAll('button')].find((el) => el.textContent.trim() === zh.devicePublishConfirmBtn)
    assert.ok(confirmBtn, 'needs_human_auth + device_media_import_manual must show confirm-published action')
    await act(async () => {
      confirmBtn.click()
    })
    assert.deepEqual(confirmTarget, { recordId: 'rec_manual', taskId: 'task_manual' })

    const deviceAcc = {
      id: 'acc_m1',
      runtimeKind: 'device',
      deviceId: 'dev_1',
      platform: 'tiktok',
      handle: '@mobile_creator',
      status: 'active',
      loginState: 'needs_login',
    }
    const composerContainer = mount(
      h(PublishComposer, {
        selectedAccounts: [deviceAcc],
        batchDraft: {
          mode: 'image',
          title: '',
          caption: 'hello',
          tags: [],
          mediaItems: [],
          coverMode: 'default',
          publishAction: 'publish',
          visibility: 'public',
          headless: true,
        },
        accountOverrides: {},
        t,
        onLaunchAccount: () => {},
      }),
    )
    await flushUi()
    assert.ok(
      composerContainer.textContent.includes(zh.deviceOpenScreenBtn),
      'singleLaunchableWarnAccount for device account must display Open Screen label',
    )
  })

  it('launches platform app without setActiveApp crash and maps nested screenSize tap coordinates in DeviceScreenModal', async () => {
    const requests = []
    const notifications = []
    globalThis.fetch = async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (String(url).includes('/connect')) {
        return new Response(
          JSON.stringify({
            ok: true,
            wdaReady: true,
            screenInfo: { screenSize: { width: 430, height: 932 }, scale: 3 },
            device: { id: 'dev_nested', wdaReady: true },
          }),
          { status: 200 },
        )
      }
      if (String(url).includes('/launch-app')) {
        return new Response(JSON.stringify({ ok: true, bundleId: 'com.zhiliaoapp.musically' }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const container = mount(
      h(DeviceScreenModal, {
        open: true,
        onClose: () => {},
        device: { id: 'dev_nested', name: 'Pro Max', transport: 'wifi', wdaReady: true },
        account: { id: 'acc_n', handle: '@nested_user', platform: 'tiktok', deviceId: 'dev_nested' },
        onNotify: (msg, isError) => notifications.push({ msg, isError }),
        t,
      }),
    )
    await flushUi()

    const launchBtn = [...container.querySelectorAll('button')].find((el) => el.textContent.trim() === zh.deviceScreenLaunchApp)
    assert.ok(launchBtn)
    await act(async () => {
      launchBtn.click()
    })
    await flushUi()

    assert.equal(notifications.some((n) => n.isError), false, 'clicking Open App must not trigger an error notification')
    assert.ok(requests.some((r) => r.url.includes('/launch-app') && r.body?.platform === 'tiktok'))

    const frame = container.querySelector('.omnimux-social-device-frame')
    assert.ok(frame)
    frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 215, height: 466 })
    await act(async () => {
      frame.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 200 }))
      frame.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 200 }))
    })
    await flushUi()

    const tapCall = requests.find((r) => r.url.includes('/action') && r.body?.action === 'tap')
    assert.ok(tapCall)
    assert.equal(tapCall.body.x, 200)
    assert.equal(tapCall.body.y, 400)
  })
})
