import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import '../../tests/fixtures/dom-bootstrap.mjs'
import { DOM_RENDER_LOADERS } from '../../tests/fixtures/dom-render-build.mjs'
import { en, zh } from './locales.js'
import { browserOnlyPlatform, browserRefreshAvailable, poolQuota, rivalErrorKey } from './rival-health.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const sourceEntry = join(here, 'InspirationStage.jsx')
const shimEntry = join(here, '../../tests/fixtures', 'ui-kit-shim.mjs')
const cacheDir = join(here, '.esbuild-cache', 'social-seam')
const RIVAL_PREFIX = '/omnimux/inspiration/local/rival-accounts'

const ALL_SIX = ['tiktok', 'instagram', 'youtube', 'x', 'douyin', 'xiaohongshu']
let bundleCounter = 0

async function bundleStage() {
  mkdirSync(cacheDir, { recursive: true })
  const outFile = join(cacheDir, `social-seam-${bundleCounter}.mjs`)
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
  if (!code) throw new Error('esbuild produced no bundle for InspirationStage.jsx')
  writeFileSync(outFile, code)
  return outFile
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

async function mountRivalStage({ accounts, status }) {
  const stageModule = await import(`${await bundleStage()}?mount=${bundleCounter}`)
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
  const { window } = dom
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    IntersectionObserver: globalThis.IntersectionObserver,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  globalThis.window = window
  globalThis.document = window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  window.__omnimuxAuth = { ensureLogin() {} }
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.fetch = async (url, opts = {}) => {
    const path = String(url)
    const method = opts?.method ?? 'GET'
    if (path.includes(`${RIVAL_PREFIX}/posts`)) {
      return jsonResponse(200, { success: true, data: { items: [], total: 0, page: 1, page_size: 20, has_more: false, requested_accounts: [] } })
    }
    if (path.includes(`${RIVAL_PREFIX}/status`)) {
      return jsonResponse(200, { success: true, data: status })
    }
    if (path.includes(RIVAL_PREFIX) && method === 'GET') {
      return jsonResponse(200, {
        success: true,
        data: {
          items: accounts,
          total: accounts.length,
          config_summary: {
            refresh_interval_hours: 24,
            posts_per_refresh: 20,
            limits: { cloud_calls_per_account_per_cycle: 2, cloud_calls_per_account_per_day: 4, cloud_calls_global_per_day: 50 },
            poll_interval_ms: 2500,
            collection_source: 'omnimux-social',
            supported_platforms: ALL_SIX,
          },
        },
      })
    }
    return jsonResponse(200, { success: true, data: { items: [], total: 0, platforms: [] } })
  }

  let root
  const t = (key) => zh[key] || key
  await act(async () => {
    root = createRoot(window.document.getElementById('host'))
    root.render(React.createElement(stageModule.InspirationStage, { t, visible: true }))
  })
  const container = window.document.getElementById('host')
  for (let i = 0; i < 60 && !container.querySelector('[data-tab="rivals"]'); i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
  }
  const tabBtn = container.querySelector('[data-tab="rivals"]')
  if (tabBtn) {
    await act(async () => {
      tabBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 0))
    })
  }
  for (let i = 0; i < 60 && !container.querySelector('[data-account-id="ra_xhs"]'); i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
  }

  return {
    container,
    cleanup: async () => {
      await act(async () => { root?.unmount() })
      dom.window.close()
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.fetch = prev.fetch
      globalThis.IntersectionObserver = prev.IntersectionObserver
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT
    },
  }
}

after(() => {
  rmSync(cacheDir, { recursive: true, force: true })
})

