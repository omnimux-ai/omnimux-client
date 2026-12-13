import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { DOM_RENDER_LOADERS } from '../../tests/fixtures/dom-render-build.mjs'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { zh } from './locales.js'
import { OFFICIAL_CATEGORIES } from '../gxgen-category-map.js'

/**
 * Render gate for the platform filter (P2-8 / P2-E).
 *
 * The previous version of this gate asserted on the *source text* of
 * `InspirationSection.jsx` with a regex. That is not a constraint: commenting the
 * call out (`{/* buildPlatformFilterOptions(availablePlatforms, t) *\/}`) or
 * making the condition dead (`buildPlatformFilterOptions(...) && null ?`) still
 * matches the regex while the dropdown never renders.
 *
 * This gate instead bundles the real `.jsx` with esbuild, mounts it in jsdom with
 * a stubbed feed response and asserts on the rendered DOM. The `dsh-ui-kit` leaf
 * components are replaced by `tests/fixtures/ui-kit-shim.mjs` (the production kit's
 * lib pulls in `.module.css`, which esbuild cannot inline); the gate itself —
 * whether `InspirationSection` renders the platform dropdown — is plugin code and
 * is exercised for real.
 *
 * Measured behaviour of this gate against deliberate stubs is documented in the
 * suite's own failure output: a commented-out call and a dead condition both fail
 * the "two platforms" assertion, and a component replaced by a stub fails the
 * "trigger opens a listbox" assertion.
 */

const here = fileURLToPath(new URL('.', import.meta.url))
const sourceEntry = join(here, 'InspirationSection.jsx')
const shimEntry = join(here, '../../tests/fixtures', 'ui-kit-shim.mjs')
const cacheDir = join(here, '.esbuild-cache', 'section')

/** aria-label the section puts on the platform dropdown (`filter.platform`). */
const PLATFORM_LABEL = zh['filter.platform']
const SORT_LABEL = zh['filter.sort']
/** aria-label of the always-rendered type dropdown, used as a "mounted" probe. */
const TYPE_LABEL = zh['filter.type']
/** aria-label the section puts on the category dropdown (`filter.category`). */
const CATEGORY_LABEL = zh['filter.category']
const ALL_CATEGORY_LABEL = zh['category.all']
const OFFICIAL_CATEGORY_LABELS = [
  ALL_CATEGORY_LABEL,
  ...OFFICIAL_CATEGORIES.map((row) => zh[`category.${row.id}`]),
]

let bundleCounter = 0

/**
 * Bundle the section with the UI-kit shim in place of `dsh-ui-kit`.
 * @returns {Promise<string>} absolute path of the bundled ESM file
 */
async function bundleSection() {
  mkdirSync(cacheDir, { recursive: true })
  const outFile = join(cacheDir, `section-${bundleCounter}.mjs`)
  bundleCounter += 1
  const result = await esbuild.build({
    loader: DOM_RENDER_LOADERS,
    absWorkingDir: join(here, '..', '..'),
    entryPoints: [sourceEntry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    plugins: [dshPrimitivesForTest(), {
      name: 'ui-kit-shim',
      setup(build) {
        build.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: shimEntry }))
      },
    }],
  })
  const code = result.outputFiles?.[0]?.text
  if (!code) throw new Error('esbuild produced no bundle for InspirationSection.jsx')
  writeFileSync(outFile, code)
  return outFile
}

/**
 * Mount the section against a stubbed feed and wait until it has rendered items.
 *
 * A fresh bundle path per mount gives every case its own module registry, which
 * matters because the feed keeps an SWR cache at module scope — reusing one
 * instance across cases would serve the first case's payload from cache.
 * @param {string[]} platformNames platforms the stubbed feed reports
 * @param {{ onFetch?: (url: string) => void, listStatus?: number }} [options]
 * @returns {Promise<{ document: Document, container: HTMLElement, unmount: () => Promise<void>, close: () => void, waitFor: Function }>}
 */
