// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TabFrame } from '../src/background/frames.ts'
import {
  TAB_MANAGEMENT_TOOL_NAMES as FACADE_TAB_MANAGEMENT_TOOL_NAMES,
  clearAllInputStates as facadeClearAllInputStates,
  dispatchOpenTab as facadeDispatchOpenTab,
  isNavigationCandidateTool as facadeIsNavigationCandidateTool,
  isTabManagementTool as facadeIsTabManagementTool,
  parseHttpUrl as facadeParseHttpUrl,
  resetInputState as facadeResetInputState,
  resetTabSnapshot as facadeResetTabSnapshot,
} from '../src/background/tools.ts'
import {
  TAB_MANAGEMENT_TOOL_NAMES,
  approvalFailure,
  isInjectablePage,
  isNavigationCandidateTool,
  isTabManagementTool,
  parseHttpUrl,
  wrapActionDelta,
} from '../src/background/tool-protocol.ts'
import {
  hasSnapshotBaseline,
  injectContentScript,
  resetTabSnapshot,
  snapshotAllFrames,
  validateElementTarget,
} from '../src/background/tool-snapshots.ts'
import {
  clearAllInputStates,
  dispatchTrustedInput,
  inputRoute,
  resetInputState,
} from '../src/background/tool-trusted-input.ts'
import { dispatchScreenshot } from '../src/background/tool-screenshot.ts'
import {
  dispatchOpenTab,
  dispatchTabManagementTool,
  dispatchTabNativeTool,
} from '../src/background/tool-tabs.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('background tools facade re-exports', () => {
  it('re-exports exact references from the owning sub-modules', () => {
    expect(FACADE_TAB_MANAGEMENT_TOOL_NAMES).toBe(TAB_MANAGEMENT_TOOL_NAMES)
    expect(facadeIsNavigationCandidateTool).toBe(isNavigationCandidateTool)
    expect(facadeIsTabManagementTool).toBe(isTabManagementTool)
    expect(facadeParseHttpUrl).toBe(parseHttpUrl)
    expect(facadeResetTabSnapshot).toBe(resetTabSnapshot)
    expect(facadeResetInputState).toBe(resetInputState)
    expect(facadeClearAllInputStates).toBe(clearAllInputStates)
    expect(facadeDispatchOpenTab).toBe(dispatchOpenTab)
  })
})

describe('tool-protocol helpers', () => {
  it('validates http(s) URLs, injectable origins, approval failures, and delta wrapping', () => {
    expect(parseHttpUrl('https://example.com/path?a=1')?.href).toBe('https://example.com/path?a=1')
    expect(parseHttpUrl('http://localhost:3000')?.href).toBe('http://localhost:3000/')
    expect(parseHttpUrl('chrome://settings')).toBeUndefined()
    expect(parseHttpUrl('ftp://example.com/file')).toBeUndefined()
    expect(parseHttpUrl('   ')).toBeUndefined()
    expect(parseHttpUrl('not a url')).toBeUndefined()

    expect(isInjectablePage('https://example.com')).toBe(true)
    expect(isInjectablePage('http://127.0.0.1:8080')).toBe(true)
    expect(isInjectablePage('chrome://extensions')).toBe(false)
    expect(isInjectablePage(undefined)).toBe(false)

    const prompt = { kind: 'action' as const, action: 'browser_click', summary: 'Click', origins: ['https://example.com'], canTrust: false }
    expect(approvalFailure(prompt, 'denied').error?.code).toBe('action-failed')
    expect(approvalFailure(prompt, 'unavailable').error?.message).toContain('side panel')
    expect(approvalFailure(prompt, 'timed-out').error?.code).toBe('timeout')
    expect(approvalFailure(prompt, 'cancelled').error?.code).toBe('bridge-closed')

    const subFrame: TabFrame = { frameId: 2, parentFrameId: 0, documentId: 'doc-2', url: 'https://embed.example/widget' }
    expect(wrapActionDelta('Clicked button', 'body', subFrame, 50)).toBe('Clicked button\nThe page settled and its current changes are inclu'.slice(0, 50))
    const wrapped = wrapActionDelta('Clicked button', 'button[1] Submit', subFrame, 4000)
    expect(wrapped).toContain('Clicked button')
    expect(wrapped).toContain('iframe frame=2 parent=0 origin=https://embed.example')
    expect(wrapped).toContain('button[1] Submit')
  })
})

