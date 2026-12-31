import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EXPLORE_MENU_ITEMS, filterExploreItemsForChannel, isAlphaEntry } from '../../src/client/sidebar-coordinator.js'
import { WORKBENCH_TAB_TITLE_FALLBACKS, WORKBENCH_TAB_TITLE_FALLBACKS_EN } from '../../src/client/workbench/focus-state.js'
import { STAGE_CSS_CLASS_MAP } from '../../src/client/conversation-box.js'
import { mountHubHttp } from '../../src/host/http.js'
import { WORKBENCH_OCCUPANTS } from '../../src/workbench/contract.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../../../..')
const hubRoot = resolve(here, '../..')

test('E2E: retired legacy social plugins have zero active entries while omnimux-social & analytics hub /omnimux/accounts bridge remain intact', async () => {
  for (const dir of ['omnimux-accounts', 'omnimux-publish', 'omnimux-pibrowse']) {
    assert.equal(existsSync(join(repoRoot, 'plugins/plugins', dir)), false, `${dir} directory must be removed`)
  }

  const tiers = JSON.parse(readFileSync(join(repoRoot, 'app/config/plugin-tiers.json'), 'utf8')).tiers
  assert.ok(tiers.retired.includes('omnimux-accounts'))
  assert.ok(tiers.retired.includes('omnimux-publish'))
  assert.ok(tiers.retired.includes('omnimux-pibrowse'))
  assert.ok(tiers.beta.includes('omnimux-social'))

  const lifecycle = JSON.parse(readFileSync(join(hubRoot, 'src/plugin-lifecycle.json'), 'utf8'))
  assert.equal(Object.hasOwn(lifecycle, 'omnimux-accounts'), false)
  assert.equal(Object.hasOwn(lifecycle, 'omnimux-publish'), false)
  assert.equal(Object.hasOwn(lifecycle, 'omnimux-pibrowse'), false)
  assert.equal(Object.hasOwn(lifecycle, 'omnimux-social'), false)

  const appsCatalog = JSON.parse(readFileSync(join(hubRoot, 'apps/catalog.json'), 'utf8'))
  assert.equal(appsCatalog.apps.some((app) => app?.spec?.name === 'omnimux-accounts'), false)

  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-accounts:library'), false)
  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-publish:library'), false)
  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-social:workbench'), true)
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS['omnimux-social:workbench'], '社媒运营')
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS_EN['omnimux-social:workbench'], 'Social Ops')
  assert.equal(Object.hasOwn(STAGE_CSS_CLASS_MAP, 'omnimux-accounts'), false)
  assert.equal(Object.hasOwn(STAGE_CSS_CLASS_MAP, 'omnimux-publish'), false)
  assert.equal(STAGE_CSS_CLASS_MAP['omnimux-social'], 'omnimux-social-stage')

  assert.equal(
    EXPLORE_MENU_ITEMS.some((item) => ['omnimux-accounts', 'omnimux-publish', 'omnimux-pibrowse', 'omnimux-device'].includes(item.pluginId)),
    false,
  )
  assert.deepEqual(
    filterExploreItemsForChannel(EXPLORE_MENU_ITEMS, 'development').map((item) => item.label),
    ['图像生成', '视频剪辑'],
  )
  assert.equal(isAlphaEntry('omnimux-social'), false)
  assert.equal(isAlphaEntry('omnimux-accounts'), false)
  assert.equal(isAlphaEntry('omnimux-publish'), false)
  assert.equal(isAlphaEntry('omnimux-pibrowse'), false)

  const registeredRoutes = []
  mountHubHttp(
    {
      webServer: {
        register(def) {
          registeredRoutes.push(`${def.kind}:${def.path}`)
          return () => {}
        },
      },
      effect(fn) { return fn() },
    },
    {
      homeDir: '/tmp',
      profile: 'dev',
      clientName: 'omnimux-test',
      store: { has: async () => false, get: async () => null },
      identity: { getSnapshot: () => ({}), status: () => ({}), require: () => ({}) },
      modelKeys: { status: () => ({}) },
      siteBaseUrl: 'https://omnimux.example',
      hub: { official: { mount: true }, apps: { bundledDir: '' } },
      appsStore: { view: () => ({ apps: [] }) },
      tabsStore: { remove: () => {} },
      accountMetaStore: {},
      accountAvatarStore: {},
      avatarStore: {},
      hubEvents: { subscribe: () => () => {} },
    },
  )
  assert.equal(registeredRoutes.includes('prefix:/omnimux/accounts'), true, 'Hub /omnimux/accounts must stay mounted for omnimux-analytics')
  assert.equal(registeredRoutes.includes('prefix:/omnimux/analytics'), true, 'Hub /omnimux/analytics must stay mounted for omnimux-analytics')
})

test('E2E: production release gate continues blocking hub omnimux_accounts_* / omnimux_publish_* while allowing promoted infrastructure analytics and beta social tools', async (t) => {
  const fixture = mkdtempSync(join(repoRoot, '.tmp-prod-gate-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  mkdirSync(join(fixture, 'src/gate'), { recursive: true })
  mkdirSync(join(fixture, 'src/errors'), { recursive: true })
  writeFileSync(join(fixture, 'package.json'), '{"type":"module"}\n')
  copyFileSync(join(hubRoot, 'src/gate/guard.js'), join(fixture, 'src/gate/guard.js'))
  copyFileSync(join(hubRoot, 'src/errors/omnimux-error.js'), join(fixture, 'src/errors/omnimux-error.js'))
  copyFileSync(join(hubRoot, 'src/errors/channel-classifier.js'), join(fixture, 'src/errors/channel-classifier.js'))
  copyFileSync(join(hubRoot, 'src/plugin-lifecycle.json'), join(fixture, 'src/plugin-lifecycle.json'))
  writeFileSync(join(fixture, 'src/release-channel.json'), '{"channel":"production"}\n')
  const prodGuard = await import(pathToFileURL(join(fixture, 'src/gate/guard.js')).href)
  const allowAllGate = { enabled: true, tools: { omnimux_accounts_list: true, omnimux_publish_create: true, analytics_query_metrics: true, social_runtime_status: true } }
  assert.equal(prodGuard.isToolEnabled(allowAllGate, 'omnimux_accounts_list'), false)
  assert.equal(prodGuard.isToolEnabled(allowAllGate, 'omnimux_publish_create'), false)
  assert.equal(prodGuard.isToolEnabled(allowAllGate, 'analytics_query_metrics'), true)
  assert.equal(prodGuard.isToolEnabled(allowAllGate, 'social_runtime_status'), true)
  assert.equal(prodGuard.isToolEnabled(allowAllGate, 'omnimux_social_data'), true)
})
