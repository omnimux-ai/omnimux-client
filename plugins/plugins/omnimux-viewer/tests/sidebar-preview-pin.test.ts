import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'
import { en, zh } from '../src/client/locales.ts'
import {
  registerSidebarDocumentExtensions,
  SIDEBAR_EDIT_ACTION_ID,
  SIDEBAR_PIN_ACTION_ID,
  SIDEBAR_PIN_MENU_ITEM_ID,
} from '../src/sidebar/register.ts'

const require = createRequire(import.meta.url)
const HERE = dirname(fileURLToPath(import.meta.url))
const SRC_SIDEBAR = join(HERE, '..', 'src', 'sidebar')

test('viewer locales define preview pin keys identically without middle dots', () => {
  const keys = ['sidebar.pinTab', 'sidebar.pinnedTab', 'sidebar.pinMenuPin', 'sidebar.pinMenuUnpin'] as const
  for (const key of keys) {
    assert.ok(zh[key], `missing zh key ${key}`)
    assert.ok(en[key], `missing en key ${key}`)
    assert.equal(zh[key].includes('·'), false)
    assert.equal(en[key].includes('·'), false)
  }
})

test('registerSidebarDocumentExtensions registers header pin action and tab menu item at order 40', () => {
  const slotSpecs: Record<string, unknown>[] = []
  const ctx = {
    documentPreviews: { register: () => () => {} },
    slots: {
      inject: (_name: string, register: () => () => void) => register(),
      register: (spec: Record<string, unknown>) => {
        slotSpecs.push(spec)
        return () => {}
      },
    },
    locale: { bind: () => (k: string) => zh[k as keyof typeof zh] ?? k },
  }
  const dispose = registerSidebarDocumentExtensions(ctx, {
    namespace: 'tool.viewer',
    loadStage: async () => ({}),
    getCachedStage: () => null,
    makeLazy: () => () => null,
  })
  const pinHeader = slotSpecs.find((s) => s.id === SIDEBAR_PIN_ACTION_ID)
  const editHeader = slotSpecs.find((s) => s.id === SIDEBAR_EDIT_ACTION_ID)
  const pinMenu = slotSpecs.find((s) => s.id === SIDEBAR_PIN_MENU_ITEM_ID)
  assert.equal(pinHeader?.name, 'sidebar.right.tab.document.actions')
  assert.equal(pinHeader?.order, 40)
  assert.equal(editHeader?.order, 50)
  assert.equal(pinMenu?.name, 'sidebar.right.tab.menu.item')
  assert.equal(pinMenu?.order, 40)
  assert.deepEqual((pinMenu?.inject as (sid: string) => { sessionId: string })('s-9'), { sessionId: 's-9' })
  dispose()
})

