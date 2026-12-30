import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { readHostNonFullscreenSplit } from './useHostNonFullscreenSplit.js'
import { splitShortcutLabel } from './theme/splitShortcutLabel.js'

const CLIENT_DIR = dirname(fileURLToPath(import.meta.url))
const OPENREEL_UI_DIR = join(CLIENT_DIR, 'openreel', 'ui')
const EDITOR_DIR = join(CLIENT_DIR, 'openreel', 'web', 'components', 'editor')
const APPLE_CSS_PATH = join(CLIENT_DIR, 'theme', 'apple-hig.css')
const STUDIO_TAB_PATH = join(CLIENT_DIR, 'OpenReelStudioTab.jsx')
const CLIP_STAGE_PATH = join(CLIENT_DIR, 'ClipStage.jsx')
const ALLOWLIST_PATH = join(CLIENT_DIR, '..', '..', '..', '..', 'scripts', 'dsw-token-allowlist.json')

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

function loadAllowlistSet() {
  const data = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'))
  const tokens = Array.isArray(data.source?.tokens) ? data.source.tokens : []
  return new Set(tokens.filter((item) => typeof item === 'string' && item.startsWith('--dsw-')))
}

test('apple-hig.css stays scoped, token-only, free of backdrop-filter and transition: all, and defines reduced-motion fallback', () => {
  const rawCss = readFileSync(APPLE_CSS_PATH, 'utf8')
  const ast = postcss.parse(rawCss, { from: APPLE_CSS_PATH })
  const allowlist = loadAllowlistSet()

  let hasReducedMotion = false
  let roundCornerCount = 0
  let transitionAllCount = 0
  let backdropFilterCount = 0

  ast.walkAtRules('media', (rule) => {
    if (/prefers-reduced-motion\s*:\s*reduce/.test(rule.params)) {
      hasReducedMotion = true
    }
  })

  ast.walkRules((rule) => {
    for (const sel of rule.selectors) {
      assert.match(sel, /^\.openreel-studio-root\b/, `Expected .openreel-studio-root scope: ${sel}`)
    }
    rule.walkDecls((decl) => {
      assert.equal(
        /#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\(/i.test(decl.value),
        false,
        `Bare color literal forbidden in ${decl.prop}: ${decl.value}`,
      )
      if (/^(?:-webkit-)?backdrop-filter$/i.test(decl.prop)) backdropFilterCount += 1
      if (decl.prop === 'transition' && /\ball\b/i.test(decl.value)) transitionAllCount += 1
      if (decl.prop === 'corner-shape' && decl.value.trim() === 'round') roundCornerCount += 1

      for (const match of decl.value.matchAll(/--dsw-[a-z0-9-]+/gi)) {
        const token = match[0]
        assert.equal(allowlist.has(token), true, `Unknown DSW token in apple-hig.css: ${token}`)
      }
    })
  })

  assert.equal(backdropFilterCount, 0, 'apple-hig.css must not use backdrop-filter')
  assert.equal(transitionAllCount, 0, 'apple-hig.css must not use transition: all')
  assert.equal(hasReducedMotion, true, 'apple-hig.css must provide prefers-reduced-motion fallback')
  assert.ok(roundCornerCount >= 6, `Expected circular/pill controls to pair corner-shape: round, got ${roundCornerCount}`)
})

test('Standalone and Canvas entries load theme/apple-hig.css strictly between simple-mode.css and agent-presence.css', () => {
  for (const entryPath of [STUDIO_TAB_PATH, CLIP_STAGE_PATH]) {
    const src = readFileSync(entryPath, 'utf8')
    const simpleIdx = src.indexOf('./simple-mode/simple-mode.css')
    const higIdx = src.indexOf('./theme/apple-hig.css')
    const presenceIdx = src.indexOf('./presence/agent-presence.css')
    assert.ok(simpleIdx !== -1 && higIdx !== -1 && presenceIdx !== -1, `${entryPath} missing stylesheet imports`)
    assert.ok(higIdx > simpleIdx && presenceIdx > higIdx, `${entryPath} must import apple-hig.css between simple-mode.css and agent-presence.css`)
  }
})

