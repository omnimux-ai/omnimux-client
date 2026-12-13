import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { SocialError } from '../errors.js'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/**
 * Enforce strict loopback-only CDP WebSocket URLs (SSRF / remote target guard).
 * @param {string} rawUrl
 * @returns {string}
 */
export function assertLoopbackWsUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(String(rawUrl || '').trim())
  } catch {
    throw new SocialError('invalid-input', 'CDP ws_endpoint must be a valid ws:// loopback URL')
  }
  if (parsed.protocol !== 'ws:') {
    throw new SocialError('insecure-endpoint', `Refusing non-ws CDP protocol "${parsed.protocol}"`)
  }
  const host = parsed.hostname.toLowerCase()
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new SocialError('insecure-endpoint', `Refusing non-loopback CDP host "${host}"`)
  }
  const port = Number(parsed.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new SocialError('invalid-input', 'CDP ws_endpoint must include an explicit TCP port')
  }
  return parsed.toString()
}

export function collectFrameEntries(frameTree, out = []) {
  if (!frameTree?.frame?.id) return out
  out.push({ id: frameTree.frame.id, url: String(frameTree.frame.url || '') })
  for (const child of frameTree.childFrames || []) {
    collectFrameEntries(child, out)
  }
  return out
}

export function findFileInputsInDomTree(node, matches = []) {
  if (!node || typeof node !== 'object') return matches
  if (node.nodeType === 1 && String(node.nodeName || '').toUpperCase() === 'INPUT') {
    const raw = Array.isArray(node.attributes) ? node.attributes : []
    const attrs = {}
    for (let i = 0; i < raw.length; i += 2) {
      attrs[String(raw[i] || '').toLowerCase()] = String(raw[i + 1] ?? '')
    }
    if (String(attrs.type || '').toLowerCase() === 'file' && attrs.disabled === undefined) {
      matches.push({
        nodeId: node.nodeId,
        backendNodeId: node.backendNodeId,
        accept: attrs.accept || '',
        multiple: Object.hasOwn(attrs, 'multiple'),
      })
    }
  }
  for (const child of node.children || []) findFileInputsInDomTree(child, matches)
  for (const sr of node.shadowRoots || []) findFileInputsInDomTree(sr, matches)
  if (node.contentDocument) findFileInputsInDomTree(node.contentDocument, matches)
  return matches
}

function readNodeText(node) {
  if (!node || typeof node !== 'object') return ''
  let acc = String(node.nodeValue || '')
  for (const child of node.children || []) acc += readNodeText(child)
  for (const sr of node.shadowRoots || []) acc += readNodeText(sr)
  if (node.contentDocument) acc += readNodeText(node.contentDocument)
  return acc
}

function parseNodeAttrs(node) {
  const raw = Array.isArray(node?.attributes) ? node.attributes : []
  const attrs = {}
  for (let i = 0; i < raw.length; i += 2) {
    attrs[String(raw[i] || '').toLowerCase()] = String(raw[i + 1] ?? '')
  }
  return attrs
}

/**
 * Locate a <button> inside a custom element's shadow DOM (e.g., closed web component hosts).
 */
export function findShadowButtonInDomTree(root, hostTagName, labelRe = /./) {
  const wantedHost = String(hostTagName || '').trim().toUpperCase()
  const hosts = []

  const walkHosts = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.nodeType === 1 && String(node.nodeName || '').toUpperCase() === wantedHost) {
      hosts.push(node)
    }
    for (const child of node.children || []) walkHosts(child)
    for (const sr of node.shadowRoots || []) walkHosts(sr)
    if (node.contentDocument) walkHosts(node.contentDocument)
  }
  walkHosts(root)

  for (const host of hosts) {
    const buttons = []
    const walkBtns = (node) => {
      if (!node || typeof node !== 'object') return
      if (node.nodeType === 1 && String(node.nodeName || '').toUpperCase() === 'BUTTON') {
        buttons.push(node)
      }
      for (const child of node.children || []) walkBtns(child)
      for (const sr of node.shadowRoots || []) walkBtns(sr)
      if (node.contentDocument) walkBtns(node.contentDocument)
    }
    for (const sr of host.shadowRoots || []) walkBtns(sr)
    const enabled = buttons.filter((b) => {
      const attrs = parseNodeAttrs(b)
      return !Object.hasOwn(attrs, 'disabled') && attrs['aria-disabled'] !== 'true'
    })
    const pool = enabled.length > 0 ? enabled : buttons
    const labeled = pool.find((b) => labelRe.test(readNodeText(b)))
    if (labeled) return labeled
    if (pool[0]) return pool[0]
  }
  return null
}

