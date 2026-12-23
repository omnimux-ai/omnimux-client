import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const clientDir = dirname(fileURLToPath(import.meta.url))
const editorDir = join(clientDir, 'openreel', 'web', 'components', 'editor')
const markerLayoutPath = join(editorDir, 'timeline', 'marker-layout.ts')

async function loadMarkerLayout() {
  const result = await esbuild.build({
    entryPoints: [markerLayoutPath],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  })
  const source = result.outputFiles[0].text
  const url = `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`
  return import(url)
}

function createPrng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function assertLayoutInvariants(markers, layout, options = {}) {
  const maxRows = options.maxRows ?? 3
  if (markers.length === 0) {
    assert.equal(layout.rowCount, 0)
    assert.equal(layout.stripHeight, 0)
    assert.equal(layout.placements.size, 0)
    return
  }

  assert.ok(layout.rowCount >= 1 && layout.rowCount <= maxRows, `rowCount out of bounds: ${layout.rowCount}`)
  assert.ok(layout.stripHeight > 0, 'stripHeight must be positive when markers exist')
  assert.equal(layout.placements.size, markers.length)

  const byRow = new Map()
  for (const marker of markers) {
    const p = layout.placements.get(marker.id)
    assert.ok(p, `missing placement for ${marker.id}`)
    assert.ok(p.left >= 0, `marker ${marker.id} clipped left: ${p.left}`)
    assert.ok(p.row >= 0 && p.row < maxRows, `marker ${marker.id} row out of bounds: ${p.row}`)
    assert.ok(p.width >= 0, `marker ${marker.id} negative width: ${p.width}`)
    assert.ok(p.height > 0, `marker ${marker.id} non-positive height: ${p.height}`)
    assert.ok(p.top >= 0 && p.top + p.height <= layout.stripHeight, `marker ${marker.id} vertical overflow`)
    const list = byRow.get(p.row) ?? []
    list.push(p)
    byRow.set(p.row, list)
  }

  for (const [row, items] of byRow.entries()) {
    items.sort((a, b) => a.left - b.left || a.id.localeCompare(b.id))
    for (let i = 0; i < items.length - 1; i++) {
      const a = items[i]
      const b = items[i + 1]
      assert.ok(
        a.left + a.width <= b.left + 1e-6,
        `row ${row} overlap between ${a.id} [${a.left}, ${a.left + a.width}] and ${b.id} [${b.left}, ${b.left + b.width}]`,
      )
    }
  }
}

test('computeMarkerLabelLayouts satisfies non-overlap and left-clamp invariants across real and seeded samples', async () => {
  const { computeMarkerLabelLayouts } = await loadMarkerLayout()

  // Non-finite marker timestamps are safely skipped instead of breaking sort/bounds
  const nonFinite = [{ id: 'bad-nan', time: Number.NaN, label: 'NaN' }, { id: 'bad-inf', time: Number.POSITIVE_INFINITY, label: 'Inf' }]
  assertLayoutInvariants([], computeMarkerLabelLayouts(nonFinite, { pixelsPerSecond: 32 }))

  // Empty
  assertLayoutInvariants([], computeMarkerLabelLayouts([], { pixelsPerSecond: 32 }))

  // Single at t = 0
  const zeroOnly = [{ id: 'm0', time: 0, label: 'Start marker' }]
  const zeroLayout = computeMarkerLabelLayouts(zeroOnly, { pixelsPerSecond: 32 })
  assertLayoutInvariants(zeroOnly, zeroLayout)
  assert.equal(zeroLayout.placements.get('m0').left, 0)

  // Real dense Chinese marker cluster across zoom presets
  const realCluster = [
    { id: 'm1', time: 0, label: '提问｜小窗看动作，底部看投稿' },
    { id: 'm2', time: 2.7, label: '清屏｜小窗和评论同时退场' },
    { id: 'm3', time: 3.367, label: '重拍｜全屏接睁眼' },
  ]
  for (const pps of [10, 20, 32, 60, 120]) {
    const layout = computeMarkerLabelLayouts(realCluster, { pixelsPerSecond: pps })
    assertLayoutInvariants(realCluster, layout)
  }
  const pps32 = computeMarkerLabelLayouts(realCluster, { pixelsPerSecond: 32 })
  assert.equal(pps32.rowCount, 3, 'dense 3-marker cluster at 32 px/s should stack into 3 non-overlapping rows')

  // Identical timestamp collision beyond maxRows
  const sameTime = Array.from({ length: 5 }, (_, i) => ({
    id: `same-${i}`,
    time: 1.5,
    label: `同点标记-${i}`,
  }))
  const sameLayout = computeMarkerLabelLayouts(sameTime, { pixelsPerSecond: 32, maxRows: 3 })
  assertLayoutInvariants(sameTime, sameLayout, { maxRows: 3 })
  const compactCount = [...sameLayout.placements.values()].filter((p) => p.compact).length
  assert.ok(compactCount >= 1, 'overflowing same-timestamp markers must mark compact mode')

  // Deterministic seeded property suite (seed=20261223, 30 random timelines)
  const rand = createPrng(20261223)
  const glyphs = ['开场', '转折', '重拍', '特写', 'Intro', 'Hook', 'Cut', 'CTA', '字幕点', '收尾']
  for (let trial = 0; trial < 30; trial++) {
    const count = 1 + Math.floor(rand() * 14)
    const pps = 8 + Math.floor(rand() * 140)
    const markers = Array.from({ length: count }, (_, idx) => {
      const time = Number((rand() * 12).toFixed(3))
      const parts = 1 + Math.floor(rand() * 4)
      const label = Array.from({ length: parts }, () => glyphs[Math.floor(rand() * glyphs.length)]).join('｜')
      return { id: `t${trial}-m${idx}`, time, label }
    })
    assertLayoutInvariants(markers, computeMarkerLabelLayouts(markers, { pixelsPerSecond: pps }))
  }
})

