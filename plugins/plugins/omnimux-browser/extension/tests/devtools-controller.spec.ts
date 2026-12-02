// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDebuggerBroker } from '../src/background/debugger-broker.ts'
import { DevToolsError, type DebuggerApi } from '../src/background/debugger-session.ts'
import { createDevToolsController } from '../src/background/devtools-controller.ts'

describe('createDevToolsController & shared DebuggerBroker', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function fakeDebuggerSurface() {
    const attached = new Set<number>()
    const eventListeners = new Set<(source: chrome.debugger.Debuggee, method: string, params?: unknown) => void>()
    const detachListeners = new Set<(source: chrome.debugger.Debuggee, reason: string) => void>()

    const api: DebuggerApi = {
      attach: vi.fn(async (target) => {
        if (target.tabId !== undefined) attached.add(target.tabId)
      }),
      detach: vi.fn(async (target) => {
        if (target.tabId !== undefined) attached.delete(target.tabId)
      }),
      sendCommand: vi.fn(async (_target, method, params) => {
        if (method === 'Page.getFrameTree') {
          return { frameTree: { frame: { id: 'f-main', url: 'https://example.com' }, childFrames: [] } }
        }
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
        if (method === 'DOM.querySelector') return { nodeId: 42 }
        if (method === 'DOM.describeNode') {
          return { node: { localName: 'button', attributes: ['id', 'save', 'class', 'btn'], childNodeCount: 0 } }
        }
        if (method === 'CSS.getComputedStyleForNode') {
          return { computedStyle: [{ name: 'color', value: 'rgb(17, 24, 39)' }, { name: 'display', value: 'inline-flex' }] }
        }
        if (method === 'CSS.getMatchedStylesForNode') {
          return { inlineStyle: { cssProperties: [{ name: 'color', value: 'rgb(17, 24, 39)' }] }, matchedCSSRules: [] }
        }
        if (method === 'DOM.getBoxModel') {
          return {
            model: {
              content: [10, 20, 110, 20, 110, 50, 10, 50],
              padding: [10, 20, 110, 20, 110, 50, 10, 50],
              border: [10, 20, 110, 20, 110, 50, 10, 50],
              margin: [10, 20, 110, 20, 110, 50, 10, 50],
            },
          }
        }
        if (method === 'Runtime.evaluate') {
          return { result: { type: 'string', value: `EVAL:${String(params?.expression ?? '')}` } }
        }
        if (method === 'Network.getResponseBody') {
          return { body: JSON.stringify({ secret: 'top-secret' }), base64Encoded: false }
        }
        return {}
      }),
      onEvent: {
        addListener: (fn) => { eventListeners.add(fn) },
        removeListener: (fn) => { eventListeners.delete(fn) },
      },
      onDetach: {
        addListener: (fn) => { detachListeners.add(fn) },
        removeListener: (fn) => { detachListeners.delete(fn) },
      },
    }

    return {
      api,
      attached,
      emitCdpEvent(tabId: number, method: string, params: unknown) {
        for (const fn of [...eventListeners]) fn({ tabId }, method, params)
      },
    }
  }

  it('shares one DebuggerBroker lease with input, wraps untrusted outputs, blocks forbidden attributes, and revokes cleanly without detaching input', async () => {
    const { api, attached, emitCdpEvent } = fakeDebuggerSurface()
    const broker = createDebuggerBroker({ api, idleDetachMs: 1_000 })
    const controller = createDevToolsController({
      broker,
      api,
      resolveTarget: async () => ({ tabId: 7, url: 'https://example.com', title: 'Example' }),
    })

    // Coexistence with input owner on the same tab
    const inputLease = await broker.acquire(7, 'input')
    expect(attached.has(7)).toBe(true)

    const evalOut = await controller.handle('browser_console_eval', { expression: 'document.title' })
    expect(api.attach).toHaveBeenCalledTimes(1)
    expect(evalOut.text).toContain('<UNTRUSTED_PAGE_CONTENT')
    expect(evalOut.text).toContain('EVAL:document.title')
    expect(evalOut.text).not.toContain('·')

    const elemOut = await controller.handle('browser_devtools_elements', { selector: '#save' })
    expect(elemOut.text).toContain('Element: button#save')
    expect(elemOut.text).toContain('Box: x 10 y 20 100x30')
    expect(elemOut.text).not.toContain('·')

    const attrReadOut = await controller.handle('browser_devtools_set_element_attribute', {
      selector: '#save',
      name: 'class',
    })
    expect(attrReadOut.text).toContain('<UNTRUSTED_PAGE_CONTENT')
    expect(attrReadOut.text).toContain('Attribute: class')
    expect(attrReadOut.text).not.toContain('·')

    const attrSetOut = await controller.handle('browser_devtools_set_element_attribute', {
      selector: '#save',
      name: 'data-qa',
      value: 'ready',
    })
    expect(attrSetOut.text).toContain('<UNTRUSTED_PAGE_CONTENT')
    expect(attrSetOut.text).toContain('After: ready')
    expect(attrSetOut.text).not.toContain('·')

    const styleOut = await controller.handle('browser_devtools_set_element_style', {
      selector: '#save',
      properties: [{ name: 'color', value: 'red' }],
    })
    expect(styleOut.text).toContain('<UNTRUSTED_PAGE_CONTENT')
    expect(styleOut.text).toContain('color: red')
    expect(styleOut.text).not.toContain('·')

    await expect(controller.handle('browser_devtools_set_element_attribute', {
      selector: '#save',
      name: 'onclick',
      value: 'alert(1)',
    })).rejects.toThrow(/script-capable attribute/i)

    // Network & console capture + sensitive header/auth-body redaction + zero middle dots
    emitCdpEvent(7, 'Network.requestWillBeSent', {
      requestId: 'req-1',
      type: 'XHR',
      timestamp: 100,
      request: {
        url: 'https://example.com/oauth/token',
        method: 'POST',
        headers: [{ name: 'Authorization', value: 'Bearer secret-abc' }, { name: 'Accept', value: 'application/json' }],
      },
    })
    emitCdpEvent(7, 'Network.responseReceived', {
      requestId: 'req-1',
      type: 'XHR',
      response: {
        status: 200,
        statusText: 'OK',
        mimeType: 'application/json',
        headers: { 'Set-Cookie': 'sid=xyz', 'Content-Type': 'application/json' },
      },
    })
    emitCdpEvent(7, 'Network.loadingFinished', { requestId: 'req-1', timestamp: 100.25, encodedDataLength: 256 })

    const netStatus = await controller.handle('browser_devtools_network', { action: 'status' })
    expect(netStatus.text).not.toContain('·')
    expect(netStatus.text).toContain('Network capture active')

    const detail = await controller.handle('browser_devtools_get_request', { index: 1, includeBody: true })
    expect(detail.text).toContain('Authorization: [redacted]')
    expect(detail.text).toContain('Set-Cookie: [redacted]')
    expect(detail.text).not.toContain('secret-abc')
    expect(detail.text).not.toContain('top-secret')
    expect(detail.text).not.toContain('·')

    // Revoking DevTools releases devtools owner while keeping active input lease attached
    await controller.revoke()
    expect(attached.has(7)).toBe(true)
    expect(broker.state().owners).toEqual(['input'])

    await expect(controller.handle('browser_console_eval', { expression: '1+1' })).rejects.toThrow(/revoked/i)

    await inputLease.release({ immediate: true })
    expect(attached.has(7)).toBe(false)
  })

  it('preserves DevToolsError detached and timeout codes in consoleEval and fetchBody', async () => {
    const surface = fakeDebuggerSurface()
    const detachListeners = new Set<(source: chrome.debugger.Debuggee, reason: string) => void>()
    let holdMethod: string | undefined
    const timeoutApi: DebuggerApi = {
      ...surface.api,
      sendCommand: vi.fn((target, method, params) => {
        if (holdMethod !== undefined && method === holdMethod) {
          return new Promise(() => {})
        }
        return surface.api.sendCommand(target, method, params)
      }),
      onDetach: {
        addListener: (fn) => { detachListeners.add(fn) },
        removeListener: (fn) => { detachListeners.delete(fn) },
      },
    }
    const controller = createDevToolsController({
      api: timeoutApi,
      commandTimeoutMs: 30,
      resolveTarget: async () => ({ tabId: 9, url: 'https://example.com', title: 'Example' }),
    })

    // Timeout during Runtime.evaluate must reject with DevToolsError('devtools-timeout')
    holdMethod = 'Runtime.evaluate'
    await expect(controller.handle('browser_console_eval', { expression: 'slow()' })).rejects.toSatisfy(
      (err: unknown) => err instanceof DevToolsError && err.code === 'devtools-timeout',
    )

    // Detach during Network.getResponseBody must reject with DevToolsError('devtools-detached')
    holdMethod = undefined
    surface.emitCdpEvent(9, 'Network.requestWillBeSent', {
      requestId: 'req-detach',
      type: 'XHR',
      timestamp: 100,
      request: { url: 'https://example.com/data', method: 'GET', headers: {} },
    })
    surface.emitCdpEvent(9, 'Network.responseReceived', {
      requestId: 'req-detach',
      type: 'XHR',
      response: { status: 200, statusText: 'OK', mimeType: 'application/json', headers: {} },
    })
    holdMethod = 'Network.getResponseBody'
    const bodyPromise = controller.handle('browser_devtools_request_body', { index: 1 })
    setTimeout(() => {
      for (const fn of [...detachListeners]) fn({ tabId: 9 }, 'target_closed')
    }, 5)
    await expect(bodyPromise).rejects.toSatisfy(
      (err: unknown) => err instanceof DevToolsError && err.code === 'devtools-detached',
    )
  })
})
