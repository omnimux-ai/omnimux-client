import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import postcss from 'postcss'

const CLIENT_DIR = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = join(CLIENT_DIR, '..', '..')
const EDITOR_DIR = join(CLIENT_DIR, 'openreel', 'web', 'components', 'editor')
const GALLERY_CSS_PATH = join(CLIENT_DIR, 'theme', 'media-gallery-card.css')
const ASSETS_PANEL_PATH = join(EDITOR_DIR, 'AssetsPanel.tsx')
const MEDIA_GRID_PATH = join(EDITOR_DIR, 'project-panel', 'MediaGridView.tsx')
const MEDIA_LIST_PATH = join(EDITOR_DIR, 'project-panel', 'MediaListView.tsx')
const BIN_VIEWS_PATH = join(EDITOR_DIR, 'project-panel', 'BinViews.tsx')
const PICKER_TSX_PATH = join(EDITOR_DIR, 'AssetLibraryPicker.tsx')
const ASSET_BRIDGE_CSS_PATH = join(EDITOR_DIR, 'asset-bridge.css')
const STUDIO_TAB_PATH = join(CLIENT_DIR, 'OpenReelStudioTab.jsx')
const CLIP_STAGE_PATH = join(CLIENT_DIR, 'ClipStage.jsx')
const req = createRequire(import.meta.url)

async function loadGridViewModule() {
  const stubPlugin = {
    name: 'stub-grid-deps',
    setup(build) {
      build.onResolve({ filter: /^react$|^@openreel\/core$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-pkg',
      }))
      build.onResolve({ filter: /project-panel-store|\/BinViews$/ }, (args) => ({
        path: args.path,
        namespace: 'stub-pkg',
      }))
      build.onLoad({ filter: /.*/, namespace: 'stub-pkg' }, () => ({
        contents: `
          export const useProjectPanelStore = () => null;
          export const BinTile = () => null;
          export const Fragment = () => null;
          export const useCallback = (fn) => fn;
          export const useEffect = () => {};
          export const useLayoutEffect = () => {};
          export const useMemo = (fn) => fn();
          export const useRef = () => ({ current: null });
          export const useState = (v) => [v, () => {}];
          export default {
            Fragment,
            useCallback,
            useEffect,
            useLayoutEffect,
            useMemo,
            useRef,
            useState,
          };
        `,
        loader: 'js',
      }))
    },
  }
  const built = await esbuild.build({
    entryPoints: [MEDIA_GRID_PATH],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    plugins: [stubPlugin],
    logLevel: 'silent',
  })
  const mod = { exports: {} }
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text)
  fn(mod.exports, req, mod)
  return mod.exports
}

test('gridMetrics computes 16:10 + detached 2-line footer dimensions cleanly across drawer widths', async () => {
  const { gridMetrics, GRID_LAYOUT } = await loadGridViewModule()
  assert.equal(GRID_LAYOUT.PAD_X, 12)
  assert.equal(GRID_LAYOUT.GAP_X, 10)
  assert.equal(GRID_LAYOUT.GAP_Y, 14)
  assert.equal(GRID_LAYOUT.FOOTER_HEIGHT, 46)

  const ultraNarrow = gridMetrics(180)
  assert.equal(ultraNarrow.columns, 1)
  assert.equal(ultraNarrow.tileWidth, 156)
  assert.equal(ultraNarrow.rowHeight, Math.ceil((156 * 10) / 16 + 46 + 14))

  const narrow240 = gridMetrics(240)
  assert.equal(narrow240.columns, 2)
  assert.equal(narrow240.tileWidth, 103)
  assert.equal(narrow240.rowHeight, Math.ceil((103 * 10) / 16 + 46 + 14))

  const default300 = gridMetrics(300)
  assert.equal(default300.columns, 2)
  assert.equal(default300.tileWidth, 133)
  assert.equal(default300.rowHeight, 144)

  const wide480 = gridMetrics(480)
  assert.equal(wide480.columns, 3)

  const wide640 = gridMetrics(640)
  assert.equal(wide640.columns, 4)
})

test('media-gallery-card.css enforces 16:10 tray, object-fit: contain, studio root scoping, and token-only colors', () => {
  const css = readFileSync(GALLERY_CSS_PATH, 'utf8')
  const ast = postcss.parse(css, { from: GALLERY_CSS_PATH })

  const rules = []
  ast.walkRules((rule) => {
    rules.push(rule)
    for (const sel of rule.selectors) {
      assert.match(sel, /^\.openreel-studio-root\b/, `Unscoped selector in media-gallery-card.css: ${sel}`)
    }
    rule.walkDecls((decl) => {
      assert.equal(
        /#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\(/i.test(decl.value),
        false,
        `Unexpected bare color literal in ${decl.prop}: ${decl.value}`,
      )
    })
  })

  const declFor = (selectorPart, prop) => {
    const matched = rules.filter((r) => r.selectors.some((s) => s.includes(selectorPart)))
    assert.ok(matched.length > 0, `Missing selector matching ${selectorPart}`)
    const values = []
    for (const rule of matched) {
      rule.walkDecls(prop, (d) => values.push(d.value.trim()))
    }
    return values
  }

  assert.deepEqual(declFor('.workspace-media-thumbnail', 'aspect-ratio'), ['16 / 10'])
  assert.deepEqual(declFor('.clip-media-card-img', 'object-fit'), ['contain'])
  assert.deepEqual(declFor('.clip-media-add-tray', 'aspect-ratio'), ['16 / 10'])
  assert.deepEqual(declFor('.workspace-media-list-thumb-img', 'object-fit'), ['contain'])
  assert.doesNotMatch(css, /object-fit\s*:\s*cover/i)
})

