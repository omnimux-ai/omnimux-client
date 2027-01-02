import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { findChromePath } from '../../../../scripts/worktree-web-qa.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const kitRoot = resolve(here, '..', '..')
const pluginsRoot = resolve(kitRoot, '..', '..')
const require = createRequire(import.meta.url)

async function buildBundleJs() {
  const esbuild = require(join(pluginsRoot, 'node_modules/esbuild'))
  const entryCode = `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { FilterBar, Tabs } from 'dsh-ui-kit';
    import { resolveInitialTabId } from 'dsh-ui-kit/tab-order';

    const ORDER_KEY = 'e2e:tabs:order';
    const ITEMS = [
      { id: 'public', label: '爆款趋势' },
      { id: 'local', label: '灵感采集' },
      { id: 'rivals', label: '账号监控' },
    ];

    function App() {
      const [theme, setTheme] = useState('dark');
      const [narrow, setNarrow] = useState(false);
      const [active, setActive] = useState(() =>
        resolveInitialTabId(ORDER_KEY, ITEMS.map((i) => i.id), 'public'),
      );
      const [fixedActive, setFixedActive] = useState('all');

      document.body.dataset.theme = theme;
      if (theme === 'dark') document.body.setAttribute('data-ds-dark-theme', '');
      else document.body.removeAttribute('data-ds-dark-theme');

      return (
        <div id="e2e-root" style={{ maxWidth: narrow ? 390 : 960, margin: '0 auto' }}>
          <button id="toggle-theme" type="button" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>theme</button>
          <button id="toggle-narrow" type="button" onClick={() => setNarrow((n) => !n)}>narrow</button>
          <FilterBar
            className="e2e-filter-bar"
            filters={
              <Tabs
                id="insp-tabs"
                variant="underline"
                reorderable
                orderStorageKey={ORDER_KEY}
                items={ITEMS}
                activeId={active}
                onChange={setActive}
              />
            }
          />
          <FilterBar
            className="e2e-filter-bar"
            filters={
              <Tabs
                id="fixed-tabs"
                variant="underline"
                size="sm"
                items={[
                  { id: 'all', label: '全部账号' },
                  { id: 'devices', label: '设备' },
                  { id: 'risk', label: '风控' },
                ]}
                activeId={fixedActive}
                onChange={setFixedActive}
              />
            }
          />
        </div>
      );
    }

    createRoot(document.getElementById('root')).render(<App />);
  `
  const result = await esbuild.build({
    absWorkingDir: pluginsRoot,
    stdin: { contents: entryCode, resolveDir: pluginsRoot, loader: 'jsx' },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    alias: {
      'dsh-ui-kit': join(kitRoot, 'lib/index.js'),
      'dsh-ui-kit/tab-order': join(kitRoot, 'src/tabs/tab-order.js'),
    },
    nodePaths: [join(pluginsRoot, 'node_modules'), join(pluginsRoot, '../node_modules/.pnpm/node_modules')],
    plugins: [dshPrimitivesForTest()],
    loader: { '.css': 'empty' },
  })
  return result.outputFiles[0].text
}

function buildHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    :root, body[data-theme="light"] {
      --dsw-alias-bg-base: #ffffff;
      --dsw-alias-card-fill: #fafafa;
      --dsw-alias-bg-module-platform: #f5f6f7;
      --dsw-alias-bg-layer-3: #ffffff;
      --dsw-alias-label-primary: #0f1115;
      --dsw-alias-label-secondary: #61666b;
      --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
      --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.10);
      --dsw-alias-brand-primary: #4f46e5;
      --dsw-elevation-stroke: 0 0 0 0.5px rgba(0, 0, 0, 0.10);
      --dsw-elevation-soft: 0 4px 14px rgba(15, 17, 21, 0.10);
    }
    body[data-theme="dark"], body[data-ds-dark-theme] {
      --dsw-alias-bg-base: #151517;
      --dsw-alias-card-fill: #212123;
      --dsw-alias-bg-module-platform: #353638;
      --dsw-alias-bg-layer-3: #353638;
      --dsw-alias-label-primary: #f9fafb;
      --dsw-alias-label-secondary: #cfd3d6;
      --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
      --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
      --dsw-alias-brand-primary: #b0b2ff;
      --dsw-elevation-stroke: 0 0 0 0.5px rgba(255, 255, 255, 0.14);
      --dsw-elevation-soft: 0 4px 12px rgba(0, 0, 0, 0.36);
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 16px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: sans-serif; }
  </style>
