import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import {
  formatHistoryTaskTitle,
  formatHistoryTimeAgo,
  taskProgressPercent,
} from './domain/history-helpers.js'
import { clampMotionParams, resolveEffectiveRoleConfig } from './domain/model-eligibility.js'
import { zh, en } from './locales.js'
import { STYLES } from './styles.js'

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
  Modal: ({ open, title, description, headless, backdropBlur, className = '', children, footer }) => (open
    ? h('div', {
      role: 'dialog',
      className,
      'aria-label': title || '',
      'data-headless': headless ? 'true' : 'false',
      'data-backdrop-blur': backdropBlur === false ? 'false' : 'true',
    }, headless ? null : title, headless ? null : description, children, footer)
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
const enLookup = new Map(Object.entries(en))
const tEn = (k) => (typeof enLookup.get(k) === 'string' ? enLookup.get(k) : k)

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
      'View details',
      'More actions',
      'Cat character',
      'Dog character',
      'Reference character',
      'Character replace',
      'Portrait',
      'Edit',
      'Just now',
      '{{n}} minutes ago',
      '{{n}} hours ago',
      '{{n}} days ago',
      '{{n}} months ago',
      '{{n}} years ago',
      'Video file',
      'Viral Recreate',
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
            localPresets: [
              {
                id: 'local_1',
                name: 'Local studio persona',
                previewUrl: 'http://localhost/local-persona.png',
                picks: { gender: ['female'] },
              },
            ],
            tasks: [
              {
                task_id: 'task_rec_1',
                kind: 'recreate',
                status: 'SUCCESS',
                created_at: '2026-12-02 15:00:00',
                model: 'kling-3-motion',
                group: 'default',
                prompt: 'Recreate dance clip',
                outputUrl: 'http://localhost/recreate-out.mp4',
                properties: {
                  input: JSON.stringify({
                    mode: 'recreate',
                    aspect_ratio: 'adaptive',
                    resolution: '1080p',
                    duration_sec: -1,
                    sound: true,
                    subject_image_urls: ['http://localhost/ref-a.png'],
                  }),
                },
              },
            ],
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
                recreateImage: {
                  role: 'recreateImage',
                  status: 'default',
                  effectiveModel: 'seedream-5',
                  effectiveGroup: 'default',
                  constraints: { operations: ['image_to_image', 'multi_reference'], groups: [] },
                },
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
      assert.deepEqual(exploreTabLabels, ['AI 达人', '动作预设', '社区热门', '本地预设'])

      // Verify keyboard activation on local preset opens PresetPreviewDialog (parity with click)
      const localTab = [...host.querySelectorAll('.inf-explore-tabs [role="tab"]')].find((b) => b.textContent?.includes('本地预设'))
      await act(async () => { localTab.click() })
      const localCard = host.querySelector('[data-explore-grid="local"] .inf-media-card')
      assert.ok(localCard, 'local preset card missing')
      await act(async () => {
        localCard.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      const localDialog = document.querySelector('[role="dialog"]')
      assert.ok(localDialog, 'Enter on local preset must open PresetPreviewDialog')
      assert.equal(localDialog.getAttribute('data-headless'), 'true')
      assert.equal(localDialog.getAttribute('data-backdrop-blur'), 'false')
      assert.match(localDialog.textContent, /移除/)
      await act(async () => {
        const closeBtn = [...localDialog.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '关闭')
        closeBtn?.click()
      })
      const aiExploreTab = [...host.querySelectorAll('.inf-explore-tabs [role="tab"]')].find((b) => b.textContent?.includes('AI 达人'))
      await act(async () => { aiExploreTab.click() })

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
      async function captureCopiedText(copyBtn) {
        let copied = ''
        const prevExec = document.execCommand
        document.execCommand = (cmd) => {
          if (cmd === 'copy') {
            copied = String(document.activeElement?.value || document.querySelector('textarea[readonly]')?.value || '')
            return true
          }
          return false
        }
        try {
          await act(async () => { copyBtn.click() })
          await act(async () => { await new Promise((r) => setTimeout(r, 15)) })
        } finally {
          if (prevExec === undefined) delete document.execCommand
          else document.execCommand = prevExec
        }
        return copied
      }

      const mvDialog = document.querySelector('[role="dialog"]')
      assert.ok(mvDialog, 'MotionPresetDialog must open')
      assert.match(mvDialog.textContent, /使用这个动作/)
      assert.match(mvDialog.textContent, /视频时长/)
      // Verify CopyButton uses `text` prop (not stray HTML `value`) and copies actual prompt
      const mvCopyBtn = [...mvDialog.querySelectorAll('button')].find((b) => (b.textContent || '').includes('复制') || (b.getAttribute('aria-label') || '').includes('复制'))
      assert.ok(mvCopyBtn, 'MotionPresetDialog CopyButton missing')
      assert.equal(mvCopyBtn.hasAttribute('value'), false, 'CopyButton must receive text prop instead of value attr')
      const copiedText = await captureCopiedText(mvCopyBtn)
      assert.ok(copiedText.length > 0, 'MotionPresetDialog CopyButton must copy non-empty prompt text')
      await act(async () => {
        const closeBtn = [...mvDialog.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '关闭')
        closeBtn?.click()
      })

      // 5. Switch to 动态视频: check banners, 爆款复刻 tab, prompt toggle, clickable 自动时长 (-1), Style modal
      const motionSurfaceBtn = [...host.querySelectorAll('.inf-seg-btn')].find((b) => b.textContent?.includes('动态视频'))
      await act(async () => { motionSurfaceBtn.click() })
      assert.match(host.querySelector('.inf-mode-banner-title')?.textContent || '', /动作迁移/)
      assert.equal(host.querySelector('.inf-mode-banner-media img')?.getAttribute('src'), '/omnimux/influencer/static/motion-transfer-preview.webp')

      const recreateSubTab = [...host.querySelectorAll('.inf-motion-tab-btn')].find((b) => b.textContent?.includes('爆款复刻'))
      assert.ok(recreateSubTab, 'Motion subtab 3 must be labeled 爆款复刻 rather than 套用此形象')
      assert.equal(host.querySelector('.inf-motion-tabs')?.textContent.includes('套用此形象'), false)
      await act(async () => { recreateSubTab.click() })
      assert.equal(host.querySelector('.inf-mode-banner-media img')?.getAttribute('src'), '/omnimux/influencer/static/recreate-preview.webp')

      // Switch back to motion tab, expand 提示词 switch and verify clickable 自动时长 (-1)
      const swapSubTab = [...host.querySelectorAll('.inf-motion-tab-btn')].find((b) => b.textContent?.includes('运动交换'))
      await act(async () => { swapSubTab.click() })
      const promptSwitch = host.querySelector('[role="switch"]')
      assert.equal(promptSwitch?.getAttribute('aria-checked'), 'false', 'Prompt card starts collapsed like cloud')
      await act(async () => { promptSwitch.click() })
      assert.match(host.textContent, /自适应/)
      const autoDurChip = [...host.querySelectorAll('.inf-chip-btn')].find((b) => b.textContent?.trim() === '自动时长')
      assert.ok(autoDurChip, '自动时长 chip missing')
      await act(async () => { autoDurChip.click() })
      assert.equal(autoDurChip.getAttribute('data-active'), 'true', 'clicking 自动时长 (-1) must persist selection without clamping to 5')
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

      // 6. Open HistoryPreviewDialog: verify duration_sec (-1 -> 自动时长), CopyButton text, and cross-mode Regenerate
      const historyTabBtn = [...host.querySelectorAll('.inf-tabs-bar [role="tab"]')].find((b) => b.textContent?.includes('历史记录'))
      await act(async () => { historyTabBtn.click() })
      const histCard = host.querySelector('[data-history-grid] .inf-media-card, .inf-history-grid .inf-media-card, .inf-media-card')
      assert.ok(histCard, 'history task card missing')
      await act(async () => { histCard.click() })
      const histDialog = document.querySelector('[role="dialog"]')
      assert.ok(histDialog, 'HistoryPreviewDialog must open')
      assert.match(histDialog.textContent, /自动时长/)
      assert.match(histDialog.textContent, /自适应/)
      const histCopyBtn = [...histDialog.querySelectorAll('button')].find((b) => (b.textContent || '').includes('复制') || (b.getAttribute('aria-label') || '').includes('复制'))
      assert.ok(histCopyBtn && !histCopyBtn.hasAttribute('value'), 'HistoryPreviewDialog CopyButton must pass text prop')
      const histCopied = await captureCopiedText(histCopyBtn)
      assert.equal(histCopied, 'Recreate dance clip')

      // Click Regenerate while active mode was motion: must switch to recreate AND populate recreate draft
      const regenBtn = [...histDialog.querySelectorAll('button')].find((b) => b.textContent?.includes('重新生成'))
      assert.ok(regenBtn, 'Regenerate button missing in HistoryPreviewDialog')
      await act(async () => { regenBtn.click() })
      const activeMotionTabAfter = [...host.querySelectorAll('.inf-motion-tab-btn')].find((b) => b.getAttribute('data-active') === 'true')
      assert.match(activeMotionTabAfter?.textContent || '', /爆款复刻/, 'cross-mode Regenerate must activate recreate mode')
      const promptSwitchAfter = host.querySelector('[role="switch"]')
      if (promptSwitchAfter?.getAttribute('aria-checked') === 'false') {
        await act(async () => { promptSwitchAfter.click() })
      }
      const promptInputAfter = host.querySelector('textarea')
      assert.equal(promptInputAfter?.value, 'Recreate dance clip', 'cross-mode Regenerate must hydrate prompt into recreate draft')
      const activeDurAfter = [...host.querySelectorAll('.inf-chip-btn')].find((b) => b.textContent?.trim() === '自动时长')
      assert.equal(activeDurAfter?.getAttribute('data-active'), 'true')

      // 7. Switch to 模型配置 and confirm localized capabilities (文生图 / 图生图 / 多图参考) and zero middle dots
      const modelsTabBtn = [...host.querySelectorAll('.inf-tabs-bar [role="tab"]')].find((b) => b.textContent?.includes('模型配置'))
      await act(async () => { modelsTabBtn.click() })
      assert.match(host.textContent, /文生图/)
      assert.match(host.textContent, /图生图/)
      assert.match(host.textContent, /多图参考/)
      assert.equal(host.textContent.includes('text_to_image'), false, 'raw snake_case operations must be localized')
      assert.equal(host.textContent.includes('multi_reference'), false, 'multi_reference operation must be localized')
      assert.equal(host.textContent.includes('·'), false, 'entire stage must contain zero middle dots')

      // Direct clampMotionParams regression guard for -1 ("auto duration")
      const keptAuto = clampMotionParams({ durationSec: -1, aspectRatio: 'adaptive', resolution: '720p' }, { durations: [-1, 5, 10], aspectRatios: ['adaptive', '9:16'], resolutions: ['720p'] })
      assert.equal(keptAuto.params.durationSec, -1)
      assert.equal(keptAuto.adjustments.length, 0)
      const clampedFromAuto = clampMotionParams({ durationSec: -1, aspectRatio: '9:16', resolution: '720p' }, { durations: [6, 10], aspectRatios: ['9:16'], resolutions: ['720p'] })
      assert.equal(clampedFromAuto.params.durationSec, 6)
      assert.deepEqual(clampedFromAuto.adjustments, [{ field: 'durationSec', from: -1, to: 6 }])
    } finally {
      act(() => { root.unmount() })
      globalThis.fetch = prevFetch
      host.remove()
    }
  })

  it('preserves active and overlay button contrast across hover and active states over dsh-ui-kit button rules', () => {
    // Audit every JSX <Button>/<IconButton> custom className that customizes background against dsh-ui-kit specificity.
    // dsh-ui-kit Button.module.css uses :hover:not(:disabled):not([aria-disabled="true"]) at (0, 4, 0),
    // and [aria-pressed="true"]:hover:not(:disabled):not([aria-disabled="true"]) at (0, 5, 0).
    const jsxFiles = [
      join(here, 'InfluencerStage.jsx'),
      join(here, 'components', 'BuilderPanel.jsx'),
      join(here, 'components', 'MotionPanel.jsx'),
      join(here, 'components', 'ExplorePanel.jsx'),
      join(here, 'components', 'HistoryPanel.jsx'),
      join(here, 'components', 'ModelConfigPanel.jsx'),
      join(here, 'components', 'Dialogs.jsx'),
    ]
    const buttonClasses = new Set()
    const buttonWithAriaPressed = new Set()
    for (const file of jsxFiles) {
      const src = readFileSync(file, 'utf8')
      for (const m of src.matchAll(/<(?:Button|IconButton)\b([\s\S]*?)>/g)) {
        const attrs = m[1]
        const cls = attrs.match(/className=["']([^"']+)["']/)?.[1]
        if (!cls) continue
        for (const token of cls.split(/\s+/).filter(Boolean)) {
          buttonClasses.add(token)
          if (/\baria-pressed\b/.test(attrs)) buttonWithAriaPressed.add(token)
        }
      }
    }

    const rules = []
    for (const m of STYLES.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selectors = m[1].split(',').map((s) => s.trim()).filter(Boolean)
      const body = m[2]
      for (const sel of selectors) rules.push({ sel, body })
    }
    const calcSpec = (sel) => {
      // Count classes (.x), attribute selectors ([x]), and non-:not pseudo-classes (expanding :not(...) args per CSS4).
      let cleaned = sel
      let b = 0
      const countAttrs = (s) => (s.match(/\[[^\]]+\]/g) || []).length
      const countClasses = (s) => (s.match(/\.[A-Za-z_-][A-Za-z0-9_-]*/g) || []).length
      b += countAttrs(cleaned)
      cleaned = cleaned.replace(/\[[^\]]+\]/g, ' ')
      b += countClasses(cleaned)
      cleaned = cleaned.replace(/\.[A-Za-z_-][A-Za-z0-9_-]*/g, ' ')
      b += (cleaned.replace(/:not\(/g, '(').match(/:[A-Za-z-]+/g) || []).length
      return b
    }

    // Classes intentionally relying purely on dsh-ui-kit variant fills/hover (layout-only modifiers)
    const layoutOnlyModifiers = new Set(['inf-cta-primary', 'inf-pill-cta', 'inf-acc-trigger'])
    const styledButtonClasses = [...buttonClasses].filter((cls) => !layoutOnlyModifiers.has(cls))
    assert.ok(styledButtonClasses.includes('inf-mv-tile'), 'JSX audit must discover inf-mv-tile')
    assert.ok(styledButtonClasses.includes('inf-opt-card'), 'JSX audit must discover inf-opt-card')
    assert.ok(styledButtonClasses.includes('inf-upload-box-dashed'), 'JSX audit must discover inf-upload-box-dashed')

    for (const cls of styledButtonClasses) {
      assert.equal(
        rules.some((r) => r.sel.includes(`.${cls}`) && /\bbackground\s*:/.test(r.body)),
        true,
        `${cls} overrides Button styling in STYLES; classify as styled or layoutOnly`,
      )
      const minSpec = buttonWithAriaPressed.has(cls) ? 6 : 5
      for (const pseudo of [':hover:not(:disabled):not([aria-disabled="true"])', ':active:not(:disabled):not([aria-disabled="true"])']) {
        const guarded = rules.filter(
          (r) =>
            r.sel.includes(`.${cls}`)
            && r.sel.includes(pseudo)
            && /\bbackground\s*:/.test(r.body)
            && /\bcolor\s*:/.test(r.body)
            && calcSpec(r.sel) >= minSpec,
        )
        assert.ok(
          guarded.length > 0,
          `Missing >= (0,${minSpec},0) ${pseudo} rule with background + color for .${cls}`,
        )
      }
    }

    // Extra targeted checks for [aria-pressed="true"] selected option tiles in stage & modal scopes
    for (const scope of ['.omnimux-influencer-stage', '.inf-modal-scope']) {
      for (const pseudo of [':hover:not(:disabled):not([aria-disabled="true"])', ':active:not(:disabled):not([aria-disabled="true"])']) {
        const selectedRule = rules.find(
          (r) =>
            r.sel.includes(scope)
            && r.sel.includes('.inf-opt-card')
            && r.sel.includes('[data-selected="true"]')
            && r.sel.includes(pseudo)
            && calcSpec(r.sel) >= 7
            && /\bbackground:\s*var\(--inf-surface\)/.test(r.body),
        )
        assert.ok(selectedRule, `Missing >= (0,7,0) selected ${pseudo} rule for ${scope} .inf-opt-card`)
      }
    }
  })

  it('drives dynamic reference image/video limits, picker accept attrs, recreate intersections, and non-destructive over-limit blocking from Hub contracts', async () => {
    const richCatalog = {
      defaults: { image: 'muse-image', video: 'seedance-2-5', text: 'gemini-3.8-flash', analysis: 'gemini-3.8-flash' },
      image: [
        {
          id: 'muse-image',
          label: 'Muse Image',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 10 } },
          operations: [
            { id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] },
            {
              id: 'image_to_image',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: 10, allowedMimes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/avif'], maxSizeMb: 40 },
              ],
            },
          ],
          channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
        },
        {
          id: 'nano-banana-2-1',
          label: 'Nano Banana 2.1',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text'] },
          operations: [{ id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] }],
          channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
        },
      ],
      video: [
        {
          id: 'seedance-2-5',
          label: 'Seedance 2.5',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { min: 1, max: 30 }, referenceVideos: { min: 0, max: 10 } },
          operations: [
            {
              id: 'video_multi_ref',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'reference_images', type: 'image', role: 'reference', min: 1, max: 30, allowedMimes: ['image/jpeg', 'image/png', 'image/webp', 'image/heic'], maxSizeMb: 30 },
                { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 10, allowedMimes: ['video/mp4', 'video/quicktime'], maxSizeMb: 200, minDurationSec: 2, maxDurationSec: 30 },
              ],
            },
          ],
          channelGroups: [{ id: 'standard', wireGroup: 'standard', default: true, enabled: true }],
        },
        {
          id: 'minimax-h3-video',
          label: 'MiniMax H3 Video',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 9 } },
          operations: [
            {
              id: 'video_multi_ref',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'reference_images', type: 'image', role: 'reference', min: 0, max: 9 },
              ],
            },
          ],
          channelGroups: [{ id: 'standard', wireGroup: 'standard', default: true, enabled: true }],
        },
      ],
      text: [
        {
          id: 'gemini-3.8-flash',
          label: 'Gemini 3.8 Flash',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'image', 'video'] },
          operations: [
            {
              id: 'chat',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'image', type: 'image', role: 'reference', min: 0, max: 10, allowedMimes: ['image/png', 'image/jpeg', 'image/webp', 'image/heic'], maxSizeMb: 20 },
                { slot: 'video', type: 'video', role: 'reference', min: 0, max: 1, allowedMimes: ['video/mp4', 'video/mov'], maxSizeMb: 50 },
              ],
            },
          ],
          channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
        },
      ],
    }

    const storedRoles = {
      sheetImage: { model: 'nano-banana-2-1', group: 'default' },
      motionVideo: { model: 'seedance-2-5', group: 'standard' },
      recreateImage: { model: 'muse-image', group: 'default' },
      motionPlanner: { model: 'gemini-3.8-flash', group: 'default' },
      recreatePlanner: { model: 'gemini-3.8-flash', group: 'default' },
    }
    const buildModelCfg = () => resolveEffectiveRoleConfig(storedRoles, richCatalog)
    const sample12Images = Array.from({ length: 12 }, (_, i) => `/omnimux/influencer/media/uploads/cast-${i + 1}.png`)

    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).endsWith('/overview')) {
        const mc = buildModelCfg()
        return {
          ok: true,
          status: 200,
          json: async () => ({
            auth: { logged_in: true, authenticated: true },
            taxonomy,
            presets: { hero: [], items: [] },
            motionExplore: { hero: [], presets: [], community: [] },
            visualStyles: [],
            localPresets: [],
            tasks: [
              {
                task_id: 'task_12_refs',
                kind: 'motion',
                status: 'SUCCESS',
                created_at: '2026-12-03 10:00:00',
                model: 'seedance-2-5',
                prompt: 'Dance in neon plaza',
                outputUrl: 'http://localhost/seed25.mp4',
                properties: {
                  input: JSON.stringify({
                    mode: 'motion',
                    prompt: 'Dance in neon plaza',
                    subject_image_urls: sample12Images,
                    video_url: '/omnimux/influencer/media/uploads/ref-clip.mp4',
                  }),
                },
              },
            ],
            references: {
              uploaded: [
                {
                  id: 'ref-portrait.heic',
                  source: 'uploaded',
                  kind: 'image',
                  mime: 'image/heic',
                  sizeBytes: 2048,
                  title: 'ref-portrait.heic',
                  url: '/omnimux/influencer/media/uploads/ref-portrait.heic',
                },
              ],
              generated: [],
              library: [],
            },
            modelConfig: mc,
            mediaContracts: mc.mediaContracts,
          }),
        }
      }
      if (String(url).endsWith('/model-config') && init.method === 'PUT') {
        const body = JSON.parse(init.body)
        Object.assign(storedRoles, body.roles || {})
        return { ok: true, status: 200, json: async () => buildModelCfg() }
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
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      // 1. In design mode with text-only nano-banana-2-1, upload button is disabled with unsupported label
      const designUploadBtn = host.querySelector('.inf-upload-dashed')
      assert.equal(designUploadBtn?.disabled, true)
      assert.equal(designUploadBtn?.getAttribute('data-disabled'), 'true')
      assert.match(designUploadBtn?.textContent || '', /当前模型不支持参考图/)

      // 2. Switch sheetImage to muse-image via 模型配置 -> design upload enables + picker accept excludes image/avif & includes heic
      const modelsTabBtn = [...host.querySelectorAll('.inf-tabs-bar [role="tab"]')].find((b) => b.textContent?.includes('模型配置'))
      await act(async () => { modelsTabBtn.click() })
      const sheetSelect = host.querySelector('select[aria-label="角色生图模型"], [aria-label="角色生图模型"]')
      if (sheetSelect?.tagName === 'SELECT') {
        await act(async () => {
          sheetSelect.value = 'muse-image'
          sheetSelect.dispatchEvent(new Event('change', { bubbles: true }))
        })
      } else {
        storedRoles.sheetImage = { model: 'muse-image', group: 'default' }
      }

      // Trigger refresh via hub event or click if DropdownSelect isn't native <select>
      await act(async () => {
        root.render(h(InfluencerStage, { t: tZh, visible: false }))
      })
      await act(async () => {
        root.render(h(InfluencerStage, { t: tZh, visible: true }))
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      const enabledDesignUpload = host.querySelector('.inf-upload-dashed')
      assert.equal(enabledDesignUpload?.disabled, false)
      await act(async () => { enabledDesignUpload.click() })
      const imgPickerDialog = document.querySelector('[role="dialog"]')
      const imgFileInput = imgPickerDialog?.querySelector('input[type="file"]')
      const imgAccept = imgFileInput?.getAttribute('accept') || ''
      assert.ok(imgAccept.includes('image/heic') && imgAccept.includes('.heic'), 'design image accept must reflect HEIC from muse-image')
      assert.equal(imgAccept.includes('image/avif'), false, 'AVIF must be stripped via Hub probe intersection')

      // Pick HEIC portrait via MediaPickerDialog card + confirm -> retains portrait with non-destructive error & disabled generate
      const heicCard = [...imgPickerDialog.querySelectorAll('[role="checkbox"].omx-asset-pick-card')].find((b) => b.textContent?.includes('ref-portrait.heic'))
      assert.ok(heicCard)
      await act(async () => { heicCard.click() })
      const confirmBtn = [...imgPickerDialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === '确认使用')
      assert.ok(confirmBtn && !confirmBtn.disabled, 'confirm button must enable once a card is selected')
      await act(async () => { confirmBtn.click() })
      assert.ok(host.querySelector('.inf-ref-thumb'), 'portrait reference must be attached')

      storedRoles.sheetImage = { model: 'nano-banana-2-1', group: 'default' }
      await act(async () => { root.render(h(InfluencerStage, { t: tZh, visible: false })) })
      await act(async () => { root.render(h(InfluencerStage, { t: tZh, visible: true })) })
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      assert.ok(host.querySelector('.inf-ref-thumb'), 'switching to text-only model must not silently drop attached portrait')
      assert.match(host.querySelector('.inf-contract-error')?.textContent || '', /不支持参考图像/)
      const genCharBtn = host.querySelector('.inf-gen-bar .inf-cta-primary')
      assert.equal(genCharBtn?.disabled, true)

      // 3. Switch to 动态视频 (Seedance 2.5): check dynamic video hint (2..30s, 200 MB, MP4 / MOV) & picker accept
      const motionSurfaceBtn = [...host.querySelectorAll('.inf-seg-btn')].find((b) => b.textContent?.includes('动态视频'))
      await act(async () => { motionSurfaceBtn.click() })
      const vidSlotBox = host.querySelector('[data-slot="video"]')
      assert.match(vidSlotBox?.textContent || '', /MP4 \/ MOV/)
      assert.match(vidSlotBox?.textContent || '', /2 至 30 秒/)
      assert.match(vidSlotBox?.textContent || '', /200 MB/)
      assert.equal((host.textContent || '').includes('4 至 30 秒'), false)

      await act(async () => { vidSlotBox.click() })
      const vidDialog = document.querySelector('[role="dialog"]')
      const vidAccept = vidDialog?.querySelector('input[type="file"]')?.getAttribute('accept') || ''
      assert.equal(vidAccept.includes('video/mp4') && vidAccept.includes('video/quicktime'), true)
      assert.equal(vidAccept.includes('video/webm'), false, 'seedance-2-5 only allows mp4/quicktime')
      await act(async () => {
        const closeBtn = [...vidDialog.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '关闭' || b.textContent?.trim() === '关闭')
        closeBtn?.click()
      })

      // Switch to 爆款复刻 -> shows intersected limit (10 from gemini-3.8-flash ∩ seedance-2-5 ∩ muse-image), NOT 4
      const recreateSubTab = [...host.querySelectorAll('.inf-motion-tab-btn')].find((b) => b.textContent?.includes('爆款复刻'))
      await act(async () => { recreateSubTab.click() })
      assert.match(host.querySelector('[data-slot="image"]')?.textContent || '', /最多 10 张参考图片/)

      // 4. Hydrate 12 images + 1 video from History Regenerate into motion mode (seedance-2-5 allows 30), then switch to MiniMax H3 (9 imgs, no video)
      const histTab = [...host.querySelectorAll('.inf-tabs-bar [role="tab"]')].find((b) => b.textContent?.includes('历史记录'))
      await act(async () => { histTab.click() })
      const histCard = host.querySelector('.inf-media-card')
      await act(async () => { histCard.click() })
      const histDlg = document.querySelector('[role="dialog"]')
      const regenBtn = [...histDlg.querySelectorAll('button')].find((b) => b.textContent?.includes('重新生成'))
      await act(async () => { regenBtn.click() })

      assert.equal(host.querySelectorAll('.inf-cast-tile').length, 12, 'seedance-2-5 must keep all 12 images')
      assert.ok(host.querySelector('.inf-video-attached-box'))
      assert.equal(host.querySelectorAll('.inf-cast-tile[data-exceeded="true"]').length, 0)

      storedRoles.motionVideo = { model: 'minimax-h3-video', group: 'standard' }
      await act(async () => { root.render(h(InfluencerStage, { t: tZh, visible: false })) })
      await act(async () => { root.render(h(InfluencerStage, { t: tZh, visible: true })) })
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      assert.equal(host.querySelectorAll('.inf-cast-tile').length, 12, 'switching to stricter model must retain all 12 attached images non-destructively')
      assert.equal(host.querySelectorAll('.inf-cast-tile[data-exceeded="true"]').length, 3, 'indices 9..11 must be flagged exceeded for max=9')
      assert.equal(host.querySelector('.inf-video-attached-box')?.getAttribute('data-error'), 'true')
      assert.match(host.querySelector('.inf-contract-error')?.textContent || '', /已挂载 12 张参考图/)
      assert.equal(host.querySelector('.inf-gen-bar .inf-cta-primary')?.disabled, true)
      assert.equal((host.textContent || '').includes('·'), false, 'zero middle dots across error and badge states')
    } finally {
      act(() => { root.unmount() })
      globalThis.fetch = prevFetch
      host.remove()
    }
  })

  it('operates MediaPickerDialog for single-select, double-click, multi-select quota, tabs/search, and 503 native fallback + drop', async () => {
    const storedRoles = {
      sheetImage: { model: 'muse-image', group: 'default' },
      motionVideo: { model: 'kling-v2', group: 'standard' },
      recreateAnalyze: { model: 'gemini-3.8-flash', group: 'default' },
    }
    const pickerCatalog = {
      defaults: { image: 'muse-image', video: 'kling-v2', text: 'gemini-3.8-flash', analysis: 'gemini-3.8-flash' },
      image: [
        {
          id: 'muse-image',
          label: 'Muse Image',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'image'], referenceImages: { min: 0, max: 1 } },
          operations: [
            { id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] },
            {
              id: 'image_to_image',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: 1, allowedMimes: ['image/png', 'image/jpeg', 'image/webp'], maxSizeMb: 20 },
              ],
            },
          ],
          channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
        },
      ],
      video: [
        {
          id: 'kling-v2',
          label: 'Kling V2',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'image', 'video'], referenceImages: { min: 1, max: 3 }, referenceVideos: { min: 0, max: 1 } },
          operations: [
            {
              id: 'video_multi_ref',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'reference_images', type: 'image', role: 'reference', min: 1, max: 3, allowedMimes: ['image/png', 'image/jpeg', 'image/webp'], maxSizeMb: 20 },
                { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 1, allowedMimes: ['video/mp4', 'video/quicktime'], maxSizeMb: 100, minDurationSec: 2, maxDurationSec: 15 },
              ],
            },
          ],
          channelGroups: [{ id: 'standard', wireGroup: 'standard', default: true, enabled: true }],
        },
      ],
      text: [
        {
          id: 'gemini-3.8-flash',
          label: 'Gemini 3.8 Flash',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          inputCapability: { modalities: ['text', 'image', 'video'] },
          operations: [
            {
              id: 'chat',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'video', type: 'video', role: 'reference', min: 0, max: 1, allowedMimes: ['video/mp4', 'video/mov'], maxSizeMb: 50 },
              ],
            },
          ],
          channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
        },
      ],
    }
    const buildModelCfg = () => resolveEffectiveRoleConfig(storedRoles, pickerCatalog)
    const uploadCalls = []
    let pickFileCalls = 0
    const references = {
      library: [
        { id: 'lib-1', source: 'library', kind: 'image', mime: 'image/png', sizeBytes: 1024, title: 'Luna Library', url: '/omnimux/assets/luna-lib.png' },
      ],
      uploaded: [
        { id: 'up-1', source: 'uploaded', kind: 'image', mime: 'image/png', sizeBytes: 2048, title: 'Studio Portrait', url: '/omnimux/influencer/media/uploads/up-1.png' },
        { id: 'up-2', source: 'uploaded', kind: 'image', mime: 'image/png', sizeBytes: 2048, title: 'Street Look', url: '/omnimux/influencer/media/uploads/up-2.png' },
        { id: 'vid-up', source: 'uploaded', kind: 'video', mime: 'video/mp4', sizeBytes: 4096, title: 'Ref Clip', url: '/omnimux/influencer/media/uploads/vid-up.mp4' },
      ],
      generated: [
        { id: 'gen-1', source: 'generated', kind: 'image', mime: 'image/webp', sizeBytes: 3072, title: 'Neon Hero', url: '/omnimux/influencer/media/outputs/gen-1.webp' },
        { id: 'gen-2', source: 'generated', kind: 'image', mime: 'image/webp', sizeBytes: 3072, title: 'Forest Muse', url: '/omnimux/influencer/media/outputs/gen-2.webp' },
        { id: 'vid-gen', source: 'generated', kind: 'video', mime: 'video/mp4', sizeBytes: 4096, title: 'Gen Clip', url: '/omnimux/influencer/media/outputs/vid-gen.mp4' },
      ],
    }

    const prevFetch = globalThis.fetch
    const prevFileReader = globalThis.FileReader
    globalThis.FileReader = class MockFileReader {
      readAsDataURL(file) {
        this.result = `data:${file.type || 'image/png'};base64,AAAA`
        this.onload?.()
      }
    }
    globalThis.fetch = async (url, init = {}) => {
      const sUrl = String(url)
      if (sUrl.endsWith('/overview')) {
        const mc = buildModelCfg()
        return {
          ok: true,
          status: 200,
          json: async () => ({
            auth: { logged_in: true, authenticated: true },
            taxonomy,
            presets: { hero: [], items: [] },
            motionExplore: { hero: [], presets: [], community: [] },
            visualStyles: [],
            localPresets: [],
            tasks: [],
            references,
            modelConfig: mc,
            mediaContracts: mc.mediaContracts,
          }),
        }
      }
      if (sUrl.endsWith('/pick-file')) {
        pickFileCalls += 1
        return { ok: false, status: 503, json: async () => ({ error: 'hub-unavailable', message: 'Hub offline' }) }
      }
      if (sUrl.endsWith('/upload')) {
        const payload = JSON.parse(init.body || '{}')
        uploadCalls.push(payload)
        const uploadedItem = {
          id: `up-extra-${uploadCalls.length}`,
          source: 'uploaded',
          kind: payload.kind || 'image',
          mime: payload.mimeType || 'image/png',
          sizeBytes: 1200,
          title: payload.filename || 'dropped.png',
          url: `/omnimux/influencer/media/uploads/${payload.filename || 'dropped.png'}`,
        }
        references.uploaded.push(uploadedItem)
        return { ok: true, status: 200, json: async () => ({ item: uploadedItem }) }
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
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      // 1. Open builderRef single-select dialog: verify Tab-as-Header, external close button, search, filter, single confirm & double-click
      await act(async () => { host.querySelector('.inf-upload-dashed').click() })
      let dlg = document.querySelector('[role="dialog"]')
      assert.ok(dlg?.className.includes('omx-pick-dialog--media'), 'must render shared MediaPickerDialog shell class')
      assert.equal(dlg.textContent.includes('·'), false, 'picker dialog must have zero middle dots')
      assert.ok(dlg.querySelector('.omnimux-modal-close-btn.is-external'), 'external ModalCloseButton must render')

      const imgTabLabels = [...dlg.querySelectorAll('.omx-picker-tab')].map((el) => el.textContent?.trim())
      assert.deepEqual(imgTabLabels, ['全部', '资产库', '已上传', '已生成'])

      // Search filtering hides upload card & shows unmatched empty state; clearing restores
      const searchInput = dlg.querySelector('.omx-picker-search-input')
      const setSearchInput = (val) => {
        const tracker = searchInput._valueTracker
        searchInput.value = val
        if (tracker) tracker.setValue('__prev__')
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
        searchInput.dispatchEvent(new Event('change', { bubbles: true }))
      }
      await act(async () => { setSearchInput('Luna') })
      assert.equal(dlg.querySelectorAll('.omx-asset-pick-card--add').length, 0, 'upload card hides while searching')
      assert.equal(dlg.querySelectorAll('[role="checkbox"].omx-asset-pick-card').length, 1)

      await act(async () => { setSearchInput('nomatch-xyz') })
      assert.match(dlg.querySelector('.omx-picker-empty')?.textContent || '', /未找到匹配素材/)

      await act(async () => { dlg.querySelector('.omx-picker-search-clear').click() })
      assert.equal(dlg.querySelectorAll('.omx-asset-pick-card--add').length, 1, 'upload card returns when search cleared')

      // Tab switch to 资产库 shows only library cards; back to 全部
      await act(async () => {
        dlg.querySelectorAll('.omx-picker-tab')[1].click()
      })
      assert.equal(dlg.querySelectorAll('[role="checkbox"].omx-asset-pick-card').length, 1)
      await act(async () => {
        dlg.querySelectorAll('.omx-picker-tab')[0].click()
      })

      // Single click selects without closing; footer confirm attaches item and closes
      const confirmBtn = [...dlg.querySelectorAll('button')].find((b) => b.textContent?.trim() === '确认使用')
      assert.equal(confirmBtn?.disabled, true)
      const firstCard = dlg.querySelector('[role="checkbox"].omx-asset-pick-card')
      await act(async () => { firstCard.click() })
      assert.equal(document.querySelector('[role="dialog"]') !== null, true, 'single click must not auto-close dialog')
      assert.equal(confirmBtn.disabled, false)
      await act(async () => { confirmBtn.click() })
      assert.equal(document.querySelector('[role="dialog"]'), null, 'confirm closes dialog')
      assert.equal(host.querySelector('.inf-ref-thumb')?.getAttribute('src'), '/omnimux/assets/luna-lib.png')

      // Re-open via change button and test double-click quick confirm
      const changeRefBtn = host.querySelector('.inf-upload-dashed')
      await act(async () => { changeRefBtn.click() })
      dlg = document.querySelector('[role="dialog"]')
      const studioCard = [...dlg.querySelectorAll('[role="checkbox"].omx-asset-pick-card')].find((el) => el.textContent?.includes('Studio Portrait'))
      await act(async () => { studioCard.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true })) })
      await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
      assert.equal(document.querySelector('[role="dialog"]'), null, 'double-click quick confirms in single mode')
      assert.equal(host.querySelector('.inf-ref-thumb')?.getAttribute('src'), '/omnimux/influencer/media/uploads/up-1.png')

      // 2. Test unified PickerAddCard click -> 503 native fallback invokes browser input seamlessly without error toast, and drop uploads
      await act(async () => { host.querySelector('.inf-upload-dashed').click() })
      dlg = document.querySelector('[role="dialog"]')
      const hiddenInput = dlg.querySelector('input[type="file"]')
      let hiddenInputClicks = 0
      hiddenInput.addEventListener('click', () => { hiddenInputClicks += 1 })
      await act(async () => { dlg.querySelector('.omx-asset-pick-card--add').click() })
      await act(async () => { await new Promise((r) => setTimeout(r, 15)) })
      assert.equal(pickFileCalls, 1)
      assert.equal(hiddenInputClicks, 1, '503 hub-unavailable must transparently open browser file input fallback')
      assert.equal(host.querySelector('.inf-toast'), null, 'seamless 503 fallback must not show error toast')

      const droppedFile = new dom.window.File(['pngdata'], 'dropped-hero.png', { type: 'image/png' })
      const dropEvt = new dom.window.Event('drop', { bubbles: true, cancelable: true })
      dropEvt.dataTransfer = { files: [droppedFile] }
      await act(async () => { dlg.querySelector('.omx-asset-pick-card--add').dispatchEvent(dropEvt) })
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })
      assert.equal(uploadCalls.length, 1)
      assert.equal(uploadCalls[0].filename, 'dropped-hero.png')
      assert.equal(host.querySelector('.inf-ref-thumb')?.getAttribute('src'), '/omnimux/influencer/media/uploads/dropped-hero.png')

      // 3. Switch to 动态视频: test video tabs (no 资产库) and multi-select character picker (max=3, alreadyAdded + quota disable + batch attach)
      const motionBtn = [...host.querySelectorAll('.inf-seg-btn')].find((b) => b.textContent?.includes('动态视频'))
      await act(async () => { motionBtn.click() })

      await act(async () => { host.querySelector('[data-slot="video"]').click() })
      dlg = document.querySelector('[role="dialog"]')
      assert.deepEqual([...dlg.querySelectorAll('.omx-picker-tab')].map((el) => el.textContent?.trim()), ['全部', '已上传', '已生成'])
      await act(async () => { dlg.querySelector('.omnimux-modal-close-btn').click() })

      // Pick first character in multi mode -> pre-occupies 1 of 3
      const openMotionCharPicker = () => host.querySelector('[data-slot="image"], .inf-cast-grid .inf-upload-box-dashed').click()
      await act(async () => { openMotionCharPicker() })
      dlg = document.querySelector('[role="dialog"]')
      assert.ok([...dlg.querySelectorAll('button')].some((b) => b.textContent?.trim() === '确认添加'))
      const lunaCard1 = [...dlg.querySelectorAll('[role="checkbox"].omx-asset-pick-card')].find((el) => el.textContent?.includes('Luna Library'))
      await act(async () => { lunaCard1.click() })
      const confirmAdd1 = [...dlg.querySelectorAll('button')].find((b) => b.textContent?.trim() === '确认添加')
      await act(async () => { confirmAdd1.click() })
      assert.equal(host.querySelectorAll('.inf-cast-tile').length, 1)

      // Re-open multi picker: Luna Library marked alreadyAdded, selecting 2 more hits cap=3 and disables unpicked cards
      await act(async () => { openMotionCharPicker() })
      dlg = document.querySelector('[role="dialog"]')
      const cards = [...dlg.querySelectorAll('[role="checkbox"].omx-asset-pick-card')]
      const lunaLocked = cards.find((el) => el.textContent?.includes('Luna Library'))
      assert.equal(lunaLocked?.getAttribute('data-already'), 'true')
      const pickStudio = cards.find((el) => el.textContent?.includes('Studio Portrait'))
      const pickStreet = cards.find((el) => el.textContent?.includes('Street Look'))
      const thirdCard = cards.find((el) => el.textContent?.includes('Neon Hero'))
      await act(async () => {
        pickStudio.click()
        pickStreet.click()
      })
      assert.match(dlg.querySelector('.omx-picker-meta')?.textContent || '', /已选 2 项，还可添加 0 项/)
      assert.equal(thirdCard?.getAttribute('aria-disabled'), 'true', 'remaining 0 must disable additional unpicked cards')
      const confirmAdd2 = [...dlg.querySelectorAll('button')].find((b) => b.textContent?.trim() === '确认添加')
      await act(async () => { confirmAdd2.click() })
      assert.equal(host.querySelectorAll('.inf-cast-tile').length, 3, 'batch multi-select must attach all picked characters atomically')
    } finally {
      act(() => { root.unmount() })
      globalThis.fetch = prevFetch
      globalThis.FileReader = prevFileReader
      host.remove()
    }
  })

  it('preserves MediaPickerDialog state across parent re-renders, deduplicates cross-bucket URLs, validates multi-drop before slicing, and aborts cancelled in-flight uploads', async () => {
    const storedRoles = {
      sheetImage: { model: 'muse-image', group: 'default' },
      motionVideo: { model: 'kling-v2', group: 'standard' },
      recreateAnalyze: { model: 'gemini-3.8-flash', group: 'default' },
    }
    const catalog = {
      defaults: { image: 'muse-image', video: 'kling-v2', text: 'gemini-3.8-flash', analysis: 'gemini-3.8-flash' },
      image: [
        {
          id: 'muse-image',
          label: 'Muse Image',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          operations: [
            {
              id: 'image_to_image',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: 1, allowedMimes: ['image/png'], maxSizeMb: 20 },
              ],
            },
          ],
          channelGroups: [{ id: 'default', wireGroup: 'default', default: true, enabled: true }],
        },
      ],
      video: [
        {
          id: 'kling-v2',
          label: 'Kling V2',
          selectable: true,
          visible: true,
          executionStatus: 'ready',
          operations: [
            {
              id: 'video_multi_ref',
              inputs: [
                { slot: 'prompt', type: 'text', role: 'prompt' },
                { slot: 'reference_images', type: 'image', role: 'reference', min: 1, max: 2, allowedMimes: ['image/png'], maxSizeMb: 20 },
                { slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 1, allowedMimes: ['video/mp4'], maxSizeMb: 50 },
              ],
            },
          ],
          channelGroups: [{ id: 'standard', wireGroup: 'standard', default: true, enabled: true }],
        },
      ],
      text: [],
    }
    const buildModelCfg = () => resolveEffectiveRoleConfig(storedRoles, catalog)
    const dupUrl = '/omnimux/assets/shared-dup.png'
    const references = {
      library: [
        { id: 'lib-dup', kind: 'image', mime: 'image/png', sizeBytes: 1024, title: 'Dup Char', url: dupUrl },
      ],
      uploaded: [
        { id: 'up-other', source: 'uploaded', kind: 'image', mime: 'image/png', sizeBytes: 1024, title: 'Unique Upload', url: '/omnimux/influencer/media/uploads/unique.png' },
      ],
      generated: [
        { id: 'gen-dup', kind: 'image', mime: 'image/png', sizeBytes: 1024, title: 'Dup Char', url: dupUrl },
      ],
    }

    const uploadCalls = []
    let releaseSlowUpload = null
    let slowUpload = false
    const prevFetch = globalThis.fetch
    const prevFileReader = globalThis.FileReader
    globalThis.FileReader = class MockFileReader {
      readAsDataURL(file) {
        this.result = `data:${file.type || 'image/png'};base64,BBBB`
        this.onload?.()
      }
    }
    globalThis.fetch = async (url, init = {}) => {
      const sUrl = String(url)
      if (sUrl.endsWith('/overview')) {
        const mc = buildModelCfg()
        return {
          ok: true,
          status: 200,
          json: async () => ({
            auth: { logged_in: true, authenticated: true },
            taxonomy,
            presets: { hero: [], items: [] },
            motionExplore: { hero: [], presets: [], community: [] },
            visualStyles: [],
            localPresets: [],
            tasks: [],
            references,
            modelConfig: mc,
            mediaContracts: mc.mediaContracts,
          }),
        }
      }
      if (sUrl.endsWith('/pick-file')) {
        return { ok: false, status: 400, json: async () => ({ error: 'picker-unavailable', message: 'Unavailable' }) }
      }
      if (sUrl.endsWith('/upload')) {
        const payload = JSON.parse(init.body || '{}')
        uploadCalls.push(payload)
        if (slowUpload) {
          await new Promise((res) => { releaseSlowUpload = res })
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            item: {
              id: `uploaded-${uploadCalls.length}`,
              source: 'uploaded',
              kind: payload.kind || 'image',
              mime: payload.mimeType || 'image/png',
              sizeBytes: 1200,
              title: payload.filename || 'ok.png',
              url: `/omnimux/influencer/media/uploads/${payload.filename || 'ok.png'}`,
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
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      // 1. Open dialog, type search + select card + switch tab, then parent re-renders with new t function reference -> state must stay intact
      await act(async () => { host.querySelector('.inf-upload-dashed').click() })
      let dlg = document.querySelector('[role="dialog"]')
      const searchInput = dlg.querySelector('.omx-picker-search-input')
      await act(async () => {
        dlg.querySelectorAll('.omx-picker-tab')[1].click()
        const tracker = searchInput._valueTracker
        searchInput.value = 'Dup'
        if (tracker) tracker.setValue('__prev__')
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
        searchInput.dispatchEvent(new Event('change', { bubbles: true }))
      })
      const dupCard = dlg.querySelector('[role="checkbox"].omx-asset-pick-card')
      await act(async () => { dupCard.click() })
      assert.equal(dupCard.getAttribute('data-selected'), 'true')

      const tZhCopy = (k) => tZh(k)
      await act(async () => {
        root.render(h(InfluencerStage, { t: tZhCopy, visible: true }))
      })
      dlg = document.querySelector('[role="dialog"]')
      assert.equal(dlg.querySelector('.omx-picker-search-input')?.value, 'Dup', 'search query must survive parent re-render')
      assert.equal(dlg.querySelectorAll('.omx-picker-tab')[1].getAttribute('data-active'), 'true', 'active tab must survive parent re-render')
      assert.equal(dlg.querySelector('[role="checkbox"].omx-asset-pick-card')?.getAttribute('data-selected'), 'true', 'selected card must survive parent re-render')

      // Clear search -> close dialog; test picker-unavailable fallback triggers file input
      await act(async () => { dlg.querySelector('.omx-picker-search-clear').click() })
      const hiddenInput = dlg.querySelector('input[type="file"]')
      let fallbackClicks = 0
      hiddenInput.addEventListener('click', () => { fallbackClicks += 1 })
      await act(async () => { dlg.querySelector('.omx-asset-pick-card--add').click() })
      await act(async () => { await new Promise((r) => setTimeout(r, 15)) })
      assert.equal(fallbackClicks, 1, 'picker-unavailable code must trigger hidden file input fallback')

      // Test in-flight upload cancelled on modal close does not attach stale upload
      slowUpload = true
      const slowFile = new dom.window.File(['png'], 'stale-upload.png', { type: 'image/png' })
      const slowDrop = new dom.window.Event('drop', { bubbles: true, cancelable: true })
      slowDrop.dataTransfer = { files: [slowFile] }
      await act(async () => { dlg.querySelector('.omx-asset-pick-card--add').dispatchEvent(slowDrop) })
      await act(async () => { dlg.querySelector('.omnimux-modal-close-btn').click() })
      assert.equal(document.querySelector('[role="dialog"]'), null)
      await act(async () => { releaseSlowUpload?.(); await new Promise((r) => setTimeout(r, 15)) })
      assert.equal(host.querySelector('.inf-ref-thumb'), null, 'cancelled async upload must not mutate draft after modal close')
      slowUpload = false
      uploadCalls.length = 0

      // 2. Switch to motion mode (max=2): cross-bucket duplicate URL takes only 1 quota slot (1 left), and multi-drop [invalid.txt, valid.png, excess.png] uploads valid.png
      const motionBtn = [...host.querySelectorAll('.inf-seg-btn')].find((b) => b.textContent?.includes('动态视频'))
      await act(async () => { motionBtn.click() })
      await act(async () => { host.querySelector('[data-slot="image"]').click() })
      dlg = document.querySelector('[role="dialog"]')

      // Both library and generated cards share dupUrl; selecting one marks both and leaves 1 quota slot remaining (Unique Upload stays enabled!)
      const allCards = [...dlg.querySelectorAll('[role="checkbox"].omx-asset-pick-card')]
      const firstDup = allCards[0]
      await act(async () => { firstDup.click() })
      assert.match(dlg.querySelector('.omx-picker-meta')?.textContent || '', /已选 1 项，还可添加 1 项/)
      const uniqueCard = allCards.find((el) => el.textContent?.includes('Unique Upload'))
      assert.equal(uniqueCard?.getAttribute('aria-disabled'), 'false', 'cross-bucket duplicate URL must only consume 1 quota slot')
      await act(async () => { [...dlg.querySelectorAll('button')].find((b) => b.textContent?.trim() === '确认添加').click() })
      assert.equal(host.querySelectorAll('.inf-cast-tile').length, 1)

      // Drop [bad.txt, valid1.png, extra.png] with remaining=1: precheck rejects bad.txt, uploads valid1.png (not dropped!), ignores extra.png & surfaces cap warning
      await act(async () => { host.querySelector('[data-slot="image"], .inf-cast-grid .inf-upload-box-dashed').click() })
      dlg = document.querySelector('[role="dialog"]')
      const badTxt = new dom.window.File(['txt'], 'bad.txt', { type: 'text/plain' })
      const goodPng = new dom.window.File(['png'], 'valid1.png', { type: 'image/png' })
      const extraPng = new dom.window.File(['png'], 'extra.png', { type: 'image/png' })
      const batchDrop = new dom.window.Event('drop', { bubbles: true, cancelable: true })
      batchDrop.dataTransfer = { files: [badTxt, goodPng, extraPng] }
      await act(async () => { dlg.querySelector('.omx-asset-pick-card--add').dispatchEvent(batchDrop) })
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      assert.equal(uploadCalls.length, 1, 'must validate before slicing so valid1.png is uploaded instead of dropped behind bad.txt')
      assert.equal(uploadCalls[0].filename, 'valid1.png')
      assert.equal(host.querySelectorAll('.inf-cast-tile').length, 2, 'uploaded valid1.png must fill remaining quota to 2')
      assert.ok(host.querySelector('.inf-toast'), 'rejected bad.txt / excess must surface toast warning')
    } finally {
      act(() => { root.unmount() })
      globalThis.fetch = prevFetch
      globalThis.FileReader = prevFileReader
      host.remove()
    }
  })

  it('passes userInitiated in quota precheck, retries once after login completion, localizes auth errors, and suppresses redundant quota toasts', async () => {
    const prevFetch = globalThis.fetch
    const prevQuota = window.__omnimuxQuota
    const prevAuth = window.__omnimuxAuth
    const ensureContexts = []
    let loggedIn = false
    let precheckOutcome = { ok: false, reason: 'auth' }
    let quotaPhase = 'closed'
    let authPhase = 'closed'
    const fetchCalls = []

    const overviewPayload = {
      taxonomy,
      presets: { hero: [], items: [] },
      motionExplore: { hero: [], presets: [], community: [] },
      visualStyles: [],
      references: { library: [], uploaded: [], generated: [] },
      localPresets: [],
      auth: { authenticated: true, logged_in: true },
      tasks: [
        {
          task_id: 'task-failed-sheet',
          kind: 'sheet',
          status: 'FAILED',
          model: 'gpt-image-2.6',
          group: 'default',
          fail_reason: 'previous error',
          properties: { input: JSON.stringify({ tier: 'normal', selection: {} }) },
        },
      ],
      modelConfig: {
        roles: {
          sheetImage: { configuredModel: 'gpt-image-2.6', effectiveModel: 'gpt-image-2.6', status: 'selected', constraints: { mediaSlots: { image: { supported: true, max: 1 } } } },
          motionVideo: { configuredModel: 'kling-v3', effectiveModel: 'kling-v3', status: 'selected', constraints: { mediaSlots: { image: { supported: true, max: 2 } } } },
        },
      },
    }

    globalThis.fetch = async (url, init = {}) => {
      fetchCalls.push({ url, method: init.method || 'GET' })
      if (String(url).endsWith('/overview')) {
        return { ok: true, status: 200, json: async () => overviewPayload }
      }
      if (String(url).includes('/generate/character') || String(url).includes('/retry')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ task: { task_id: 'task-ok-1', kind: 'sheet', status: 'RUNNING', progress: '10%' } }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }

    window.__omnimuxAuth = {
      isLoggedIn: () => loggedIn,
      getSnapshot: () => ({ phase: authPhase }),
    }
    window.__omnimuxQuota = {
      getSnapshot: () => ({ phase: quotaPhase }),
      notify: () => {},
      ensureQuota: async (ctx) => {
        ensureContexts.push(ctx)
        return precheckOutcome
      },
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(InfluencerStage, { t: tZh, visible: true }))
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      // 1. Cancelled LoginGate (still signed out) must NEVER show raw "needs-omnimux" string
      const genBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('生成角色'))
      assert.ok(genBtn)
      await act(async () => { genBtn.click() })
      assert.equal(ensureContexts.length, 1)
      assert.equal(ensureContexts[0].userInitiated, true)
      const toastText = host.querySelector('.inf-toast')?.textContent || ''
      assert.ok(toastText.includes('请先登录 OmniMux'), `expected localized auth message, got "${toastText}"`)
      assert.equal(toastText.includes('needs-omnimux'), false, 'raw needs-omnimux code must never appear in user toast')

      // 2. When precheck finishes with user now signed in (LoginGate succeeded), api retries precheck once and submits
      let calls = 0
      window.__omnimuxQuota.ensureQuota = async (ctx) => {
        ensureContexts.push(ctx)
        calls += 1
        if (calls === 1) {
          loggedIn = true
          return { ok: false, reason: 'auth' }
        }
        return { ok: true }
      }
      fetchCalls.length = 0
      await act(async () => { genBtn.click() })
      assert.equal(calls, 2, 'must re-check quota once after sign-in completes')
      assert.equal(fetchCalls.some((c) => String(c.url).includes('/generate/character')), true, 'must submit character generation after sign-in recovery')

      // 3. Sibling retryTask path with open QuotaGate suppresses duplicate raw quota-exceeded toast
      quotaPhase = 'open'
      window.__omnimuxQuota.ensureQuota = async (ctx) => {
        ensureContexts.push(ctx)
        return { ok: false, reason: 'quota' }
      }
      const historyTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes('历史'))
      if (historyTab) {
        await act(async () => { historyTab.click() })
      }
      const retryBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('重试'))
      assert.ok(retryBtn)
      await act(async () => {
        const toastClose = host.querySelector('.inf-toast button')
        if (toastClose) toastClose.click()
      })
      await act(async () => { retryBtn.click() })
      assert.equal(host.querySelector('.inf-toast'), null, 'open QuotaGate must suppress duplicate quota-exceeded toast on retry')
    } finally {
      act(() => { root.unmount() })
      globalThis.fetch = prevFetch
      if (prevQuota === undefined) delete window.__omnimuxQuota
      else window.__omnimuxQuota = prevQuota
      if (prevAuth === undefined) delete window.__omnimuxAuth
      else window.__omnimuxAuth = prevAuth
      host.remove()
    }
  })

  it('formats Asset-Library-aligned history titles, relative times, and progress percentages without middle dots', () => {
    const humanTask = {
      task_id: 'inf_aaa111',
      kind: 'sheet',
      properties: {
        input: JSON.stringify({
          tier: 'normal',
          selection: { gender: ['non_binary'], age: ['adult'], ethnicity_origin_base: ['european'] },
          brief: '',
        }),
      },
    }
    assert.equal(formatHistoryTaskTitle(humanTask, { taxonomy, t: tZh }), '角色 非二元性别 成年 欧洲裔')
    assert.equal(formatHistoryTaskTitle(humanTask, { taxonomy, t: tEn }), 'Character Non-binary Adult European')

    const catTask = {
      task_id: 'inf_cat222',
      kind: 'sheet',
      properties: {
        input: JSON.stringify({
          tier: 'cats',
          selection: { animal_breed: ['cat_british_shorthair'], coat_color: ['coat_white'] },
        }),
      },
    }
    assert.equal(formatHistoryTaskTitle(catTask, { taxonomy, t: tZh }), '猫咪角色 英国短毛猫 白色')

    const editTask = {
      task_id: 'inf_edit999111',
      kind: 'sheet',
      properties: { input: JSON.stringify({ tier: 'normal', image_mode: 'edit', selection: {} }) },
    }
    assert.equal(formatHistoryTaskTitle(editTask, { taxonomy, t: tZh }), '参考角色 999111')

    const videoTask = {
      task_id: 'inf_vid888222',
      kind: 'motion',
      prompt: 'Streetwear run\nwith smooth tracking',
    }
    assert.equal(formatHistoryTaskTitle(videoTask, { taxonomy, t: tZh }), 'Streetwear run with smooth tracking')
    assert.equal(
      formatHistoryTaskTitle({ task_id: 'inf_rec123456', kind: 'recreate' }, { taxonomy, t: tZh }),
      '爆款复刻 123456',
    )

    const now = Date.UTC(2026, 11, 3, 12, 0, 0)
    assert.equal(formatHistoryTimeAgo(now - 20_000, tZh, now), '刚刚')
    assert.equal(formatHistoryTimeAgo(now - 3 * 60_000, tZh, now), '3分钟前')
    assert.equal(formatHistoryTimeAgo(now - 2 * 3600_000, tZh, now), '2小时前')
    assert.equal(formatHistoryTimeAgo(now - 5 * 86400_000, tZh, now), '5天前')
    assert.equal(formatHistoryTimeAgo(now - 62 * 86400_000, tZh, now), '2个月前')
    assert.equal(formatHistoryTimeAgo(now - 400 * 86400_000, tZh, now), '1年前')
    assert.equal(formatHistoryTimeAgo(null, tZh, now), '—')

    assert.equal(taskProgressPercent({ progress: '65%' }), 65)
    assert.equal(taskProgressPercent({ progress: '0%' }), 1)
    assert.equal(taskProgressPercent({ progress: '' }), 10)
  })

  it('renders HistoryPanel using shared 16:10 tray MediaCard with menu, quick actions, and isolated clicks', async () => {
    const prevFetch = globalThis.fetch
    const prevQuota = window.__omnimuxQuota
    const postCalls = []
    const now = Date.now()
    const historyTaxonomy = {
      categories: [
        { id: 'gender', options: [{ id: 'non_binary', label_en: 'Non-binary' }] },
        { id: 'age', options: [{ id: 'adult', label_en: 'Adult' }] },
        { id: 'ethnicity_origin_base', options: [{ id: 'european', label_en: 'European' }] },
      ],
    }

    const mockOverview = {
      auth: { authenticated: true, logged_in: true },
      taxonomy: historyTaxonomy,
      presets: { categories: [], presets: [] },
      motionExplore: { presets: [] },
      localPresets: [],
      references: { uploaded: [], library: [] },
      modelConfig: { roles: { sheetImage: { model: 'gpt-image-2.6', group: 'default' } } },
      tasks: [
        {
          id: 10,
          task_id: 'inf_sheet_with_mv',
          kind: 'sheet',
          status: 'SUCCESS',
          progress: '100%',
          outputUrl: '/omnimux/influencer/media/outputs/sheet-mv.png',
          created_at: now - 3 * 3600_000,
          properties: {
            input: JSON.stringify({
              tier: 'normal',
              selection: { gender: ['non_binary'], age: ['adult'], ethnicity_origin_base: ['european'] },
            }),
          },
        },
        {
          id: 11,
          task_id: 'inf_mv_child',
          parent_task_id: 'inf_sheet_with_mv',
          kind: 'multiview',
          status: 'SUCCESS',
          progress: '100%',
          outputUrl: '/omnimux/influencer/media/outputs/mv-child.png',
          created_at: now - 2 * 3600_000,
        },
        {
          id: 12,
          task_id: 'inf_sheet_plain',
          kind: 'sheet',
          status: 'SUCCESS',
          progress: '100%',
          outputUrl: '/omnimux/influencer/media/outputs/sheet-plain.png',
          created_at: now - 25 * 60_000,
          properties: { input: JSON.stringify({ tier: 'normal', brief: '都市女摄影师' }) },
        },
        {
          id: 13,
          task_id: 'inf_motion_ready',
          kind: 'motion',
          status: 'SUCCESS',
          progress: '100%',
          prompt: '复古街头穿搭快剪变装视频',
          outputUrl: '/omnimux/influencer/media/outputs/motion-ready.mp4',
          created_at: now - 10 * 60_000,
        },
        {
          id: 14,
          task_id: 'inf_running_ring',
          kind: 'sheet',
          status: 'RUNNING',
          progress: '65%',
          created_at: now - 10_000,
          properties: { input: JSON.stringify({ tier: 'normal', brief: '队列生成角色' }) },
        },
        {
          id: 15,
          task_id: 'inf_failed_plinth',
          kind: 'sheet',
          status: 'FAILED',
          progress: '10%',
          created_at: now - 86400_000,
          properties: { input: JSON.stringify({ tier: 'normal', brief: '重试测试角色' }) },
        },
      ],
    }

    globalThis.fetch = async (url, init = {}) => {
      const s = String(url)
      if (s.includes('/overview')) {
        return { ok: true, status: 200, json: async () => mockOverview }
      }
      if ((init?.method || 'GET').toUpperCase() === 'POST') {
        postCalls.push({ url: s, body: init.body })
        return { ok: true, status: 200, json: async () => ({ ok: true, task: { task_id: 'inf_new_job' } }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }
    window.__omnimuxQuota = {
      getSnapshot: () => ({ phase: 'closed' }),
      notify: () => {},
      ensureQuota: async () => ({ ok: true }),
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(InfluencerStage, { t: tZh, visible: true }))
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })

      const historyTab = [...host.querySelectorAll('.inf-tabs-bar [role="tab"]')].find((el) => el.textContent?.includes('历史记录'))
      assert.ok(historyTab)
      await act(async () => { historyTab.click() })

      const grid = host.querySelector('[data-history-grid="true"]')
      assert.ok(grid, 'must render CardGrid history container')
      const cards = [...grid.querySelectorAll('.inf-history-card')]
      assert.equal(cards.length, 5, 'must show 5 root tasks and fold child multiview into inf-mv-tile')
      assert.equal(grid.querySelector('.inf-card-status-overlay'), null, 'legacy dark overlay must be removed')
      assert.equal(grid.querySelector('.inf-card-hover-bar'), null, 'legacy bottom scrim bar must be removed')
      assert.equal((grid.textContent || '').includes('·'), false, 'history grid must never contain middle dots')

      const mvCard = cards[0]
      assert.match(mvCard.className, /MediaCard-tray/, 'history card must use dsh-ui-kit MediaCard tray variant')
      assert.ok(mvCard.querySelector('[class*="aspect16x10"]'), 'history card must use 16:10 tray cover ratio')
      assert.match(mvCard.textContent || '', /角色 非二元性别 成年 欧洲裔/)
      assert.match(mvCard.textContent || '', /3小时前/)

      const plainCard = cards[1]
      assert.match(plainCard.textContent || '', /都市女摄影师/)
      assert.match(plainCard.textContent || '', /25分钟前/)

      const videoCard = cards[2]
      assert.ok(videoCard.querySelector('.inf-history-video-play'), 'ready video card must render centered play badge')
      assert.match(videoCard.textContent || '', /视频/)

      const runningCard = cards[3]
      assert.equal(runningCard.querySelector('.inf-history-progress-pct')?.textContent?.trim(), '65%')
      assert.match(runningCard.textContent || '', /生成中/)

      const failedCard = cards[4]
      assert.ok(failedCard.querySelector('.inf-history-placeholder-icon--error'), 'failed card must render clean alert plinth')
      assert.match(failedCard.textContent || '', /失败/)

      // Clicking "..." button opens Menu WITHOUT opening preview dialog; selecting 生成多视角 calls /multiview
      const moreBtn = plainCard.querySelector('.inf-history-more-btn')
      assert.ok(moreBtn, 'card must render ... actions trigger button')
      await act(async () => { moreBtn.click() })
      assert.equal(document.querySelector('[role="dialog"]'), null, 'opening ... menu must not trigger card preview')
      const menu = plainCard.querySelector('[role="menu"]')
      assert.ok(menu, 'Menu popover must open when clicking ... button')
      const mvMenuItem = [...menu.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.includes('生成多视角'))
      assert.ok(mvMenuItem, 'eligible sheet without multiview must expose Generate multi-view menu item')
      await act(async () => { mvMenuItem.click() })
      assert.equal(postCalls.some((c) => c.url.includes('/generate/multiview') && String(c.body || '').includes('inf_sheet_plain')), true, 'Menu Generate multi-view must call /generate/multiview API with parentTaskId')
      assert.equal(document.querySelector('[role="dialog"]'), null, 'Menu Generate multi-view must not open preview dialog')

      // Direct Retry button on failed card triggers /retry without opening preview dialog
      const directRetryBtn = [...failedCard.querySelectorAll('button')].find((b) => b.textContent?.includes('重试'))
      assert.ok(directRetryBtn)
      await act(async () => { directRetryBtn.click() })
      assert.equal(postCalls.some((c) => c.url.includes('/inf_failed_plinth/retry')), true, 'direct Retry must call /retry API')
      assert.equal(document.querySelector('[role="dialog"]'), null, 'direct Retry must not open preview dialog')

      // Clicking multi-view corner tile opens MultiViewDialog without opening HistoryPreviewDialog
      const mvTileBtn = mvCard.querySelector('.inf-mv-tile')
      assert.ok(mvTileBtn)
      await act(async () => { mvTileBtn.click() })
      const mvDialog = document.querySelector('[role="dialog"]')
      assert.ok(mvDialog && (mvDialog.getAttribute('aria-label') || '').includes('多视角'), 'mv tile click must open MultiViewDialog')

      // Corner quick button Turn to motion switches sidebar to Motion without opening preview dialog
      const quickMotionBtn = plainCard.querySelector('.inf-history-quick-btn')
      assert.ok(quickMotionBtn, 'ready character sheet must expose hover quick action for Turn to motion')
      await act(async () => { quickMotionBtn.click() })
      assert.match(host.querySelector('.inf-seg-btn[data-active="true"]')?.textContent || '', /动态视频/)
    } finally {
      act(() => { root.unmount() })
      globalThis.fetch = prevFetch
      window.__omnimuxQuota = prevQuota
      host.remove()
    }
  })
})

