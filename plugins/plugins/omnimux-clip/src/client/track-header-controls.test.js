import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { zhTimeline } from './i18n/zh/timeline.js'
import { zhV1Editing } from './i18n/zh/v1Editing.js'

const CLIENT_DIR = dirname(fileURLToPath(import.meta.url))
const EDITOR_DIR = join(CLIENT_DIR, 'openreel', 'web', 'components', 'editor')
const TRACK_HEADER_CSS_PATH = join(CLIENT_DIR, 'theme', 'track-header.css')
const TRACK_HEADER_TSX_PATH = join(EDITOR_DIR, 'timeline', 'TrackHeader.tsx')
const PREVIEW_TSX_PATH = join(EDITOR_DIR, 'Preview.tsx')
const STUDIO_TAB_PATH = join(CLIENT_DIR, 'OpenReelStudioTab.jsx')
const CLIP_STAGE_PATH = join(CLIENT_DIR, 'ClipStage.jsx')

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
}

test('track-header.css scopes every selector under .openreel-studio-root with semantic tokens only', () => {
  const rawCss = readFileSync(TRACK_HEADER_CSS_PATH, 'utf8')
  const ast = postcss.parse(rawCss, { from: TRACK_HEADER_CSS_PATH })

  const declsBySelector = new Map()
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
      for (const sel of rule.selectors) {
        const bucket = declsBySelector.get(sel) ?? new Map()
        bucket.set(decl.prop, decl.value)
        declsBySelector.set(sel, bucket)
      }
    })
  })

  const popDecls = declsBySelector.get('.openreel-studio-root .clip-track-delete-popover')
  assert.ok(popDecls?.get('background'), 'Delete confirm popover must declare opaque background token')
  assert.notEqual(popDecls.get('background'), 'transparent')

  const simpleBtnDecls = declsBySelector.get(
    '.openreel-studio-root[data-clip-ui-mode="simple"] .editor-shell:not(.editor-compact) .workspace-track-controls > button.clip-track-action-btn',
  )
  assert.equal(simpleBtnDecls?.get('width'), '26px')
  assert.equal(simpleBtnDecls?.get('height'), '26px')

  const proBtnDecls = declsBySelector.get(
    '.openreel-studio-root[data-clip-ui-mode="pro"] .editor-shell:not(.editor-compact) .workspace-track-controls > button',
  )
  assert.equal(proBtnDecls?.get('width'), '18px')
  assert.equal(proBtnDecls?.get('height'), '18px')

  const renamingControlsDecls = declsBySelector.get(
    '.openreel-studio-root .editor-shell:not(.editor-compact) .workspace-track-header[data-renaming="true"] .workspace-track-controls:not([hidden])',
  )
  assert.equal(renamingControlsDecls?.get('display'), 'none')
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

  // No permanent .workspace-track-name text span rendered
  assert.doesNotMatch(src, /workspace-track-name/)
  // Inline rename input stays intact when renaming from context menu
  assert.match(src, /isRenaming\s*\?\s*\(\s*<Input/)
  // Unified icon imports
  assert.match(src, /\bEye\b[\s\S]*\bEyeOff\b[\s\S]*\bVolume2\b[\s\S]*\bVolumeX\b/)
  assert.match(src, /\bPopover\b[\s\S]*\bPopoverTrigger\b[\s\S]*\bPopoverContent\b/)
  // Unified Eye / EyeOff visual visibility button instead of glyph circle
  assert.doesNotMatch(src, />[○◉]</)
  assert.match(src, /data-testid="track-hide-btn"/)
  // Video & audio tracks both expose mute control
  assert.match(src, /const\s+canMute\s*=\s*track\.type\s*===\s*"audio"\s*\|\|\s*track\.type\s*===\s*"video"\s*\|\|\s*isAudio/)
  assert.match(src, /data-testid="track-mute-btn"/)
  assert.match(src, /data-track-action="mute"/)
  // Delete button with locked guard, empty-track direct delete, and non-empty popover confirm
  assert.match(src, /if\s*\(track\.locked\)\s*return/)
  assert.match(src, /data-testid="track-delete-btn"/)
  assert.match(src, /data-testid="track-delete-confirm-popover"/)
  assert.match(src, /data-testid="track-delete-confirm-cancel"/)
  assert.match(src, /data-testid="track-delete-confirm-submit"/)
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
  ]
  for (const [key, val] of required) {
    assert.equal(typeof val, 'string', `Missing translation for ${key}`)
    assert.ok(val.length > 0, `Empty translation for ${key}`)
    assert.equal(val.includes('·'), false, `Translation for ${key} must not contain middle dot`)
  }
  assert.equal(zhV1Editing['Unmute {0}'].includes('释放'), false, 'Unmute {0} must use natural Chinese copy')
})