test('SidebarPreviewPinAction, SidebarPreviewPinMenuItem, and SidebarTextEditor auto-pin integrate with __omnimuxWorkbench', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:43120/' })
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevFetch = globalThis.fetch
  const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  const prevHTMLElement = globalThis.HTMLElement
  const prevRaf = globalThis.requestAnimationFrame
  globalThis.requestAnimationFrame = (cb) => { cb(0); return 0 }

  const pinned = new Set<string>()
  const listeners = new Set<() => void>()
  const pinCalls: string[] = []
  const emit = () => { for (const fn of listeners) fn() }
  const wb = {
    getCurrentSessionId: () => 'sess-1',
    getSnapshot: () => ({ activeTab: { id: 'tab-doc-1', kind: 'text' } }),
    isPreviewTabPinned: (sid: string, tid: string) => pinned.has(`${sid}:${tid}`),
    pinPreviewTab: (sid: string, tid: string) => {
      pinCalls.push(`${sid}:${tid}`)
      pinned.add(`${sid}:${tid}`)
      emit()
      return true
    },
    togglePreviewTabPin: (sid: string, tid: string) => {
      const k = `${sid}:${tid}`
      if (pinned.has(k)) {
        pinned.delete(k)
        emit()
        return false
      }
      pinned.add(k)
      pinCalls.push(k)
      emit()
      return true
    },
    subscribePreviewSlot: (fn: () => void) => {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  }
  Object.defineProperty(dom.window, '__omnimuxWorkbench', { value: wb, configurable: true })
  globalThis.window = dom.window as unknown as Window & typeof globalThis
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith('/read-text')) {
      return { ok: true, json: async () => ({ ok: true, content: 'hello', hash: 'h1', bytes: 5, writable: true, version: 'v1' }) } as Response
    }
    return { ok: true, json: async () => ({ ok: true, hash: 'h2', bytes: 6, version: 'v2' }) } as Response
  }

  const React = require('react')
  const { createRoot } = require('react-dom/client')
  const { act } = React
  const esbuild = require('esbuild')
  const outDir = mkdtempSync(join(HERE, '.tmp-pin-test-'))
  const outPin = join(outDir, 'pin.mjs')
  const outEditor = join(outDir, 'editor.mjs')
  const t = (k: string) => zh[k as keyof typeof zh] ?? k

  let root: ReturnType<typeof createRoot> | null = null
  const host = dom.window.document.createElement('div')
  host.innerHTML = '<div data-sidebar-right-session="sess-1"><div data-dockkit-content="tab-doc-1"><div id="mount"></div></div></div>'
  dom.window.document.body.appendChild(host)
  const mount = host.querySelector('#mount') as HTMLElement

  try {
    await esbuild.build({
      entryPoints: [join(SRC_SIDEBAR, 'SidebarPreviewPinAction.tsx')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      outfile: outPin,
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react/jsx-runtime'],
    })
    await esbuild.build({
      entryPoints: [join(SRC_SIDEBAR, 'SidebarTextEditor.tsx')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      outfile: outEditor,
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react/jsx-runtime'],
    })
    const { SidebarPreviewPinAction, SidebarPreviewPinMenuItem } = await import(pathToFileURL(outPin).href)
    const { SidebarEditHeaderAction, SidebarTextEditorBody } = await import(pathToFileURL(outEditor).href)

    // 1. Header toggle resolves tabId from DOM ancestor and toggles pinned state.
    root = createRoot(mount)
    await act(async () => {
      root!.render(React.createElement(SidebarPreviewPinAction, { absolutePath: '/tmp/a.md', sessionId: 'sess-1', t }))
    })
    const pinBtn = mount.querySelector('[data-omxsv-pin-tab="true"]') as HTMLButtonElement
    assert.ok(pinBtn)
    assert.equal(pinBtn.getAttribute('aria-pressed'), 'false')
    assert.equal(pinBtn.textContent, '固定标签')
    await act(async () => { pinBtn.click() })
    assert.equal(pinBtn.getAttribute('aria-pressed'), 'true')
    assert.equal(pinBtn.textContent, '已固定')

    // 2. Context menu item skips non-text tabs, toggles text tabs, and always calls dismiss().
    await act(async () => {
      root!.render(React.createElement(SidebarPreviewPinMenuItem, { tab: { id: 'clip-1', kind: 'omnimux-clip:studio' }, sessionId: 'sess-1', t }))
    })
    assert.equal(mount.querySelector('[data-omxsv-menu-pin="true"]'), null)

    let dismissed = 0
    await act(async () => {
      root!.render(React.createElement(SidebarPreviewPinMenuItem, {
        tab: { id: 'tab-doc-1', kind: 'text' },
        sessionId: 'sess-1',
        dismiss: () => { dismissed += 1 },
        t,
      }))
    })
    const menuItem = mount.querySelector('[data-omxsv-menu-pin="true"]') as HTMLButtonElement
    assert.ok(menuItem)
    assert.equal(menuItem.textContent, '取消固定')
    await act(async () => { menuItem.click() })
    assert.equal(dismissed, 1)
    assert.equal(pinned.has('sess-1:tab-doc-1'), false)

    // 3. Clicking header Edit auto-pins tab-doc-1.
    await act(async () => {
      root!.render(React.createElement(SidebarEditHeaderAction, { absolutePath: '/tmp/a.md', sessionId: 'sess-1', t }))
    })
    const editBtn = mount.querySelector('[data-omxsv-open-editor="true"]') as HTMLButtonElement
    await act(async () => { editBtn.click() })
    assert.equal(pinned.has('sess-1:tab-doc-1'), true)
    pinned.clear()
    pinCalls.length = 0

    // 4. Editing inside SidebarTextEditorBody auto-pins tab-doc-1.
    await act(async () => {
      root!.render(React.createElement(SidebarTextEditorBody, {
        resourceAddress: 'dsh-resource://file/session/sess-1/notes.md',
        content: { kind: 'renderer', revision: 1 },
        t,
      }))
    })
    const textarea = mount.querySelector('[data-omxsv-editor-textarea="true"]') as HTMLTextAreaElement
    assert.ok(textarea)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(textarea.constructor.prototype, 'value')?.set
      setter?.call(textarea, 'hello!')
      textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      textarea.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    assert.equal(pinned.has('sess-1:tab-doc-1'), true)

    // 5. Dragging a mounted docked tab into float auto-pins via MutationObserver and disables unpinning.
    pinned.clear()
    const wrapper = dom.window.document.createElement('div')
    wrapper.setAttribute('data-sidebar-right-session', 'sess-1')
    const hostPane = dom.window.document.createElement('div')
    hostPane.setAttribute('data-dockkit-host', 'dock')
    const contentDiv = dom.window.document.createElement('div')
    contentDiv.setAttribute('data-dockkit-content', 'tab-drag-1')
    const dragMount = dom.window.document.createElement('div')
    contentDiv.appendChild(dragMount)
    hostPane.appendChild(contentDiv)
    wrapper.appendChild(hostPane)
    dom.window.document.body.appendChild(wrapper)
    await act(async () => { root!.unmount() })
    root = createRoot(dragMount)
    await act(async () => {
      root!.render(React.createElement(SidebarPreviewPinAction, { absolutePath: '/tmp/b.md', sessionId: 'sess-1', t }))
    })
    assert.equal(pinned.has('sess-1:tab-drag-1'), false)
    await act(async () => {
      hostPane.setAttribute('data-dockkit-host', 'float')
      await Promise.resolve()
    })
    assert.equal(pinned.has('sess-1:tab-drag-1'), true)
    const dragBtn = dragMount.querySelector('[data-omxsv-pin-tab="true"]') as HTMLButtonElement
    assert.equal(dragBtn?.disabled, true)
    wrapper.remove()

    // 6. Portaled editor receives ownerTabId and auto-pins on Tab indentation even when activeTab differs.
    pinned.clear()
    const origGetSnap = wb.getSnapshot
    wb.getSnapshot = () => ({ activeTab: { id: 'wrong-active-tab', kind: 'text' } })
    const portalHost = dom.window.document.createElement('div')
    dom.window.document.body.appendChild(portalHost)
    await act(async () => { root!.unmount() })
    root = createRoot(portalHost)
    await act(async () => {
      root!.render(React.createElement(SidebarTextEditorBody, {
        resourceAddress: 'dsh-resource://file/session/sess-1/notes.md',
        content: { kind: 'renderer', revision: 1 },
        ownerTabId: 'tab-owner-9',
        t,
      }))
    })
    const portalTa = portalHost.querySelector('[data-omxsv-editor-textarea="true"]') as HTMLTextAreaElement
    await act(async () => {
      portalTa.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    assert.equal(pinned.has('sess-1:tab-owner-9'), true)
    assert.equal(pinned.has('sess-1:wrong-active-tab'), false)
    wb.getSnapshot = origGetSnap
    portalHost.remove()
  } finally {
    if (root) await act(async () => { root!.unmount() })
    host.remove()
    globalThis.window = prevWindow
    globalThis.document = prevDocument
    globalThis.fetch = prevFetch
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct
    globalThis.HTMLElement = prevHTMLElement
    globalThis.requestAnimationFrame = prevRaf
    rmSync(outDir, { recursive: true, force: true })
  }
})