describe('tool-snapshots state and script injection', () => {
  it('coalesces concurrent injections and tracks per-tab snapshot baselines', async () => {
    let resolveInject!: () => void
    let rejectInject!: (err: Error) => void
    const executeScript = vi.fn(() => new Promise<Array<{ frameId: number; result: undefined }>>((resolve, reject) => {
      resolveInject = () => resolve([{ frameId: 0, result: undefined }])
      rejectInject = reject
    }))
    const sendMessage = vi.fn(async () => ({ ok: true, result: { text: 'snap-content' } }))
    vi.stubGlobal('chrome', {
      scripting: { executeScript },
      tabs: { sendMessage },
    })

    const p1 = injectContentScript(91)
    const p2 = injectContentScript(91)
    expect(executeScript).toHaveBeenCalledTimes(1)
    resolveInject()
    await Promise.all([p1, p2])

    const p3 = injectContentScript(91)
    expect(executeScript).toHaveBeenCalledTimes(2)
    rejectInject(new Error('inject failed'))
    await expect(p3).rejects.toThrow('inject failed')

    const frames: TabFrame[] = [
      { frameId: 0, parentFrameId: -1, documentId: 'doc-main', url: 'https://example.com/' },
    ]
    const answer = await snapshotAllFrames(91, frames, { id: 's1', name: 'browser_snapshot', args: {} }, { maxItems: 60, maxChars: 8000 })
    expect(answer.ok).toBe(true)
    expect(hasSnapshotBaseline(91, frames[0]!)).toBe(true)
    expect(validateElementTarget({ id: 'c1', name: 'browser_click', args: { index: 1 } }, 91, frames)).toBeUndefined()

    resetTabSnapshot(91)
    expect(hasSnapshotBaseline(91, frames[0]!)).toBe(false)
    expect(validateElementTarget({ id: 'c2', name: 'browser_click', args: { index: 1 } }, 91, frames)?.error?.code).toBe('content-unavailable')
  })
})

describe('tool-trusted-input routing and state', () => {
  it('routes input modes, maps InputError to ToolAnswer, and resets modifier state cleanly', async () => {
    expect(inputRoute({ id: '1', name: 'browser_press', args: { key: 'Enter' } })).toBe('content')
    expect(inputRoute({ id: '2', name: 'browser_press', args: { key: 'a', modifiers: ['Control'] } })).toBe('trusted')
    expect(inputRoute({ id: '3', name: 'browser_press', args: { key: 'Enter', trusted: true } })).toBe('required')
    expect(inputRoute({ id: '4', name: 'browser_press', args: { key: 'a', modifiers: ['Control'], trusted: false } })).toBe('content')
    expect(inputRoute({ id: '5', name: 'browser_type', args: { text: 'hi', mode: 'insert' } })).toBe('trusted')
    expect(inputRoute({ id: '6', name: 'browser_clipboard', args: { action: 'write', text: 'x' } })).toBe('host')
    expect(inputRoute({ id: '7', name: 'browser_clipboard', args: { action: 'paste', method: 'system' } })).toBe('required')
    expect(inputRoute({ id: '8', name: 'browser_upload', args: { index: 0, paths: ['/tmp/a.png'] } })).toBe('required')
    expect(inputRoute({ id: '9', name: 'browser_click', args: { index: 0 } })).toBe('content')

    const frame: TabFrame = { frameId: 0, parentFrameId: -1, documentId: 'doc-1', url: 'https://example.com/' }
    const budget = { maxItems: 60, maxChars: 8000 }
    const badPress = await dispatchTrustedInput(
      11,
      frame,
      { id: '10', name: 'browser_press', args: { key: '', trusted: true } },
      budget,
      { supported: true, run: async () => undefined as never },
      false,
    )
    expect(badPress).toEqual({ ok: false, error: { code: 'bad-args', message: 'key must not be empty.' } })

    const noDebugger = await dispatchTrustedInput(
      11,
      frame,
      { id: '11', name: 'browser_upload', args: { index: 0, paths: ['/a.txt'] } },
      budget,
      { supported: false, run: async () => undefined as never },
      false,
    )
    expect(noDebugger?.error?.code).toBe('input-unavailable')

    resetInputState(11)
    clearAllInputStates()
  })
})

