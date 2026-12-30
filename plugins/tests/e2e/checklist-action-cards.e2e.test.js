import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../scripts/test-fixtures/style-dom-probe.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const UI_KIT_LIB = resolve(HERE, '../../packages/dsh-ui-kit/lib')

const HOST_DSW_TOKENS_CSS = `
:root {
  --dsw-alias-bg-base: #f7f8fa;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #f4f5f7;
  --dsw-alias-bg-layer-3: #ebedf0;
  --dsw-alias-label-primary: #14171f;
  --dsw-alias-label-secondary: #525866;
  --dsw-alias-label-tertiary: #737a87;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-border-l1: rgba(20, 23, 31, 0.06);
  --dsw-alias-border-l2: rgba(20, 23, 31, 0.12);
  --dsw-alias-border-l3: rgba(20, 23, 31, 0.22);
  --dsw-alias-brand-primary: #2563eb;
  --dsw-alias-interactive-bg-hover: rgba(20, 23, 31, 0.04);
  --dsw-alias-interactive-bg-active: rgba(37, 99, 235, 0.07);
  --dsw-alias-interactive-bg-hover-danger: rgba(220, 38, 38, 0.09);
  --dsw-alias-state-success-primary: #15803d;
  --dsw-alias-state-success-tertiary: rgba(21, 128, 61, 0.09);
  --dsw-alias-state-warn-label: #b45309;
  --dsw-alias-state-warn-primary: #d97706;
  --dsw-alias-state-warn-tertiary: rgba(217, 119, 6, 0.1);
  --dsw-alias-state-error-primary: #dc2626;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #121316;
  --dsw-alias-bg-layer-1: #1c1d21;
  --dsw-alias-bg-layer-2: #24262b;
  --dsw-alias-bg-layer-3: #2d3036;
  --dsw-alias-label-primary: #f5f6f8;
  --dsw-alias-label-secondary: #c5c9d2;
  --dsw-alias-label-tertiary: #969ca8;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.07);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.13);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.24);
  --dsw-alias-brand-primary: #4b84ff;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.05);
  --dsw-alias-interactive-bg-active: rgba(75, 132, 255, 0.14);
  --dsw-alias-interactive-bg-hover-danger: rgba(248, 113, 113, 0.12);
  --dsw-alias-state-success-primary: #4ade80;
  --dsw-alias-state-success-tertiary: rgba(74, 222, 128, 0.12);
  --dsw-alias-state-warn-label: #fbbf24;
  --dsw-alias-state-warn-primary: #f59e0b;
  --dsw-alias-state-warn-tertiary: rgba(251, 191, 36, 0.12);
  --dsw-alias-state-error-primary: #f87171;
}
body {
  margin: 0;
  padding: 16px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
}
.probe-card {
  max-width: 720px;
  margin-bottom: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
}
`

const primitivesStubPlugin = {
  name: 'dsh-primitives-stub',
  setup(build) {
    build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives-stub', namespace: 'stub' }))
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `
        export const Tooltip = ({ children }) => children
        export const Modal = ({ open, children }) => (open ? children : null)
        export const IconLoadingOutline16 = () => null
        export const IconLoadingOutlineRegular = () => null
      `,
      loader: 'js',
    }))
    build.onResolve({ filter: /^dsh-ui-kit\/action-card$/ }, () => ({ path: resolve(UI_KIT_LIB, 'action-card.js') }))
    build.onResolve({ filter: /^dsh-ui-kit\/controls$/ }, () => ({ path: resolve(UI_KIT_LIB, 'controls.js') }))
    build.onResolve({ filter: /^dsh-ui-kit\/social-platforms$/ }, () => ({ path: resolve(HERE, '../../packages/dsh-ui-kit/src/social-platforms.js') }))
  },
}

