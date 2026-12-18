import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { extractElementList } from './ios-element-list.js'
import { createIosDeviceDriver } from './ios-driver.js'
import { SCREEN_TRUST, planBatchExecution } from './ios-screen-trust.js'
import { WDA_LOW_LATENCY_SETTINGS, createWdaClient } from './ios-wda-client.js'
import { createDevicesStore } from './store.js'

const dirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-ios-fast-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])

function makeSampleSourceTree() {
  return {
    type: 'XCUIElementTypeApplication',
    label: 'Calculator',
    rect: { x: 0, y: 0, width: 390, height: 844 },
    children: [
      {
        type: 'XCUIElementTypeOther',
        label: '',
        rect: { x: 0, y: 0, width: 390, height: 844 },
        children: [
          {
            type: 'XCUIElementTypeSearchField',
            label: 'Search',
            value: 'hello',
            isFocused: '1',
            rect: { x: 16, y: 60, width: 358, height: 40 },
            children: [],
          },
          {
            type: 'XCUIElementTypeButton',
            label: 'Wi-Fi, HomeWiFi',
            rect: { x: 16, y: 120, width: 358, height: 48 },
            children: [
              {
                type: 'XCUIElementTypeImage',
                label: 'wifi-icon',
                rect: { x: 24, y: 132, width: 20, height: 20 },
              },
              {
                type: 'XCUIElementTypeStaticText',
                label: 'Wi-Fi',
                rect: { x: 56, y: 132, width: 80, height: 20 },
              },
            ],
          },
          {
            type: 'XCUIElementTypeSwitch',
            label: 'Airplane Mode',
            value: '0',
            rect: { x: 16, y: 180, width: 358, height: 44 },
          },
          {
            type: 'XCUIElementTypeKey',
            label: '5',
            rect: { x: 100, y: 500, width: 80, height: 80 },
          },
          {
            type: 'XCUIElementTypeKey',
            label: 'Multiply',
            rect: { x: 280, y: 410, width: 80, height: 80 },
          },
          {
            type: 'XCUIElementTypeButton',
            label: 'Equals',
            rect: { x: 280, y: 680, width: 80, height: 80 },
          },
          {
            type: 'XCUIElementTypeButton',
            label: 'Offscreen Tiny',
            rect: { x: 388, y: 842, width: 20, height: 20 },
          },
          {
            type: 'XCUIElementTypeKeyboard',
            isVisible: '1',
            rect: { x: 0, y: 560, width: 390, height: 284 },
            children: [
              {
                type: 'XCUIElementTypeKey',
                label: 'q',
                rect: { x: 5, y: 570, width: 34, height: 44 },
              },
            ],
          },
        ],
      },
    ],
  }
}

