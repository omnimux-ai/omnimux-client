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

  it('enforces 1:1 cloud parity contracts: CSS non-shrinking & contrast tokens, builder default/tier toast, motion banners/style modal/enums, explore drawers, and localized capabilities', async () => {
    const stylesSrc = readFileSync(join(here, 'styles.js'), 'utf8')
    assert.match(stylesSrc, /\.inf-acc\s*\{[^}]*\bflex:\s*none\b/, '.inf-acc must declare flex: none to prevent sidebar card clipping')
    assert.match(stylesSrc, /\.inf-opt-card\.inf-opt-card\s*\{[^}]*\bheight:\s*auto\b/, 'tile buttons must override dsh-ui-kit 32px height constraint')
    assert.match(stylesSrc, /--inf-on-primary:\s*var\(--dsw-alias-label-primary-foreground\)/, 'active chips must pair primary-fill with label-primary-foreground')
    assert.match(stylesSrc, /--inf-switch-track:\s*var\(--dsw-alias-bg-overlay\)/, 'prompt switch track must maintain contrast in light theme')
    assert.match(stylesSrc, /--inf-well:\s*var\(--dsw-alias-interactive-bg-hover\)/, 'segment wells must stay visibly distinct in light theme')
    assert.match(stylesSrc, /\.inf-chip-btn\[data-active="true"\][^}]*color:\s*var\(--inf-on-primary\)/, 'active chips must use --inf-on-primary')
    assert.match(stylesSrc, /\.inf-modal-scope\b/, 'portaled dialogs/modals must define .inf-modal-scope custom properties')
    assert.match(stylesSrc, /\.inf-lightbox-dialog\.inf-lightbox-dialog\s*\{[^}]*background:\s*var\(--dsw-alias-bg-base\)/, 'lightbox dialog must use opaque base surface')

    const presetsData = JSON.parse(readFileSync(join(pkgRoot, 'data', 'presets.json'), 'utf8'))
    const motionExploreData = JSON.parse(readFileSync(join(pkgRoot, 'data', 'motion-explore.json'), 'utf8'))
    const visualStylesData = JSON.parse(readFileSync(join(pkgRoot, 'data', 'motion-visual-styles.json'), 'utf8'))

    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            auth: { logged_in: true, authenticated: true },
            taxonomy,
            presets: { hero: presetsData.hero || [], items: presetsData.items.slice(0, 6) },
            motionExplore: {
              hero: motionExploreData.hero,
              presets: motionExploreData.presets.slice(0, 6),
              community: motionExploreData.community.slice(0, 4),
            },
            visualStyles: visualStylesData.slice(0, 4),
            localPresets: [],
            tasks: [],
            references: { uploaded: [], generated: [], library: [] },
            modelConfig: {
              roles: {
                sheetImage: {
                  role: 'sheetImage',
                  status: 'default',
                  effectiveModel: 'seedream-5',
                  effectiveGroup: 'default',
                  constraints: { operations: ['text_to_image', 'image_to_image'], resolutions: ['2k'], groups: [] },
                },
                motionVideo: {
                  role: 'motionVideo',
                  status: 'default',
                  effectiveModel: 'kling-3-motion',
                  effectiveGroup: 'default',
                  constraints: {
                    supportsReferenceVideo: true,
                    durations: [-1, 5, 10],
                    resolutions: ['720p', '1080p'],
                    aspectRatios: ['adaptive', '9:16', '16:9'],
                    maxReferenceImages: 10,
                    supportsSound: true,
                    groups: [],
                  },
                },
                recreateImage: { role: 'recreateImage', status: 'default', effectiveModel: 'seedream-5', effectiveGroup: 'default', constraints: { groups: [] } },
                motionPlanner: { role: 'motionPlanner', status: 'default', effectiveModel: 'gemini-3-flash', effectiveGroup: 'default', constraints: { modalities: ['text', 'video'], groups: [] } },
                recreatePlanner: { role: 'recreatePlanner', status: 'default', effectiveModel: 'gemini-3-flash', effectiveGroup: 'default', constraints: { modalities: ['text', 'image', 'video'], groups: [] } },
              },
              eligible: {},
            },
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
      await act(async () => { await new Promise((r) => setTimeout(r, 30)) })

      // 1. Sidebar header omits Hub signed in pill when logged_in=true; zero Close clutter
      assert.equal(host.querySelector('.inf-side-head')?.textContent.includes('执行中枢已登录'), false)
      assert.equal(host.querySelector('.inf-tabs-bar')?.textContent.includes('关闭'), false)

      // 2. Default tier is total (极致) with hydrated traits, in-place expand, and tier-switch toast on 猫
      const totalTile = host.querySelector('[data-tier-id="total"]')
      assert.equal(totalTile?.getAttribute('data-selected'), 'true', 'default tier must be total (极致)')
      const summaryTextEl = host.querySelector('.inf-summary-text')
      assert.notEqual(summaryTextEl?.textContent.trim(), '未选择特征', 'default traits must hydrate automatically')

      const expandBtn = [...host.querySelectorAll('.inf-summary-actions button')].find((b) => b.textContent?.includes('展开更多'))
      assert.ok(expandBtn, '展开更多 button missing')
      await act(async () => { expandBtn.click() })
      assert.equal(host.querySelector('.inf-summary-text')?.getAttribute('data-expanded'), 'true')
      assert.ok([...host.querySelectorAll('.inf-summary-actions button')].some((b) => b.textContent?.includes('收起')))

      const catTile = host.querySelector('[data-tier-id="cats"]')
      assert.ok(catTile, '猫 tier tile missing')
      await act(async () => { catTile.click() })
      assert.equal(catTile.getAttribute('data-selected'), 'true')
      const toastEl = host.querySelector('.inf-toast')
      assert.match(toastEl?.textContent || '', /当前档位下有 \d+ 个选项不可见，已移除/, 'switching tier must announce removed trait count toast')

      // 3. Narrow nav has 4 balanced tabs (新建 / 灵感库 / 历史记录 / 模型配置)
      const mobileTabs = [...host.querySelectorAll('.inf-mobile-nav button')].map((b) => b.textContent?.trim())
      assert.deepEqual(mobileTabs, ['新建', '灵感库', '历史记录', '模型配置'])

      // 4. Explore 5-card fanned hero, localized headline/tabs, and inspector drawers
      assert.equal(host.querySelectorAll('.inf-fan-card').length, 5, 'Explore hero must render 5 fanned collage cards')
      assert.match(host.textContent, /你的达人，你的爆款/)
      const exploreTabLabels = [...host.querySelectorAll('.inf-explore-tabs [role="tab"]')].map((b) => b.textContent?.trim())
      assert.deepEqual(exploreTabLabels, ['AI 达人', '动作预设', '社区热门'])

      const firstAiCard = host.querySelector('[data-explore-grid="presets"] .inf-media-card')
      assert.ok(firstAiCard, 'AI 达人 card missing')
      await act(async () => { firstAiCard.click() })
      const aiDialog = document.querySelector('[role="dialog"]')
      assert.ok(aiDialog, 'PresetPreviewDialog must open')
      assert.match(aiDialog.textContent, /角色参数/)
      assert.match(aiDialog.textContent, /套用此形象/)
      await act(async () => {
        const closeBtn = [...aiDialog.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '关闭')
        closeBtn?.click()
      })

      const motionPresetTab = [...host.querySelectorAll('.inf-explore-tabs [role="tab"]')].find((b) => b.textContent?.includes('动作预设'))
      await act(async () => { motionPresetTab.click() })
      const firstMotionCard = host.querySelector('[data-explore-grid="motionPresets"] .inf-media-card')
      assert.ok(firstMotionCard, '动作预设 video card missing')
      await act(async () => { firstMotionCard.click() })
      const mvDialog = document.querySelector('[role="dialog"]')
      assert.ok(mvDialog, 'MotionPresetDialog must open')
      assert.match(mvDialog.textContent, /使用这个动作/)
      assert.match(mvDialog.textContent, /视频时长/)
      await act(async () => {
        const closeBtn = [...mvDialog.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '关闭')
        closeBtn?.click()
      })

      // 5. Switch to 动态视频: check banners, 爆款复刻 tab, prompt toggle, localized params, Style modal
      const motionSurfaceBtn = [...host.querySelectorAll('.inf-seg-btn')].find((b) => b.textContent?.includes('动态视频'))
      await act(async () => { motionSurfaceBtn.click() })
      assert.match(host.querySelector('.inf-mode-banner-title')?.textContent || '', /动作迁移/)
      assert.equal(host.querySelector('.inf-mode-banner-media img')?.getAttribute('src'), '/omnimux/influencer/static/motion-transfer-preview.webp')

      const recreateSubTab = [...host.querySelectorAll('.inf-motion-tab-btn')].find((b) => b.textContent?.includes('爆款复刻'))
      assert.ok(recreateSubTab, 'Motion subtab 3 must be labeled 爆款复刻 rather than 套用此形象')
      assert.equal(host.querySelector('.inf-motion-tabs')?.textContent.includes('套用此形象'), false)
      await act(async () => { recreateSubTab.click() })
      assert.equal(host.querySelector('.inf-mode-banner-media img')?.getAttribute('src'), '/omnimux/influencer/static/recreate-preview.webp')

      // Switch back to motion tab, expand 提示词 switch and verify localized adaptive / auto duration chips
      const swapSubTab = [...host.querySelectorAll('.inf-motion-tab-btn')].find((b) => b.textContent?.includes('运动交换'))
      await act(async () => { swapSubTab.click() })
      const promptSwitch = host.querySelector('[role="switch"]')
      assert.equal(promptSwitch?.getAttribute('aria-checked'), 'false', 'Prompt card starts collapsed like cloud')
      await act(async () => { promptSwitch.click() })
      assert.match(host.textContent, /自适应/)
      assert.match(host.textContent, /自动时长/)
      assert.equal(/\badaptive\b|-1s/.test(host.textContent), false, 'raw adaptive/-1s values must not leak in Chinese UI')

      // Open 选择风格 dialog
      const styleRowBtn = host.querySelector('.inf-style-row')
      await act(async () => { styleRowBtn.click() })
      const styleDialog = document.querySelector('[role="dialog"]')
      assert.ok(styleDialog, 'MotionStyleDialog must open')
      const styleCards = [...styleDialog.querySelectorAll('.inf-style-card')]
      assert.ok(styleCards.length >= 2)
      assert.match(styleCards[0].textContent || '', /不使用风格/)
      assert.match(styleDialog.textContent, /应用风格/)
      await act(async () => {
        const closeBtn = [...styleDialog.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '关闭' || b.textContent?.includes('取消'))
        closeBtn?.click()
      })

      // 6. Switch to 模型配置 and confirm localized capabilities (文生图 / 图生图) and zero middle dots
      const modelsTabBtn = [...host.querySelectorAll('.inf-tabs-bar [role="tab"]')].find((b) => b.textContent?.includes('模型配置'))
      await act(async () => { modelsTabBtn.click() })
      assert.match(host.textContent, /文生图/)
      assert.match(host.textContent, /图生图/)
      assert.equal(host.textContent.includes('text_to_image'), false, 'raw snake_case operations must be localized')
      assert.equal(host.textContent.includes('·'), false, 'entire stage must contain zero middle dots')
    } finally {
      act(() => { root.unmount() })
      globalThis.fetch = prevFetch
      host.remove()
    }
  })
})