test('Minimal declarative vendor seams eliminate 4-column gap, middle dots, and blue-header image clip mismatch', () => {
  const editorIfc = stripComments(readFileSync(join(EDITOR_DIR, 'EditorInterface.tsx'), 'utf8'))
  const responsiveCss = stripComments(readFileSync(join(EDITOR_DIR, 'editor-responsive.css'), 'utf8'))
  const toolbar = stripComments(readFileSync(join(EDITOR_DIR, 'Toolbar.tsx'), 'utf8'))
  const transport = stripComments(readFileSync(join(EDITOR_DIR, 'PreviewTransportControls.tsx'), 'utf8'))
  const timeline = stripComments(readFileSync(join(EDITOR_DIR, 'Timeline.tsx'), 'utf8'))
  const range = stripComments(readFileSync(join(EDITOR_DIR, 'timeline', 'TimelineRange.tsx'), 'utf8'))
  const ruler = stripComments(readFileSync(join(EDITOR_DIR, 'timeline', 'TimeRuler.tsx'), 'utf8'))
  const marker = stripComments(readFileSync(join(EDITOR_DIR, 'timeline', 'MarkerIndicator.tsx'), 'utf8'))
  const tx = stripComments(readFileSync(join(EDITOR_DIR, 'timeline', 'TransitionHandle.tsx'), 'utf8'))
  const clip = stripComments(readFileSync(join(EDITOR_DIR, 'timeline', 'ClipComponent.tsx'), 'utf8'))
  const playhead = stripComments(readFileSync(join(EDITOR_DIR, 'timeline', 'Playhead.tsx'), 'utf8'))

  assert.match(editorIfc, /editor-workspace-tabs-track/)
  assert.match(editorIfc, /\bFilm\b[\s\S]*\bFolderOpen\b[\s\S]*\bSlidersHorizontal\b/)
  assert.equal(/repeat\(4,\s*minmax\(0,\s*1fr\)\)/.test(responsiveCss), false, 'editor-responsive.css must not declare 4 columns for 3 tabs')
  assert.match(responsiveCss, /repeat\(3,\s*minmax\(0,\s*1fr\)\)/)

  assert.equal(toolbar.includes('·'), false, 'Toolbar.tsx must not use middle dot separator')
  assert.match(transport, /data-play-state=\{playing \? "playing" : "paused"\}/)
  assert.match(timeline, /workspace-timeline-zoom-group/)
  assert.equal(timeline.includes('tracks ·'), false, 'Timeline.tsx summary must not use middle dot separator')

  assert.equal(range.includes('· Out'), false, 'TimelineRange.tsx must not render inline middle dot Out label')
  assert.match(range, /workspace-timeline-range-lines/)
  assert.match(range, /workspace-timeline-range-row/)

  assert.match(ruler, /data-ruler-tick=\{tick\.isMajor \? "major" : "minor"\}/)
  assert.match(marker, /data-marker-strip-pill/)
  assert.match(marker, /data-marker-guide/)
  assert.match(marker, /"--marker-color":\s*marker\.color/)

  assert.match(tx, /data-has-transition=\{transition \? "true" : undefined\}/)
  assert.match(tx, /data-transition-active=\{isActive \? "true" : undefined\}/)

  assert.match(clip, /background:\s*isImage\s*\?\s*"var\(--c-text\)"\s*:\s*"var\(--c-video\)"/)
  assert.match(playhead, /workspace-playhead-cap/)
  assert.match(playhead, /workspace-playhead-line/)
})