describe('P0 iOS WDA settings, ElementList observe, and ScreenTrust batch_actions', () => {
  it('auto-applies WDA low-latency settings once per session, re-applies after 404 session recovery, and ignores unsupported /appium/settings gracefully', async () => {
    const calls = []
    let failSettings = false
    let sessionSeq = 0
    let firstAction = true

    const client = createWdaClient({
      host: '127.0.0.1',
      wdaPort: 8100,
      fetchImpl: async (url, init) => {
        const u = new URL(url)
        const body = init?.body ? JSON.parse(String(init.body)) : null
        calls.push({ method: init?.method || 'GET', path: u.pathname + u.search, body })
        if (u.pathname === '/session') {
          sessionSeq += 1
          return new Response(JSON.stringify({ sessionId: `sess_${sessionSeq}` }), { status: 200 })
        }
        if (u.pathname.endsWith('/appium/settings')) {
          if (failSettings) {
            return new Response(JSON.stringify({ value: { error: 'unknown command' } }), { status: 404 })
          }
          return new Response(JSON.stringify({ value: body.settings }), { status: 200 })
        }
        if (u.pathname.endsWith('/actions')) {
          if (firstAction) {
            firstAction = false
            return new Response(JSON.stringify({ value: { error: 'invalid session id' } }), { status: 404 })
          }
          return new Response(JSON.stringify({ value: null }), { status: 200 })
        }
        return new Response(JSON.stringify({ value: null }), { status: 200 })
      },
    })

    // First action creates sess_1, applies settings, hits 404 on /actions, creates sess_2, re-applies settings, then succeeds
    const tap1 = await client.tap({ x: 50, y: 80 })
    assert.equal(tap1.ok, true)
    // Second action reuses sess_2 without re-sending /appium/settings
    const tap2 = await client.tap({ x: 60, y: 90 })
    assert.equal(tap2.ok, true)

    const settingsCalls = calls.filter((c) => c.path.endsWith('/appium/settings'))
    assert.equal(settingsCalls.length, 2)
    assert.deepEqual(settingsCalls[0].body, { settings: WDA_LOW_LATENCY_SETTINGS })
    assert.deepEqual(settingsCalls[1].body, { settings: WDA_LOW_LATENCY_SETTINGS })
    assert.equal(settingsCalls[1].path, '/session/sess_2/appium/settings')

    // Unsupported /appium/settings (404) must warn & degrade cleanly without breaking taps
    failSettings = true
    const clientNoSettings = createWdaClient({
      host: '127.0.0.1',
      wdaPort: 8100,
      fetchImpl: async (url, init) => {
        const u = new URL(url)
        if (u.pathname === '/session') return new Response(JSON.stringify({ sessionId: 'sess_legacy' }), { status: 200 })
        if (u.pathname.endsWith('/appium/settings')) return new Response(JSON.stringify({ value: { error: 'unsupported' } }), { status: 404 })
        return new Response(JSON.stringify({ value: null }), { status: 200 })
      },
    })
    const legacyTap = await clientNoSettings.tap({ x: 20, y: 30 })
    assert.equal(legacyTap.ok, true)
  })

  it('extractElementList filters containers, nested duplicates, offscreen items, and soft-keyboard subtree while numbering visible items', () => {
    const res = extractElementList(makeSampleSourceTree())
    assert.equal(res.screen.width, 390)
    assert.equal(res.screen.height, 844)
    assert.equal(res.keyboardVisible, true)
    assert.equal(res.focusedElement?.index, 1)
    assert.equal(res.focusedElement?.kind, 'SearchField')

    const labels = res.elements.map((e) => e.label)
    assert.deepEqual(labels, [
      'Search (hello)',
      'Wi-Fi, HomeWiFi',
      'Airplane Mode (off)',
      '5',
      'Multiply',
      'Equals',
    ])
    assert.equal(res.elements[0].isTextInput, true)
    assert.equal(res.elements[3].isKey, true)
    assert.equal(res.elements[5].index, 6)
    assert.ok(res.elementSummary.includes('1 SearchField "Search (hello)" at 195,80'))
    assert.ok(res.elementSummary.includes('3 Switch "Airplane Mode (off)" at 195,202'))
  })

  it('observe fetches source+screenshot+activeApp in parallel, compresses PNG to 1x JPEG via sips, cleans temp dirs, and falls back to PNG when sips fails', async () => {
    const dir = await makeTempDir()
    const devicesStore = createDevicesStore({ devicesFile: join(dir, 'devices.json') })
    const dev = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'wifi',
      host: '192.168.1.40',
      name: 'Fast Observe Phone',
    })

    const requestedPaths = []
    let sipsShouldFail = false
    let observedTempDir = null

    const driver = createIosDeviceDriver({
      devicesStore,
      platform: 'darwin',
      execFileImpl: async (bin, args) => {
        if (bin === '/usr/bin/sips') {
          const outIdx = args.indexOf('--out') + 1
          observedTempDir = dirname(args[outIdx])
          if (sipsShouldFail) {
            throw new Error('sips simulated error')
          }
          await writeFile(args[outIdx], JPEG_BYTES)
          return { stdout: '', stderr: '' }
        }
        return { stdout: '', stderr: '' }
      },
      fetchImpl: async (url) => {
        const u = new URL(url)
        requestedPaths.push(u.pathname + u.search)
        if (u.pathname === '/source') {
          return new Response(JSON.stringify({ value: makeSampleSourceTree() }), { status: 200 })
        }
        if (u.pathname === '/screenshot') {
          return new Response(JSON.stringify({ value: PNG_BYTES.toString('base64') }), { status: 200 })
        }
        if (u.pathname === '/wda/activeAppInfo') {
          return new Response(JSON.stringify({ value: { bundleId: 'com.apple.calculator' } }), { status: 200 })
        }
        if (u.pathname === '/wda/screen') {
          return new Response(JSON.stringify({ value: { screenSize: { width: 390, height: 844 } } }), { status: 200 })
        }
        return new Response(JSON.stringify({ value: null }), { status: 200 })
      },
    })

    const obs1 = await driver.observe(dev.id)
    assert.equal(obs1.ok, true)
    assert.equal(obs1.observationId, 'obs_1')
    assert.equal(obs1.appBundleId, 'com.apple.calculator')
    assert.equal(obs1.elementCount, 6)
    assert.equal(obs1.image?.mimeType, 'image/jpeg')
    assert.equal(obs1.image?.compressed, true)
    assert.equal(obs1.image?.bytes, JPEG_BYTES.length)
    assert.ok(observedTempDir && !existsSync(observedTempDir), 'sips temp dir must be cleaned up')
    assert.ok(requestedPaths.some((p) => p.startsWith('/source?format=json&excluded_attributes=')))

    // Second observe reuses cached screenInfo and falls back to PNG when sips fails
    sipsShouldFail = true
    const screenInfoCallsBefore = requestedPaths.filter((p) => p === '/wda/screen').length
    const obs2 = await driver.observe(dev.id)
    const screenInfoCallsAfter = requestedPaths.filter((p) => p === '/wda/screen').length
    assert.equal(screenInfoCallsAfter, screenInfoCallsBefore, 'screenInfo should be cached across observes')
    assert.equal(obs2.observationId, 'obs_2')
    assert.equal(obs2.image?.mimeType, 'image/png')
    assert.equal(obs2.image?.compressed, false)

    await driver.dispose()
  })

  it('batch_actions coalesces consecutive keypad/safe taps into one W3C /actions RPC with bounded jitter and stops safely on ScreenTrust boundary', async () => {
    const dir = await makeTempDir()
    const devicesStore = createDevicesStore({ devicesFile: join(dir, 'devices.json') })
    const dev = await devicesStore.upsert({
      provider: 'local',
      os: 'ios',
      transport: 'wifi',
      host: '192.168.1.41',
      name: 'Batch Trust Phone',
    })

    const wdaActionRequests = []
    const wdaKeyRequests = []
    const driver = createIosDeviceDriver({
      devicesStore,
      platform: 'linux',
      fetchImpl: async (url, init) => {
        const u = new URL(url)
        const body = init?.body ? JSON.parse(String(init.body)) : null
        if (u.pathname === '/session') return new Response(JSON.stringify({ sessionId: 's_batch' }), { status: 200 })
        if (u.pathname === '/source') return new Response(JSON.stringify({ value: makeSampleSourceTree() }), { status: 200 })
        if (u.pathname === '/screenshot') return new Response(JSON.stringify({ value: PNG_BYTES.toString('base64') }), { status: 200 })
        if (u.pathname === '/wda/activeAppInfo') return new Response(JSON.stringify({ value: { bundleId: 'com.apple.calculator' } }), { status: 200 })
        if (u.pathname === '/wda/screen') return new Response(JSON.stringify({ value: { width: 390, height: 844 } }), { status: 200 })
        if (u.pathname.endsWith('/actions')) {
          wdaActionRequests.push(body)
          return new Response(JSON.stringify({ value: null }), { status: 200 })
        }
        if (u.pathname.endsWith('/wda/keys')) {
          wdaKeyRequests.push(body)
          return new Response(JSON.stringify({ value: null }), { status: 200 })
        }
        return new Response(JSON.stringify({ value: null }), { status: 200 })
      },
    })

    // 1) Coalesce Key '5' (#4) -> Key 'Multiply' (#5) -> Key '5' (#4) -> Button 'Equals' (#6) into ONE /actions request
    const obsA = await driver.observe(dev.id, { includeImage: false })
    assert.equal(obsA.image, null)

    const calcRes = await driver.performBatchActions(dev.id, {
      observationId: obsA.observationId,
      actions: [
        { action: 'tap', elementIndex: 4 },
        { action: 'tap', elementIndex: 5 },
        { action: 'tap', elementIndex: 4 },
        { action: 'tap', elementIndex: 6 },
      ],
    })
    assert.equal(calcRes.executedCount, 4)
    assert.equal(calcRes.skippedCount, 0)
    assert.equal(calcRes.tapBatchesUsed, 1)
    assert.equal(calcRes.finalTrust, SCREEN_TRUST.UNKNOWN)
    assert.equal(wdaActionRequests.length, 1, '4 consecutive taps should reach WDA in 1 HTTP /actions request')
    const pointerSeq = wdaActionRequests[0].actions[0].actions
    assert.equal(pointerSeq.filter((step) => step.type === 'pointerDown').length, 4)

    // Button 'Equals' moved trust to UNKNOWN so cached observation was cleared; stale elementIndex tap must fail
    await assert.rejects(
      () => driver.performAction(dev.id, { action: 'tap', elementIndex: 4 }),
      (err) => err.code === 'conflict' && err.details?.reason === 'missing-observation',
    )

    // 2) Focus flow: tap(SearchField #1) -> type -> enter completes in 1 batch
    const obsB = await driver.observe(dev.id, { includeImage: false })
    const searchRes = await driver.performBatchActions(dev.id, {
      observationId: obsB.observationId,
      actions: [
        { action: 'tap', elementIndex: 1 },
        { action: 'type', text: 'cats' },
        { action: 'enter' },
      ],
    })
    assert.equal(searchRes.executedCount, 3)
    assert.equal(searchRes.skippedCount, 0)
    assert.equal(searchRes.finalTrust, SCREEN_TRUST.UNKNOWN)
    assert.equal(wdaKeyRequests.length, 2)
    assert.deepEqual(wdaKeyRequests[1], { value: ['\n'] })

    // 3) Safety truncation: tap(SearchField #1) -> type -> tap(Button #2) stops BEFORE tap(Button #2)
    const obsC = await driver.observe(dev.id, { includeImage: false })
    const actionsBeforeTrunc = wdaActionRequests.length
    const truncRes = await driver.performBatchActions(dev.id, {
      observationId: obsC.observationId,
      actions: [
        { action: 'tap', elementIndex: 1 },
        { action: 'type', text: 'hi' },
        { action: 'tap', elementIndex: 2 },
      ],
    })
    assert.equal(truncRes.executedCount, 2)
    assert.equal(truncRes.skippedCount, 1)
    assert.equal(truncRes.stopReason, 'screen_trust_lost')
    assert.equal(truncRes.stoppedAtIndex, 2)
    assert.equal(truncRes.finalTrust, SCREEN_TRUST.FOCUS_ONLY)
    assert.equal(wdaActionRequests.length - actionsBeforeTrunc, 1, 'truncated tap must not reach WDA')

    // 4) Stale observationId rejected cleanly
    const obsD = await driver.observe(dev.id, { includeImage: false })
    await assert.rejects(
      () => driver.performBatchActions(dev.id, {
        observationId: obsC.observationId,
        actions: [{ action: 'home' }],
      }),
      (err) => err.code === 'conflict' && err.details?.reason === 'stale-observation',
    )
    assert.ok(obsD.observationId)

    // 5) observeAfter returns fresh post-batch observation
    const afterRes = await driver.performBatchActions(dev.id, {
      actions: [{ action: 'home' }],
      observeAfter: true,
      includeImage: false,
    })
    assert.equal(afterRes.executedCount, 1)
    assert.ok(afterRes.observation?.observationId)
    assert.notEqual(afterRes.observation.observationId, obsD.observationId)

    await driver.dispose()
  })

  it('planBatchExecution rejects malformed or oversized action batches before touching WDA', () => {
    const obs = extractElementList(makeSampleSourceTree())
    assert.throws(() => planBatchExecution([], obs), { code: 'invalid-input' })
    assert.throws(() => planBatchExecution(new Array(17).fill({ action: 'home' }), obs), { code: 'invalid-input' })
    assert.throws(() => planBatchExecution([{ action: 'tap', elementIndex: 99 }], obs), { code: 'invalid-input' })
    assert.throws(() => planBatchExecution([{ action: 'tap', x: 999, y: 100 }], obs), { code: 'invalid-input' })
  })
})
