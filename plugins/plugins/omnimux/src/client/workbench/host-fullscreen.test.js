/**
 * 宿主右侧侧栏全屏态的判定与退出（#rail-active-state-convergence / P3）。
 *
 * 覆盖：面板/镜像双真源判定、退出按钮定位优先级、点击与降级动作、
 * 以及非全屏时的纯 no-op 语义。
 */

import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import {
  HOST_FULLSCREEN_MIRROR_SELECTOR,
  HOST_FULLSCREEN_PANEL_SELECTOR,
  HOST_RIGHT_TOGGLE_SELECTOR,
  collapseHostRightSidebar,
  exitHostRightSidebarFullscreen,
  findHostFullscreenExitButton,
  findHostRightPanel,
  enterHostRightSidebarFullscreen,
  findHostFullscreenEnterButton,
  isHostRightSidebarFullscreen,
  resetHostFullscreenGuardForTests,
} from './host-fullscreen.js'
import { bindWorkbenchDeps, resetWorkbenchHostAdapter } from './host-adapter.js'

const previousWindow = globalThis.window
const previousDocument = globalThis.document
/** @type {JSDOM | undefined} */
let dom

afterEach(() => {
  resetHostFullscreenGuardForTests(dom?.window.document)
  resetWorkbenchHostAdapter()
  dom?.window.close()
  dom = undefined
  if (previousWindow === undefined) delete globalThis.window
  else globalThis.window = previousWindow
  if (previousDocument === undefined) delete globalThis.document
  else globalThis.document = previousDocument
})

/**
 * @param {string} body
 * @returns {Document}
 */