async function withHistoryStage({ t, overview, respond }, check) {
  const prevFetch = globalThis.fetch
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/overview')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          auth: { logged_in: true, authenticated: true },
          taxonomy,
          presets: { hero: [], items: [] },
          motionExplore: { hero: [], presets: [], community: [] },
          visualStyles: [],
          references: { library: [], uploaded: [], generated: [] },
          localPresets: [],
          ...overview(),
        }),
      }
    }
    assert.ok(respond, 'Unexpected stage request ' + url)
    return respond(String(url), init)
  }
  const render = async (visible) => {
    await act(async () => { root.render(h(InfluencerStage, { t, visible })) })
  }
  try {
    await render(true)
    await check(host, async () => {
      await render(false)
      await render(true)
    })
  } finally {
    await act(async () => { root.unmount() })
    globalThis.fetch = prevFetch
    host.remove()
  }
}

async function clickVisibleControl(scope, selector, label) {
  const control = [...scope.querySelectorAll(selector)].find((el) =>
    el.getAttribute('aria-label') === label || el.textContent.trim() === label
  )
  assert.ok(control, 'Expected control ' + label)
  await act(async () => { control.click() })
}

async function openHistory(host, t) {
  const tab = [...host.querySelectorAll('.inf-tabs-bar [role="tab"]')].find((el) =>
    el.textContent.trim().startsWith(t('History'))
  )
  assert.ok(tab, 'Expected History tab')
  await act(async () => { tab.click() })
}