test('AssetsPanel, MediaListView, BinViews, AssetLibraryPicker, and Clip entrypoints uphold Asset Library card contract', () => {
  const panelSrc = readFileSync(ASSETS_PANEL_PATH, 'utf8')
  const listSrc = readFileSync(MEDIA_LIST_PATH, 'utf8')
  const binSrc = readFileSync(BIN_VIEWS_PATH, 'utf8')
  const pickerSrc = readFileSync(PICKER_TSX_PATH, 'utf8')
  const bridgeCss = readFileSync(ASSET_BRIDGE_CSS_PATH, 'utf8')

  const thumbStart = panelSrc.indexOf('const MediaThumbnail:')
  const thumbEnd = panelSrc.indexOf('const LoadingIndicator:')
  assert.ok(thumbStart > 0 && thumbEnd > thumbStart)
  const thumbSrc = panelSrc.slice(thumbStart, thumbEnd)

  assert.doesNotMatch(thumbSrc, /object-cover/)
  assert.doesNotMatch(thumbSrc, /<span>•<\/span>/)
  assert.match(thumbSrc, /clip-media-card-tray-wrap/)
  assert.match(thumbSrc, /clip-media-card-stage/)
  assert.match(thumbSrc, /clip-media-card-img/)
  assert.match(thumbSrc, /clip-media-card-corner/)
  assert.match(thumbSrc, /clip-media-card-quick-add/)
  assert.match(thumbSrc, /clip-media-card-badge/)
  assert.match(thumbSrc, /clip-media-card-body/)
  assert.match(thumbSrc, /clip-media-card-meta/)
  assert.match(thumbSrc, /workspace-media-list-thumb-img/)

  assert.doesNotMatch(panelSrc, /h-\[78px\]/)
  assert.match(panelSrc, /clip-media-add-tile/)
  assert.match(panelSrc, /clip-media-add-tray/)

  for (const [label, src] of [['MediaThumbnail', thumbSrc], ['AssetsPanel list view', panelSrc], ['BinViews', binSrc]]) {
    assert.doesNotMatch(src, /<span>•<\/span>/, `${label} must not use bullet dot separators`)
  }
  assert.doesNotMatch(thumbSrc, /\u00b7/)
  assert.doesNotMatch(binSrc, /\u00b7/)
  assert.doesNotMatch(pickerSrc, /[\u00b7\u2022]/)

  assert.doesNotMatch(listSrc, /object-cover/)
  assert.match(listSrc, /object-contain/)

  assert.match(binSrc, /clip-media-card-tray-wrap/)
  assert.match(binSrc, /clip-media-card-stage/)
  assert.match(binSrc, /clip-media-card-body/)

  assert.match(pickerSrc, /staticScale/)
  assert.match(pickerSrc, /clip-library-card-stage/)
  assert.match(pickerSrc, /clip-library-card-placeholder/)
  assert.match(pickerSrc, /hasRenderedMedia/)
  assert.match(pickerSrc, /coverLoaded/)

  assert.doesNotMatch(bridgeCss, /object-fit\s*:\s*cover/i)
  assert.match(bridgeCss, /\.clip-library-card-preview\s*\{[\s\S]*aspect-ratio:\s*16\s*\/\s*10;/)
  assert.match(bridgeCss, /\.clip-library-card-preview\s+:is\(img,\s*video\):not\(\[hidden\]\)\s*\{[\s\S]*object-fit:\s*contain;/)
  assert.match(bridgeCss, /\.clip-library-card-preview\s+:is\(img,\s*video\)\[hidden\]\s*\{[\s\S]*display:\s*none;/)
  assert.match(bridgeCss, /\.clip-library-picker\s+button\.clip-library-card\.clip-library-card\.clip-library-card[\s\S]*box-shadow:\s*none;/)
  assert.match(bridgeCss, /\.clip-library-picker\s+\.clip-library-card\[aria-pressed="true"\]:hover\s+\.clip-library-card-preview[\s\S]*--dsw-alias-brand-primary/)

  for (const entryPath of [STUDIO_TAB_PATH, CLIP_STAGE_PATH]) {
    const src = readFileSync(entryPath, 'utf8')
    const dswIdx = src.indexOf('./theme/dsw-map.css')
    const galleryIdx = src.indexOf('./theme/media-gallery-card.css')
    const simpleIdx = src.indexOf('./simple-mode/simple-mode.css')
    assert.ok(dswIdx !== -1 && galleryIdx !== -1 && simpleIdx !== -1)
    assert.ok(galleryIdx > dswIdx && simpleIdx > galleryIdx, `${entryPath} must load media-gallery-card.css between dsw-map and simple-mode`)
  }
})