describe('tool-screenshot module', () => {
  it('validates capture options, window focus, and decodes PNG image dimensions', async () => {
    const tab = { id: 5, url: 'https://example.com', active: true, windowId: 2 }
    expect((await dispatchScreenshot(tab, { id: 'sc-fmt', name: 'browser_screenshot', args: { format: 'gif' } })).error?.code).toBe('action-failed')
    expect((await dispatchScreenshot(tab, { id: 'sc-q', name: 'browser_screenshot', args: { quality: 0 } })).error?.code).toBe('action-failed')

    expect((await dispatchScreenshot({ id: 5, url: 'https://example.com', active: false, windowId: 2 }, { id: 'sc-inact', name: 'browser_screenshot', args: {} })).error?.code).toBe('content-unavailable')

    vi.stubGlobal('chrome', {
      windows: { get: vi.fn(async () => ({ focused: false })) },
      tabs: { captureVisibleTab: vi.fn() },
    })
    const unfocused = await dispatchScreenshot(tab, { id: 'sc-blur', name: 'browser_screenshot', args: {} })
    expect(unfocused.ok).toBe(false)
    expect(unfocused.error?.message).toContain('not focused')

    // Build a minimal 24-byte PNG header with 320x240 IHDR dimensions.
    const pngBytes = new Uint8Array(24)
    pngBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    const view = new DataView(pngBytes.buffer)
    view.setUint32(16, 320, false)
    view.setUint32(20, 240, false)
    let binary = ''
    for (const byte of pngBytes) binary += String.fromCharCode(byte)
    const dataUrl = `data:image/png;base64,${btoa(binary)}`

    vi.stubGlobal('chrome', {
      windows: { get: vi.fn(async () => ({ focused: true })) },
      tabs: { captureVisibleTab: vi.fn(async () => dataUrl) },
    })
    const captured = await dispatchScreenshot(tab, { id: 'sc-ok', name: 'browser_screenshot', args: {} })
    expect(captured).toEqual({
      ok: true,
      result: {
        image: {
          data: btoa(binary),
          mediaType: 'image/png',
          width: 320,
          height: 240,
        },
      },
    })
  })
})

describe('tool-tabs native and collection handlers', () => {
  it('serves metadata snapshots on protected URLs and sorts browser_list_tabs records', async () => {
    const budget = { maxItems: 60, maxChars: 8000 }
    const metadata = await dispatchTabNativeTool(
      7,
      'chrome://settings',
      'Settings',
      3,
      { id: 't1', name: 'browser_snapshot', args: {} },
      budget,
    )
    expect(metadata?.ok).toBe(true)
    expect((metadata?.result as { text: string }).text).toContain('Tab ID: 7')
    expect((metadata?.result as { text: string }).text).toContain('URL: chrome://settings')

    const badNav = await dispatchTabNativeTool(
      7,
      'chrome://settings',
      'Settings',
      3,
      { id: 't2', name: 'browser_navigate', args: { url: 'javascript:alert(1)' } },
      budget,
    )
    expect(badNav).toEqual({ ok: false, error: { code: 'action-failed', message: 'url must be a complete http or https URL.' } })

    const tabUpdate = vi.fn(async () => ({ id: 7 }))
    vi.stubGlobal('chrome', {
      tabs: {
        update: tabUpdate,
        query: vi.fn(async () => [
          { id: 20, windowId: 2, index: 1, active: false, title: 'B', url: 'https://b.example/' },
          { id: 10, windowId: 1, index: 0, active: true, title: 'A', url: 'https://a.example/' },
        ]),
      },
    })
    const nav = await dispatchTabNativeTool(
      7,
      'chrome://settings',
      'Settings',
      3,
      { id: 't3', name: 'browser_navigate', args: { url: 'https://example.org/next' } },
      budget,
    )
    expect(tabUpdate).toHaveBeenCalledWith(7, { url: 'https://example.org/next' })
    expect(nav).toEqual({
      ok: true,
      result: {
        text: 'Navigating to https://example.org/next. Call browser_snapshot again after the page loads.',
        navigationPending: true,
      },
    })

    const listed = await dispatchTabManagementTool(
      { id: 't4', name: 'browser_list_tabs', args: {} },
      budget,
      undefined,
      undefined,
      { unrestrictedAccess: true, controlledTabId: 20 },
    )
    expect(listed.ok).toBe(true)
    const rawListedText = (listed.result as { text: string }).text
    const innerJson = rawListedText.match(/<UNTRUSTED_PAGE_CONTENT[^>]*>\n([\s\S]*)\n<\/UNTRUSTED_PAGE_CONTENT/)?.[1]
    expect(innerJson).toBeDefined()
    const parsed = JSON.parse(innerJson!)
    expect(parsed.tabs.map((t: { tabId: number; controlled: boolean }) => [t.tabId, t.controlled])).toEqual([
      [10, false],
      [20, true],
    ])
  })
})
