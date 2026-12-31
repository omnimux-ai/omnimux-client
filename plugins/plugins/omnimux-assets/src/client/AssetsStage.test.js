import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { en, zh } from './locales.js'
import { ASSETS_CSS } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const stageJsx = readFileSync(join(here, 'AssetsStage.jsx'), 'utf8')
const cloudJsx = readFileSync(join(here, 'CloudAssetsView.jsx'), 'utf8')
const feedJs = readFileSync(join(here, 'use-assets-feed.js'), 'utf8')

/**
 * One top-level function of the stage source, from its declaration to the next
 * top-level declaration.
 * @param {string} source
 * @param {string} name
 * @param {string} nextName
 */
function stageFunction(source, name, nextName) {
  const start = source.indexOf(`function ${name}`)
  assert.notEqual(start, -1, `AssetsStage.jsx must declare ${name}`)
  const end = source.indexOf(`function ${nextName}`, start)
  assert.notEqual(end, -1, `${name} must be followed by ${nextName}`)
  return source.slice(start, end)
}

const filterBar = stageFunction(stageJsx, 'AssetsFilterBar', 'AssetsSelectionBar')
const localNav = stageFunction(stageJsx, 'LocalCategoryNav', 'AssetsViewToggle')

describe('Assets toolbar keeps no dropdown filter', () => {
  it('renders the search box and the view toggle, and nothing else', () => {
    assert.doesNotMatch(filterBar, /DropdownSelect/)
    assert.doesNotMatch(filterBar, /sortOptions|typeOptions/)
    assert.match(filterBar, /className="omnimux-assets-search-wrap"/)
    assert.match(filterBar, /<SearchField\b/)
    assert.match(filterBar, /<AssetsViewToggle\b/)
  })

  it('leaves no dropdown component imported or mounted anywhere in the stage', () => {
    assert.doesNotMatch(stageJsx, /DropdownSelect/)
    assert.doesNotMatch(stageJsx, /omnimux-assets-sort-wrap/)
  })

  it('drops the sort-dropdown width rule along with its wrappers', () => {
    assert.doesNotMatch(ASSETS_CSS, /omnimux-assets-sort-wrap/)
  })
})

describe('Local library category row', () => {
  it('leads with the 全部 chip from the dictionary', () => {
    assert.match(localNav, /label: t\('chip\.all'\)/)
    assert.equal(zh['chip.all'], '全部')
    assert.equal(en['chip.all'], 'All')
  })

  it('appends one chip per synced category plus + 自定义, rendering only label without count', () => {
    assert.match(localNav, /resolvedCategories\.map\(\(cat\) => \(\{/)
    assert.match(localNav, /resolveCategoryLabel\(cat\.id, resolvedCategories, t\)/)
    assert.match(localNav, /data-omnimux-add-custom-category="true"/)
    assert.match(localNav, /\{row\.label\}/)
    assert.doesNotMatch(localNav, /omnimux-assets-cloud-count/)
  })

  it('opens on 全部 and switches the filter through the feed setter', () => {
    // '' is the unfiltered type, both in the row and in the feed's own default.
    assert.match(feedJs, /const \[filterType, setFilterType\] = useState\(''\)/)
    assert.match(localNav, /aria-pressed=\{row\.key === filterType \? 'true' : 'false'\}/)
    assert.match(localNav, /onClick=\{\(\) => onTypeChange\(row\.key\)\}/)
    assert.match(stageJsx, /onTypeChange=\{feed\.setFilterType\}/)
  })

  it('labels the row group for assistive tech from the dictionary', () => {
    assert.match(localNav, /role="group" aria-label=\{t\('local\.nav\.label'\)\}/)
    assert.equal(zh['local.nav.label'], '本地素材分类')
    assert.equal(en['local.nav.label'], 'Local asset categories')
  })

  it('mounts exactly once, on the local tab only', () => {
    assert.match(stageJsx, /\{sourceTab === 'local' \? \(/)
    assert.equal(stageJsx.split('<LocalCategoryNav').length - 1, 1)
    // The cloud tab keeps drawing its own row from the catalog manifest.
    assert.match(cloudJsx, /<CloudCategoryNav\b/)
    assert.match(cloudJsx, /className="omnimux-assets-cloud-nav\b[^"]*"/)
  })

  it('shares the cloud chip treatment instead of restating it', () => {
    const chip = '.omnimux-assets-local-nav .omnimux-assets-local-nav-row .omnimux-assets-cloud-chip'
    const at = ASSETS_CSS.indexOf(chip)
    assert.notEqual(at, -1, 'the local row must be listed in the shared chip rules')
    const block = ASSETS_CSS.slice(ASSETS_CSS.indexOf('{', at), ASSETS_CSS.indexOf('}', at))
    assert.match(block, /border-radius:\s*999px;/)
    assert.match(block, /padding:\s*0 12px;/)
    assert.notEqual(
      ASSETS_CSS.indexOf(`${chip}[aria-pressed="true"]:hover`),
      -1,
      'the selected chip must stay inked on hover in the local row too',
    )
    assert.match(localNav, /className="omnimux-assets-cloud-chip"/)
    // No brand accent anywhere in the row: the selected pill uses the label ink.
    assert.doesNotMatch(chip, /accent|brand|primary-/)
  })
})

describe('Assets search field contract and cloud integration', () => {
  it('wires onValueChange to feed.setQuery instead of unsupported onChange', () => {
    assert.match(filterBar, /<SearchField\b[^>]*onValueChange=\{feed\.setQuery\}/)
    assert.doesNotMatch(filterBar, /<SearchField\b[^>]*onChange=\{feed\.setQuery\}/)
    assert.match(filterBar, /onClear=\{\(\) => feed\.setQuery\(''\)\}/)
  })

  it('routes query to CloudAssetsView for cloud search integration', () => {
    assert.match(stageJsx, /<CloudAssetsView\b[^>]*query=\{feed\.query\}/)
  })
})

/**
 * Issue #3058：详情保存接线对 preview-only 的前置拒绝。
 * official-voice-preview 详情不传可用保存回调，savePreviewItem 遇到该用途
 * 在任何请求发出前直接返回——不能仅凭 cloud ID 放行。
 */
describe('Cloud preview save wiring - official voice preview (Issue #3058)', () => {
  it('refuses the save callback for preview-only purpose before any request', () => {
    assert.match(stageJsx, /savePreviewItem[\s\S]{0,400}permitsCloudAction\(item\.sourceAsset, 'save'\)/)
    assert.match(stageJsx, /permitsCloudAction\(previewCloudAsset, 'save'\)/)
    // 不传可用保存回调：onSaveToLocal 对 preview-only 为 undefined
    assert.match(stageJsx, /onSaveToLocal=\{previewCloudAsset && permitsCloudAction\(previewCloudAsset, 'save'\) \? savePreviewItem : undefined\}/)
  })
})

describe('Assets primary tab order persistence and deep-link precedence', () => {
  it('enables reorderable tabs with storage key while keeping product deep links ahead of saved order', () => {
    assert.match(stageJsx, /const ASSETS_TAB_ORDER_STORAGE_KEY = 'omnimux-assets:tab-order'/)
    assert.match(stageJsx, /<Tabs[\s\S]*?reorderable[\s\S]*?orderStorageKey=\{ASSETS_TAB_ORDER_STORAGE_KEY\}/)
    assert.match(stageJsx, /requested === 'product'\s*\?\s*'product'\s*:\s*resolveInitialTabId\(ASSETS_TAB_ORDER_STORAGE_KEY, ASSETS_PRIMARY_TAB_IDS, 'local'\)/)
  })
})
