import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'

/**
 * End-to-end headless Chromium verification for collapsible platform groups and
 * the header-level collapse-all / expand-all control in `RivalAccountColumn` (#1779).
 */

const CHROME_PATH = process.env.OMNIMUX_QA_CHROME
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const HAS_CHROME = existsSync(CHROME_PATH)
const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const shimEntry = join(here, '../../tests/fixtures', 'ui-kit-shim.mjs')

const THEME_TOKENS = `
  :root {
    --dsw-alias-bg-base: #151517;
    --dsw-alias-bg-layer-1: #232324;
    --dsw-alias-bg-layer-2: #2c2c2e;
    --dsw-alias-bg-layer-3: #353638;
    --dsw-alias-bg-module-platform: #353638;
    --dsw-alias-label-primary: #f9fafb;
    --dsw-alias-label-secondary: #cfd3d6;
    --dsw-alias-label-tertiary: #adb2b8;
    --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
    --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
    --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
    --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
    --dsw-alias-brand-primary: #b0b2ff;
    --dsw-alias-state-error-primary: #f87171;
    --dsw-alias-state-warn-primary: #fbbf24;
    --omnimux-motion-dur-fast: 140ms;
    --omnimux-motion-ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  }
  html[data-theme="light"] {
    --dsw-alias-bg-base: #ffffff;
    --dsw-alias-bg-layer-1: #fafafa;
    --dsw-alias-bg-layer-2: #f0f1f3;
    --dsw-alias-bg-layer-3: #e8eaed;
    --dsw-alias-bg-module-platform: #f5f6f7;
    --dsw-alias-label-primary: #0f1115;
    --dsw-alias-label-secondary: #4e545f;
    --dsw-alias-label-tertiary: #606772;
    --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
    --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
    --dsw-alias-border-l3: rgba(0, 0, 0, 0.14);
    --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
    --dsw-alias-brand-primary: #4f46e5;
    --dsw-alias-state-error-primary: #dc2626;
    --dsw-alias-state-warn-primary: #d97706;
  }
`

const ACCOUNTS = [
  { id: 'x1', nickname: 'Alex Rivera', handle: '@alex_rivera', platform: 'x', refresh_state: 'idle', post_count: 2 },
  { id: 'x2', nickname: 'Mina Chen', handle: '@mina_growth', platform: 'x', refresh_state: 'idle', post_count: 1 },
  { id: 'x3', nickname: 'Jordan Park', handle: '@jordanp', platform: 'x', refresh_state: 'idle', post_count: 3 },
  { id: 'x4', nickname: 'Samir Patel', handle: '@samirbuilds', platform: 'x', refresh_state: 'idle', post_count: 1 },
  { id: 'x5', nickname: 'Chloe Wang', handle: '@chloew', platform: 'x', refresh_state: 'idle', post_count: 2 },
  { id: 'x6', nickname: 'Devon Brooks', handle: '@devon_ops', platform: 'x', refresh_state: 'idle', post_count: 1 },
  { id: 'x7', nickname: 'Nora Lin', handle: '@nora_notes', platform: 'x', refresh_state: 'idle', post_count: 4 },
  { id: 't1', nickname: 'Jeff | Studio Demo', handle: '@jeff_studio', platform: 'tiktok', refresh_state: 'idle', post_count: 3 },
  { id: 't2', nickname: 'Kai Tanaka', handle: '@kai_cuts', platform: 'tiktok', refresh_state: 'idle', post_count: 2 },
  { id: 't3', nickname: 'Lina Lopez', handle: '@lina_daily', platform: 'tiktok', refresh_state: 'idle', post_count: 1 },
  { id: 't4', nickname: 'Marcus Hall', handle: '@marcus_lab', platform: 'tiktok', refresh_state: 'idle', post_count: 2 },
  { id: 't5', nickname: 'Hana Kim', handle: '@hana_edits', platform: 'tiktok', refresh_state: 'idle', post_count: 1 },
  { id: 't6', nickname: 'Owen Reed', handle: '@owen_clips', platform: 'tiktok', refresh_state: 'idle', post_count: 2 },
  { id: 'r1', nickname: '新面孔工作室', handle: '5e4896d200000', platform: 'xiaohongshu', refresh_state: 'idle', post_count: 1 },
  { id: 'r2', nickname: '光影笔记', handle: '60a12bc900001', platform: 'xiaohongshu', refresh_state: 'idle', post_count: 1 },
]