</head>
<body data-theme="dark" data-ds-dark-theme>
  <div id="root"></div>
  <script type="module" src="/bundle.js"></script>
</body>
</html>`
}

async function launchChrome(profileDir, chromePath) {
  mkdirSync(profileDir, { recursive: true })
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--password-store=basic',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1280,800',
    'about:blank',
  ]
  if (process.platform === 'linux') args.push('--no-sandbox', '--disable-dev-shm-usage')
  const proc = spawn(chromePath, args)

  const cdpPort = await new Promise((resolvePort, rejectPort) => {
    const portFile = join(profileDir, 'DevToolsActivePort')
    const stderrTail = []
    let settled = false
    const finish = (fn, val) => {
      if (settled) return
      settled = true
      clearInterval(poll)
      clearTimeout(deadline)
      fn(val)
    }
    const poll = setInterval(() => {
      try {
        if (!existsSync(portFile)) return
        const p = Number(readFileSync(portFile, 'utf8').split('\n')[0].trim())
        if (Number.isInteger(p) && p > 0) finish(resolvePort, p)
      } catch {}
    }, 80)
    const deadline = setTimeout(() => finish(rejectPort, new Error(`Chrome timeout: ${stderrTail.join('')}`)), 25000)
    proc.stderr.on('data', (chunk) => {
      const s = chunk.toString()
      stderrTail.push(s)
      const m = s.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//)
      if (m) finish(resolvePort, Number(m[1]))
    })
    proc.on('error', (err) => finish(rejectPort, err))
  })

  const targets = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json())
  const pageTarget = targets.find((t) => t.type === 'page')
  assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected CDP page target')

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  let seq = 0
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq
      const onMsg = (ev) => {
        const msg = JSON.parse(ev.data)
        if (msg.id === id) {
          ws.removeEventListener('message', onMsg)
          if (msg.error) rej(new Error(`CDP ${method}: ${JSON.stringify(msg.error)}`))
          else res(msg.result || msg)
        }
      }
      ws.addEventListener('message', onMsg)
      ws.send(JSON.stringify({ id, method, params }))
    })

  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', rej, { once: true })
  })
  await send('Page.enable')
  await send('Runtime.enable')
  return { proc, ws, send }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function mouseMove(send, x, y, fromX = x, fromY = y, steps = 1) {
  for (let i = 1; i <= steps; i += 1) {
    const px = fromX + ((x - fromX) * i) / steps
    const py = fromY + ((y - fromY) * i) / steps
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'left', buttons: 1 })
    if (steps > 1) await wait(12)
  }
}

async function mouseClick(send, x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
  await wait(40)
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}

async function evaluate(send, expr) {
  const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (res.exceptionDetails) {
    const detail = res.exceptionDetails.exception?.description || res.exceptionDetails.text
    throw new Error(`Page eval failed: ${detail}`)
  }
  return res.result?.value
}

async function waitForSelector(send, selector, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = await evaluate(send, `Boolean(document.querySelector(${JSON.stringify(selector)}))`)
    if (found) return
    await wait(50)
  }
  throw new Error(`Timed out waiting for selector: ${selector}`)
}

describe('dsh-ui-kit Tabs long-press drag-to-reorder (e2e)', () => {
  it('reorders tabs via long-press and Alt+Arrow, suppresses trailing clicks, persists first tab on reload, and keeps fixed tabs immutable', { timeout: 60000 }, async (t) => {
    const chromePath = findChromePath()
    if (!chromePath) {
      t.skip('[environment-unavailable] Chromium executable not found')
      return
    }
    const bundleJs = await buildBundleJs()
    const html = buildHtml()
    const server = http.createServer((req, res) => {
      if (req.url === '/bundle.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        res.end(bundleJs)
        return
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    const url = `http://127.0.0.1:${port}/`
    const profileDir = join(tmpdir(), `dsh-tabs-reorder-e2e-${randomUUID()}`)
    const { proc, ws, send } = await launchChrome(profileDir, chromePath)

    const readState = (sel) =>
      evaluate(
        send,
        `(() => {
          const list = document.querySelector(${JSON.stringify(sel)});
          const bar = list.closest('[role="toolbar"]');
          const leftPane = bar ? bar.querySelector(':scope > div') : null;
          const btns = [...list.querySelectorAll('[role="tab"]')];
          return {
            dragging: list.getAttribute('data-dragging'),
            draggingActive: list.getAttribute('data-dragging-active'),
            indX: list.style.getPropertyValue('--ind-x'),
            order: btns.map((b) => b.dataset.tabId),
            active: btns.find((b) => b.getAttribute('aria-selected') === 'true')?.dataset.tabId || null,
            barHeight: bar ? bar.getBoundingClientRect().height : 0,
            leftEdge: leftPane ? leftPane.getBoundingClientRect().left : 0,
            rects: btns.map((b) => {
              const r = b.getBoundingClientRect();
              return { id: b.dataset.tabId, cx: r.left + r.width / 2, cy: r.top + r.height / 2, left: r.left, top: r.top, bottom: r.bottom };
            }),
            saved: localStorage.getItem('e2e:tabs:order'),
          };
        })()`,
      )

    try {
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
      await send('Page.navigate', { url })
      await waitForSelector(send, '#insp-tabs [role="tab"]')
      await wait(120)

      // 1. Short click switches active tab without dragging
      let st = await readState('#insp-tabs')
      await mouseClick(send, st.rects[1].cx, st.rects[1].cy)
      await wait(120)
      st = await readState('#insp-tabs')
      assert.equal(st.active, 'local')
      assert.deepEqual(st.order, ['public', 'local', 'rivals'])

      // 2. Drift >6px before 250ms cancels pending drag
      const pRect = st.rects[0]
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pRect.cx, y: pRect.cy, button: 'none', buttons: 0 })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pRect.cx, y: pRect.cy, button: 'left', buttons: 1, clickCount: 1 })
      await wait(50)
      await mouseMove(send, pRect.cx + 20, pRect.cy, pRect.cx, pRect.cy, 4)
      await wait(280)
      const driftMid = await readState('#insp-tabs')
      assert.equal(driftMid.dragging, null)
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pRect.cx + 20, y: pRect.cy, button: 'left', buttons: 0, clickCount: 1 })
      await wait(100)

      // 3. Long-press drag active tab ('public') to the right past 'local'
      await mouseClick(send, driftMid.rects.find((r) => r.id === 'public').cx, driftMid.rects[0].cy)
      await wait(120)
      st = await readState('#insp-tabs')
      assert.equal(st.active, 'public')
      const beforeIndX = Number.parseFloat(st.indX)
      const fromPub = st.rects[0]
      const targetLoc = st.rects[1]
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromPub.cx, y: fromPub.cy, button: 'none', buttons: 0 })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromPub.cx, y: fromPub.cy, button: 'left', buttons: 1, clickCount: 1 })
      await wait(330)
      await mouseMove(send, targetLoc.cx + 26, fromPub.cy, fromPub.cx, fromPub.cy, 10)
      await wait(120)
      const midActive = await readState('#insp-tabs')
      assert.equal(midActive.dragging, 'true')
      assert.equal(midActive.draggingActive, 'true')
      assert.ok(Number.parseFloat(midActive.indX) > beforeIndX + 40, `indicator must track active drag (${beforeIndX} -> ${midActive.indX})`)
      assert.equal(midActive.barHeight, 48)
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: targetLoc.cx + 26, y: fromPub.cy, button: 'left', buttons: 0, clickCount: 1 })
      await wait(260)

      st = await readState('#insp-tabs')
      assert.deepEqual(st.order, ['local', 'public', 'rivals'])
      assert.equal(st.active, 'public')
      assert.equal(st.saved, JSON.stringify(['local', 'public', 'rivals']))

      // 4. Drag inactive tab ('rivals') into slot 0 -> trailing click suppressed, stays inside 48px bar
      const fromRiv = st.rects[2]
      const toSlot0 = st.rects[0]
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromRiv.cx, y: fromRiv.cy, button: 'none', buttons: 0 })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromRiv.cx, y: fromRiv.cy, button: 'left', buttons: 1, clickCount: 1 })
      await wait(330)
      await mouseMove(send, toSlot0.cx, fromRiv.cy, fromRiv.cx, fromRiv.cy, 10)
      await wait(120)
      const midInactive = await readState('#insp-tabs')
      assert.equal(midInactive.dragging, 'true')
      const draggedRiv = midInactive.rects.find((r) => r.id === 'rivals')
      assert.ok(draggedRiv.left >= midInactive.leftEdge - 1, `slot 0 drag pill must not clip left edge (${draggedRiv.left} vs ${midInactive.leftEdge})`)
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toSlot0.cx, y: fromRiv.cy, button: 'left', buttons: 0, clickCount: 1 })
      await wait(260)

      st = await readState('#insp-tabs')
      assert.deepEqual(st.order, ['rivals', 'local', 'public'])
      assert.equal(st.active, 'public', 'trailing click after dragging inactive tab must be suppressed')

      // 5. Subsequent normal click still switches tab
      await mouseClick(send, st.rects[1].cx, st.rects[1].cy)
      await wait(100)
      st = await readState('#insp-tabs')
      assert.equal(st.active, 'local')

      // 6. Escape mid-drag cancels cleanly and delayed (>60ms) release on the same inactive tab does not switch active tab
      const savedBeforeEsc = st.saved
      const fromFirst = st.rects[0]
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fromFirst.cx, y: fromFirst.cy, button: 'none', buttons: 0 })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fromFirst.cx, y: fromFirst.cy, button: 'left', buttons: 1, clickCount: 1 })
      await wait(330)
      await mouseMove(send, fromFirst.cx + 12, fromFirst.cy, fromFirst.cx, fromFirst.cy, 4)
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await wait(140)
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: fromFirst.cx, y: fromFirst.cy, button: 'left', buttons: 0, clickCount: 1 })
      await wait(120)

      st = await readState('#insp-tabs')
      assert.equal(st.dragging, null)
      assert.deepEqual(st.order, ['rivals', 'local', 'public'])
      assert.equal(st.active, 'local', 'delayed release on original inactive tab after Escape must not switch active tab')
      assert.equal(st.saved, savedBeforeEsc)

      // 7. Alt + ArrowRight reorders focused tab ('rivals' -> index 1) and persists
      await evaluate(send, `document.querySelector('#insp-tabs [data-tab-id="rivals"]').focus()`)
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', modifiers: 1, windowsVirtualKeyCode: 39 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', modifiers: 1, windowsVirtualKeyCode: 39 })
      await wait(120)
      st = await readState('#insp-tabs')
      assert.deepEqual(st.order, ['local', 'rivals', 'public'])
      assert.equal(st.saved, JSON.stringify(['local', 'rivals', 'public']))

      // 8. Non-reorderable tabs stay immutable under long-press drag
      let fixed = await readState('#fixed-tabs')
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fixed.rects[1].cx, y: fixed.rects[1].cy, button: 'none', buttons: 0 })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fixed.rects[1].cx, y: fixed.rects[1].cy, button: 'left', buttons: 1, clickCount: 1 })
      await wait(330)
      await mouseMove(send, fixed.rects[0].cx, fixed.rects[1].cy, fixed.rects[1].cx, fixed.rects[1].cy, 6)
      const fixedMid = await readState('#fixed-tabs')
      assert.equal(fixedMid.dragging, null)
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: fixed.rects[0].cx, y: fixed.rects[1].cy, button: 'left', buttons: 0, clickCount: 1 })
      await wait(100)
      fixed = await readState('#fixed-tabs')
      assert.deepEqual(fixed.order, ['all', 'devices', 'risk'])

      // 9. Reload opens saved first tab ('local')
      await send('Page.navigate', { url })
      await waitForSelector(send, '#insp-tabs [role="tab"]')
      await wait(120)
      st = await readState('#insp-tabs')
      assert.deepEqual(st.order, ['local', 'rivals', 'public'])
      assert.equal(st.active, 'local')

      // 10. Narrow 390px viewport in light theme has zero horizontal overflow
      await evaluate(send, `document.getElementById('toggle-theme').click(); document.getElementById('toggle-narrow').click();`)
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false })
      await wait(180)
      const narrow = await evaluate(send, `({ overflow: document.documentElement.scrollWidth > window.innerWidth + 1, barHeight: document.querySelector('#insp-tabs').closest('[role="toolbar"]').getBoundingClientRect().height })`)
      assert.equal(narrow.overflow, false)
      assert.equal(narrow.barHeight, 48)
    } finally {
      try { ws.close() } catch {}
      try {
        if (proc.exitCode === null) {
          const exited = new Promise((res) => proc.once('exit', res))
          proc.kill('SIGTERM')
          await Promise.race([exited, wait(1500)])
          if (proc.exitCode === null) proc.kill('SIGKILL')
        }
      } catch {}
      await new Promise((r) => server.close(r))
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})
