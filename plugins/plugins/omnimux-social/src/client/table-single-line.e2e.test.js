import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { STYLES } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRequire = createRequire(join(here, '..', '..', 'package.json'))

const HOST_THEME_CSS = `
:where(table, thead, tbody, tr, th, td, .omnimux-social-content, .omnimux-social-analytics-table-scroll) { box-sizing: content-box; }
:root {
  --dsw-radius-xs: 4px;
  --dsw-radius-sm: 6px;
  --dsw-radius-md: 8px;
  --dsw-radius-lg: 10px;
  --dsw-focus-ring-width: 2px;
  --omnimux-motion-dur-press: 90ms;
  --omnimux-motion-dur-fast: 140ms;
  --omnimux-motion-ease-out: cubic-bezier(0.16, 1, 0.3, 1);
}
body {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-alias-bg-layer-2: rgb(247, 248, 250);
  --dsw-alias-card-fill: rgb(255, 255, 255);
  --dsw-alias-card-fill-hover: rgb(249, 250, 251);
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.14);
  --dsw-alias-border-l4: rgba(0, 0, 0, 0.18);
  --dsw-alias-brand-primary: rgb(77, 107, 254);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.05);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.09);
  --dsw-alias-label-primary: rgb(15, 17, 21);
  --dsw-alias-label-primary-foreground: rgb(255, 255, 255);
  --dsw-alias-label-secondary: rgb(97, 102, 107);
  --dsw-alias-label-tertiary: rgb(129, 133, 140);
  --dsw-alias-state-success-primary: rgb(22, 163, 74);
  --dsw-alias-state-success-tertiary: rgba(22, 163, 74, 0.12);
  --dsw-alias-state-warn-primary: rgb(217, 119, 6);
  --dsw-alias-state-warn-tertiary: rgba(217, 119, 6, 0.12);
  --dsw-alias-state-error-primary: rgb(220, 38, 38);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: rgb(17, 18, 21);
  --dsw-alias-bg-layer-1: rgb(24, 25, 29);
  --dsw-alias-bg-layer-2: rgb(32, 34, 39);
  --dsw-alias-card-fill: rgb(24, 25, 29);
  --dsw-alias-card-fill-hover: rgb(31, 33, 38);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.07);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.18);
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.24);
  --dsw-alias-brand-primary: rgb(119, 145, 255);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.06);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.12);
  --dsw-alias-label-primary: rgb(243, 244, 246);
  --dsw-alias-label-primary-foreground: rgb(15, 17, 21);
  --dsw-alias-label-secondary: rgb(180, 184, 192);
  --dsw-alias-label-tertiary: rgb(138, 143, 152);
  --dsw-alias-state-success-primary: rgb(52, 211, 153);
  --dsw-alias-state-success-tertiary: rgba(52, 211, 153, 0.14);
  --dsw-alias-state-warn-primary: rgb(251, 191, 36);
  --dsw-alias-state-warn-tertiary: rgba(251, 191, 36, 0.14);
  --dsw-alias-state-error-primary: rgb(248, 113, 113);
}
`

const FIXTURE_DATA = {
  longEnTitle:
    'Say goodbye to endless queues and low-quality outputs in AI video generation! 🚀 Meet the Seedance 2.0/2.5 API.Generate ultra-realistic, 4K HD videos in seconds—no watermarks, no waiting. Plus, we handle the heavy lifting from queue scheduling to CDN delivery',
  longCjkTitle:
    '超长中文作品标题测试在不包含空格的情况下依然需要严格保持单行并在超出列宽后展示省略号同时悬停保留完整原文内容用于验证多字节字符截断行为',
  longAsciiTitle:
    'ContinuousTokenWithoutSpaces_AlphaBetaGammaDeltaEpsilonZetaEtaThetaIotaKappaLambdaMuNuXiOmicronPiRhoSigmaTauUpsilonPhiChiPsiOmega_1234567890',
  shortTitle: 'Short title',
  longPostHandle: '@very_long_creator_account_handle_for_truncation_check',
  accDisplayName: 'Ultra Long Creator Display Name For Multi Platform Social Matrix Management',
  accHandle: '@extremely_long_social_account_handle_for_matrix_table',
  accGroup: 'north-america-brand-campaign-group-01',
  accProfile: 'profile_us_west_residential_isolated_browser_009',
  accProxy: 'us-west-residential-sticky-gateway.proxy.example:10800',
}