function videoHistoryTask(kind, prompt, duration, details = {}) {
  return {
    task_id: 'task_rec_1',
    kind,
    status: 'SUCCESS',
    model: 'kling-3-motion',
    prompt,
    outputUrl: '/fixtures/history.mp4',
    properties: {
      input: JSON.stringify({
        mode: kind,
        duration_sec: duration,
        aspect_ratio: '9:16',
        resolution: '720p',
        ...details,
      }),
    },
  }
}

const historyModes = new Map([
  ['motion', 'Motion transfer'],
  ['replace', 'Object swap'],
  ['recreate', 'Viral Recreate'],
])

it('property #581 copies the exact prompt of each history task through the preview Copy action', async () => {
  const prompt = fc.string({ unit: fc.constantFrom('A', 'z', '景', '🙂', '\n', ' '), maxLength: 20 })
    .map((body) => 'Opening ' + body + ' scene')
  await fc.assert(fc.asyncProperty(
    fc.constantFrom('motion', 'replace', 'recreate'), prompt, async (mode, text) => {
      await withHistoryStage({
        t: tZh,
        overview: () => ({ tasks: [videoHistoryTask(mode, text, -1)] }),
      }, async (host) => {
        await openHistory(host, tZh)
        const card = host.querySelector('[data-task-id="task_rec_1"]')
        assert.ok(card)
        await act(async () => { card.click() })
        const dialog = document.querySelector('[role="dialog"]')
        assert.ok(dialog)
        const previous = document.execCommand
        const copies = []
        try {
          document.execCommand = (command) => {
            assert.equal(command, 'copy')
            copies.push(document.activeElement.value)
            return true
          }
          await clickVisibleControl(dialog, 'button', tZh('Copy'))
          assert.deepEqual(copies, [text], 'Clipboard must receive the full unmodified history prompt')
        } finally {
          if (previous === undefined) delete document.execCommand
          else document.execCommand = previous
        }
      })
    },
  ), { examples: [['recreate', 'Recreate dance clip']], seed: 581, numRuns: 10 })
})

