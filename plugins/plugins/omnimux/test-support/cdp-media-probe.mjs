/**
 * Headless Chromium + CDP media-feature test helper (used by client E2E tests).
 * Uses `node:http` and `ws` instead of `globalThis.fetch` so it works cleanly
 * when `scripts/test-network-guard.mjs` is preloaded.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import WebSocket from 'ws'
import { findChromePath } from '../../../scripts/worktree-web-qa.mjs'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function httpGetJson(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`HTTP ${res.statusCode} for ${url}`))
        return
      }
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (error) {
          reject(new Error(`Invalid JSON from ${url}: ${error.message}`))
        }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy(new Error(`Timed out reading ${url}`))
    })
  })
}

async function waitForDevToolsPort(proc, profileDir, timeoutMs) {
  const portFile = join(profileDir, 'DevToolsActivePort')
  const stderrChunks = []
  return await new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearInterval(pollTimer)
      clearTimeout(deadlineTimer)
      fn(value)
    }

    const pollTimer = setInterval(() => {
      if (!existsSync(portFile)) return
      try {
        const firstLine = readFileSync(portFile, 'utf8').split(/\r?\n/, 1)[0].trim()
        const port = Number(firstLine)
        if (Number.isInteger(port) && port > 0) finish(resolve, port)
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          finish(reject, new Error(`Failed to read DevToolsActivePort: ${error.message}`))
        }
      }
    }, 60)

    const deadlineTimer = setTimeout(() => {
      finish(reject, new Error(`Chrome DevTools port timeout (${timeoutMs}ms): ${stderrChunks.join('').slice(-600)}`))
    }, timeoutMs)

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString()
      stderrChunks.push(text)
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text)
      if (match) finish(resolve, Number(match[1]))
    })
    proc.on('error', (error) => finish(reject, error))
    proc.on('exit', (code, signal) => {
      finish(reject, new Error(`Chrome exited before DevTools ready (code=${code}, signal=${signal}): ${stderrChunks.join('').slice(-600)}`))
    })
  })
}

async function discoverPageTarget(port, deadlineMs) {
  const endpoint = `http://127.0.0.1:${port}/json/list`
  let lastError = null
  while (Date.now() < deadlineMs) {
    try {
      const targets = await httpGetJson(endpoint, 2000)
      const page = Array.isArray(targets)
        ? targets.find((item) => item?.type === 'page' && typeof item?.webSocketDebuggerUrl === 'string')
        : null
      if (page) return page
    } catch (error) {
      lastError = error
    }
    await sleep(60)
  }
  throw new Error(`No CDP page target found at ${endpoint}${lastError ? `: ${lastError.message}` : ''}`)
}

async function connectCdp(wsUrl, timeoutMs) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WebSocket connect timeout (${timeoutMs}ms)`)), timeoutMs)
    ws.once('open', () => {
      clearTimeout(timer)
      resolve()
    })
    ws.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })

  let seq = 0
  const pending = new Map()
  const eventWaiters = new Map()

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString())
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id)
      pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (msg.error) entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message}`))
      else entry.resolve(msg.result)
      return
    }
    if (msg.method && eventWaiters.has(msg.method)) {
      const waiters = eventWaiters.get(msg.method)
      eventWaiters.delete(msg.method)
      for (const resolveWaiter of waiters) resolveWaiter(msg.params)
    }
  })

  ws.on('close', () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(`CDP socket closed while waiting for ${entry.method}`))
    }
    pending.clear()
  })

  function send(method, params = {}) {
    const id = ++seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP ${method} timed out (${timeoutMs}ms)`))
      }, timeoutMs)
      pending.set(id, { method, resolve, reject, timer })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }

  function waitEvent(method) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for CDP event ${method}`)), timeoutMs)
      const list = eventWaiters.get(method) || []
      list.push((params) => {
        clearTimeout(timer)
        resolve(params)
      })
      eventWaiters.set(method, list)
    })
  }

  return { ws, send, waitEvent }
}

async function terminateProcess(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return
  proc.kill('SIGTERM')
  const exited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 1500)
    proc.once('exit', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
  if (!exited && proc.exitCode === null && proc.signalCode === null) {
    proc.kill('SIGKILL')
  }
}

/**
 * Render an HTML/CSS fixture in headless Chromium and run sequential CDP media-emulation steps.
 * Each step entry specifies `{ emulatedMedia?: Array<{ name: string, value: string }>, expression: string }`.
 */
export async function runCdpMediaProbe({ name, styles, html, steps, timeoutMs = 20000 }) {
  const rootDir = mkdtempSync(join(tmpdir(), `omnimux-${name}-`))
  const profileDir = join(rootDir, 'profile')
  const pagePath = join(rootDir, 'probe.html')
  let proc = null
  let cdp = null

  try {
    writeFileSync(
      pagePath,
      `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>${styles}</style></head><body>${html}</body></html>`,
      'utf8',
    )

    const chromeArgs = [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--incognito',
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--password-store=basic',
      '--hide-scrollbars',
      '--window-size=1280,800',
      `--user-data-dir=${profileDir}`,
      '--remote-debugging-port=0',
      'about:blank',
    ]

    proc = spawn(findChromePath(), chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] })
    const port = await waitForDevToolsPort(proc, profileDir, timeoutMs)
    const target = await discoverPageTarget(port, Date.now() + timeoutMs)
    cdp = await connectCdp(target.webSocketDebuggerUrl, timeoutMs)

    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    const loaded = cdp.waitEvent('Page.loadEventFired')
    await cdp.send('Page.navigate', { url: pathToFileURL(pagePath).href })
    await loaded

    const results = []
    for (const step of steps) {
      await cdp.send('Emulation.setEmulatedMedia', {
        features: Array.isArray(step.emulatedMedia) ? step.emulatedMedia : [],
      })
      await cdp.send('Runtime.evaluate', {
        expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))',
        awaitPromise: true,
      })
      const evalResult = await cdp.send('Runtime.evaluate', {
        expression: `(${typeof step.measure === 'function' ? step.measure.toString() : step.expression})()`,
        returnByValue: true,
        awaitPromise: true,
      })
      if (evalResult?.exceptionDetails) {
        const message = evalResult.exceptionDetails.exception?.description || evalResult.exceptionDetails.text || 'CDP evaluation failed'
        throw new Error(message)
      }
      results.push(evalResult?.result?.value)
    }
    return results
  } finally {
    if (cdp?.ws) {
      try {
        cdp.ws.close()
      } catch (error) {
        console.warn('[cdp-media-probe] WebSocket close error:', error.message)
      }
      cdp.ws.terminate()
    }
    await terminateProcess(proc)
    rmSync(rootDir, { recursive: true, force: true })
  }
}