test('source contracts enforce container queries, touch-only 44px rule, centered transition handle, and sticky marker strip', () => {
  const responsiveCss = readFileSync(join(editorDir, 'editor-responsive.css'), 'utf8')
  const workspaceCss = readFileSync(join(editorDir, 'reference-workspace.css'), 'utf8')
  const transitionTsx = readFileSync(join(editorDir, 'timeline', 'TransitionHandle.tsx'), 'utf8')
  const markerTsx = readFileSync(join(editorDir, 'timeline', 'MarkerIndicator.tsx'), 'utf8')
  const timelineTsx = readFileSync(join(editorDir, 'Timeline.tsx'), 'utf8')

  // 44px rule must stay inside coarse pointer query, keep (0,1,1) specificity via :where(), and exclude compact inline controls
  assert.match(
    responsiveCss,
    /@media\s*\(\s*hover:\s*none\s*\)\s*and\s*\(\s*pointer:\s*coarse\s*\)\s*\{[\s\S]*?\.editor-compact\s+button:where\(:not\(\.workspace-track-badge\):not\(\[data-timeline-transition\]\):not\(\.workspace-timeline-marker-remove\):not\(\[data-testid="source-marker-tick"\]\)\)/,
  )
  assert.equal(
    /^\s*\.editor-compact\s+button\s*\{/m.test(responsiveCss),
    false,
    'unscoped .editor-compact button 44px rule must be removed',
  )
  const mobileTimelineCss = readFileSync(join(editorDir, 'mobile', 'mobile-timeline.css'), 'utf8')
  assert.equal(
    /\[data-timeline-transition\][^}]*margin-left\s*:\s*-22px/.test(mobileTimelineCss),
    false,
    'mobile-timeline.css must not double-offset [data-timeline-transition] alongside -translate-x-1/2',
  )

  // reference-workspace.css must use container query rather than window @media (max-width: 1100px) for compact controls
  assert.equal(
    /@media\s*\(\s*max-width:\s*1100px\s*\)\s*\{[^}]*\.editor-compact\s+\.workspace-preview-controls/s.test(workspaceCss),
    false,
    'compact preview controls must not depend on whole-window 1100px media query',
  )
  assert.match(workspaceCss, /@container\s+clip-stage\s*\(\s*min-width:\s*560px\s*\)\s*and\s*\(\s*max-width:\s*1100px\s*\)/)
  assert.match(workspaceCss, /\.workspace-timeline-marker-strip/)

  // TransitionHandle centers dynamically instead of hardcoded marginLeft
  assert.match(transitionTsx, /-translate-x-1\/2/)
  assert.equal(transitionTsx.includes('marginLeft: -(BADGE_SIZE / 2)'), false)

  // MarkerIndicator & Timeline use sticky strip and non-interactive lane guide lines
  assert.match(markerTsx, /variant\?:\s*"lane"\s*\|\s*"ruler"\s*\|\s*"strip"\s*\|\s*"line"/)
  assert.match(markerTsx, /x\s*<\s*5\s*\?\s*"left-0"\s*:\s*"-translate-x-1\/2"/)
  assert.match(markerTsx, /placement\.width\s*<\s*12\s*&&\s*!expandPill/)
  assert.match(timelineTsx, /data-testid="timeline-marker-strip"/)
  assert.match(timelineTsx, /variant="strip"/)
  assert.match(timelineTsx, /variant="line"/)
  // Marker strip shares transform: translateX(-scrollX) with TimeRuler, so it must
  // not double-apply timelineInset via originX or width padding.
  assert.equal(
    /computeMarkerLabelLayouts\([\s\S]*?originX:\s*timelineInset/.test(timelineTsx),
    false,
    'Timeline must not pass originX: timelineInset when strip already applies translateX(-scrollX)',
  )
  assert.match(
    workspaceCss,
    /\.workspace-timeline-marker-strip-header\s*\{[^}]*box-sizing:\s*border-box/,
    'Marker strip header must explicitly declare box-sizing: border-box to stay aligned with ruler and track headers',
  )
})
