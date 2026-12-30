import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { zhTimeline } from './i18n/zh/timeline.js'
import { zhV1Editing } from './i18n/zh/v1Editing.js'
import {
  classifyTrackDisplayKind,
  getTrackKindLabelKey,
  getTrackKindShortKey,
  isDefaultTrackName,
  resolveTrackSourcePatchKind,
} from './track-display-kind.js'

const CLIENT_DIR = dirname(fileURLToPath(import.meta.url))
const EDITOR_DIR = join(CLIENT_DIR, 'openreel', 'web', 'components', 'editor')
const TRACK_HEADER_CSS_PATH = join(CLIENT_DIR, 'theme', 'track-header.css')
const APPLE_HIG_CSS_PATH = join(CLIENT_DIR, 'theme', 'apple-hig.css')
const TRACK_HEADER_TSX_PATH = join(EDITOR_DIR, 'timeline', 'TrackHeader.tsx')
const TRACK_BADGE_TS_PATH = join(EDITOR_DIR, 'timeline', 'track-badge.ts')
const TIMELINE_TSX_PATH = join(EDITOR_DIR, 'Timeline.tsx')
const PREVIEW_TSX_PATH = join(EDITOR_DIR, 'Preview.tsx')
const STUDIO_TAB_PATH = join(CLIENT_DIR, 'OpenReelStudioTab.jsx')
const CLIP_STAGE_PATH = join(CLIENT_DIR, 'ClipStage.jsx')
const ALLOWLIST_PATH = join(CLIENT_DIR, '..', '..', '..', '..', 'scripts', 'dsw-token-allowlist.json')

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
}

function loadAllowlistSet() {
  const data = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'))
  const tokens = Array.isArray(data.source?.tokens) ? data.source.tokens : []
  return new Set(tokens.filter((item) => typeof item === 'string' && item.startsWith('--dsw-')))
}

