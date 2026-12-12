import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ASSET_HUB_TAB_ID,
  ASSET_HUB_I18N_SPEC,
  PRIMARY_TABS,
  SECONDARY_FILTER_WHITELIST,
  createAssetHubNavStore,
} from '../src/asset-hub-store.js'
import * as hubStoreCopy from '../src/asset-hub-store.js?bundle=hub'
import * as assetsStoreCopy from '../src/asset-hub-store.js?bundle=assets'

test('asset-hub-store: manages nav state, filters, and resets cleanly', () => {
  assert.equal(ASSET_HUB_TAB_ID, 'omnimux:asset-hub')
  assert.deepEqual(PRIMARY_TABS, ['featured', 'assets', 'inspiration', 'products', 'trending', 'skills'])
  assert.equal(SECONDARY_FILTER_WHITELIST.assets[0], '全部')
  assert.equal(ASSET_HUB_I18N_SPEC.actions.fullscreen, '全屏')

  const store = createAssetHubNavStore()
  let notifications = 0
  const unsub = store.subscribe(() => {
    notifications += 1
  })

  store.setActiveTab('assets')
  assert.equal(store.getSnapshot().activeTab, 'assets')
  store.setActiveTab('invalid-tab')
  assert.equal(store.getSnapshot().activeTab, 'assets')

  store.setSecondaryFilter('assets', 'digital-human')
  assert.equal(store.getSnapshot().secondaryFilters.assets, '数字人')
  store.setSecondaryFilter('assets', 'All')
  assert.equal(store.getSnapshot().secondaryFilters.assets, '全部')

  store.setSearchQuery('serum')
  assert.equal(store.getSnapshot().searchQuery, 'serum')

  store.setIsFullscreen(true)
  assert.equal(store.getSnapshot().isFullscreen, true)
  assert.equal(notifications, 5)

  store.reset()
  assert.equal(store.getSnapshot().activeTab, 'featured')
  assert.equal(store.getSnapshot().searchQuery, '')
  assert.equal(store.getSnapshot().isFullscreen, false)
  unsub()
})

test('asset-hub-store: shares one global singleton via window.__omnimuxAssetHubNavStore across bundles', () => {
  assert.notEqual(hubStoreCopy.getGlobalAssetHubNavStore, assetsStoreCopy.getGlobalAssetHubNavStore)
  const hadWindow = 'window' in globalThis
  const prevWindow = globalThis.window
  const fakeWindow = {}
  globalThis.window = fakeWindow
  try {
    const a = hubStoreCopy.getGlobalAssetHubNavStore()
    const b = assetsStoreCopy.getGlobalAssetHubNavStore()
    assert.equal(a, b)
    assert.equal(fakeWindow.__omnimuxAssetHubNavStore, a)
    a.setActiveTab('products')
    assert.equal(b.getSnapshot().activeTab, 'products')
  } finally {
    if (hadWindow) globalThis.window = prevWindow
    else delete globalThis.window
  }
})
