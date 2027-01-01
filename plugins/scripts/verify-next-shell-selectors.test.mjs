import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { auditDirectory, auditSource, collectSharedSidebarClasses } from './verify-next-shell-selectors.mjs'

describe('verify-next-shell-selectors static dual-shell parity gate', () => {
  it('flags bare .dshDesktopRightbarSurface CSS rule missing Next shell twin (reproduces 236px black void bug)', () => {
    const bad = `
export const CSS = \`
.dshDesktopRightbarSurface [class*="_panel"] {
  left: 0 !important;
  width: 100% !important;
}
\`
`
    const violations = auditSource(bad, 'sample.js')
    assert.equal(violations.length, 1)
    assert.equal(violations[0].rule, 'legacy-rightbar-surface-missing-next-twin')
  })

  it('passes when .dshDesktopRightbarSurface is paired with [data-rightbar-col] or [class*="rightbarCol"]', () => {
    const good = `
export const CSS = \`
.dshDesktopRightbarSurface [class*="_panel"],
[class*="frame"]:not([data-rightbar-collapsed="true"]) [data-rightbar-col] [class*="_panel"][data-sidebar-right-panel="push"][data-sidebar-right-open] {
  left: 0 !important;
  width: 100% !important;
}
\`
`
    assert.deepEqual(auditSource(good, 'sample.js'), [])
  })

  it('flags bare body[data-dsh-desktop-platform="darwin"] CSS rule missing html[data-platform="darwin"]', () => {
    const bad = `
export const CSS = \`
body[data-dsh-desktop-platform="darwin"] .dshUk-PageHeader-pageHeader {
  padding-left: 84px !important;
}
\`
`
    const violations = auditSource(bad, 'sample.js')
    assert.equal(violations.length, 1)
    assert.equal(violations[0].rule, 'legacy-darwin-platform-missing-next-twin')
  })

  it('flags bare JS doc.querySelector(".dshDesktopFrame") without [class*="frame"] twin', () => {
    const bad = `
export function findFrame(doc) {
  return doc.querySelector('.dshDesktopFrame')
}
`
    const violations = auditSource(bad, 'sample.js')
    assert.equal(violations.length, 1)
    assert.equal(violations[0].rule, 'js-legacy-frame-query-missing-next-twin')
  })

  it('passes when JS querySelector pairs .dshDesktopFrame with [class*="frame"] or declares legacy-shell-only', () => {
    const paired = `
export function findFrame(doc) {
  return doc.querySelector('.dshDesktopFrame, [class*="frame"]')
}
`
    const exempt = `
export function findLegacyOnly(doc) {
  // legacy-shell-only: test exemption for legacy AdvancedFrame
  return doc.querySelector('.dshDesktopFrame')
}
`
    assert.deepEqual(auditSource(paired, 'sample.js'), [])
    assert.deepEqual(auditSource(exempt, 'sample.js'), [])
  })

  it('does not let backticks inside JS comments break CSS template literal scanning', () => {
    const badWithCommentBackticks = `
// A comment with an odd backtick: \`something
/* Block comment with single backtick \` too */
export const CSS = \`
.dshDesktopRightbarSurface [class*="_panel"] {
  width: 100% !important;
}
\`
`
    const violations = auditSource(badWithCommentBackticks, 'sample.js')
    assert.equal(violations.length, 1)
    assert.equal(violations[0].rule, 'legacy-rightbar-surface-missing-next-twin')
  })

  it('flags multi-line JS querySelector calling bare .dshDesktopFrame without [class*="frame"]', () => {
    const multilineBad = `
export function findFrame(doc) {
  return doc.querySelector(
    '.dshDesktopFrame'
  )
}
`
    const violations = auditSource(multilineBad, 'sample.js')
    assert.equal(violations.length, 1)
    assert.equal(violations[0].rule, 'js-legacy-frame-query-missing-next-twin')
  })

  it('flags bare JS data-dsh-desktop-platform="darwin" lookup without html[data-platform="darwin"] / dataset.platform twin', () => {
    const bad = `
export function isMac(doc) {
  return Boolean(doc.body.matches('[data-dsh-desktop-platform="darwin"]'))
}
`
    const good = `
export function isMac(doc) {
  return doc.documentElement?.dataset?.platform === 'darwin'
    || Boolean(doc.body.matches('[data-dsh-desktop-platform="darwin"]'))
}
`
    const violations = auditSource(bad, 'sample.js')
    assert.equal(violations.length, 1)
    assert.equal(violations[0].rule, 'js-legacy-darwin-platform-query-missing-next-twin')
    assert.deepEqual(auditSource(good, 'sample.js'), [])
  })

  it('passes on the real plugins/omnimux/src/client tree with zero unpaired legacy selectors', () => {
    const { filesScanned, violations } = auditDirectory()
    assert.ok(filesScanned > 10, `expected >10 client files scanned, got ${filesScanned}`)
    assert.deepEqual(violations, [])
  })

  it('collectSharedSidebarClasses includes colliding DSH sidebar classes', () => {
    const shared = collectSharedSidebarClasses()
    assert.ok(shared.includes('moreMenu'))
    assert.ok(shared.includes('moreAnchor'))
    assert.ok(shared.includes('iconButton'))
    assert.ok(shared.includes('session'))
  })

  it('flags bare CSS [class*="moreMenu"] and unscoped comma branches, allowing discriminated or exempted rules', () => {
    const bare = `
export const CSS = \`
[data-menu-material="translucent"][class*="moreMenu"] {
  left: 60px;
}
\`
`
    const bareViolations = auditSource(bare, 'sample.js')
    assert.equal(bareViolations.length, 1)
    assert.equal(bareViolations[0].rule, 'css-cross-region-selector-unscoped')

    const partialComma = `
export const CSS = \`
[data-menu-material="translucent"][class*="moreMenu"]:is([data-match-anchor-width], [data-anchor-align="end"]),
[data-menu-material="translucent"][class*="moreMenu"] {
  border: 1px solid red;
}
\`
`
    const commaViolations = auditSource(partialComma, 'sample.js')
    assert.equal(commaViolations.length, 1)
    assert.equal(commaViolations[0].rule, 'css-cross-region-selector-unscoped')

    const good = `
export const CSS = \`
[data-menu-material="translucent"][class*="moreMenu"]:not([data-match-anchor-width]):not([data-anchor-align="end"]):not(:has([\${GUIDE_MORE_ITEM_ATTR}])) {
  --dsw-menu-backdrop-filter: none;
}
[data-menu-material="translucent"][class*="moreMenu"]:is([data-match-anchor-width], [data-anchor-align="end"]),
[data-menu-material="translucent"][class*="moreMenu"]:has([\${GUIDE_MORE_ITEM_ATTR}]) {
  --dsw-menu-backdrop-filter: none;
}
\`
`
    assert.deepEqual(auditSource(good, 'sample.js'), [])

    const exempt = `
export const CSS = \`
/* cross-region-intentional: applies shared reset to both sidebars */
[class*="moreMenu"] { box-sizing: border-box; }
\`
`
    assert.deepEqual(auditSource(exempt, 'sample.js'), [])
  })

  it('flags unscoped JS portaled moreMenu selectors and in-tree moreAnchor DOM queries (including tracked constants)', () => {
    const barePortaled = `export const BAD_MENU = '[data-menu-material="translucent"][class*="moreMenu"]'\n`
    const portaledViolations = auditSource(barePortaled, 'sample.js')
    assert.equal(portaledViolations.length, 1)
    assert.equal(portaledViolations[0].rule, 'js-cross-region-portaled-selector-unscoped')

    const bareAnchorQuery = `export function f(doc) { return doc.querySelector('[class*="moreAnchor"]') }\n`
    const anchorViolations = auditSource(bareAnchorQuery, 'sample.js')
    assert.equal(anchorViolations.length, 1)
    assert.equal(anchorViolations[0].rule, 'js-cross-region-selector-unscoped')

    const trackedConstQuery = `
const A = '[class*="moreAnchor"]'
export function f(doc) {
  return doc.querySelector(A)
}
`
    const trackedViolations = auditSource(trackedConstQuery, 'sample.js')
    assert.equal(trackedViolations.length, 1)
    assert.equal(trackedViolations[0].rule, 'js-cross-region-selector-unscoped')

    const scopedJs = `
const MORE_ANCHOR_SELECTOR = '[class*="moreAnchor"]'
export function f(doc) {
  return doc.querySelector(\`\${SIDEBAR_SCOPE} \${MORE_ANCHOR_SELECTOR}\`)
    ?? Array.from(doc.querySelectorAll(MORE_ANCHOR_SELECTOR)).find((el) => !el.closest('[data-sidebar-right-guide]'))
}
`
    const exemptJs = `
export function f(doc) {
  // cross-region-intentional: enumerates anchors across both sidebars
  return doc.querySelectorAll('[class*="moreAnchor"]')
}
`
    assert.deepEqual(auditSource(scopedJs, 'sample.js'), [])
    assert.deepEqual(auditSource(exemptJs, 'sample.js'), [])
  })

  it('prevents sliding-window discriminator bleed across sibling expressions and unrelated lines', () => {
    const siblingFallback = `
const MORE_ANCHOR_SELECTOR = '[class*="moreAnchor"]'
export function f(doc) {
  return doc.querySelector(MORE_ANCHOR_SELECTOR)
    ?? Array.from(doc.querySelectorAll(MORE_ANCHOR_SELECTOR)).find((el) => !el.closest('[data-sidebar-right-guide]'))
}
`
    assert.deepEqual(
      auditSource(siblingFallback, 'sample.js').map((v) => v.rule),
      ['js-cross-region-selector-unscoped'],
    )

    const adjacentPortaled = `
export const RIGHT_MENU = '[class*="moreMenu"][data-match-anchor-width]'
export const BAD_LEFT_MENU = '[data-menu-material="translucent"][class*="moreMenu"]'
`
    assert.deepEqual(
      auditSource(adjacentPortaled, 'sample.js').map((v) => v.rule),
      ['js-cross-region-portaled-selector-unscoped'],
    )

    const helperNameBleed = `
export function f(doc) {
  const m = doc.querySelector('[class*="moreMenu"]')
  return isRightbarGuideMoreMenu(m)
}
`
    assert.deepEqual(
      auditSource(helperNameBleed, 'sample.js').map((v) => v.rule),
      ['js-cross-region-portaled-selector-unscoped'],
    )

    const unrelatedSidebarCol = `
export function f(doc) {
  const el = doc.querySelector('[class*="moreAnchor"]')
  const label = 'sidebarCol'
  return [el, label]
}
`
    assert.deepEqual(
      auditSource(unrelatedSidebarCol, 'sample.js').map((v) => v.rule),
      ['js-cross-region-selector-unscoped'],
    )
  })

  it('catches multi-line queries, camelCase constants, escaped quotes, JS-in-template, and attribute variants without short-name false positives', () => {
    const multilineLiteral = `export function f(doc) {\n  return doc.querySelector(\n    '[class*="moreAnchor"]'\n  )\n}\n`
    assert.equal(auditSource(multilineLiteral, 'sample.js').length, 1)

    const multilineConst = `const MORE_ANCHOR = '[class*="moreAnchor"]'\nexport function f(doc) {\n  return doc.querySelector(\n    MORE_ANCHOR\n  )\n}\n`
    assert.equal(auditSource(multilineConst, 'sample.js').length, 1)

    const camelConst = `const moreAnchorSel = '[class*="moreAnchor"]'\nexport function f(doc) { return doc.querySelector(moreAnchorSel) }\n`
    assert.equal(auditSource(camelConst, 'sample.js').length, 1)

    const escapedConst = `const MORE_ANCHOR = "[class*=\\"moreAnchor\\"]"\nexport function f(doc) { return doc.querySelector(MORE_ANCHOR) }\n`
    assert.equal(auditSource(escapedConst, 'sample.js').length, 1)

    const jsObjTemplate = `export function f(doc) { return \`\${{ a: 1 }} [class*="moreMenu"]\` }\n`
    assert.equal(auditSource(jsObjTemplate, 'sample.js').length, 1)

    const jsCodeTemplate = `export function code() { return \`const x = { a: 1 }; document.querySelector('[class*="moreAnchor"]')\` }\n`
    assert.equal(auditSource(jsCodeTemplate, 'sample.js').length, 1)

    for (const css of [
      `export const CSS = \`[class*=moreMenu] { left: 0; }\``,
      `export const CSS = \`[class*="moreMenu__"] { left: 0; }\``,
      `export const CSS = \`[class*="moreMenu" ] { left: 0; }\``,
    ]) {
      assert.equal(auditSource(css, 'sample.js').length, 1, `expected violation for ${css}`)
    }

    const shortConstLiteral = `const A = '[class*="moreAnchor"]'\nexport function f(doc) { return doc.querySelector('[data-x="A"]') }\n`
    assert.deepEqual(auditSource(shortConstLiteral, 'sample.js'), [])
  })

  it('splits portaled JS literals on top-level commas without flagging fully discriminated branches', () => {
    const mixed = `export const MIXED = '[class*="moreMenu"][data-match-anchor-width], [class*="moreMenu"]'\n`
    assert.deepEqual(
      auditSource(mixed, 'sample.js').map((v) => v.rule),
      ['js-cross-region-portaled-selector-unscoped'],
    )

    const bothDiscriminated = `export const GOOD = '[class*="moreMenu"][data-match-anchor-width], [class*="moreMenu"][data-anchor-align="end"]'\n`
    assert.deepEqual(auditSource(bothDiscriminated, 'sample.js'), [])

    const isGroup = `export const GOOD_IS = '[class*="moreMenu"]:is([data-match-anchor-width], [data-anchor-align="end"])'\n`
    assert.deepEqual(auditSource(isGroup, 'sample.js'), [])
  })

  it('ignores JS-like keywords inside CSS block comments when detecting CSS templates', () => {
    for (const comment of [
      '/* portaled to document.body */',
      '/* return value via translate */',
      '/* left => right */',
    ]) {
      const css = `export const CSS = \`\n${comment}\n[class*="moreAnchor"] { left: 0; }\n\`\n`
      assert.deepEqual(
        auditSource(css, 'sample.js').map((v) => v.rule),
        ['css-cross-region-selector-unscoped'],
        `expected violation for comment ${comment}`,
      )
    }
  })
})