/**
 * Low-level WebSocket JSON-RPC CDP transport over loopback sockets.
 * Never enables `Runtime.enable` to preserve anti-detect stealth properties.
 */
export function createRawCdpClient(wsUrl, { WebSocketImpl = globalThis.WebSocket, logger } = {}) {
  const safeUrl = assertLoopbackWsUrl(wsUrl)
  if (typeof WebSocketImpl !== 'function') {
    throw new SocialError('runtime-unavailable', 'WebSocket client is unavailable in this runtime')
  }
  const ws = new WebSocketImpl(safeUrl)
  let nextId = 1
  const pending = new Map()
  const eventListeners = new Map()
  let closed = false

  const rejectAll = (err) => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(err)
    }
    pending.clear()
  }

  // Register message/close listeners immediately before open() checks readyState === 1
  // so synchronously opened WebSocket stubs never miss registering listeners.
  ws.addEventListener('message', (ev) => {
    let msg
    try {
      msg = JSON.parse(String(ev.data))
    } catch {
      return
    }
    if (msg?.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id)
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) {
        entry.reject(new SocialError('runtime-unavailable', `${msg.error.message || 'CDP error'} (${msg.error.code ?? ''})`))
      } else {
        entry.resolve(msg.result)
      }
      return
    }
    if (msg?.method && eventListeners.has(msg.method)) {
      const listeners = [...eventListeners.get(msg.method)]
      for (const listener of listeners) {
        try {
          listener(msg.params || {}, msg)
        } catch {
          // Listener isolation: never break subsequent CDP message dispatch
        }
      }
    }
  })

  ws.addEventListener('close', () => {
    closed = true
    eventListeners.clear()
    rejectAll(new SocialError('runtime-unavailable', 'CDP WebSocket closed'))
  })

  return {
    wsUrl: safeUrl,

    async open(timeoutMs = 10_000) {
      if (ws.readyState === 1) return
      if (closed || ws.readyState === 3) {
        throw new SocialError('runtime-unavailable', 'CDP WebSocket is already closed')
      }
      await new Promise((resolve, reject) => {
        let settled = false
        const cleanup = () => {
          clearTimeout(timer)
          ws.removeEventListener?.('open', onOpen)
          ws.removeEventListener?.('error', onErr)
          ws.removeEventListener?.('close', onCloseBeforeOpen)
        }
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          cleanup()
          reject(new SocialError('ipc-timeout', 'Timed out connecting to loopback CDP WebSocket'))
        }, timeoutMs)
        const onOpen = () => {
          if (settled) return
          settled = true
          cleanup()
          resolve()
        }
        const onErr = (ev) => {
          if (settled) return
          settled = true
          cleanup()
          reject(new SocialError('runtime-unavailable', ev?.message || 'CDP WebSocket connection failed'))
        }
        const onCloseBeforeOpen = () => {
          if (settled) return
          settled = true
          cleanup()
          reject(new SocialError('runtime-unavailable', 'CDP WebSocket closed before open'))
        }
        ws.addEventListener('open', onOpen, { once: true })
        ws.addEventListener('error', onErr, { once: true })
        ws.addEventListener('close', onCloseBeforeOpen, { once: true })
      })
    },

    call(method, params = {}, sessionId = undefined, timeoutMs = 20_000) {
      if (method === 'Runtime.enable') {
        return Promise.reject(new SocialError('permission-denied', 'Runtime.enable is intentionally forbidden for stealth safety'))
      }
      if (closed) {
        return Promise.reject(new SocialError('runtime-unavailable', 'CDP WebSocket is already closed'))
      }
      return new Promise((resolve, reject) => {
        const id = nextId++
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new SocialError('ipc-timeout', `CDP method "${method}" timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        pending.set(id, { resolve, reject, timer })
        try {
          ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
        } catch (err) {
          clearTimeout(timer)
          pending.delete(id)
          reject(new SocialError('runtime-unavailable', err instanceof Error ? err.message : String(err)))
        }
      })
    },

    onEvent(method, handler) {
      if (!method || typeof handler !== 'function') return () => {}
      let set = eventListeners.get(method)
      if (!set) {
        set = new Set()
        eventListeners.set(method, set)
      }
      set.add(handler)
      return () => {
        set.delete(handler)
        if (set.size === 0) eventListeners.delete(method)
      }
    },

    close() {
      closed = true
      eventListeners.clear()
      rejectAll(new SocialError('runtime-unavailable', 'CDP WebSocket closed'))
      try {
        ws.close()
      } catch (err) {
        logger?.warn?.('omnimux-social: CDP WebSocket close warning', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },
  }
}

/**
 * Isolated-world page automation session attached over loopback CDP.
 */
export async function createCdpPageSession({
  wsEndpoint,
  background = true,
  urlHint = '',
  targetId: preferredTargetId = '',
  WebSocketImpl,
  logger,
} = {}) {
  const client = createRawCdpClient(wsEndpoint, { WebSocketImpl, logger })
  await client.open()

  let sessionId = null
  let targetId = null
  try {
    const { targetInfos } = await client.call('Target.getTargets', {}, undefined, 5_000)
    const pages = (targetInfos || []).filter((t) => t?.type === 'page' && !String(t.url || '').startsWith('devtools://'))
    const hint = String(urlHint || '').toLowerCase()
    const nonProbe = pages.filter((t) => !String(t.url || '').startsWith('http://fury.invalid/'))
    const picked =
      (preferredTargetId ? pages.find((t) => t.targetId === preferredTargetId) : null) ||
      (hint ? pages.find((t) => String(t.url || '').toLowerCase().includes(hint)) : null) ||
      nonProbe[nonProbe.length - 1] ||
      pages[pages.length - 1]
    if (!picked) {
      throw new SocialError('runtime-unavailable', 'No open browser tab available for CDP attachment')
    }
    targetId = picked.targetId
    const attached = await client.call('Target.attachToTarget', { targetId, flatten: true }, undefined, 5_000)
    sessionId = attached.sessionId
    await client.call('DOM.enable', {}, sessionId, 5_000)
    await client.call('Page.enable', {}, sessionId, 5_000).catch(() => {})
    if (background) {
      await client.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch((err) => {
        logger?.warn?.('omnimux-social: focus emulation skipped', { error: err?.message })
      })
    }
  } catch (err) {
    client.close()
    throw err
  }

  async function getRootFrameId() {
    const tree = await client.call('Page.getFrameTree', {}, sessionId)
    return tree?.frameTree?.frame?.id || null
  }

  async function evalInFrame(frameId, expression) {
    const resolvedFrameId = frameId || (await getRootFrameId())
    if (!resolvedFrameId) {
      throw new SocialError('runtime-unavailable', 'Unable to resolve CDP frameId for isolated evaluation')
    }
    const world = await client.call(
      'Page.createIsolatedWorld',
      { frameId: resolvedFrameId, worldName: 'omx_social_isolated', grantUniveralAccess: false },
      sessionId,
    )
    const res = await client.call(
      'Runtime.evaluate',
      {
        contextId: world.executionContextId,
        expression,
        returnByValue: true,
        awaitPromise: true,
      },
      sessionId,
    )
    if (res?.exceptionDetails) {
      const text = res.exceptionDetails?.exception?.description || res.exceptionDetails?.text || 'Isolated script error'
      throw new SocialError('runtime-unavailable', text)
    }
    return res?.result?.value
  }

  async function evalAllFrames(expression) {
    const tree = await client.call('Page.getFrameTree', {}, sessionId)
    const frames = collectFrameEntries(tree?.frameTree, [])
    const results = []
    for (const frame of frames) {
      try {
        const value = await evalInFrame(frame.id, expression)
        results.push({ frameId: frame.id, frameUrl: frame.url, value })
      } catch {
        // Ignore transient destroyed/cross-origin frame errors during navigation
      }
    }
    return results
  }

  async function findFileInput({ preferVideo = false, preferImage = false, preferImageOnly = false } = {}) {
    const doc = await client.call('DOM.getDocument', { depth: -1, pierce: true }, sessionId)
    const inputs = findFileInputsInDomTree(doc?.root, [])
    if (inputs.length === 0) return null
    if (preferImageOnly) {
      return inputs.find((i) => /\bimage\/|png|jpe?g|webp/i.test(i.accept) && !/\bvideo\/|mp4|mov|webm|m4v/i.test(i.accept)) || null
    }
    if (preferVideo) {
      const hit = inputs.find((i) => /video|mp4|mov/i.test(i.accept))
      if (hit) return hit
    }
    if (preferImage) {
      const hit = inputs.find((i) => /image|png|jpg|jpeg|webp/i.test(i.accept))
      if (hit) return hit
    }
    return inputs[0]
  }

  async function setFileInputFiles(nodeId, files) {
    await client.call('DOM.setFileInputFiles', { nodeId, files }, sessionId)
  }

  async function clickPoint(x, y) {
    await client.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 }, sessionId)
    await client.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId)
    await client.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId)
  }

  async function clickShadowButton(hostTagName, labelRe = /./) {
    const doc = await client.call('DOM.getDocument', { depth: -1, pierce: true }, sessionId)
    const button = findShadowButtonInDomTree(doc?.root, hostTagName, labelRe)
    if (!button?.backendNodeId) return false
    await client.call('DOM.scrollIntoViewIfNeeded', { backendNodeId: button.backendNodeId }, sessionId).catch(() => {})
    const box = await client.call('DOM.getBoxModel', { backendNodeId: button.backendNodeId }, sessionId)
    const quad = box?.model?.border || box?.model?.content || []
    if (quad.length < 8) return false
    const cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4
    const cy = (quad[1] + quad[3] + quad[5] + quad[7]) / 4
    await clickPoint(cx, cy)
    return true
  }

  async function clearAndInsertText(frameId, x, y, text) {
    await clickPoint(x, y)
    await new Promise((r) => setTimeout(r, 150))
    const selectAllMod = process.platform === 'darwin' ? 4 : 2
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await evalInFrame(
        frameId,
        `(() => {
          const active = document.activeElement;
          if (!active) return '';
          if (typeof active.focus === 'function') active.focus();
          try { document.execCommand('selectAll', false, null); } catch {}
          if (typeof active.select === 'function') {
            active.select();
          } else if (window.getSelection) {
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(active);
            sel.removeAllRanges();
            sel.addRange(range);
          }
          return '';
        })()`,
      ).catch(() => '')
      await client.call(
        'Input.dispatchKeyEvent',
        {
          type: 'keyDown',
          key: 'a',
          code: 'KeyA',
          windowsVirtualKeyCode: 65,
          modifiers: selectAllMod,
          commands: ['selectAll'],
        },
        sessionId,
      ).catch(() => {})
      await client.call(
        'Input.dispatchKeyEvent',
        { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: selectAllMod },
        sessionId,
      ).catch(() => {})
      await client.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, sessionId)
      await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, sessionId)
      await new Promise((r) => setTimeout(r, 80))
    }
    if (text) {
      await client.call('Input.insertText', { text: String(text) }, sessionId)
    }
  }

  async function clearCookies() {
    await client.call('Network.enable', {}, sessionId).catch(() => {})
    await client.call('Network.clearBrowserCookies', {}, sessionId)
  }

  async function getCookies(urls = []) {
    const params = Array.isArray(urls) && urls.length > 0 ? { urls } : {}
    const res = await client.call('Network.getCookies', params, sessionId).catch(() => null)
    return Array.isArray(res?.cookies) ? res.cookies : []
  }

  async function evalMain(expression) {
    return evalInFrame(null, expression)
  }

  async function captureScreenshot(outPath) {
    if (!background) {
      await client.call('Target.activateTarget', { targetId }).catch(() => {})
    }
    const shot = await client.call('Page.captureScreenshot', { format: 'jpeg', quality: 75 }, sessionId)
    if (!shot?.data) return null
    if (outPath) {
      await mkdir(dirname(outPath), { recursive: true, mode: 0o700 })
      await writeFile(outPath, Buffer.from(shot.data, 'base64'), { mode: 0o600 })
    }
    return shot.data
  }

  const activeCaptures = new Set()
  const activeGuards = new Set()
  let preGuardBounds = null

  function createNetworkCapture({
    urlPatterns = [],
    maxEntries = 80,
    maxBodyBytes = 2_000_000,
  } = {}) {
    const matchers = (Array.isArray(urlPatterns) ? urlPatterns : [urlPatterns])
      .filter(Boolean)
      .map((p) => (p instanceof RegExp ? p : new RegExp(String(p), 'i')))
    const matchesUrl = (url) => {
      if (!url) return false
      if (matchers.length === 0) return true
      return matchers.some((re) => re.test(url))
    }

    const requestMeta = new Map()
    const captured = []
    const inflightBodies = new Set()
    const unsubs = []
    let started = false
    let stopped = false

    async function fetchBody(reqInfo) {
      if (stopped || captured.length >= maxEntries) return
      try {
        const res = await client.call('Network.getResponseBody', { requestId: reqInfo.requestId }, sessionId, 8_000)
        if (!res || typeof res.body !== 'string') return
        const text = res.base64Encoded
          ? Buffer.from(res.body, 'base64').toString('utf8')
          : res.body
        if (!text || Buffer.byteLength(text, 'utf8') > maxBodyBytes) return
        let json = null
        const trimmed = text.trim()
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            json = JSON.parse(trimmed)
          } catch {
            json = null
          }
        }
        if (captured.length < maxEntries) {
          captured.push({
            requestId: reqInfo.requestId,
            url: reqInfo.url,
            status: reqInfo.status,
            mimeType: reqInfo.mimeType,
            type: reqInfo.type,
            body: text,
            json,
          })
        }
      } catch {
        // Response bodies can be evicted or unavailable on aborted/redirected subresources
      }
    }

    async function start() {
      if (started || stopped) return
      started = true
      activeCaptures.add(api)
      await client.call('Network.enable', { maxPostDataSize: 65536 }, sessionId).catch(() => {})
      unsubs.push(
        client.onEvent('Network.responseReceived', (params, rawMsg) => {
          if (rawMsg?.sessionId && sessionId && rawMsg.sessionId !== sessionId) return
          const reqId = params?.requestId
          const resp = params?.response
          const url = String(resp?.url || '')
          if (!reqId || !matchesUrl(url)) return
          requestMeta.set(reqId, {
            requestId: reqId,
            url,
            status: Number(resp?.status || 0),
            mimeType: String(resp?.mimeType || ''),
            type: String(params?.type || ''),
          })
        }),
      )
      unsubs.push(
        client.onEvent('Network.loadingFinished', (params, rawMsg) => {
          if (rawMsg?.sessionId && sessionId && rawMsg.sessionId !== sessionId) return
          const reqId = params?.requestId
          if (!reqId || !requestMeta.has(reqId)) return
          const info = requestMeta.get(reqId)
          requestMeta.delete(reqId)
          const p = fetchBody(info)
          inflightBodies.add(p)
          p.finally(() => inflightBodies.delete(p))
        }),
      )
      unsubs.push(
        client.onEvent('Network.loadingFailed', (params, rawMsg) => {
          if (rawMsg?.sessionId && sessionId && rawMsg.sessionId !== sessionId) return
          if (params?.requestId) requestMeta.delete(params.requestId)
        }),
      )
    }

    async function getCaptured({ settleMs = 250 } = {}) {
      if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs))
      if (inflightBodies.size > 0) {
        await Promise.allSettled([...inflightBodies])
      }
      return [...captured]
    }

    async function stop() {
      if (stopped) return [...captured]
      await getCaptured({ settleMs: 150 })
      stopped = true
      activeCaptures.delete(api)
      for (const unsub of unsubs.splice(0, unsubs.length)) {
        unsub()
      }
      requestMeta.clear()
      await client.call('Network.disable', {}, sessionId).catch(() => {})
      return [...captured]
    }

    const api = { start, getCaptured, stop }
    return api
  }

  async function scrollWindow({ steps = 3, deltaY = 680, delayMs = 650 } = {}) {
    const count = Math.max(1, Math.min(15, Number(steps) || 1))
    for (let i = 0; i < count; i += 1) {
      await client.call(
        'Input.dispatchMouseEvent',
        { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY },
        sessionId,
      ).catch(async () => {
        await evalMain(`window.scrollBy(0, ${Number(deltaY) || 680})`).catch(() => {})
      })
      if (delayMs > 0 && i + 1 < count) {
        await new Promise((r) => setTimeout(r, delayMs))
      }
    }
  }

  async function getWindowInfo() {
    const win = await client.call('Browser.getWindowForTarget', { targetId }, undefined, 5_000).catch(() => null)
    if (!win?.windowId) return null
    const bounds = win.bounds && typeof win.bounds === 'object' ? win.bounds : {}
    return {
      windowId: win.windowId,
      bounds,
      windowState: typeof bounds.windowState === 'string' && bounds.windowState ? bounds.windowState : 'normal',
    }
  }

  async function setWindowBounds(bounds) {
    if (!bounds || typeof bounds !== 'object') return false
    const win = await getWindowInfo()
    if (!win?.windowId) return false
    await client.call('Browser.setWindowBounds', {
      windowId: win.windowId,
      bounds,
    }, undefined, 5_000)
    return true
  }

  async function setWindowState(windowState) {
    if (!windowState) return false
    return setWindowBounds({ windowState })
  }

  async function startBackgroundWindowGuard({
    mode = 'minimized',
    offscreenBounds = { left: 10_000, top: 10_000, width: 1200, height: 800, windowState: 'normal' },
    intervalMs = 100,
  } = {}) {
    let stopped = false
    let timer = null
    let inflight = null
    let enforceCount = 0
    let cachedWindowId = null
    const normalizedMode = mode === 'offscreen' ? 'offscreen' : 'minimized'
    const paceMs = Math.max(40, Math.min(2_000, Number(intervalMs) || 100))

    const runStep = async () => {
      if (stopped) return
      const win = await getWindowInfo()
      if (stopped || !win?.windowId) return
      cachedWindowId = win.windowId
      if (!preGuardBounds && win.windowState === 'normal' && win.bounds) {
        const l = Number(win.bounds.left)
        const t = Number(win.bounds.top)
        if (!Number.isFinite(l) || !Number.isFinite(t) || (l >= -400 && l <= 2400 && t >= -100 && t <= 1800)) {
          preGuardBounds = {
            ...(Number.isFinite(l) ? { left: l } : {}),
            ...(Number.isFinite(t) ? { top: t } : {}),
            ...(Number.isFinite(Number(win.bounds.width)) ? { width: Number(win.bounds.width) } : {}),
            ...(Number.isFinite(Number(win.bounds.height)) ? { height: Number(win.bounds.height) } : {}),
            windowState: 'normal',
          }
        }
      }
      if (normalizedMode === 'offscreen') {
        const curL = Number(win.bounds?.left)
        const curT = Number(win.bounds?.top)
        const needsMove = win.windowState !== 'normal'
          || !Number.isFinite(curL)
          || !Number.isFinite(curT)
          || (Math.abs(curL) < 2000 && Math.abs(curT) < 1500)
        if (needsMove) {
          await client.call('Browser.setWindowBounds', {
            windowId: cachedWindowId,
            bounds: offscreenBounds,
          }, undefined, 5_000).catch(() => {})
          enforceCount += 1
        }
      } else if (win.windowState !== 'minimized') {
        await client.call('Browser.setWindowBounds', {
          windowId: cachedWindowId,
          bounds: { windowState: 'minimized' },
        }, undefined, 5_000).catch(() => {})
        enforceCount += 1
      }
    }

    const scheduleNext = () => {
      if (stopped) return
      timer = setTimeout(() => {
        if (stopped) return
        inflight = runStep()
          .catch(() => {})
          .finally(() => {
            inflight = null
            scheduleNext()
          })
      }, paceMs)
      timer.unref?.()
    }

    const guard = {
      async stop({ enforceFinal = false } = {}) {
        if (stopped) return
        stopped = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        activeGuards.delete(guard)
        if (inflight) {
          await Promise.resolve(inflight).catch(() => {})
        }
        if (enforceFinal && cachedWindowId) {
          const finalBounds = normalizedMode === 'offscreen' ? offscreenBounds : { windowState: 'minimized' }
          await client.call('Browser.setWindowBounds', {
            windowId: cachedWindowId,
            bounds: finalBounds,
          }, undefined, 5_000).catch(() => {})
        }
      },
      getEnforceCount: () => enforceCount,
    }

    activeGuards.add(guard)
    await runStep().catch(() => {})
    if (!stopped) scheduleNext()
    return guard
  }

  async function bringToFront() {
    for (const guard of [...activeGuards]) {
      await guard.stop({ enforceFinal: false }).catch(() => {})
    }
    let activated = false
    if (background) {
      await client.call('Emulation.setFocusEmulationEnabled', { enabled: false }, sessionId).catch(() => {})
    }
    await client.call('Target.activateTarget', { targetId }).then(() => { activated = true }).catch(() => {})
    const win = await getWindowInfo()
    if (win?.windowId) {
      const l = Number(win.bounds?.left)
      const t = Number(win.bounds?.top)
      const isOffscreen = Number.isFinite(l) && Number.isFinite(t) && (Math.abs(l) >= 2400 || Math.abs(t) >= 1800)
      if (win.windowState === 'minimized' || isOffscreen) {
        const restoreBounds = isOffscreen
          ? (preGuardBounds || { left: 80, top: 80, windowState: 'normal' })
          : { windowState: 'normal' }
        await client.call('Browser.setWindowBounds', {
          windowId: win.windowId,
          bounds: restoreBounds,
        }).catch(() => {})
      }
    }
    await client.call('Page.bringToFront', {}, sessionId).then(() => { activated = true }).catch(() => {})
    return activated
  }

  async function dispose() {
    for (const guard of [...activeGuards]) {
      await guard.stop({ enforceFinal: false }).catch(() => {})
    }
    for (const capture of [...activeCaptures]) {
      await capture.stop().catch(() => {})
    }
    if (background) {
      await client.call('Emulation.setFocusEmulationEnabled', { enabled: false }, sessionId).catch(() => {})
    }
    if (sessionId) {
      await client.call('Target.detachFromTarget', { sessionId }).catch(() => {})
    }
    client.close()
  }

  return {
    targetId,
    sessionId,
    getRootFrameId,
    getWindowInfo,
    setWindowBounds,
    setWindowState,
    startBackgroundWindowGuard,
    evalInFrame,
    evalMain,
    evalAllFrames,
    findFileInput,
    setFileInputFiles,
    clickPoint,
    clickShadowButton,
    clearAndInsertText,
    clearCookies,
    getCookies,
    createNetworkCapture,
    scrollWindow,
    captureScreenshot,
    bringToFront,
    call: (method, params = {}) => client.call(method, params, sessionId),
    callBrowser: (method, params = {}, timeoutMs = 5_000) => client.call(method, params, undefined, timeoutMs),
    dispose,
  }
}