const RUNTIME_BUNDLE = (await esbuild.build({
  absWorkingDir: HERE,
  stdin: {
    contents: `
      import React, { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import { ProductImportActionCard } from '../../plugins/omnimux-assets/src/client/ProductImportActionCard.jsx'
      import { RecipeBatchActionCard } from '../../plugins/omnimux-clip/src/client/recipes/RecipeBatchActionCard.jsx'
      import { SocialConnectActionCard } from '../../plugins/omnimux/src/client/action-cards/SocialConnectActionCard.jsx'
      import { zh as productZh } from '../../plugins/omnimux-products/src/client/locales.js'
      import { zh as hubZh } from '../../plugins/omnimux/src/client/locales.js'

      const clipZh = {
        'actionCard.batch.aspect': '画幅 {aspect}',
        'actionCard.batch.duration': '时长 {sec} 秒',
        'actionCard.batch.segments': '{n} 个分段',
        'actionCard.batch.credits': '预计 {n} 积分',
        'actionCard.batch.prefixLabel': '工程名称前缀（选填）',
        'actionCard.batch.prefixPlaceholder': '例如：夏季防晒套拍',
        'actionCard.batch.selectCount': '已选 {selected} / {total} 个商品',
        'actionCard.batch.selectAll': '全选',
        'actionCard.batch.clearAll': '取消全选',
        'actionCard.batch.mediaCount': '素材 {n} 份',
        'actionCard.batch.noMedia': '暂无素材',
        'actionCard.batch.warningTag': '提示',
        'actionCard.batch.itemHint': '将自动复制商品主图并生成转场与字幕轨',
        'actionCard.batch.dismiss': '暂不处理',
        'actionCard.batch.refresh': '刷新进度',
        'actionCard.batch.start': '开始套拍（{n}）',
        'actionCard.batch.dismissed': '已忽略本次套拍提议，未创建剪辑工程。',
        'actionCard.batch.running': '正在生成剪辑工程（{done} / {total} 完成）。',
        'actionCard.batch.done': '已完成 {done} 个套拍剪辑工程，可前往视频剪辑页继续精修。',
        'actionCard.batch.partial': '部分工程生成完成（成功 {done} 个，失败 {failed} 个）。',
        'actionCard.batch.canceled': '本次套拍已取消，可重新勾选后再试。',
        'actionCard.batch.failed': '套拍启动失败，请检查配方和商品后重试。',
        'actionCard.batch.itemDone': '已生成',
        'actionCard.batch.itemRunning': '生成中',
        'actionCard.batch.itemQueued': '排队中',
        'actionCard.batch.itemCanceled': '已取消',
        'actionCard.batch.itemFailed': '失败',
        'actionCard.batch.errorTransport': '连接已中断，未能确认套拍状态，请刷新查看。',
        'actionCard.batch.errorRefused': '当前无法执行套拍（{reason}）。',
      }

      const makeT = (dict) => (key) => dict[key] || key

      function DemoHarness({ record }) {
        const [pDecision, setPDecision] = useState(undefined)
        const [rDecision, setRDecision] = useState(undefined)
        const [sDecision, setSDecision] = useState(undefined)

        return React.createElement('div', { id: 'cards-root' },
          React.createElement('section', { className: 'probe-card', id: 'card-product' },
            React.createElement(ProductImportActionCard, {
              proposal: {
                cardId: 'p1',
                title: '候选商品批量入库',
                brief: '勾选待入库商品',
                details: {
                  onConflict: 'skip',
                  items: [
                    { id: 'c1', name: '冰感防晒霜', kind: 'physical', selling_points: '清爽不粘腻', media: ['a.png'], thumbnailUrl: '/omnimux/products/draft-media/med_draft_1' },
                    { id: 'c2', name: '便携补光灯', kind: 'physical', selling_points: '折叠便携', existingProductId: 'prd_old' },
                  ],
                },
              },
              decision: pDecision,
              summary: React.createElement('strong', null, '候选商品批量入库'),
              fallback: React.createElement('div', { className: 'fallback' }, 'fallback-product'),
              act: async (verb, payload) => {
                record.product.push({ verb, payload })
                const next = {
                  cardId: 'p1',
                  action: 'omnimux_product_import_plan',
                  phase: 'imported',
                  data: {
                    importedCount: 1,
                    updatedCount: 0,
                    skippedCount: 0,
                    failedCount: 0,
                    results: [{ id: 'c1', name: payload?.nameOverrides?.c1 || '冰感防晒霜', status: 'created' }],
                  },
                }
                setPDecision(next)
                return { status: 'settled', decision: next }
              },
              t: makeT(productZh),
            }),
          ),
          React.createElement('section', { className: 'probe-card', id: 'card-recipe' },
            React.createElement(RecipeBatchActionCard, {
              proposal: {
                cardId: 'r1',
                title: '套拍配置',
                brief: '选择待套拍商品',
                details: {
                  recipeAssetId: 'ast_1',
                  recipeName: '美妆快节奏口播',
                  recipeThumbnailUrl: '/omnimux/api/media/file?name=recipe-cover.jpg',
                  aspect: '9:16',
                  durationSec: 18,
                  projectNamePrefix: '夏季',
                  products: [
                    { productId: 'prd_1', name: '冰感防晒霜', mediaCount: 3 },
                    { productId: 'prd_2', name: '旅行装', mediaCount: 0, warning: '无实拍素材' },
                  ],
                },
              },
              decision: rDecision,
              summary: React.createElement('strong', null, '套拍配置'),
              fallback: React.createElement('div', { className: 'fallback' }, 'fallback-recipe'),
              act: async (verb, payload) => {
                record.recipe.push({ verb, payload })
                if (verb === 'start') {
                  const next = {
                    cardId: 'r1',
                    action: 'omnimux_recipe_batch_plan',
                    phase: 'running',
                    data: {
                      counts: { done: 0, total: payload.productIds.length },
                      items: payload.productIds.map((pid) => ({ productId: pid, productName: pid, status: 'running' })),
                    },
                  }
                  setRDecision(next)
                  return { status: 'settled', decision: next }
                }
                const next = {
                  cardId: 'r1',
                  action: 'omnimux_recipe_batch_plan',
                  phase: 'done',
                  data: {
                    counts: { done: 1, total: 1 },
                    items: [{ productId: 'prd_1', projectName: '夏季限定 - 冰感防晒霜', status: 'done' }],
                  },
                }
                setRDecision(next)
                return { status: 'settled', decision: next }
              },
              t: makeT(clipZh),
            }),
          ),
          React.createElement('section', { className: 'probe-card', id: 'card-social' },
            React.createElement(SocialConnectActionCard, {
              proposal: {
                cardId: 's1',
                title: '社媒发布账号确认',
                brief: '确认可用发布账号',
                details: {
                  provider: 'zernio',
                  platforms: ['tiktok', 'instagram', 'x'],
                  accounts: [
                    { id: 'acc_1', platform: 'tiktok', status: 'active', username: 'aura.us', avatar_url: '/omnimux/accounts/acc_1/avatar' },
                    { id: 'acc_2', platform: 'x', status: 'expired', username: 'aura_old' },
                  ],
                },
              },
              decision: sDecision,
              summary: React.createElement('strong', null, '社媒发布账号确认'),
              fallback: React.createElement('div', { className: 'fallback' }, 'fallback-social'),
              act: async (verb, payload) => {
                record.social.push({ verb, payload })
                if (verb === 'connect') {
                  const next = {
                    cardId: 's1',
                    action: 'omnimux_social_connect_plan',
                    phase: 'auth-started',
                    data: { authPlatform: payload.platform, authUrl: 'https://auth.example.com/x', accounts: [{ id: 'acc_1', platform: 'tiktok', status: 'active', username: 'aura.us' }] },
                  }
                  setSDecision(next)
                  return { status: 'settled', decision: next }
                }
                if (verb === 'recheck') {
                  const next = {
                    cardId: 's1',
                    action: 'omnimux_social_connect_plan',
                    phase: 'ready',
                    data: {
                      accounts: [
                        { id: 'acc_1', platform: 'tiktok', status: 'active', username: 'aura.us' },
                        { id: 'acc_2', platform: 'x', status: 'active', username: 'aura_x' },
                      ],
                    },
                  }
                  setSDecision(next)
                  return { status: 'settled', decision: next }
                }
                const next = {
                  cardId: 's1',
                  action: 'omnimux_social_connect_plan',
                  phase: 'confirmed',
                  data: {
                    selectedAccountIds: payload.accountIds,
                    selectedAccounts: [{ id: 'acc_1', platform: 'tiktok', status: 'active', username: 'aura.us' }],
                  },
                }
                setSDecision(next)
                return { status: 'settled', decision: next }
              },
              t: makeT(hubZh),
            }),
          ),
          React.createElement('section', { className: 'probe-card', id: 'card-invalid' },
            React.createElement(ProductImportActionCard, {
              proposal: { cardId: 'bad1', details: { items: [] } },
              fallback: React.createElement('div', { id: 'bad-p-fallback' }, 'fallback-product'),
              act: async () => undefined,
              t: makeT(productZh),
            }),
            React.createElement(RecipeBatchActionCard, {
              proposal: { cardId: 'bad2', details: {} },
              fallback: React.createElement('div', { id: 'bad-r-fallback' }, 'fallback-recipe'),
              act: async () => undefined,
              t: makeT(clipZh),
            }),
            React.createElement(SocialConnectActionCard, {
              proposal: { cardId: 'bad3', details: { provider: 'tiktok_direct', platforms: ['x'] } },
              fallback: React.createElement('div', { id: 'bad-s-fallback' }, 'fallback-social'),
              act: async () => undefined,
              t: makeT(hubZh),
            }),
          ),
        )
      }

      window.__AC_PROBE = {
        React,
        createRoot,
        DemoHarness,
        frameCss: ${JSON.stringify(HOST_DSW_TOKENS_CSS)},
      }
    `,
    resolveDir: HERE,
    loader: 'js',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  plugins: [primitivesStubPlugin],
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'silent',
})).outputFiles[0].text.replace(/<\/script/gi, '<\\/script')

test('real Chromium: all three checklist action cards render and complete full interaction flows in light, dark, and 390px narrow viewports', () => {
  const report = runStyleDomProbe({
    name: 'checklist-action-cards-e2e',
    styles: HOST_DSW_TOKENS_CSS,
    viewportHeight: 960,
    waitForCompletion: true,
    html: `<div id="probe-shell"></div><script>${RUNTIME_BUNDLE}</script>`,
    measure: function measure() {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const setNativeValue = (el, val) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(el, val)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      const run = async () => {
        const { React, createRoot, DemoHarness, frameCss } = window.__AC_PROBE
        const record = { product: [], recipe: [], social: [], fetchCalls: [] }
        window.open = () => null
        window.fetch = async (url) => {
          record.fetchCalls.push(String(url))
          if (String(url) === '/omnimux/products/state') {
            return {
              ok: true,
              json: async () => ({
                revision: 1,
                products: [
                  { id: 'prd_old', handle: 'prd_old', name: '便携补光灯', cover_media_id: 'med_old_cover', thumbnails: [] },
                  { id: 'prd_1', handle: 'prd_1', name: '冰感防晒霜', cover_media_id: 'med_p1', thumbnails: [] },
                ],
              }),
            }
          }
          return { ok: false, json: async () => ({}) }
        }
        const observedSrcs = {
          productDraft: '',
          productOld: '',
          recipeCover: '',
          recipePrd1: '',
          socialAvatar: '',
        }
        const captureImgs = () => {
          const p1 = document.querySelector('#card-product [data-checklist-item="c1"] img')?.getAttribute('src')
          const p2 = document.querySelector('#card-product [data-checklist-item="c2"] img')?.getAttribute('src')
          const rc = document.querySelector('#card-recipe .omx-rb-recipe-thumb')?.getAttribute('src')
          const r1 = document.querySelector('#card-recipe [data-checklist-item="prd_1"] img')?.getAttribute('src')
          const sa = document.querySelector('#card-social [data-checklist-item="acc_1"] .omx-sc-avatar-img')?.getAttribute('src')
          if (p1) observedSrcs.productDraft = p1
          if (p2) observedSrcs.productOld = p2
          if (rc) observedSrcs.recipeCover = rc
          if (r1) observedSrcs.recipePrd1 = r1
          if (sa) observedSrcs.socialAvatar = sa
        }
        const observer = new MutationObserver(captureImgs)
        const shell = document.getElementById('probe-shell')
        observer.observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] })
        const root = createRoot(shell)
        root.render(React.createElement(DemoHarness, { record }))
        await wait(160)
        captureImgs()
        observer.disconnect()

        const lightBg = getComputedStyle(document.getElementById('card-product')).backgroundColor
        const lightOverflow = document.documentElement.scrollWidth > window.innerWidth
        const lightMiddot = document.body.innerText.includes('\u00b7')
        const fallbacks = [
          document.getElementById('bad-p-fallback')?.textContent,
          document.getElementById('bad-r-fallback')?.textContent,
          document.getElementById('bad-s-fallback')?.textContent,
        ]

        // Thumbnail dimensions, auto-hydration, empty-media placeholder, and platform badge overlay checks
        const squareThumbs = [...document.querySelectorAll('[data-checklist-thumb="square"]')].map((el) => {
          const r = el.getBoundingClientRect()
          return { w: Math.round(r.width), h: Math.round(r.height) }
        })
        const circleThumbs = [...document.querySelectorAll('[data-checklist-thumb="circle"]')].map((el) => {
          const r = el.getBoundingClientRect()
          return { w: Math.round(r.width), h: Math.round(r.height) }
        })
        const hydratedSrcs = {
          ...observedSrcs,
          recipeEmptyDash: Boolean(document.querySelector('#card-recipe [data-checklist-item="prd_2"] .omx-rb-thumb-empty')),
          socialExpiredBadge: Boolean(document.querySelector('#card-social [data-checklist-item="acc_2"] .omx-sc-plat-badge-lg')),
          socialMissingBadge: Boolean(document.querySelector('#card-social [data-checklist-item="missing:instagram"] .omx-sc-plat-badge-lg')),
        }

        // Because the probe page runs offline without managed media routes, real Chromium fires
        // native `error` events on the 5 relative preview URLs and must swap every one cleanly to SVG fallback.
        const remainingBrokenImgs = [...shell.querySelectorAll('img')].filter((img) => img.complete && img.naturalWidth === 0).length
        const errorFallback = {
          productDraftFallbackVisible: Boolean(document.querySelector('#card-product [data-checklist-item="c1"] .omx-ac-thumb-fallback')),
          productOldFallbackVisible: Boolean(document.querySelector('#card-product [data-checklist-item="c2"] .omx-ac-thumb-fallback')),
          recipePrd1FallbackVisible: Boolean(document.querySelector('#card-recipe [data-checklist-item="prd_1"] .omx-rb-thumb-fallback')),
          recipeCoverGone: !document.querySelector('#card-recipe .omx-rb-recipe-thumb'),
          socialFallbackBadge: Boolean(document.querySelector('#card-social [data-checklist-item="acc_1"] .omx-sc-plat-badge-lg')),
          socialAvatarGone: !document.querySelector('#card-social [data-checklist-item="acc_1"] .omx-sc-avatar-img'),
          remainingBrokenImgs,
        }

        document.body.setAttribute('data-ds-dark-theme', '')
        await wait(30)
        const darkBg = getComputedStyle(document.getElementById('card-product')).backgroundColor
        document.body.removeAttribute('data-ds-dark-theme')

        // Narrow 390px iframe check
        const iframe = document.createElement('iframe')
        iframe.style.width = '390px'
        iframe.style.height = '844px'
        iframe.style.border = '0'
        document.body.appendChild(iframe)
        const idoc = iframe.contentDocument
        idoc.open()
        idoc.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + frameCss + '</style></head><body style="padding:8px"><div id="mroot"></div></body></html>')
        idoc.close()
        // Copy only injected dsh-ui-kit and card styles (skip probe host's 1600px body rule).
        for (const s of document.querySelectorAll('style')) {
          if (s.textContent.includes('width: 1600px')) continue
          const clone = idoc.createElement('style')
          clone.textContent = s.textContent
          idoc.head.appendChild(clone)
        }
        createRoot(idoc.getElementById('mroot')).render(React.createElement(DemoHarness, { record: { product: [], recipe: [], social: [] } }))
        await wait(60)
        const narrow = {
          scrollWidth: idoc.documentElement.scrollWidth,
          innerWidth: iframe.contentWindow.innerWidth,
          hasMiddleDot: idoc.body.innerText.includes('\u00b7'),
        }

        // Interactive flow 1: ProductImportActionCard
        const pCard = document.getElementById('card-product')
        const pRow1 = pCard.querySelector('[data-checklist-item="c1"]')
        const pInput1 = pRow1.querySelector('input')
        pInput1.click()
        await wait(20)
        const checkedAfterInputClick = pRow1.getAttribute('aria-checked')
        setNativeValue(pInput1, '冰感防晒霜 Pro')
        pCard.querySelector('[data-checklist-item="c2"]').click()
        await wait(20)
        const pButtons = [...pCard.querySelectorAll('button')]
        pButtons[pButtons.length - 1].click()
        await wait(40)
        const productReceipt = pCard.innerText

        // Interactive flow 2: RecipeBatchActionCard
        const rCard = document.getElementById('card-recipe')
        setNativeValue(rCard.querySelector('input'), '夏季限定')
        rCard.querySelector('[data-checklist-item="prd_2"]').click()
        await wait(20)
        const rBtns1 = [...rCard.querySelectorAll('button')]
        rBtns1[rBtns1.length - 1].click()
        await wait(40)
        const rBtns2 = [...rCard.querySelectorAll('button')]
        rBtns2.find((b) => b.textContent.includes('刷新进度')).click()
        await wait(40)
        const recipeReceipt = rCard.innerText

        // Interactive flow 3: SocialConnectActionCard
        const sCard = document.getElementById('card-social')
        const connectBtn = [...sCard.querySelectorAll('button')].find((b) => b.textContent.includes('连接账号'))
        connectBtn.click()
        await wait(40)
        const authVisible = sCard.innerText.includes('打开授权页')
        const recheckBtn = [...sCard.querySelectorAll('button')].find((b) => b.textContent.includes('重新检测'))
        recheckBtn.click()
        await wait(40)
        const confirmBtn = [...sCard.querySelectorAll('button')].find((b) => b.textContent.includes('确认选用'))
        confirmBtn.click()
        await wait(40)
        const socialReceipt = sCard.innerText

        return {
          done: true,
          lightBg,
          darkBg,
          lightOverflow,
          lightMiddot,
          fallbacks,
          squareThumbs,
          circleThumbs,
          hydratedSrcs,
          errorFallback,
          narrow,
          checkedAfterInputClick,
          productReceipt,
          recipeReceipt,
          authVisible,
          socialReceipt,
          record,
        }
      }
      run().then(
        (res) => { document.title = 'RESULT:' + JSON.stringify(res) },
        (err) => { document.title = 'RESULT:' + JSON.stringify({ done: false, error: String(err && err.stack ? err.stack : err) }) },
      )
      return { pending: true }
    },
  })

  assert.equal(report.done, true, report.error || 'probe did not complete')
  assert.notEqual(report.lightBg, report.darkBg)
  assert.equal(report.lightOverflow, false)
  assert.equal(report.lightMiddot, false)
  assert.deepEqual(report.fallbacks, ['fallback-product', 'fallback-recipe', 'fallback-social'])
  assert.equal(report.squareThumbs.length, 4)
  for (const box of report.squareThumbs) assert.deepEqual(box, { w: 48, h: 48 })
  assert.equal(report.circleThumbs.length, 3)
  for (const box of report.circleThumbs) assert.deepEqual(box, { w: 40, h: 40 })
  assert.equal(report.hydratedSrcs.productDraft, '/omnimux/products/draft-media/med_draft_1')
  assert.equal(report.hydratedSrcs.productOld, '/omnimux/products/prd_old?preview=med_old_cover')
  assert.equal(report.hydratedSrcs.recipeCover, '/omnimux/api/media/file?name=recipe-cover.jpg')
  assert.equal(report.hydratedSrcs.recipePrd1, '/omnimux/products/prd_1?preview=med_p1')
  assert.equal(report.hydratedSrcs.recipeEmptyDash, true)
  assert.equal(report.hydratedSrcs.socialAvatar, '/omnimux/accounts/acc_1/avatar')
  assert.equal(report.hydratedSrcs.socialExpiredBadge, true)
  assert.equal(report.hydratedSrcs.socialMissingBadge, true)
  assert.deepEqual(report.errorFallback, {
    productDraftFallbackVisible: true,
    productOldFallbackVisible: true,
    recipePrd1FallbackVisible: true,
    recipeCoverGone: true,
    socialFallbackBadge: true,
    socialAvatarGone: true,
    remainingBrokenImgs: 0,
  })
  assert.ok(report.narrow.scrollWidth <= report.narrow.innerWidth, `narrow overflow: ${report.narrow.scrollWidth} > ${report.narrow.innerWidth}`)
  assert.equal(report.narrow.hasMiddleDot, false)
  assert.equal(report.checkedAfterInputClick, 'true')
  assert.match(report.productReceipt, /@产品\/冰感防晒霜 Pro/)
  assert.deepEqual(report.record.product[0].payload, {
    selectedIds: ['c1'],
    nameOverrides: { c1: '冰感防晒霜 Pro' },
  })
  assert.match(report.recipeReceipt, /夏季限定 - 冰感防晒霜/)
  assert.equal(report.record.recipe[0].verb, 'start')
  assert.equal(report.record.recipe[1].verb, 'refresh')
  assert.equal(report.authVisible, true)
  assert.equal(report.record.social[0].verb, 'connect')
  assert.equal(report.record.social[1].verb, 'recheck')
  assert.equal(report.record.social[2].verb, 'confirm')
  assert.match(report.socialReceipt, /已选定/)
})
