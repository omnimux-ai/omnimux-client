import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { assertLoopbackWsUrl as assertLoopbackWsUrlCore, createLoopbackCdpClient } from '../../lib/host-kit.js'
import { sanitizePlatformVerificationUrl } from '../accounts/profile-url.js'
import { SocialError } from '../errors.js'
import {
  createCursorTracker,
  generateMouseTrajectory,
  generateTypingPlan,
  generateWheelSteps,
  sampleClickDynamics,
  sampleHitboxPoint,
} from './cdp-humanize.js'

/**
 * Enforce strict loopback-only CDP WebSocket URLs (SSRF / remote target guard).
 * @param {string} rawUrl
 * @returns {string}
 */
export function assertLoopbackWsUrl(rawUrl) {
  return assertLoopbackWsUrlCore(rawUrl, {
    createError: (code, message) => new SocialError(code, message),
  })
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
  const client = createLoopbackCdpClient(wsUrl, {
    WebSocketImpl,
    defaultTimeoutMs: 20_000,
    forbiddenMethods: ['Runtime.enable', 'Debugger.enable', 'Console.enable'],
    onWarning: (stage, err) => {
      if (stage === 'close') {
        logger?.warn?.('omnimux-social: CDP WebSocket close warning', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },
    createError: (kind, message, detail) => {
      if (kind === 'invalid-input') return new SocialError('invalid-input', message)
      if (kind === 'insecure-endpoint') return new SocialError('insecure-endpoint', message)
      if (kind === 'forbidden-method') {
        return new SocialError('permission-denied', `${detail?.method || 'CDP method'} is intentionally forbidden for stealth safety`)
      }
      if (kind === 'open-timeout') {
        return new SocialError('ipc-timeout', 'Timed out connecting to loopback CDP WebSocket')
      }
      if (kind === 'timeout') {
        return new SocialError('ipc-timeout', `CDP method "${detail?.method}" timed out after ${detail?.timeoutMs}ms`)
      }
      if (kind === 'protocol-error') {
        return new SocialError('runtime-unavailable', `${detail?.protocolMessage || 'CDP error'} (${detail?.protocolCode ?? ''})`)
      }
      if (kind === 'closed' || kind === 'closed-by-caller') {
        if (detail?.method || message === 'CDP WebSocket is already closed') {
          return new SocialError('runtime-unavailable', 'CDP WebSocket is already closed')
        }
        return new SocialError(
          'runtime-unavailable',
          message === 'CDP WebSocket closed before open' ? message : 'CDP WebSocket closed',
        )
      }
      if (kind === 'socket-error') {
        return new SocialError('runtime-unavailable', 'CDP WebSocket closed (connection error)')
      }
      return new SocialError('runtime-unavailable', message)
    },
  })

  return {
    wsUrl: client.wsUrl,
    open: (timeoutMs = 10_000) => client.open(timeoutMs),
    call: (method, params = {}, sessionId = undefined, timeoutMs = 20_000) =>
      client.send(method, params, sessionId, timeoutMs),
    onEvent: (method, handler) =>
      !method || typeof handler !== 'function'
        ? () => {}
        : client.on(method, (payload) => handler(payload.params || {}, payload)),
    close: () => client.close('CDP WebSocket closed'),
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
  createBlankTarget = false,
  preferBlank = false,
  createBlankBackground = false,
  attachTimeoutMs = 10_000,
  WebSocketImpl,
  logger,
} = {}) {
  const attachBudgetMs = Number.isFinite(Number(attachTimeoutMs)) && Number(attachTimeoutMs) > 0
    ? Number(attachTimeoutMs)
    : 10_000
  const attachDeadline = Date.now() + attachBudgetMs
  const remainingAttachMs = () => Math.max(1, attachDeadline - Date.now())
  const client = createRawCdpClient(wsEndpoint, { WebSocketImpl, logger })
  await client.open(remainingAttachMs())

  let sessionId = null
  let targetId = null
  let createdTargetId = null
  let ownsBlankTaskTarget = false
  let domEnabled = false
  try {
    const { targetInfos } = await client.call('Target.getTargets', {}, undefined, remainingAttachMs())
    const pages = (targetInfos || []).filter((t) => t?.type === 'page' && !String(t.url || '').startsWith('devtools://'))
    const nonProbe = pages.filter((t) => !String(t.url || '').startsWith('http://fury.invalid/'))
    if (createBlankTarget) {
      const blankTab = preferBlank
        ? nonProbe.find((t) => String(t.url || '') === 'about:blank')
        : null
      if (blankTab?.targetId) {
        targetId = blankTab.targetId
        ownsBlankTaskTarget = true
      } else {
        let created = null
        if (createBlankBackground) {
          created = await client.call('Target.createTarget', { url: 'about:blank', background: true }, undefined, remainingAttachMs())
            .catch((err) => {
              logger?.warn?.('omnimux-social: background blank target create failed, retrying foreground', {
                error: err instanceof Error ? err.message : String(err),
              })
              return client.call('Target.createTarget', { url: 'about:blank' }, undefined, remainingAttachMs())
            })
        } else {
          created = await client.call('Target.createTarget', { url: 'about:blank' }, undefined, remainingAttachMs())
        }
        if (created?.targetId) {
          targetId = created.targetId
          createdTargetId = created.targetId
          ownsBlankTaskTarget = true
        }
      }
      if (!targetId) {
        const fallbackPicked =
          (preferredTargetId ? pages.find((t) => t.targetId === preferredTargetId) : null) ||
          nonProbe[nonProbe.length - 1] ||
          pages[pages.length - 1]
        if (fallbackPicked) targetId = fallbackPicked.targetId
      }
    } else {
      const hint = String(urlHint || '').toLowerCase()
      const picked =
        (preferredTargetId ? pages.find((t) => t.targetId === preferredTargetId) : null) ||
        (hint ? pages.find((t) => String(t.url || '').toLowerCase().includes(hint)) : null) ||
        nonProbe[nonProbe.length - 1] ||
        pages[pages.length - 1]
      if (picked) targetId = picked.targetId
    }
    if (!targetId) {
      throw new SocialError('runtime-unavailable', 'No open browser tab available for CDP attachment')
    }
    const attached = await client.call('Target.attachToTarget', { targetId, flatten: true }, undefined, remainingAttachMs())
    sessionId = attached.sessionId
    if (!ownsBlankTaskTarget) {
      await client.call('DOM.enable', {}, sessionId, Math.min(remainingAttachMs(), 5_000))
        .then(() => { domEnabled = true })
        .catch((err) => {
          logger?.warn?.('omnimux-social: DOM.enable deferred during attach', {
            error: err instanceof Error ? err.message : String(err),
          })
        })
    }
    await client.call('Page.enable', {}, sessionId, remainingAttachMs()).catch((err) => {
      logger?.debug?.('omnimux-social: Page.enable skipped during attach', {
        error: err instanceof Error ? err.message : String(err),
      })
    })
    if (background) {
      await client.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId, Math.min(remainingAttachMs(), 5_000)).catch((err) => {
        logger?.warn?.('omnimux-social: focus emulation skipped', { error: err?.message })
      })
    }
  } catch (err) {
    if (createdTargetId) {
      await client.call('Target.closeTarget', { targetId: createdTargetId }, undefined, 2_000).catch((closeErr) => {
        logger?.warn?.('omnimux-social: failed to close orphan blank target', {
          targetId: createdTargetId,
          error: closeErr instanceof Error ? closeErr.message : String(closeErr),
        })
      })
    }
    client.close()
    throw err
  }

  async function ensureDomEnabled() {
    if (domEnabled) return
    await client.call('DOM.enable', {}, sessionId, attachBudgetMs)
    domEnabled = true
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
    await ensureDomEnabled()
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
    await ensureDomEnabled()
    await client.call('DOM.setFileInputFiles', { nodeId, files }, sessionId)
  }

  const cursorTracker = createCursorTracker()
  const cursorSessionKey = createHash('sha256').update(String(wsEndpoint || 'cdp')).digest('hex').slice(0, 12)
  const humanSleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())

  async function readViewportSize() {
    try {
      const vp = await evalMain('({ w: window.innerWidth || 1280, h: window.innerHeight || 800 })')
      if (vp && Number.isFinite(vp.w) && Number.isFinite(vp.h)) {
        return { viewportWidth: vp.w, viewportHeight: vp.h }
      }
    } catch {
      // Fallback to desktop viewport bounds when isolated evaluation is unavailable
    }
    return { viewportWidth: 1280, viewportHeight: 800 }
  }

  async function clickPoint(x, y, { mode = 'fast', targetWidth = 36, speed = 1.0, allowOvershoot = true, rng = Math.random } = {}) {
    if (mode !== 'human') {
      await client.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', clickCount: 0 }, sessionId)
      await client.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId)
      await client.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId)
      cursorTracker.set(cursorSessionKey, targetId, x, y)
      return { x, y, mode: 'fast' }
    }

    const viewport = await readViewportSize()
    const start = cursorTracker.getOrSeed(cursorSessionKey, targetId, { ...viewport, rng })
    const trajectory = generateMouseTrajectory(start, { x, y }, { targetWidth, speed, allowOvershoot, rng })
    for (const step of trajectory) {
      if (step.delayMs > 0) await humanSleep(step.delayMs)
      await client.call(
        'Input.dispatchMouseEvent',
        { type: 'mouseMoved', x: step.x, y: step.y, button: 'none', clickCount: 0 },
        sessionId,
      )
    }
    const dyn = sampleClickDynamics({ rng })
    if (dyn.prePressMs > 0) await humanSleep(dyn.prePressMs)
    await client.call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId)
    if (dyn.holdMs > 0) await humanSleep(dyn.holdMs)
    const relX = x + dyn.slipDx
    const relY = y + dyn.slipDy
    if (dyn.slipDx !== 0 || dyn.slipDy !== 0) {
      await client.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: relX, y: relY, button: 'left', clickCount: 1 }, sessionId)
    }
    await client.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: relX, y: relY, button: 'left', clickCount: 1 }, sessionId)
    cursorTracker.set(cursorSessionKey, targetId, relX, relY)
    return { x: relX, y: relY, mode: 'human', trajectorySteps: trajectory.length }
  }

  async function clickBox(rect, { mode = 'human', tag = '', inputType = '', speed = 1.0, allowOvershoot = true, rng = Math.random } = {}) {
    const pt = sampleHitboxPoint(rect, { tag, inputType, rng })
    return clickPoint(pt.x, pt.y, {
      mode,
      targetWidth: Math.max(8, Number(rect?.width) || 36),
      speed,
      allowOvershoot,
      rng,
    })
  }

  async function scrollHuman(deltaX = 0, deltaY = 0, { x, y, mode = 'human', speed = 1.0, rng = Math.random } = {}) {
    const viewport = await readViewportSize()
    const pt = Number.isFinite(x) && Number.isFinite(y)
      ? { x, y }
      : cursorTracker.getOrSeed(cursorSessionKey, targetId, { ...viewport, rng })
    if (mode !== 'human') {
      await client.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x: pt.x, y: pt.y, deltaX, deltaY }, sessionId, 5_000)
      return { steps: 1, deltaX, deltaY }
    }
    const frames = generateWheelSteps(deltaX, deltaY, { speed, rng })
    for (const frame of frames) {
      await client.call(
        'Input.dispatchMouseEvent',
        { type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: frame.deltaX, deltaY: frame.deltaY },
        sessionId,
        5_000,
      )
      if (frame.delayMs > 0) await humanSleep(frame.delayMs)
    }
    return { steps: frames.length, deltaX, deltaY }
  }

  async function typeTextHuman(text, { mode = 'human', maxKeystrokeChars = 48, rng = Math.random } = {}) {
    const value = String(text ?? '')
    if (!value) return { mode: mode === 'human' ? 'keystrokes' : 'fast', steps: 0 }
    if (mode !== 'human') {
      await client.call('Input.insertText', { text: value }, sessionId)
      return { mode: 'fast', steps: 1 }
    }
    const plan = generateTypingPlan(value, { maxKeystrokeChars, rng })
    for (const step of plan.steps) {
      if (step.kind === 'char') {
        if (step.flightMs > 0) await humanSleep(step.flightMs)
        const keyDown = { type: 'keyDown', key: step.text, text: step.text }
        const keyUp = { type: 'keyUp', key: step.text }
        if (step.code) {
          keyDown.code = step.code
          keyUp.code = step.code
        }
        if (Number.isInteger(step.windowsVirtualKeyCode)) {
          keyDown.windowsVirtualKeyCode = step.windowsVirtualKeyCode
          keyUp.windowsVirtualKeyCode = step.windowsVirtualKeyCode
        } else if (/^[A-Za-z0-9]$/.test(step.text)) {
          const vk = step.text.toUpperCase().charCodeAt(0)
          keyDown.windowsVirtualKeyCode = vk
          keyUp.windowsVirtualKeyCode = vk
        }
        if (step.modifiers) {
          keyDown.modifiers = step.modifiers
          keyUp.modifiers = step.modifiers
        }
        await client.call('Input.dispatchKeyEvent', keyDown, sessionId)
        if (step.dwellMs > 0) await humanSleep(step.dwellMs)
        await client.call('Input.dispatchKeyEvent', keyUp, sessionId)
      } else if (step.kind === 'enter') {
        if (step.delayMs > 0) await humanSleep(step.delayMs)
        await client.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, sessionId)
        if (step.dwellMs > 0) await humanSleep(step.dwellMs)
        await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId)
      } else {
        if (step.delayMs > 0) await humanSleep(step.delayMs)
        await client.call('Input.insertText', { text: step.text }, sessionId)
      }
    }
    return { mode: plan.mode, steps: plan.steps.length }
  }

  async function clickShadowButton(hostTagName, labelRe = /./, opts = {}) {
    await ensureDomEnabled()
    const doc = await client.call('DOM.getDocument', { depth: -1, pierce: true }, sessionId)
    const button = findShadowButtonInDomTree(doc?.root, hostTagName, labelRe)
    if (!button?.backendNodeId) return false
    await client.call('DOM.scrollIntoViewIfNeeded', { backendNodeId: button.backendNodeId }, sessionId).catch(() => {})
    const box = await client.call('DOM.getBoxModel', { backendNodeId: button.backendNodeId }, sessionId)
    const quad = box?.model?.border || box?.model?.content || []
    if (quad.length < 8) return false
    if (opts?.mode === 'human') {
      const xs = [quad[0], quad[2], quad[4], quad[6]]
      const ys = [quad[1], quad[3], quad[5], quad[7]]
      const left = Math.min(...xs)
      const top = Math.min(...ys)
      await clickBox(
        { left, top, width: Math.max(0, Math.max(...xs) - left), height: Math.max(0, Math.max(...ys) - top) },
        { mode: 'human', tag: 'button' },
      )
      return true
    }
    const cx = (quad[0] + quad[2] + quad[4] + quad[6]) / 4
    const cy = (quad[1] + quad[3] + quad[5] + quad[7]) / 4
    await clickPoint(cx, cy, { mode: opts?.mode || 'fast' })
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

const BLOCKED_MEDIA_URL_PATTERNS = Object.freeze([
  '*.mp4', '*.mp4?*',
  '*.m4s', '*.m4s?*',
  '*.webm', '*.webm?*',
  '*.mov', '*.mov?*',
  '*.ts', '*.ts?*',
  '*.m3u8', '*.m3u8?*',
  '*.mp3', '*.mp3?*',
  '*.aac', '*.aac?*',
  '*.woff', '*.woff?*',
  '*.woff2', '*.woff2?*',
  '*.ttf', '*.ttf?*',
  '*.otf', '*.otf?*',
])

const XHS_RISK_CODES = new Set([300011, 300012, 300013, 300015, 300031, -510001])
const XHS_AUTH_CODES = new Set([-100, -101, -104])
const MAX_RISK_SIGNALS = 20

function readHeaderCI(headers, targetName) {
  if (!headers || typeof headers !== 'object') return ''
  const needle = targetName.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (String(k || '').toLowerCase() === needle && v !== undefined && v !== null) {
      return String(v).trim()
    }
  }
  return ''
}

