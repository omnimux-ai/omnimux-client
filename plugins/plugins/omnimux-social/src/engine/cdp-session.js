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
    }
  })

  ws.addEventListener('close', () => {
    closed = true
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

    close() {
      closed = true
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
  WebSocketImpl,
  logger,
} = {}) {
  const client = createRawCdpClient(wsEndpoint, { WebSocketImpl, logger })
  await client.open()

  let sessionId = null
  let targetId = null
  try {
    const { targetInfos } = await client.call('Target.getTargets', {})
    const pages = (targetInfos || []).filter((t) => t?.type === 'page' && !String(t.url || '').startsWith('devtools://'))
    const hint = String(urlHint || '').toLowerCase()
    const picked =
      (hint ? pages.find((t) => String(t.url || '').toLowerCase().includes(hint)) : null) ||
      pages[0]
    if (!picked) {
      throw new SocialError('runtime-unavailable', 'No open browser tab available for CDP attachment')
    }
    targetId = picked.targetId
    const attached = await client.call('Target.attachToTarget', { targetId, flatten: true })
    sessionId = attached.sessionId
    await client.call('DOM.enable', {}, sessionId)
    await client.call('Page.enable', {}, sessionId).catch(() => {})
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

  async function findFileInput({ preferVideo = false, preferImage = false } = {}) {
    const doc = await client.call('DOM.getDocument', { depth: -1, pierce: true }, sessionId)
    const inputs = findFileInputsInDomTree(doc?.root, [])
    if (inputs.length === 0) return null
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

  async function dispose() {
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
    captureScreenshot,
    call: (method, params = {}) => client.call(method, params, sessionId),
    dispose,
  }
}