it('property #581 regenerates history into its saved mode, prompt and allowed duration', async () => {
  const crossModePairs = fc.constantFrom(
    ['motion', 'recreate'], ['recreate', 'replace'], ['replace', 'motion'],
  )
  const durations = [-1, 5, 10]
  const prompts = fc.string({ unit: fc.constantFrom('M', '舞', '\n', ' '), maxLength: 20 })
    .map((body) => 'Draft ' + body + ' clips')
  await fc.assert(fc.asyncProperty(
    crossModePairs, prompts, fc.constantFrom(-1, 5, 10),
    async ([activeMode, savedMode], prompt, duration) => {
      await withHistoryStage({
        t: tZh,
        overview: () => ({
          tasks: [videoHistoryTask(savedMode, prompt, duration)],
          modelConfig: { roles: { motionVideo: { constraints: { durations } } } },
        }),
      }, async (host) => {
        await clickVisibleControl(host, '.inf-seg-btn', tZh('Motion video'))
        await clickVisibleControl(host, '.inf-motion-tab-btn', tZh(historyModes.get(activeMode)))
        await openHistory(host, tZh)
        const card = host.querySelector('[data-task-id="task_rec_1"]')
        assert.ok(card)
        await act(async () => { card.click() })
        const dialog = document.querySelector('[role="dialog"]')
        assert.ok(dialog)
        await clickVisibleControl(dialog, 'button', tZh('Regenerate'))
        assert.equal(host.querySelector('.inf-motion-tab-btn[data-active="true"]')?.textContent.trim(), tZh(historyModes.get(savedMode)))
        const promptSwitch = host.querySelector('[role="switch"]')
        assert.ok(promptSwitch)
        if (promptSwitch.getAttribute('aria-checked') === 'false') {
          await act(async () => { promptSwitch.click() })
        }
        assert.equal(host.querySelector('textarea')?.value, prompt)
        const activeChips = [...host.querySelectorAll('.inf-chip-btn[data-active="true"]')].map((chip) => chip.textContent.trim())
        assert.ok(activeChips.includes(duration === -1 ? tZh('param.autoDuration') : String(duration) + 's'))
      })
    },
  ), { examples: [[['motion', 'recreate'], 'Recreate dance clip', -1]], seed: 581, numRuns: 12 })
})