test('dsw-map.css upgrades light-mode surfaces to card-fill and module-platform without hardcoded hex leaks', () => {
  const css = readFileSync(join(CLIENT_DIR, 'theme', 'dsw-map.css'), 'utf8')
  const allowlist = loadAllowlistSet()
  assert.match(css, /--bg-1:\s*var\(--dsw-alias-card-fill,/)
  assert.match(css, /--bg-2:\s*var\(--dsw-alias-bg-module-platform,/)
  assert.match(css, /--bg-elev:\s*var\(--dsw-alias-bg-layer-2,/)
  assert.match(css, /--track-bg:\s*var\(--dsw-specific-sidebar-fill,/)
  for (const rel of ['theme/dsw-map.css', 'theme/apple-hig.css', 'live/editor-seat.css']) {
    const fileCss = readFileSync(join(CLIENT_DIR, rel), 'utf8')
    assert.doesNotMatch(fileCss, /--dsw-specific-menu|--dsw-menu-surface-fill/, `${rel} must not use bare translucent menu tokens`)
  }
  for (const match of css.matchAll(/--dsw-[a-z0-9-]+/gi)) {
    const token = match[0]
    assert.equal(allowlist.has(token), true, `Unknown DSW token in dsw-map.css: ${token}`)
  }
})

test('apple-hig.css hides idle transition handles by default without gating on hover:hover, restoring 0.7 on coarse touch', () => {
  const rawCss = readFileSync(APPLE_CSS_PATH, 'utf8')
  const ast = postcss.parse(rawCss, { from: APPLE_CSS_PATH })
  let defaultHidden = false
  let hoverHoverWrapped = false
  let coarseTouchVisible = false

  ast.walkRules((rule) => {
    const isIdleTx = rule.selectors.some((sel) =>
      sel.includes('[data-timeline-transition]:not([data-has-transition="true"]):not([data-transition-active="true"])')
      && !sel.includes(':hover'),
    )
    if (!isIdleTx) return
    const hasOpacityZero = rule.nodes.some((n) => n.type === 'decl' && n.prop === 'opacity' && n.value.trim() === '0')
    const hasOpacityCoarse = rule.nodes.some((n) => n.type === 'decl' && n.prop === 'opacity' && n.value.trim() === '0.7')
    const parent = rule.parent
    if (parent && parent.type === 'atrule' && parent.name === 'media') {
      if (/hover\s*:\s*hover/i.test(parent.params) && hasOpacityZero) hoverHoverWrapped = true
      if (/hover\s*:\s*none/i.test(parent.params) && /pointer\s*:\s*coarse/i.test(parent.params) && hasOpacityCoarse) {
        coarseTouchVisible = true
      }
    } else if (hasOpacityZero) {
      defaultHidden = true
    }
  })

  assert.equal(hoverHoverWrapped, false, 'idle transition handle hiding must not be gated inside @media (hover: hover)')
  assert.equal(defaultHidden, true, 'idle transition handles must default to opacity: 0 for desktop and headless Chromium')
  assert.equal(coarseTouchVisible, true, 'coarse touch devices must keep idle transition handles visible at opacity: 0.7')
})

test('readHostNonFullscreenSplit distinguishes split non-fullscreen, fullscreen, and closed rightbar', () => {
  const makeDoc = (attrs) => {
    const map = new Map(Object.entries(attrs))
    return {
      documentElement: {
        getAttribute: (name) => map.get(name) ?? null,
      },
    }
  }
  assert.equal(
    readHostNonFullscreenSplit(makeDoc({ 'data-omnimux-rightbar-open': 'true' })),
    true,
  )
  assert.equal(
    readHostNonFullscreenSplit(makeDoc({ 'data-omnimux-rightbar-open': 'true', 'data-omnimux-rightbar-fullscreen': 'false' })),
    true,
  )
  assert.equal(
    readHostNonFullscreenSplit(makeDoc({ 'data-omnimux-rightbar-open': 'true', 'data-omnimux-rightbar-fullscreen': 'true' })),
    false,
  )
  assert.equal(
    readHostNonFullscreenSplit(makeDoc({ 'data-omnimux-rightbar-fullscreen': 'false' })),
    false,
  )
  assert.equal(readHostNonFullscreenSplit(null), false)
})

test('splitShortcutLabel extracts ASCII keyboard shortcuts while preserving Chinese explanatory parentheses', () => {
  assert.deepEqual(splitShortcutLabel('选择工具 (V)'), { title: '选择工具', shortcut: 'V' })
  assert.deepEqual(splitShortcutLabel('撤销 (⌘Z)'), { title: '撤销', shortcut: '⌘Z' })
  assert.deepEqual(splitShortcutLabel('重做 (⇧⌘Z)'), { title: '重做', shortcut: '⇧⌘Z' })
  assert.deepEqual(splitShortcutLabel('跳至开头 (Home)'), { title: '跳至开头', shortcut: 'Home' })
  assert.deepEqual(splitShortcutLabel('播放 (Space)'), { title: '播放', shortcut: 'Space' })
  assert.deepEqual(splitShortcutLabel('删除 (Del)'), { title: '删除', shortcut: 'Del' })
  assert.deepEqual(splitShortcutLabel('波纹删除 (Shift+Del)'), { title: '波纹删除', shortcut: 'Shift+Del' })
  assert.deepEqual(
    splitShortcutLabel('已保存（工程保存在此设备上）'),
    { title: '已保存（工程保存在此设备上）', shortcut: null },
  )
  assert.deepEqual(splitShortcutLabel('AI 剪辑'), { title: 'AI 剪辑', shortcut: null })
})

test('non-fullscreen icon-first & unified ClipTooltip seams avoid clipped data-tip and duplicate native titles', () => {
  const tooltipTsx = stripComments(readFileSync(join(OPENREEL_UI_DIR, 'components', 'tooltip.tsx'), 'utf8'))
  const providersTsx = stripComments(readFileSync(join(CLIENT_DIR, 'openreel', 'web', 'components', 'AppProviders.tsx'), 'utf8'))
  const saveTsx = stripComments(readFileSync(join(EDITOR_DIR, 'WorkspaceSaveStatus.tsx'), 'utf8'))
  const exportTsx = stripComments(readFileSync(join(EDITOR_DIR, 'EditorExportControl.tsx'), 'utf8'))
  const toolbarTsx = stripComments(readFileSync(join(EDITOR_DIR, 'Toolbar.tsx'), 'utf8'))
  const transportTsx = stripComments(readFileSync(join(EDITOR_DIR, 'PreviewTransportControls.tsx'), 'utf8'))
  const previewTsx = stripComments(readFileSync(join(EDITOR_DIR, 'Preview.tsx'), 'utf8'))
  const timelineTsx = stripComments(readFileSync(join(EDITOR_DIR, 'Timeline.tsx'), 'utf8'))
  const editorIfc = stripComments(readFileSync(join(EDITOR_DIR, 'EditorInterface.tsx'), 'utf8'))
  const bridgeTsx = stripComments(readFileSync(join(EDITOR_DIR, 'AssetBridgeControls.tsx'), 'utf8'))
  const drawerJsx = stripComments(readFileSync(join(CLIENT_DIR, 'simple-mode', 'ClipDrawerToggle.jsx'), 'utf8'))
  const aiBtnJsx = stripComments(readFileSync(join(CLIENT_DIR, 'live', 'ClipAiEditButton.jsx'), 'utf8'))
  const recipeTsx = stripComments(readFileSync(join(CLIENT_DIR, 'recipes', 'ClipExportRecipeButton.tsx'), 'utf8'))

  assert.match(tooltipTsx, /EditorRadixPortal/)
  assert.match(tooltipTsx, /collisionPadding\s*=\s*8/)
  assert.match(tooltipTsx, /clip-tooltip-content/)
  assert.match(providersTsx, /delayDuration=\{180\}/)
  assert.match(providersTsx, /skipDelayDuration=\{260\}/)

  assert.match(saveTsx, /workspace-saved-label/)
  assert.match(saveTsx, /data-save-status=\{status\}/)
  assert.equal(/\btitle=/.test(saveTsx), false, 'WorkspaceSaveStatus must not keep duplicate native title')

  assert.match(exportTsx, /workspace-export-label/)
  assert.equal(/\btitle=/.test(exportTsx), false, 'EditorExportControl must not keep duplicate native title')
  assert.match(exportTsx, /aria-label=\{ariaLabel\}/)

  assert.match(toolbarTsx, /workspace-share-label/)
  assert.match(toolbarTsx, /<Archive\b/)
  assert.equal(/workspace-share"[^>]*\btitle=/.test(toolbarTsx), false)

  assert.equal(/\btitle=/.test(transportTsx), false, 'PreviewTransportControls must not keep duplicate native title')
  assert.match(transportTsx, /Play \(Space\)/)
  assert.match(transportTsx, /Pause \(Space\)/)
  const previewToolsMatch = /<div\s+data-preview-tools\b[\s\S]*?<\/div>/.exec(previewTsx)
  assert.ok(previewToolsMatch, 'Preview.tsx must render data-preview-tools container')
  assert.equal(/\btitle=/.test(previewToolsMatch[0]), false, 'data-preview-tools must not keep duplicate native title')

  assert.equal(timelineTsx.includes('data-tip-bottom='), false, 'Timeline must replace clipped data-tip-bottom with ClipTooltip')
  assert.match(timelineTsx, /workspace-track-trigger-label/)

  assert.match(editorIfc, /editor-workspace-tab-label/)
  assert.match(bridgeTsx, /clip-media-import-label/)
  assert.equal(bridgeTsx.includes('<IconButton'), false, 'AssetBridgeControls Record button must avoid double Tooltip from dsh-ui-kit IconButton')
  assert.match(bridgeTsx, /<ClipTooltip[^>]*wrapTrigger/)
  assert.match(timelineTsx, /<ClipTooltip[^>]*wrapTrigger/)

  assert.equal(drawerJsx.includes('<IconButton'), false, 'ClipDrawerToggle must avoid double Tooltip from dsh-ui-kit IconButton')
  assert.equal(/\btitle=/.test(drawerJsx), false)
  assert.equal(/\btitle=/.test(aiBtnJsx), false)
  assert.equal(/\btitle=/.test(recipeTsx), false)

  const clipTooltipSrc = stripComments(readFileSync(join(CLIENT_DIR, 'theme', 'ClipTooltip.jsx'), 'utf8'))
  assert.match(clipTooltipSrc, /data-clip-pro-only=/)
  assert.match(clipTooltipSrc, /clip-tooltip-anchor/)

  const appleCss = readFileSync(APPLE_CSS_PATH, 'utf8')
  const reducedMotionIdx = appleCss.indexOf('@media (prefers-reduced-motion: reduce)')
  assert.ok(reducedMotionIdx >= 0)
  assert.match(appleCss.slice(reducedMotionIdx), /\.clip-tooltip-content\s*\{[^}]*animation:\s*none/)

  const studioSrc = readFileSync(STUDIO_TAB_PATH, 'utf8')
  assert.match(studioSrc, /useHostNonFullscreenSplit/, 'OpenReelStudioTab must track host non-fullscreen split')
  assert.match(studioSrc, /data-clip-non-fullscreen=/, 'OpenReelStudioTab must expose data-clip-non-fullscreen')
  const stageSrc = readFileSync(CLIP_STAGE_PATH, 'utf8')
  assert.equal(/useHostNonFullscreenSplit|data-clip-non-fullscreen=/.test(stageSrc), false, 'ClipStage must rely on container width instead of rightbar state')
})

test('apple-hig.css restores direct-child parity for ClipTooltip wrapper spans', () => {
  const css = stripComments(readFileSync(APPLE_CSS_PATH, 'utf8'))

  assert.match(
    css,
    /\.openreel-studio-root\s+:where\(\.workspace-media-toolbar\s+\.clip-tooltip-anchor\)\s*>\s*\[data-media-action="import"\]\s*\{[^}]*height:\s*30px[^}]*border-radius:\s*7px/s,
    'Import button inside .clip-tooltip-anchor must keep low-specificity 30px height and 7px radius so hover states still win',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.workspace-media-toolbar\s+\[data-media-action="record"\]\s*\{[^}]*width:\s*30px[^}]*height:\s*30px/s,
    'Record button must align to 30px height with search and Import buttons',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-disabled-wrap\s*>\s*button\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/s,
    'Disabled timeline tools inside .clip-tooltip-disabled-wrap must keep 28x28 sizing',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.workspace-timeline-toolbar\s*>\s*button,\s*\.openreel-studio-root\s+\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-disabled-wrap\s*>\s*button,\s*\.openreel-studio-root\s+\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-anchor\s*>\s*button:not\(\.workspace-timeline-track-trigger\)\s*\{[^}]*border-radius:\s*7px/s,
    'Wrapped timeline tools must restore 7px radius without overriding .workspace-timeline-track-trigger pill radius',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.mobile-timeline-options\s+\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-disabled-wrap\s*>\s*button,\s*\.openreel-studio-root\s+\.mobile-timeline-options\s+\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-anchor\s*>\s*button:not\(\.workspace-timeline-track-trigger\)\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/s,
    'Mobile timeline options popover must keep 44x44 touch targets while letting Add track expand for its label',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.mobile-timeline-options\s+\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-anchor\s*>\s*button\.workspace-timeline-track-trigger\s*\{[^}]*min-width:\s*44px[^}]*width:\s*auto[^}]*height:\s*44px/s,
    'Mobile Add track trigger must keep min-width 44px and width auto',
  )

  const reducedMotionIdx = css.indexOf('@media (prefers-reduced-motion: reduce)')
  assert.ok(reducedMotionIdx >= 0)
  const reducedCss = css.slice(reducedMotionIdx)
  assert.match(
    reducedCss,
    /\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-disabled-wrap\s*>\s*button/,
    'Reduced motion rules must cover disabled-wrapped timeline toolbar buttons',
  )
  assert.match(
    reducedCss,
    /\.workspace-timeline-toolbar\s*>\s*\.clip-tooltip-anchor\s*>\s*button:not\(\.workspace-timeline-track-trigger\)/,
    'Reduced motion rules must cover anchor-wrapped timeline toolbar buttons without hitting track trigger',
  )
})

test('ClipExportRecipeButton and ClipAiEditButton use dsh-ui-kit Button leadingIcon without shell-only content wrappers', () => {
  const recipeTsx = stripComments(readFileSync(join(CLIENT_DIR, 'recipes', 'ClipExportRecipeButton.tsx'), 'utf8'))
  const aiBtnJsx = stripComments(readFileSync(join(CLIENT_DIR, 'live', 'ClipAiEditButton.jsx'), 'utf8'))
  const stylesJs = stripComments(readFileSync(join(CLIENT_DIR, 'styles.js'), 'utf8'))
  const appleCss = stripComments(readFileSync(APPLE_CSS_PATH, 'utf8'))

  assert.match(recipeTsx, /<Button[\s\S]*?leadingIcon=\{<BookmarkPlus\b[\s\S]*?>\s*\{compact\s*\?\s*null\s*:/, 'ClipExportRecipeButton must pass BookmarkPlus via leadingIcon and null (not false) in compact mode')
  assert.equal(recipeTsx.includes('omnimux-clip-export-recipe-content'), false)

  assert.match(aiBtnJsx, /leadingIcon=\{<IconSparkleMedium\b/, 'ClipAiEditButton must pass IconSparkleMedium via leadingIcon')
  assert.equal(aiBtnJsx.includes('omnimux-clip-ai-edit-content'), false)

  assert.equal(stylesJs.includes('omnimux-clip-export-recipe-content'), false)
  assert.equal(stylesJs.includes('omnimux-clip-ai-edit-content'), false)
  assert.match(stylesJs, /\.omnimux-clip-stage\s+\.omnimux-clip-ai-edit\s+svg/)
  assert.match(stylesJs, /\.omnimux-clip-stage\s+\.omnimux-clip-ai-edit\s*>\s*span:has\(\.omnimux-clip-ai-edit-label\)/, 'styles.js narrow rule must hide Button label wrapper for phone header')
  assert.match(stylesJs, /\.omnimux-clip-stage\s+\.omnimux-clip-export-recipe\s*>\s*span:has\(\.omnimux-clip-export-recipe-label\)/, 'styles.js narrow rule must hide recipe Button label wrapper for phone header')
  assert.match(stylesJs, /\.omnimux-clip-stage\s+\.editor-shell\s+\.omnimux-clip-ai-edit[\s\S]*?gap:\s*0;\s*justify-content:\s*center;/, 'styles.js narrow rule must reset gap and center icons')

  const topbarBtnBlock = appleCss.match(/\.openreel-studio-root\s+\.editor-shell\s+\.workspace-topbar\s+\.omnimux-clip-ai-edit,\s*\.openreel-studio-root\s+\.editor-shell\s+\.workspace-topbar\s+\.omnimux-clip-export-recipe\s*\{([^}]*)\}/s)
  assert.ok(topbarBtnBlock, 'apple-hig.css must style topbar recipe and AI edit buttons')
  for (const decl of [/display:\s*inline-flex;/, /align-items:\s*center;/, /justify-content:\s*center;/, /gap:\s*5px;/]) {
    assert.match(topbarBtnBlock[1], decl, `apple-hig.css topbar button rule missing ${decl}`)
  }
  assert.match(
    appleCss,
    /\.openreel-studio-root\s+\.editor-shell\s+\.workspace-topbar\s+\.omnimux-clip-ai-edit\s+svg\s*\{[^}]*color:\s*var\(--dsw-alias-brand-primary\);/s,
    'apple-hig.css must color AI Edit icon even outside .omnimux-clip-stage',
  )
  assert.match(appleCss, /\.editor-shell\.editor-compact\s+\.workspace-topbar\s+\.omnimux-clip-ai-edit\s*>\s*span:has\(\.omnimux-clip-ai-edit-label\)/)
  assert.match(appleCss, /\.editor-shell\.editor-compact\s+\.workspace-topbar\s+\.omnimux-clip-export-recipe\s*>\s*span:has\(\.omnimux-clip-export-recipe-label\)/)
})

test('popover.tsx and apple-hig.css clamp popovers inside editor container bounds', () => {
  const popoverPath = join(CLIENT_DIR, 'openreel', 'ui', 'components', 'popover.tsx')
  const popoverSrc = stripComments(readFileSync(popoverPath, 'utf8'))
  assert.match(popoverSrc, /import\s*\{[^}]*\bEditorRadixPortal\b[^}]*\}\s*from\s*["']@openreel\/ui\/lib\/portal-root["']/)
  assert.match(popoverSrc, /import\s*\{[^}]*\buseEditorPortalRoot\b[^}]*\}\s*from\s*["']@openreel\/ui\/lib\/portal-root["']/)
  assert.match(popoverSrc, /collisionPadding\s*=\s*8/)
  const contentMatch = /<PopoverPrimitive\.Content\b[\s\S]*?\/>/.exec(popoverSrc)
  assert.ok(contentMatch, 'popover.tsx must render PopoverPrimitive.Content')
  assert.match(contentMatch[0], /\bcollisionPadding=\{\s*collisionPadding\s*\}/)
  assert.match(contentMatch[0], /\bcollisionBoundary=\{\s*collisionBoundary\s*\?\?\s*\(\s*portal\s*\?\?\s*undefined\s*\)\s*\}/)

  const css = stripComments(readFileSync(APPLE_CSS_PATH, 'utf8'))
  assert.match(
    css,
    /\.openreel-studio-root\s+\[data-radix-popper-content-wrapper\]\s*>\s*\[role="dialog"\]\s*\{[^}]*max-width:\s*calc\(100cqi\s*-\s*24px\)\s*(?:;|\})/s,
    'Base popovers (including left/right side popovers) must clamp max-width to clip-stage width without side-gap crushing',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\[data-radix-popper-content-wrapper\]\s*>\s*\[role="dialog"\]:is\(\[data-side="top"\],\s*\[data-side="bottom"\]\)\s*\{[^}]*max-width:\s*min\(calc\(100cqi\s*-\s*24px\),\s*var\(--radix-popover-content-available-width,\s*calc\(100cqi\s*-\s*24px\)\)\)\s*(?:;|\})/s,
    'Top/bottom popovers must respect both clip-stage width and caller available width',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\[data-radix-popper-content-wrapper\]\s*>\s*\[role="dialog"\]\.bg-popover:not\(\.bg-bg-1\):not\(\.bg-bg-2\):not\(\.clip-track-delete-popover\)\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base,\s*var\(--bg-1\)\)\)\s*(?:;|\})/s,
    'Dark-mode popovers must use opaque --dsw-alias-bg-layer-2 surface instead of translucent menu token',
  )
  assert.match(
    css,
    /\.openreel-studio-root\[data-theme="light"\]\s+\[data-radix-popper-content-wrapper\]\s*>\s*\[role="dialog"\]\.bg-popover:not\(\.bg-bg-1\):not\(\.bg-bg-2\):not\(\.clip-track-delete-popover\)\s*\{[^}]*background:\s*var\(--dsw-alias-bg-base,\s*var\(--bg-1\)\)\s*(?:;|\})/s,
    'Light-mode popovers must use opaque --dsw-alias-bg-base surface',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.workspace-timeline-advanced\s*\{[^}]*max-width:\s*100%\s*(?:;|\})[^}]*max-height:\s*min\(400px,\s*var\(--radix-popover-content-available-height,\s*400px\)\)\s*(?:;|\})/s,
    'Advanced timeline tools container must stay within popover width and available height',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.workspace-timeline-advanced\s*>\s*div\s*\{[^}]*height:\s*auto\s*(?:;|\})[^}]*flex-wrap:\s*wrap\s*(?:;|\})[^}]*border:\s*0\s*(?:;|\})[^}]*background:\s*transparent\s*(?:;|\})/s,
    'Advanced timeline tools inner row must beat Tailwind utility specificity so wrapped rows never clip at 48px',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+:not\(\.mobile-timeline-advanced-popover\)\s*>\s*\.workspace-timeline-advanced\s*>\s*div\s*\{[^}]*gap:\s*8px\s+10px\s*(?:;|\})[^}]*padding:\s*0\s*(?:;|\})/s,
    'Desktop advanced timeline tools inner row must keep mobile gap and padding untouched',
  )
  assert.match(
    css,
    /\.openreel-studio-root\s+\.workspace-timeline-advanced\s+\.ml-auto\s*\{[^}]*margin-left:\s*0\s*(?:;|\})[^}]*flex-wrap:\s*wrap\s*(?:;|\})[^}]*max-width:\s*100%\s*(?:;|\})/s,
    'Advanced timeline tools trailing controls must wrap cleanly in narrow split panes',
  )
})
