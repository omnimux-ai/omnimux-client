import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { CLIP_CSS } from './styles.js'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const trackHeaderCssPath = join(clientDir, 'theme', 'track-header.css')

function extractInjectedCss(bundleText, stylesheetRelPath) {
  const marker = `omnimux-clip-css:${stylesheetRelPath}`
  const idx = bundleText.indexOf(marker)
  assert.notEqual(idx, -1, `Expected stylesheet marker ${marker} in lib/client.studio.js`)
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

const ICON_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/></svg>'

function buildTrackRow({ kind, isVisual, canMute, targetKind = null, locked = false, hidden = false, muted = false, renaming = false, grouped = false, outputLabel = '', audioDivider = false }) {
  const badgeTag = targetKind
    ? `<button type="button" class="workspace-track-badge" data-testid="track-type-badge" data-track-kind="${kind}" aria-label="${kind} track">${ICON_SVG}</button>`
    : `<span class="workspace-track-badge" data-testid="track-type-badge" data-track-kind="${kind}" role="img" aria-label="${kind} track">${ICON_SVG}</span>`
  const hasLabel = renaming || Boolean(outputLabel)
  return `
  <div data-timeline-track-header class="workspace-track-header flex items-center" data-track-kind="${kind}" ${kind === 'audio' ? 'data-header-audio="true"' : ''} ${audioDivider ? 'data-audio-divider="true"' : ''} ${locked ? 'data-locked="true"' : ''} ${renaming ? 'data-renaming="true"' : ''} style="height:48px;">
    ${badgeTag}
    ${hasLabel ? `<div class="workspace-track-label min-w-0 flex-1">
      ${renaming ? '<input aria-label="Track name" value="Main" style="width:100%;height:24px;" />' : ''}
      ${outputLabel ? `<span class="block truncate text-[10px] leading-tight text-fg-muted" data-clip-pro-only="true">${outputLabel}</span>` : ''}
    </div>` : ''}
    <div class="workspace-track-controls flex items-center shrink-0">
      ${grouped ? `<svg width="12" height="12" viewBox="0 0 24 24" data-clip-pro-only="true" aria-label="Track is grouped"><path d="M10 13a5 5 0 0 0 7.54.54"/></svg>` : ''}
      ${targetKind ? `<button type="button" data-clip-pro-only="true" aria-label="patch">${targetKind === 'audio' ? 'A' : 'V'}</button>` : ''}
      <button type="button" class="clip-track-action-btn" data-testid="track-lock-btn" data-track-action="lock" ${locked ? 'data-active="true"' : ''} aria-label="Lock track">${ICON_SVG}</button>
      ${isVisual
        ? `<button type="button" class="clip-track-action-btn" data-testid="track-hide-btn" data-track-action="hide" ${hidden ? 'data-active="true"' : ''} aria-label="Hide track">${ICON_SVG}</button>`
        : '<span class="clip-track-action-spacer" aria-hidden="true"></span>'}
      ${canMute
        ? `<button type="button" class="clip-track-action-btn" data-testid="track-mute-btn" data-track-action="mute" ${muted ? 'data-active="true"' : ''} aria-label="Mute track">${ICON_SVG}</button>`
        : '<span class="clip-track-action-spacer" aria-hidden="true"></span>'}
      ${kind === 'audio' ? '<button type="button" data-clip-pro-only="true" aria-label="solo">S</button>' : ''}
      <button type="button" data-clip-pro-only="true" aria-label="sync">${ICON_SVG}</button>
      <button type="button" class="clip-track-action-btn" data-testid="track-delete-btn" data-track-action="delete" ${locked ? 'disabled' : ''} aria-label="Delete Track">${ICON_SVG}</button>
    </div>
  </div>`
}

function buildScenario({ id, width, theme, compact, uiMode }) {
  const headerW = compact ? 132 : uiMode === 'pro' ? 180 : 144
  return `
  <div id="${id}" class="openreel-studio-root omnimux-clip-stage" data-clip-mode="standalone" data-clip-ui-mode="${uiMode}" data-clip-editing="true" data-theme="${theme}" style="position:relative;width:${width}px;height:420px;overflow:hidden;margin-bottom:12px;top:0;left:0;">
    <div class="editor-shell ${compact ? 'editor-compact' : ''} flex flex-col" style="width:100%;height:100%;">
      <div class="workspace-timeline-ruler-row flex shrink-0">
        <div style="width:${headerW}px;height:44px;flex-shrink:0;" class="border-r border-border">
          <div class="workspace-timeline-range-actions" style="height:100%;">
            <button type="button" class="workspace-timeline-range-summary" style="width:100%;height:100%;display:flex;border:0;background:transparent;">
              <span class="workspace-timeline-range-lines">
                <span class="workspace-timeline-range-row"><span class="workspace-timeline-range-key">入点</span><time class="workspace-timeline-range-time">00:00:00:00</time></span>
                <span class="workspace-timeline-range-row"><span class="workspace-timeline-range-key">出点</span><time class="workspace-timeline-range-time">00:02:19:02</time></span>
              </span>
            </button>
          </div>
        </div>
        <div class="flex-1" style="height:44px;"></div>
      </div>
      <div class="flex-1 flex overflow-hidden">
        <div class="track-headers-col" style="width:${headerW}px;flex-shrink:0;">
          ${buildTrackRow({ kind: 'video', isVisual: true, canMute: true, targetKind: 'video', hidden: true, grouped: true, outputLabel: '→ Master +2' })}
          ${buildTrackRow({ kind: 'text', isVisual: true, canMute: false })}
          ${buildTrackRow({ kind: 'image', isVisual: true, canMute: false, targetKind: 'video', locked: true })}
          ${buildTrackRow({ kind: 'graphics', isVisual: true, canMute: false, audioDivider: true })}
          ${buildTrackRow({ kind: 'audio', isVisual: false, canMute: true, targetKind: 'audio', muted: true })}
          ${buildTrackRow({ kind: 'audio', isVisual: true, canMute: true, targetKind: 'audio', grouped: true, outputLabel: '→ Bus A +1' })}
          ${buildTrackRow({ kind: 'video', isVisual: true, canMute: true, targetKind: 'video', renaming: true })}
        </div>
        <div class="flex-1" style="min-width:0;"></div>
      </div>
    </div>
  </div>`
}

test('E2E: built lib/client.js injects theme/track-header.css between media-gallery-card.css and simple-mode.css with track controls', () => {
  assert.equal(existsSync(bundlePath), true, 'Built client bundle lib/client.studio.js must exist before E2E check')
  const bundle = readFileSync(bundlePath, 'utf8')

  const galleryIdx = bundle.indexOf('omnimux-clip-css:theme/media-gallery-card.css')
  const trackIdx = bundle.indexOf('omnimux-clip-css:theme/track-header.css')
  const simpleIdx = bundle.indexOf('omnimux-clip-css:simple-mode/simple-mode.css')
  const appleIdx = bundle.indexOf('omnimux-clip-css:theme/apple-hig.css')

  assert.notEqual(galleryIdx, -1)
  assert.notEqual(trackIdx, -1)
  assert.notEqual(simpleIdx, -1)
  assert.notEqual(appleIdx, -1)
  assert.equal(trackIdx > galleryIdx && simpleIdx > trackIdx && appleIdx > simpleIdx, true)

  const injectedCss = extractInjectedCss(bundle, 'theme/track-header.css')
  const ast = postcss.parse(injectedCss, { from: trackHeaderCssPath })
  let simpleBtnWidth = null
  let compactBtnWidth = null
  let proBtnWidth = null
  let popoverBg = null
  ast.walkRules((rule) => {
    for (const sel of rule.selectors) {
      assert.match(sel, /^\.openreel-studio-root\b/, `Expected .openreel-studio-root scope: ${sel}`)
    }
    rule.walkDecls((decl) => {
      assert.equal(/#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|oklch)\s*\(/i.test(decl.value), false)
      if (rule.selectors.includes('.openreel-studio-root[data-clip-ui-mode="simple"] .editor-shell:not(.editor-compact) .workspace-track-controls > button.clip-track-action-btn') && decl.prop === 'width') {
        simpleBtnWidth = decl.value
      }
      if (rule.selectors.includes('.openreel-studio-root .editor-shell.editor-compact .workspace-track-controls > button.clip-track-action-btn') && decl.prop === 'width') {
        compactBtnWidth = decl.value
      }
      if (rule.selectors.includes('.openreel-studio-root[data-clip-ui-mode="pro"] .editor-shell:not(.editor-compact) .workspace-track-controls > button') && decl.prop === 'width') {
        proBtnWidth = decl.value
      }
      if (rule.selectors.includes('.openreel-studio-root .clip-track-delete-popover') && decl.prop === 'background') {
        popoverBg = decl.value
      }
    })
  })
  assert.equal(simpleBtnWidth, '22px')
  assert.equal(compactBtnWidth, '22px')
  assert.equal(proBtnWidth, '18px')
  assert.ok(popoverBg && popoverBg !== 'transparent', 'Delete confirmation popover background must remain opaque')

  for (const marker of [
    'track-type-badge',
    'track-lock-btn',
    'track-hide-btn',
    'track-mute-btn',
    'track-delete-btn',
    'track-delete-confirm-popover',
    'clip-track-action-btn',
    'clip-track-action-spacer',
    'Delete {0} track?',
    'Unlock track to delete',
  ]) {
    assert.equal(bundle.includes(marker), true, `Built bundle missing ${marker}`)
  }
  assert.equal(bundle.includes('workspace-track-name block'), false, 'Built bundle must not render workspace-track-name span')
  assert.equal(/aria-label["']?\s*:\s*[^,}]*Options for \{0\}/.test(bundle), false, 'Built bundle must not collapse compact track controls into Options dropdown')
  assert.equal(/className:\s*["']workspace-track-controls\b[^"']*["'][^}]{0,120}\bhidden\s*:/.test(bundle), false, 'Built bundle must not hide .workspace-track-controls in compact mode')
  assert.equal(/\bhidden\s*:[^,}]{1,40}className:\s*["']workspace-track-controls\b/.test(bundle), false, 'Built bundle must not hide .workspace-track-controls in compact mode')
})

test('E2E: real Chromium layout keeps icon-only badges, always-visible Lock/Visibility/Audio/Delete, aligned columns, and unclipped In/Out across modes and themes', () => {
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
      --dsw-alias-bg-layer-1: #232324;
      --dsw-alias-bg-layer-2: #2c2c2e;
      --dsw-alias-label-primary: #f9fafb;
      --dsw-alias-label-secondary: #cfd3d6;
      --dsw-alias-label-tertiary: #adb2b8;
      --dsw-alias-border-l1: rgba(255,255,255,0.06);
      --dsw-alias-border-l2: rgba(255,255,255,0.12);
      --dsw-alias-border-l3: rgba(255,255,255,0.16);
      --dsw-alias-interactive-bg-hover: rgba(255,255,255,0.08);
      --dsw-alias-interactive-bg-active: rgba(255,255,255,0.14);
      --dsw-alias-state-error-primary: #f87171;
      --dsw-alias-state-warn-primary: #f59e0b;
      --dsw-alias-state-warn-label: #fbbf24;
      --dsw-alias-brand-primary: #b0b2ff;
      --dsw-alias-label-primary-foreground: #0b0d12;
    }
    .openreel-studio-root[data-theme="light"] {
      --dsw-alias-bg-base: #ffffff;
      --dsw-alias-card-fill: #fafafa;
      --dsw-alias-bg-module-platform: #f5f6f7;
      --dsw-alias-bg-layer-1: #ffffff;
      --dsw-alias-bg-layer-2: #ffffff;
      --dsw-alias-label-primary: #0f1115;
      --dsw-alias-label-secondary: #61666b;
      --dsw-alias-label-tertiary: #81858c;
      --dsw-alias-border-l1: rgba(0,0,0,0.04);
      --dsw-alias-border-l2: rgba(0,0,0,0.10);
      --dsw-alias-border-l3: rgba(0,0,0,0.12);
      --dsw-alias-interactive-bg-hover: rgba(38,49,72,0.06);
      --dsw-alias-interactive-bg-active: rgba(38,49,72,0.10);
      --dsw-alias-state-error-primary: #dc2626;
      --dsw-alias-state-warn-primary: #d97706;
      --dsw-alias-state-warn-label: #b45309;
      --dsw-alias-brand-primary: #4f46e5;
      --dsw-alias-label-primary-foreground: #ffffff;
    }
  `
  const probeReset = `:where(.openreel-studio-root, .openreel-studio-root *) { box-sizing: content-box; }`
  const styles = [probeReset, hostVars, ...extracted, CLIP_CSS].join('\n')

  const scenarios = [
    { id: 'simple-dark-1440', width: 1440, theme: 'dark', compact: false, uiMode: 'simple', expectBtn: 22 },
    { id: 'simple-light-1440', width: 1440, theme: 'light', compact: false, uiMode: 'simple', expectBtn: 22 },
    { id: 'pro-dark-1440', width: 1440, theme: 'dark', compact: false, uiMode: 'pro', expectBtn: 18 },
    { id: 'compact-dark-760', width: 760, theme: 'dark', compact: true, uiMode: 'simple', expectBtn: 22 },
    { id: 'compact-light-760', width: 760, theme: 'light', compact: true, uiMode: 'simple', expectBtn: 22 },
    { id: 'compact-dark-390', width: 390, theme: 'dark', compact: true, uiMode: 'simple', expectBtn: 22 },
    { id: 'compact-pro-390', width: 390, theme: 'dark', compact: true, uiMode: 'pro', expectBtn: 22 },
  ]
  const html = scenarios.map(buildScenario).join('\n')

  const measured = runStyleDomProbe({
    name: 'clip-track-header-compact',
    viewportHeight: 3400,
    styles,
    html,
    measure: () => {
      const centerX = (el) => {
        const r = el.getBoundingClientRect()
        return (r.left + r.right) / 2
      }
      const out = []
      for (const id of [
        'simple-dark-1440',
        'simple-light-1440',
        'pro-dark-1440',
        'compact-dark-760',
        'compact-light-760',
        'compact-dark-390',
        'compact-pro-390',
      ]) {
        const root = document.getElementById(id)
        const rangeRows = [...root.querySelectorAll('.workspace-timeline-range-row')].map((r) => ({
          h: r.getBoundingClientRect().height,
          overflow: r.scrollWidth > r.clientWidth + 1,
        }))
        const rangeBtn = root.querySelector('.workspace-timeline-range-summary')
        const rows = [...root.querySelectorAll('[data-timeline-track-header]')].map((row) => {
          const rr = row.getBoundingClientRect()
          const rowStyle = getComputedStyle(row)
          const badge = row.querySelector('[data-testid="track-type-badge"]')
          const badgeSvg = badge?.querySelector('svg')
          const badgeStyle = badge ? getComputedStyle(badge) : null
          const beforeStyle = getComputedStyle(row, '::before')
          const label = row.querySelector('.workspace-track-label')
          const labelStyle = label ? getComputedStyle(label) : null
          const controls = row.querySelector('.workspace-track-controls')
          const controlsDisplay = getComputedStyle(controls).display
          const visibleBtns = [...controls.querySelectorAll('button')].filter((b) => getComputedStyle(b).display !== 'none')
          let overlap = false
          for (let i = 0; i < visibleBtns.length; i++) {
            for (let j = i + 1; j < visibleBtns.length; j++) {
              const a = visibleBtns.at(i).getBoundingClientRect()
              const b = visibleBtns.at(j).getBoundingClientRect()
              if (!(a.right <= b.left + 0.5 || b.right <= a.left + 0.5)) overlap = true
            }
          }
          const testidRect = (tid) => {
            const el = row.querySelector(`[data-testid="${tid}"]`)
            if (!el) return null
            const st = getComputedStyle(el)
            if (st.display === 'none' || st.visibility === 'hidden') return null
            const r = el.getBoundingClientRect()
            return { w: r.width, h: r.height, cx: (r.left + r.right) / 2, right: r.right }
          }
          return {
            kind: row.dataset.trackKind,
            audioDivider: row.dataset.audioDivider === 'true',
            renaming: row.dataset.renaming === 'true',
            rowPosition: rowStyle.position,
            rowBoxShadow: rowStyle.boxShadow,
            rowRight: rr.right,
            rowScrollOverflow: row.scrollWidth > row.clientWidth + 1,
            labelMinWidth: labelStyle ? labelStyle.minWidth : null,
            beforeHeight: parseFloat(beforeStyle.height),
            badgeText: (badge?.textContent ?? '').trim(),
            badgeW: badge?.getBoundingClientRect().width ?? 0,
            badgeSvgVisible: Boolean(badgeSvg && badgeSvg.getBoundingClientRect().width >= 12),
            badgeBg: badgeStyle?.backgroundColor ?? '',
            controlsDisplay,
            overflowRight: visibleBtns.some((b) => b.getBoundingClientRect().right > rr.right + 0.5),
            overlap,
            lock: testidRect('track-lock-btn'),
            hide: testidRect('track-hide-btn'),
            mute: testidRect('track-mute-btn'),
            del: testidRect('track-delete-btn'),
            badgeCx: badge ? centerX(badge) : null,
          }
        })
        out.push({
          id,
          rootOverflow: root.scrollWidth > root.clientWidth + 1,
          rangeBtnOverflow: rangeBtn.scrollWidth > rangeBtn.clientWidth + 1,
          rangeRows,
          rows,
        })
      }
      return out
    },
  })

  for (const s of scenarios) {
    const res = measured.find((item) => item.id === s.id)
    assert.ok(res, `Missing measured result for ${s.id}`)
    assert.equal(res.rootOverflow, false, `${s.id} has horizontal overflow`)
    assert.equal(res.rangeBtnOverflow, false, `${s.id} In/Out range summary overflows`)
    for (const r of res.rangeRows) {
      assert.ok(r.h <= 18, `${s.id} In/Out row wrapped: ${r.h}px`)
      assert.equal(r.overflow, false, `${s.id} In/Out row overflows horizontally`)
    }

    const activeRows = res.rows.filter((r) => !r.renaming)
    const renamingRow = res.rows.find((r) => r.renaming)
    assert.equal(renamingRow.controlsDisplay, 'none', `${s.id} renaming row must hide track controls`)

    for (const r of activeRows) {
      assert.equal(r.rowPosition, 'relative', `${s.id} ${r.kind} track header must establish relative positioning for ::before`)
      assert.ok(r.beforeHeight > 0 && r.beforeHeight <= 32, `${s.id} ${r.kind} ::before rail bar escaped row bounds: ${r.beforeHeight}px`)
      assert.equal(r.rowScrollOverflow, false, `${s.id} ${r.kind} track header overflows horizontally`)
      if (r.labelMinWidth !== null) {
        assert.equal(r.labelMinWidth, '0px', `${s.id} ${r.kind} label must shrink (min-width: 0px), got ${r.labelMinWidth}`)
      }
      if (r.audioDivider && s.theme === 'light') {
        assert.equal(r.rowBoxShadow.includes('rgb(31, 32, 36)'), false, `${s.id} light theme audio divider leaked dark #1f2024 inset shadow: ${r.rowBoxShadow}`)
      }
      assert.equal(r.badgeText, '', `${s.id} ${r.kind} badge must be icon-only with no text`)
      assert.equal(r.badgeSvgVisible, true, `${s.id} ${r.kind} badge SVG must be visible`)
      assert.ok(r.badgeW <= 22.5, `${s.id} ${r.kind} badge too wide: ${r.badgeW}`)
      assert.equal(r.badgeBg, 'rgba(0, 0, 0, 0)', `${s.id} ${r.kind} untargeted badge must have transparent background, got ${r.badgeBg}`)
      assert.notEqual(r.controlsDisplay, 'none', `${s.id} ${r.kind} controls must stay visible`)
      assert.equal(r.overflowRight, false, `${s.id} ${r.kind} button overflows header right edge`)
      assert.equal(r.overlap, false, `${s.id} ${r.kind} adjacent buttons overlap`)

      // Lock and Delete always present on every track with right padding preserved
      for (const [label, btn] of [['lock', r.lock], ['delete', r.del]]) {
        assert.ok(btn, `${s.id} ${r.kind} missing visible ${label} button`)
        assert.ok(Math.abs(btn.w - s.expectBtn) <= 1 && Math.abs(btn.h - s.expectBtn) <= 1, `${s.id} ${r.kind} ${label} size mismatch: ${JSON.stringify(btn)}`)
      }
      assert.ok(r.del.right <= r.rowRight - 5, `${s.id} ${r.kind} right padding crushed: delRight=${r.del.right} rowRight=${r.rowRight}`)
      if (r.kind !== 'audio') {
        assert.ok(r.hide, `${s.id} ${r.kind} missing visible hide button`)
        assert.ok(Math.abs(r.hide.w - s.expectBtn) <= 1, `${s.id} ${r.kind} hide size mismatch`)
      }
      if (r.kind === 'video' || r.kind === 'audio') {
        assert.ok(r.mute, `${s.id} ${r.kind} missing visible mute button`)
        assert.ok(Math.abs(r.mute.w - s.expectBtn) <= 1, `${s.id} ${r.kind} mute size mismatch`)
      }
    }

    // Simple and Compact modes keep Lock / Visibility / Audio / Delete aligned in straight columns
    if (s.compact || s.uiMode === 'simple') {
      const videoRow = activeRows.find((r) => r.kind === 'video')
      const textRow = activeRows.find((r) => r.kind === 'text')
      const audioRow = activeRows.find((r) => r.kind === 'audio')
      assert.ok(Math.abs(videoRow.lock.cx - audioRow.lock.cx) <= 1, `${s.id} lock column misaligned`)
      assert.ok(Math.abs(videoRow.lock.cx - textRow.lock.cx) <= 1, `${s.id} text lock column misaligned`)
      assert.ok(Math.abs(videoRow.hide.cx - textRow.hide.cx) <= 1, `${s.id} hide column misaligned`)
      assert.ok(Math.abs(videoRow.mute.cx - audioRow.mute.cx) <= 1, `${s.id} mute column misaligned`)
      assert.ok(Math.abs(videoRow.del.cx - audioRow.del.cx) <= 1, `${s.id} delete column misaligned`)
    }
  }
})