async function mountSection(platformNames, options = {}) {
  const sectionModule = await import(`${await bundleSection()}?mount=${bundleCounter}`)

  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="host"></div></body></html>', {
    url: 'http://localhost:3000',
  })
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  const previousFetch = globalThis.fetch
  const previousIntersectionObserver = globalThis.IntersectionObserver
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT

  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // The deferred page-load path waits for the host auth bridge; without it only
  // the first effect runs and the second load is never attempted.
  dom.window.__omnimuxAuth = { ensureLogin() {} }
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const items = platformNames.map((name, index) => ({
    id: `item-${index + 1}`,
    title: `item ${index + 1}`,
    source_platform: name,
    is_local: index % 2 === 0,
  }))
  globalThis.fetch = async (url) => {
    const text = String(url)
    options.onFetch?.(text)
    if (text.includes('/omnimux/inspiration/categories')) {
      return { ok: false, status: 500, json: async () => ({ error: 'unused' }) }
    }
    if (options.listStatus === 401 && !text.includes('/local')) {
      return { ok: false, status: 401, json: async () => ({ error: 'needs-omnimux' }) }
    }
    const body = text.includes('/local')
      ? { success: true, data: { items, total: items.length, platforms: platformNames.map((name) => ({ name, count: 1 })) } }
      : { success: true, data: { items, total: items.length } }
    return { ok: true, status: 200, json: async () => body }
  }

  const container = dom.window.document.getElementById('host')
  const reactRoot = createRoot(container)
  const t = (key) => zh[key] || key

  await act(async () => {
    reactRoot.render(React.createElement(sectionModule.InspirationSection, { t, active: true }))
  })
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (container.querySelector(`[aria-label="${TYPE_LABEL}"]`)) break
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  return {
    document: dom.window.document,
    container,
    async waitFor(probe, budgetMs = 2000) {
      const start = Date.now()
      for (;;) {
        const value = probe()
        if (value) return value
        if (Date.now() - start > budgetMs) return null
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20))
        })
      }
    },
    async unmount() {
      await act(async () => reactRoot.unmount())
      globalThis.window = previousWindow
      globalThis.document = previousDocument
      globalThis.fetch = previousFetch
      globalThis.IntersectionObserver = previousIntersectionObserver
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
    },
    close() {
      dom.window.close()
    },
  }
}

/**
 * Platform dropdown triggers rendered on screen.
 * @param {HTMLElement} container
 * @returns {Element[]}
 */
function platformTriggers(container) {
  return [...container.querySelectorAll(`[aria-haspopup="listbox"][aria-label="${PLATFORM_LABEL}"]`)]
}

after(() => {
  rmSync(cacheDir, { recursive: true, force: true })
})