describe('Inspiration Rival client adaptation for omnimux-social seam', () => {
  it('hides cloud quota when collection_source is omnimux-social, unlocks XHS standard retry, and maps social error codes cleanly', () => {
    const socialStatus = {
      budget_used: { global_calls: 18 },
      budget_limits: { cloud_calls_global_per_day: 50 },
      collection_source: 'omnimux-social',
      supported_platforms: ALL_SIX,
    }
    const cloudStatus = {
      budget_used: { global_calls: 18 },
      budget_limits: { cloud_calls_global_per_day: 50 },
      collection_source: 'cloud',
    }
    assert.equal(poolQuota(socialStatus, null), null)
    assert.deepEqual(poolQuota(cloudStatus, null), { left: 32, total: 50 })

    assert.equal(browserOnlyPlatform('xiaohongshu'), true)
    assert.equal(browserOnlyPlatform('xiaohongshu', ALL_SIX), false)
    assert.equal(browserRefreshAvailable({ platform: 'xiaohongshu', error_code: 'platform-unsupported' }), true)
    assert.equal(browserRefreshAvailable({ platform: 'xiaohongshu', error_code: 'platform-unsupported' }, ALL_SIX), false)

    for (const [code, key] of [
      ['social-runtime-unavailable', 'rivalAccounts.error.socialRuntimeUnavailable'],
      ['social-needs-auth', 'rivalAccounts.error.socialNeedsAuth'],
      ['social-risk-blocked', 'rivalAccounts.error.socialRiskBlocked'],
    ]) {
      assert.equal(rivalErrorKey(code), key)
      assert.ok(zh[key] && !zh[key].includes('·'), `${key} zh must exist without middots`)
      assert.ok(en[key] && !en[key].includes('·'), `${key} en must exist without middots`)
    }
  })

  it('renders hidden cloud quota badge, standard XHS retry action, and social error messages in mounted DOM', async () => {
    const accounts = [
      {
        id: 'ra_xhs',
        nickname: '小红书博主',
        handle: '@xhs_demo',
        platform: 'xiaohongshu',
        profile_url: 'https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4',
        refresh_state: 'error',
        error_code: 'social-needs-auth',
        consecutive_failures: 1,
        next_auto_refresh_at: null,
        last_refresh_at: new Date(Date.now() - 120_000).toISOString(),
        post_count: 0,
      },
      {
        id: 'ra_tt',
        nickname: 'TikTok Creator',
        handle: '@tt_demo',
        platform: 'tiktok',
        profile_url: 'https://www.tiktok.com/@tt_demo',
        refresh_state: 'error',
        error_code: 'social-runtime-unavailable',
        consecutive_failures: 2,
        next_auto_refresh_at: null,
        last_refresh_at: new Date(Date.now() - 120_000).toISOString(),
        post_count: 0,
      },
    ]
    const status = {
      running: [],
      queued: [],
      paused: { global: false, reason: null, paused_at: null },
      budget_used: { global_calls: 18, per_account: {} },
      budget_limits: { cloud_calls_global_per_day: 50 },
      next_auto_at: null,
      per_account_paused: [],
      collection_source: 'omnimux-social',
      supported_platforms: ALL_SIX,
    }

    const mounted = await mountRivalStage({ accounts, status })
    try {
      const text = mounted.container.textContent || ''
      assert.equal(/\b32\s*\/\s*50\b|\b18\s*\/\s*50\b/.test(text), false, 'cloud quota badge must stay hidden in omnimux-social mode')
      const xhsRow = mounted.container.querySelector('[data-account-id="ra_xhs"]')
      assert.ok(xhsRow, 'XHS row should render')
      const retryBtn = xhsRow.querySelector('.omnimux-rival-retry')
      assert.ok(retryBtn, 'XHS row should show Retry instead of Browser Update when supported by omnimux-social')
      assert.equal(retryBtn.classList.contains('is-browser-update'), false)
      assert.ok(text.includes(zh['rivalAccounts.error.socialNeedsAuth']) || mounted.container.innerHTML.includes(zh['rivalAccounts.error.socialNeedsAuth']))
    } finally {
      await mounted.cleanup()
    }
  })
})
