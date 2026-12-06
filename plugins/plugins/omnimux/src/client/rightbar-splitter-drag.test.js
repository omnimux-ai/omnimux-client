/**
 * 右侧分割线 `[data-side="rightbar"]` 对齐、捕获取代拖拽与比例结算回归测试（Issue #719）。
 *
 * 覆盖四条已实证根因及其兄弟路径：
 * 1. RC-1：左栏从 display:none 展开首帧实测为 0 时，`officialSessionSidebarWidth()` 回退
 *    外壳内联轨（而非返回 0 误算放大舞台导致 `-123px` / `-23px` 把手偏移）。
 * 2. RC-2：三栏展开与左栏收起分栏态下，生产 CSS 把 `[data-side="rightbar"]` 精确钉死在
 *    视觉列边界；捕获期拖拽控制器以 0px 跳变接管，绕开外壳 `CENTER_MIN=400` / `0.7` 夹紧。
 * 3. RC-3：左栏收起分栏态下向右/向左拖拽 `+200px` 等幅度时，中栏按真实宽度跟手移动并
 *    按展开基线舞台结算比例（无双减 `280px`、无回弹）。
 * 4. RC-4：Next 原生 `SidebarRight`（无 better-sidebar store）路径 `settleConversationRatioAfterDrag()`
 *    同样立即落盘比例，左栏分割线 `[data-side="sidebar"]` 拖拽不被误拦截。
 */

import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'

import { PRODUCT_STAGE_CHROME } from './conversation-box.js'
import * as topbarModule from './sidebar-toggle-topbar.js'
const {
  applyTopbarToggleCssVars,
  installSidebarToggleTopbar,
  isShellSplitDragging,
  resetConversationRatioAuthorityForTests,
} = topbarModule
import {
  officialSessionSidebarWidth,
} from './workbench/geometry.js'
import {
  bindWorkbenchDeps,
  resetWorkbenchHostAdapter,
  setAttachedStore,
} from './workbench/host-adapter.js'
import { resetWorkbenchFocusMemory } from './workbench/focus-state.js'
import { resetConversationCollapseForTests } from './conversation-collapse.js'
import {
  installSplitConversationMin,
  reconcileRightbarFromRatio,
  resetSplitReconciliationForTests,
  resetWorkbenchWidthMemory,
  settleConversationRatioAfterDrag,
  uninstallSplitConversationMin,
} from './workbench/split-layout.js'
import {
  readChatRatio,
  resetWorkspaceLayoutStoreForTests,
  writeChatRatio,
} from './workbench/workspace-layout-store.js'
import { conversationStageWidthPx, conversationWidthFromRatio } from './conversation-ratio.js'

const CONVERSATION_VAR = '--omnimux-conversation-width'

/** @type {{ window: unknown, document: unknown, HTMLElement: unknown, MutationObserver: unknown }} */
const previousGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  HTMLElement: globalThis.HTMLElement,
  MutationObserver: globalThis.MutationObserver,
}

/** @type {Array<() => void>} */
let cleanups = []

/**
 * 解析 CSS 文本中命中指定属性（如 `left` / `transition`）的全部规则，用于校验 `[data-side="rightbar"]`
 * 选择器在所有分栏状态组合下的声明（不依赖 jsdom 对 `:not()` 链的 CSSOM 丢弃行为）。
 */
function parseDeclRules(css, propName) {
  const clean = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let matched
  while ((matched = re.exec(clean))) {
    const selectorText = matched[1].trim()
    if (!selectorText || selectorText.startsWith('@')) continue
    const decl = matched[2]
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.split(':')[0]?.trim() === propName)
    if (!decl) continue
    rules.push({
      selectorText,
      value: decl.slice(decl.indexOf(':') + 1).trim(),
      body: matched[2],
    })
  }
  return rules
}

function matchesAnySelector(el, selectorText) {
  for (const raw of selectorText.split(',')) {
    const sel = raw.trim()
    if (!sel) continue
    try {
      if (el.matches(sel)) return true
    } catch {
      // ignore unsupported pseudo-class in jsdom test matcher
    }
  }
  return false
}

