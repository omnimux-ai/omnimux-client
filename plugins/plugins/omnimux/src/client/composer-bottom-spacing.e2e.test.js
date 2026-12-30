import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPOSER_COMPACT_CSS } from './composer-compact.js'
import { HUB_CSS } from './styles.js'
import { GUIDE_CSS } from '@omnimux/client-shared/session-guide-styles'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

/**
 * Real Chromium regression test for composer bottom clearance alignment (Issue #1185).
 *
 * Mirrors upstream `ConversationRoot.module.css` + `InputBar.module.css` geometry
 * without a global `* { box-sizing: border-box }` reset so box-model defects remain visible.
 */

const UPSTREAM_STYLES = `
  /* Restore content-box inside .cb-probe so we prove spacing does not rely on fixture reset */
  :where(.cb-probe, .cb-probe *) { box-sizing: content-box; }
  html, body {
    margin: 0;
    padding: 0;
    font: 14px/24px system-ui, -apple-system, 'PingFang SC', sans-serif;
    background: #151517;
    color: #f4f4f5;
  }
  .scenario {
    position: relative;
    margin: 12px;
    border: 0;
  }
  .body_conv {
    --dsh-composer-side-clearance: 16px;
    --dsh-chat-content-width: 680px;
    --dsh-composer-card-max-width: calc(var(--dsh-chat-content-width) + 32px);
    position: relative;
    display: flex;
    flex-direction: column;
    height: 220px;
    background: #18181b;
  }
  .embeddedBody {
    --dsh-composer-side-clearance: 8px;
    --dsh-chat-content-width: min(calc(100% - 32px), 880px);
    --dsh-composer-card-max-width: min(calc(100% - 16px), 912px);
  }
  .scrollBody {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    overflow-y: auto;
  }
  .composerStack {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .composerSeat {
    display: flex;
    flex: none;
    flex-direction: column;
    margin-top: auto;
  }
  .composerHero {
    align-self: center;
    gap: 8px;
    padding-bottom: 32px;
    width: min(calc(var(--dsh-composer-card-max-width) + 2 * var(--dsh-composer-side-clearance)), 100%);
  }
  .InputBar_root {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 0 var(--dsh-composer-side-clearance) 4px;
  }
  .InputBar_hero {
    padding: 0 var(--dsh-composer-side-clearance);
  }
  .InputBar_dock {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    max-width: 100%;
    padding-top: 4px;
  }
  .InputBar_root:not(.InputBar_hero) > .InputBar_dock {
    min-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px));
  }
  .InputBar_card {
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: 100%;
    max-width: var(--dsh-composer-card-max-width);
    padding: 12px 14px 8px;
    border-radius: 16px;
    background: #2c2c2e;
  }
  .InputBar_card_light {
    background: #f7f7f8;
    color: #18181b;
  }
  .InputBar_row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 32px;
  }
  .StatsLine_root {
    display: inline-flex;
  }
  .ContextMeter_root {
    display: inline-flex;
  }
  .frame_mock {
    display: block;
    width: 100%;
  }
  .starter-guide-mock {
    height: 24px;
  }
  .slot-contents-mock {
    display: contents;
  }
  .heroWorkspaceRow {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
  }
`