it('property #581 keeps auto duration only when the effective model accepts it', () => {
  const fixedDurations = fc.uniqueArray(fc.integer({ min: 6, max: 30 }), { minLength: 1, maxLength: 4 })
  fc.assert(fc.property(fixedDurations, fc.boolean(), fc.constantFrom(-1, '-1'), (fixed, hasAuto, durationSec) => {
    const result = clampMotionParams({ durationSec }, { durations: hasAuto ? [...fixed, -1] : fixed })
    const expectedDuration = hasAuto ? -1 : fixed.reduce((lowest, value) => Math.min(lowest, value))
    assert.equal(result.params.durationSec, expectedDuration)
    assert.deepEqual(result.adjustments, hasAuto ? [] : [{ field: 'durationSec', from: -1, to: expectedDuration }])
  }), { examples: [[[5, 10], true, -1], [[6, 10], false, -1]], seed: 581 })
})

it('property #644 presents saved video tasks without a prompt by localized video kind and task suffix', async () => {
  const suffix = fc.integer({ min: 100000, max: 999999 }).map(String)
  const modeTitles = new Map([
    ['recreate', { zh: '爆款复刻', en: 'Viral Recreate' }],
    ['motion', { zh: '动态视频', en: 'Motion video' }],
    ['replace', { zh: '角色替换', en: 'Character replace' }],
  ])
  await fc.assert(fc.asyncProperty(
    fc.constantFrom('motion', 'replace', 'recreate'), suffix, fc.constantFrom('zh', 'en'),
    async (mode, taskSuffix, locale) => {
      const t = locale === 'zh' ? tZh : tEn
      const taskId = 'inf_demo' + taskSuffix
      await withHistoryStage({
        t, overview: () => ({ tasks: [{ ...videoHistoryTask(mode, '', -1), task_id: taskId }] }),
      }, async (host) => {
        await openHistory(host, t)
        const card = host.querySelector('[data-task-id="' + taskId + '"]')
        assert.ok(card)
        const { zh, en } = modeTitles.get(mode)
        const title = (locale === 'zh' ? zh : en) + ' ' + taskSuffix
        assert.equal(card.getAttribute('aria-label'), title)
        assert.equal(card.querySelector('.inf-history-card-title')?.textContent, title)
      })
    },
  ), { examples: [['recreate', '123456', 'zh']], seed: 644, numRuns: 12 })
})