function createNextSplitHarness({
  frameWidthPx = 1676,
  sidebarWidthPx = 280,
  leftCollapsed = false,
  initialRatio = 0.3,
  initialSidebarRectWidth = sidebarWidthPx,
  initialShellRightbar = null,
} = {}) {
  const dom = new JSDOM(`<!doctype html>
    <html data-platform="darwin" data-omnimux-nav-rail-active="1" data-omnimux-sidebar-toggle-topbar
      ${leftCollapsed ? 'data-omnimux-left-collapsed' : ''}
      data-omnimux-rightbar-open="true">
      <head></head>
      <body>
        <div class="qNNPBW_frame"
          ${leftCollapsed ? 'data-sidebar-collapsed="true"' : ''}
          style="grid-template-columns: ${leftCollapsed ? 0 : sidebarWidthPx}px minmax(400px, 1fr) minmax(0px, ${initialShellRightbar ?? 1000}px)">
          <div class="qNNPBW_sidebarCol"></div>
          <div class="qNNPBW_centerCol"></div>
          <div class="qNNPBW_rightbarCol" data-rightbar-col="true">
            <div class="FDaNmW_panel" data-sidebar-right-panel="push" data-sidebar-right-open="true"></div>
          </div>
          <div class="qNNPBW_handle" data-side="sidebar"></div>
          <div class="qNNPBW_handle" data-side="rightbar"></div>
        </div>
      </body>
    </html>`, { url: 'http://127.0.0.1/' })

  const win = dom.window
  const doc = win.document
  Object.defineProperty(win, 'innerWidth', { value: frameWidthPx + 52, configurable: true, writable: true })

  /** @type {Array<{ id: number, fn: () => void }>} */
  let rafQueue = []
  let nextRafId = 1
  Object.defineProperty(win, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value: (cb) => {
      const id = nextRafId++
      rafQueue.push({ id, fn: cb })
      return id
    },
  })
  Object.defineProperty(win, 'cancelAnimationFrame', {
    configurable: true,
    writable: true,
    value: (id) => {
      rafQueue = rafQueue.filter((item) => item.id !== id)
    },
  })

  globalThis.window = win
  globalThis.document = doc
  globalThis.HTMLElement = win.HTMLElement
  globalThis.MutationObserver = win.MutationObserver

  const frame = doc.querySelector('.qNNPBW_frame')
  const sidebarCol = doc.querySelector('.qNNPBW_sidebarCol')
  const centerCol = doc.querySelector('.qNNPBW_centerCol')
  const sidebarHandle = doc.querySelector('[data-side="sidebar"]')
  const rightbarHandle = doc.querySelector('[data-side="rightbar"]')

  const effectiveStage = frameWidthPx - sidebarWidthPx
  let currentCenterWidth = conversationWidthFromRatio(effectiveStage, initialRatio)
  doc.documentElement.style.setProperty('--omnimux-nav-rail-width', '52px')
  doc.documentElement.style.setProperty('--omnimux-sidebar-width', `${leftCollapsed ? 0 : sidebarWidthPx}px`)
  doc.documentElement.style.setProperty(CONVERSATION_VAR, `${currentCenterWidth}px`)

  frame.getBoundingClientRect = () => ({ width: frameWidthPx, height: 960, top: 0, left: 52, right: 52 + frameWidthPx, bottom: 960 })
  sidebarCol.getBoundingClientRect = () => {
    const collapsed = doc.documentElement.hasAttribute('data-omnimux-left-collapsed') || frame.hasAttribute('data-sidebar-collapsed')
    const w = collapsed ? 0 : initialSidebarRectWidth
    return { width: w, height: 960, top: 0, left: 52, right: 52 + w, bottom: 960 }
  }
  centerCol.getBoundingClientRect = () => {
    const published = Number.parseFloat(doc.documentElement.style.getPropertyValue(CONVERSATION_VAR))
    const w = Number.isFinite(published) && published > 0 ? published : currentCenterWidth
    currentCenterWidth = w
    return { width: w, height: 960, top: 0, left: 52, right: 52 + w, bottom: 960 }
  }

  let capturedPointerId = null
  rightbarHandle.setPointerCapture = (id) => { capturedPointerId = id }
  rightbarHandle.releasePointerCapture = (id) => { if (capturedPointerId === id) capturedPointerId = null }
  rightbarHandle.hasPointerCapture = (id) => capturedPointerId === id

  const shellState = {
    sidebar: leftCollapsed ? 0 : sidebarWidthPx,
    viewportWidth: frameWidthPx,
    rightbar: initialShellRightbar ?? Math.min(Math.round(frameWidthPx * 0.7), Math.max(300, frameWidthPx - (leftCollapsed ? 0 : sidebarWidthPx) - currentCenterWidth)),
    rightbarAuthored: true,
    rightbarShown: true,
    rightbarTrack: true,
    rightbarFullscreen: false,
  }
  const setRightbarCalls = []
  const layout = {
    getSnapshot: () => ({ ...shellState }),
    setRightbar(px) {
      setRightbarCalls.push(px)
      // Simulate real AppFrame clamp (CENTER_MIN=400, MAX_RATIO=0.7) to prove plugin handles drift!
      const s = leftCollapsed ? 0 : sidebarWidthPx
      const maxR = Math.min(Math.floor(frameWidthPx * 0.7), frameWidthPx - s - 400)
      shellState.rightbar = Math.max(300, Math.min(maxR, Math.round(px)))
    },
  }
  setAttachedStore(null)
  bindWorkbenchDeps({ layout })
  writeChatRatio(initialRatio, { force: true })

  return {
    dom,
    win,
    doc,
    frame,
    sidebarCol,
    centerCol,
    sidebarHandle,
    rightbarHandle,
    layout,
    shellState,
    setRightbarCalls,
    flushRaf() {
      while (rafQueue.length > 0) {
        const batch = rafQueue.splice(0, rafQueue.length)
        for (const item of batch) item.fn()
      }
    },
    dispatchPointer(target, type, { clientX = 0, button = 0, pointerId = 1 } = {}) {
      const ev = new win.MouseEvent(type, { bubbles: true, cancelable: true, button, clientX })
      Object.defineProperty(ev, 'pointerId', { value: pointerId, configurable: true })
      target.dispatchEvent(ev)
      return ev
    },
  }
}