test('classifyTrackDisplayKind resolves video, audio, text, image, graphics, roles, and standard tracks', () => {
  // Explicit roles override generic track.type
  assert.equal(classifyTrackDisplayKind({ type: 'video', role: 'captions' }), 'text')
  assert.equal(getTrackKindLabelKey('text', 'captions'), 'Caption Track')
  assert.equal(classifyTrackDisplayKind({ type: 'video', role: 'dialogue' }), 'audio')
  assert.equal(classifyTrackDisplayKind({ type: 'video', role: 'music' }), 'audio')
  assert.equal(classifyTrackDisplayKind({ type: 'video', role: 'effects' }), 'audio')
  assert.equal(classifyTrackDisplayKind({ type: 'video', role: 'ambience' }), 'audio')

  // Explicit legacy track types
  assert.equal(classifyTrackDisplayKind({ type: 'audio' }), 'audio')
  assert.equal(classifyTrackDisplayKind({ type: 'text' }), 'text')
  assert.equal(classifyTrackDisplayKind({ type: 'image' }), 'image')
  assert.equal(classifyTrackDisplayKind({ type: 'graphics' }), 'graphics')

  // Standard video track inferred from items
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'text' }], hasVisual: true, hasAudio: false }), 'text')
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'media', mediaItem: { type: 'audio' } }], hasVisual: false, hasAudio: true }), 'audio')
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'media', mediaItem: { type: 'image' } }], hasVisual: true, hasAudio: false }), 'image')
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'shape' }], hasVisual: true, hasAudio: false }), 'graphics')
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'svg' }], hasVisual: true, hasAudio: false }), 'graphics')
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'sticker' }], hasVisual: true, hasAudio: false }), 'graphics')
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'motion' }], hasVisual: true, hasAudio: false }), 'graphics')
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [{ kind: 'adjustment' }], hasVisual: true, hasAudio: false }), 'graphics')

  // Mixed visual track falls back to video
  assert.equal(
    classifyTrackDisplayKind({
      type: 'video',
      items: [{ kind: 'media', mediaItem: { type: 'image' } }, { kind: 'text' }],
      hasVisual: true,
      hasAudio: false,
    }),
    'video',
  )
  assert.equal(classifyTrackDisplayKind({ type: 'video', items: [], hasVisual: false, hasAudio: false }), 'video')

  // Label keys and short keys align with dictionary entries
  assert.equal(getTrackKindLabelKey('video'), 'Video Track')
  assert.equal(getTrackKindLabelKey('audio'), 'Audio Track')
  assert.equal(getTrackKindLabelKey('text'), 'Text Track')
  assert.equal(getTrackKindLabelKey('image'), 'Image Track')
  assert.equal(getTrackKindLabelKey('graphics'), 'Graphics Track')
  assert.equal(getTrackKindShortKey('video'), 'Video')
  assert.equal(getTrackKindShortKey('audio'), 'Audio')
  assert.equal(getTrackKindShortKey('text'), 'Text')
  assert.equal(getTrackKindShortKey('text', 'captions'), 'Captions')
  assert.equal(getTrackKindShortKey('image'), 'Image')
  assert.equal(getTrackKindShortKey('graphics'), 'Graphics')

  // Default track name normalization covers English, role defaults, and localized Chinese defaults
  for (const name of [
    '',
    '  ',
    'Video 1',
    'Audio 2',
    'Text',
    'Image 3',
    'Graphics',
    'Track 4',
    'Caption',
    'Captions',
    'Dialogue',
    'Music 2',
    'Effects',
    'Effect 1',
    'FX',
    'Ambience',
    'Title',
    'Titles',
    '视频',
    '视频 1',
    '音频 2',
    '文字',
    '文本 1',
    '字幕 2',
    '图片',
    '图形 1',
    '轨道 3',
    '对白',
    '音乐 1',
    '音效',
    '环境音',
    '标题',
  ]) {
    assert.equal(isDefaultTrackName(name), true, `Expected default track name: ${JSON.stringify(name)}`)
  }
  for (const custom of ['Main', 'B-roll', '片头配音', 'Intro Voiceover', 'Track Intro']) {
    assert.equal(isDefaultTrackName(custom), false, `Expected custom track name to be preserved: ${JSON.stringify(custom)}`)
  }

  // Source-patch kind stays aligned with both underlying track type and displayed kind
  assert.equal(resolveTrackSourcePatchKind('video', 'video'), 'video')
  assert.equal(resolveTrackSourcePatchKind('image', 'image'), 'video')
  assert.equal(resolveTrackSourcePatchKind('video', 'image'), 'video')
  assert.equal(resolveTrackSourcePatchKind('audio', 'audio'), 'audio')
  assert.equal(resolveTrackSourcePatchKind('video', 'audio'), null)
  assert.equal(resolveTrackSourcePatchKind('video', 'text'), null)
  assert.equal(resolveTrackSourcePatchKind('video', 'graphics'), null)
  assert.equal(resolveTrackSourcePatchKind('text', 'text'), null)
  assert.equal(resolveTrackSourcePatchKind('graphics', 'graphics'), null)

  // Vendor bridge track-badge.ts delegates directly to classifyTrackDisplayKind
  const badgeSrc = stripComments(readFileSync(TRACK_BADGE_TS_PATH, 'utf8'))
  assert.match(badgeSrc, /from "\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/track-display-kind\.js"/)
  assert.match(badgeSrc, /classifyTrackDisplayKind\(\{/)
  assert.match(badgeSrc, /isDefaultTrackName/)
  assert.match(badgeSrc, /resolveTrackSourcePatchKind/)
  assert.match(badgeSrc, /items:\s*getTrackItems\(project,\s*track\.id\)/)
  assert.match(badgeSrc, /hasVisual:\s*trackHasVisualItems\(project,\s*track\.id\)/)
  assert.match(badgeSrc, /hasAudio:\s*trackHasAudioItems\(project,\s*track\.id\)/)
})

