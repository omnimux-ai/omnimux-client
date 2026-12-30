import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { CLIP_CSS } from './styles.js'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')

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

function buildMarkup({
  id,
  width,
  theme,
  compact = true,
  nonFullscreen = false,
  nesting = 'standalone',
  uiMode = 'simple',
  saveStatus = 'saved',
  exportState = 'idle',
}) {
  const headerW = compact ? 132 : uiMode === 'pro' ? 180 : 144
  const nonFsAttr = nonFullscreen ? ' data-clip-non-fullscreen="true"' : ''
  const wrapperOpen = nesting === 'detached'
    ? `<div id="${id}" class="openreel-studio-root" data-clip-ui-mode="${uiMode}"${nonFsAttr} data-clip-editing="true" data-theme="${theme}" style="position:relative;width:${width}px;height:660px;overflow:hidden;margin-bottom:16px;top:0;left:0;">
    <div style="height:100%;width:100%;">`
    : nesting === 'canvas'
      ? `<div id="${id}" class="omnimux-clip-stage" data-clip-mode="canvas" data-clip-ui-mode="${uiMode}" data-visible="true" style="position:relative;width:${width}px;height:660px;overflow:hidden;margin-bottom:16px;top:0;left:0;">
    <div class="omnimux-clip-stage-body openreel-studio-root" data-clip-ui-mode="${uiMode}"${nonFsAttr} data-clip-editing="true" data-theme="${theme}" style="height:100%;width:100%;">`
      : `<div id="${id}" class="openreel-studio-root omnimux-clip-studio-entry" data-clip-mode="standalone" data-clip-ui-mode="${uiMode}"${nonFsAttr} data-clip-editing="true" data-theme="${theme}" style="position:relative;width:${width}px;height:660px;overflow:hidden;margin-bottom:16px;top:0;left:0;">
    <div class="openreel-studio-body omnimux-clip-stage" style="height:100%;width:100%;">`
  const exportLabel = exportState === 'exporting' ? '42%' : exportState === 'error' ? '重试' : '导出'
  const exportInner = exportState === 'idle'
    ? '<svg width="14" height="14" viewBox="0 0 24 24"></svg><span class="workspace-export-label">导出</span>'
    : `<span class="tabular-nums">${exportLabel}</span>`
  return `
  ${wrapperOpen}
    <div class="editor-shell ${compact ? 'editor-compact' : ''} flex flex-col" style="height:100%;width:100%;">
      <header class="workspace-topbar flex items-center border-b border-border shrink-0">
        <button type="button" class="clip-drawer-toggle" aria-label="Toggle library sidebar">S</button>
        <div class="workspace-project flex-1 min-w-0">
          <input value="Tech 30h Opening" readonly />
          <span class="workspace-project-meta workspace-saved" data-save-status="${saveStatus}">
            <svg width="14" height="14" viewBox="0 0 24 24"></svg>
            <span class="workspace-saved-label">${saveStatus === 'error' ? '保存失败' : '已保存'}</span>
          </span>
        </div>
        <div class="workspace-actions flex items-center shrink-0">
          <button type="button" class="workspace-share" data-clip-pro-only="true">
            <svg width="14" height="14" viewBox="0 0 24 24"></svg>
            <span class="workspace-share-label">备份</span>
          </button>
          <div class="clip-ui-mode-toggle" role="group" aria-label="Editor mode">
            <button type="button" aria-pressed="true">简易</button>
            <button type="button" aria-pressed="false">专业</button>
          </div>
          <button type="button" class="omnimux-clip-ai-edit"><span class="dsh-slot" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24"></svg></span><span class="dsh-label"><span class="omnimux-clip-ai-edit-label">AI 剪辑</span></span></button>
          <button type="button" class="omnimux-clip-export-recipe"><span class="dsh-slot" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24"></svg></span><span class="dsh-label"><span class="omnimux-clip-export-recipe-label">存为配方</span></span></button>
          <button type="button" class="workspace-export" data-export-state="${exportState}">${exportInner}</button>
        </div>
      </header>
      <div data-tour="preview" class="flex flex-col relative overflow-hidden" style="width:100%;flex:0 0 190px;">
        <div class="flex-1" style="min-height:0;background:var(--stage-bg);display:flex;align-items:center;justify-content:center;">
          <div class="workspace-preview-frame" style="width:90px;height:160px;background:var(--screen-bg);"></div>
        </div>
        <div class="workspace-preview-controls">
          <div class="workspace-preview-scrub-row">
            <div class="workspace-preview-scrub w-full"><span><span></span></span><span role="slider"></span></div>
          </div>
          <div data-preview-transport class="min-h-12 px-3 py-1 flex flex-wrap items-center gap-2">
            <div data-preview-timecode class="flex items-center gap-2">
              <div class="relative flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
                <input value="00:00:30:01" readonly aria-label="Playhead timecode" />
                <span class="whitespace-pre"><span>/ </span><span>00:02:19:02</span></span>
              </div>
            </div>
            <div data-preview-playback class="flex items-center">
              <button type="button" aria-label="Go to start">|&lt;</button>
              <button type="button" data-preview-main-play data-play-state="paused" aria-label="Play">
                <svg width="15" height="15" viewBox="0 0 24 24"><path d="M7 4.5v15l12.5-7.5z"/></svg>
              </button>
              <button type="button" aria-label="Go to end">&gt;|</button>
            </div>
            <div data-preview-tools class="flex gap-1.5 items-center">
              <button type="button" aria-label="Mute">M</button>
              <button type="button" aria-label="Full Screen">F</button>
            </div>
          </div>
        </div>
      </div>
      <div data-tour="timeline" class="flex-1 flex flex-col min-h-0 overflow-hidden" style="width:100%;">
        <div class="workspace-timeline-toolbar shrink-0">
          <button type="button" class="text-accent" aria-pressed="true">V</button>
          <button type="button" class="text-accent" aria-pressed="true">N</button>
          <span class="workspace-toolbar-divider"></span>
          <button type="button" disabled>S</button>
          <button type="button" disabled>D</button>
          <span class="workspace-toolbar-divider"></span>
          <button type="button" class="workspace-timeline-track-trigger"><svg width="14" height="14" viewBox="0 0 24 24"></svg><span class="workspace-track-trigger-label">轨道</span></button>
          <div class="workspace-timeline-summary" data-clip-pro-only="true">5 轨道 10 个片段</div>
          <div class="workspace-timeline-zoom-group">
            <button type="button" aria-label="Zoom out">-</button>
            <div class="workspace-timeline-zoom w-full" role="presentation"><span><span></span></span><span role="slider"></span></div>
            <button type="button" aria-label="Zoom in">+</button>
          </div>
        </div>
        <div class="workspace-timeline-ruler-row flex shrink-0">
          <div style="width:${headerW}px;height:44px;flex-shrink:0;" class="border-r border-border">
            <div class="workspace-timeline-range-actions">
              <button type="button" class="workspace-timeline-range-summary">
                <span class="workspace-timeline-range-lines">
                  <span class="workspace-timeline-range-row"><span class="workspace-timeline-range-key">入点</span><time class="workspace-timeline-range-time">00:00:00:00</time></span>
                  <span class="workspace-timeline-range-row"><span class="workspace-timeline-range-key">出点</span><time class="workspace-timeline-range-time">00:02:19:02</time></span>
                </span>
              </button>
            </div>
          </div>
          <div data-timeline-ruler class="workspace-time-ruler flex-1 relative" style="height:44px;">
            <span data-ruler-tick="major" class="workspace-ruler-tick" style="left:0px;"></span>
            <span data-ruler-tick="minor" class="workspace-ruler-tick" style="left:32px;"></span>
          </div>
        </div>
        <div class="workspace-timeline-marker-strip" data-testid="timeline-marker-strip">
          <div class="workspace-timeline-marker-strip-header" style="width:${headerW}px;height:24px;">标记</div>
          <div class="workspace-timeline-marker-strip-body" style="height:24px;">
            <div class="workspace-timeline-marker-pill absolute flex items-center gap-1 rounded px-1.5" data-marker-strip-pill="" data-marker-id="m1" style="left:0px;top:3px;height:18px;max-width:120px;--marker-color:#3b82f6;">
              <svg width="10" height="10" viewBox="0 0 24 24"></svg>
              <span>F000 回收悬</span>
            </div>
          </div>
        </div>
        <div class="flex-1 flex overflow-hidden">
          <div style="width:${headerW}px;flex-shrink:0;">
            <div data-timeline-track-header class="workspace-track-header flex items-center" data-track-kind="audio" data-header-audio="true" style="height:48px;">
              <button type="button" class="workspace-track-badge" aria-label="Audio Track"><svg width="13" height="13" viewBox="0 0 24 24"></svg></button>
            </div>
            <div data-timeline-track-header class="workspace-track-header flex items-center" data-track-kind="video" style="height:48px;">
              <span class="workspace-track-badge" role="img" aria-label="Video Track"><svg width="13" height="13" viewBox="0 0 24 24"></svg></span>
            </div>
          </div>
          <div class="flex-1 relative overflow-hidden">
            <div data-marker-guide="" style="position:absolute;left:40px;top:0;bottom:0;">
              <div style="height:100%;width:1px;background:#3b82f6;"></div>
            </div>
            <div data-track-lane="a1" style="position:relative;height:48px;"></div>
            <div data-track-lane="v2" style="position:relative;height:48px;" data-testid="lane-v2">
              <div data-timeline-clip data-clip-kind="image" style="position:absolute;left:0;top:4px;width:96px;height:40px;">
                <span class="workspace-clip-label">01-intro.png</span>
              </div>
              <div data-timeline-clip data-clip-kind="image" style="position:absolute;left:96px;top:4px;width:96px;height:40px;">
                <span class="workspace-clip-label">02-brief.png</span>
              </div>
              <div class="absolute top-0 bottom-0 z-30 flex items-center -translate-x-1/2 pointer-events-none" style="left:96px;">
                <button type="button" data-timeline-transition data-testid="tx-idle" style="width:18px;height:18px;">+</button>
              </div>
              <div class="absolute top-0 bottom-0 z-30 flex items-center -translate-x-1/2 pointer-events-none" style="left:192px;">
                <button type="button" data-timeline-transition data-has-transition="true" data-testid="tx-active" style="width:18px;height:34px;">x</button>
              </div>
            </div>
          </div>
        </div>
      </div>
      ${compact ? `
      <nav aria-label="Editor workspace" class="editor-workspace-tabs">
        <div class="editor-workspace-tabs-track">
          <button type="button" aria-pressed="true" data-active="true"><svg width="14" height="14" viewBox="0 0 24 24"></svg><span class="editor-workspace-tab-label">时间线</span></button>
          <button type="button" aria-pressed="false"><svg width="14" height="14" viewBox="0 0 24 24"></svg><span class="editor-workspace-tab-label">素材</span></button>
          <button type="button" aria-pressed="false"><svg width="14" height="14" viewBox="0 0 24 24"></svg><span class="editor-workspace-tab-label">编辑</span></button>
        </div>
      </nav>` : ''}
    </div>
    </div>
  </div>`
}