function buildXhsCaptchaUrlFromHeaders(headers, redirectUrl = '') {
  const verifyUuid = readHeaderCI(headers, 'verifyuuid')
  if (!verifyUuid) return null
  const verifyType = readHeaderCI(headers, 'verifytype') || '102'
  const verifyBiz = readHeaderCI(headers, 'verifybiz') || '461'
  const safeRedirect = sanitizePlatformVerificationUrl('xhs', redirectUrl) || 'https://www.xiaohongshu.com/explore'
  const candidate =
    `https://www.xiaohongshu.com/website-login/captcha` +
    `?redirectPath=${encodeURIComponent(safeRedirect)}` +
    `&verifyUuid=${encodeURIComponent(verifyUuid)}` +
    `&verifyType=${encodeURIComponent(verifyType)}` +
    `&verifyBiz=${encodeURIComponent(verifyBiz)}`
  return sanitizePlatformVerificationUrl('xhs', candidate)
}

function isHostMatchForPlatform(platform, rawUrl) {
  if (!platform || !rawUrl) return false
  return Boolean(sanitizePlatformVerificationUrl(platform, rawUrl))
}

function createNetworkCapture({
    urlPatterns = [],
    maxEntries = 80,
    maxBodyBytes = 2_000_000,
    platform = '',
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
    const riskSignals = []
    const inflightBodies = new Set()
    const unsubs = []
    let started = false
    let stopped = false
    let droppedBodies = 0

    const pushRiskSignal = (signal) => {
      if (!signal || riskSignals.length >= MAX_RISK_SIGNALS) return
      riskSignals.push(signal)
    }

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
        if (json && typeof json === 'object' && !Array.isArray(json)) {
          const codeNum = Number(json.code)
          if (Number.isInteger(codeNum)) {
            if (XHS_RISK_CODES.has(codeNum)) {
              pushRiskSignal({
                kind: 'captcha',
                status: reqInfo.status || 200,
                reasonCode: `platform_risk_code_${codeNum}`,
                verificationUrl: reqInfo.verificationUrl || (platform ? sanitizePlatformVerificationUrl(platform, reqInfo.url) : null),
                url: reqInfo.url,
              })
            } else if (platform === 'xhs' && XHS_AUTH_CODES.has(codeNum)) {
              pushRiskSignal({
                kind: 'auth_expired',
                status: reqInfo.status || 200,
                reasonCode: `platform_auth_code_${codeNum}`,
                url: reqInfo.url,
              })
            }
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
        droppedBodies += 1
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
          const status = Number(resp?.status || 0)
          const matched = matchesUrl(url)
          const headers = resp?.headers && typeof resp.headers === 'object' ? resp.headers : null
          const isPlatformCaptchaStatus = (status === 461 || status === 471) && isHostMatchForPlatform(platform, url)

          if (matched || isPlatformCaptchaStatus) {
            if (status === 461 || status === 471) {
              const verificationUrl = platform === 'xhs'
                ? (buildXhsCaptchaUrlFromHeaders(headers, '') || sanitizePlatformVerificationUrl('xhs', url))
                : (platform ? sanitizePlatformVerificationUrl(platform, url) : null)
              pushRiskSignal({
                kind: 'captcha',
                status,
                reasonCode: `http_${status}_captcha`,
                verificationUrl,
                url,
              })
            } else if (matched && status === 429) {
              const retryRaw = Number(readHeaderCI(headers, 'retry-after'))
              const retryAfterSec = Number.isFinite(retryRaw) && retryRaw > 0 ? Math.min(86_400, Math.round(retryRaw)) : null
              pushRiskSignal({
                kind: 'rate_limit',
                status: 429,
                reasonCode: 'http_429_rate_limit',
                retryAfterSec,
                url,
              })
            } else if (matched && status === 401) {
              pushRiskSignal({
                kind: 'auth_expired',
                status: 401,
                reasonCode: 'http_401_unauthorized',
                url,
              })
            }
          }

          if (!reqId || !matched) return
          const verificationUrl = (status === 461 || status === 471) && platform === 'xhs'
            ? buildXhsCaptchaUrlFromHeaders(headers, '')
            : null
          requestMeta.set(reqId, {
            requestId: reqId,
            url,
            status,
            mimeType: String(resp?.mimeType || ''),
            type: String(params?.type || ''),
            verificationUrl,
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

    const api = {
      start,
      getCaptured,
      stop,
      count: () => captured.length,
      getRiskSignals: () => [...riskSignals],
      getDroppedCount: () => droppedBodies,
    }
    return api
  }

  async function setBlockedMedia(enabled) {
    try {
      if (enabled) {
        await client.call('Network.enable', {}, sessionId).catch(() => {})
        await client.call('Network.setBlockedURLs', { urls: [...BLOCKED_MEDIA_URL_PATTERNS] }, sessionId)
      } else {
        await client.call('Network.setBlockedURLs', { urls: [] }, sessionId)
      }
      return true
    } catch (err) {
      logger?.debug?.('omnimux-social: setBlockedMedia skipped', {
        enabled: Boolean(enabled),
        error: err instanceof Error ? err.message : String(err),
      })
      return false
    }
  }

  async function scrollWindow({ steps = 3, deltaY = 680, delayMs = 650, mode = 'human' } = {}) {
    const count = Math.max(1, Math.min(15, Number(steps) || 1))
    const dy = Number(deltaY) || 680
    for (let i = 0; i < count; i += 1) {
      await scrollHuman(0, dy, { mode }).catch(async () => {
        await evalMain(`window.scrollBy(0, ${dy})`).catch(() => {})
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
    blankTaskTarget: ownsBlankTaskTarget,
    createdTargetId,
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
    clickBox,
    scrollHuman,
    typeTextHuman,
    clickShadowButton,
    clearAndInsertText,
    clearCookies,
    getCookies,
    createNetworkCapture,
    setBlockedMedia,
    scrollWindow,
    captureScreenshot,
    bringToFront,
    onEvent: (method, handler) => client.onEvent(method, handler),
    call: (method, params = {}) => client.call(method, params, sessionId),
    callBrowser: (method, params = {}, timeoutMs = 5_000) => client.call(method, params, undefined, timeoutMs),
    dispose,
  }
}