async function buildBrowserBundle() {
  const esbuild = pluginRequire('esbuild')
  const entry = `
    import React, { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { AnalyticsTablesSection } from ${JSON.stringify(join(here, 'analytics', 'AnalyticsTablesSection.jsx'))}
    import { AccountTable } from ${JSON.stringify(join(here, 'AccountTable.jsx'))}
    import { zh } from ${JSON.stringify(join(here, 'locales.js'))}

    const DATA = ${JSON.stringify(FIXTURE_DATA)}
    const DASHBOARD = {
      platformBreakdown: [
        {
          platform: 'wechat-channels',
          label: 'WeChat Channels',
          accountsCount: 2,
          followersCount: 14200,
          postsCount: 18,
          views: 128400,
          likes: 1200,
          comments: 88,
          shares: 34,
          collects: 50,
          er: 0.0908,
        },
        {
          platform: 'tiktok',
          label: 'TikTok',
          accountsCount: 1,
          followersCount: 3200,
          postsCount: 3,
          views: 431,
          likes: 40,
          comments: 5,
          shares: 6900,
          collects: 7,
          er: 16.13,
        },
      ],
      topPosts: [
        {
          id: 'p_en_long',
          itemId: 'p_en_long',
          accountId: 'acc_1',
          url: 'https://www.tiktok.com/@ixmeizcydl4/video/1',
          title: DATA.longEnTitle,
          platform: 'tiktok',
          platformLabel: 'TikTok',
          handle: '@ixmeizcydl4',
          views: 12400,
          likes: 30,
          comments: 4,
          shares: 6900,
          collects: 7,
          er: 21.0333,
          publishedAt: '2026-12-06T15:31:00',
          publishedAtMs: Date.UTC(2026, 11, 6, 15, 31),
        },
        {
          id: 'p_cjk_long',
          itemId: 'p_cjk_long',
          accountId: 'acc_2',
          title: DATA.longCjkTitle,
          platform: 'wechat-channels',
          platformLabel: 'WeChat Channels',
          handle: DATA.longPostHandle,
          views: 330,
          likes: 840,
          comments: 66,
          shares: 128,
          collects: 92,
          er: 0.0908,
          publishedAt: '2026-12-05T11:20:00',
          publishedAtMs: Date.UTC(2026, 11, 5, 11, 20),
        },
        {
          id: 'p_ascii_nospace',
          itemId: 'p_ascii_nospace',
          accountId: 'acc_3',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          title: DATA.longAsciiTitle,
          platform: 'youtube',
          platformLabel: 'YouTube',
          handle: '@short',
          views: 100,
          likes: 10,
          comments: 1,
          shares: 0,
          collects: 0,
          er: 0.11,
          publishedAt: '2026-12-04T09:05:00',
          publishedAtMs: Date.UTC(2026, 11, 4, 9, 5),
        },
        {
          id: 'p_short',
          itemId: 'p_short',
          accountId: 'acc_4',
          title: DATA.shortTitle,
          platform: 'tiktok',
          platformLabel: 'TikTok',
          handle: '@u1',
          views: 1,
          likes: 0,
          comments: 0,
          shares: 0,
          collects: 0,
          er: 0,
          publishedAt: '2026-12-03T14:11:00',
          publishedAtMs: Date.UTC(2026, 11, 3, 14, 11),
        },
      ],
    }

    const ACCOUNTS = [
      {
        id: 'acc_long',
        platform: 'wechat-channels',
        handle: DATA.accHandle,
        displayName: DATA.accDisplayName,
        group: DATA.accGroup,
        profileId: 'p_long',
        profileName: DATA.accProfile,
        proxyId: 'px_1',
        proxyLabel: DATA.accProxy,
        proxyLastOk: true,
        proxyLatencyMs: 42,
        loginState: 'logged_in',
        consistency: { level: 'pass', score: 100 },
        agent_usable: true,
      },
      {
        id: 'acc_short',
        platform: 'tiktok',
        handle: '@u1',
        displayName: '@u1',
        group: 'default',
        profileId: 'p1',
        profileName: 'Win-1',
        proxyId: null,
        proxyLabel: null,
        loginState: 'logged_in',
        consistency: { level: 'pass', score: 100 },
        agent_usable: false,
      },
    ]

    function App() {
      const [platformSort, setPlatformSort] = useState({ key: 'views', dir: 'desc' })
      const [postSort, setPostSort] = useState({ key: 'views', dir: 'desc' })
      const t = (k) => zh[k] ?? k
      return React.createElement(
        React.Fragment,
        null,
        React.createElement(AnalyticsTablesSection, {
          dashboard: DASHBOARD,
          platformSort,
          setPlatformSort,
          postSort,
          setPostSort,
          exportFilename: 'test.csv',
          t,
        }),
        React.createElement(
          'div',
          { className: 'omnimux-social-card' },
          React.createElement(AccountTable, {
            accounts: ACCOUNTS,
            t,
            selectedIds: new Set(),
            onSelect: () => {},
            onToggleSelect: () => {},
            onToggleSelectAll: () => {},
            onToggleAgent: () => {},
            onLaunchBrowser: () => {},
          }),
        ),
      )
    }

    createRoot(document.getElementById('probe-root')).render(React.createElement(App))
  `
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: here, loader: 'jsx' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-host-primitives',
        setup(build) {
          build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
            path: 'stub-primitives',
            namespace: 'stub-primitives',
          }))
          build.onLoad({ filter: /./, namespace: 'stub-primitives' }, () => ({
            contents: `
              import React from 'react'
              const h = React.createElement
              export const Tooltip = ({ children }) => children
              export const Input = (props) => h('input', props)
              export const Modal = () => null
              export const Menu = () => null
            `,
            loader: 'jsx',
            resolveDir: here,
          }))
        },
      },
    ],
  })
  return built.outputFiles[0].text
}