function buildProbeHtml(widthPx) {
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8" />
<title>pending</title>
<style>
  ${THEME_TOKENS}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: -apple-system, "PingFang SC", sans-serif; padding: 12px; }
  button { font: inherit; color: inherit; background: transparent; border: 1px solid transparent; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
  .omx-stage-scroll { width: ${widthPx}px; height: 680px; overflow-y: auto; container-type: inline-size; container-name: inspiration-stage; }
  .omx-stage-sticky { position: sticky; top: 0; height: 44px; background: var(--dsw-alias-bg-base); z-index: 10; }
</style>
</head>
<body>
  <div class="omx-stage-scroll"><div class="omx-stage-sticky"></div><div id="stage-root"></div></div>
  <script>
    window.__probeErrors = []
    window.addEventListener('error', (event) => window.__probeErrors.push(String(event.message || event.error)))
  </script>
  <script src="./stage.js"></script>
  <script>
    (function () {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      const flush = () => wait(40)
      async function run() {
        for (let i = 0; i < 60 && !document.querySelector('.omnimux-rival-accounts-collapse-all'); i += 1) {
          await wait(30)
        }
        const storageKey = 'omnimux-inspiration:rival-collapsed-platforms'
        const readListOverflow = () => {
          const aside = document.querySelector('.omnimux-rival-accounts')
          return {
            colWidth: Math.round(aside.getBoundingClientRect().width),
            scrollWidth: aside.scrollWidth,
            clientWidth: aside.clientWidth,
            docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          }
        }
        const getRows = () => document.querySelectorAll('.omnimux-rival-filter-row').length
        const getCollapseAll = () => document.querySelector('.omnimux-rival-accounts-collapse-all')
        const getGroup = (platform) => document.querySelector('.omnimux-rival-account-group[data-platform="' + platform + '"]')
        const getToggle = (platform) => getGroup(platform)?.querySelector('.omnimux-rival-account-group-toggle')
        const getChevronTransform = (platform) => {
          const chevron = getGroup(platform).querySelector('.omnimux-rival-account-group-chevron')
          if (chevron && typeof chevron.getAnimations === 'function') {
            for (const anim of chevron.getAnimations()) anim.finish()
          }
          return getComputedStyle(chevron).transform
        }
        const getChevronCollapsedClass = (platform) => (
          getGroup(platform).querySelector('.omnimux-rival-account-group-chevron')?.classList.contains('is-collapsed') === true
        )

        const initialTitles = [...document.querySelectorAll('.omnimux-rival-account-group-title')].map((el) => el.textContent.trim())
        const initialCounts = [...document.querySelectorAll('.omnimux-rival-account-group-count')].map((el) => el.textContent.trim())
        const initialAllCount = document.querySelector('.omnimux-rival-accounts-all-count').textContent.trim()
        const initialRows = getRows()
        const initialHeight = document.querySelector('.omnimux-rival-accounts-list').scrollHeight
        const initialCollapseAllLabel = getCollapseAll().getAttribute('aria-label')
        const initialCollapseAllState = getCollapseAll().getAttribute('data-collapsed-all')
        const initialDarkOverflow = readListOverflow()
        const countRightDelta = Math.round(
          getGroup('x').querySelector('.omnimux-rival-account-group-count').getBoundingClientRect().right
          - document.querySelector('.omnimux-rival-accounts-all-count').getBoundingClientRect().right,
        )
        const xExpandedAttr = getToggle('x').getAttribute('aria-expanded')
        const xControlsBefore = getToggle('x').getAttribute('aria-controls')

        // Collapse X only
        getToggle('x').click()
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        await wait(240)
        const afterX = {
          rows: getRows(),
          xRows: getGroup('x').querySelectorAll('.omnimux-rival-filter-row').length,
          xExpanded: getToggle('x').getAttribute('aria-expanded'),
          xControls: getToggle('x').getAttribute('aria-controls'),
          xChevronCollapsedClass: getChevronCollapsedClass('x'),
          xChevronTransform: getChevronTransform('x'),
          listScrollHeight: document.querySelector('.omnimux-rival-accounts-list').scrollHeight,
          collapseAllLabel: getCollapseAll().getAttribute('aria-label'),
          stored: window.__memStore[storageKey] || null,
        }

        // Open menu inside TikTok, then collapse TikTok (which holds selected t1)
        const moreBtn = document.querySelector('[data-account-id="t2"] .omnimux-rival-filter-more')
        moreBtn.click()
        await flush()
        const menuOpenedBeforeCollapse = Boolean(document.querySelector('.omnimux-rival-menu'))
        getToggle('tiktok').click()
        await wait(240)
        const afterTikTok = {
          rows: getRows(),
          menuOpenedBeforeCollapse,
          menuOpenAfterCollapse: Boolean(document.querySelector('.omnimux-rival-menu')),
          hasSelected: getToggle('tiktok').classList.contains('has-selected'),
          boxShadow: getComputedStyle(getToggle('tiktok')).boxShadow,
        }

        // Collapse all
        getCollapseAll().click()
        await wait(240)
        const afterCollapseAll = {
          rows: getRows(),
          collapsedPlatforms: [...document.querySelectorAll('.omnimux-rival-account-group[data-collapsed="true"]')].map((el) => el.getAttribute('data-platform')),
          label: getCollapseAll().getAttribute('aria-label'),
          state: getCollapseAll().getAttribute('data-collapsed-all'),
          stored: window.__memStore[storageKey] || null,
        }

        // Expand all
        getCollapseAll().click()
        await wait(240)
        const afterExpandAll = {
          rows: getRows(),
          label: getCollapseAll().getAttribute('aria-label'),
          state: getCollapseAll().getAttribute('data-collapsed-all'),
          stored: window.__memStore[storageKey] ?? null,
          tiktokHasSelectedOnHeader: getToggle('tiktok').classList.contains('has-selected'),
          tiktokRowSelected: document.querySelector('[data-account-id="t1"]').classList.contains('is-selected'),
        }

        // Persistence across unmount & remount
        getToggle('x').click()
        await flush()
        getToggle('xiaohongshu').click()
        await flush()
        window.__remount()
        await flush()
        const afterRemount = {
          collapsedPlatforms: [...document.querySelectorAll('.omnimux-rival-account-group[data-collapsed="true"]')].map((el) => el.getAttribute('data-platform')),
          rows: getRows(),
        }

        // Hidden platform preservation: when filtering to TikTok only, expand-all must not clear X/xiaohongshu
        window.__setAccounts(window.__allAccounts.filter((a) => a.platform === 'tiktok'))
        await flush()
        getCollapseAll().click() // collapse tiktok (only visible group)
        await flush()
        getCollapseAll().click() // expand tiktok (must keep x & xiaohongshu collapsed)
        await flush()
        const storedAfterFilteredExpand = window.__memStore[storageKey] || null
        window.__setAccounts(window.__allAccounts)
        await flush()
        const afterRestoreAllAccounts = [...document.querySelectorAll('.omnimux-rival-account-group[data-collapsed="true"]')].map((el) => el.getAttribute('data-platform'))

        // Empty state: collapse-all button hides when no account groups are visible
        window.__setAccounts([])
        await flush()
        const collapseAllWhenEmpty = Boolean(getCollapseAll())
        window.__setAccounts(window.__allAccounts)
        await flush()

        // Light theme overflow check
        document.documentElement.setAttribute('data-theme', 'light')
        await flush()
        const lightOverflow = readListOverflow()
        const collapseAllRect = getCollapseAll().getBoundingClientRect()
        const toggleRect = getToggle('x').getBoundingClientRect()

        document.title = 'RESULT:' + JSON.stringify({
          initial: {
            titles: initialTitles,
            counts: initialCounts,
            allCount: initialAllCount,
            rows: initialRows,
            scrollHeight: initialHeight,
            collapseAllLabel: initialCollapseAllLabel,
            collapseAllState: initialCollapseAllState,
            darkOverflow: initialDarkOverflow,
            countRightDelta,
            xExpandedAttr,
            xControlsBefore,
          },
          afterX,
          afterTikTok,
          afterCollapseAll,
          afterExpandAll,
          afterRemount,
          storedAfterFilteredExpand,
          afterRestoreAllAccounts,
          collapseAllWhenEmpty,
          lightOverflow,
          geometry: {
            collapseAllWidth: Math.round(collapseAllRect.width),
            collapseAllHeight: Math.round(collapseAllRect.height),
            toggleHeight: Math.round(toggleRect.height),
          },
          errors: window.__probeErrors,
        })
      }
      run().catch((err) => {
        document.title = 'RESULT:' + JSON.stringify({ error: String(err && err.stack ? err.stack : err), errors: window.__probeErrors })
      })
    })()
  </script>
</body>
</html>`
}

async function runChromeProbe(viewportWidth) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-rival-collapse-'))
  try {
    const entry = join(dir, 'entry.jsx')
    writeFileSync(entry, `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { RivalAccountColumn } from ${JSON.stringify(join(here, 'RivalAccountColumn.jsx'))}
      import { injectRivalStyles } from ${JSON.stringify(join(here, 'rival-styles.js'))}
      import { zh } from ${JSON.stringify(join(here, 'locales.js'))}
      // file:// origins may restrict localStorage in headless Chromium; install an in-memory Storage backing so persistence is deterministic.
      const mem = Object.create(null)
      window.__memStore = mem
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
          getItem: (k) => (k in mem ? mem[k] : null),
          setItem: (k, v) => { mem[k] = String(v) },
          removeItem: (k) => { delete mem[k] },
        },
      })
      injectRivalStyles()
      const t = (key) => zh[key] ?? key
      const accounts = ${JSON.stringify(ACCOUNTS)}
      window.__allAccounts = accounts
      const host = document.getElementById('stage-root')
      let root = createRoot(host)
      const mount = (list = accounts) => {
        const allIds = list.map((a) => a.id)
        root.render(
          <div className="omnimux-rival-layout">
            <RivalAccountColumn
              t={t}
              accounts={list}
              selection={{ mode: 'subset', ids: ['t1'] }}
              allIds={allIds}
              onSelect={() => {}}
              onReset={() => {}}
              onRemove={async () => ({ ok: true })}
              onRetry={() => {}}
              quotaLeft={40}
              active={true}
            />
            <div className="omnimux-rival-content" />
          </div>
        )
      }
      window.__setAccounts = (list) => mount(list)
      window.__remount = () => {
        root.unmount()
        root = createRoot(host)
        mount(accounts)
      }
      mount(accounts)
    `)
    const outfile = join(dir, 'stage.js')
    await esbuild.build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: ['chrome120'],
      jsx: 'automatic',
      plugins: [dshPrimitivesForTest(), {
        name: 'ui-kit-shim',
        setup(build) {
          build.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: shimEntry }))
        },
      }],
      loader: { '.jsx': 'jsx', '.js': 'jsx', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty', '.eot': 'empty' },
      define: { 'process.env.NODE_ENV': '"production"' },
      absWorkingDir: repoRoot,
      nodePaths: [join(repoRoot, 'node_modules')],
      logLevel: 'warning',
    })
    const page = join(dir, 'index.html')
    writeFileSync(page, buildProbeHtml(viewportWidth))
    const out = spawnSync(CHROME_PATH, [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--use-mock-keychain', '--password-store=basic',
      `--window-size=${Math.max(480, viewportWidth + 60)},900`, '--virtual-time-budget=12000', '--dump-dom', `file://${page}`,
    ], { encoding: 'utf8', timeout: 120_000 })
    const stdout = out.stdout ?? ''
    const match = /<title>RESULT:(.*?)<\/title>/s.exec(stdout)
    assert.ok(match, `probe did not return result (status=${out.status}, error=${out.error || 'none'}): stdout=${stdout.slice(0, 400)} stderr=${String(out.stderr || '').slice(0, 400)}`)
    const result = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'))
    assert.equal(result.error, undefined, `probe threw error: ${result.error}`)
    return result
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (HAS_CHROME) {
  const desktop = await runChromeProbe(900)
  const narrow = await runChromeProbe(366)

  test('monitored accounts column supports single-platform collapse, collapse-all/expand-all, selected indicator, and persistence (#1779)', () => {
    assert.deepEqual(desktop.errors, [])
    assert.deepEqual(desktop.initial.titles, ['X', 'TikTok', '小红书'])
    assert.deepEqual(desktop.initial.counts, ['7', '6', '2'])
    assert.equal(desktop.initial.allCount, '15')
    assert.equal(desktop.initial.rows, 15)
    assert.equal(desktop.initial.collapseAllLabel, '全部折叠')
    assert.equal(desktop.initial.collapseAllState, 'false')
    assert.equal(desktop.initial.countRightDelta, 0)
    assert.equal(desktop.initial.xExpandedAttr, 'true')
    assert.equal(desktop.initial.xControlsBefore, 'omnimux-rival-group-items-x')

    assert.equal(desktop.afterX.rows, 8)
    assert.equal(desktop.afterX.xRows, 0)
    assert.equal(desktop.afterX.xExpanded, 'false')
    assert.equal(desktop.afterX.xControls, null)
    assert.equal(desktop.afterX.xChevronCollapsedClass, true)
    assert.equal(desktop.afterX.xChevronTransform, 'matrix(0, -1, 1, 0, 0, 0)')
    assert.ok(desktop.afterX.listScrollHeight < desktop.initial.scrollHeight, 'collapsing X must reduce list scrollHeight')
    assert.equal(desktop.afterX.collapseAllLabel, '全部折叠')
    assert.equal(desktop.afterX.stored, JSON.stringify(['x']))

    assert.equal(desktop.afterTikTok.rows, 2)
    assert.equal(desktop.afterTikTok.menuOpenedBeforeCollapse, true)
    assert.equal(desktop.afterTikTok.menuOpenAfterCollapse, false)
    assert.equal(desktop.afterTikTok.hasSelected, true)
    assert.equal(desktop.afterTikTok.boxShadow, 'rgb(176, 178, 255) 2px 0px 0px 0px inset')

    assert.equal(desktop.afterCollapseAll.rows, 0)
    assert.deepEqual(desktop.afterCollapseAll.collapsedPlatforms, ['x', 'tiktok', 'xiaohongshu'])
    assert.equal(desktop.afterCollapseAll.label, '全部展开')
    assert.equal(desktop.afterCollapseAll.state, 'true')
    assert.equal(desktop.afterCollapseAll.stored, JSON.stringify(['x', 'tiktok', 'xiaohongshu']))

    assert.equal(desktop.afterExpandAll.rows, 15)
    assert.equal(desktop.afterExpandAll.label, '全部折叠')
    assert.equal(desktop.afterExpandAll.state, 'false')
    assert.equal(desktop.afterExpandAll.stored, null)
    assert.equal(desktop.afterExpandAll.tiktokHasSelectedOnHeader, false)
    assert.equal(desktop.afterExpandAll.tiktokRowSelected, true)

    assert.deepEqual(desktop.afterRemount.collapsedPlatforms, ['x', 'xiaohongshu'])
    assert.equal(desktop.afterRemount.rows, 6)
    assert.equal(desktop.storedAfterFilteredExpand, JSON.stringify(['x', 'xiaohongshu']))
    assert.deepEqual(desktop.afterRestoreAllAccounts, ['x', 'xiaohongshu'])
    assert.equal(desktop.collapseAllWhenEmpty, false)

    assert.equal(desktop.initial.darkOverflow.colWidth, 248)
    assert.equal(desktop.initial.darkOverflow.scrollWidth, desktop.initial.darkOverflow.clientWidth)
    assert.equal(desktop.lightOverflow.scrollWidth, desktop.lightOverflow.clientWidth)
    assert.equal(desktop.geometry.collapseAllWidth, 24)
    assert.equal(desktop.geometry.collapseAllHeight, 24)
    assert.equal(desktop.geometry.toggleHeight, 26)
  })

  test('monitored accounts collapse controls do not overflow in narrow viewport (#1779)', () => {
    assert.deepEqual(narrow.errors, [])
    assert.equal(narrow.initial.darkOverflow.docOverflow, false)
    assert.equal(narrow.initial.darkOverflow.scrollWidth, narrow.initial.darkOverflow.clientWidth)
    assert.equal(narrow.lightOverflow.docOverflow, false)
    assert.equal(narrow.lightOverflow.scrollWidth, narrow.lightOverflow.clientWidth)
    assert.equal(narrow.afterCollapseAll.rows, 0)
    assert.equal(narrow.afterExpandAll.rows, 15)
  })
}
