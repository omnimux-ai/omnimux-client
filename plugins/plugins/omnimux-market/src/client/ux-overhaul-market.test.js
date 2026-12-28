import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import React from 'react'
import { loadClientModule } from '../../tests/helpers/client-esm-loader.mjs'
import * as SkillShelf from './skill-picker-logic.js'
import * as plazaUtils from './plaza/plazaUtils.js'
import * as cardCoversData from './plaza/cardCoversData.js'
import * as auroraGradients from './plaza/auroraGradients.js'

const here = dirname(fileURLToPath(import.meta.url))
const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) })

function loadPlazaJsx(relPath, extraDeps = {}) {
  const src = readFileSync(join(here, relPath), 'utf8')
  const { code } = esbuild.transformSync(src, { loader: 'jsx', format: 'cjs' })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', code)(
    (id) => {
      if (id === 'react') return React
      if (id.includes('plazaUtils')) return plazaUtils
      if (id.includes('cardCoversData')) return cardCoversData
      if (id.includes('auroraGradients')) return auroraGradients
      if (Object.hasOwn(extraDeps, id)) return extraDeps[id]
      if (id.includes('FeaturedCard')) return loadPlazaJsx('./plaza/FeaturedCard.jsx')
      return {}
    },
    mod,
    mod.exports,
  )
  return mod.exports
}

function collectNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, predicate, out)
    return out
  }
  if (typeof node.type === 'function') {
    try {
      return collectNodes(node.type({ ...(node.props || {}), children: node.children }), predicate, out)
    } catch {
      return out
    }
  }
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) collectNodes(child, predicate, out)
  return out
}