function buildFixtureHtml({ htmlAttrs = '', bodyClass = '', rootWidth = 520, phase = 'active', embedded = false, starterHost = false, dockOpen = false, includeHeroShell = false, includeGuide = false, compactGuide = false, includeNotice = false, includeWorkspaceRow = false, useSlotWrappers = false, contentBox = false, light = false }) {
  const variantClass = phase === 'hero' ? 'InputBar_hero' : ''
  const hostAttrs = `${starterHost ? ' data-omnimux-starter-host=""' : ''}${dockOpen ? ' data-omnimux-dock-open=""' : ''}`
  const stackClass = phase === 'hero' ? 'composerStack composerHero' : 'composerStack'
  const cardClass = light ? 'InputBar_card InputBar_card_light' : 'InputBar_card'
  const guideClasses = `starter-guide-mock omnimux-starter-guide${compactGuide ? ' is-compact' : ''}`
  const guideAttrs = `data-omnimux-starter-guide=""${compactGuide ? ' data-compact="true"' : ''}`
  const guideInner = `${includeNotice ? '<div class="omnimux-starter-notice" role="status">Notice</div>' : 'Guide'}`
  const guideNode = includeGuide
    ? `<section class="${guideClasses}" ${guideAttrs}>${guideInner}</section>`
    : ''
  const wrappedGuide = useSlotWrappers && includeGuide
    ? `<div class="slot-contents-mock" data-slot="conversation.input.dock"><div class="slot-contents-mock" data-slot-item="">${guideNode}</div></div>`
    : guideNode
  const inputBarNode = `
    <div class="InputBar_root ${variantClass}" data-probe-root>
      <div class="${cardClass}" data-composer-card="">
        <div>发消息或创建任务</div>
        <div class="InputBar_row"><span>+</span><span>发送</span></div>
      </div>
      <div class="InputBar_dock" data-composer-dock="">
        <div data-slot="conversation.composer.dock">
          <span class="StatsLine_root">1 轮 2 步</span>
        </div>
        <span class="ContextMeter_root">35%</span>
      </div>
    </div>
  `
  const wrappedInputBar = useSlotWrappers
    ? `<div class="slot-contents-mock" data-slot="conversation.composer.bar">${inputBarNode}</div>`
    : inputBarNode
  return `
    <div id="probe-host" ${htmlAttrs} class="${contentBox ? 'cb-probe' : ''}" style="width:${rootWidth}px;">
      <div class="dshDesktopFrame frame_mock">
        <div class="body_conv ${embedded ? 'embeddedBody' : ''}" data-phase="${phase}"${hostAttrs}>
          <div class="scrollBody" data-conversation-scroll="">
            <div class="composerSeat" data-composer-seat="">
              <div class="${stackClass}">
                ${includeHeroShell ? '<div style="height:20px;">Hero</div>' : ''}
                ${includeWorkspaceRow ? '<div class="heroWorkspaceRow" data-probe-ws><span>工作区</span><span>OmniMux</span></div>' : ''}
                ${wrappedGuide}
                ${wrappedInputBar}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `
}

const SCENARIO_CSS = `${UPSTREAM_STYLES}\n${HUB_CSS}\n${GUIDE_CSS}\n${COMPOSER_COMPACT_CSS}`
const COMPACT_FIRST_CSS = `${UPSTREAM_STYLES}\n${HUB_CSS}\n${COMPOSER_COMPACT_CSS}\n${GUIDE_CSS}`

