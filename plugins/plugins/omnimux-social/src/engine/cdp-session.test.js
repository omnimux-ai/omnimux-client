import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  assertLoopbackWsUrl,
  createCdpPageSession,
  createRawCdpClient,
  findFileInputsInDomTree,
  findShadowButtonInDomTree,
} from './cdp-session.js'
import { SocialError } from '../errors.js'

const tempDirs = []
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeFakeWebSocket({ openSync = false, responder }) {
  return class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.listeners = new Map()
      this.sent = []
      this.readyState = openSync ? 1 : 0
      if (!openSync) {
        setTimeout(() => {
          this.readyState = 1
          this.emit('open', {})
        }, 0)
      }
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, [])
      this.listeners.get(type).push({ fn, once: Boolean(opts?.once) })
    }
    emit(type, ev) {
      const list = [...(this.listeners.get(type) || [])]
      for (const item of list) {
        item.fn(ev)
        if (item.once) {
          this.listeners.set(
            type,
            (this.listeners.get(type) || []).filter((x) => x !== item),
          )
        }
      }
    }
    send(raw) {
      const req = JSON.parse(raw)
      this.sent.push(req)
      const result = responder(req)
      setTimeout(() => {
        this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
      }, 0)
    }
    close() {
      this.readyState = 3
      this.emit('close', {})
    }
  }
}