describe('InspirationSection render gate — platform dropdown', () => {
  it('renders no platform dropdown while a single platform is known', async () => {
    const mounted = await mountSection(['tiktok'])
    try {
      // The section itself did render — otherwise the assertion below would pass
      // for the wrong reason.
      assert.ok(
        mounted.container.querySelector(`[aria-label="${TYPE_LABEL}"]`),
        'the section must render its filter bar (type dropdown missing => nothing mounted)',
      )
      assert.equal(
        platformTriggers(mounted.container).length,
        0,
        'a single known platform must not produce a platform dropdown',
      )
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })

  it('renders exactly one platform dropdown once two platforms are known', async () => {
    const mounted = await mountSection(['tiktok', 'x'])
    try {
      assert.equal(
        platformTriggers(mounted.container).length,
        1,
        'two known platforms must produce exactly one platform dropdown',
      )
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })

  it('offers the known platforms and the all-entry in the opened menu', async () => {
    const mounted = await mountSection(['tiktok', 'douyin'])
    try {
      const [trigger] = platformTriggers(mounted.container)
      assert.ok(trigger, 'a two-platform feed must render the dropdown trigger')
      const listboxesBefore = mounted.container.querySelectorAll('[role="listbox"]').length

      await act(async () => {
        trigger.dispatchEvent(new mounted.document.defaultView.MouseEvent('click', { bubbles: true }))
      })

      const listboxesAfter = mounted.container.querySelectorAll('[role="listbox"]').length
      assert.ok(
        listboxesAfter > listboxesBefore,
        'clicking the platform trigger must open a listbox (trigger is not wired to a menu)',
      )
      const openedOptions = [...mounted.container.querySelectorAll('[role="option"]')].map((node) => node.textContent)
      // #3454: douyin is a known platform now, so the menu shows its locale name.
      for (const label of ['TikTok', '抖音', zh['platform.all']]) {
        assert.ok(
          openedOptions.includes(label),
          `the opened menu must offer ${label} (got ${JSON.stringify(openedOptions)})`,
        )
      }
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })
})

describe('InspirationSection render gate — official 18-industry dropdown', () => {
  async function openCategoryOptions(mounted) {
    const trigger = mounted.container.querySelector(`[aria-haspopup="listbox"][aria-label="${CATEGORY_LABEL}"]`)
    assert.ok(trigger, 'the category dropdown trigger must render')
    await act(async () => {
      trigger.dispatchEvent(new mounted.document.defaultView.MouseEvent('click', { bubbles: true }))
    })
    const listbox = trigger.parentElement.querySelector('[role="listbox"]')
    assert.ok(listbox, 'clicking the category trigger must open a listbox')
    return [...listbox.querySelectorAll('[role="option"]')].map((node) => node.textContent)
  }

  it('offers 全部 plus the 18 official Chinese names and never asks /categories', async () => {
    /** @type {string[]} */
    const fetched = []
    const mounted = await mountSection(['tiktok', 'x'], { onFetch: (url) => fetched.push(url) })
    try {
      const labels = await openCategoryOptions(mounted)
      assert.deepEqual(labels, OFFICIAL_CATEGORY_LABELS)
      assert.equal(labels[0], '全部')
      assert.equal(
        fetched.some((url) => url.includes('/categories')),
        false,
        `dropdown must not request /categories: ${JSON.stringify(fetched)}`,
      )
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })

  it('still shows 全部+18 when the cloud catalogue is unauthorized', async () => {
    const mounted = await mountSection(['tiktok'], { listStatus: 401 })
    try {
      const labels = await openCategoryOptions(mounted)
      assert.deepEqual(labels, OFFICIAL_CATEGORY_LABELS)
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })

  it('sends the official id when an industry is chosen', async () => {
    /** @type {string[]} */
    const fetched = []
    const mounted = await mountSection(['tiktok', 'x'], { onFetch: (url) => fetched.push(url) })
    try {
      await openCategoryOptions(mounted)
      const beauty = [...mounted.container.querySelectorAll('[role="option"]')]
        .find((node) => node.textContent === '美妆护肤')
      assert.ok(beauty, '美妆护肤 must be clickable')
      const before = fetched.length
      await act(async () => {
        beauty.dispatchEvent(new mounted.document.defaultView.MouseEvent('click', { bubbles: true }))
      })
      await mounted.waitFor(() => fetched.slice(before).some((url) => url.includes('category=beauty_skincare')))
      const afterPick = fetched.slice(before)
      const cloudUrls = afterPick.filter((url) => /\/omnimux\/inspiration(\?|$)/.test(url) && !url.includes('/local'))
      const localUrls = afterPick.filter((url) => url.includes('/omnimux/inspiration/local'))
      assert.ok(
        cloudUrls.some((url) => url.includes('category=beauty_skincare')),
        `cloud queries must send the official id: ${JSON.stringify(cloudUrls)}`,
      )
      assert.equal(
        localUrls.length,
        0,
        `全部 + 具体行业 must not re-query the local library: ${JSON.stringify(localUrls)}`,
      )
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })

  it('hides the category filter on 灵感库 and drops category from local queries', async () => {
    /** @type {string[]} */
    const fetched = []
    const mounted = await mountSection(['tiktok', 'x'], { onFetch: (url) => fetched.push(url) })
    try {
      const localTab = mounted.container.querySelector('[data-tab="local"]')
      assert.ok(localTab, 'the 灵感库 tab must render')
      const beforeSwitch = fetched.length
      await act(async () => {
        localTab.dispatchEvent(new mounted.document.defaultView.MouseEvent('click', { bubbles: true }))
      })
      await mounted.waitFor(() => fetched.slice(beforeSwitch).some((url) => url.includes('/omnimux/inspiration/local')))
      assert.equal(
        mounted.container.querySelector(`[aria-label="${CATEGORY_LABEL}"]`),
        null,
        '灵感库 must not show the cloud category filter',
      )
      const localUrls = fetched.slice(beforeSwitch).filter((url) => url.includes('/omnimux/inspiration/local'))
      assert.ok(localUrls.length > 0, 'switching to 灵感库 must query the local library')
      assert.equal(
        localUrls.some((url) => /[?&]category=/.test(url)),
        false,
        `local queries after the tab switch must not forward category: ${JSON.stringify(localUrls)}`,
      )
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })

  it('keeps the category filter off 灵感库 so no hidden official id can leak back', async () => {
    /** @type {string[]} */
    const fetched = []
    const mounted = await mountSection(['tiktok', 'x'], { onFetch: (url) => fetched.push(url) })
    try {
      const localTab = mounted.container.querySelector('[data-tab="local"]')
      assert.ok(localTab, 'the 灵感库 tab must render')
      await act(async () => {
        localTab.dispatchEvent(new mounted.document.defaultView.MouseEvent('click', { bubbles: true }))
      })
      await mounted.waitFor(() => fetched.some((url) => url.includes('/omnimux/inspiration/local')))
      assert.equal(
        mounted.container.querySelector(`[aria-label="${CATEGORY_LABEL}"]`),
        null,
        '灵感库 has no category control that could stash a hidden official id',
      )
      const trendingTab = mounted.container.querySelector('[data-tab="public"]')
      assert.ok(trendingTab, 'the 爆款趋势 tab must render')
      const beforeSwitchBack = fetched.length
      await act(async () => {
        trendingTab.dispatchEvent(new mounted.document.defaultView.MouseEvent('click', { bubbles: true }))
      })
      const trigger = mounted.container.querySelector(`[aria-haspopup="listbox"][aria-label="${CATEGORY_LABEL}"]`)
      assert.ok(trigger, 'the category trigger must remain on 全部')
      assert.equal(
        trigger.textContent,
        ALL_CATEGORY_LABEL,
        'switching back must still show 全部, not a hidden official id',
      )
      const cloudUrls = fetched.slice(beforeSwitchBack).filter((url) => /\/omnimux\/inspiration(\?|$)/.test(url) && !url.includes('/local'))
      assert.equal(
        cloudUrls.some((url) => /[?&]category=/.test(url)),
        false,
        `switching back must not reuse a hidden official id: ${JSON.stringify(cloudUrls)}`,
      )
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })
})


describe('InspirationSection render gate — 账号监控 timeline order (#3432)', () => {
  it('offers no sort control on the account monitor and requests the fixed latest order', async () => {
    /** @type {string[]} */
    const fetched = []
    const mounted = await mountSection(['tiktok'], { onFetch: (url) => fetched.push(url) })
    try {
      // 切到账号监控 tab（Tabs shim 同步回写 onChange）
      const tabBtn = mounted.container.querySelector('[data-tab="rivals"]')
      assert.ok(tabBtn, 'the rivals tab must exist')
      await act(async () => { tabBtn.click() })
      const column = await mounted.waitFor(() => mounted.container.querySelector('.omnimux-rival-accounts'), 3000)
      assert.ok(column, 'the persistent account column must render')

      assert.equal(
        mounted.container.querySelector(`[aria-haspopup="listbox"][aria-label="${SORT_LABEL}"]`),
        null,
        'the account monitor timeline is fixed to latest, so it offers no sort dropdown',
      )
      assert.equal(
        mounted.container.querySelector('.omnimux-rival-filter-trigger'),
        null,
        'the retired account filter trigger must not render',
      )
      assert.equal(
        mounted.container.querySelector('.omnimux-rival-filter-panel'),
        null,
        'the retired account filter panel must not render',
      )

      const feedUrls = fetched.filter((url) => url.includes('rival-accounts/posts'))
      assert.ok(feedUrls.length > 0, `the timeline feed must be requested (got ${JSON.stringify(fetched)})`)
      // `latest` is the only order the hook can send, and its wire value is
      // `posted_at`: the timeline must never forward the retired sort choice.
      for (const url of feedUrls) {
        assert.match(url, /[?&]sort=posted_at(?:&|$)/, `the timeline order is fixed to latest (got ${url})`)
      }
    } finally {
      await mounted.unmount()
      mounted.close()
    }
  })
})
