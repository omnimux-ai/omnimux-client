import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { ASSETS_CSS } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRequire = createRequire(join(here, '..', '..', 'package.json'))
const { JSDOM } = pluginRequire('jsdom')

test('E2E: 10-dimension character filter bar renders opaque region popover across dark, light, and 390px viewports', () => {
  const html = `
    <div id="wrap" class="omnimux-assets-stage" style="width:1200px;background:var(--dsw-alias-bg-base);padding:16px">
      <div class="omnimux-assets-cloud-nav">
        <div class="omnimux-assets-cloud-dimensions" role="group" aria-label="角色筛选">
          <div class="omnimux-assets-cloud-dimension">
            <button class="omnimux-assets-cloud-dimension-btn" aria-pressed="false">类型</button>
          </div>
          <div class="omnimux-assets-cloud-dimension">
            <button id="region-btn" class="omnimux-assets-cloud-dimension-btn" aria-haspopup="listbox" aria-expanded="true" aria-pressed="false">
              <span class="omnimux-assets-cloud-dimension-label">地区</span>
            </button>
            <div id="region-menu" class="omnimux-assets-cloud-dimension-menu" role="listbox" aria-label="地区">
              <button class="omnimux-assets-cloud-dimension-option" aria-pressed="true">
                <span class="omnimux-assets-cloud-dimension-option-label">全部</span>
                <span class="omnimux-assets-cloud-count">423</span>
              </button>
              <button class="omnimux-assets-cloud-dimension-option" aria-pressed="false">
                <span class="omnimux-assets-cloud-dimension-option-label">亚洲</span>
                <span class="omnimux-assets-cloud-count">102</span>
              </button>
              <button class="omnimux-assets-cloud-dimension-option" aria-pressed="false">
                <span class="omnimux-assets-cloud-dimension-option-label">欧美</span>
                <span class="omnimux-assets-cloud-count">94</span>
              </button>
              <button class="omnimux-assets-cloud-dimension-option" aria-pressed="false">
                <span class="omnimux-assets-cloud-dimension-option-label">非洲</span>
                <span class="omnimux-assets-cloud-count">44</span>
              </button>
              <button class="omnimux-assets-cloud-dimension-option" aria-pressed="false">
                <span class="omnimux-assets-cloud-dimension-option-label">拉美</span>
                <span class="omnimux-assets-cloud-count">67</span>
              </button>
              <button class="omnimux-assets-cloud-dimension-option" aria-pressed="false">
                <span class="omnimux-assets-cloud-dimension-option-label">中东</span>
                <span class="omnimux-assets-cloud-count">46</span>
              </button>
            </div>
          </div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">性别</button></div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">年龄</button></div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">体型</button></div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">姓名</button></div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">行业</button></div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">场景</button></div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">姿势</button></div>
          <div class="omnimux-assets-cloud-dimension"><button class="omnimux-assets-cloud-dimension-btn">服装风格</button></div>
        </div>
      </div>
    </div>`

  const styles = `
    :root {
      --dsw-alias-bg-base: #111214;
      --dsw-alias-bg-layer-2: #1f2228;
      --dsw-alias-label-primary: #f5f7fa;
      --dsw-alias-label-primary-foreground: #111214;
      --dsw-alias-label-secondary: #c4cad4;
      --dsw-alias-label-tertiary: #848d9b;
      --dsw-alias-border-l2: rgba(255,255,255,0.14);
      --dsw-alias-border-l3: rgba(255,255,255,0.28);
      --dsw-alias-interactive-bg-hover: rgba(255,255,255,0.08);
      --dsw-shadow-lv2: 0 12px 28px rgba(0,0,0,0.45);
    }
    html[data-theme="light"] {
      --dsw-alias-bg-base: #ffffff;
      --dsw-alias-bg-layer-2: #ffffff;
      --dsw-alias-label-primary: #14171c;
      --dsw-alias-label-primary-foreground: #ffffff;
      --dsw-alias-label-secondary: #4a5260;
      --dsw-alias-label-tertiary: #6e7787;
      --dsw-alias-border-l2: rgba(20,23,28,0.14);
      --dsw-alias-border-l3: rgba(20,23,28,0.28);
      --dsw-alias-interactive-bg-hover: rgba(20,23,28,0.06);
      --dsw-shadow-lv2: 0 10px 26px rgba(20,23,28,0.12);
    }
    ${ASSETS_CSS}
  `

  const res = runStyleDomProbe({
    name: 'character-region-filter',
    styles,
    html,
    measure: () => {
      const readState = (theme, width) => {
        document.documentElement.setAttribute('data-theme', theme)
        const wrap = document.getElementById('wrap')
        wrap.style.width = `${width}px`
        const menu = document.getElementById('region-menu')
        const options = [...menu.querySelectorAll('.omnimux-assets-cloud-dimension-option')].map((el) => ({
          label: el.querySelector('.omnimux-assets-cloud-dimension-option-label')?.textContent?.trim(),
          count: el.querySelector('.omnimux-assets-cloud-count')?.textContent?.trim(),
        }))
        const menuRect = menu.getBoundingClientRect()
        const wrapRect = wrap.getBoundingClientRect()
        const pills = [...document.querySelectorAll('.omnimux-assets-cloud-dimension-btn')].map((el) => el.textContent.trim())
        return {
          theme,
          width,
          bg: getComputedStyle(menu).backgroundColor,
          options,
          pills,
          menuWithinWidth: menuRect.right <= wrapRect.right + 1,
          wrapsOnNarrow: width <= 390 ? getComputedStyle(document.querySelector('.omnimux-assets-cloud-dimensions')).flexWrap === 'wrap' : true,
        }
      }
      return {
        dark: readState('dark', 1200),
        light: readState('light', 1200),
        narrow: readState('dark', 390),
      }
    },
  })

  for (const state of [res.dark, res.light, res.narrow]) {
    assert.deepEqual(
      state.pills,
      ['类型', '地区', '性别', '年龄', '体型', '姓名', '行业', '场景', '姿势', '服装风格'],
    )
    assert.deepEqual(
      state.options.map((o) => `${o.label}:${o.count}`),
      ['全部:423', '亚洲:102', '欧美:94', '非洲:44', '拉美:67', '中东:46'],
    )
    assert.doesNotMatch(state.bg, /rgba?\([^)]*,\s*0\)$|^transparent$/, `${state.theme}/${state.width} menu must stay opaque`)
    assert.equal(state.menuWithinWidth, true, `${state.theme}/${state.width} menu must stay inside container width`)
    assert.equal(state.wrapsOnNarrow, true)
  }
})

