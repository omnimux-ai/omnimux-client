import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh, en } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(here, '..', '..')
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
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
    open ? h('div', { role: 'menu' }, items.map((item) => h('button', {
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

function loadModule(relPath) {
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

const { InfluencerStage } = loadModule('./InfluencerStage.jsx')
const { registerMoreMenuEntry, INFLUENCER_EXPLORE_ITEM_ID, INFLUENCER_TAB_ID } = loadModule('./sidebar-entry.js')

const taxonomy = JSON.parse(readFileSync(join(pkgRoot, 'data', 'taxonomy.json'), 'utf8'))
const tZh = (k) => (typeof zh[k] === 'string' ? zh[k] : k)

describe('omnimux-influencer client bundle & stage contract', () => {
  it('contains zero middle-dot separators in bilingual locales, covers conflict/status keys, and builds bundle', () => {
    for (const [key, value] of Object.entries(zh)) {
      assert.equal(String(value).includes('·'), false, `zh["${key}"] contains forbidden middle dot`)
    }
    for (const [key, value] of Object.entries(en)) {
      assert.equal(String(value).includes('·'), false, `en["${key}"] contains forbidden middle dot`)
    }
    const dynamicKeys = [
      'Heavy build cannot be combined with Tall or Very tall.',
      'This build cannot be combined with Short legs or Long limbs in this mode.',
      'Extreme muscular build cannot be combined with Long neck.',
      'Long neck cannot be combined with Buck teeth.',
      'Incompatible trait combination',
      'RUNNING',
      'QUEUED',
      'SUCCESS',
      'FAILED',
      'CANCELLED',
      'analyzing',
      'redrawing',
      'composing',
      'ready',
      'Upload file',
    ]
    for (const key of dynamicKeys) {
      assert.equal(typeof zh[key], 'string', `zh missing dynamic key "${key}"`)
      assert.equal(typeof en[key], 'string', `en missing dynamic key "${key}"`)
      assert.notEqual(zh[key], en[key], `zh["${key}"] must be translated rather than English placeholder`)
    }
    const built = join(pkgRoot, 'lib', 'client.js')
    if (existsSync(built)) {
      const code = readFileSync(built, 'utf8')
      assert.match(code, /omnimux-influencer:workbench/)
      assert.match(code, /omnimux-influencer-stage-body/)
      assert.match(code, /Models configuration/)
    }
  })

  it('registers idempotent explore menu item pointing to workbench tab', () => {
    const exploreItems = []
    const prevSidebar = window.__omnimuxSidebar
    window.__omnimuxSidebar = {
      registerExploreItem: (item) => {
        exploreItems.push(item)
        return () => {}
      },
      refresh: () => {},
    }
    try {
      const dispose = registerMoreMenuEntry(tZh)
      assert.equal(typeof dispose, 'function')
      assert.equal(exploreItems.length, 1)
      assert.equal(exploreItems[0].id, INFLUENCER_EXPLORE_ITEM_ID)
      assert.equal('entryId' in exploreItems[0], false)
      assert.equal('pluginId' in exploreItems[0], false)
      assert.equal(exploreItems[0].tabId, INFLUENCER_TAB_ID)
      dispose()
    } finally {
      window.__omnimuxSidebar = prevSidebar
    }
  })

  it('renders 3 right-hand tabs including 模型配置 next to 历史记录 and persists role model selection', async () => {
    const putBodies = []
    let savedRoleModel = 'seedance-2-5'
    const makeModelConfig = () => ({
      roles: {
        sheetImage: { role: 'sheetImage', status: 'default', effectiveModel: 'gpt-image-2.5', effectiveGroup: 'default', constraints: { groups: [{ id: 'default', wireGroup: 'default', label: 'Default' }], operations: ['text_to_image'] } },
        motionVideo: { role: 'motionVideo', status: savedRoleModel === 'delisted-legacy' ? 'delisted' : 'selected', configuredModel: savedRoleModel, effectiveModel: savedRoleModel === 'delisted-legacy' ? 'seedance-2-5' : savedRoleModel, effectiveGroup: 'seedance-720p', constraints: { supportsReferenceVideo: true, durations: [5, 10], resolutions: ['720p'], aspectRatios: ['9:16', '16:9'], groups: [{ id: 'seedance-720p', wireGroup: 'seedance-720p', label: '720p' }] } },
        recreateImage: { role: 'recreateImage', status: 'default', effectiveModel: 'gpt-image-2.5', effectiveGroup: 'default', constraints: { groups: [] } },
        motionPlanner: { role: 'motionPlanner', status: 'default', effectiveModel: 'gemini-3.8-flash', effectiveGroup: 'default', constraints: { modalities: ['text', 'video'], groups: [] } },
        recreatePlanner: { role: 'recreatePlanner', status: 'default', effectiveModel: 'gemini-3.8-flash', effectiveGroup: 'default', constraints: { modalities: ['text', 'image', 'video'], groups: [] } },
      },
      eligible: {
        sheetImage: [{ id: 'gpt-image-2.5', label: 'GPT Image 2.5', constraints: { defaultGroup: 'default', groups: [] } }],
        motionVideo: [
          { id: 'seedance-2-5', label: 'Seedance 2.5', constraints: { defaultGroup: 'seedance-720p', groups: [{ id: 'seedance-720p', wireGroup: 'seedance-720p', label: '720p' }] } },
          { id: 'wan-3-0', label: 'Wan 3.0', constraints: { defaultGroup: 'wan-720p', groups: [{ id: 'wan-720p', wireGroup: 'wan-720p', label: '720p' }] } },
        ],
        recreateImage: [{ id: 'gpt-image-2.5', label: 'GPT Image 2.5', constraints: { groups: [] } }],
        motionPlanner: [{ id: 'gemini-3.8-flash', label: 'Gemini Flash', constraints: { groups: [] } }],
        recreatePlanner: [{ id: 'gemini-3.8-flash', label: 'Gemini Flash', constraints: { groups: [] } }],
      },
    })

    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            auth: { authenticated: true },
            taxonomy,
            presets: { hero: [], items: [] },
            motionExplore: { hero: [], presets: [], community: [] },
            visualStyles: [],
            localPresets: [],
            tasks: [],
            references: { uploaded: [], generated: [], library: [] },
            modelConfig: makeModelConfig(),
          }),
        }
      }
      if (String(url).endsWith('/model-config') && init.method === 'PUT') {
        const body = JSON.parse(init.body)
        putBodies.push(body)
        if (body.roles?.motionVideo?.model) savedRoleModel = body.roles.motionVideo.model
        return { ok: true, status: 200, json: async () => makeModelConfig() }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(InfluencerStage, { t: tZh, visible: true }))
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })

      const tabButtons = [...host.querySelectorAll('.inf-tabs-bar [role="tab"], .inf-tabs-bar button')]
        .map((el) => el.textContent?.trim())
        .filter(Boolean)
      const exploreIdx = tabButtons.findIndex((txt) => txt.includes('灵感库'))
      const historyIdx = tabButtons.findIndex((txt) => txt.includes('历史记录'))
      const modelsIdx = tabButtons.findIndex((txt) => txt.includes('模型配置'))
      assert.ok(exploreIdx >= 0 && historyIdx > exploreIdx && modelsIdx === historyIdx + 1, `Unexpected tab order: ${tabButtons.join(' | ')}`)

      // Click 模型配置 tab
      const modelsTabBtn = [...host.querySelectorAll('.inf-tabs-bar button')].find((el) => el.textContent?.includes('模型配置'))
      await act(async () => { modelsTabBtn.click() })

      assert.match(host.textContent, /模型配置与渠道分组/)
      assert.equal(host.textContent.includes('·'), false, 'Rendered DOM must contain zero middle dots')

      // Open motionVideo DropdownSelect & select wan-3-0
      const motionTrigger = [...host.querySelectorAll('button[aria-haspopup="listbox"]')]
        .find((el) => el.getAttribute('aria-label') === tZh('Role motion video'))
      assert.ok(motionTrigger, 'motionVideo DropdownSelect trigger missing')
      await act(async () => { motionTrigger.click() })

      const wanItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes('Wan 3.0'))
      assert.ok(wanItem, 'Wan 3.0 option missing in DropdownSelect menu')
      await act(async () => { wanItem.click() })
      await act(async () => { await new Promise((r) => setTimeout(r, 15)) })

      assert.equal(putBodies.length, 1)
      assert.equal(putBodies[0].roles.motionVideo.model, 'wan-3-0')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('subscribes cleanly with 2-arg window.__omnimuxHubEvents.subscribe(type, cb) and renders logged_in=false badge', async () => {
    const subscribed = new Map()
    let overviewCalls = 0
    const prevHubEvents = window.__omnimuxHubEvents
    window.__omnimuxHubEvents = {
      subscribe: (type, cb) => {
        if (typeof type !== 'string' || typeof cb !== 'function') {
          throw new TypeError('event subscriber must be a function')
        }
        if (!subscribed.has(type)) subscribed.set(type, new Set())
        subscribed.get(type).add(cb)
        return () => subscribed.get(type)?.delete(cb)
      },
    }

    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/overview')) {
        overviewCalls += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            auth: { logged_in: false, verified: null, base_url: 'https://omnimux.ai' },
            taxonomy,
            presets: { hero: [], items: [] },
            motionExplore: { hero: [], presets: [], community: [] },
            visualStyles: [],
            localPresets: [],
            tasks: [],
            references: { uploaded: [], generated: [], library: [] },
            modelConfig: { roles: {}, eligible: {} },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(InfluencerStage, { t: tZh, visible: true }))
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 20)) })

      assert.equal(overviewCalls, 1)
      assert.ok(subscribed.has('influencer:task-updated'))
      assert.ok(subscribed.has('influencer:recreate-progress'))
      assert.ok(subscribed.has('omnimux:model-catalog-updated'))
      assert.ok(subscribed.has('omnimux:connected'))
      assert.match(host.textContent, /未登录执行中枢/)

      await act(async () => {
        for (const cb of subscribed.get('omnimux:model-catalog-updated')) cb({})
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
      assert.equal(overviewCalls, 2)
    } finally {
      act(() => { root.unmount() })
      assert.equal([...subscribed.values()].every((set) => set.size === 0), true, 'all event subscriptions must unmount cleanly')
      globalThis.fetch = prevFetch
      window.__omnimuxHubEvents = prevHubEvents
      host.remove()
    }
  })
})