test('omnimux-social 表格单行字段真机渲染：超长中英文标题、长账号、多词平台与代理标签在亮/暗双主题及桌面/窄屏下严格单行省略', async () => {
  const bundleCode = await buildBrowserBundle()

  const result = runStyleDomProbe({
    name: 'social-table-single-line',
    styles: `${HOST_THEME_CSS}\n${STYLES}`,
    viewportHeight: 1100,
    waitForCompletion: true,
    html: `<div id="probe-host" style="width:1280px;padding:16px;"><div class="omnimux-social-stage" data-visible="true"><div class="omnimux-social-content" id="probe-root"></div></div></div><script>${bundleCode.replace(/<\/script/gi, '<\\/script')}</script>`,
    measure: () => {
      const finish = (payload) => {
        document.title = 'RESULT:' + JSON.stringify(payload)
      }
      const snapshotLayout = () => {
        const tables = [...document.querySelectorAll('table')]
        const platformTable = tables[0]
        const postsTable = tables[1]
        const accountTable = tables[2]

        const platformRow0 = platformTable.querySelector('tbody tr')
        const platformSpan = platformRow0.cells[0].firstElementChild
        const platformStyle = getComputedStyle(platformSpan)
        const platformCell = {
          height: Math.round(platformSpan.getBoundingClientRect().height),
          flexWrap: platformStyle.flexWrap,
          whiteSpace: platformStyle.whiteSpace,
        }

        const postRows = [...postsTable.querySelectorAll('tbody tr')].map((tr) => {
          const titleCell = tr.cells[0]
          const titleNode = titleCell.querySelector('a, span') || titleCell
          const titleStyle = getComputedStyle(titleNode)
          const titleRect = titleNode.getBoundingClientRect()
          const titleCellRect = titleCell.getBoundingClientRect()
          const platCell = tr.cells[1]
          const platCellRect = platCell.getBoundingClientRect()
          const platStyle = getComputedStyle(platCell)
          const handleCell = tr.cells[2]
          const handleNode = handleCell.querySelector('span') || handleCell
          const handleRect = handleNode.getBoundingClientRect()
          const handleCellRect = handleCell.getBoundingClientRect()
          const handleStyle = getComputedStyle(handleNode)
          const timeCell = tr.cells[9]
          const timeStyle = getComputedStyle(timeCell)
          return {
            rowH: Math.round(tr.getBoundingClientRect().height),
            titleText: titleCell.textContent,
            titleAttr: titleNode.getAttribute('title'),
            titleW: Math.round(titleRect.width),
            titleH: Math.round(titleRect.height),
            titleRight: Math.round(titleRect.right),
            titleCellRight: Math.round(titleCellRect.right),
            nextCellLeft: Math.round(platCellRect.left),
            titleScrollW: titleNode.scrollWidth,
            titleClientW: titleNode.clientWidth,
            titleWhiteSpace: titleStyle.whiteSpace,
            titleOverflowX: titleStyle.overflowX,
            titleTextOverflow: titleStyle.textOverflow,
            platText: platCell.textContent,
            platH: Math.round(platCellRect.height),
            platWhiteSpace: platStyle.whiteSpace,
            handleAttr: handleNode.getAttribute('title'),
            handleH: Math.round(handleRect.height),
            handleRight: Math.round(handleRect.right),
            handleCellRight: Math.round(handleCellRect.right),
            handleScrollW: handleNode.scrollWidth,
            handleClientW: handleNode.clientWidth,
            handleWhiteSpace: handleStyle.whiteSpace,
            handleTextOverflow: handleStyle.textOverflow,
            timeH: Math.round(timeCell.getBoundingClientRect().height),
            timeWhiteSpace: timeStyle.whiteSpace,
          }
        })

        const accRows = [...accountTable.querySelectorAll('tbody tr')].map((tr) => {
          const nameButton = tr.cells[0].querySelector('button')
          const buttonSpans = nameButton
            ? [...nameButton.querySelectorAll('span')].filter(
              (el) => el.getAttribute('aria-hidden') !== 'true' && getComputedStyle(el).display !== 'contents',
            )
            : []
          const primarySpan = buttonSpans[0] || tr.cells[0]
          const handleSpan = buttonSpans[1] || null
          const groupNode = tr.cells[1].firstElementChild || tr.cells[1]
          const profileNode = tr.cells[2].firstElementChild || tr.cells[2]
          const proxyWrap = tr.cells[3].firstElementChild || tr.cells[3]
          const proxyTextNode = proxyWrap.querySelector('span') || proxyWrap
          const consNode = tr.cells[5].firstElementChild || tr.cells[5]
          const agentNode = tr.cells[6].firstElementChild || tr.cells[6]
          const actionButtons = [...tr.cells[7].querySelectorAll('button')]

          const readTrunc = (el) => {
            if (!el) return null
            const st = getComputedStyle(el)
            const rc = el.getBoundingClientRect()
            return {
              h: Math.round(rc.height),
              w: Math.round(rc.width),
              scrollW: el.scrollWidth,
              clientW: el.clientWidth,
              whiteSpace: st.whiteSpace,
              textOverflow: st.textOverflow,
              title: el.getAttribute('title'),
            }
          }

          return {
            rowH: Math.round(tr.getBoundingClientRect().height),
            primary: readTrunc(primarySpan),
            handle: readTrunc(handleSpan),
            group: readTrunc(groupNode),
            profile: readTrunc(profileNode),
            proxy: readTrunc(proxyTextNode),
            consWhiteSpace: getComputedStyle(consNode).whiteSpace,
            consH: Math.round(consNode.getBoundingClientRect().height),
            agentWhiteSpace: getComputedStyle(agentNode).whiteSpace,
            agentH: Math.round(agentNode.getBoundingClientRect().height),
            actionTopDelta: actionButtons.length >= 2
              ? Math.abs(actionButtons[0].getBoundingClientRect().top - actionButtons[1].getBoundingClientRect().top)
              : 0,
          }
        })

        return { platformCell, postRows, accRows }
      }

      setTimeout(() => {
        try {
          const lightDesktop = snapshotLayout()

          document.body.setAttribute('data-ds-dark-theme', '')
          const darkDesktop = snapshotLayout()

          const host = document.getElementById('probe-host')
          host.style.width = '900px'
          setTimeout(() => {
            try {
              const darkMid = snapshotLayout()
              host.style.width = '720px'
              setTimeout(() => {
                try {
                  const darkNarrow = snapshotLayout()
                  finish({ done: true, lightDesktop, darkDesktop, darkMid, darkNarrow })
                } catch (err) {
                  finish({ done: false, error: String(err) })
                }
              }, 40)
            } catch (err) {
              finish({ done: false, error: String(err) })
            }
          }, 40)
        } catch (err) {
          finish({ done: false, error: String(err) })
        }
      }, 60)
      return { done: false }
    },
  })

  assert.equal(result.done, true, result.error || 'probe did not finish')

  const expectedTitles = [
    FIXTURE_DATA.longEnTitle,
    FIXTURE_DATA.longCjkTitle,
    FIXTURE_DATA.longAsciiTitle,
    FIXTURE_DATA.shortTitle,
  ]

  for (const [modeName, snap, maxTitleWidth, maxMdWidth, maxSmWidth] of [
    ['lightDesktop', result.lightDesktop, 282, 182, 142],
    ['darkDesktop', result.darkDesktop, 282, 182, 142],
    ['darkMid', result.darkMid, 282, 182, 142],
    ['darkNarrow', result.darkNarrow, 202, 142, 112],
  ]) {
    const shortPost = snap.postRows[3]
    for (let i = 0; i < snap.postRows.length; i += 1) {
      const row = snap.postRows[i]
      assert.ok(
        Math.abs(row.rowH - shortPost.rowH) <= 1,
        `${modeName}: post row ${i} height ${row.rowH}px drifted from single-line baseline ${shortPost.rowH}px`,
      )
      assert.equal(row.titleText, expectedTitles[i], `${modeName}: post row ${i} DOM text must remain full`)
      assert.equal(row.titleAttr, expectedTitles[i], `${modeName}: post row ${i} title tooltip must match full text`)
      assert.equal(row.titleWhiteSpace, 'nowrap', `${modeName}: post row ${i} title must be nowrap`)
      assert.equal(row.titleOverflowX, 'hidden', `${modeName}: post row ${i} title must clip overflow`)
      assert.equal(row.titleTextOverflow, 'ellipsis', `${modeName}: post row ${i} title must use ellipsis`)
      assert.ok(row.titleH <= 24, `${modeName}: post row ${i} title element height ${row.titleH}px`)
      assert.ok(row.titleW <= maxTitleWidth, `${modeName}: post row ${i} title width ${row.titleW}px exceeds ${maxTitleWidth}px`)
      assert.ok(
        row.titleRight <= row.titleCellRight - 7 && row.titleRight <= row.nextCellLeft,
        `${modeName}: post row ${i} title overflows cell boundary (titleRight=${row.titleRight}, cellRight=${row.titleCellRight}, nextCellLeft=${row.nextCellLeft})`,
      )
      if (i < 3) {
        assert.ok(
          row.titleScrollW > row.titleClientW,
          `${modeName}: long post row ${i} should overflow horizontally (scroll=${row.titleScrollW}, client=${row.titleClientW})`,
        )
      }
      assert.equal(row.platWhiteSpace, 'nowrap', `${modeName}: post row ${i} platform must be nowrap`)
      assert.ok(row.platH <= shortPost.rowH + 1, `${modeName}: post row ${i} platform height ${row.platH}px`)
      assert.equal(row.timeWhiteSpace, 'nowrap', `${modeName}: post row ${i} timestamp must be nowrap`)
      assert.ok(row.timeH <= shortPost.rowH + 1, `${modeName}: post row ${i} timestamp height ${row.timeH}px`)
    }

    assert.equal(snap.platformCell.flexWrap, 'nowrap', `${modeName}: platform row must not wrap`)
    assert.equal(snap.platformCell.whiteSpace, 'nowrap', `${modeName}: platform text must stay nowrap`)
    assert.ok(snap.platformCell.height <= 24, `${modeName}: platform row height ${snap.platformCell.height}px`)

    const cjkRow = snap.postRows[1]
    assert.equal(cjkRow.handleAttr, FIXTURE_DATA.longPostHandle, `${modeName}: long handle title attribute mismatch`)
    assert.equal(cjkRow.handleWhiteSpace, 'nowrap', `${modeName}: long handle must be nowrap`)
    assert.equal(cjkRow.handleTextOverflow, 'ellipsis', `${modeName}: long handle must use ellipsis`)
    assert.ok(cjkRow.handleH <= 24, `${modeName}: long handle height ${cjkRow.handleH}px`)
    assert.ok(
      cjkRow.handleRight <= cjkRow.handleCellRight - 7,
      `${modeName}: long handle overflows cell padding (right=${cjkRow.handleRight}, cellRight=${cjkRow.handleCellRight})`,
    )
    assert.ok(
      cjkRow.handleScrollW > cjkRow.handleClientW,
      `${modeName}: long handle must truncate (scroll=${cjkRow.handleScrollW}, client=${cjkRow.handleClientW})`,
    )

    const longAcc = snap.accRows[0]
    const shortAcc = snap.accRows[1]
    assert.ok(longAcc.rowH <= 52, `${modeName}: AccountTable long row height ${longAcc.rowH}px exceeds single-line cap`)
    assert.ok(
      Math.abs(longAcc.rowH - shortAcc.rowH) <= 2,
      `${modeName}: AccountTable long row height ${longAcc.rowH}px drifted from baseline ${shortAcc.rowH}px`,
    )
    for (const [fieldName, expectedVal, maxFieldWidth] of [
      ['primary', FIXTURE_DATA.accDisplayName, maxMdWidth],
      ['handle', FIXTURE_DATA.accHandle, maxSmWidth],
      ['group', FIXTURE_DATA.accGroup, maxSmWidth],
      ['profile', FIXTURE_DATA.accProfile, maxMdWidth],
      ['proxy', FIXTURE_DATA.accProxy, maxMdWidth],
    ]) {
      const box = longAcc[fieldName]
      assert.ok(box, `${modeName}: AccountTable ${fieldName} box must exist`)
      assert.equal(box.whiteSpace, 'nowrap', `${modeName}: AccountTable ${fieldName} must be nowrap`)
      assert.equal(box.textOverflow, 'ellipsis', `${modeName}: AccountTable ${fieldName} must use ellipsis`)
      assert.equal(box.title, expectedVal, `${modeName}: AccountTable ${fieldName} title mismatch`)
      assert.ok(box.h <= 24, `${modeName}: AccountTable ${fieldName} height ${box.h}px`)
      assert.ok(box.w <= maxFieldWidth, `${modeName}: AccountTable ${fieldName} width ${box.w}px exceeds ${maxFieldWidth}px`)
      assert.ok(
        box.scrollW > box.clientW,
        `${modeName}: AccountTable ${fieldName} must truncate (scroll=${box.scrollW}, client=${box.clientW})`,
      )
    }
    assert.equal(longAcc.consWhiteSpace, 'nowrap', `${modeName}: AccountTable consistency must be nowrap`)
    assert.ok(longAcc.consH <= 24, `${modeName}: AccountTable consistency height ${longAcc.consH}px`)
    assert.equal(longAcc.agentWhiteSpace, 'nowrap', `${modeName}: AccountTable agent switch label must be nowrap`)
    assert.ok(longAcc.agentH <= 24, `${modeName}: AccountTable agent label height ${longAcc.agentH}px`)
    assert.ok(longAcc.actionTopDelta <= 1, `${modeName}: AccountTable action buttons wrapped (delta=${longAcc.actionTopDelta})`)
  }
})