test('E2E: built bundle apple-hig.css keeps dock, In/Out rows, zoom slider, topbar pills, marker pills, and transition handles aligned across widths and themes', () => {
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
    'theme/apple-hig.css',
    'presence/agent-presence.css',
  ]
  const extracted = sheetOrder.map((rel) => extractInjectedCss(bundle, rel))
  const hostVars = `
    .openreel-studio-root[data-theme="dark"] {
      --dsw-alias-bg-base: #151517;
      --dsw-alias-card-fill: #212123;
      --dsw-alias-bg-module-platform: #353638;
      --dsw-alias-bg-layer-3: #353638;
      --dsw-alias-label-primary: #f9fafb;
      --dsw-alias-label-secondary: #cfd3d6;
      --dsw-alias-label-tertiary: #adb2b8;
      --dsw-alias-border-l1: rgba(255,255,255,0.06);
      --dsw-alias-border-l2: rgba(255,255,255,0.12);
      --dsw-alias-border-l3: rgba(255,255,255,0.16);
      --dsw-alias-brand-primary: #f9fafb;
      --dsw-alias-label-primary-foreground: #0f1115;
      --dsw-alias-interactive-bg-hover: rgba(255,255,255,0.08);
      --dsw-alias-state-error-primary: #ff6b6b;
      --dsw-alias-interactive-bg-hover-danger: rgba(255,107,107,0.14);
      --dsw-specific-sidebar-fill: #1b1b1c;
      --dsw-specific-menu: rgba(48,49,54,0.94);
    }
    .openreel-studio-root[data-theme="light"] {
      --dsw-alias-bg-base: #ffffff;
      --dsw-alias-card-fill: #fafafa;
      --dsw-alias-bg-module-platform: #f5f6f7;
      --dsw-alias-bg-layer-3: #ffffff;
      --dsw-alias-label-primary: #0f1115;
      --dsw-alias-label-secondary: #61666b;
      --dsw-alias-label-tertiary: #81858c;
      --dsw-alias-border-l1: rgba(0,0,0,0.04);
      --dsw-alias-border-l2: rgba(0,0,0,0.10);
      --dsw-alias-border-l3: rgba(0,0,0,0.12);
      --dsw-alias-brand-primary: #0f1115;
      --dsw-alias-label-primary-foreground: #ffffff;
      --dsw-alias-interactive-bg-hover: rgba(38,49,72,0.06);
      --dsw-alias-state-error-primary: #c92a2a;
      --dsw-alias-interactive-bg-hover-danger: rgba(201,42,42,0.10);
      --dsw-specific-sidebar-fill: #f9fafb;
      --dsw-specific-menu: rgba(248,249,250,0.94);
    }
  `
  const probeReset = `
    :where(.openreel-studio-root, .openreel-studio-root *) { box-sizing: content-box; }
    #detached-1440 { --dsw-alias-brand-primary: rgb(16, 128, 224); }
    #detached-1440 svg { display: block; }
  `
  const styles = [probeReset, hostVars, ...extracted, CLIP_CSS].join('\n')

  const html = [
    buildMarkup({ id: 'dark-1440', width: 1440, theme: 'dark', compact: false, nesting: 'standalone', uiMode: 'simple' }),
    buildMarkup({ id: 'detached-1440', width: 1440, theme: 'light', compact: false, nesting: 'detached', uiMode: 'simple' }),
    buildMarkup({ id: 'pro-1440', width: 1440, theme: 'dark', compact: false, nesting: 'standalone', uiMode: 'pro' }),
    buildMarkup({ id: 'split-1040', width: 1040, theme: 'dark', compact: false, nonFullscreen: true, nesting: 'standalone', uiMode: 'pro' }),
    buildMarkup({ id: 'dark-760', width: 760, theme: 'dark', compact: true, nesting: 'standalone', uiMode: 'simple' }),
    buildMarkup({ id: 'light-760', width: 760, theme: 'light', compact: true, nesting: 'canvas', uiMode: 'simple' }),
    buildMarkup({ id: 'err-760', width: 760, theme: 'dark', compact: true, nesting: 'standalone', uiMode: 'simple', saveStatus: 'error', exportState: 'exporting' }),
    buildMarkup({ id: 'dark-390', width: 390, theme: 'dark', compact: true, nesting: 'standalone', uiMode: 'simple' }),
    buildMarkup({ id: 'canvas-390', width: 390, theme: 'dark', compact: true, nesting: 'canvas', uiMode: 'simple' }),
  ].join('\n')

  const measured = runStyleDomProbe({
    name: 'clip-apple-hig',
    viewportHeight: 6400,
    styles,
    html,
    measure: () => {
      const inspect = (id) => {
        const root = document.getElementById(id)
        const themeRoot = root.classList.contains('openreel-studio-root') ? root : root.querySelector('.openreel-studio-root')
        const topbar = root.querySelector('.workspace-topbar')
        const preview = root.querySelector('[data-tour="preview"]')
        const rootRect = root.getBoundingClientRect()
        const topbarRect = topbar.getBoundingClientRect()
        const previewRect = preview.getBoundingClientRect()
        const track = root.querySelector('.editor-workspace-tabs-track')
        const tabs = track ? [...track.querySelectorAll('button')] : []
        const rangeRows = [...root.querySelectorAll('.workspace-timeline-range-row')].map((el) => ({
          h: el.getBoundingClientRect().height,
          sw: el.scrollWidth,
          cw: el.clientWidth,
        }))
        const rangeBtn = root.querySelector('.workspace-timeline-range-summary')
        const zoom = root.querySelector('.workspace-timeline-zoom')
        const zoomGroup = root.querySelector('.workspace-timeline-zoom-group')
        const summary = root.querySelector('.workspace-timeline-summary')
        const exportBtn = root.querySelector('.workspace-export')
        const exportRect = exportBtn.getBoundingClientRect()
        const exportLabelW = exportBtn.querySelector('.workspace-export-label')?.getBoundingClientRect().width ?? 0
        const aiEditBtn = root.querySelector('.omnimux-clip-ai-edit')
        const aiEditRect = aiEditBtn ? aiEditBtn.getBoundingClientRect() : { width: 0, height: 0 }
        const aiEditLabelW = aiEditBtn?.querySelector('.omnimux-clip-ai-edit-label')?.getBoundingClientRect().width ?? 0
        const recipeBtn = root.querySelector('.omnimux-clip-export-recipe')
        const recipeRect = recipeBtn ? recipeBtn.getBoundingClientRect() : { width: 0, height: 0 }
        const exportRecipeLabelW = recipeBtn?.querySelector('.omnimux-clip-export-recipe-label')?.getBoundingClientRect().width ?? 0
        const shareBtn = root.querySelector('.workspace-share')
        const shareRect = shareBtn ? shareBtn.getBoundingClientRect() : { width: 0, height: 0 }
        const drawerBtn = root.querySelector('.clip-drawer-toggle')
        const drawerDisplay = drawerBtn ? getComputedStyle(drawerBtn).display : 'none'
        const trackTrigger = root.querySelector('.workspace-timeline-track-trigger')
        const trackTriggerRect = trackTrigger ? trackTrigger.getBoundingClientRect() : { width: 0, height: 0 }
        const trackTriggerLabelW = trackTrigger?.querySelector('.workspace-track-trigger-label')?.getBoundingClientRect().width ?? 0
        const savedEl = root.querySelector('.workspace-saved')
        const savedDisplay = savedEl ? getComputedStyle(savedEl).display : 'none'
        const savedW = savedEl ? savedEl.getBoundingClientRect().width : 0
        const savedLabelW = savedEl?.querySelector('.workspace-saved-label')?.getBoundingClientRect().width ?? 0
        const modeToggle = root.querySelector('.clip-ui-mode-toggle')
        const tcInput = root.querySelector('[data-preview-timecode] input')
        const playBtn = root.querySelector('[data-preview-main-play]')
        const playSvg = playBtn.querySelector('svg')
        const txIdle = root.querySelector('[data-testid="tx-idle"]')
        const txActive = root.querySelector('[data-testid="tx-active"]')
        const laneV2 = root.querySelector('[data-testid="lane-v2"]')
        const markerPill = root.querySelector('[data-marker-strip-pill]')
        const guideLine = root.querySelector('[data-marker-guide] > div')
        const firstClip = root.querySelector('[data-timeline-clip]')
        const summaryToZoomGap = summary && zoomGroup && getComputedStyle(summary).display !== 'none'
          ? zoomGroup.getBoundingClientRect().left - summary.getBoundingClientRect().right
          : null
        const zoomRightInset = rootRect.right - zoomGroup.getBoundingClientRect().right
        const tabLabelW = tabs[0]?.querySelector('.editor-workspace-tab-label')?.getBoundingClientRect().width ?? 0
        const measureInlineRow = (btn, labelSel) => {
          const svg = btn?.querySelector('svg')
          const lbl = btn?.querySelector(labelSel)
          const wrap = btn?.querySelector('.dsh-label')
          if (!btn || !svg || !lbl) return null
          const br = btn.getBoundingClientRect()
          const sr = svg.getBoundingClientRect()
          const lr = lbl.getBoundingClientRect()
          return {
            iconMidY: (sr.top + sr.bottom) / 2,
            labelMidY: (lr.top + lr.bottom) / 2,
            iconCenterOffsetX: Math.abs(((sr.left + sr.right) / 2) - ((br.left + br.right) / 2)),
            iconRight: sr.right,
            labelLeft: lr.left,
            labelWrapDisplay: wrap ? getComputedStyle(wrap).display : null,
            iconColor: getComputedStyle(svg).color,
          }
        }
        return {
          rootBg: getComputedStyle(themeRoot).backgroundColor,
          panelBg: getComputedStyle(topbar).backgroundColor,
          topbarH: topbarRect.height,
          exportBottomOverflow: exportRect.bottom - topbarRect.bottom,
          topbarPreviewOverlap: topbarRect.bottom - previewRect.top,
          exportRightOverflow: exportRect.right - rootRect.right,
          aiEditW: aiEditRect.width,
          aiEditLabelW,
          aiEditH: aiEditRect.height,
          aiEditRow: measureInlineRow(aiEditBtn, '.omnimux-clip-ai-edit-label'),
          exportRecipeW: recipeRect.width,
          exportRecipeLabelW,
          exportRecipeH: recipeRect.height,
          exportRecipeRow: measureInlineRow(recipeBtn, '.omnimux-clip-export-recipe-label'),
          shareW: shareRect.width,
          drawerDisplay,
          trackTriggerW: trackTriggerRect.width,
          trackTriggerLabelW,
          trackTriggerH: trackTriggerRect.height,
          summaryToZoomGap,
          zoomRightInset,
          savedDisplay,
          savedW,
          savedLabelW,
          scrollOverflow: root.scrollWidth > root.clientWidth + 1,
          tabCount: tabs.length,
          tabWidths: tabs.map((b) => Math.round(b.getBoundingClientRect().width)),
          trackW: track ? Math.round(track.getBoundingClientRect().width) : 0,
          tabLabelW,
          trackGridCols: track ? getComputedStyle(track).gridTemplateColumns : null,
          rangeRows,
          rangeBtnOverflow: rangeBtn.scrollWidth > rangeBtn.clientWidth + 1,
          zoomWidth: zoom.getBoundingClientRect().width,
          exportW: exportRect.width,
          exportLabelW,
          exportH: exportRect.height,
          exportRadius: getComputedStyle(exportBtn).borderRadius,
          modeH: modeToggle.getBoundingClientRect().height,
          tcOverflow: tcInput.scrollWidth > tcInput.clientWidth + 1,
          playW: playBtn.getBoundingClientRect().width,
          playH: playBtn.getBoundingClientRect().height,
          playSvgTransform: getComputedStyle(playSvg).transform,
          txIdleOpacity: getComputedStyle(txIdle).opacity,
          txActiveOpacity: getComputedStyle(txActive).opacity,
          txActiveCenterOffset: Math.abs(((txActive.getBoundingClientRect().left + txActive.getBoundingClientRect().right) / 2) - laneV2.getBoundingClientRect().left - 192),
          markerBg: getComputedStyle(markerPill).backgroundColor,
          markerBottom: markerPill.getBoundingClientRect().bottom,
          firstClipTop: firstClip.getBoundingClientRect().top,
          guideWidth: guideLine.getBoundingClientRect().width,
        }
      }
      return {
        dark1440: inspect('dark-1440'),
        detached1440: inspect('detached-1440'),
        pro1440: inspect('pro-1440'),
        split1040: inspect('split-1040'),
        dark760: inspect('dark-760'),
        light760: inspect('light-760'),
        err760: inspect('err-760'),
        dark390: inspect('dark-390'),
        canvas390: inspect('canvas-390'),
      }
    },
  })

  const allMeasured = [
    ['dark1440', measured.dark1440],
    ['detached1440', measured.detached1440],
    ['pro1440', measured.pro1440],
    ['split1040', measured.split1040],
    ['dark760', measured.dark760],
    ['light760', measured.light760],
    ['err760', measured.err760],
    ['dark390', measured.dark390],
    ['canvas390', measured.canvas390],
  ]
  for (const [key, m] of allMeasured) {
    assert.ok(m.topbarH <= 50, `${key} topbar wrapped or bloated: ${m.topbarH}px`)
    assert.ok(m.exportBottomOverflow <= 1, `${key} export button overflows topbar bottom by ${m.exportBottomOverflow}px`)
    assert.ok(m.topbarPreviewOverlap <= 1, `${key} topbar overlaps preview by ${m.topbarPreviewOverlap}px`)
    assert.ok(m.exportRightOverflow <= 1, `${key} export button overflows root right by ${m.exportRightOverflow}px`)
    assert.equal(Math.round(m.aiEditH), 28, `${key} AI edit button must match 28px pill height, got ${m.aiEditH}px`)
    assert.equal(Math.round(m.exportRecipeH), 28, `${key} export recipe button must match 28px pill height, got ${m.exportRecipeH}px`)
    assert.equal(m.scrollOverflow, false, `${key} has horizontal overflow`)
    assert.equal(m.rangeBtnOverflow, false, `${key} In/Out range summary overflows`)
    for (const row of m.rangeRows) {
      assert.ok(row.h <= 18, `${key} In/Out row wrapped vertically: ${row.h}px`)
      assert.ok(row.sw <= row.cw + 1, `${key} In/Out row overflows horizontally: ${row.sw} > ${row.cw}`)
    }
    assert.ok(m.zoomWidth <= 150, `${key} zoom slider stretched too wide: ${m.zoomWidth}px`)
    assert.ok(m.exportH <= 32, `${key} export button bloated: ${m.exportH}px`)
    assert.ok(m.modeH <= 32, `${key} mode toggle bloated: ${m.modeH}px`)
    assert.equal(m.tcOverflow, false, `${key} timecode truncated`)
    assert.equal(Math.round(m.playW), Math.round(m.playH), `${key} play button must stay circular`)
    assert.match(m.playSvgTransform, /matrix\(1, 0, 0, 1, 1\.5, 0\)/, `${key} play triangle must shift +1.5px optically`)
    assert.equal(m.txIdleOpacity, '0', `${key} idle transition handle must stay hidden on desktop fine pointer`)
    assert.equal(m.txActiveOpacity, '1', `${key} active transition handle must remain visible`)
    assert.ok(m.txActiveCenterOffset <= 1, `${key} transition handle drifted off cut: ${m.txActiveCenterOffset}px`)
    assert.notEqual(m.markerBg, 'rgb(59, 130, 246)', `${key} marker pill must use tonal tint instead of solid #3b82f6`)
    assert.ok(m.markerBottom <= m.firstClipTop + 0.5, `${key} marker pill overlaps first track clip`)
    assert.ok(m.guideWidth <= 1.2, `${key} marker guide line too thick: ${m.guideWidth}px`)
  }

  // Detached openreel-studio-root (without .omnimux-clip-stage, so styles.js selectors do not match)
  // with Tailwind svg{display:block} must still keep AI Edit and Save as recipe on a single horizontal row
  // with >= 4px gap and distinct brand-primary icon color on AI Edit.
  for (const [label, row] of [['AI Edit', measured.detached1440.aiEditRow], ['Save as recipe', measured.detached1440.exportRecipeRow]]) {
    assert.ok(row, `detached1440 ${label} row metrics missing`)
    assert.ok(Math.abs(row.iconMidY - row.labelMidY) <= 2, `detached1440 ${label} icon and label stacked vertically: iconMidY=${row.iconMidY} labelMidY=${row.labelMidY}`)
    assert.ok(row.labelLeft - row.iconRight >= 4, `detached1440 ${label} gap between icon and label too tight: ${row.labelLeft - row.iconRight}px`)
  }
  assert.equal(measured.detached1440.aiEditRow.iconColor, 'rgb(16, 128, 224)', 'detached1440 AI Edit sparkle icon must use --dsw-alias-brand-primary even outside .omnimux-clip-stage')

  // Fullscreen 1440 keeps full icon + text labels and visible drawer toggle
  for (const [key, m] of [['dark1440', measured.dark1440], ['pro1440', measured.pro1440]]) {
    assert.notEqual(m.drawerDisplay, 'none', `${key} must keep drawer toggle visible`)
    assert.ok(m.aiEditLabelW > 10 && m.aiEditW > 32, `${key} AI edit must show text label in fullscreen, got width=${m.aiEditW}px label=${m.aiEditLabelW}px`)
    assert.ok(m.exportRecipeLabelW > 10 && m.exportRecipeW > 32, `${key} export recipe must show text label in fullscreen, got width=${m.exportRecipeW}px label=${m.exportRecipeLabelW}px`)
    assert.ok(m.exportLabelW > 10 && m.exportW > 32, `${key} export button must show text label in fullscreen, got width=${m.exportW}px label=${m.exportLabelW}px`)
    assert.ok(m.savedLabelW > 10 && m.savedW > 30, `${key} saved status must show text label in fullscreen, got width=${m.savedW}px label=${m.savedLabelW}px`)
    assert.ok(m.trackTriggerLabelW > 10 && m.trackTriggerW > 30, `${key} track trigger must show text label in fullscreen, got width=${m.trackTriggerW}px label=${m.trackTriggerLabelW}px`)
  }

  // Ultrawide non-fullscreen split (1040px with data-clip-non-fullscreen="true") collapses action pills & track trigger to icons
  assert.notEqual(measured.split1040.drawerDisplay, 'none', 'split1040 must keep drawer toggle visible')
  assert.ok(measured.split1040.aiEditW <= 29, `split1040 AI edit must collapse to 28px icon, got ${measured.split1040.aiEditW}px`)
  assert.ok(measured.split1040.exportRecipeW <= 29, `split1040 export recipe must collapse to 28px icon, got ${measured.split1040.exportRecipeW}px`)
  assert.ok(measured.split1040.shareW <= 29, `split1040 backup must collapse to 28px icon, got ${measured.split1040.shareW}px`)
  assert.ok(measured.split1040.exportW <= 29, `split1040 idle export must collapse to 28px icon, got ${measured.split1040.exportW}px`)
  assert.ok(measured.split1040.savedW <= 28, `split1040 saved status must collapse to icon, got ${measured.split1040.savedW}px`)
  assert.ok(measured.split1040.trackTriggerW <= 27, `split1040 track trigger must collapse to 26px icon, got ${measured.split1040.trackTriggerW}px`)

  // Compact split panes (760px dark & light) collapse icons and hide dead drawer toggle
  for (const [key, m] of [['dark760', measured.dark760], ['light760', measured.light760]]) {
    assert.equal(m.drawerDisplay, 'none', `${key} must hide dead drawer toggle in compact mode`)
    assert.ok(m.aiEditW <= 29, `${key} AI edit must collapse to 28px icon, got ${m.aiEditW}px`)
    assert.equal(m.aiEditRow.labelWrapDisplay, 'none', `${key} AI edit .dsh-label wrapper must be display:none when collapsed`)
    assert.ok(m.aiEditRow.iconCenterOffsetX <= 1, `${key} AI edit icon must be centered in 28px circle, offset=${m.aiEditRow.iconCenterOffsetX}px`)
    assert.ok(m.exportRecipeW <= 29, `${key} export recipe must collapse to 28px icon, got ${m.exportRecipeW}px`)
    assert.equal(m.exportRecipeRow.labelWrapDisplay, 'none', `${key} export recipe .dsh-label wrapper must be display:none when collapsed`)
    assert.ok(m.exportRecipeRow.iconCenterOffsetX <= 1, `${key} export recipe icon must be centered in 28px circle, offset=${m.exportRecipeRow.iconCenterOffsetX}px`)
    assert.ok(m.exportW <= 29, `${key} idle export must collapse to 28px icon, got ${m.exportW}px`)
    assert.ok(m.savedW <= 28, `${key} calm saved status must collapse to icon, got ${m.savedW}px`)
    assert.ok(m.trackTriggerW <= 27, `${key} track trigger must collapse to 26px icon, got ${m.trackTriggerW}px`)
    assert.ok(m.trackW <= 289, `${key} bottom dock track should tighten to <= 288px, got ${m.trackW}px`)
    assert.ok(m.tabLabelW > 10, `${key} bottom dock tabs keep concise labels at 760px`)
  }

  // Error save state & exporting progress state stay expanded with visible text even in compact mode
  assert.notEqual(measured.err760.savedDisplay, 'none', 'err760 must keep save failure text visible')
  assert.ok(measured.err760.savedLabelW > 10 && measured.err760.savedW > 32, `err760 save failure must keep visible label, got width=${measured.err760.savedW}px label=${measured.err760.savedLabelW}px`)
  assert.ok(measured.err760.exportW > 32, `err760 exporting button must expand for progress, got ${measured.err760.exportW}px`)

  // Pro wide mode keeps summary immediately beside zoom group (no double margin-left: auto split)
  assert.notEqual(measured.pro1440.summaryToZoomGap, null, 'pro1440 must show .workspace-timeline-summary')
  assert.ok(measured.pro1440.summaryToZoomGap <= 24, `pro1440 summary-to-zoom gap too large: ${measured.pro1440.summaryToZoomGap}px`)
  assert.ok(measured.dark1440.zoomRightInset <= 24, `dark1440 simple-mode zoom group must sit flush right, inset=${measured.dark1440.zoomRightInset}px`)

  // Light theme must visually separate root canvas and panel surface (no white-on-white)
  assert.notEqual(measured.light760.rootBg, measured.light760.panelBg, 'Light theme root and panel must have distinct tonal surfaces')

  // Compact bottom dock renders 3 balanced columns; 390px collapses labels to pure icons
  assert.equal(measured.dark390.savedDisplay, 'none', 'dark390 standalone must hide .workspace-saved so project title stays legible')
  assert.ok(measured.dark390.aiEditW <= 29, `dark390 standalone AI edit button must stay 28px, got ${measured.dark390.aiEditW}px`)
  assert.equal(measured.canvas390.savedDisplay, 'none', 'canvas390 portal must hide .workspace-saved so project title stays legible')
  assert.ok(measured.canvas390.aiEditW <= 29, `canvas390 portal AI edit button must stay 28px, got ${measured.canvas390.aiEditW}px`)
  for (const [key, m] of [['dark390', measured.dark390], ['canvas390', measured.canvas390]]) {
    assert.ok(m.trackW <= 193, `${key} bottom dock track must tighten to <= 192px, got ${m.trackW}px`)
    assert.ok(m.tabLabelW <= 2, `${key} bottom dock tab label must be visually hidden`)
  }
  for (const [key, m] of [['dark760', measured.dark760], ['light760', measured.light760], ['dark390', measured.dark390], ['canvas390', measured.canvas390]]) {
    assert.equal(m.tabCount, 3, `${key} expected 3 bottom workspace tabs`)
    assert.equal(m.trackGridCols.split(' ').length, 3, `${key} expected 3 grid columns, got ${m.trackGridCols}`)
    assert.ok(Math.abs(m.tabWidths[0] - m.tabWidths[2]) <= 2, `${key} tab widths unbalanced: ${JSON.stringify(m.tabWidths)}`)
  }
})