beforeEach(() => {
  resetWorkspaceLayoutStoreForTests()
  resetConversationRatioAuthorityForTests()
  resetWorkbenchHostAdapter()
  resetWorkbenchWidthMemory()
  resetSplitReconciliationForTests()
  resetWorkbenchFocusMemory()
  resetConversationCollapseForTests()
})

afterEach(() => {
  for (const cleanup of cleanups) {
    try {
      cleanup()
    } catch (error) {
      console.debug('[rightbar-splitter-drag.test] cleanup error', error)
    }
  }
  cleanups = []
  uninstallSplitConversationMin()
  resetWorkspaceLayoutStoreForTests()
  resetConversationRatioAuthorityForTests()
  resetWorkbenchHostAdapter()
  resetWorkbenchWidthMemory()
  resetSplitReconciliationForTests()
  resetWorkbenchFocusMemory()
  resetConversationCollapseForTests()
  if (previousGlobals.window === undefined) delete globalThis.window
  else globalThis.window = previousGlobals.window
  if (previousGlobals.document === undefined) delete globalThis.document
  else globalThis.document = previousGlobals.document
  if (previousGlobals.HTMLElement === undefined) delete globalThis.HTMLElement
  else globalThis.HTMLElement = previousGlobals.HTMLElement
  if (previousGlobals.MutationObserver === undefined) delete globalThis.MutationObserver
  else globalThis.MutationObserver = previousGlobals.MutationObserver
})

