import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { zh, en } from './locales.js'
import { ASSETS_CSS } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const rowJsx = readFileSync(join(here, 'CloudCategoryRow.jsx'), 'utf8')
const viewJsx = readFileSync(join(here, 'CloudAssetsView.jsx'), 'utf8')
const feedJs = readFileSync(join(here, 'use-cloud-assets-feed.js'), 'utf8')

describe('Cloud category row layout and refresh shuffle cache contract', () => {
  it('CloudCategoryRow renders section header, scroll container, and scroll buttons', () => {
    assert.match(rowJsx, /omnimux-assets-cloud-row-section/)
    assert.match(rowJsx, /omnimux-assets-cloud-row-header/)
    assert.match(rowJsx, /omnimux-assets-cloud-row-title/)
    assert.doesNotMatch(rowJsx, /omnimux-assets-cloud-row-desc/)
    assert.match(rowJsx, /omnimux-assets-cloud-row-view-all/)
    assert.match(rowJsx, /omnimux-assets-cloud-row-cards/)
    assert.match(rowJsx, /omnimux-assets-cloud-row-arrow/)
  })

  it('CloudCategoryRow wires category switch through onSelectCategory', () => {
    assert.match(rowJsx, /onClick=\{\(\) => onSelectCategory\(category\.id\)\}/)
    assert.match(rowJsx, /ChevronRightIcon/)
  })

  it('CloudCategoryRow consumes globalShuffleCache to ensure randomized order with session cache', () => {
    assert.match(rowJsx, /globalShuffleCache\.get\(cacheKey\)/)
    assert.match(rowJsx, /fetchCategoryRandomSample/)
    assert.match(rowJsx, /globalShuffleCache\.set\(cacheKey/)
  })

  it('narrows the 声音 row sample to the two playable second-level scopes (#2664)', () => {
    // 声音行承诺的是可试听的配乐与音效，而 audio 全量近八成是点不动的音色描述行，
    // 单次抽样平均只能得到个位数的可播放行（原策略见 fetchCategoryRandomSample）。
    assert.match(rowJsx, /const ROW_SAMPLE_SCOPES = \{ audio: \['audio\/bgm', 'audio\/sfx'\] \}/)
    assert.match(rowJsx, /fetchScopesRandomSample/)
    // 行级过滤必须在截断之前生效，否则这一行会在 24 与 23 张之间抖动。
    assert.match(rowJsx, /\(row\) => cloudCardKind\(row\) === 'audio'/)
    // 未列出的分类走常规抽样并透传 manifest 页数与热池配置，缓存键仍是 catId，刷新语义不变。
    assert.match(rowJsx, /fetchCategoryRandomSample\(\s*catId,\s*cloudPage,\s*normalizeCloudAsset,\s*24,/)
    assert.match(rowJsx, /globalShuffleCache\.set\(cacheKey/)
  })

  it('lays the single-row text card out as a neutral, always-visible text surface (#2664)', () => {
    // A 兜底：正文是文本卡唯一的内容，所以它常驻可见，底板取单一中性表面。
    assert.match(
      ASSETS_CSS,
      /\.omnimux-assets-cloud-row-cards \.omnimux-assets-cloud-card--text \{\s*background: var\(--dsw-alias-bg-layer-1\);/,
    )
    assert.match(
      ASSETS_CSS,
      /\.omnimux-assets-cloud-row-cards \.omnimux-assets-cloud-card--text \.omnimux-assets-card-body \{\s*position: absolute;\s*inset: 0;\s*padding: 14px;\s*background: none;\s*opacity: 1;\s*transform: none;/,
    )
    // 关键陷阱：既有单行流规则已用 !important 锁死 700 字重与主色，覆盖必须同样带 !important。
    assert.match(
      ASSETS_CSS,
      /\.omnimux-assets-cloud-row-cards \.omnimux-assets-cloud-card--text \.omnimux-assets-card-title \{\s*font-size: 14px;\s*font-weight: 600 !important;/,
    )
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-row-cards \.omnimux-assets-cloud-card--text \.omnimux-assets-card-title \{[\s\S]*?color: var\(--dsw-alias-label-primary\) !important;/)
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-row-cards \.omnimux-assets-cloud-card--text \.omnimux-assets-cloud-desc \{\s*font-size: 12px;\s*line-height: 18px;/)
    // 文本卡没有画面可暗化，蒙层整块关闭；悬停也不改变正文位置与透明度。
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-row-cards \.omnimux-assets-cloud-card--text \.omnimux-assets-cloud-card-mask \{\s*display: none;/)
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-row-cards \.omnimux-assets-cloud-card--text:hover \.omnimux-assets-card-body,/)
    // 不扩 data-theme：文本卡是常规内容卡，不走声音行的五色微彩。
    assert.doesNotMatch(ASSETS_CSS, /\.omnimux-assets-cloud-card--text\[data-theme/)
  })

  it('CloudAssetsView mounts CloudCategoryRow in All category when search is inactive', () => {
    assert.match(viewJsx, /const isAllCategory = feed\.category === CLOUD_ALL_CATEGORY/)
    assert.match(viewJsx, /const showRowLayout = isAllCategory && !searchActive && !filtered/)
    assert.match(viewJsx, /<CloudCategoryRow/)
    assert.match(viewJsx, /refreshKey=\{feed\.refreshKey\}/)
  })

  it('useCloudAssetsFeed clears shuffle cache and increments refreshKey on refresh', () => {
    assert.match(feedJs, /globalShuffleCache\.clear\(\)/)
    assert.match(feedJs, /setRefreshKey\(\(k\) => k \+ 1\)/)
    assert.match(feedJs, /refreshKey,/)
  })

  it('contains complete i18n locales for category descriptions and view all CTA in zh and en', () => {
    assert.equal(zh['cloud.category.viewAll'], '查看全部')
    assert.equal(en['cloud.category.viewAll'], 'View all')
    const cats = ['character', 'scene', 'prop', 'material', 'style', 'audio']
    for (const c of cats) {
      assert.equal(typeof zh[`cloud.categoryDesc.${c}`], 'string', `zh cloud.categoryDesc.${c}`)
      assert.equal(typeof en[`cloud.categoryDesc.${c}`], 'string', `en cloud.categoryDesc.${c}`)
    }
  })

  it('contains zh/en labels and descriptions for the 6 newly synced cloud categories', () => {
    assert.equal(zh['cloud.category.costume'], '服饰')
    assert.equal(en['cloud.category.costume'], 'Outfits')
    assert.equal(typeof zh['cloud.categoryDesc.costume'], 'string')
    assert.equal(typeof en['cloud.categoryDesc.costume'], 'string')
    assert.equal(zh['cloud.category.pose'], '姿势')
    assert.equal(en['cloud.category.pose'], 'Poses')
    assert.equal(typeof zh['cloud.categoryDesc.pose'], 'string')
    assert.equal(typeof en['cloud.categoryDesc.pose'], 'string')
    assert.equal(zh['cloud.category.accessory'], '配饰')
    assert.equal(en['cloud.category.accessory'], 'Accessories')
    assert.equal(typeof zh['cloud.categoryDesc.accessory'], 'string')
    assert.equal(typeof en['cloud.categoryDesc.accessory'], 'string')
    assert.equal(zh['cloud.category.furniture'], '家具')
    assert.equal(en['cloud.category.furniture'], 'Furniture')
    assert.equal(typeof zh['cloud.categoryDesc.furniture'], 'string')
    assert.equal(typeof en['cloud.categoryDesc.furniture'], 'string')
    assert.equal(zh['cloud.category.animal'], '动物')
    assert.equal(en['cloud.category.animal'], 'Animals')
    assert.equal(typeof zh['cloud.categoryDesc.animal'], 'string')
    assert.equal(typeof en['cloud.categoryDesc.animal'], 'string')
    assert.equal(zh['cloud.category.lighting'], '灯光')
    assert.equal(en['cloud.category.lighting'], 'Lighting')
    assert.equal(typeof zh['cloud.categoryDesc.lighting'], 'string')
    assert.equal(typeof en['cloud.categoryDesc.lighting'], 'string')
  })

  it('styles single row layout strictly using design tokens without raw hex or rgba literals', () => {
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-rows-scroll/)
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-row-cards/)
    assert.match(ASSETS_CSS, /\.omnimux-assets-cloud-row-arrow/)
    assert.match(ASSETS_CSS, /var\(--dsw-alias-bg-layer-2\)/)
    assert.match(ASSETS_CSS, /var\(--dsw-alias-border-l2\)/)
  })

  /**
   * 行布局复用同一个 CloudAssetCard，所以保存状态只有一条传递路径：
   * stage 的控制器 → CloudAssetsView → 本行 → 卡片。
   */
  it('forwards the save trio down to the card', () => {
    assert.match(rowJsx, /onSave=\{onSave\}/)
    assert.match(rowJsx, /saved=\{isCloudAssetSaved\(savedIds, asset\)\}/)
    assert.match(rowJsx, /saving=\{savingIds\.has\(cloudSaveKey\(asset\)\)\}/)
    // 缺省读面：调用方不传这三项时，行仍按「未保存」渲染而不是崩掉。
    assert.match(rowJsx, /savedIds = NO_IDS/)
    assert.match(rowJsx, /savingIds = NO_IDS/)
    assert.match(viewJsx, /savedIds=\{savedIds\}[\s\S]*?savingIds=\{savingIds\}[\s\S]*?onSave=\{onSave\}/)
  })
})