test('E2E: CloudAssetsView selects 地区 -> 亚洲, sends dims=1asia, and resets filters', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const { window } = dom
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    MouseEvent: globalThis.MouseEvent,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }

  globalThis.window = window
  globalThis.document = window.document
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true })
  globalThis.HTMLElement = window.HTMLElement
  globalThis.Node = window.Node
  globalThis.MouseEvent = window.MouseEvent
  globalThis.IS_REACT_ACT_ENVIRONMENT = true

  const requests = []
  const manifest = {
    version: 'v-test',
    pageSize: 24,
    totalAssets: 2,
    categories: [{
      id: 'character',
      zh: '角色',
      en: 'Characters',
      total: 2,
      pages: 1,
      sub_categories: [],
      dimensions: [
        { id: 'type', zh: '类型', en: 'Type', total: 2, options: [{ value: 'digital-human', total: 1 }, { value: 'Animal Character', total: 1 }] },
        { id: 'region', zh: '地区', en: 'Region', total: 2, options: [{ value: 'Asia', total: 1 }] },
      ],
    }],
  }
  const asiaRow = {
    id: 'character-female-asia1',
    category: 'character',
    sub_category: 'female',
    name: 'Aiko Office',
    description: '',
    media_type: 'image',
    cover_url: 'https://assets.omnimux.ai/a.jpg',
    media_url: 'https://assets.omnimux.ai/a.jpg',
    meta: { dims: { type: 'digital-human', region: 'Asia' } },
  }
  const animalRow = {
    id: 'character-animal-1',
    category: 'character',
    sub_category: 'animal-character',
    name: 'Judge Owl',
    description: '',
    media_type: 'image',
    cover_url: 'https://assets.omnimux.ai/b.jpg',
    media_url: 'https://assets.omnimux.ai/b.jpg',
    meta: { dims: { type: 'Animal Character' } },
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    requests.push(url)
    if (url.includes('/manifest')) {
      return new Response(JSON.stringify(manifest), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/filter?')) {
      return new Response(JSON.stringify({ total: 1, totalPages: 1, items: [asiaRow] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({ scope: 'character', page: 0, pageSize: 24, total: 2, totalPages: 1, items: [asiaRow, animalRow] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  try {
    const esbuild = pluginRequire('esbuild')
    const built = await esbuild.build({
      entryPoints: [join(here, 'CloudAssetsView.jsx')],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      jsx: 'automatic',
      write: false,
      logLevel: 'silent',
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
      plugins: [
        dshPrimitivesForTest(),
        {
          name: 'stub-assets',
          setup(b) {
            b.onResolve({ filter: /\.(css|less|scss|woff|woff2|ttf|png|jpg|jpeg|webp|svg|mp3|mp4)$/ }, (a) => ({ path: a.path, namespace: 'stub-assets' }))
            b.onLoad({ filter: /./, namespace: 'stub-assets' }, () => ({ contents: 'module.exports = {}', loader: 'js' }))
          },
        },
      ],
    })
    const mod = { exports: {} }
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', 'exports', built.outputFiles[0].text)(pluginRequire, mod, mod.exports)
    const React = pluginRequire('react')
    const { createRoot } = pluginRequire('react-dom/client')
    const { zh } = await import('./locales.js')
    const t = (key) => zh[key] ?? key

    const container = window.document.getElementById('root')
    const root = createRoot(container)
    await React.act(async () => {
      root.render(React.createElement(mod.exports.CloudAssetsView, { t, open: true }))
      await new Promise((r) => setTimeout(r, 80))
    })

    const characterChip = [...container.querySelectorAll('.omnimux-assets-cloud-chip')]
      .find((btn) => btn.textContent.trim() === '角色')
    if (characterChip) {
      await React.act(async () => {
        characterChip.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 80))
      })
    }

    const regionBtn = () => [...container.querySelectorAll('.omnimux-assets-cloud-dimension-btn')]
      .find((btn) => btn.textContent.includes('地区'))
    assert.ok(regionBtn(), `地区 pill must render; html=${container.innerHTML.slice(0, 600)}`)

    await React.act(async () => {
      regionBtn().dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    const asiaOption = [...container.querySelectorAll('.omnimux-assets-cloud-dimension-option')]
      .find((btn) => btn.textContent.includes('亚洲'))
    assert.ok(asiaOption, '亚洲 option must render in 地区 dropdown')

    await React.act(async () => {
      asiaOption.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 80))
    })

    assert.equal(regionBtn().textContent.trim(), '地区: 亚洲')
    assert.equal(regionBtn().getAttribute('aria-pressed'), 'true')
    assert.ok(requests.some((url) => url.includes('/filter?') && url.includes('dims=1asia')), `expected dims=1asia request, got ${JSON.stringify(requests)}`)

    const resetBtn = container.querySelector('.omnimux-assets-cloud-dimension-reset')
    assert.ok(resetBtn, '重置筛选 button must appear after selecting 地区')
    await React.act(async () => {
      resetBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 80))
    })
    assert.equal(regionBtn().textContent.trim(), '地区')
    assert.equal(regionBtn().getAttribute('aria-pressed'), 'false')
    await React.act(async () => { root.unmount() })
  } finally {
    globalThis.window = prev.window
    globalThis.document = prev.document
    if (prev.navigator) Object.defineProperty(globalThis, 'navigator', prev.navigator)
    globalThis.HTMLElement = prev.HTMLElement
    globalThis.Node = prev.Node
    globalThis.MouseEvent = prev.MouseEvent
    globalThis.fetch = prev.fetch
    globalThis.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT
  }
})
