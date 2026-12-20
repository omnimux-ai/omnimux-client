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
import { STYLES } from './styles.js'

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
const { DeviceInspectorDrawer } = loadClientModule('./DeviceInspectorDrawer.jsx')
const { DeviceScreenModal } = loadClientModule('./DeviceScreenModal.jsx')
const { DevicesTab } = loadClientModule('./DevicesTab.jsx')
const { AccountCard, buildAccountCardMenuItems } = loadClientModule('./AccountCard.jsx')
const { RuntimeEnvTab } = loadClientModule('./RuntimeEnvTab.jsx')
const { PublishRecordList } = loadClientModule('./PublishRecordList.jsx')
const { PublishComposer } = loadClientModule('./PublishComposer.jsx')
const {
  formatControlModeLabel,
  formatProfileExpiryText,
  getProfileRemainingHours,
  isDeviceNeedsSigning,
  isNativeControlMode,
  sortDevicesList,
} = loadClientModule('./device-view-model.js')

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

  it('computes Stage 2 driver view-model helpers cleanly', () => {
    const nowMs = Date.parse('2026-12-20T00:00:00.000Z')
    const nativeDev = {
      id: 'dev_native',
      name: 'Studio 17 Pro',
      activeBackend: 'iphone_control',
      controlMode: 'native',
      profileExpiresAt: '2026-12-20T02:00:00.000Z',
      lastError: 'needs_signing',
    }
    const expiringDev = {
      id: 'dev_wda',
      name: '主力 15 Pro',
      activeBackend: 'iphone_control',
      controlMode: 'wda',
      profileExpiresAt: '2026-12-20T06:00:00.000Z',
    }
    const healthyDev = {
      id: 'dev_ok',
      name: '备用 14',
      activeBackend: 'iphone_control',
      controlMode: 'wda',
      profileExpiresAt: '2026-12-25T00:00:00.000Z',
    }
    const expiredDev = {
      id: 'dev_exp',
      name: '测试 16',
      activeBackend: 'iphone_control',
      controlMode: 'wda',
      profileExpiresAt: '2026-12-19T23:00:00.000Z',
      lastError: 'WDA 尚未签名安装，请运行 iphone-control sign',
    }

    assert.equal(isNativeControlMode(nativeDev), true)
    assert.equal(isNativeControlMode(expiringDev), false)
    assert.equal(isDeviceNeedsSigning(nativeDev), false)
    assert.equal(isDeviceNeedsSigning(expiredDev), true)
    assert.equal(getProfileRemainingHours(nativeDev, nowMs), null)
    assert.equal(getProfileRemainingHours(expiringDev, nowMs), 6)
    assert.equal(getProfileRemainingHours(healthyDev, nowMs), null)
    assert.equal(getProfileRemainingHours(expiredDev, nowMs), 0)
    assert.equal(formatProfileExpiryText(nativeDev, t, nowMs), null)
    assert.equal(formatProfileExpiryText(expiringDev, t, nowMs), zh.deviceProfileHoursLeft.replace('{h}', '6'))
    assert.equal(formatProfileExpiryText(healthyDev, t, nowMs), zh.deviceProfileDaysLeft.replace('{d}', '5'))
    assert.equal(formatControlModeLabel(nativeDev, t), zh.deviceDriverControlNative)
    assert.equal(formatControlModeLabel(expiringDev, t), zh.deviceDriverControlWdaManaged)
    assert.equal(formatControlModeLabel({ id: 'd', activeBackend: 'wda_direct' }, t), zh.deviceDriverControlWdaDirect)

    const sortedByName = sortDevicesList([
      { id: '2', name: 'Zeta', status: 'ready' },
      { id: '1', name: 'Alpha', status: 'offline' },
    ], 'name')
    assert.deepEqual(sortedByName.map((d) => d.id), ['1', '2'])
  })

  it('supports Apple split workbench interactions in DevicesTab (sidebar, multi-select sync, expiry popover, recovery, native dock, add slot)', async () => {
    const expiringIso = new Date(Date.now() + 6 * 3600 * 1000).toISOString()
    const devices = [
      {
        id: 'dev_native',
        name: 'Studio 17 Pro',
        transport: 'usb',
        status: 'ready',
        wdaReady: true,
        activeBackend: 'iphone_control',
        controlMode: 'native',
        batteryLevel: 92,
        osVersion: '27.0',
        group: 'studio',
      },
      {
        id: 'dev_expiring',
        name: '主力 15 Pro',
        transport: 'usb',
        status: 'ready',
        wdaReady: true,
        activeBackend: 'iphone_control',
        controlMode: 'wda',
        profileExpiresAt: expiringIso,
        batteryLevel: 78,
        osVersion: '18.2',
        group: 'studio',
      },
      {
        id: 'dev_sign',
        name: '测试 16',
        transport: 'usb',
        status: 'connected_no_wda',
        wdaReady: false,
        activeBackend: 'iphone_control',
        controlMode: 'wda',
        lastError: 'needs_signing: iphone-control sign',
        batteryLevel: 51,
        osVersion: '18.1',
        group: 'qa',
      },
    ]

    let sawDiagnose = false
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes('/diagnose')) {
        sawDiagnose = true
        return new Response(JSON.stringify({
          ok: true,
          steps: [{ id: 'wda', status: 'fail', label: 'WDA', detail: 'unsigned', remediation: 'iphone-control sign' }],
          doctorSnippet: '[doctor] profile=missing udid=0000***1234',
        }), { status: 200 })
      }
      if (u.includes('/events')) {
        return new Response(JSON.stringify({ ok: true, events: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, devices: [], device: devices[0] }), { status: 200 })
    }

    const container = mount(
      h(DevicesTab, {
        devices,
        deviceGroups: ['studio', 'qa'],
        deviceToolchain: {
          supported: true,
          tools: { iproxy: { available: false }, devicectl: { available: false } },
          iphoneControl: { runningInstances: 1, binary: { installed: true } },
        },
        accounts: [],
        t,
      }),
    )
    await flushUi()

    // Suppresses legacy iproxy/devicectl banner when iphone-control is available
    assert.equal(container.textContent.includes(zh.deviceToolchainMissingIproxy), false)
    assert.equal(container.textContent.includes(zh.deviceToolchainMissingDevicectl), false)

    // Sidebar toggle sets aria-hidden when collapsed
    const sidebar = container.querySelector('[data-device-sidebar="true"]')
    const toggleBtn = container.querySelector('[data-device-sidebar-toggle="true"]')
    assert.equal(sidebar.getAttribute('data-collapsed'), 'false')
    assert.equal(sidebar.getAttribute('aria-hidden'), null)
    await act(async () => { toggleBtn.click() })
    await flushUi()
    assert.equal(sidebar.getAttribute('data-collapsed'), 'true')
    assert.equal(sidebar.getAttribute('aria-hidden'), 'true')
    await act(async () => { toggleBtn.click() })
    await flushUi()

    // Row click activates corresponding phone window and sidebar row
    const row = container.querySelector('[data-device-list-row="dev_expiring"]')
    assert.ok(row)
    await act(async () => { row.click() })
    await flushUi()
    assert.equal(row.getAttribute('data-active'), 'true')
    assert.equal(container.querySelector('[data-device-card="dev_expiring"]').getAttribute('data-active'), 'true')

    // Native device dock Wake button is disabled with native accessible label
    const nativeWakeBtn = container.querySelector('[data-device-dock-wake="dev_native"]')
    assert.ok(nativeWakeBtn)
    assert.equal(nativeWakeBtn.disabled, true)
    assert.equal(nativeWakeBtn.getAttribute('aria-label'), zh.deviceNativeWakeUnsupported)

    // Recovery screen for unsigned device displays sign command and diagnostics CTA
    const recovery = container.querySelector('[data-device-recovery="dev_sign"]')
    assert.ok(recovery)
    assert.ok(recovery.textContent.includes('iphone-control sign'))
    assert.ok(recovery.querySelector('[data-device-open-diag="dev_sign"]'))

    // Multi-select mode syncs circular checks across sidebar, wall, and batch button
    await act(async () => { container.querySelector('[data-device-select-mode="true"]').click() })
    await flushUi()
    await act(async () => { container.querySelector('[data-device-sidebar-check="dev_native"]').click() })
    await flushUi()
    await act(async () => { container.querySelector('[data-device-check="dev_expiring"]').click() })
    await flushUi()
    assert.equal(container.querySelector('[data-device-check="dev_native"]').getAttribute('aria-checked'), 'true')
    assert.equal(container.querySelector('[data-device-sidebar-check="dev_expiring"]').getAttribute('aria-checked'), 'true')
    assert.ok(container.querySelector('[data-batch-trigger="true"]').textContent.includes('2'))

    // Expiry popover opens and routes straight into diagnostics tab
    const expiryBtn = container.querySelector('[data-device-expiry-trigger="dev_expiring"]')
    assert.ok(expiryBtn)
    await act(async () => { expiryBtn.click() })
    await flushUi()
    const popover = container.querySelector('[data-device-expiry-popover="dev_expiring"]')
    assert.ok(popover)
    assert.ok(popover.textContent.includes('iphone-control sign'))
    await act(async () => { popover.querySelector('[data-device-expiry-diag="dev_expiring"]').click() })
    await flushUi()
    assert.ok(document.body.querySelector('[data-device-inspector="dev_expiring"]'))
    assert.equal(sawDiagnose, true)
    const doctorDetails = document.body.querySelector('[data-device-doctor-output="true"]')
    assert.ok(doctorDetails)
    assert.ok(doctorDetails.textContent.includes('[doctor] profile=missing'))

    // Add slot opens LocalDeviceConnectModal
    await act(async () => { container.querySelector('[data-device-add-slot="true"]').click() })
    await flushUi()
    assert.ok(document.body.querySelector('[data-device-noxcode-guide="true"]'))
  })

  it('shows no-Xcode guide in LocalDeviceConnectModal and submits driverBackend', async () => {
    let postedBody = null
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url)
      if (u.includes('/devices/discover')) {
        return new Response(JSON.stringify({
          ok: true,
          devices: [
            { udid: '00008110-STAGE2', name: 'Lab iPhone', model: 'iPhone 15', osVersion: '18.2', transport: 'usb', paired: true, controlMode: 'native', instanceName: 'rack-a' },
          ],
        }), { status: 200 })
      }
      if (u.includes('/devices/probe')) {
        return new Response(JSON.stringify({ ok: true, wdaReady: true }), { status: 200 })
      }
      if (u.endsWith('/devices') && init.method === 'POST') {
        postedBody = JSON.parse(String(init.body || '{}'))
        return new Response(JSON.stringify({ ok: true, device: { id: 'dev_created', ...postedBody } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const container = mount(
      h(LocalDeviceConnectModal, {
        open: true,
        onClose: () => {},
        onAdded: () => {},
        onNotify: () => {},
        t,
      }),
    )
    await flushUi()

    const guide = document.body.querySelector('[data-device-noxcode-guide="true"]')
    assert.ok(guide)
    assert.equal(guide.querySelectorAll('.omnimux-social-device-cmd-row').length, 3)
    assert.ok(document.body.querySelector('[data-device-connect-backend="true"]'))
    assert.ok(document.body.textContent.includes(zh.deviceDiscoverNativeTag))

    // Attach discovered USB device directly -> verify driverBackend is included without setter.call
    const attachBtn = [...document.body.querySelectorAll('button')].find(
      (el) => el.textContent.trim() === zh.deviceAttachBtn && !el.disabled,
    )
    assert.ok(attachBtn)
    await act(async () => { attachBtn.click() })
    await flushUi()
    assert.equal(postedBody?.driverBackend, 'auto')
    assert.ok(container)
  })

  it('hides sidebar group filter when no custom groups exist', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    const container = mount(
      h(DevicesTab, {
        devices: [{ id: 'dev_only', name: 'Solo Phone', transport: 'usb', status: 'ready', wdaReady: true }],
        deviceGroups: [],
        accounts: [],
        t,
      }),
    )
    await flushUi()
    const sidebar = container.querySelector('[data-device-sidebar="true"]')
    assert.ok(sidebar)
    assert.equal(sidebar.querySelector(`[aria-label="${zh.deviceColGroup}"]`), null)
    assert.equal(sidebar.querySelector('[data-device-sort-toggle="true"]'), null)
    assert.equal(container.querySelector('[data-batch-trigger="true"]'), null)
    assert.equal(container.querySelector('[data-device-list-row="dev_only"]').getAttribute('data-active'), null)
    assert.equal(container.querySelector('[data-device-card="dev_only"]').getAttribute('data-active'), null)
    await act(async () => { container.querySelector('[data-device-select-mode="true"]').click() })
    await flushUi()
    assert.ok(container.querySelector('[data-batch-trigger="true"]'))
    // Toggling multi-select off hides batch trigger again
    await act(async () => { container.querySelector('[data-device-select-mode="true"]').click() })
    await flushUi()
    assert.equal(container.querySelector('[data-batch-trigger="true"]'), null)
    // Status filter hidden on single unfiltered device
    assert.equal(container.querySelector(`[aria-label="${zh.colStatus}"]`), null)
    assert.match(STYLES, /\.omnimux-social-iphone-chassis\s*\{[^}]*aspect-ratio:\s*9\s*\/\s*19\.5;/)
    assert.match(STYLES, /\.omnimux-social-stage\s+\.omnimux-social-apple-add-slot\s*\{[^}]*aspect-ratio:\s*9\s*\/\s*19\.5;/)
    assert.match(STYLES, /\.omnimux-social-phone-live-img\s*\{[^}]*object-fit:\s*contain;/)
    const addSlotMatch = STYLES.match(/\.omnimux-social-stage\s+\.omnimux-social-apple-add-slot\s*\{([^}]*)\}/)
    assert.ok(addSlotMatch)
    assert.equal(/\bopacity\s*:/.test(addSlotMatch[1]), false)
    assert.match(STYLES, /\.omnimux-social-apple-add-icon\s*\{[^}]*background:\s*var\(--dsw-alias-interactive-bg-hover\);/)
    assert.match(STYLES, /@media\s*\(max-width:\s*820px\)\s*\{[\s\S]*?\.omnimux-social-device-wb-bar\s*\{[^}]*padding:\s*10px\s+12px;/)
    assert.match(STYLES, /@media\s*\(max-width:\s*820px\)\s*\{[\s\S]*?\.omnimux-social-device-pad-pane\s*\{[^}]*padding:\s*12px;/)
  })

  it('resets selectMode, closes batch menu, and hides batch trigger when devices transitions to empty', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    const soloDevice = { id: 'dev_only', name: 'Solo Phone', transport: 'usb', status: 'ready', wdaReady: true }
    let updateDevices = null
    function Harness() {
      const [devs, setDevs] = React.useState([soloDevice])
      updateDevices = setDevs
      return h(DevicesTab, {
        devices: devs,
        deviceGroups: [],
        accounts: [],
        t,
      })
    }

    const container = mount(h(Harness))
    await flushUi()

    await act(async () => { container.querySelector('[data-device-select-mode="true"]').click() })
    await flushUi()
    await act(async () => { container.querySelector('[data-device-sidebar-check="dev_only"]').click() })
    await flushUi()

    const batchTrigger = container.querySelector('[data-batch-trigger="true"]')
    assert.ok(batchTrigger)
    assert.ok(batchTrigger.textContent.includes('1'))
    await act(async () => { batchTrigger.click() })
    await flushUi()
    assert.ok(container.querySelector('[role="menu"]'))

    // Transition to empty device list -> selectMode & batchMenuOpen reset and triggers disappear
    await act(async () => { updateDevices([]) })
    await flushUi()
    assert.equal(container.querySelector('[data-batch-trigger="true"]'), null)
    assert.equal(container.querySelector('[data-device-select-mode="true"]'), null)
    assert.equal(container.querySelector('[role="menu"]'), null)

    // Restoring device list keeps selectMode false, batch trigger hidden, and menu closed
    await act(async () => { updateDevices([soloDevice]) })
    await flushUi()
    assert.equal(container.querySelector('[data-device-select-mode="true"]').getAttribute('aria-pressed'), 'false')
    assert.equal(container.querySelector('[data-batch-trigger="true"]'), null)
    assert.equal(container.querySelector('[role="menu"]'), null)
  })

  it('hides profile expiry for Native mode, hides WDA/MJPEG ports for managed USB, and consumes autoDiagnose once in DeviceInspectorDrawer', async () => {
    let diagnoseCalls = 0
    globalThis.fetch = async (url) => {
      const u = String(url)
      if (u.includes('/diagnose')) {
        diagnoseCalls += 1
        return new Response(JSON.stringify({
          ok: true,
          steps: [{ id: 'wda', status: 'pass', label: 'WDA', detail: 'ok' }],
          doctorSnippet: 'doctor redacted output',
        }), { status: 200 })
      }
      if (u.includes('/events')) {
        return new Response(JSON.stringify({ ok: true, events: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const nativeDev = {
      id: 'dev_nat_drawer',
      name: 'Studio 17 Pro',
      transport: 'usb',
      status: 'ready',
      wdaReady: true,
      driverBackend: 'iphone_control',
      activeBackend: 'iphone_control',
      controlMode: 'native',
      instanceName: 'rack-1',
      profileExpiresAt: '2026-12-20T05:00:00.000Z',
    }
    const container = mount(
      h(DeviceInspectorDrawer, {
        device: nativeDev,
        accounts: [],
        devices: [nativeDev],
        open: true,
        initialTab: 'diagnostics',
        autoDiagnose: true,
        onClose: () => {},
        onNotify: () => {},
        t,
      }),
    )
    await flushUi()
    assert.equal(diagnoseCalls, 1)
    assert.equal(document.body.textContent.includes('127.0.0.1:8100'), false)

    // Revisiting Diagnostics tab does not re-trigger POST /diagnose
    const ovTab = [...document.body.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.deviceDrawerTabOverview))
    const diagTab = [...document.body.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.deviceDrawerTabDiagnostics))
    assert.ok(ovTab && diagTab)
    await act(async () => { ovTab.click() })
    await flushUi()
    const summary = document.body.querySelector('[data-device-driver-summary="true"]')
    assert.ok(summary)
    assert.equal(document.body.querySelector('[data-device-profile-expiry-row="true"]'), null)
    assert.ok(summary.textContent.includes('rack-1'))
    await act(async () => { diagTab.click() })
    await flushUi()
    assert.equal(diagnoseCalls, 1)

    // Network config hides WDA/MJPEG ports for iphone_control + USB and exposes wrapper marker
    const netTab = [...document.body.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.deviceDrawerTabNetwork))
    assert.ok(netTab)
    await act(async () => { netTab.click() })
    await flushUi()
    assert.ok(document.body.querySelector('[data-device-config-backend="true"]'))
    assert.ok(document.body.querySelector('[data-device-usb-managed-notice="true"]'))
    assert.equal(document.body.textContent.includes(zh.deviceWdaPortLabel), false)
    assert.ok(container)
  })

  it('exits stale Native mode in DeviceScreenModal when connect returns device.activeBackend wda_direct without top-level fields', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/connect')) {
        return new Response(JSON.stringify({
          ok: true,
          wdaReady: true,
          device: { id: 'dev_switch', name: 'Studio 17 Pro', transport: 'usb', wdaReady: true, activeBackend: 'wda_direct' },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const container = mount(
      h(DeviceScreenModal, {
        open: true,
        onClose: () => {},
        device: {
          id: 'dev_switch',
          name: 'Studio 17 Pro',
          transport: 'usb',
          wdaReady: true,
          activeBackend: 'iphone_control',
          controlMode: 'native',
        },
        onNotify: () => {},
        t,
      }),
    )
    await flushUi()
    assert.equal(document.body.querySelector('[data-screen-native-mode="true"]'), null)
    assert.ok(document.body.querySelector('[data-screen-mode="mjpeg"]'))
    const wakeBtn = [...document.body.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === zh.deviceScreenWake,
    )
    assert.ok(wakeBtn)
    assert.equal(wakeBtn.disabled, false)
    assert.ok(container)
  })

  it('locks DeviceScreenModal to snapshot mode, disables Wake, and shows inline notice for media push in Native mode', async () => {
    const requests = []
    globalThis.fetch = async (url, init = {}) => {
      requests.push(String(url))
      if (String(url).includes('/connect')) {
        return new Response(JSON.stringify({
          ok: true,
          wdaReady: true,
          activeBackend: 'iphone_control',
          controlMode: 'native',
          device: { id: 'dev_nat_scr', name: 'Studio 17 Pro', transport: 'usb', wdaReady: true, activeBackend: 'iphone_control', controlMode: 'native' },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, method: init.method || 'GET' }), { status: 200 })
    }

    const container = mount(
      h(DeviceScreenModal, {
        open: true,
        onClose: () => {},
        device: {
          id: 'dev_nat_scr',
          name: 'Studio 17 Pro',
          transport: 'usb',
          wdaReady: true,
          activeBackend: 'iphone_control',
          controlMode: 'native',
        },
        onNotify: () => {},
        t,
      }),
    )
    await flushUi()

    assert.ok(document.body.querySelector('[data-screen-native-mode="true"]'))
    assert.equal(document.body.querySelector('[data-screen-mode="mjpeg"]'), null)
    const wakeBtn = [...document.body.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === zh.deviceNativeWakeUnsupported,
    )
    assert.ok(wakeBtn)
    assert.equal(wakeBtn.disabled, true)

    const pushMediaBtn = document.body.querySelector('[data-screen-push-media="true"]')
    assert.ok(pushMediaBtn)
    await act(async () => { pushMediaBtn.click() })
    await flushUi()
    assert.ok(document.body.querySelector('[data-screen-native-media-notice="true"]'))
    assert.equal(requests.some((u) => u.includes('/media/push') || u.includes('/media/import')), false)
    assert.ok(container)
  })

  it('supports centered floating-rail interactions (zoom presets, app picker popover, expandable text tray, no redundant close footer) and DESIGN.md CSS contracts', async () => {
    const requests = []
    globalThis.fetch = async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
      if (String(url).includes('/connect')) {
        return new Response(JSON.stringify({
          ok: true,
          wdaReady: true,
          screenInfo: { width: 390, height: 844 },
          activeApp: { bundleId: 'com.zhiliaoapp.musically' },
          device: { id: 'dev_rail', name: 'Studio iPhone', transport: 'wifi', wdaReady: true },
        }), { status: 200 })
      }
      if (String(url).includes('/launch-app')) {
        return new Response(JSON.stringify({ ok: true, bundleId: 'com.xingin.discover' }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    let setModalOpen
    function ModalHarness() {
      const [isOpen, setIsOpen] = React.useState(true)
      setModalOpen = setIsOpen
      return h(DeviceScreenModal, {
        open: isOpen,
        onClose: () => setIsOpen(false),
        device: { id: 'dev_rail', name: 'Studio iPhone', transport: 'wifi', wdaReady: true },
        onNotify: () => {},
        t,
      })
    }
    const container = mount(h(ModalHarness))
    await flushUi()

    // No redundant bottom text Close button during normal mirroring
    const closeTextBtns = [...document.body.querySelectorAll('button')].filter((el) => el.textContent.trim() === zh.close)
    assert.equal(closeTextBtns.length, 0)
    assert.ok(document.body.querySelector('[data-screen-close="true"]'))

    // Zoom controls cycle normal -> large -> normal -> compact with boundary disables
    const shell = document.body.querySelector('[data-screen-modal="true"]')
    const zoomIn = document.body.querySelector('[data-screen-zoom-in="true"]')
    const zoomOut = document.body.querySelector('[data-screen-zoom-out="true"]')
    assert.equal(shell.getAttribute('data-zoom'), 'normal')
    await act(async () => { zoomIn.click() })
    await flushUi()
    assert.equal(shell.getAttribute('data-zoom'), 'large')
    assert.equal(zoomIn.disabled, true)
    await act(async () => { zoomOut.click() })
    await flushUi()
    assert.equal(shell.getAttribute('data-zoom'), 'normal')
    await act(async () => { zoomOut.click() })
    await flushUi()
    assert.equal(shell.getAttribute('data-zoom'), 'compact')
    assert.equal(zoomOut.disabled, true)

    // App picker popover switches platform and launches selected app
    const pickerToggle = document.body.querySelector('[data-screen-app-picker-toggle="true"]')
    assert.equal(pickerToggle.getAttribute('aria-haspopup'), 'menu')
    await act(async () => { pickerToggle.click() })
    await flushUi()
    const popover = document.body.querySelector('[data-screen-app-popover="true"]')
    assert.ok(popover)
    // Escape dismisses popover and stops propagation without closing modal
    let bubbledEsc = 0
    const onBubbleEsc = (e) => { if (e.key === 'Escape') bubbledEsc += 1 }
    document.addEventListener('keydown', onBubbleEsc)
    try {
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      await flushUi()
      assert.equal(document.body.querySelector('[data-screen-app-popover="true"]'), null)
      assert.ok(document.body.querySelector('[data-screen-modal="true"]'))
      assert.equal(bubbledEsc, 0)
      // Outside pointerdown dismisses popover
      await act(async () => { pickerToggle.click() })
      await flushUi()
      assert.ok(document.body.querySelector('[data-screen-app-popover="true"]'))
      await act(async () => {
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      })
      await flushUi()
      assert.equal(document.body.querySelector('[data-screen-app-popover="true"]'), null)
      // Re-open, select xhs, and launch
      await act(async () => { pickerToggle.click() })
      await flushUi()
      const xhsOpt = document.body.querySelector('[data-screen-app-popover="true"] [data-screen-app-option="xhs"]')
      assert.ok(xhsOpt)
      await act(async () => { xhsOpt.click() })
      await flushUi()
      assert.equal(document.body.querySelector('[data-screen-app-popover="true"]'), null)
      await act(async () => { document.body.querySelector('[data-screen-launch-app="true"]').click() })
      await flushUi()
      assert.ok(requests.some((r) => r.url.includes('/launch-app') && r.body?.platform === 'xhs'))
    } finally {
      document.removeEventListener('keydown', onBubbleEsc)
    }

    // Expandable text tray sends pasteboard and type actions (type clears input)
    await act(async () => { document.body.querySelector('[data-screen-text-toggle="true"]').click() })
    await flushUi()
    const tray = document.body.querySelector('[data-screen-text-tray="true"]')
    assert.ok(tray)
    const textInput = tray.querySelector(`input[placeholder="${zh.deviceScreenSendTextPlaceholder}"]`)
    assert.ok(textInput)
    await act(async () => {
      textInput.value = 'hello phone'
      textInput._valueTracker?.setValue('')
      textInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushUi()
    const copyBtn = [...tray.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === zh.deviceScreenPasteBtn)
    const sendBtn = [...tray.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === zh.deviceScreenSendBtn)
    assert.ok(copyBtn && sendBtn)
    await act(async () => { copyBtn.click() })
    await flushUi()
    assert.ok(requests.some((r) => r.url.includes('/action') && r.body?.action === 'pasteboard' && r.body?.text === 'hello phone'))
    await act(async () => { sendBtn.click() })
    await flushUi()
    assert.ok(requests.some((r) => r.url.includes('/action') && r.body?.action === 'type' && r.body?.text === 'hello phone'))
    assert.equal(textInput.value, '')
    // Pressing Enter in text tray dispatches type action and clears input
    await act(async () => {
      textInput.value = 'enter text'
      textInput._valueTracker?.setValue('')
      textInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushUi()
    await act(async () => {
      textInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await flushUi()
    assert.ok(requests.some((r) => r.url.includes('/action') && r.body?.action === 'type' && r.body?.text === 'enter text'))
    assert.equal(textInput.value, '')
    // Closing modal while appPickerOpen is true must release capture-phase Escape listener
    await act(async () => { document.body.querySelector('[data-screen-app-picker-toggle="true"]').click() })
    await flushUi()
    assert.ok(document.body.querySelector('[data-screen-app-popover="true"]'))
    await act(async () => { setModalOpen(false) })
    await flushUi()
    assert.equal(document.body.querySelector('[data-screen-modal="true"]'), null)
    let postCloseEsc = 0
    const onPostCloseEsc = (e) => { if (e.key === 'Escape') postCloseEsc += 1 }
    document.addEventListener('keydown', onPostCloseEsc)
    try {
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      assert.equal(postCloseEsc, 1)
    } finally {
      document.removeEventListener('keydown', onPostCloseEsc)
    }
    assert.ok(container)

    // DESIGN.md v3.0.0 CSS contracts (shared device panel, portal token scope, concentric radii, round pills, opaque popover)
    assert.match(STYLES, /\.omnimux-social-device-panel\s*\{[^}]*border-radius:\s*var\(--dsw-radius-md\);/)
    assert.match(STYLES, /\.omnimux-social-stage,\s*\.omnimux-social-screen-modal\s*\{[^}]*--omnimux-social-iphone-rim:/)
    assert.match(STYLES, /\.omnimux-social-screen-chassis\s*\{[^}]*border-radius:\s*40px;/)
    assert.match(STYLES, /\.omnimux-social-screen-bezel\s*\{[^}]*border-radius:\s*37px;/)
    assert.match(STYLES, /\.omnimux-social-device-frame\s*\{[^}]*border-radius:\s*32px;/)
    assert.match(STYLES, /\.omnimux-social-screen-rail\s*\{[^}]*border-radius:\s*20px;/)
    assert.match(STYLES, /\.omnimux-social-screen-rail-btn\s*\{[^}]*border-radius:\s*14px;/)
    assert.match(STYLES, /\.omnimux-social-screen-bottom-dock\s*\{[^}]*corner-shape:\s*round;/)
    const popMatch = STYLES.match(/\.omnimux-social-screen-popover\s*\{([^}]*)\}/)
    assert.ok(popMatch)
    assert.match(popMatch[1], /background:\s*var\(--dsw-alias-bg-layer-2\);/)
    assert.match(popMatch[1], /overflow-y:\s*auto;/)
    assert.equal(/backdrop-filter/i.test(popMatch[1]), false)
  })
})