function setupDom(body) {
  dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`)
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  return dom.window.document
}

function fullscreenPanel(inner = '') {
  return `<div data-sidebar-right-panel="fullscreen" data-sidebar-right-open>${inner}</div>`
}

test('fullscreen is the official panel key, mirror is only a fallback', () => {
  const doc = setupDom(fullscreenPanel())
  assert.equal(doc.querySelector(HOST_FULLSCREEN_PANEL_SELECTOR) !== null, true)
  assert.equal(isHostRightSidebarFullscreen(doc), true)

  const push = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open></div>')
  assert.equal(isHostRightSidebarFullscreen(push), false)

  const closed = setupDom('<div data-sidebar-right-panel="fullscreen"></div>')
  assert.equal(isHostRightSidebarFullscreen(closed), false)
  assert.equal(closed.querySelector(HOST_FULLSCREEN_PANEL_SELECTOR), null)
})

test('a hidden session panel never marks the current session fullscreen (rc.3 keeps visited sessions mounted)', () => {
  const doc = setupDom(`
    <div data-sidebar-right-session="session-hidden" hidden>
      <div data-sidebar-right-panel="fullscreen" data-sidebar-right-open>
        <button data-sidebar-right-mode="push" id="hidden-exit"></button>
      </div>
    </div>
    <div data-sidebar-right-session="session-current">
      <div data-sidebar-right-panel="push" data-sidebar-right-open>
        <button data-sidebar-right-mode="fullscreen" id="current-enter"></button>
      </div>
    </div>
  `)
  assert.equal(isHostRightSidebarFullscreen(doc), false)
  assert.equal(findHostRightPanel(doc)?.getAttribute('data-sidebar-right-panel'), 'push')
  assert.equal(findHostFullscreenExitButton(doc), null)
  assert.equal(findHostFullscreenEnterButton(doc)?.id, 'current-enter')
})

test('aria-hidden session wrappers are treated the same as hidden ones', () => {
  const doc = setupDom(`
    <div data-sidebar-right-session="session-hidden" aria-hidden="true">
      <div data-sidebar-right-panel="fullscreen" data-sidebar-right-open></div>
    </div>
    <div data-sidebar-right-session="session-current">
      <div data-sidebar-right-panel="push" data-sidebar-right-open></div>
    </div>
  `)
  assert.equal(isHostRightSidebarFullscreen(doc), false)
})

test('an on-screen fullscreen panel still wins over hidden peers', () => {
  const doc = setupDom(`
    <div data-sidebar-right-session="session-hidden" hidden>
      <div data-sidebar-right-panel="push" data-sidebar-right-open></div>
    </div>
    <div data-sidebar-right-session="session-current">
      <div data-sidebar-right-panel="fullscreen" data-sidebar-right-open>
        <button data-sidebar-right-mode="push" id="current-exit"></button>
      </div>
    </div>
  `)
  assert.equal(isHostRightSidebarFullscreen(doc), true)
  assert.equal(findHostFullscreenExitButton(doc)?.id, 'current-exit')
})

test('the shell mirror counts only when the panel does not disclaim fullscreen', () => {
  const mirrorOnly = setupDom('<div class="dshDesktopFrame" data-rightbar-fullscreen="true"></div>')
  assert.equal(mirrorOnly.querySelector(HOST_FULLSCREEN_MIRROR_SELECTOR) !== null, true)
  assert.equal(isHostRightSidebarFullscreen(mirrorOnly), true)

  const disclaimed = setupDom(
    '<div class="dshDesktopFrame" data-rightbar-fullscreen="true"><div data-sidebar-right-panel="push" data-sidebar-right-open></div></div>',
  )
  assert.equal(isHostRightSidebarFullscreen(disclaimed), false)
})

test('a document without any host evidence is never fullscreen', () => {
  const doc = setupDom('<div class="dshDesktopFrame"></div>')
  assert.equal(isHostRightSidebarFullscreen(doc), false)
  assert.equal(isHostRightSidebarFullscreen(undefined), false)
})

test('the exit control is the official mode button inside the fullscreen panel', () => {
  const doc = setupDom(fullscreenPanel('<button data-sidebar-right-mode="push" id="exit"></button>'))
  const button = findHostFullscreenExitButton(doc)
  assert.equal(button?.id, 'exit')

  const splitOnly = setupDom(fullscreenPanel('<button data-sidebar-right-mode="split" id="split"></button>'))
  assert.equal(findHostFullscreenExitButton(splitOnly)?.id, 'split')

  const labelled = setupDom(fullscreenPanel('<button aria-label="退出全屏" id="label"></button>'))
  assert.equal(findHostFullscreenExitButton(labelled)?.id, 'label')

  // 面板里没有退出控件时，仍可退回官方文档级 push 按钮。
  const documentWide = setupDom(`${fullscreenPanel()}<button data-sidebar-right-mode="push" id="outside"></button>`)
  assert.equal(findHostFullscreenExitButton(documentWide)?.id, 'outside')

  const none = setupDom(fullscreenPanel())
  assert.equal(findHostFullscreenExitButton(none), null)
})

test('the button that would enter fullscreen is never used as the exit control', () => {
  const doc = setupDom(fullscreenPanel('<button data-sidebar-right-mode="fullscreen" id="enter"></button>'))
  assert.equal(findHostFullscreenExitButton(doc), null)
})

test('exiting fullscreen clicks the official control and reports the action', () => {
  const doc = setupDom(fullscreenPanel('<button data-sidebar-right-mode="push" id="exit"></button>'))
  let clicked = 0
  doc.getElementById('exit').addEventListener('click', () => { clicked += 1 })
  assert.equal(exitHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 1)
})

test('exiting falls back to the host split focus when no control exists', () => {
  const doc = setupDom(fullscreenPanel())
  const modes = []
  assert.equal(exitHostRightSidebarFullscreen(doc, { setFocus: (mode) => modes.push(mode) }), true)
  assert.deepEqual(modes, ['split'])
})

test('exiting without any control and without a host seam reports failure', () => {
  const doc = setupDom(fullscreenPanel())
  assert.equal(exitHostRightSidebarFullscreen(doc), false)
})

test('exiting a non-fullscreen panel is a pure no-op', () => {
  const doc = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open><button data-sidebar-right-mode="push" id="exit"></button></div>')
  let clicked = 0
  doc.getElementById('exit').addEventListener('click', () => { clicked += 1 })
  const modes = []
  assert.equal(exitHostRightSidebarFullscreen(doc, { setFocus: (mode) => modes.push(mode) }), false)
  assert.equal(clicked, 0)
  assert.deepEqual(modes, [])
  assert.equal(exitHostRightSidebarFullscreen(undefined, { setFocus: () => modes.push('split') }), false)
  assert.deepEqual(modes, [])
})

test('the enter control is the official mode button inside the expanded push panel', () => {
  const doc = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open><button data-sidebar-right-mode="fullscreen" id="enter"></button></div>')
  const button = findHostFullscreenEnterButton(doc)
  assert.equal(button?.id, 'enter')

  const labelled = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open><button aria-label="全屏" id="label"></button></div>')
  assert.equal(findHostFullscreenEnterButton(labelled)?.id, 'label')

  const documentWide = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open></div><button data-sidebar-right-mode="fullscreen" id="outside"></button>')
  assert.equal(findHostFullscreenEnterButton(documentWide)?.id, 'outside')

  const none = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open></div>')
  assert.equal(findHostFullscreenEnterButton(none), null)
})

test('the button that would exit fullscreen is never used as the enter control', () => {
  const doc = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open><button data-sidebar-right-mode="push" id="exit"></button></div>')
  assert.equal(findHostFullscreenEnterButton(doc), null)
})

test('entering fullscreen clicks the official control and reports the action', () => {
  const doc = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open><button data-sidebar-right-mode="fullscreen" id="enter"></button></div>')
  let clicked = 0
  doc.getElementById('enter').addEventListener('click', () => { clicked += 1 })
  assert.equal(enterHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 1)
})

test('entering falls back to the host gui focus when no control exists', () => {
  const doc = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open></div>')
  const modes = []
  assert.equal(enterHostRightSidebarFullscreen(doc, { setFocus: (mode) => modes.push(mode) }), true)
  assert.deepEqual(modes, ['gui'])
})

test('entering an already fullscreen panel is a pure no-op', () => {
  const doc = setupDom(fullscreenPanel('<button data-sidebar-right-mode="fullscreen" id="enter"></button>'))
  let clicked = 0
  doc.getElementById('enter').addEventListener('click', () => { clicked += 1 })
  const modes = []
  assert.equal(enterHostRightSidebarFullscreen(doc, { setFocus: (mode) => modes.push(mode) }), false)
  assert.equal(clicked, 0)
  assert.deepEqual(modes, [])
})

test('仅隐藏面板存在时，不得把隐藏面板的按钮当成退出/进入控件', () => {
  const doc = setupDom(`
    <div class="dshDesktopFrame" data-rightbar-fullscreen="true">
      <div data-sidebar-right-session="session-hidden" hidden>
        <div data-sidebar-right-panel="fullscreen" data-sidebar-right-open>
          <button data-sidebar-right-mode="push" id="hidden-exit"></button>
          <button data-sidebar-right-mode="fullscreen" id="hidden-enter"></button>
        </div>
      </div>
    </div>
  `)
  // 面板全在隐藏会话里：镜像只是残留，不能判定当前会话全屏。
  assert.equal(isHostRightSidebarFullscreen(doc), false)
  assert.equal(findHostFullscreenExitButton(doc), null)
  assert.equal(findHostFullscreenEnterButton(doc), null)
})

test('面板自身的 aria-hidden 等同隐藏，不参与在屏判定', () => {
  const doc = setupDom('<div data-sidebar-right-panel="fullscreen" data-sidebar-right-open aria-hidden="true"></div>')
  assert.equal(isHostRightSidebarFullscreen(doc), false)
  assert.equal(findHostRightPanel(doc), null)
})

test('同帧连续两次调用 exitHostRightSidebarFullscreen 仅触发一次 toggle 按钮点击，微任务后恢复可用', async () => {
  const doc = setupDom(fullscreenPanel('<button data-sidebar-right-mode="push" id="exit"></button>'))
  const panel = doc.querySelector('[data-sidebar-right-panel]')
  let clicked = 0
  // 模拟宿主异步 React toggle：首帧提交前属性不立即翻转，连点两次会 true → false → true 抵消
  doc.getElementById('exit').addEventListener('click', () => {
    clicked += 1
    if (clicked % 2 === 1) {
      queueMicrotask(() => panel.setAttribute('data-sidebar-right-panel', 'push'))
    } else {
      panel.setAttribute('data-sidebar-right-panel', 'fullscreen')
    }
  })

  assert.equal(exitHostRightSidebarFullscreen(doc), true)
  assert.equal(exitHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 1, '同一同步帧内重复 exit 不得二次点击造成抵消')

  // 微任务提交之后恢复全屏，应允许用户再次显式退出
  await Promise.resolve()
  panel.setAttribute('data-sidebar-right-panel', 'fullscreen')
  assert.equal(exitHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 2)

  // resetHostFullscreenGuardForTests 应立即清除微任务幂等锁
  assert.equal(exitHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 2, '同步重复仍被抑制')
  resetHostFullscreenGuardForTests(doc)
  assert.equal(exitHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 3, '清理守卫后立即放行')
})

test('同帧连续两次调用 enterHostRightSidebarFullscreen 仅触发一次 toggle 按钮点击，微任务后恢复可用', async () => {
  const doc = setupDom('<div data-sidebar-right-panel="push" data-sidebar-right-open><button data-sidebar-right-mode="fullscreen" id="enter"></button></div>')
  let clicked = 0
  doc.getElementById('enter').addEventListener('click', () => { clicked += 1 })

  assert.equal(enterHostRightSidebarFullscreen(doc), true)
  assert.equal(enterHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 1, '同一同步帧内重复 enter 不得二次点击造成抵消')

  await Promise.resolve()
  assert.equal(enterHostRightSidebarFullscreen(doc), true)
  assert.equal(clicked, 2, '微任务结束后允许下一次显式进入全屏')
})

test('same-frame bursts request only one native mode click per DOM commit', async () => {
  // For bursts of identical expand or exit commands, the pending host toggle is clicked once and can be used again after commit.
  const bursts = fc.array(fc.integer({ min: 2, max: 9 }), { minLength: 1, maxLength: 6 })
  const startMode = fc.constantFrom('fullscreen', 'push')
  await fc.assert(fc.asyncProperty(bursts, startMode, async (sequence, currentMode) => {
    const doc = setupDom(`<div data-sidebar-right-panel="${currentMode}" data-sidebar-right-open>
      <button data-sidebar-right-mode="push"></button>
      <button data-sidebar-right-mode="fullscreen"></button>
    </div>`)
    const panel = findHostRightPanel(doc)
    let clicks = 0
    for (const button of panel.querySelectorAll('button')) {
      button.addEventListener('click', () => {
        clicks++
        queueMicrotask(() => panel.setAttribute('data-sidebar-right-panel', button.dataset.sidebarRightMode))
      })
    }
    try {
      for (const [index, callers] of sequence.entries()) {
        const targetMode = currentMode === 'fullscreen' ? 'push' : 'fullscreen'
        const requestMode = targetMode === 'push' ? exitHostRightSidebarFullscreen : enterHostRightSidebarFullscreen
        for (let i = 0; i < callers; i++) assert.equal(requestMode(doc), true)
        assert.equal(clicks, index + 1, 'more than one native click in a single frame')
        await Promise.resolve()
        assert.equal(panel.dataset.sidebarRightPanel, targetMode)
        currentMode = targetMode
      }
    } finally {
      doc.defaultView.close()
    }
  }), { seed: 504, numRuns: 20, examples: [[[2], 'fullscreen'], [[2], 'push']] })
})

test('collapseHostRightSidebar 使用原生 toggleExpanded 幂等收起，同帧防重入且缺失时走 DOM 兜底', async () => {
  const prop = fc.property(
    fc.boolean(),
    fc.integer({ min: 1, max: 4 }),
    fc.boolean(),
    fc.boolean(),
    fc.boolean(),
    (initialExpanded, repeatCount, hasNativeToggle, hasDomToggle, panelOpen) => {
      const panelOpenAttr = panelOpen ? 'data-sidebar-right-open="true"' : ''
      const domToggleHtml = hasDomToggle ? '<button type="button" data-sidebar-right-toggle id="right-toggle"></button>' : ''
      const doc = setupDom(`<div data-sidebar-right-panel="push" ${panelOpenAttr}>${domToggleHtml}</div>`)
      resetHostFullscreenGuardForTests(doc)
      resetWorkbenchHostAdapter()

      let expanded = initialExpanded
      let nativeCalls = 0
      let domClicks = 0
      const toggleEl = doc.getElementById('right-toggle')
      toggleEl?.addEventListener('click', () => {
        domClicks += 1
        expanded = !expanded
      })

      const sidebarRight = hasNativeToggle
        ? {
            isExpanded: () => expanded,
            toggleExpanded: () => {
              nativeCalls += 1
              expanded = !expanded
            },
          }
        : { isExpanded: () => expanded }

      try {
        const results = []
        for (let i = 0; i < repeatCount; i += 1) {
          results.push(collapseHostRightSidebar(doc, { sidebarRight }))
        }

        if (hasNativeToggle) {
          if (initialExpanded) {
            assert.equal(nativeCalls, 1, '已展开时同帧连续收起仅调用 1 次 native toggleExpanded')
            assert.equal(expanded, false, '终态必须收起')
            assert.ok(results.every((r) => r === true))
          } else {
            assert.equal(nativeCalls, 0, '本就收起时不得调用 toggleExpanded 误翻为展开')
            assert.equal(expanded, false)
            assert.ok(results.every((r) => r === false))
          }
          assert.equal(domClicks, 0)
        } else if (panelOpen && hasDomToggle) {
          assert.equal(domClicks, 1, '缺少 native toggleExpanded 时在展开面板上点击 1 次 DOM toggle')
          assert.ok(results.every((r) => r === true))
        } else {
          assert.equal(domClicks, 0)
          assert.ok(results.every((r) => r === false))
        }
        assert.equal(HOST_RIGHT_TOGGLE_SELECTOR, 'button[data-sidebar-right-toggle]')
      } finally {
        resetHostFullscreenGuardForTests(doc)
        resetWorkbenchHostAdapter()
        doc.defaultView.close()
        dom = undefined
      }
    },
  )
  fc.assert(prop, { seed: 681, numRuns: 40 })
  bindWorkbenchDeps({ sidebarRight: null })
})

test('exit/enterHostRightSidebarFullscreen 规避 DSH commandTarget 焦点陷落：焦点在浮动或包装节点时迁入 docked 按钮', () => {
  const focusLocation = fc.constantFrom('float', 'session-wrapper', 'hidden-pane', 'docked-pane', 'nav-rail')
  const direction = fc.constantFrom('exit', 'enter')

  fc.assert(fc.property(focusLocation, direction, (loc, dir) => {
    const startMode = dir === 'exit' ? 'fullscreen' : 'push'
    const targetMode = dir === 'exit' ? 'push' : 'fullscreen'
    const doc = setupDom(`
      <nav id="omnimux-nav-rail"><button type="button" id="rail-btn">首页</button></nav>
      <div data-sidebar-right-session="session-1" id="session-wrap" tabindex="-1">
        <div data-sidebar-right-panel="${startMode}" data-sidebar-right-open="true">
          <div data-dockkit-pane="hidden-pane" hidden><button type="button" id="hidden-focus">hidden</button></div>
          <section data-dockkit-pane="dock-pane">
            <button type="button" id="dock-inner">inner</button>
            <button type="button" data-sidebar-right-mode="${targetMode}" id="mode-btn">mode</button>
          </section>
          <div data-dockkit-float="float-pane"><button type="button" id="float-focus">float</button></div>
        </div>
      </div>
    `)
    resetHostFullscreenGuardForTests(doc)

    const panel = doc.querySelector('[data-sidebar-right-panel]')
    const modeBtn = doc.getElementById('mode-btn')
    let resolvedHost = null
    let appliedMode = startMode

    // 模拟 DSH 0.2.3-alpha.2 SidebarRightService.commandTarget(document.activeElement)
    const commandTarget = (activeEl) => {
      const inSession = activeEl?.closest?.('[data-sidebar-right-session]')
      if (inSession) {
        if (activeEl.closest?.('[data-dockkit-float]')) return { host: 'float' }
        const pane = activeEl.closest?.('[data-dockkit-pane]')
        if (!pane || pane.hasAttribute?.('hidden')) return undefined
        return { host: 'dock' }
      }
      return { host: 'dock' }
    }

    modeBtn.addEventListener('click', () => {
      resolvedHost = commandTarget(doc.activeElement)
      if (!resolvedHost || resolvedHost.host !== 'dock') return
      appliedMode = targetMode
      panel.setAttribute('data-sidebar-right-panel', targetMode)
    })

    const focusTargetMap = new Map([
      ['float', doc.getElementById('float-focus')],
      ['session-wrapper', doc.getElementById('session-wrap')],
      ['hidden-pane', doc.getElementById('hidden-focus')],
      ['docked-pane', doc.getElementById('dock-inner')],
      ['nav-rail', doc.getElementById('rail-btn')],
    ])
    const focusTarget = focusTargetMap.get(loc)
    focusTarget.focus()
    assert.equal(doc.activeElement, focusTarget)

    try {
      const ok = dir === 'exit'
        ? exitHostRightSidebarFullscreen(doc)
        : enterHostRightSidebarFullscreen(doc)
      assert.equal(ok, true)
      assert.deepEqual(resolvedHost, { host: 'dock' }, `${loc} 场景下 commandTarget 必须落到 docked pane`)
      assert.equal(appliedMode, targetMode, `${loc} 场景下不能因焦点陷落而静默失手`)
    } finally {
      resetHostFullscreenGuardForTests(doc)
      doc.defaultView.close()
      dom = undefined
    }
  }), { seed: 682, numRuns: 20 })
})