test('track-header.css scopes every selector under .openreel-studio-root with semantic tokens only', () => {
  const rawCss = readFileSync(TRACK_HEADER_CSS_PATH, 'utf8')
  const ast = postcss.parse(rawCss, { from: TRACK_HEADER_CSS_PATH })
  const allowlist = loadAllowlistSet()

  const declsBySelector = new Map()
  let hasCoarsePointerRule = false
  let hasReducedMotionRule = false
  ast.walkAtRules('media', (rule) => {
    if (/hover:\s*none/i.test(rule.params) && /pointer:\s*coarse/i.test(rule.params)) {
      hasCoarsePointerRule = true
    }
    if (/prefers-reduced-motion\s*:\s*reduce/i.test(rule.params)) {
      hasReducedMotionRule = true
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
        `Unexpected bare color literal in ${decl.prop}: ${decl.value}`,
      )
      assert.notEqual(decl.prop, 'backdrop-filter', 'Track delete popover must not use backdrop-filter')
      assert.equal(decl.prop === 'transition' && /\ball\b/i.test(decl.value), false, 'Must not use transition: all')
      for (const match of decl.value.matchAll(/--dsw-[a-z0-9-]+/gi)) {
        assert.equal(allowlist.has(match.at(0)), true, `Unknown DSW token in track-header.css: ${match.at(0)}`)
      }
      for (const sel of rule.selectors) {
        const bucket = declsBySelector.get(sel) ?? new Map()
        bucket.set(decl.prop, decl.value)
        declsBySelector.set(sel, bucket)
      }
    })
  })

  assert.equal(hasCoarsePointerRule, true, 'Must keep compact button layout on coarse touch pointers with ::after hit zone')
  assert.equal(hasReducedMotionRule, true, 'Must define prefers-reduced-motion fallback')

  const popDecls = declsBySelector.get('.openreel-studio-root .clip-track-delete-popover')
  assert.ok(popDecls?.get('background'), 'Delete confirm popover must declare opaque background token')
  assert.notEqual(popDecls.get('background'), 'transparent')

  const simpleBtnDecls = declsBySelector.get(
    '.openreel-studio-root[data-clip-ui-mode="simple"] .editor-shell:not(.editor-compact) .workspace-track-controls > button.clip-track-action-btn',
  )
  assert.equal(simpleBtnDecls?.get('width'), '22px')
  assert.equal(simpleBtnDecls?.get('height'), '22px')

  const compactBtnDecls = declsBySelector.get(
    '.openreel-studio-root .editor-shell.editor-compact .workspace-track-controls > button.clip-track-action-btn',
  )
  assert.equal(compactBtnDecls?.get('width'), '22px')
  assert.equal(compactBtnDecls?.get('height'), '22px')

  const proBtnDecls = declsBySelector.get(
    '.openreel-studio-root[data-clip-ui-mode="pro"] .editor-shell:not(.editor-compact) .workspace-track-controls > button',
  )
  assert.equal(proBtnDecls?.get('width'), '18px')
  assert.equal(proBtnDecls?.get('height'), '18px')

  const renamingControlsDecls = declsBySelector.get(
    '.openreel-studio-root .workspace-track-header[data-renaming="true"] .workspace-track-controls:not([hidden])',
  )
  assert.equal(renamingControlsDecls?.get('display'), 'none')

  const labelDecls = declsBySelector.get(
    '.openreel-studio-root .editor-shell:not(.editor-compact) .workspace-track-label',
  )
  assert.equal(labelDecls?.get('min-width'), '0', 'Desktop track label must override reference-workspace min-width: auto')

  const dividerDecls = declsBySelector.get(
    '.openreel-studio-root .editor-shell:not(.editor-compact) .workspace-track-header[data-audio-divider="true"]',
  )
  assert.match(dividerDecls?.get('box-shadow') ?? '', /--dsw-alias-border-l2/, 'Audio divider must override hardcoded #1f2024 inset shadow')

  // apple-hig.css (loaded after track-header.css) must keep badge transparent, icon-only, and anchor ::before
  const appleAst = postcss.parse(readFileSync(APPLE_HIG_CSS_PATH, 'utf8'), { from: APPLE_HIG_CSS_PATH })
  let appleBadgeBg = null
  let appleBadgePadding = null
  let appleHeaderPosition = null
  appleAst.walkRules((rule) => {
    if (rule.selectors.includes('.openreel-studio-root .workspace-track-header')) {
      rule.walkDecls((decl) => {
        if (decl.prop === 'position') appleHeaderPosition = decl.value
      })
    }
    if (rule.selectors.includes('.openreel-studio-root .workspace-track-badge')) {
      rule.walkDecls((decl) => {
        if (decl.prop === 'background') appleBadgeBg = decl.value
        if (decl.prop === 'padding') appleBadgePadding = decl.value
      })
    }
  })
  assert.equal(appleHeaderPosition, 'relative', 'apple-hig.css must declare position: relative on .workspace-track-header')
  assert.equal(appleBadgeBg, 'transparent', 'apple-hig.css must keep .workspace-track-badge transparent')
  assert.equal(appleBadgePadding, '0', 'apple-hig.css must remove pill padding from .workspace-track-badge')
})

