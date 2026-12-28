import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadClientModule } from '../../tests/helpers/client-esm-loader.mjs'

function loadMarketApply(extraGlobals) {
  const runtime = {
    plazaKeepAlive: true,
    plazaSessions: null,
    plazaUiWorkspace: null,
    plazaWorkspaces: null,
    plazaRemote: null,
    locale: null,
  }
  const mod = loadClientModule('./apply.js', {
    globals: {
      setTimeout,
      clearInterval,
      console,
      window: extraGlobals.window,
      document: extraGlobals.document,
    },
    modules: {
      'dsh-ui-kit/sidebar-entry': { createWorkbenchSidebarEntry: () => () => {} },
      './skill-picker-logic.js': { findPresetSkill: () => null },
      './plaza/plazaUtils.js': { DEFAULT_MARKET_EXPERTS: [], buildExpertStartersLookup: () => null, renderPlazaIcon: () => null },
      './boot.js': {
        SkillShelf: { findPresetSkill: () => null },
        createWorkbenchSidebarEntry: () => () => {},
        h: () => null,
      },
      './css.js': { ensureCss: () => () => {} },
      './i18n.js': { EN: {}, ZH: {}, lookup: (k) => k },
      './runtime-state.js': { marketRuntime: runtime },
      './tool-views.js': { PlazaSearchToolView: () => null, SearchToolView: () => null },
      './list-view.js': { ListToolView: () => null },
      './settings.js': { ConfigCard: () => null },
      './skill-plaza.js': { DEFAULT_MARKET_EXPERTS: [], buildExpertStartersLookup: () => null, renderPlazaIcon: () => null },
      './skill-picker.js': { SkillPickerButton: () => null },
      './plaza-shell.js': { PLAZA_TAB_ID: 'omnimux-market:plaza', PlazaView: () => null },
    },
  })
  return { mod, runtime }
}

test('locale 服务绑定到 marketRuntime.locale 并由 c.effect 释放，不写 window.__omnimuxLocale', () => {
  const disposers = []
  let unsubscribed = 0
  const locale = {
    active: 'en',
    register: () => () => {},
    subscribe: () => () => { unsubscribed += 1 },
  }
  const fakeWindow = {}
  const { mod, runtime } = loadMarketApply({
    window: fakeWindow,
    document: { querySelector: () => null },
  })
  const ctx = {
    slots: { inject: () => {}, register: () => () => {} },
    sessions: {},
    effect: (fn) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
    inject: (deps, cb) => {
      if (deps.includes('locale')) cb({ effect: ctx.effect, locale })
    },
    get: () => null,
  }

  assert.doesNotThrow(() => mod.apply(ctx))
  assert.equal(runtime.locale, locale)
  assert.equal(Object.hasOwn(fakeWindow, '__omnimuxLocale'), false)

  for (const dispose of disposers) dispose()
  assert.equal(runtime.locale, null)
  assert.equal(unsubscribed, 1)
})

test('缺少 c.effect 的轻量注入上下文仍安全绑定 marketRuntime.locale 且不写 window.__omnimuxLocale', () => {
  const locale = {
    active: 'zh-CN',
    register: () => () => {},
    subscribe: () => () => {},
  }
  const fakeWindow = {}
  const { mod, runtime } = loadMarketApply({
    window: fakeWindow,
    document: { querySelector: () => null },
  })
  const ctx = {
    slots: { inject: () => {}, register: () => () => {} },
    sessions: {},
    effect: () => () => {},
    inject: (deps, cb) => {
      if (deps.includes('locale')) cb({ locale })
    },
    get: () => null,
  }

  assert.doesNotThrow(() => mod.apply(ctx))
  assert.equal(runtime.locale, locale)
  assert.equal(Object.hasOwn(fakeWindow, '__omnimuxLocale'), false)
})