describe('PR 2A Layer 3: omnimux-market UX overhaul regressions', () => {
  it('M-01: InstallModal parses skill slugs/URLs honestly, handles malformed/encoded inputs, and respects tr locale', async () => {
    const { parseSkillSlugInput, InstallModal } = loadPlazaJsx('./plaza/InstallModal.jsx')
    assert.deepEqual(parseSkillSlugInput('video-hook-analysis'), { ok: true, slug: 'video-hook-analysis' })
    assert.deepEqual(parseSkillSlugInput('https://skillhub.cn/skills/demo-skill?tab=overview'), { ok: true, slug: 'demo-skill' })
    assert.deepEqual(parseSkillSlugInput('my-skill.zip'), { ok: false, reason: 'local-file-unsupported' })
    assert.deepEqual(parseSkillSlugInput('SKILL.md'), { ok: false, reason: 'local-file-unsupported' })
    assert.deepEqual(parseSkillSlugInput('https://skillhub.cn/skills/demo%2ezip'), { ok: false, reason: 'local-file-unsupported' })
    assert.deepEqual(parseSkillSlugInput('https://skillhub.cn/skills/%E0%A4%A'), { ok: false, reason: 'invalid-slug' })

    let enStateIdx = 0
    const enSlots = ['', false, '']
    const enTree = InstallModal({
      open: true,
      tr: (k) => (k === 'locale' ? 'en' : k),
      h,
      hooks: {
        useState: (init) => [enSlots[enStateIdx++] ?? init, () => {}],
        useRef: () => ({ current: null }),
      },
    })
    assert.equal(collectNodes(enTree, (n) => n.props?.className === 'modal-title')[0].children[0], 'Install by Slug')

    const calls = []
    let closeCalls = 0
    let errorMsg = ''
    let stateIdx = 0
    const slots = ['local-pkg.zip', false, '']
    const tree = InstallModal({
      open: true,
      onClose: () => { closeCalls += 1 },
      api: async (method, payload) => { calls.push([method, payload]) },
      h,
      hooks: {
        useState: (init) => {
          const idx = stateIdx++
          return [slots[idx] ?? init, (v) => { if (idx === 2) errorMsg = v }]
        },
        useRef: () => ({ current: null }),
      },
    })
    const submitBtn = collectNodes(tree, (n) => n.props?.className?.includes('btn-modal-install'))[0]
    await submitBtn.props.onClick()
    assert.equal(calls.length, 0, 'local .zip filename must never call remote install')
    assert.match(errorMsg, /skill-creator/)
    assert.equal(closeCalls, 0)

    // While uploading, backdrop/close button must lock
    stateIdx = 0
    const busySlots = ['demo-skill', true, '']
    const busyTree = InstallModal({
      open: true,
      onClose: () => { closeCalls += 1 },
      h,
      hooks: {
        useState: (init) => {
          const idx = stateIdx++
          return [busySlots[idx] ?? init, () => {}]
        },
        useRef: () => ({ current: null }),
      },
    })
    const closeBtn = collectNodes(busyTree, (n) => n.props?.className?.includes('omnimux-modal-close-btn'))[0]
    assert.equal(closeBtn.props.disabled, true)
    closeBtn.props.onClick()
    assert.equal(closeCalls, 0)
  })

  it('M-02: DetailCard removes fake DetailSwitch, never fabricates references/meta.yaml, and guards uninstall with confirmation', async () => {
    const src = readFileSync(join(here, 'skills-ui.js'), 'utf8')
    assert.ok(!src.includes('handleToggleEnable'), 'dead toggle helper must be removed')
    assert.ok(!src.includes('overview.md'), 'fabricated references/overview.md must be removed')

    const stateSlots = new Map()
    let hookIdx = 0
    let apiCalls = []
    const effects = []
    const ReactMock = {
      useContext: () => (k) => k,
      useState: (init) => {
        const idx = hookIdx++
        if (!stateSlots.has(idx)) stateSlots.set(idx, init)
        return [stateSlots.get(idx), (v) => stateSlots.set(idx, typeof v === 'function' ? v(stateSlots.get(idx)) : v)]
      },
      useEffect: (fn) => { effects.push(fn) },
      useRef: () => ({ current: null }),
      createContext: () => ({ Provider: 'Provider' }),
    }
    const { Drawer } = loadClientModule('./skills-ui.js', {
      globals: {
        document: { body: { style: {} }, addEventListener: () => {}, removeEventListener: () => {} },
        window: { addEventListener: () => {}, removeEventListener: () => {} },
      },
      modules: {
        './boot.js': {
          h,
          React: ReactMock,
          useState: ReactMock.useState,
          useEffect: ReactMock.useEffect,
          Button: (props) => h('button', props, props.children),
          IconButton: (props) => h('button', props, props.children),
          ConfirmModal: (props) => (props.open ? h('div', { className: 'confirm-modal-stub', ...props }) : null),
        },
        './portal.js': { createPortal: (node) => node, fallbackPortal: null },
        './i18n.js': { useTr: () => (k) => k, lookup: (k) => k, catLabel: () => '通用', skillDesc: () => 'desc', skillTitle: () => 'Demo' },
        './api.js': {
          api: async (method) => {
            apiCalls.push(method)
            if (method === 'detail') return { ok: true, card: { slug: 'demo', installed: true } }
            if (method === 'skillContent') return { ok: true, found: false }
            return { ok: true }
          },
        },
        './session-create.js': { trySkillInSession: async () => ({}) },
      },
    })

    const expandTree = (node) => {
      if (!node || typeof node !== 'object') return node
      if (Array.isArray(node)) return node.map(expandTree)
      if (typeof node.type === 'function') {
        return expandTree(node.type({ ...(node.props || {}), children: node.children }))
      }
      return { ...node, children: (node.children || []).map(expandTree) }
    }

    const renderPass = () => {
      hookIdx = 0
      effects.length = 0
      return expandTree(Drawer({ item: { slug: 'demo', name: 'Demo', installed: true }, onClose: () => {} }))
    }
    renderPass()
    for (const fn of effects) await fn()
    const tree = renderPass()

    // Footer must have status tag and zero interactive DetailSwitch
    assert.equal(collectNodes(tree, (n) => n.props?.role === 'switch').length, 0)
    // Multi-file sidebar must stay hidden when no real multi-file tree exists
    assert.equal(collectNodes(tree, (n) => n.props?.className === 'ws-detail-tree').length, 0)

    // Clicking Uninstall menu item opens ConfirmModal instead of calling uninstall directly
    apiCalls = []
    collectNodes(tree, (n) => n.props?.className?.includes('ws-footer-more-btn'))[0].props.onClick()
    const withMenu = renderPass()
    const uninstallItem = collectNodes(withMenu, (n) => n.props?.className?.includes('danger') && n.children?.includes('卸载技能'))[0]
    uninstallItem.props.onClick()
    assert.equal(apiCalls.length, 0, 'opening confirm dialog must not uninstall yet')
    const withConfirm = renderPass()
    const confirmModal = collectNodes(withConfirm, (n) => n.props?.className === 'confirm-modal-stub')[0]
    assert.ok(confirmModal)
    assert.equal(confirmModal.props.confirmVariant, 'danger')
  })

  it('M-03: PluginsColumnTab removes fake localStorage switches and uses honest 4-char categories', () => {
    const { PluginsColumnTab, openHostPluginDetail, OMNIMUX_PLUGIN_CATEGORIES, OMNIMUX_PLUGINS_CATALOG, PREVIEW_PLUGINS_CATALOG } = loadClientModule('./plugins-column.js', {
      globals: { CustomEvent: globalThis.CustomEvent },
      modules: {
        './boot.js': { h },
        './runtime-state.js': { marketRuntime: { getPluginNavigation: null } },
      },
    })
    const tr = (k) => (k === 'locale' ? 'zh' : '')

    const prodTree = PluginsColumnTab({ searchQuery: '', tr, isEn: false })
    assert.equal(collectNodes(prodTree, (n) => n.props?.role === 'switch').length, 0)
    const prodTitles = collectNodes(prodTree, (n) => n.props?.className === 'sh-plugins-category-title').map((n) => n.children[0])
    assert.deepEqual(prodTitles, ['内容创作', '视频媒体', '系统能力'])
    const prodCards = collectNodes(prodTree, (n) => n.props?.className?.includes('sh-plugin-card'))
    assert.equal(prodCards.length, PREVIEW_PLUGINS_CATALOG.length)
    assert.equal(prodCards.length, 10)
    for (const phantom of ['omnimux-studio', 'omnimux-video-preview', 'omnimux-intercept', 'omnimux-device', 'omnimux-apps']) {
      assert.equal(prodCards.some((n) => n.props?.['data-plugin-id'] === phantom), false, `phantom ${phantom} must stay absent`)
    }
    const prodBadges = collectNodes(prodTree, (n) => n.props?.className?.includes('sh-tag')).map((n) => n.children[0])
    assert.ok(prodBadges.includes('核心内置'))
    assert.ok(prodBadges.includes('已内置'))

    const devTree = PluginsColumnTab({
      searchQuery: '',
      tr,
      isEn: false,
      pluginsStatus: 'ready',
      releaseChannel: 'development',
      installedPlugins: OMNIMUX_PLUGINS_CATALOG,
    })
    const devTitles = collectNodes(devTree, (n) => n.props?.className === 'sh-plugins-category-title').map((n) => n.children[0])
    assert.deepEqual(devTitles, ['内容创作', '视频媒体', '社媒运营', '系统能力'])
    const devBadges = collectNodes(devTree, (n) => n.props?.className?.includes('sh-tag')).map((n) => n.children[0])
    assert.ok(devBadges.includes('核心内置'))
    assert.ok(devBadges.includes('已内置'))
    assert.ok(devBadges.includes('内测版'))

    const idleTree = PluginsColumnTab({ searchQuery: '', tr, isEn: false, pluginsStatus: 'idle', installedPlugins: null })
    assert.equal(collectNodes(idleTree, (n) => n.props?.className?.includes('is-skeleton')).length, 6)
    assert.equal(collectNodes(idleTree, (n) => n.props?.className?.includes('sh-plugins-empty-container')).length, 0)

    const syntheticAlphaPlugin = {
      id: 'omnimux-alpha-fixture',
      categoryId: 'social-marketing',
      iconKey: 'social',
      tier: 'alpha',
      titleZh: '内部研发夹具',
      titleEn: 'Alpha Fixture',
      descZh: '仅用于本地研发阶段测试。',
      descEn: 'For local development tests only.',
      isProtected: false,
    }
    const alphaCatalog = [...OMNIMUX_PLUGINS_CATALOG, syntheticAlphaPlugin]
    const { PluginsColumnTab: PluginsColumnWithAlpha } = loadClientModule('./plugins-column.js', {
      modules: {
        './boot.js': { h },
        './runtime-state.js': { marketRuntime: { getPluginNavigation: null } },
        '../builtin-plugins-catalog.js': {
          OMNIMUX_PLUGIN_CATEGORIES,
          OMNIMUX_PLUGINS_CATALOG: alphaCatalog,
          OMNIMUX_PLUGIN_BY_ID: new Map(alphaCatalog.map((entry) => [entry.id, entry])),
          PREVIEW_PLUGINS_CATALOG,
        },
      },
    })
    const devAlphaTree = PluginsColumnWithAlpha({
      searchQuery: '',
      tr,
      isEn: false,
      pluginsStatus: 'ready',
      releaseChannel: 'development',
      installedPlugins: alphaCatalog,
    })
    assert.ok(
      collectNodes(devAlphaTree, (n) => n.props?.className?.includes('sh-tag')).map((n) => n.children[0]).includes('本地研发'),
      'development channel renders 本地研发 badge for alpha tier entries',
    )

    const failClosedAlphaTree = PluginsColumnWithAlpha({
      searchQuery: '',
      tr,
      isEn: false,
      pluginsStatus: 'ready',
      installedPlugins: [
        ...alphaCatalog,
        OMNIMUX_PLUGINS_CATALOG[0],
      ],
    })
    const failClosedIds = collectNodes(failClosedAlphaTree, (n) => n.props?.className?.includes('sh-plugin-card')).map((n) => n.props?.['data-plugin-id'])
    assert.equal(failClosedIds.includes(syntheticAlphaPlugin.id), false, 'omitted releaseChannel must fail-closed hide alpha')
    assert.equal(failClosedIds.filter((id) => id === OMNIMUX_PLUGINS_CATALOG[0].id).length, 1, 'duplicate plugin IDs must be deduplicated')

    const loadingTree = PluginsColumnTab({ searchQuery: '', tr, isEn: false, pluginsStatus: 'loading', installedPlugins: null })
    assert.equal(collectNodes(loadingTree, (n) => n.props?.className?.includes('is-skeleton')).length, 6)

    const reloadStaleTree = PluginsColumnTab({
      searchQuery: '',
      tr,
      isEn: false,
      pluginsStatus: 'loading',
      releaseChannel: 'development',
      installedPlugins: OMNIMUX_PLUGINS_CATALOG,
    })
    assert.equal(collectNodes(reloadStaleTree, (n) => n.props?.className?.includes('is-skeleton')).length, 6)
    assert.equal(collectNodes(reloadStaleTree, (n) => Boolean(n.props?.['data-plugin-id'])).length, 0, 'loading state must hide stale cards')

    let retried = 0
    const ForwardButton = React.forwardRef((props, ref) => h('button', { ...props, ref, 'data-forward-ref': 'true' }))
    const errTree = PluginsColumnTab({
      searchQuery: '',
      tr,
      isEn: false,
      pluginsStatus: 'error',
      pluginsError: 'manifest missing',
      installedPlugins: [OMNIMUX_PLUGINS_CATALOG[0]],
      Button: ForwardButton,
      onRetryPlugins: () => { retried += 1 },
    })
    assert.equal(errTree.props?.role, 'alert', 'error state must still display alert even if prior installedPlugins exist')
    const retryBtn = collectNodes(errTree, (n) => n.props?.className?.includes('sh-plugins-error-retry'))[0]
    assert.ok(retryBtn, 'error view must expose Retry button')
    assert.equal(retryBtn.type, ForwardButton, 'forwardRef Button component must not fall back to plain DOM button')
    retryBtn.props.onClick()
    assert.equal(retried, 1)

    const clickedIds = []
    const clickableTree = PluginsColumnTab({
      searchQuery: '',
      tr,
      isEn: false,
      pluginsStatus: 'ready',
      releaseChannel: 'development',
      installedPlugins: OMNIMUX_PLUGINS_CATALOG,
      onOpenPlugin: (plg) => clickedIds.push(plg.id),
    })
    const clickableCards = collectNodes(clickableTree, (n) => n.type === 'button' && n.props?.className?.includes('sh-plugin-card is-clickable'))
    assert.equal(clickableCards.length, OMNIMUX_PLUGINS_CATALOG.length)
    assert.equal(collectNodes(clickableTree, (n) => n.props?.className === 'sh-plugin-chevron').length, OMNIMUX_PLUGINS_CATALOG.length)
    for (const id of ['omnimux-assets', 'omnimux-tiktok-selection', 'omnimux', 'omnimux-market']) {
      const target = clickableCards.find((n) => n.props?.['data-plugin-id'] === id)
      assert.ok(target, `expected clickable card for ${id}`)
      target.props.onClick()
    }
    assert.deepEqual(clickedIds, ['omnimux-assets', 'omnimux-tiktok-selection', 'omnimux', 'omnimux-market'])

    const releasedStages = []
    const dispatched = []
    const dataset = { dshProductStage: 'omnimux-market' }
    const openedBundles = []
    const events = []
    const fakeWin = {
      __omnimuxStage: { release: (id) => { releasedStages.push(id); events.push(`release:${id}`) } },
      dispatchEvent: (ev) => dispatched.push(ev),
    }
    const fakeDoc = { documentElement: { dataset } }
    assert.deepEqual({ ...openHostPluginDetail('', { pluginNavigation: { openBundle: () => {} } }) }, { ok: false, reason: 'invalid' })
    assert.deepEqual({ ...openHostPluginDetail('omnimux-assets', { pluginNavigation: undefined }) }, { ok: false, reason: 'unavailable' })
    // Explicit { pluginNavigation: undefined } must NOT fall back to marketRuntime.getPluginNavigation().
    const { openHostPluginDetail: openWithFallbackRuntime } = loadClientModule('./plugins-column.js', {
      globals: { CustomEvent: globalThis.CustomEvent },
      modules: {
        './boot.js': { h },
        './runtime-state.js': { marketRuntime: { getPluginNavigation: () => ({ openBundle: () => { throw new Error('must not be called') } }) } },
      },
    })
    assert.deepEqual({ ...openWithFallbackRuntime('omnimux-assets', { pluginNavigation: undefined }) }, { ok: false, reason: 'unavailable' })

    assert.deepEqual(
      {
        ...openHostPluginDetail('omnimux', {
          pluginNavigation: { openBundle: (pkg) => { openedBundles.push(pkg); events.push(`open:${pkg}`) } },
          win: fakeWin,
          doc: fakeDoc,
        }),
      },
      { ok: true },
    )
    assert.deepEqual(openedBundles, ['omnimux'])
    assert.deepEqual(events, ['open:omnimux', 'release:omnimux-market'])
    assert.deepEqual(releasedStages, ['omnimux-market'])
    assert.equal(dataset.dshProductStage, undefined)
    assert.equal(dispatched.length, 1)

    const failDataset = { dshProductStage: 'omnimux-market' }
    const failReleased = []
    const failDispatched = []
    const failingResult = openHostPluginDetail('omnimux-assets', {
      pluginNavigation: { openBundle: () => { throw new Error('boom') } },
      win: {
        __omnimuxStage: { release: (id) => failReleased.push(id) },
        dispatchEvent: (ev) => failDispatched.push(ev),
      },
      doc: { documentElement: { dataset: failDataset } },
    })
    assert.equal(failingResult.ok, false)
    assert.equal(failingResult.reason, 'error')
    assert.equal(failingResult.message, 'boom')
    assert.equal(failDataset.dshProductStage, 'omnimux-market', 'failed openBundle must NOT release active product stage')
    assert.deepEqual(failReleased, [])
    assert.deepEqual(failDispatched, [])
  })

  it('M-03b: SkillPlaza drives PluginsColumnTab from api(installedPlugins) and recovers via Retry button', async () => {
    const apiCalls = []
    let pluginsCallSeq = 0
    const openedBundles = []
    let activePluginNav = { openBundle: (pkg) => openedBundles.push(pkg) }
    const runtimeMock = { plazaSessions: [], plazaWorkspaces: [], getPluginNavigation: () => activePluginNav }
    const { OMNIMUX_PLUGINS_CATALOG } = loadClientModule('./plugins-column.js', {
      modules: {
        './boot.js': { h },
        './runtime-state.js': { marketRuntime: runtimeMock },
      },
    })
    const apiMock = async (method, payload, opts) => {
      apiCalls.push({ method, payload, opts })
      if (method === 'installedPlugins') {
        pluginsCallSeq += 1
        if (pluginsCallSeq === 2) {
          throw new Error('profile manifest unreadable on reload')
        }
        return { ok: true, releaseChannel: 'development', profileName: 'omnimux', items: OMNIMUX_PLUGINS_CATALOG }
      }
      if (method === 'list') return { ok: true, items: [], providerSlugs: [] }
      if (method === 'search') return { ok: true, items: [], total: 0, hasMore: false }
      return { ok: true }
    }

    const states = new Map()
    const effectSlots = new Map()
    const callbackSlots = new Map()
    const pendingEffects = []
    let stateIdx = 0
    let effectIdx = 0
    let cbIdx = 0

    const useState = (init) => {
      const i = stateIdx++
      if (!states.has(i)) {
        const slot = {
          value: typeof init === 'function' ? init() : init,
          setter: null,
        }
        slot.setter = (next) => {
          slot.value = typeof next === 'function' ? next(slot.value) : next
        }
        states.set(i, slot)
      }
      const slot = states.get(i)
      return [slot.value, slot.setter]
    }
    const useEffect = (fn, deps) => {
      const i = effectIdx++
      const prev = effectSlots.get(i)
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps.at(k)))
      if (changed) pendingEffects.push({ i, fn, deps })
    }
    const useCallback = (fn, deps) => {
      const i = cbIdx++
      const prev = callbackSlots.get(i)
      if (!prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps.at(k)))) {
        callbackSlots.set(i, { fn, deps })
      }
      return callbackSlots.get(i).fn
    }
    const useRef = (init) => ({ current: init })
    const MockButton = React.forwardRef((props, ref) => h('button', { ...props, ref, 'data-boot-button': 'true' }))

    const mockReact = { createElement: h, useContext: () => null, createContext: () => ({ Provider: 'Provider' }) }
    const { SkillPlaza } = loadClientModule('./skill-plaza.js', {
      modules: {
        react: mockReact,
        './boot.js': {
          React: mockReact,
          Button: MockButton,
          SkillShelf,
          h,
          useState,
          useEffect,
          useCallback,
          useRef,
        },
        './api.js': {
          API_CACHE_TTL_MS: 60000,
          api: apiMock,
          apiCache: new Map(),
          apiCacheKey: (m, p) => `${m}:${JSON.stringify(p || {})}`,
        },
        './skills-ui.js': { Drawer: () => null, Overlay: () => null },
        './session-create.js': { createSkillSession: () => {} },
        './runtime-state.js': { marketRuntime: runtimeMock },
      },
    })

    const renderOnce = () => {
      stateIdx = 0
      effectIdx = 0
      cbIdx = 0
      return SkillPlaza({})
    }
    const flushEffects = async () => {
      let tree
      for (let pass = 0; pass < 6; pass += 1) {
        if (pendingEffects.length === 0) break
        const batch = pendingEffects.splice(0, pendingEffects.length)
        for (const item of batch) {
          const prevSlot = effectSlots.get(item.i)
          if (typeof prevSlot?.cleanup === 'function') prevSlot.cleanup()
          const cleanup = item.fn()
          effectSlots.set(item.i, { deps: item.deps, cleanup })
        }
        await Promise.resolve()
        await Promise.resolve()
        tree = renderOnce()
      }
      return tree || renderOnce()
    }
    const renderAndFlush = async () => {
      const initial = renderOnce()
      if (pendingEffects.length === 0) return initial
      return flushEffects()
    }

    const initialTree = await renderAndFlush()
    const discoverTabBtn = collectNodes(
      initialTree,
      (n) => n.type === 'button' && n.props?.className?.split(' ').includes('nav-tab') && collectNodes(n, (c) => c.type === 'span' && c.children?.includes('技能')).length > 0,
    )[0]
    const pluginsTabBtn = collectNodes(
      initialTree,
      (n) => n.type === 'button' && n.props?.className?.split(' ').includes('nav-tab') && collectNodes(n, (c) => c.type === 'span' && c.children?.includes('插件专栏')).length > 0,
    )[0]
    assert.ok(discoverTabBtn && pluginsTabBtn, 'SkillPlaza nav bar must include Skill and 插件专栏 tab buttons')

    pluginsTabBtn.props.onClick()
    const firstSuccessTree = await renderAndFlush()
    assert.equal(collectNodes(firstSuccessTree, (n) => n.props?.className?.includes('sh-plugin-card')).length, OMNIMUX_PLUGINS_CATALOG.length)

    // Switch back to Skill tab then re-enter Plugins tab -> first render before effects flush must show skeletons, then alert + Retry replaces stale cards
    discoverTabBtn.props.onClick()
    await renderAndFlush()
    pluginsTabBtn.props.onClick()
    const preEffectReenterTree = renderOnce()
    assert.equal(collectNodes(preEffectReenterTree, (n) => n.props?.className?.includes('is-skeleton')).length, 6, 're-entering Plugins must render skeletons before effect flush')
    assert.equal(collectNodes(preEffectReenterTree, (n) => Boolean(n.props?.['data-plugin-id'])).length, 0, 're-entering Plugins must hide stale cards before effect flush')
    assert.equal(collectNodes(preEffectReenterTree, (n) => n.props?.className === 'sh-plugins-error-container').length, 0, 're-entering Plugins must hide error containers before effect flush')
    const errorTree = await flushEffects()
    const errAlert = collectNodes(errorTree, (n) => n.props?.className === 'sh-plugins-error-container')[0]
    assert.ok(errAlert, 'failed installedPlugins reload must render error container')
    assert.equal(collectNodes(errorTree, (n) => n.props?.className?.includes('sh-plugin-card')).length, 0)
    const retryBtn = collectNodes(errorTree, (n) => n.props?.className === 'sh-plugins-error-retry')[0]
    assert.ok(retryBtn, 'failed installedPlugins fetch must render Retry button')
    assert.equal(retryBtn.type, MockButton, 'SkillPlaza must pass forwardRef Boot Button through tabContentOpts')

    retryBtn.props.onClick()
    const preEffectRetryTree = renderOnce()
    assert.equal(collectNodes(preEffectRetryTree, (n) => n.props?.className?.includes('is-skeleton')).length, 6, 'clicking Retry must immediately show skeletons before effect flush')
    assert.equal(collectNodes(preEffectRetryTree, (n) => Boolean(n.props?.['data-plugin-id'])).length, 0, 'clicking Retry must hide stale cards before effect flush')
    assert.equal(collectNodes(preEffectRetryTree, (n) => n.props?.className === 'sh-plugins-error-container').length, 0)
    const recoveredTree = await flushEffects()
    const pluginCalls = apiCalls.filter((c) => c.method === 'installedPlugins')
    assert.equal(pluginCalls.length, 3)
    assert.equal(pluginCalls[0].payload, undefined)
    assert.equal(pluginCalls[1].payload, undefined)
    assert.equal(pluginCalls[2].payload?.refresh, true)
    assert.equal(pluginCalls[2].opts?.skipCache, true)
    const cards = collectNodes(recoveredTree, (n) => n.props?.className?.includes('sh-plugin-card'))
    assert.equal(cards.length, OMNIMUX_PLUGINS_CATALOG.length)
    const badges = collectNodes(recoveredTree, (n) => n.props?.className?.includes('sh-tag')).map((n) => n.children[0])
    assert.ok(badges.includes('内测版'))

    const assetCard = collectNodes(recoveredTree, (n) => n.type === 'button' && n.props?.['data-plugin-id'] === 'omnimux-assets')[0]
    const coreCard = collectNodes(recoveredTree, (n) => n.type === 'button' && n.props?.['data-plugin-id'] === 'omnimux')[0]
    assert.ok(assetCard && coreCard, 'SkillPlaza plugin cards must be clickable buttons')
    assetCard.props.onClick()
    coreCard.props.onClick()
    assert.deepEqual(openedBundles, ['omnimux-assets', 'omnimux'])

    activePluginNav = undefined
    assetCard.props.onClick()
    const toastTree = renderOnce()
    const toastNode = collectNodes(toastTree, (n) => n.props?.className === 'expert-error-toast')[0]
    assert.ok(toastNode, 'missing pluginNavigation must surface an error toast')
    assert.equal(toastNode.props.role, 'alert')
  })

  it('M-04/M-05: MineToolbar hides volatile autoUpdate, uses 全部, and MineCard replaces destructive switch with Uninstall button', async () => {
    const { MineToolbar, renderMineCard } = loadPlazaJsx('./plaza/PlazaCardGrid.jsx')
    let stateVal = 'category'
    const toolbarTree = MineToolbar({
      mineCategory: '',
      setMineCategory: () => {},
      mineSource: '',
      setMineSource: () => {},
      availableSources: ['OmniMux'],
      tr: (k) => (k === 'locale' ? 'zh' : ''),
      h,
      hooks: {
        useState: () => [stateVal, (v) => { stateVal = v }],
        useRef: () => ({ current: null }),
        useEffect: () => {},
      },
    })
    assert.equal(collectNodes(toolbarTree, (n) => n.props?.className === 'auto-update-wrap').length, 0)
    const menuItems = collectNodes(toolbarTree, (n) => n.props?.className?.includes('mine-dropdown-item')).flatMap((n) => n.children)
    const texts = collectNodes({ children: menuItems }, (n) => typeof n === 'string' || typeof n.children?.[0] === 'string')
      .map((n) => (typeof n === 'string' ? n : n.children[0]))
    assert.ok(texts.includes('全部'))
    assert.ok(!texts.includes('全部分类'))
    assert.ok(!texts.includes('短剧/漫剧'))
    assert.ok(texts.includes('短剧漫剧'))

    const zhTr = (k) => (k === 'locale' ? 'zh' : k)
    const card = renderMineCard({ slug: 's1', name: 'Skill 1', preinstalled: false }, { tr: zhTr, h, onOpen: () => {}, onToggle: () => {} })
    assert.equal(collectNodes(card, (n) => n.props?.role === 'switch').length, 0)
    assert.equal(collectNodes(card, (n) => n.props?.className === 'omx-mine-uninstall-btn').length, 1)

    const builtinCard = renderMineCard({ slug: 's2', name: 'Built-in Skill', preinstalled: true }, { tr: zhTr, h, onOpen: () => {}, onToggle: () => {} })
    assert.equal(collectNodes(builtinCard, (n) => n.props?.className === 'omx-mine-uninstall-btn').length, 0)
  })

  it('M-16/i18n: SuiteDetailModal defaults to global without projectDir, uses danger uninstall, and i18n removes · and half-translated strings', async () => {
    const { SuiteDetailModal } = loadPlazaJsx('./plaza/SuiteDetailModal.jsx')
    let idx = 0
    const slots = [true, false, true] // installedLocal, confirmOpen, confirmUninstallOpen
    const modalNodes = SuiteDetailModal({
      item: {
        id: 'suite-1',
        name: 'Suite',
        installed: true,
        initialAction: 'uninstall',
        suite: { skills: [], rules: [{ title: 'R', content: 'C' }], agents: [] },
      },
      projectDir: '',
      tr: (k) => k,
      h,
      Overlay: 'Overlay',
      Button: 'Button',
      hooks: {
        useState: (init) => {
          const i = idx++
          return [i < slots.length ? slots[i] : init, () => {}]
        },
      },
    })
    const uninstallBtn = collectNodes(modalNodes, (n) => n.type === 'Button' && n.children?.includes('确认卸载'))[0]
    assert.ok(uninstallBtn)
    assert.equal(uninstallBtn.props.variant, 'danger')

    const { suiteCompositionText } = await import('./plaza/plazaUtils.js')
    const compZh = suiteCompositionText({ suite: { skills: [1], rules: [1, 2], agents: [] } }, (k) => k)
    assert.ok(!compZh.includes('·'))
    assert.equal(compZh, '技能 1、规则 2、Agent 0')

    const i18nSrc = readFileSync(join(here, 'i18n.js'), 'utf8')
    const enIdx = i18nSrc.indexOf('const EN = {')
    assert.ok(enIdx > 0, 'EN dictionary marker must exist in i18n.js')
    const zhSection = i18nSrc.slice(0, enIdx)
    assert.ok(!/适用于[A-Za-z]/.test(zhSection), 'no half-translated 适用于<english> in zh i18n')
    assert.ok(!/当需要时使用本技能：[A-Za-z]/.test(zhSection), 'no half-translated 当需要时使用本技能 in zh i18n')
    assert.ok(!/"skill\.desc\.guofeng-palace-drama-single-call":\s*"Cinematic/.test(zhSection))
    assert.ok(!i18nSrc.includes('安装Skill'))
    assert.ok(!i18nSrc.includes('其他Skill'))
    assert.ok(!i18nSrc.includes('"cfg.updateHint": "当前 {cur} ·'))
    assert.ok(!i18nSrc.includes('"suite.receipt.failed": "未完成 ·'))
    assert.ok(!i18nSrc.includes('"skill.name.bggg-data-amazon": "BGGG Amazon Data ·'))

    const plazaSrc = readFileSync(join(here, 'skill-plaza.js'), 'utf8')
    assert.doesNotMatch(plazaSrc, /renderCategoryBar[\s\S]{0,400}setMineCategory\(/)
    assert.doesNotMatch(plazaSrc, /mineFilterCategory\s*=\s*state\.category/)
  })
})