it('property #595 keeps a legal reference draft intact on stricter model selection and blocks only incompatible submission', async () => {
  const stricterLimit = fc.integer({ min: 2, max: 12 })
  const surplus = fc.integer({ min: 0, max: 4 })
  await fc.assert(fc.asyncProperty(stricterLimit, surplus, fc.boolean(), async (cap, extra, acceptsVideo) => {
    const images = Array.from({ length: cap + extra }, (_, i) => '/fixtures/cast-' + (i + 1) + '.png')
    const referenceVideo = '/fixtures/reference.mp4'
    let selectedModel = 'wide-video'
    function modelRow(id, limit, withVideo) {
      const inputs = [
        { slot: 'prompt', type: 'text', role: 'prompt' },
        { slot: 'reference_images', type: 'image', role: 'reference', min: 1, max: limit },
      ]
      if (withVideo) inputs.push({ slot: 'reference_videos', type: 'video', role: 'reference', min: 0, max: 1 })
      return {
        id,
        label: id,
        operations: [{ id: 'video_multi_ref', inputs }],
        channelGroups: [{ id: 'standard', wireGroup: 'standard', enabled: true }],
      }
    }
    const catalog = {
      video: [modelRow('wide-video', 30, true), modelRow('narrow-video', cap, acceptsVideo)],
    }
    await withHistoryStage({
      t: tZh,
      overview: () => {
        const modelConfig = resolveEffectiveRoleConfig({ motionVideo: { model: selectedModel, group: 'standard' } }, catalog)
        return {
          modelConfig,
          mediaContracts: modelConfig.mediaContracts,
          tasks: [videoHistoryTask('motion', 'Use saved cast', 5, {
            subject_image_urls: images,
            video_url: referenceVideo,
          })],
        }
      },
    }, async (host, refresh) => {
      await openHistory(host, tZh)
      const card = host.querySelector('[data-task-id="task_rec_1"]')
      assert.ok(card)
      await act(async () => { card.click() })
      const dialog = document.querySelector('[role="dialog"]')
      assert.ok(dialog)
      await clickVisibleControl(dialog, 'button', tZh('Regenerate'))

      function assertDraft(max, supportsVideo) {
        const tiles = Array.from(host.querySelectorAll('.inf-cast-tile'))
        assert.deepEqual(tiles.map((tile) => tile.querySelector('img')?.getAttribute('src')), images)
        assert.deepEqual(tiles.map((tile) => tile.getAttribute('data-exceeded') === 'true'),
          images.map((_, i) => i >= max), 'Only surplus references should be invalid')
        const selectedVideo = host.querySelector('.inf-video-attached-box')
        assert.ok(selectedVideo, 'Keep the original video reference even if the model rejects it')
        assert.equal(selectedVideo.getAttribute('data-error') === 'true', !supportsVideo)
        assert.equal(host.querySelector('.inf-gen-bar .inf-cta-primary')?.disabled, images.length > max || !supportsVideo)
      }

      assertDraft(30, true)
      selectedModel = 'narrow-video'
      await refresh()
      assertDraft(cap, acceptsVideo)
      selectedModel = 'wide-video'
      await refresh()
      assertDraft(30, true)
    })
  }), { examples: [[9, 3, false], [9, 0, true]], seed: 595, numRuns: 12 })
})