test('Standalone and Canvas entries load theme/track-header.css between media-gallery-card and simple-mode', () => {
  for (const entryPath of [STUDIO_TAB_PATH, CLIP_STAGE_PATH]) {
    const src = readFileSync(entryPath, 'utf8')
    const galleryIdx = src.indexOf('./theme/media-gallery-card.css')
    const trackIdx = src.indexOf('./theme/track-header.css')
    const simpleIdx = src.indexOf('./simple-mode/simple-mode.css')
    assert.ok(galleryIdx !== -1 && trackIdx !== -1 && simpleIdx !== -1, `${entryPath} missing stylesheet imports`)
    assert.ok(trackIdx > galleryIdx && simpleIdx > trackIdx, `${entryPath} must import track-header.css between media-gallery-card and simple-mode`)
  }
})

test('TrackHeader hides permanent track name while keeping rename input, unified video/audio mute, Eye visibility, and safe delete button', () => {
  const src = stripComments(readFileSync(TRACK_HEADER_TSX_PATH, 'utf8'))

  // No permanent .workspace-track-name text span or V1/A1 badge text rendered
  assert.doesNotMatch(src, /workspace-track-name/)
  assert.doesNotMatch(src, />\s*\{badge\}\s*</)
  assert.match(src, /data-testid="track-type-badge"/)
  assert.match(src, /resolveTrackDisplayKind\(project,\s*track\)/)
  assert.match(src, /const\s+rawTargetKind\s*=\s*track\.type\s*===\s*"audio"\s*\?\s*"audio"\s*:\s*track\.type\s*===\s*"video"\s*\|\|\s*track\.type\s*===\s*"image"\s*\?\s*"video"\s*:\s*null/)
  assert.match(src, /const\s+patchKind\s*=\s*resolveTrackSourcePatchKind\(track\.type,\s*displayKind\)/)
  assert.match(src, /const\s+showSourcePatchButton\s*=\s*rawTargetKind\s*!==\s*null\s*&&\s*\(patchKind\s*!==\s*null\s*\|\|\s*isTarget\)/)
  assert.match(src, /getTrackKindShortKey\(displayKind,\s*track\.role\)/)
  assert.match(src, /isDefaultTrackName\(track\.name\)/)
  assert.match(src, /SquarePlay[\s\S]*Music[\s\S]*Type[\s\S]*Image[\s\S]*Shapes/)

  // Inline rename input stays intact when renaming from context menu
  assert.match(src, /isRenaming\s*\?\s*\(\s*<Input/)

  // No compact overflow dropdown or hidden={compact} hiding core switches
  assert.doesNotMatch(src, /MoreHorizontal/)
  assert.doesNotMatch(src, /hidden=\{compact\}/)

  // Always-visible icon Lock control replaces text "L" and removes pro-only gating
  assert.match(src, /\bLock\b[\s\S]*\bLockOpen\b/)
  assert.match(src, /data-testid="track-lock-btn"/)
  assert.match(src, /data-track-action="lock"/)
  assert.doesNotMatch(src, />\s*L\s*<\/span>/)
  const lockBlockMatch = src.match(/data-testid="track-lock-btn"[\s\S]{0,400}/)
  assert.ok(lockBlockMatch, 'Missing track-lock-btn block')
  assert.equal(lockBlockMatch[0].includes('data-clip-pro-only'), false, 'Lock button must never be hidden as pro-only')

  // Unified icon imports
  assert.match(src, /\bEye\b[\s\S]*\bEyeOff\b[\s\S]*\bVolume2\b[\s\S]*\bVolumeX\b/)
  assert.match(src, /\bPopover\b[\s\S]*\bPopoverTrigger\b[\s\S]*\bPopoverContent\b/)
  // Unified Eye / EyeOff visual visibility button instead of glyph circle
  assert.doesNotMatch(src, />[○◉]</)
  assert.match(src, /data-testid="track-hide-btn"/)
  // Video & audio tracks both expose mute control
  assert.match(src, /const\s+canMute\s*=\s*displayKind\s*===\s*"audio"\s*\|\|\s*displayKind\s*===\s*"video"\s*\|\|\s*track\.type\s*===\s*"audio"\s*\|\|\s*isAudio/)
  assert.match(src, /data-testid="track-mute-btn"/)
  assert.match(src, /data-track-action="mute"/)
  assert.match(src, /clip-track-action-spacer/)
  // Delete button with locked guard, empty-track direct delete, and non-empty popover confirm
  assert.match(src, /if\s*\(track\.locked\)\s*return/)
  assert.match(src, /data-testid="track-delete-btn"/)
  assert.match(src, /data-testid="track-delete-confirm-popover"/)
  assert.match(src, /data-testid="track-delete-confirm-cancel"/)
  assert.match(src, /data-testid="track-delete-confirm-submit"/)
})

test('Timeline.tsx uses compact 132px, desktop Simple 144px, and desktop Pro 180px header widths', () => {
  const src = readFileSync(TIMELINE_TSX_PATH, 'utf8')
  assert.match(src, /useClipUiMode/)
  assert.match(src, /const\s+headerWidth\s*=\s*phone\s*\?\s*0\s*:\s*compact\s*\?\s*132\s*:\s*uiMode\s*===\s*"pro"\s*\?\s*180\s*:\s*144/)
})

test('Preview.tsx syncs track mute/hidden/solo changes immediately into active RealtimeAudioGraph', () => {
  const src = readFileSync(PREVIEW_TSX_PATH, 'utf8')
  assert.match(
    src,
    /timelineTracksRef\.current\s*=\s*timelineTracks;\s*if\s*\(audioGraphRef\.current\)\s*\{\s*audioGraphRef\.current\.syncTrackStates\(/,
  )
})

test('Track header Chinese translations stay localized without middle dot separators', () => {
  const required = [
    ['Delete {0} track?', zhTimeline['Delete {0} track?']],
    ['This removes {0} clip on this track. You can undo with Cmd+Z.', zhTimeline['This removes {0} clip on this track. You can undo with Cmd+Z.']],
    ['This removes {0} clips on this track. You can undo with Cmd+Z.', zhTimeline['This removes {0} clips on this track. You can undo with Cmd+Z.']],
    ['Unlock track to delete', zhTimeline['Unlock track to delete']],
    ['Delete Track', zhTimeline['Delete Track']],
    ['Mute track', zhTimeline['Mute track']],
    ['Unmute track', zhTimeline['Unmute track']],
    ['Unmute {0}', zhV1Editing['Unmute {0}']],
    ['Lock track', zhV1Editing['Lock track']],
    ['Unlock track', zhV1Editing['Unlock track']],
    ['Target {0}', zhV1Editing['Target {0}']],
    ['Target or untarget the selected track (V1/A1 style)', zhV1Editing['Target or untarget the selected track (V1/A1 style)']],
    ['Target this track for Extract, Lift, Add Edit and Paste (Shift+T)', zhV1Editing['Target this track for Extract, Lift, Add Edit and Paste (Shift+T)']],
    ['Track Target (Shift+T)', zhV1Editing['Track Target (Shift+T)']],
    ['Track target {0}', zhV1Editing['Track target {0}']],
    ['Track targeted: Extract, Lift, Add Edit and Paste act on it. Click to untarget (Shift+T)', zhV1Editing['Track targeted: Extract, Lift, Add Edit and Paste act on it. Click to untarget (Shift+T)']],
    ['Untarget {0}', zhV1Editing['Untarget {0}']],
    ['Untarget track', zhV1Editing['Untarget track']],
  ]
  for (const [key, val] of required) {
    assert.equal(typeof val, 'string', `Missing translation for ${key}`)
    assert.ok(val.length > 0, `Empty translation for ${key}`)
    assert.equal(val.includes('·'), false, `Translation for ${key} must not contain middle dot`)
    if (key.includes('{0}')) {
      assert.equal(val.includes('{0}'), true, `Translation for ${key} must preserve {0} placeholder`)
    }
    for (const awkward of ['瞄准', '轨迹目标', '未目标', '非目标轨道']) {
      assert.equal(val.includes(awkward), false, `Translation for ${key} must not contain awkward term ${awkward}`)
    }
  }
  assert.equal(zhV1Editing['Unmute {0}'].includes('释放'), false, 'Unmute {0} must use natural Chinese copy')
  assert.equal(zhV1Editing['Lock track'], '锁定轨道')
  assert.equal(zhV1Editing['Unlock track'], '解锁轨道')
  assert.equal(zhV1Editing['Track Target (Shift+T)'], '设为目标轨道 (Shift+T)')
  assert.equal(zhV1Editing['Track target {0}'], '切换目标轨道：{0}')
})