describe('Loopback CDP isolated-world session engine', () => {
  it('enforces loopback-only ws:// endpoints with explicit ports', () => {
    assert.equal(assertLoopbackWsUrl('ws://127.0.0.1:9222/devtools/browser/abc'), 'ws://127.0.0.1:9222/devtools/browser/abc')
    assert.equal(assertLoopbackWsUrl('ws://localhost:9333/devtools/page/1'), 'ws://localhost:9333/devtools/page/1')
    assert.equal(assertLoopbackWsUrl('ws://[::1]:9444/devtools/browser/2'), 'ws://[::1]:9444/devtools/browser/2')

    for (const bad of [
      'wss://127.0.0.1:9222/devtools/browser/1',
      'http://127.0.0.1:9222/json',
      'ws://192.168.1.10:9222/devtools/browser/1',
      'ws://evil.example:9222/devtools/browser/1',
      'ws://127.0.0.1/devtools/browser/1',
      'not-a-url',
    ]) {
      assert.throws(() => assertLoopbackWsUrl(bad), (err) => err instanceof SocialError)
    }
  })

  it('registers message listeners before checking readyState === 1 and strictly forbids Runtime.enable', async () => {
    const SyncWs = makeFakeWebSocket({
      openSync: true,
      responder: (req) => ({ echo: req.method }),
    })
    const client = createRawCdpClient('ws://127.0.0.1:9555/devtools/browser/sync', { WebSocketImpl: SyncWs })
    await client.open()
    const pong = await client.call('Browser.getVersion', {})
    assert.deepEqual(pong, { echo: 'Browser.getVersion' })

    await assert.rejects(
      () => client.call('Runtime.enable', {}),
      (err) => err instanceof SocialError && err.code === 'permission-denied',
    )
    client.close()
  })

  it('pierces shadowRoots and contentDocument iframes for file inputs and closed shadow buttons', () => {
    const tree = {
      nodeType: 1,
      nodeName: 'DIV',
      children: [
        {
          nodeType: 1,
          nodeName: 'IFRAME',
          contentDocument: {
            nodeType: 9,
            nodeName: '#document',
            children: [
              { nodeType: 1, nodeName: 'INPUT', nodeId: 11, backendNodeId: 111, attributes: ['type', 'file', 'accept', 'video/mp4'] },
              { nodeType: 1, nodeName: 'INPUT', nodeId: 12, backendNodeId: 112, attributes: ['type', 'file', 'disabled', ''] },
            ],
          },
        },
        {
          nodeType: 1,
          nodeName: 'XHS-PUBLISH-BTN',
          shadowRoots: [
            {
              nodeType: 11,
              nodeName: '#document-fragment',
              children: [
                {
                  nodeType: 1,
                  nodeName: 'BUTTON',
                  nodeId: 21,
                  backendNodeId: 221,
                  attributes: ['type', 'button'],
                  children: [{ nodeType: 3, nodeValue: '发布' }],
                },
              ],
            },
          ],
        },
      ],
    }

    const inputs = findFileInputsInDomTree(tree, [])
    assert.equal(inputs.length, 1)
    assert.equal(inputs[0].nodeId, 11)
    assert.equal(inputs[0].accept, 'video/mp4')

    const btn = findShadowButtonInDomTree(tree, 'XHS-PUBLISH-BTN', /发布/)
    assert.ok(btn)
    assert.equal(btn.backendNodeId, 221)
  })

  it('executes Page.createIsolatedWorld without Runtime.enable, manages focus emulation, text insert, shadow clicks & screenshots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-soc-cdp-'))
    tempDirs.push(dir)
    const calls = []
    const AsyncWs = makeFakeWebSocket({
      openSync: false,
      responder: (req) => {
        calls.push(req)
        switch (req.method) {
          case 'Target.getTargets':
            return { targetInfos: [{ targetId: 't1', type: 'page', url: 'https://www.tiktok.com/tiktokstudio/upload' }] }
          case 'Target.attachToTarget':
            return { sessionId: 's1' }
          case 'Page.getFrameTree':
            return { frameTree: { frame: { id: 'f_main', url: 'https://www.tiktok.com/tiktokstudio/upload' }, childFrames: [] } }
          case 'Page.createIsolatedWorld':
            return { executionContextId: 77 }
          case 'Runtime.evaluate':
            return { result: { value: 'eval-ok' } }
          case 'DOM.getDocument':
            return {
              root: {
                nodeType: 1,
                nodeName: 'XHS-PUBLISH-BTN',
                shadowRoots: [{
                  nodeType: 11,
                  children: [{
                    nodeType: 1,
                    nodeName: 'BUTTON',
                    backendNodeId: 501,
                    attributes: [],
                    children: [{ nodeType: 3, nodeValue: '发布' }],
                  }],
                }],
              },
            }
          case 'DOM.getBoxModel':
            return { model: { border: [10, 20, 50, 20, 50, 40, 10, 40] } }
          case 'Network.getCookies':
            return { cookies: [{ name: 'sessionid', value: 'cookie-val' }] }
          case 'Page.captureScreenshot':
            return { data: Buffer.from('jpeg-bytes').toString('base64') }
          default:
            return {}
        }
      },
    })

    const session = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9556/devtools/browser/main',
      background: true,
      urlHint: 'tiktok',
      WebSocketImpl: AsyncWs,
    })

    assert.equal(calls.some((c) => c.method === 'Runtime.enable'), false)
    assert.ok(calls.some((c) => c.method === 'Emulation.setFocusEmulationEnabled' && c.params.enabled === true))

    const evalRes = await session.evalMain('window.location.href')
    assert.equal(evalRes, 'eval-ok')

    const clickedShadow = await session.clickShadowButton('XHS-PUBLISH-BTN', /发布/)
    assert.equal(clickedShadow, true)
    assert.ok(calls.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.x === 30 && c.params.y === 30))

    await session.clearAndInsertText(null, 100, 120, 'Clean caption')
    assert.ok(calls.some((c) => c.method === 'Input.insertText' && c.params.text === 'Clean caption'))

    const cookies = await session.getCookies()
    assert.equal(cookies[0].name, 'sessionid')

    const shotFile = join(dir, 'shot.jpg')
    await session.captureScreenshot(shotFile)
    assert.equal((await readFile(shotFile)).toString('utf8'), 'jpeg-bytes')

    await session.dispose()
    assert.ok(calls.some((c) => c.method === 'Emulation.setFocusEmulationEnabled' && c.params.enabled === false))
    assert.ok(calls.some((c) => c.method === 'Target.detachFromTarget'))
  })

  it('enforces background minimized window guard during navigation and restores window cleanly on bringToFront', async () => {
    const boundCalls = []
    let currentState = 'normal'
    const AsyncWs = makeFakeWebSocket({
      openSync: false,
      responder: (req) => {
        if (req.method === 'Target.getTargets') {
          return { targetInfos: [{ targetId: 't_win', type: 'page', url: 'https://x.com/ViralOps_' }] }
        }
        if (req.method === 'Target.attachToTarget') return { sessionId: 's_win' }
        if (req.method === 'Browser.getWindowForTarget') {
          return { windowId: 88, bounds: { left: 20, top: 40, width: 1200, height: 800, windowState: currentState } }
        }
        if (req.method === 'Browser.setWindowBounds') {
          boundCalls.push(req.params.bounds)
          if (req.params.bounds?.windowState) currentState = req.params.bounds.windowState
          return {}
        }
        return {}
      },
    })

    const session = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9557/devtools/browser/win',
      background: true,
      WebSocketImpl: AsyncWs,
    })

    const guard = await session.startBackgroundWindowGuard({ mode: 'minimized', intervalMs: 40 })
    assert.equal(currentState, 'minimized')
    // Simulate Chromium navigation un-minimizing the native window -> guard pulls it right back
    currentState = 'normal'
    await new Promise((r) => setTimeout(r, 90))
    assert.equal(currentState, 'minimized')

    // bringToFront stops guard and restores normal window state
    const activated = await session.bringToFront()
    assert.equal(activated, true)
    assert.equal(currentState, 'normal')
    assert.ok(boundCalls.some((b) => b.windowState === 'minimized'))
    assert.ok(boundCalls.some((b) => b.windowState === 'normal'))

    await guard.stop()
    await session.dispose()
  })

  it('rejects in-flight and subsequent calls on socket close/error with STALE_CDP-compatible WebSocket closed messages', async () => {
    const stalePattern = /WebSocket(?:\s+is\s+already)?\s+closed/i
    const sockets = []
    class HangingWs extends makeFakeWebSocket({ openSync: true, responder: () => ({}) }) {
      constructor(url) {
        super(url)
        sockets.push(this)
      }
      send(raw) {
        const req = JSON.parse(raw)
        this.sent.push(req)
        if (req.method === 'Page.getFrameTree') return
        const result = req.method === 'Target.getTargets'
          ? { targetInfos: [{ targetId: 't-drop', type: 'page', url: 'https://www.tiktok.com/' }] }
          : req.method === 'Target.attachToTarget'
            ? { sessionId: 's-drop' }
            : {}
        setTimeout(() => {
          this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
        }, 0)
      }
    }

    const sessionClose = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9558/devtools/browser/drop',
      background: false,
      WebSocketImpl: HangingWs,
    })
    const pendingCloseCall = sessionClose.evalMain('1')
    sockets[0].close()
    await assert.rejects(
      pendingCloseCall,
      (err) => err instanceof SocialError && err.code === 'runtime-unavailable' && stalePattern.test(err.message),
    )
    await assert.rejects(
      () => sessionClose.evalMain('1'),
      (err) => err instanceof SocialError && err.code === 'runtime-unavailable' && stalePattern.test(err.message),
    )

    const closedRaw = createRawCdpClient('ws://127.0.0.1:9558/devtools/browser/raw-drop', { WebSocketImpl: HangingWs })
    await closedRaw.open()
    sockets[1].close()
    await assert.rejects(
      () => closedRaw.open(),
      (err) => err instanceof SocialError && err.code === 'runtime-unavailable' && stalePattern.test(err.message),
    )

    const sessionError = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9559/devtools/browser/err',
      background: false,
      WebSocketImpl: HangingWs,
    })
    const pendingErrCall = sessionError.evalMain('1')
    sockets[2].emit('error', { message: 'ECONNRESET' })
    await assert.rejects(
      pendingErrCall,
      (err) => err instanceof SocialError && err.code === 'runtime-unavailable' && stalePattern.test(err.message),
    )
    await assert.rejects(
      () => sessionError.evalMain('1'),
      (err) => err instanceof SocialError && err.code === 'runtime-unavailable' && stalePattern.test(err.message),
    )
  })

  it('creates and attaches directly to a blank target when createBlankTarget is true, and enables DOM lazily when attach DOM.enable fails', async () => {
    const calls = []
    class SelectiveWs extends makeFakeWebSocket({ openSync: true, responder: () => ({}) }) {
      send(raw) {
        const req = JSON.parse(raw)
        calls.push(req)
        if (req.method === 'DOM.enable' && !calls.some((c) => c.method === 'DOM.getDocument') && req.id < 5) {
          setTimeout(() => {
            this.emit('message', { data: JSON.stringify({ id: req.id, error: { code: -32000, message: 'DOM stall during attach' } }) })
          }, 0)
          return
        }
        let result = {}
        if (req.method === 'Target.getTargets') {
          result = { targetInfos: [{ targetId: 't_heavy', type: 'page', url: 'https://www.tiktok.com/' }] }
        } else if (req.method === 'Target.createTarget') {
          result = { targetId: 't_blank_new' }
        } else if (req.method === 'Target.attachToTarget') {
          result = { sessionId: 's_blank' }
        } else if (req.method === 'DOM.getDocument') {
          result = { root: { nodeType: 9, children: [] } }
        }
        setTimeout(() => {
          this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
        }, 0)
      }
    }

    const session = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9560/devtools/browser/blank',
      background: true,
      urlHint: 'tiktok',
      createBlankTarget: true,
      preferBlank: true,
      WebSocketImpl: SelectiveWs,
    })

    assert.equal(session.blankTaskTarget, true)
    assert.equal(session.targetId, 't_blank_new')
    assert.equal(session.createdTargetId, 't_blank_new')
    const attachCall = calls.find((c) => c.method === 'Target.attachToTarget')
    assert.equal(attachCall.params.targetId, 't_blank_new', 'must never attach to the heavy existing tab')
    const domEnableCallsBefore = calls.filter((c) => c.method === 'DOM.enable').length
    assert.equal(domEnableCallsBefore, 0, 'blank task target must skip synchronous attach-time DOM.enable')

    await session.findFileInput()
    assert.equal(calls.filter((c) => c.method === 'DOM.enable').length, 1, 'DOM.enable must be enabled lazily before DOM.getDocument')
    await session.dispose()
  })

  it('closes created blank target on attach failure and keeps blankTaskTarget false when createTarget returns no targetId', async () => {
    const closeCalls = []
    class FailAttachWs extends makeFakeWebSocket({ openSync: true, responder: () => ({}) }) {
      send(raw) {
        const req = JSON.parse(raw)
        if (req.method === 'Target.attachToTarget') {
          setTimeout(() => {
            this.emit('message', { data: JSON.stringify({ id: req.id, error: { code: -32000, message: 'attach failed' } }) })
          }, 0)
          return
        }
        if (req.method === 'Target.closeTarget') closeCalls.push(req.params.targetId)
        let result = {}
        if (req.method === 'Target.getTargets') result = { targetInfos: [{ targetId: 't_old', type: 'page', url: 'https://example.com/' }] }
        else if (req.method === 'Target.createTarget') result = { targetId: 't_orphan' }
        setTimeout(() => {
          this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
        }, 0)
      }
    }
    await assert.rejects(
      () => createCdpPageSession({
        wsEndpoint: 'ws://127.0.0.1:9560/devtools/browser/orphan',
        createBlankTarget: true,
        WebSocketImpl: FailAttachWs,
      }),
      /attach failed/,
    )
    assert.deepEqual(closeCalls, ['t_orphan'])

    class EmptyCreateWs extends makeFakeWebSocket({ openSync: true, responder: () => ({}) }) {
      send(raw) {
        const req = JSON.parse(raw)
        let result = {}
        if (req.method === 'Target.getTargets') result = { targetInfos: [{ targetId: 't_user', type: 'page', url: 'https://example.com/' }] }
        else if (req.method === 'Target.createTarget') result = {}
        else if (req.method === 'Target.attachToTarget') result = { sessionId: 's_user' }
        setTimeout(() => {
          this.emit('message', { data: JSON.stringify({ id: req.id, result }) })
        }, 0)
      }
    }
    const fallbackSession = await createCdpPageSession({
      wsEndpoint: 'ws://127.0.0.1:9560/devtools/browser/empty',
      createBlankTarget: true,
      WebSocketImpl: EmptyCreateWs,
    })
    assert.equal(fallbackSession.targetId, 't_user')
    assert.equal(fallbackSession.blankTaskTarget, false)
    assert.equal(fallbackSession.createdTargetId, null)
    await fallbackSession.dispose()
  })
})