function probeRealHtml({ name, htmlAttrs = {}, bodyClass = '', styles = SCENARIO_CSS, ...fixture }) {
  const applyAttrs = Object.entries(htmlAttrs)
    .map(([k, v]) => `document.documentElement.setAttribute(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
    .join('\n')
  const applyBody = bodyClass
    ? `document.body.setAttribute('data-ds-dark-theme', '');`
    : ''
  return runStyleDomProbe({
    name,
    styles,
    viewportHeight: 400,
    html: buildFixtureHtml(fixture),
    measure: `() => {
      ${applyAttrs}
      ${applyBody}
      const seat = document.querySelector('[data-composer-seat]');
      const root = document.querySelector('[data-probe-root]');
      const card = document.querySelector('[data-composer-card]');
      const dock = document.querySelector('[data-composer-dock]');
      const hero = document.querySelector('.composerHero');
      const guide = document.querySelector('.omnimux-starter-guide');
      const ws = document.querySelector('[data-probe-ws]');
      void seat.offsetHeight;
      const seatRect = seat.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const dockRect = dock.getBoundingClientRect();
      const dockStyle = getComputedStyle(dock);
      const rootStyle = getComputedStyle(root);
      const heroStyle = hero ? getComputedStyle(hero) : null;
      const guideStyle = guide ? getComputedStyle(guide) : null;
      const guideRect = guide ? guide.getBoundingClientRect() : null;
      const wsRect = ws ? ws.getBoundingClientRect() : null;
      const r = (n) => Math.round(n * 10) / 10;
      return {
        dockDisplay: dockStyle.display,
        dockHeight: r(dockRect.height),
        guideDisplay: guideStyle ? guideStyle.display : null,
        guideHeight: guideRect ? r(guideRect.height) : 0,
        rootPaddingLeft: rootStyle.paddingLeft,
        rootPaddingRight: rootStyle.paddingRight,
        rootPaddingBottom: rootStyle.paddingBottom,
        heroPaddingBottom: heroStyle ? heroStyle.paddingBottom : null,
        leftGap: r(cardRect.left - rootRect.left),
        rightGap: r(rootRect.right - cardRect.right),
        bottomGap: r(seatRect.bottom - cardRect.bottom),
        rootBottomGap: r(rootRect.bottom - cardRect.bottom),
        rowLeftGap: wsRect ? r(wsRect.left - seatRect.left) : null,
        rowRightGap: wsRect ? r(seatRect.right - wsRect.right) : null,
        workspaceToCardGap: wsRect ? r(cardRect.top - wsRect.bottom) : null,
      };
    }`,
  })
}

test('composer bottom clearance matches side clearance across all 8 runtime states in Chromium', () => {
  // 1. Active + Split-Compact (dark & light, 520px col -> 12px)
  for (const [label, light] of [['dark', false], ['light', true]]) {
    const m = probeRealHtml({
      name: `composer_bottom_split_${label}`,
      htmlAttrs: { 'data-omnimux-split-compact': '' },
      bodyClass: light ? '' : 'dark',
      rootWidth: 520,
      phase: 'active',
      light,
    })
    assert.equal(m.dockDisplay, 'none', `split-compact ${label}: dock must be collapsed`)
    assert.equal(m.dockHeight, 0, `split-compact ${label}: dock height must be 0`)
    assert.ok(Math.abs(m.bottomGap - 12) <= 1, `split-compact ${label}: bottomGap should be ~12px, got ${m.bottomGap}`)
    assert.ok(Math.abs(m.bottomGap - m.leftGap) <= 1, `split-compact ${label}: bottomGap (${m.bottomGap}) must match leftGap (${m.leftGap})`)
    assert.ok(Math.abs(m.leftGap - m.rightGap) <= 1, `split-compact ${label}: leftGap (${m.leftGap}) must match rightGap (${m.rightGap})`)
  }

  // 2. Active + Fullscreen (1440px wide & 390px narrow -> 16px)
  const fullWide = probeRealHtml({
    name: 'composer_bottom_full_wide',
    rootWidth: 1440,
    phase: 'active',
  })
  assert.equal(fullWide.dockDisplay, 'none')
  assert.ok(Math.abs(fullWide.bottomGap - 16) <= 1, `fullscreen wide: bottomGap should be ~16px, got ${fullWide.bottomGap}`)

  const fullNarrow = probeRealHtml({
    name: 'composer_bottom_full_narrow',
    rootWidth: 390,
    phase: 'active',
  })
  assert.equal(fullNarrow.dockDisplay, 'none')
  assert.ok(Math.abs(fullNarrow.leftGap - 16) <= 1, `fullscreen narrow: leftGap should be ~16px, got ${fullNarrow.leftGap}`)
  assert.ok(Math.abs(fullNarrow.rightGap - 16) <= 1, `fullscreen narrow: rightGap should be ~16px, got ${fullNarrow.rightGap}`)
  assert.ok(Math.abs(fullNarrow.bottomGap - 16) <= 1, `fullscreen narrow: bottomGap should be ~16px, got ${fullNarrow.bottomGap}`)

  // 3. Active + Embedded (--dsh-composer-side-clearance: 8px; note upstream card max-width is
  // min(calc(100% - 16px), 912px), so card visual inset is 16px while root clearance is 8px on L/R/B)
  const embedded = probeRealHtml({
    name: 'composer_bottom_embedded',
    rootWidth: 420,
    phase: 'active',
    embedded: true,
  })
  assert.equal(embedded.dockDisplay, 'none')
  assert.equal(embedded.rootPaddingLeft, '8px', `embedded: rootPaddingLeft must be 8px, got ${embedded.rootPaddingLeft}`)
  assert.equal(embedded.rootPaddingRight, '8px', `embedded: rootPaddingRight must be 8px, got ${embedded.rootPaddingRight}`)
  assert.equal(embedded.rootPaddingBottom, '8px', `embedded: rootPaddingBottom must be 8px, got ${embedded.rootPaddingBottom}`)
  assert.ok(Math.abs(embedded.bottomGap - 8) <= 1, `embedded: bottomGap should be ~8px, got ${embedded.bottomGap}`)
  assert.ok(Math.abs(embedded.leftGap - embedded.rightGap) <= 1, `embedded: leftGap (${embedded.leftGap}) must match rightGap (${embedded.rightGap})`)

  // 4. Hero + Split-Compact with [data-omnimux-starter-host] (360px -> 16px per GUIDE_CSS)
  const splitHero = probeRealHtml({
    name: 'composer_bottom_split_hero',
    htmlAttrs: { 'data-omnimux-split-compact': '' },
    rootWidth: 360,
    phase: 'hero',
    starterHost: true,
    includeHeroShell: true,
  })
  assert.equal(splitHero.dockDisplay, 'none')
  assert.ok(Math.abs(splitHero.leftGap - 16) <= 1, `split hero: leftGap should be ~16px, got ${splitHero.leftGap}`)
  assert.ok(Math.abs(splitHero.rightGap - 16) <= 1, `split hero: rightGap should be ~16px, got ${splitHero.rightGap}`)
  assert.ok(Math.abs(splitHero.bottomGap - 16) <= 1, `split hero: bottomGap should be ~16px, got ${splitHero.bottomGap}`)

  // 5. Hero + Fullscreen with [data-omnimux-starter-host] (1440px -> InputBar root paddingBottom 0px)
  const fullStarterHero = probeRealHtml({
    name: 'composer_bottom_full_starter',
    rootWidth: 1440,
    phase: 'hero',
    starterHost: true,
    includeHeroShell: true,
    includeGuide: true,
  })
  assert.equal(fullStarterHero.dockDisplay, 'none')
  assert.equal(fullStarterHero.rootPaddingBottom, '0px', `fullscreen starter-host: root paddingBottom must be 0px, got ${fullStarterHero.rootPaddingBottom}`)

  // 6. Hero + Fullscreen without starter-host (1440px -> 16px, composerHero paddingBottom 0px)
  const fullPlainHero = probeRealHtml({
    name: 'composer_bottom_full_hero',
    rootWidth: 1440,
    phase: 'hero',
    includeHeroShell: true,
  })
  assert.equal(fullPlainHero.dockDisplay, 'none')
  assert.equal(fullPlainHero.heroPaddingBottom, '0px', `fullscreen plain hero: composerHero paddingBottom must be 0px, got ${fullPlainHero.heroPaddingBottom}`)
  assert.ok(Math.abs(fullPlainHero.bottomGap - 16) <= 1, `fullscreen plain hero: bottomGap should be ~16px, got ${fullPlainHero.bottomGap}`)

  // 7. Docked-open [data-omnimux-starter-host][data-omnimux-dock-open] under short density -> 0px
  const dockedOpen = probeRealHtml({
    name: 'composer_bottom_docked_open',
    htmlAttrs: { 'data-omnimux-composer-density': 'short' },
    rootWidth: 520,
    phase: 'hero',
    starterHost: true,
    dockOpen: true,
  })
  assert.equal(dockedOpen.dockDisplay, 'none')
  assert.equal(dockedOpen.rootPaddingBottom, '0px', `docked-open: root paddingBottom must be 0px, got ${dockedOpen.rootPaddingBottom}`)

  // 8. Explicit content-box reset container: split-compact (12px) and narrow active (16px)
  const cbSplit = probeRealHtml({
    name: 'composer_bottom_cb_split',
    htmlAttrs: { 'data-omnimux-split-compact': '' },
    rootWidth: 520,
    phase: 'active',
    contentBox: true,
  })
  assert.equal(cbSplit.dockDisplay, 'none')
  assert.ok(Math.abs(cbSplit.bottomGap - 12) <= 1, `content-box split: bottomGap should be ~12px, got ${cbSplit.bottomGap}`)

  const cbNarrow = probeRealHtml({
    name: 'composer_bottom_cb_narrow',
    rootWidth: 390,
    phase: 'active',
    contentBox: true,
  })
  assert.equal(cbNarrow.dockDisplay, 'none')
  assert.ok(Math.abs(cbNarrow.bottomGap - 16) <= 1, `content-box narrow: bottomGap should be ~16px, got ${cbNarrow.bottomGap}`)
})

test('pre-submit hero and post-submit active composer share identical bottom and side clearances (#1642)', () => {
  // Rightbar-open split mode: dark/light and both stylesheet injection orders must match at 12px.
  const rightbarVariants = [
    { label: 'dark_guide_last', light: false, styles: COMPACT_FIRST_CSS },
    { label: 'light_guide_last', light: true, styles: COMPACT_FIRST_CSS },
    { label: 'dark_compact_last', light: false, styles: SCENARIO_CSS },
    { label: 'light_compact_last', light: true, styles: SCENARIO_CSS },
  ]
  for (const variant of rightbarVariants) {
    const htmlAttrs = {
      'data-omnimux-rightbar-open': 'true',
      'data-omnimux-split-compact': 'true',
    }
    const bodyClass = variant.light ? '' : 'dark'
    const hero = probeRealHtml({
      name: `parity_rb_hero_${variant.label}`,
      htmlAttrs,
      bodyClass,
      styles: variant.styles,
      rootWidth: 520,
      phase: 'hero',
      starterHost: true,
      includeHeroShell: true,
      includeWorkspaceRow: true,
      includeGuide: true,
      compactGuide: true,
      useSlotWrappers: true,
      light: variant.light,
    })
    const active = probeRealHtml({
      name: `parity_rb_active_${variant.label}`,
      htmlAttrs,
      bodyClass,
      styles: variant.styles,
      rootWidth: 520,
      phase: 'active',
      useSlotWrappers: true,
      light: variant.light,
    })
    assert.equal(hero.guideDisplay, 'none', `${variant.label}: compact guide must leave flex flow`)
    assert.equal(hero.guideHeight, 0, `${variant.label}: compact guide height must be 0`)
    assert.ok(Math.abs(hero.bottomGap - 12) <= 1, `${variant.label}: hero bottomGap must be ~12px, got ${hero.bottomGap}`)
    assert.ok(Math.abs(active.bottomGap - 12) <= 1, `${variant.label}: active bottomGap must be ~12px, got ${active.bottomGap}`)
    assert.ok(Math.abs(hero.bottomGap - active.bottomGap) <= 1, `${variant.label}: bottomGap mismatch hero=${hero.bottomGap} active=${active.bottomGap}`)
    assert.ok(Math.abs(hero.leftGap - 12) <= 1 && Math.abs(active.leftGap - 12) <= 1, `${variant.label}: leftGap mismatch hero=${hero.leftGap} active=${active.leftGap}`)
    assert.ok(Math.abs(hero.rightGap - 12) <= 1 && Math.abs(active.rightGap - 12) <= 1, `${variant.label}: rightGap mismatch hero=${hero.rightGap} active=${active.rightGap}`)
    assert.ok(Math.abs(hero.rowLeftGap - hero.leftGap) <= 1, `${variant.label}: heroWorkspaceRow leftGap (${hero.rowLeftGap}) must align with card (${hero.leftGap})`)
    assert.ok(Math.abs(hero.rowRightGap - hero.rightGap) <= 1, `${variant.label}: heroWorkspaceRow rightGap (${hero.rowRightGap}) must align with card (${hero.rightGap})`)
    assert.ok(hero.workspaceToCardGap >= 6, `${variant.label}: heroWorkspaceRow must not overlap card, got ${hero.workspaceToCardGap}`)
  }

  // Rightbar-closed narrow widths (390px and 520px): split-compact clears on unmount -> 16px parity.
  for (const width of [390, 520]) {
    const hero = probeRealHtml({
      name: `parity_narrow_hero_${width}`,
      htmlAttrs: { 'data-omnimux-split-compact': 'true' },
      bodyClass: 'dark',
      rootWidth: width,
      phase: 'hero',
      starterHost: true,
      includeHeroShell: true,
      includeWorkspaceRow: true,
      includeGuide: true,
      compactGuide: true,
      useSlotWrappers: true,
    })
    const active = probeRealHtml({
      name: `parity_narrow_active_${width}`,
      bodyClass: 'dark',
      rootWidth: width,
      phase: 'active',
      useSlotWrappers: true,
    })
    assert.equal(hero.guideDisplay, 'none', `narrow ${width}: compact guide must leave flex flow`)
    assert.ok(Math.abs(hero.bottomGap - 16) <= 1, `narrow ${width}: hero bottomGap must be ~16px, got ${hero.bottomGap}`)
    assert.ok(Math.abs(active.bottomGap - 16) <= 1, `narrow ${width}: active bottomGap must be ~16px, got ${active.bottomGap}`)
    assert.ok(Math.abs(hero.bottomGap - active.bottomGap) <= 1, `narrow ${width}: bottomGap mismatch hero=${hero.bottomGap} active=${active.bottomGap}`)
    assert.ok(Math.abs(hero.leftGap - active.leftGap) <= 1, `narrow ${width}: leftGap mismatch hero=${hero.leftGap} active=${active.leftGap}`)
  }

  // Compact guide with an active notice must stay visible.
  const withNotice = probeRealHtml({
    name: 'parity_compact_with_notice',
    htmlAttrs: { 'data-omnimux-rightbar-open': 'true', 'data-omnimux-split-compact': 'true' },
    bodyClass: 'dark',
    rootWidth: 520,
    phase: 'hero',
    starterHost: true,
    includeGuide: true,
    compactGuide: true,
    includeNotice: true,
    useSlotWrappers: true,
  })
  assert.notEqual(withNotice.guideDisplay, 'none', 'compact guide containing notice must remain visible')

  // Wide fullscreen welcome page (rightbar closed) keeps guide visible and InputBar paddingBottom at 0px.
  const wideWelcome = probeRealHtml({
    name: 'parity_wide_welcome',
    bodyClass: 'dark',
    rootWidth: 1440,
    phase: 'hero',
    starterHost: true,
    includeHeroShell: true,
    includeGuide: true,
    compactGuide: false,
    useSlotWrappers: true,
  })
  assert.notEqual(wideWelcome.guideDisplay, 'none', 'wide welcome guide must remain visible')
  assert.equal(wideWelcome.rootPaddingBottom, '0px', `wide welcome rootPaddingBottom must stay 0px, got ${wideWelcome.rootPaddingBottom}`)
})
