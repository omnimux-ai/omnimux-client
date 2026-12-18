import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { STAGE_CSS_CLASS_MAP } from './conversation-box.js'
import { NAV_RAIL_BOTTOM_ITEMS } from './nav-rail-constants.js'
import { resolvePinnedRailEntries } from './nav-rail-host.js'
import { NAV_RAIL_PINNED_MORE_STORAGE_KEY, resetNavRailPinsForTests } from './nav-rail-pins.js'
import {
  EXPLORE_MENU_ITEMS,
  filterExploreItemsForChannel,
  isAlphaEntry,
  isAlphaExploreItem,
  resolveExploreMenuItems,
  setReleaseChannelForTests,
} from './sidebar-coordinator.js'
import { WORKBENCH_TAB_TITLE_FALLBACKS, WORKBENCH_TAB_TITLE_FALLBACKS_EN } from './workbench/focus-state.js'
import { sweepRetiredWorkbenchTabs } from './workbench/sidebar-controller.js'
import { WORKBENCH_OCCUPANTS } from '../workbench/contract.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../../../..')

function makeTabState(tabs) {
  return {
    width: 780,
    panelOpen: true,
    activePane: 'main',
    splits: {
      kind: 'leaf',
      id: 'main',
      tabs,
    },
  }
}

test('E2E: retired omnimux-device is declared in tiers.retired with zero active hub entries while omnimux-social and remote-control remain intact', async () => {
  assert.equal(existsSync(join(repoRoot, 'plugins/plugins/omnimux-device')), false, 'omnimux-device package dir must not exist')

  const tiers = JSON.parse(readFileSync(join(repoRoot, 'app/config/plugin-tiers.json'), 'utf8')).tiers
  assert.equal(tiers.retired.includes('omnimux-device'), true, 'omnimux-device must be registered in tiers.retired')
  assert.equal(tiers.beta.includes('omnimux-social'), true, 'omnimux-social must remain in tiers.beta')

  assert.equal(
    EXPLORE_MENU_ITEMS.some((item) => item.id === 'device' || item.pluginId === 'omnimux-device' || item.label === '移动设备'),
    false,
    'EXPLORE_MENU_ITEMS must not contain retired device entry',
  )
  assert.deepEqual(
    filterExploreItemsForChannel(EXPLORE_MENU_ITEMS, 'development').map((item) => item.label),
    ['图像生成', '视频剪辑'],
  )
  assert.deepEqual(
    filterExploreItemsForChannel(EXPLORE_MENU_ITEMS, 'production').map((item) => item.label),
    ['图像生成', '视频剪辑'],
  )
  assert.equal(EXPLORE_MENU_ITEMS.at(-1)?.id, 'clip')
  assert.equal(EXPLORE_MENU_ITEMS.at(-1)?.dividerAfter, true, 'clip dividerAfter remains for runtime plugins')

  setReleaseChannelForTests('development')
  try {
    assert.equal(resolveExploreMenuItems().some((item) => item.id === 'device' || item.pluginId === 'omnimux-device'), false)
  } finally {
    setReleaseChannelForTests(null)
  }

  assert.equal(isAlphaEntry('omnimux-device'), false)
  assert.equal(isAlphaEntry('omnimux-device-entry'), false)
  assert.equal(isAlphaExploreItem({ id: 'device', pluginId: 'omnimux-device', tabId: 'omnimux-device:library' }), false)

  assert.equal(Object.hasOwn(STAGE_CSS_CLASS_MAP, 'omnimux-device'), false)
  assert.equal(STAGE_CSS_CLASS_MAP['omnimux-social'], 'omnimux-social-stage')

  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-device:library'), false)
  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-device:workbench'), false)
  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-social:workbench'), true)
  assert.equal(Object.hasOwn(WORKBENCH_TAB_TITLE_FALLBACKS, 'omnimux-device:library'), false)
  assert.equal(Object.hasOwn(WORKBENCH_TAB_TITLE_FALLBACKS_EN, 'omnimux-device:library'), false)
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS['omnimux-social:workbench'], '社媒运营')

  assert.equal(NAV_RAIL_BOTTOM_ITEMS.some((item) => item.id === 'remote-control' && item.label === '远程控制'), true)

  const built = await build({
    absWorkingDir: here,
    stdin: {
      contents: "export { localizeMoreLabel } from './explore-more-menu.jsx'\n",
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: '__retireDeviceMoreCheck',
    platform: 'browser',
    jsx: 'automatic',
    logLevel: 'warning',
  })
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { runScripts: 'dangerously', url: 'http://localhost/' })
  try {
    const script = dom.window.document.createElement('script')
    script.textContent = built.outputFiles.at(0).text
    dom.window.document.body.append(script)
    assert.equal(dom.window.__retireDeviceMoreCheck.localizeMoreLabel('device', '移动设备', { documentElement: { lang: 'en-US' } }), '移动设备')
  } finally {
    dom.window.close()
  }
})

test('E2E: sweepRetiredWorkbenchTabs closes stale omnimux-device tabs without closing omnimux-social and resolves pinned rail without legacy device', () => {
  const closed = []
  const snapshot = {
    sessionId: 'e2e-retire-device',
    state: makeTabState([
      { id: 'tab:dev-lib', type: 'omnimux-device:library', title: '移动设备' },
      { id: 'tab:dev-wb', type: 'omnimux-device:workbench', title: '移动设备' },
      { id: 'tab:social', type: 'omnimux-social:workbench', title: '社媒运营' },
    ]),
  }
  const service = {
    getSnapshot() { return snapshot },
    closeTab(id, scope) { closed.push({ id, scope }) },
  }
  assert.equal(sweepRetiredWorkbenchTabs(service), 2)
  assert.deepEqual(closed, [
    { id: 'tab:dev-lib', scope: { sessionId: 'e2e-retire-device' } },
    { id: 'tab:dev-wb', scope: { sessionId: 'e2e-retire-device' } },
  ])

  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  try {
    resetNavRailPinsForTests()
    dom.window.localStorage.setItem(
      NAV_RAIL_PINNED_MORE_STORAGE_KEY,
      JSON.stringify(['device', 'clip', 'omnimux-device', 'image-generation']),
    )
    const resolved = resolvePinnedRailEntries(dom.window.document)
    assert.deepEqual(resolved.map((entry) => entry.pinId), ['clip', 'image-generation'])
  } finally {
    resetNavRailPinsForTests()
    globalThis.window = previousWindow
    globalThis.document = previousDocument
    dom.window.close()
  }
})