test('E2E: coarse-pointer touch media preserves 22px compact controls and ::after hit expansion', () => {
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
  const responsiveCss = extractInjectedCss(bundle, 'openreel/web/components/editor/editor-responsive.css')
  const trackHeaderCss = extractInjectedCss(bundle, 'theme/track-header.css')
  const coarseMediaRe = /@media\s*\(\s*hover\s*:\s*none\s*\)\s*and\s*\(\s*pointer\s*:\s*coarse\s*\)/gi
  assert.match(responsiveCss, coarseMediaRe, 'editor-responsive.css must contain coarse-pointer media rule')
  assert.match(trackHeaderCss, coarseMediaRe, 'track-header.css must contain coarse-pointer media rule')

  const extracted = sheetOrder.map((rel) =>
    extractInjectedCss(bundle, rel).replace(coarseMediaRe, '@media all'),
  )
  const hostVars = `
    .openreel-studio-root[data-theme="dark"] {
      --dsw-alias-bg-base: #151517;
      --dsw-alias-bg-layer-1: #232324;
      --dsw-alias-bg-layer-2: #2c2c2e;
      --dsw-alias-label-primary: #f9fafb;
      --dsw-alias-label-secondary: #cfd3d6;
      --dsw-alias-label-tertiary: #adb2b8;
      --dsw-alias-border-l2: rgba(255,255,255,0.12);
      --dsw-alias-border-l3: rgba(255,255,255,0.16);
    }
    .openreel-studio-root[data-theme="light"] {
      --dsw-alias-bg-base: #ffffff;
      --dsw-alias-bg-layer-1: #ffffff;
      --dsw-alias-bg-layer-2: #ffffff;
      --dsw-alias-label-primary: #0f1115;
      --dsw-alias-label-secondary: #61666b;
      --dsw-alias-label-tertiary: #81858c;
      --dsw-alias-border-l2: rgba(0,0,0,0.10);
      --dsw-alias-border-l3: rgba(0,0,0,0.12);
    }
  `
  const probeReset = `:where(.openreel-studio-root, .openreel-studio-root *) { box-sizing: content-box; }`
  const styles = [probeReset, hostVars, ...extracted, CLIP_CSS].join('\n')
  const scenarios = [
    { id: 'compact-dark-390', width: 390, theme: 'dark', compact: true, uiMode: 'simple' },
    { id: 'compact-light-760', width: 760, theme: 'light', compact: true, uiMode: 'simple' },
  ]
  const html = scenarios.map(buildScenario).join('\n')

  const measured = runStyleDomProbe({
    name: 'clip-track-header-coarse',
    viewportHeight: 1000,
    styles,
    html,
    measure: () => {
      const out = []
      for (const id of ['compact-dark-390', 'compact-light-760']) {
        const root = document.getElementById(id)
        const rows = [...root.querySelectorAll('[data-timeline-track-header]')].filter((row) => row.dataset.renaming !== 'true').map((row) => {
          const badge = row.querySelector('[data-testid="track-type-badge"]')
          const badgeRect = badge.getBoundingClientRect()
          const badgeStyle = getComputedStyle(badge)
          const badgeAfter = getComputedStyle(badge, '::after')
          const controls = row.querySelector('.workspace-track-controls')
          const buttons = [...controls.querySelectorAll('button.clip-track-action-btn')].filter((b) => getComputedStyle(b).display !== 'none')
          let overlap = false
          for (let i = 0; i < buttons.length; i++) {
            for (let j = i + 1; j < buttons.length; j++) {
              const a = buttons.at(i).getBoundingClientRect()
              const b = buttons.at(j).getBoundingClientRect()
              if (!(a.right <= b.left + 0.5 || b.right <= a.left + 0.5)) overlap = true
            }
          }
          const rowRect = row.getBoundingClientRect()
          const metrics = buttons.map((btn) => {
            const st = getComputedStyle(btn)
            const after = getComputedStyle(btn, '::after')
            const r = btn.getBoundingClientRect()
            return {
              w: r.width,
              h: r.height,
              minW: st.minWidth,
              minH: st.minHeight,
              pos: st.position,
              afterContent: after.content,
              afterPos: after.position,
              afterTop: after.top,
              afterBottom: after.bottom,
              afterLeft: after.left,
              afterRight: after.right,
              overflowRight: r.right > rowRect.right + 0.5,
            }
          })
          return {
            kind: row.dataset.trackKind,
            badgeIsButton: badge.tagName === 'BUTTON',
            badgeW: badgeRect.width,
            badgeH: badgeRect.height,
            badgeMinW: badgeStyle.minWidth,
            badgeMinH: badgeStyle.minHeight,
            badgePos: badgeStyle.position,
            badgeAfterContent: badgeAfter.content,
            badgeAfterPos: badgeAfter.position,
            badgeAfterTop: badgeAfter.top,
            badgeAfterBottom: badgeAfter.bottom,
            badgeAfterLeft: badgeAfter.left,
            badgeAfterRight: badgeAfter.right,
            overlap,
            buttons: metrics,
          }
        })
        out.push({
          id,
          rootOverflow: root.scrollWidth > root.clientWidth + 1,
          rows,
        })
      }
      return out
    },
  })

  for (const s of scenarios) {
    const res = measured.find((item) => item.id === s.id)
    assert.ok(res, `Missing coarse-pointer result for ${s.id}`)
    assert.equal(res.rootOverflow, false, `${s.id} overflows under coarse pointer`)
    for (const row of res.rows) {
      assert.ok(Math.abs(row.badgeW - 20) <= 1 && Math.abs(row.badgeH - 20) <= 1, `${s.id} ${row.kind} badge inflated under coarse pointer: ${row.badgeW}x${row.badgeH}`)
      assert.equal(row.badgeMinW, '0px', `${s.id} ${row.kind} badge min-width must remain 0px`)
      assert.equal(row.badgeMinH, '0px', `${s.id} ${row.kind} badge min-height must remain 0px`)
      assert.equal(row.badgePos, 'relative', `${s.id} ${row.kind} badge must anchor ::after`)
      if (row.badgeIsButton) {
        assert.notEqual(row.badgeAfterContent, 'none', `${s.id} ${row.kind} badge ::after hit zone missing`)
        assert.equal(row.badgeAfterPos, 'absolute', `${s.id} ${row.kind} badge ::after must be absolute`)
        assert.equal(row.badgeAfterTop, '-6px')
        assert.equal(row.badgeAfterBottom, '-6px')
        assert.equal(row.badgeAfterLeft, '-1px')
        assert.equal(row.badgeAfterRight, '-1px')
      }
      assert.equal(row.overlap, false, `${s.id} ${row.kind} buttons overlap under coarse pointer`)
      assert.ok(row.buttons.length >= 2, `${s.id} ${row.kind} expected visible track action buttons`)
      for (const btn of row.buttons) {
        assert.ok(Math.abs(btn.w - 22) <= 1 && Math.abs(btn.h - 22) <= 1, `${s.id} ${row.kind} button size inflated: ${btn.w}x${btn.h}`)
        assert.equal(btn.minW, '0px', `${s.id} ${row.kind} min-width must remain 0px`)
        assert.equal(btn.minH, '0px', `${s.id} ${row.kind} min-height must remain 0px`)
        assert.equal(btn.pos, 'relative', `${s.id} ${row.kind} button must anchor ::after`)
        assert.notEqual(btn.afterContent, 'none', `${s.id} ${row.kind} ::after hit zone missing`)
        assert.equal(btn.afterPos, 'absolute', `${s.id} ${row.kind} ::after must be absolute`)
        assert.equal(btn.afterTop, '-6px')
        assert.equal(btn.afterBottom, '-6px')
        assert.equal(btn.afterLeft, '-1px')
        assert.equal(btn.afterRight, '-1px')
        assert.equal(btn.overflowRight, false, `${s.id} ${row.kind} button overflows header right edge`)
      }
    }
  }
})
