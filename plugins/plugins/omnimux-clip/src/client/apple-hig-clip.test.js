import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'

const CLIENT_DIR = dirname(fileURLToPath(import.meta.url))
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
  assert.match(css, /--bg-elev:\s*var\(--dsw-specific-menu,/)
  assert.match(css, /--track-bg:\s*var\(--dsw-specific-sidebar-fill,/)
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
