import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { CLIP_CSS } from './styles.js'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const markerLayoutPath = join(clientDir, 'openreel', 'web', 'components', 'editor', 'timeline', 'marker-layout.ts')

function extractInjectedCss(bundleText, stylesheetRelPath) {
  const marker = `omnimux-clip-css:${stylesheetRelPath}`
  const idx = bundleText.indexOf(marker)
  assert.notEqual(idx, -1, `Expected stylesheet marker ${marker} in lib/client.js`)
  const tail = bundleText.slice(idx, idx + 360)
  const match = /\.textContent\s*=\s*(["'`])/.exec(tail)
  assert.notEqual(match, null, `Expected textContent assignment after ${marker}`)
  const quote = match[1]
  const literalStart = idx + match.index + match[0].length - 1
  let end = literalStart + 1
  while (end < bundleText.length) {
    const ch = bundleText[end]
    if (ch === '\\') {
      end += 2
      continue
    }
    if (ch === quote) {
      end += 1
      break
    }
    end += 1
  }
  const literal = bundleText.slice(literalStart, end)
  if (quote === '"') return JSON.parse(literal)
  if (quote === "'") {
    return JSON.parse(`"${literal.slice(1, -1).replace(/\\x([0-9a-fA-F]{2})|\\.|"/g, (m, hex) => (hex ? `\\u00${hex}` : m === '"' ? '\\"' : m === "\\'" ? "'" : m))}"`)
  }
  return literal.slice(1, -1).replace(/\\([\\`$])/g, '$1')
}

async function loadMarkerLayout() {
  const result = await esbuild.build({
    entryPoints: [markerLayoutPath],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  })
  const url = `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text, 'utf8').toString('base64')}`
  return import(url)
}

function buildPanelMarkup({ id, width, theme, markers, layout, pps, forceTouchTransition = false, usesStickyStrip = true }) {
  const cutX = 3.367 * pps
  const txClass = forceTouchTransition ? 'transition-touch-sim' : ''
  const stripMarkup = usesStickyStrip
    ? markers.map((m) => {
        const p = layout.placements.get(m.id)
        return `<div
          data-marker-id="${m.id}"
          class="workspace-timeline-marker-pill absolute flex items-center gap-1 rounded px-1.5 text-[10px] font-medium whitespace-nowrap"
          style="left:${p.left}px;top:${p.top}px;height:${p.height}px;max-width:${p.width}px;overflow:hidden;background:#3b82f6;color:#fff;"
          title="${m.label}"
        ><span style="flex-shrink:0">F</span>${p.compact ? '' : `<span class="min-w-0 truncate">${m.label}</span>`}</div>`
      }).join('')
    : ''
  const laneMarkerMarkup = usesStickyStrip
    ? ''
    : markers.map((m) => `
        <div class="absolute top-0 bottom-0 flex flex-col items-center z-20" style="left:${m.time * pps}px">
          <div data-marker-id="${m.id}" class="absolute top-1 flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-medium whitespace-nowrap" style="background:#3b82f6;color:#fff;">
            <span>F</span><span>${m.label}</span>
          </div>
        </div>`).join('')

  // Build HTML markup with exact studio class so real CLIP_CSS rules apply.
  return `
  <div id="${id}" class="openreel-studio-root omnimux-clip-stage" data-clip-mode="standalone" data-clip-ui-mode="simple" data-clip-editing="true" data-theme="${theme}" style="position:relative;width:${width}px;height:640px;overflow:hidden;margin-bottom:16px;top:0;left:0;">
    <div class="editor-shell editor-compact flex flex-col" style="height:100%;width:100%;">
      <header class="workspace-topbar flex items-center border-b border-border shrink-0">
        <div class="workspace-project flex-1 min-w-0"><input value="Demo Project" readonly /></div>
        <div class="workspace-actions flex items-center gap-2 shrink-0">
          <button type="button" class="omnimux-clip-ai-edit"><span>AI Edit</span></button>
          <button type="button" class="omnimux-clip-export-recipe"><span>Recipe</span></button>
          <button type="button" class="workspace-export"><span>Export</span></button>
        </div>
      </header>
      <div data-tour="preview" class="flex flex-col relative overflow-hidden" style="width:100%;flex:0 0 180px;">
        <div class="flex-1" style="min-height:0;background:var(--stage-bg);"></div>
        <div class="workspace-preview-controls">
          <div class="workspace-preview-scrub-row" style="height:16px;"></div>
          <div data-preview-transport class="min-h-12 px-3 py-1 flex flex-wrap items-center gap-2">
            <div data-preview-timecode class="flex items-center gap-2">
              <div class="relative flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
                <input value="00:00:00:00" readonly aria-label="Playhead timecode" />
                <span class="whitespace-pre">/ 00:00:08:21</span>
              </div>
            </div>
            <div data-preview-playback class="flex items-center">
              <button type="button" aria-label="Go to start">|&lt;</button>
              <button type="button" data-preview-main-play aria-label="Play">&gt;</button>
              <button type="button" aria-label="Go to end">&gt;|</button>
            </div>
            <div data-preview-tools class="flex gap-1.5 items-center">
              <button type="button" data-testid="btn-mute" aria-label="Mute">M</button>
              <button type="button" data-testid="btn-fullscreen" aria-label="Full Screen">F</button>
            </div>
          </div>
        </div>
      </div>
      <div data-tour="timeline" class="flex-1 flex flex-col min-h-0 overflow-hidden" style="width:100%;">
        <div class="workspace-timeline-toolbar shrink-0">
          <button type="button" data-testid="tl-select" class="text-accent">V</button>
          <button type="button" data-testid="tl-snap">S</button>
          <button type="button" data-testid="tl-split">C</button>
          <button type="button" data-testid="tl-del">D</button>
        </div>
        <div class="workspace-timeline-ruler-row flex shrink-0">
          <div style="width:108px;height:44px;flex-shrink:0;"></div>
          <div data-timeline-ruler class="flex-1 relative" style="height:44px;"></div>
        </div>
        <div class="workspace-timeline-marker-strip" data-testid="timeline-marker-strip" style="${usesStickyStrip ? '' : 'display:none;'}">
          <div class="workspace-timeline-marker-strip-header" style="width:108px;height:${layout.stripHeight}px;">Markers</div>
          <div class="workspace-timeline-marker-strip-body" style="height:${layout.stripHeight}px;">
            <div style="position:relative;width:640px;height:${layout.stripHeight}px;">
              ${stripMarkup}
            </div>
          </div>
        </div>
        <div class="flex-1 flex overflow-hidden">
          <div style="width:108px;flex-shrink:0;">
            <div data-timeline-track-header class="workspace-track-header flex items-center" style="height:48px;">
              <button type="button" class="workspace-track-badge" data-track-targeted="true">V5</button>
            </div>
            <div data-timeline-track-header class="workspace-track-header flex items-center" style="height:48px;">
              <span class="workspace-track-badge">V4</span>
            </div>
            <div data-timeline-track-header class="workspace-track-header flex items-center" style="height:48px;">
              <button type="button" class="workspace-track-badge" data-track-targeted="true">V1</button>
            </div>
          </div>
          <div class="flex-1 relative overflow-hidden">
            <div style="position:relative;height:48px;" data-testid="first-track-lane">
              <div data-testid="first-track-clip" style="position:absolute;left:0;top:4px;width:${2.7 * pps}px;height:40px;"></div>
            </div>
            <div style="position:relative;height:48px;"></div>
            <div style="position:relative;height:48px;" data-testid="cut-lane">
              <div
                data-testid="tx-wrapper"
                class="absolute top-0 bottom-0 z-30 flex items-center -translate-x-1/2 pointer-events-none"
                style="left:${cutX}px;"
              >
                <button
                  type="button"
                  data-timeline-transition
                  class="flex items-center justify-center p-0 ${txClass}"
                  style="width:${forceTouchTransition ? 44 : 18}px;height:${forceTouchTransition ? 44 : 18}px;"
                >+</button>
              </div>
            </div>
            ${laneMarkerMarkup}
          </div>
        </div>
      </div>
    </div>
  </div>`
}

test('E2E: built bundle styles keep compact preview controls unclipped, buttons sized, transitions centered, and markers non-overlapping at 1600px desktop width', async () => {
  assert.equal(existsSync(bundlePath), true, 'Built client bundle lib/client.js must exist before E2E check')
  const bundle = readFileSync(bundlePath, 'utf8')
  const sheetOrder = [
    'openreel/web/components/editor/reference-workspace.css',
    'openreel/web/components/editor/mobile/mobile-timeline.css',
    'openreel/web/components/editor/editor-responsive.css',
    'openreel/web/index.css',
    'theme/dsw-map.css',
    'theme/track-header.css',
    'simple-mode/simple-mode.css',
  ]
  const extracted = sheetOrder.map((rel) => extractInjectedCss(bundle, rel))
  const { computeMarkerLabelLayouts } = await loadMarkerLayout()

  const pps = 32
  const markers = [
    { id: 'm1', time: 0, label: '提问｜小窗看动作，底部看投稿' },
    { id: 'm2', time: 2.7, label: '清屏｜小窗和评论同时退场' },
    { id: 'm3', time: 3.367, label: '重拍｜全屏接睁眼' },
  ]
  const layout = computeMarkerLabelLayouts(markers, { pixelsPerSecond: pps })

  // Include explicit host default box-sizing reset so style-dom-probe's global
  // border-box reset cannot mask container overflow defects (see LESSONS.md).
  const probeReset = `:where(.openreel-studio-root, .openreel-studio-root *) { box-sizing: content-box; }`
  const transitionCenterOverride = ''
  const txSource = readFileSync(join(clientDir, 'openreel', 'web', 'components', 'editor', 'timeline', 'TransitionHandle.tsx'), 'utf8')
  const hasTranslateCenter = /-translate-x-1\/2/.test(txSource)
  const hasLegacyMargin = txSource.includes('marginLeft: -(BADGE_SIZE / 2)')
  const markerSource = readFileSync(join(clientDir, 'openreel', 'web', 'components', 'editor', 'timeline', 'MarkerIndicator.tsx'), 'utf8')
  const timelineSource = readFileSync(join(clientDir, 'openreel', 'web', 'components', 'editor', 'Timeline.tsx'), 'utf8')
  const usesStickyStrip = timelineSource.includes('data-testid="timeline-marker-strip"') && markerSource.includes('variant === "strip"')

  const txWrapperPatch = hasTranslateCenter
    ? ''
    : '.openreel-studio-root [data-testid="tx-wrapper"] { transform: none !important; }'
  const txButtonPatch = hasLegacyMargin
    ? '.openreel-studio-root [data-timeline-transition] { margin-left: -9px !important; }'
    : ''
  // Load real CLIP_CSS from styles.js alongside the extracted bundle stylesheets.
  const styles = [probeReset, ...extracted, CLIP_CSS, transitionCenterOverride, txWrapperPatch, txButtonPatch].join('\n')

  const phoneTxMarkup = `
  <div id="panel-phone-tx" class="openreel-studio-root omnimux-clip-stage" data-clip-mode="standalone" data-clip-ui-mode="simple" data-clip-editing="true" data-theme="dark" style="position:relative;width:390px;height:120px;overflow:hidden;top:0;left:0;">
    <div class="editor-shell editor-compact editor-phone" style="width:100%;height:100%;">
      <div data-phone-track style="position:relative;height:64px;" data-testid="phone-cut-lane">
        <div
          data-testid="phone-tx-wrapper"
          class="absolute top-0 bottom-0 z-30 flex items-center -translate-x-1/2 pointer-events-none"
          style="left:${3.367 * pps}px;"
        >
          <button type="button" data-timeline-transition class="flex items-center justify-center p-0">+</button>
        </div>
      </div>
    </div>
  </div>`

  const html = [
    buildPanelMarkup({ id: 'panel-dark-760', width: 760, theme: 'dark', markers, layout, pps, usesStickyStrip }),
    buildPanelMarkup({ id: 'panel-light-760', width: 760, theme: 'light', markers, layout, pps, usesStickyStrip }),
    buildPanelMarkup({ id: 'panel-dark-480', width: 480, theme: 'dark', markers, layout, pps, usesStickyStrip }),
    buildPanelMarkup({ id: 'panel-dark-390', width: 390, theme: 'dark', markers, layout, pps, usesStickyStrip }),
    buildPanelMarkup({ id: 'panel-touch-tx', width: 760, theme: 'dark', markers, layout, pps, forceTouchTransition: true, usesStickyStrip }),
    phoneTxMarkup,
  ].join('\n')

  const measured = runStyleDomProbe({
    name: 'clip-compact-ui-markers',
    viewportHeight: 3700,
    styles,
    html,
    measure: () => {
      const rectOf = (el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
      }
      const inspectPanel = (id, ppsVal) => {
        const root = document.getElementById(id)
        const preview = root.querySelector('[data-tour="preview"]')
        const transport = root.querySelector('[data-preview-transport]')
        const mute = root.querySelector('[data-testid="btn-mute"]')
        const fullscreen = root.querySelector('[data-testid="btn-fullscreen"]')
        const tcInput = root.querySelector('[data-preview-timecode] input')
        const exportBtn = root.querySelector('.workspace-export')
        const aiBtn = root.querySelector('.omnimux-clip-ai-edit')
        const toolbar = root.querySelector('.workspace-timeline-toolbar')
        const tlBtns = [...toolbar.querySelectorAll('button')]
        const badgeBtn = root.querySelector('button.workspace-track-badge')
        const badgeSpan = root.querySelector('span.workspace-track-badge')
        const cutLane = root.querySelector('[data-testid="cut-lane"]')
        const txBtn = root.querySelector('[data-timeline-transition]')
        const stripHeader = root.querySelector('.workspace-timeline-marker-strip-header')
        const stripBody = root.querySelector('.workspace-timeline-marker-strip-body')
        const ruler = root.querySelector('[data-timeline-ruler]')
        const firstClip = root.querySelector('[data-testid="first-track-clip"]')
        const laneBody = firstClip.parentElement.parentElement
        const pills = [...root.querySelectorAll('[data-marker-id]')].map((el) => ({
          id: el.dataset.markerId,
          rect: rectOf(el),
        }))
        return {
          preview: rectOf(preview),
          transport: rectOf(transport),
          mute: rectOf(mute),
          fullscreen: rectOf(fullscreen),
          tcInput: { ...rectOf(tcInput), scrollWidth: tcInput.scrollWidth, clientWidth: tcInput.clientWidth },
          exportBtn: rectOf(exportBtn),
          aiBtn: rectOf(aiBtn),
          toolbar: rectOf(toolbar),
          tlBtnBottoms: tlBtns.map((b) => rectOf(b).bottom),
          badgeBtn: rectOf(badgeBtn),
          badgeSpan: rectOf(badgeSpan),
          cutLaneLeft: rectOf(cutLane).left,
          expectedCutX: 3.367 * ppsVal,
          txBtn: rectOf(txBtn),
          ruler: rectOf(ruler),
          stripHeader: rectOf(stripHeader),
          stripBody: rectOf(stripBody),
          laneBody: rectOf(laneBody),
          firstClip: rectOf(firstClip),
          pills,
        }
      }
      const phoneRoot = document.getElementById('panel-phone-tx')
      const phoneLane = phoneRoot.querySelector('[data-testid="phone-cut-lane"]')
      const phoneTx = phoneRoot.querySelector('[data-timeline-transition]')
      return {
        windowWidth: window.innerWidth,
        dark760: inspectPanel('panel-dark-760', 32),
        light760: inspectPanel('panel-light-760', 32),
        dark480: inspectPanel('panel-dark-480', 32),
        dark390: inspectPanel('panel-dark-390', 32),
        touchTx: inspectPanel('panel-touch-tx', 32),
        phoneTx: {
          laneLeft: rectOf(phoneLane).left,
          expectedCutX: 3.367 * 32,
          btn: rectOf(phoneTx),
        },
      }
    },
  })

  assert.equal(measured.windowWidth, 1600, 'Probe must run at desktop 1600px viewport width')

  for (const key of ['dark760', 'light760', 'dark480', 'dark390']) {
    const p = measured[key]
    // 1. Mute & Fullscreen reachable and unclipped
    for (const [name, rect] of [['mute', p.mute], ['fullscreen', p.fullscreen]]) {
      assert.ok(rect.width >= 24 && rect.height >= 24, `${key} ${name} collapsed: ${JSON.stringify(rect)}`)
      assert.ok(rect.bottom <= p.transport.bottom + 1, `${key} ${name} clipped below transport: ${rect.bottom} > ${p.transport.bottom}`)
      assert.ok(rect.right <= p.preview.right + 1, `${key} ${name} clipped past preview right: ${rect.right} > ${p.preview.right}`)
    }
    // Timecode unclipped
    assert.ok(
      p.tcInput.scrollWidth <= p.tcInput.clientWidth + 1,
      `${key} timecode truncated: scrollWidth=${p.tcInput.scrollWidth}, clientWidth=${p.tcInput.clientWidth}`,
    )

    // 2. Desktop compact buttons not bloated to 44px
    assert.ok(p.exportBtn.height <= 32, `${key} export button bloated: ${p.exportBtn.height}`)
    assert.ok(p.aiBtn.height <= 32, `${key} AI edit button bloated: ${p.aiBtn.height}`)
    for (const bottom of p.tlBtnBottoms) {
      assert.ok(bottom <= p.toolbar.bottom + 1, `${key} timeline toolbar button overflowed bottom: ${bottom} > ${p.toolbar.bottom}`)
    }
    assert.ok(p.badgeBtn.height <= 28, `${key} track badge button bloated: ${p.badgeBtn.height}`)
    assert.ok(Math.abs(p.badgeBtn.height - p.badgeSpan.height) <= 2, `${key} track badge mismatch: btn=${p.badgeBtn.height}, span=${p.badgeSpan.height}`)

    // Transition handle 18x18 centered on cut
    assert.ok(Math.abs(p.txBtn.width - 18) <= 1 && Math.abs(p.txBtn.height - 18) <= 1, `${key} txBtn size mismatch: ${JSON.stringify(p.txBtn)}`)
    const txCenterX = (p.txBtn.left + p.txBtn.right) / 2 - p.cutLaneLeft
    assert.ok(Math.abs(txCenterX - p.expectedCutX) <= 1, `${key} txBtn center off cut: ${txCenterX} vs ${p.expectedCutX}`)

    // 3. Markers inside strip: aligned with ruler, no left clip, zero 2D overlap, never cover first track clip
    if (p.stripBody.width > 0) {
      assert.ok(Math.abs(p.stripHeader.width - 108) <= 0.5, `${key} stripHeader width mismatch: ${p.stripHeader.width}`)
      assert.ok(Math.abs(p.stripBody.left - p.ruler.left) <= 0.5, `${key} stripBody misaligned with ruler: ${p.stripBody.left} vs ${p.ruler.left}`)
    }
    const markerBoundLeft = p.stripBody.width > 0 ? p.stripBody.left : p.laneBody.left
    for (const pill of p.pills) {
      assert.ok(pill.rect.left >= markerBoundLeft - 0.5, `${key} marker ${pill.id} clipped left: ${pill.rect.left} < ${markerBoundLeft}`)
      assert.ok(pill.rect.bottom <= p.firstClip.top + 0.5, `${key} marker ${pill.id} overlaps first clip: ${pill.rect.bottom} > ${p.firstClip.top}`)
    }
    for (let i = 0; i < p.pills.length; i++) {
      for (let j = i + 1; j < p.pills.length; j++) {
        const a = p.pills[i].rect
        const b = p.pills[j].rect
        const separated = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5
        assert.ok(separated, `${key} markers ${p.pills[i].id} and ${p.pills[j].id} overlap: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
      }
    }
  }

  // Simulated 44px touch transition handle remains centered on cut
  const touchCenterX = (measured.touchTx.txBtn.left + measured.touchTx.txBtn.right) / 2 - measured.touchTx.cutLaneLeft
  assert.ok(
    Math.abs(touchCenterX - measured.touchTx.expectedCutX) <= 1,
    `44px touch txBtn center off cut: ${touchCenterX} vs ${measured.touchTx.expectedCutX}`,
  )

  // Phone mode 44px transition handle must not double-offset left alongside -translate-x-1/2
  const phoneCenterX = (measured.phoneTx.btn.left + measured.phoneTx.btn.right) / 2 - measured.phoneTx.laneLeft
  assert.ok(
    Math.abs(phoneCenterX - measured.phoneTx.expectedCutX) <= 1,
    `phone txBtn center off cut: ${phoneCenterX} vs ${measured.phoneTx.expectedCutX}`,
  )
})
