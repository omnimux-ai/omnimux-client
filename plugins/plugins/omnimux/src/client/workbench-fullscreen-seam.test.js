import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { installWorkbenchGlobal, resetWorkbenchForTests } from './workbench.js'
import { resetHostFullscreenGuardForTests } from './workbench/host-fullscreen.js'

test('window.__omnimuxWorkbench exposes host right-sidebar fullscreen read/enter/exit seam', () => {
  const dom = new JSDOM(`<!DOCTYPE html><html><body>
    <div data-sidebar-right-panel="push" data-sidebar-right-open="true">
      <button data-sidebar-right-mode="fullscreen" type="button">Fullscreen</button>
      <button data-sidebar-right-mode="push" type="button">Push</button>
    </div>
  </body></html>`)
  const doc = dom.window.document
  const panel = doc.querySelector('[data-sidebar-right-panel]')
  const enterBtn = doc.querySelector('button[data-sidebar-right-mode="fullscreen"]')
  const exitBtn = doc.querySelector('button[data-sidebar-right-mode="push"]')
  enterBtn.addEventListener('click', () => panel.setAttribute('data-sidebar-right-panel', 'fullscreen'))
  exitBtn.addEventListener('click', () => panel.setAttribute('data-sidebar-right-panel', 'push'))

  const saved = {
    window: globalThis.window,
    document: globalThis.document,
  }
  Object.assign(globalThis, {
    window: dom.window,
    document: doc,
  })

  try {
    resetWorkbenchForTests(dom.window)
    resetHostFullscreenGuardForTests(doc)
    const api = installWorkbenchGlobal(dom.window)

    assert.equal(api.isRightSidebarFullscreen(doc), false)
    assert.equal(api.isRightSidebarFullscreen(), false)
    assert.equal(api.isRightSidebarFullscreen(null), false)

    assert.equal(api.enterRightSidebarFullscreen(doc), true)
    assert.equal(api.isRightSidebarFullscreen(doc), true)
    assert.equal(api.isRightSidebarFullscreen(), true)
    assert.equal(api.enterRightSidebarFullscreen(doc), false)

    assert.equal(api.exitRightSidebarFullscreen(doc), true)
    assert.equal(api.isRightSidebarFullscreen(doc), false)
    assert.equal(api.exitRightSidebarFullscreen(doc), false)
  } finally {
    resetHostFullscreenGuardForTests(doc)
    resetWorkbenchForTests(dom.window)
    if (saved.window === undefined) delete globalThis.window
    else globalThis.window = saved.window
    if (saved.document === undefined) delete globalThis.document
    else globalThis.document = saved.document
  }
})