describe('右侧分割线对齐与拖拽修复（Issue #719）', () => {
  it('CSS pinning rules bind [data-side="rightbar"] to column boundary with no-drag and exclude collapsed/fullscreen/business modes', () => {
    const leftRules = parseDeclRules(PRODUCT_STAGE_CHROME, 'left')
      .filter((r) => r.selectorText.includes('[data-side="rightbar"]'))
    assert.ok(leftRules.length >= 2, 'PRODUCT_STAGE_CHROME must declare rightbar handle left rules for expanded & left-collapsed modes')

    // Expanded 3-col: hits calc(--omnimux-sidebar-width + --omnimux-conversation-width) & no-drag
    const expandedDom = new JSDOM(`<!doctype html>
      <html data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar>
        <body><div class="qNNPBW_frame"><div data-side="rightbar"></div></div></body>
      </html>`)
    const expandedHandle = expandedDom.window.document.querySelector('[data-side="rightbar"]')
    const expandedHit = leftRules.find((r) => matchesAnySelector(expandedHandle, r.selectorText))
    assert.ok(expandedHit, 'expanded 3-col state must match rightbar handle pinning rule')
    assert.match(expandedHit.value, /calc\(var\(--omnimux-sidebar-width,\s*280px\)\s*\+\s*var\(--omnimux-conversation-width,\s*380px\)\)\s*!important/)
    assert.match(expandedHit.body, /-webkit-app-region:\s*no-drag\s*!important/)

    // Left-collapsed split: hits var(--omnimux-conversation-width) & no-drag
    const collapsedDom = new JSDOM(`<!doctype html>
      <html data-omnimux-sidebar-toggle-topbar data-omnimux-left-collapsed>
        <body><div class="qNNPBW_frame" data-sidebar-collapsed="true"><div data-side="rightbar"></div></div></body>
      </html>`)
    const collapsedHandle = collapsedDom.window.document.querySelector('[data-side="rightbar"]')
    const collapsedHit = leftRules.find((r) => matchesAnySelector(collapsedHandle, r.selectorText))
    assert.ok(collapsedHit, 'left-collapsed split state must match rightbar handle pinning rule')
    assert.match(collapsedHit.value, /^var\(--omnimux-conversation-width,\s*380px\)\s*!important$/)
    assert.match(collapsedHit.body, /-webkit-app-region:\s*no-drag\s*!important/)

    // Exclusions: conversation-collapsed, rightbar-fullscreen, rightbar-collapsed, drawer, business view
    for (const [label, html] of [
      ['conversation-collapsed', '<html data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar data-omnimux-conversation-collapsed><body><div class="qNNPBW_frame"><div data-side="rightbar"></div></div></body></html>'],
      ['rightbar-fullscreen', '<html data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar><body><div class="qNNPBW_frame" data-rightbar-fullscreen="true"><div data-side="rightbar"></div></div></body></html>'],
      ['rightbar-collapsed', '<html data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar><body><div class="qNNPBW_frame" data-rightbar-collapsed="true"><div data-side="rightbar"></div></div></body></html>'],
      ['sidebar-drawer', '<html data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar><body><div class="qNNPBW_frame" data-sidebar-drawer="true"><div data-side="rightbar"></div></div></body></html>'],
      ['business-view', '<html data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar data-omnimux-left-collapsed data-omnimux-nav-view="business"><body><div class="qNNPBW_frame" data-sidebar-collapsed="true"><div data-side="rightbar"></div></div></body></html>'],
    ]) {
      const dom = new JSDOM(`<!doctype html>${html}`)
      const h = dom.window.document.querySelector('[data-side="rightbar"]')
      const hit = leftRules.find((r) => matchesAnySelector(h, r.selectorText))
      assert.equal(hit, undefined, `${label} must NOT match rightbar handle pinning rule`)
    }

    // Active drag transition suppression rule must target html[data-omnimux-rightbar-dragging]
    const transitionRules = parseDeclRules(PRODUCT_STAGE_CHROME, 'transition')
      .filter((r) => r.selectorText.includes('data-omnimux-rightbar-dragging'))
    assert.ok(transitionRules.length >= 1, 'PRODUCT_STAGE_CHROME must suppress frame/handle transitions during plugin drag')
    assert.match(transitionRules[0].value, /none\s*!important/)
  })

  it('RC-1: officialSessionSidebarWidth falls back to shell inline grid when expanded column transiently measures 0px', () => {
    const h = createNextSplitHarness({
      frameWidthPx: 1676,
      sidebarWidthPx: 280,
      leftCollapsed: false,
      initialRatio: 0.56,
      initialSidebarRectWidth: 0, // First frame after display:none expand!
      initialShellRightbar: 778,
    })

    // Without RC-1 fix, officialSessionSidebarWidth() returns 0 -> reconcile writes 737 (-123px handle drift).
    assert.equal(officialSessionSidebarWidth({ doc: h.doc }), 280, 'expanded column with 0px transient rect must fall back to shell 280px rail')
    const verdict = reconcileRightbarFromRatio(undefined, { doc: h.doc })
    assert.equal(verdict, 'written')
    // stage = 1676 - 280 = 1396 -> chat = round(1396 * 0.56) = 782 -> target rightbar = 1396 - 782 = 614.
    assert.equal(h.setRightbarCalls.at(-1), 614, 'reconcile must write 614px (not 737px) at ratio=0.56 on 1728px Next window')
  })

  it('RC-2 & RC-3: capture-phase drag controller tracks deltas without 0px jump, protects mid-drag CSS var from ResizeObserver overwrite, and settles exact ratio with zero snap-back across matrix', () => {
    const cases = [
      { label: '1440px expanded @0.3 -> +180px (bypass CENTER_MIN=400 clamp)', frameWidthPx: 1388, leftCollapsed: false, initialRatio: 0.3, deltas: [+180, -300] },
      { label: '1728px expanded @0.56 (user screenshot) -> -160px & +140px', frameWidthPx: 1676, leftCollapsed: false, initialRatio: 0.56, deltas: [-160, +140] },
      { label: '1728px left-collapsed @0.3 -> +200px (bypass RIGHTBAR_MAX_RATIO=0.7 & releasedRail double-sub)', frameWidthPx: 1676, leftCollapsed: true, initialRatio: 0.3, deltas: [+200, -100, +500] },
      { label: '1920px expanded @0.3 -> +1px nudge & +300px', frameWidthPx: 1868, leftCollapsed: false, initialRatio: 0.3, deltas: [+1, +300] },
    ]

    for (const c of cases) {
      resetWorkspaceLayoutStoreForTests()
      resetConversationRatioAuthorityForTests()
      resetWorkbenchHostAdapter()
      resetSplitReconciliationForTests()

      const h = createNextSplitHarness({
        frameWidthPx: c.frameWidthPx,
        sidebarWidthPx: 280,
        leftCollapsed: c.leftCollapsed,
        initialRatio: c.initialRatio,
      })
      let bubbleDownCalled = 0
      h.rightbarHandle.addEventListener('pointerdown', () => { bubbleDownCalled += 1 })
      cleanups.push(installSplitConversationMin(h.doc))

      const stage = conversationStageWidthPx({
        viewportWidth: c.frameWidthPx,
        railVisiblePx: c.leftCollapsed ? 0 : 280,
        railBaselinePx: 280,
        collapsed: c.leftCollapsed,
      })
      let prevWidth = conversationWidthFromRatio(stage, c.initialRatio)

      for (const dx of c.deltas) {
        const startX = 600
        const downEv = h.dispatchPointer(h.rightbarHandle, 'pointerdown', { clientX: startX, button: 0, pointerId: 7 })
        assert.equal(downEv.defaultPrevented, true, `${c.label}: pointerdown must be intercepted`)
        assert.equal(bubbleDownCalled, 0, `${c.label}: stopImmediatePropagation must block React bubble AppFrame drag`)
        assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), true, `${c.label}: html dragging marker must be active`)
        assert.equal(isShellSplitDragging(h.doc), true)

        // Start-of-drag width must NOT jump from prevWidth before moving.
        assert.equal(Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR)), prevWidth)

        // Move halfway, flush rAF, then simulate a ResizeObserver -> applyTopbarToggleCssVars tick!
        h.dispatchPointer(h.doc, 'pointermove', { clientX: startX + Math.round(dx / 2), pointerId: 7 })
        h.flushRaf()
        const midWidth = Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR))
        applyTopbarToggleCssVars(h.doc)
        assert.equal(
          Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR)),
          midWidth,
          `${c.label}: applyTopbarToggleCssVars must NOT overwrite mid-drag width from stale shell grid`,
        )
        assert.equal(reconcileRightbarFromRatio(undefined, { doc: h.doc }), 'skipped', `${c.label}: must not reconcile mid-drag`)

        // Move to final dx and release pointer.
        h.dispatchPointer(h.doc, 'pointermove', { clientX: startX + dx, pointerId: 7 })
        h.flushRaf()
        const expectedFinal = Math.min(
          Math.round(Math.min(stage * 0.72, stage - 320)),
          Math.max(360, prevWidth + dx),
        )
        h.dispatchPointer(h.doc, 'pointerup', { clientX: startX + dx, pointerId: 7 })

        assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), false, `${c.label}: dragging marker must clear on pointerup`)
        const settledWidth = Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR))
        assert.equal(settledWidth, expectedFinal, `${c.label} dx=${dx}: width must settle to ${expectedFinal}`)

        const stored = readChatRatio()
        assert.ok(typeof stored === 'number' && Math.abs(stored - expectedFinal / stage) <= 0.002, `${c.label}: persisted ratio matches final width`)

        // Re-running steady-state applyTopbarToggleCssVars must reproduce the exact width (0px snap-back).
        applyTopbarToggleCssVars(h.doc)
        assert.equal(
          Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR)),
          expectedFinal,
          `${c.label} dx=${dx}: steady-state recompute must produce 0px snap-back`,
        )
        prevWidth = expectedFinal
      }
    }
  })

  it('tears down dragging markers cleanly on pointercancel, lostpointercapture, and window blur without leaving wedged state', () => {
    const h = createNextSplitHarness({ frameWidthPx: 1676, leftCollapsed: false, initialRatio: 0.3 })
    cleanups.push(installSplitConversationMin(h.doc))

    h.dispatchPointer(h.rightbarHandle, 'pointerdown', { clientX: 700, pointerId: 9 })
    h.dispatchPointer(h.doc, 'pointermove', { clientX: 820, pointerId: 9 })
    h.flushRaf()
    assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), true)

    h.dispatchPointer(h.doc, 'pointercancel', { clientX: 820, pointerId: 9 })
    assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), false)
    assert.equal(h.doc.body.hasAttribute('data-dsh-sidebar-dragging'), false)
    assert.equal(h.rightbarHandle.hasAttribute('data-dragging'), false)

    // lostpointercapture mid-drag cleans up cleanly
    h.dispatchPointer(h.rightbarHandle, 'pointerdown', { clientX: 700, pointerId: 11 })
    assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), true)
    h.rightbarHandle.dispatchEvent(new h.win.Event('lostpointercapture'))
    assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), false)
    assert.equal(h.rightbarHandle.hasAttribute('data-dragging'), false)

    // Window blur mid-drag also cleans up
    h.dispatchPointer(h.rightbarHandle, 'pointerdown', { clientX: 700, pointerId: 10 })
    assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), true)
    h.win.dispatchEvent(new h.win.Event('blur'))
    assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), false)
  })

  it('keeps native Next split drag, reconcile, and settle active even when attached store/betterSidebar reports closed or bottom gui state', () => {
    const h = createNextSplitHarness({ frameWidthPx: 1676, leftCollapsed: false, initialRatio: 0.3 })
    // Simulate real dsh-desktop-next: attached vertical store has panelOpen:false AND betterSidebar has bottomSplits!
    setAttachedStore({
      getSnapshot: () => ({
        sessionId: 's-live',
        state: {
          panelOpen: false,
          width: 400,
          bottomOpen: true,
          bottomSplits: { kind: 'leaf', id: 'bottom-1', active: 'omnimux-terminal:1', tabs: [{ id: 'omnimux-terminal:1' }] },
        },
      }),
    })
    cleanups.push(installSplitConversationMin(h.doc))

    // reconcileRightbarFromRatio must NOT skip just because attached store says panelOpen:false while native SidebarRight is open in push mode!
    h.shellState.rightbar = 778
    assert.equal(reconcileRightbarFromRatio(undefined, { doc: h.doc }), 'written')

    const downEv = h.dispatchPointer(h.rightbarHandle, 'pointerdown', { clientX: 751, button: 0, pointerId: 12 })
    assert.equal(downEv.defaultPrevented, true, 'native push split drag must still intercept despite panelOpen:false attached store')
    h.dispatchPointer(h.doc, 'pointermove', { clientX: 901, pointerId: 12 })
    h.flushRaf()
    h.dispatchPointer(h.doc, 'pointerup', { clientX: 901, pointerId: 12 })
    assert.equal(Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR)), 419 + 150)

    // Also test direct settleConversationRatioAfterDrag with stale panelOpen:false store
    h.frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) minmax(0px, 614px)'
    cleanups.push(installSidebarToggleTopbar(h.doc))
    const settled = settleConversationRatioAfterDrag()
    assert.ok(typeof settled === 'number' && Math.abs(settled - 782 / 1396) <= 0.002)
  })

  it('rejects native settlement when panel is closed or frame/view exclusions (drawer, rightbar-collapsed, fullscreen, business) hold', () => {
    const h = createNextSplitHarness({ frameWidthPx: 1676, leftCollapsed: false, initialRatio: 0.3 })
    cleanups.push(installSidebarToggleTopbar(h.doc))
    h.frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) minmax(0px, 614px)'
    const panel = h.doc.querySelector('[data-sidebar-right-panel]')

    // 1. Panel DOM closed while layout snapshot still has stale rightbarShown=true
    panel.removeAttribute('data-sidebar-right-open')
    assert.equal(settleConversationRatioAfterDrag(), null, 'must not settle when native panel DOM is closed even if snapshot.rightbarShown is true')
    panel.setAttribute('data-sidebar-right-open', 'true')

    // 2. Frame/view exclusions
    for (const [label, apply, revert] of [
      ['rightbar-collapsed', () => h.frame.setAttribute('data-rightbar-collapsed', 'true'), () => h.frame.removeAttribute('data-rightbar-collapsed')],
      ['sidebar-drawer', () => h.frame.setAttribute('data-sidebar-drawer', 'true'), () => h.frame.removeAttribute('data-sidebar-drawer')],
      ['rightbar-fullscreen', () => h.frame.setAttribute('data-rightbar-fullscreen', 'true'), () => h.frame.removeAttribute('data-rightbar-fullscreen')],
      ['nav-view-business', () => h.doc.documentElement.setAttribute('data-omnimux-nav-view', 'business'), () => h.doc.documentElement.setAttribute('data-omnimux-nav-view', 'home')],
    ]) {
      apply()
      assert.equal(settleConversationRatioAfterDrag(), null, `${label} must prevent settlement`)
      assert.equal(reconcileRightbarFromRatio(undefined, { doc: h.doc }), 'skipped', `${label} must prevent reconcile`)
      revert()
    }
  })

  it('does NOT intercept left-sidebar divider [data-side="sidebar"] drags or confuse them with rightbar drag', () => {
    const h = createNextSplitHarness({ frameWidthPx: 1676, leftCollapsed: false, initialRatio: 0.45 })
    cleanups.push(installSplitConversationMin(h.doc))

    const downEv = h.dispatchPointer(h.sidebarHandle, 'pointerdown', { clientX: 332, button: 0, pointerId: 3 })
    assert.equal(downEv.defaultPrevented, false, 'left sidebar handle drag must pass through to AppFrame')
    assert.equal(h.doc.documentElement.hasAttribute('data-omnimux-rightbar-dragging'), false)

    // Simulate AppFrame setting [data-dragging] on frame AND sidebar handle:
    h.frame.setAttribute('data-dragging', '')
    h.sidebarHandle.setAttribute('data-dragging', '')
    assert.equal(isShellSplitDragging(h.doc), false, 'left sidebar drag must NOT report true for rightbar split dragging')
    assert.equal(readChatRatio(), 0.45, 'left sidebar drag must keep omnimux.conversationRatio unchanged')
  })

  it('RC-4: settleConversationRatioAfterDrag settles immediately on Next native SidebarRight without better-sidebar store', () => {
    const h = createNextSplitHarness({ frameWidthPx: 1676, leftCollapsed: false, initialRatio: 0.3 })
    // Clear stored ratio to observe fresh write from settleConversationRatioAfterDrag
    h.win.localStorage.removeItem('omnimux.conversationRatio')
    h.frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) minmax(0px, 614px)'
    cleanups.push(installSidebarToggleTopbar(h.doc))

    const settled = settleConversationRatioAfterDrag()
    // 1676 - 280 = 1396 stage -> chat = 1396 - 614 = 782 -> ratio = 782 / 1396 ≈ 0.5602
    assert.ok(typeof settled === 'number' && Math.abs(settled - 782 / 1396) <= 0.002, `expected ~0.5602 settled ratio on native Next shell, got ${settled}`)
  })

  it('property: across arbitrary frame widths, rail widths, collapse states, initial ratios, and deltas, drag starts at 0px jump, clamps to budget, and settles with <=1px snap-back (seed 719)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1280, max: 2560 }),
        fc.integer({ min: 220, max: 360 }),
        fc.boolean(),
        fc.double({ min: 0.15, max: 0.72, noNaN: true }),
        fc.integer({ min: -450, max: 450 }),
        (frameWidthPx, sidebarWidthPx, leftCollapsed, initialRatio, dx) => {
          resetWorkspaceLayoutStoreForTests()
          resetConversationRatioAuthorityForTests()
          resetWorkbenchHostAdapter()
          resetWorkbenchWidthMemory()
          resetSplitReconciliationForTests()

          const h = createNextSplitHarness({
            frameWidthPx,
            sidebarWidthPx,
            leftCollapsed: false,
            initialRatio,
          })
          // Seed expanded rail baseline before toggling collapse (mirrors real desktop flow).
          applyTopbarToggleCssVars(h.doc)
          if (leftCollapsed) {
            h.doc.documentElement.setAttribute('data-omnimux-left-collapsed', '')
            h.frame.setAttribute('data-sidebar-collapsed', 'true')
            h.doc.documentElement.style.setProperty('--omnimux-sidebar-width', '0px')
            applyTopbarToggleCssVars(h.doc)
          }
          const stage = conversationStageWidthPx({
            viewportWidth: frameWidthPx,
            railVisiblePx: leftCollapsed ? 0 : sidebarWidthPx,
            railBaselinePx: sidebarWidthPx,
            collapsed: leftCollapsed,
          })
          const startChatW = conversationWidthFromRatio(stage, initialRatio)
          // Align DOM center width with effective stage used during drag
          h.doc.documentElement.style.setProperty(CONVERSATION_VAR, `${startChatW}px`)

          const stopSplit = installSplitConversationMin(h.doc)
          try {
            const downEv = h.dispatchPointer(h.rightbarHandle, 'pointerdown', { clientX: 700, button: 0, pointerId: 11 })
            assert.equal(downEv.defaultPrevented, true, 'pointerdown must always be intercepted in split modes')
            assert.equal(
              Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR)),
              startChatW,
              '0px initial jump on pointerdown',
            )
            h.dispatchPointer(h.doc, 'pointermove', { clientX: 700 + dx, pointerId: 11 })
            h.flushRaf()
            const expectedFinal = Math.min(
              Math.round(Math.min(stage * 0.72, stage - 320)),
              Math.max(360, startChatW + dx),
            )
            h.dispatchPointer(h.doc, 'pointerup', { clientX: 700 + dx, pointerId: 11 })
            const afterUp = Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR))
            assert.equal(afterUp, expectedFinal)
            applyTopbarToggleCssVars(h.doc)
            const steady = Number.parseFloat(h.doc.documentElement.style.getPropertyValue(CONVERSATION_VAR))
            assert.ok(Math.abs(steady - expectedFinal) <= 1, `steady recompute drifted: steady=${steady}, expected=${expectedFinal}`)
          } finally {
            stopSplit()
            uninstallSplitConversationMin()
          }
        },
      ),
      { seed: 719, numRuns: 24 },
    )
  })
})