it('property #636 localizes auth failures across create and retry and submits exactly once after confirmed login', async () => {
  const previousAuth = window.__omnimuxAuth
  const previousQuota = window.__omnimuxQuota
  try {
    for (const [t, signInMessage] of [
      [tZh, '请先登录 OmniMux 账号后再试'],
      [tEn, 'Please sign in to OmniMux and try again.'],
    ]) {
      for (const action of ['create', 'retry']) {
        for (const outcome of ['cancelled', 'gate-open', 'signed-in']) {
          let signedIn = false
          const prechecks = []
          const submissions = []
          const expectedRoute = action === 'create'
            ? '/omnimux/influencer/generate/character' : '/omnimux/influencer/tasks/failed-task/retry'
          window.__omnimuxAuth = {
            isLoggedIn: () => signedIn,
            getSnapshot: () => ({ phase: outcome === 'gate-open' ? 'authorizing' : 'closed' }),
          }
          window.__omnimuxQuota = {
            getSnapshot: () => ({ phase: 'closed' }),
            notify() {},
            async ensureQuota(context) {
              prechecks.push(context.userInitiated)
              if (signedIn) return { ok: true }
              if (outcome === 'signed-in') signedIn = true
              return { ok: false, reason: 'auth' }
            },
          }
          await withHistoryStage({
            t,
            overview: () => ({
              tasks: [{ task_id: 'failed-task', kind: 'sheet', status: 'FAILED' }],
              modelConfig: { roles: { sheetImage: { status: 'selected', effectiveModel: 'muse-image' } } },
            }),
            respond: async (url, init) => {
              submissions.push([url, init.method])
              return {
                ok: true,
                status: 200,
                json: async () => ({ task: { task_id: 'started-task', kind: 'sheet', status: 'RUNNING' } }),
              }
            },
          }, async (host) => {
            if (action === 'retry') await openHistory(host, t)
            await clickVisibleControl(host, 'button', t(action === 'retry' ? 'Retry' : 'Generate character'))
            assert.deepEqual(prechecks, outcome === 'signed-in' ? [true, true] : [true])
            assert.deepEqual(submissions, outcome === 'signed-in' ? [[expectedRoute, 'POST']] : [])
            const toast = host.querySelector('.inf-toast')
            if (outcome === 'cancelled') assert.ok(toast?.textContent.includes(signInMessage), toast?.textContent)
            else assert.equal(toast, null)
          })
        }
      }
    }
  } finally {
    if (previousAuth === undefined) delete window.__omnimuxAuth
    else window.__omnimuxAuth = previousAuth
    if (previousQuota === undefined) delete window.__omnimuxQuota
    else window.__omnimuxQuota = previousQuota
  }
})

it('property #606 refreshes the open reference picker after each library change and ignores unrelated Hub events', async () => {
  const modelConfig = resolveEffectiveRoleConfig({ sheetImage: { model: 'muse-image', group: 'default' } }, {
    image: [{
      id: 'muse-image',
      operations: [
        { id: 'text_to_image', inputs: [{ slot: 'prompt', type: 'text', role: 'prompt' }] },
        { id: 'image_to_image', inputs: [{ slot: 'reference_image', type: 'image', role: 'reference', min: 0, max: 3 }] },
      ],
      channelGroups: [{ id: 'default', wireGroup: 'default', enabled: true }],
    }],
  })
  await fc.assert(fc.asyncProperty(
    fc.constantFrom('create', 'update', 'delete'), fc.integer({ min: 1, max: 99999 }),
    async (operation, revision) => {
      const previousHubEvents = window.__omnimuxHubEvents
      const subscribers = new Map()
      const assetId = 'role-' + revision
      const asset = {
        id: assetId, source: 'library', kind: 'image', mime: 'image/png', sizeBytes: 1024,
        title: 'Original portrait ' + revision,
        url: '/omnimux/assets/library/preview?id=' + assetId + '&file=portrait.png',
      }
      const updatedAsset = { ...asset, title: 'Latest portrait ' + revision }
      const before = operation === 'create' ? [] : [asset]
      const after = operation === 'delete' ? [] : [updatedAsset]
      let library = before
      let overviewReads = 0
      window.__omnimuxHubEvents = {
        subscribe(type, callback) {
          subscribers.set(type, callback)
          return () => subscribers.delete(type)
        },
      }
      try {
        await withHistoryStage({
          t: tZh,
          overview: () => {
            overviewReads += 1
            return { references: { library, uploaded: [], generated: [] }, modelConfig, mediaContracts: modelConfig.mediaContracts }
          },
        }, async (host) => {
          const picker = host.querySelector('.inf-upload-dashed')
          assert.ok(picker && !picker.disabled)
          await act(async () => { picker.click() })
          const dialog = document.querySelector('[role="dialog"]')
          assert.ok(dialog)
          function assertCards(expected) {
            const cards = Array.from(dialog.querySelectorAll('[role="checkbox"].omx-asset-pick-card'))
            assert.equal(cards.length, expected.length, 'Open picker must show the latest asset library')
            for (const item of expected) {
              assert.ok(cards.some((card) => card.textContent.includes(item.title)), item.title)
            }
          }
          assertCards(before)

          library = after
          await act(async () => {
            subscribers.get('unrelated:test-event')?.({ type: 'unrelated:test-event' })
          })
          assert.equal(overviewReads, 1)
          assertCards(before)
          await act(async () => {
            subscribers.get('omnimux:assets:changed')?.({
              type: 'omnimux:assets:changed',
              payload: { lrev: revision, arev: 0, op: operation, ids: [assetId], assetType: 'character' },
            })
          })
          assert.equal(overviewReads, 2, 'A library change must fetch one new overview')
          assertCards(after)
        })
        assert.equal(subscribers.size, 0)
      } finally {
        if (previousHubEvents === undefined) delete window.__omnimuxHubEvents
        else window.__omnimuxHubEvents = previousHubEvents
      }
    },
  ), { examples: [['create', 1], ['update', 2], ['delete', 3]], seed: 606, numRuns: 12 })
})

it('property #693 switches right panel to History on submit and unlocks generate button for unlimited concurrent tasks', async () => {
  const previousAuth = window.__omnimuxAuth
  const previousQuota = window.__omnimuxQuota
  const previousHubEvents = window.__omnimuxHubEvents
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('explore', 'models'),
        fc.constantFrom('design', 'motion'),
        fc.integer({ min: 2, max: 4 }),
        async (startTab, surface, batchCount) => {
          const subscribers = new Map()
          const pendingPosts = []
          let serverTasks = []
          let overviewReads = 0
          let staleOverviewDeferred = null

          window.__omnimuxAuth = {
            isLoggedIn: () => true,
            getSnapshot: () => ({ phase: 'closed' }),
          }
          window.__omnimuxQuota = {
            getSnapshot: () => ({ phase: 'closed' }),
            notify() {},
            ensureQuota: async () => ({ ok: true }),
          }
          window.__omnimuxHubEvents = {
            subscribe(type, callback) {
              subscribers.set(type, callback)
              return () => subscribers.delete(type)
            },
          }

          const prevFetch = globalThis.fetch
          const host = document.createElement('div')
          document.body.append(host)
          const root = createRoot(host)

          globalThis.fetch = async (url, init = {}) => {
            const target = String(url)
            if (target.endsWith('/overview')) {
              overviewReads += 1
              if (overviewReads === 2) {
                staleOverviewDeferred = {}
                staleOverviewDeferred.promise = new Promise((resolve) => {
                  staleOverviewDeferred.resolve = resolve
                })
                const tasksSnapshot = await staleOverviewDeferred.promise
                return {
                  ok: true,
                  status: 200,
                  json: async () => ({
                    auth: { logged_in: true, authenticated: true },
                    taxonomy,
                    presets: { hero: [], items: [] },
                    motionExplore: { hero: [], presets: [], community: [] },
                    visualStyles: [],
                    references: { library: [], uploaded: [], generated: [] },
                    localPresets: [],
                    tasks: tasksSnapshot,
                    modelConfig: {
                      roles: {
                        sheetImage: { status: 'selected', effectiveModel: 'muse-image' },
                        motionVideo: { status: 'selected', effectiveModel: 'seedance-2-5', constraints: { aspectRatios: ['9:16'], durations: [5], resolutions: ['720p'] } },
                      },
                    },
                  }),
                }
              }
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  auth: { logged_in: true, authenticated: true },
                  taxonomy,
                  presets: { hero: [], items: [] },
                  motionExplore: { hero: [], presets: [], community: [] },
                  visualStyles: [],
                  references: { library: [], uploaded: [], generated: [] },
                  localPresets: [],
                  tasks: [...serverTasks],
                  modelConfig: {
                    roles: {
                      sheetImage: { status: 'selected', effectiveModel: 'muse-image' },
                      motionVideo: { status: 'selected', effectiveModel: 'seedance-2-5', constraints: { aspectRatios: ['9:16'], durations: [5], resolutions: ['720p'] } },
                    },
                  },
                }),
              }
            }

            if (target.includes('/generate/character') || target.includes('/generate/motion')) {
              const parsed = init.body ? JSON.parse(init.body) : {}
              const deferred = { url: target, body: parsed }
              deferred.promise = new Promise((resolve) => {
                deferred.resolve = resolve
              })
              pendingPosts.push(deferred)
              const task = await deferred.promise
              return { ok: true, status: 200, json: async () => ({ task }) }
            }

            return { ok: true, status: 200, json: async () => ({}) }
          }

          try {
            await act(async () => { root.render(h(InfluencerStage, { t: tZh, visible: true })) })
            await act(async () => { await new Promise((r) => setTimeout(r, 15)) })

            // Trigger an in-flight older overview load right before submit to prove mergeCreatedTask isn't clobbered by stale snapshots
            await act(async () => {
              subscribers.get('omnimux:assets:changed')?.({ type: 'omnimux:assets:changed' })
            })

            if (startTab === 'models') {
              await clickVisibleControl(host, '.inf-tabs-bar [role="tab"]', tZh('Model settings'))
            } else {
              await clickVisibleControl(host, '.inf-tabs-bar [role="tab"]', tZh('Explore'))
            }

            if (surface === 'motion') {
              await clickVisibleControl(host, '.inf-seg-btn', tZh('Motion video'))
            }

            const ctaLabel = surface === 'design' ? tZh('Generate character') : tZh('Generate video')

            for (let step = 1; step <= batchCount; step += 1) {
              const genBtn = host.querySelector('.inf-gen-bar .inf-cta-primary')
              assert.ok(genBtn && genBtn.textContent.includes(ctaLabel))
              assert.equal(genBtn.disabled, false, `Generate CTA must be unlocked before concurrent submission #${step}`)

              await act(async () => { genBtn.click() })
              await act(async () => { await new Promise((r) => setTimeout(r, 5)) })

              // Even before POST /generate/* settles, right panel must already be on History tab
              const activeTab = host.querySelector('.inf-tabs-bar [role="tab"][aria-selected="true"]')
              assert.ok(activeTab?.textContent.trim().startsWith(tZh('History')), 'Right panel must switch to History tab immediately on submit')

              const latestPost = pendingPosts.at(-1)
              assert.ok(latestPost, `Expected pending POST for submission #${step}`)
              assert.equal(latestPost.body.wait, false, 'UI submission must pass wait=false so HTTP returns upon task creation')

              const createdTask = {
                task_id: `conc_ui_${surface}_${step}`,
                kind: surface === 'design' ? 'sheet' : 'motion',
                status: 'RUNNING',
                progress: '10%',
                created_at: Date.now(),
              }
              serverTasks.unshift(createdTask)

              await act(async () => { latestPost.resolve(createdTask) })
              await act(async () => { await new Promise((r) => setTimeout(r, 10)) })

              if (step === 1 && staleOverviewDeferred) {
                await act(async () => { staleOverviewDeferred.resolve([]) })
                await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
              }

              // CTA unlocks immediately after task creation even while all earlier tasks remain RUNNING
              const unlockedBtn = host.querySelector('.inf-gen-bar .inf-cta-primary')
              assert.equal(unlockedBtn.disabled, false, `Generate CTA must unlock immediately after task #${step} creation while prior tasks remain RUNNING`)

              const runningCards = [...host.querySelectorAll('.inf-history-card[data-status="running"]')]
              assert.equal(runningCards.length, step, `History tab must display all ${step} concurrent RUNNING cards simultaneously`)
            }

            // Simulate background task completion events arriving
            serverTasks = serverTasks.map((task, idx) => ({
              ...task,
              status: 'SUCCESS',
              progress: '100%',
              outputUrl: `https://example.invalid/out-${idx}.png`,
            }))
            await act(async () => {
              subscribers.get('influencer:task-updated')?.({ type: 'influencer:task-updated' })
            })
            await act(async () => { await new Promise((r) => setTimeout(r, 15)) })

            const readyCards = [...host.querySelectorAll('.inf-history-card[data-status="ready"]')]
            assert.equal(readyCards.length, batchCount)
          } finally {
            if (staleOverviewDeferred) staleOverviewDeferred.resolve([])
            for (const entry of pendingPosts) entry.resolve({ task_id: 'cleanup', status: 'FAILED' })
            await act(async () => { root.unmount() })
            globalThis.fetch = prevFetch
            host.remove()
          }
        },
      ),
      { numRuns: 10, seed: 693 },
    )
  } finally {
    if (previousAuth === undefined) delete window.__omnimuxAuth
    else window.__omnimuxAuth = previousAuth
    if (previousQuota === undefined) delete window.__omnimuxQuota
    else window.__omnimuxQuota = previousQuota
    if (previousHubEvents === undefined) delete window.__omnimuxHubEvents
    else window.__omnimuxHubEvents = previousHubEvents
  }
})

it('handles sibling retry and multiview concurrency independently and updates live dialog progress', async () => {
  const previousAuth = window.__omnimuxAuth
  const previousQuota = window.__omnimuxQuota
  const previousHubEvents = window.__omnimuxHubEvents
  const subscribers = new Map()
  const postBodies = []
  let overviewCall = 0
  const sheetTask = {
    task_id: 'sheet_ready_mv',
    kind: 'sheet',
    status: 'SUCCESS',
    outputUrl: '/omnimux/influencer/media/outputs/sheet_ready_mv.png',
    properties: { input: JSON.stringify({ tier: 'normal', selection: { gender: ['female'] } }) },
  }
  const failedA = { task_id: 'failed_a', kind: 'sheet', status: 'FAILED', fail_reason: 'err-a' }
  const failedB = { task_id: 'failed_b', kind: 'sheet', status: 'FAILED', fail_reason: 'err-b' }
  let serverTasks = [sheetTask, failedA, failedB]

  window.__omnimuxAuth = { isLoggedIn: () => true, getSnapshot: () => ({ phase: 'closed' }) }
  window.__omnimuxQuota = { getSnapshot: () => ({ phase: 'closed' }), notify() {}, ensureQuota: async () => ({ ok: true }) }
  window.__omnimuxHubEvents = {
    subscribe(type, callback) {
      subscribers.set(type, callback)
      return () => subscribers.delete(type)
    },
  }

  try {
    await withHistoryStage({
      t: tZh,
      overview: () => {
        overviewCall += 1
        return {
          tasks: [...serverTasks],
          modelConfig: { roles: { sheetImage: { status: 'selected', effectiveModel: 'muse-image' } } },
        }
      },
      respond: async (url, init) => {
        const body = init.body ? JSON.parse(init.body) : {}
        postBodies.push({ url, body })
        if (url.includes('/generate/multiview')) {
          const mvTask = {
            task_id: 'mv_child_live',
            parent_task_id: sheetTask.task_id,
            kind: 'multiview',
            status: 'RUNNING',
            progress: '15%',
          }
          serverTasks = [mvTask, ...serverTasks]
          return { ok: true, status: 200, json: async () => ({ task: mvTask }) }
        }
        if (url.includes('/retry')) {
          const retryId = url.includes('failed_a') ? 'retry_a' : 'retry_b'
          const retried = { task_id: retryId, kind: 'sheet', status: 'RUNNING', progress: '10%' }
          serverTasks = [retried, ...serverTasks]
          return { ok: true, status: 200, json: async () => ({ task: retried }) }
        }
        return { ok: true, status: 200, json: async () => ({}) }
      },
    }, async (host) => {
      await openHistory(host, tZh)

      // Concurrent retries on two distinct failed cards
      for (const id of ['failed_a', 'failed_b']) {
        const card = host.querySelector(`[data-task-id="${id}"]`)
        assert.ok(card)
        const retryBtn = [...card.querySelectorAll('button')].find((b) => b.textContent.trim() === tZh('Retry'))
        assert.ok(retryBtn)
        await act(async () => { retryBtn.click() })
      }
      assert.equal(postBodies.filter((entry) => entry.url.includes('/retry') && entry.body.wait === false).length, 2)
      assert.ok(host.querySelector('[data-task-id="retry_a"][data-status="running"]'))
      assert.ok(host.querySelector('[data-task-id="retry_b"][data-status="running"]'))

      // Open MultiViewDialog from sheet menu/preview -> clicking Generate multi-view does not disable BuilderPanel CTA and live-updates dialog
      const sheetCard = host.querySelector('[data-task-id="sheet_ready_mv"]')
      assert.ok(sheetCard)
      await act(async () => { sheetCard.click() })
      const previewDlg = document.querySelector('[role="dialog"]')
      assert.ok(previewDlg)
      await clickVisibleControl(previewDlg, 'button', tZh('Multi-view'))
      await act(async () => { await new Promise((r) => setTimeout(r, 15)) })

      assert.equal(postBodies.some((entry) => entry.url.includes('/generate/multiview') && entry.body.wait === false), true)
      const builderCta = host.querySelector('.inf-gen-bar .inf-cta-primary')
      assert.equal(builderCta.disabled, false, 'Multiview creation must not disable Character design CTA')

      // Simulate background multiview completion event -> open preview dialog updates live
      serverTasks = serverTasks.map((row) => (
        row.task_id === 'mv_child_live'
          ? { ...row, status: 'SUCCESS', progress: '100%', outputUrl: '/omnimux/influencer/media/outputs/mv_child_live.png' }
          : row
      ))
      await act(async () => {
        subscribers.get('influencer:task-updated')?.({ type: 'influencer:task-updated' })
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 15)) })
      assert.ok(overviewCall >= 2)
    })
  } finally {
    if (previousAuth === undefined) delete window.__omnimuxAuth
    else window.__omnimuxAuth = previousAuth
    if (previousQuota === undefined) delete window.__omnimuxQuota
    else window.__omnimuxQuota = previousQuota
    if (previousHubEvents === undefined) delete window.__omnimuxHubEvents
    else window.__omnimuxHubEvents = previousHubEvents
  }
})
