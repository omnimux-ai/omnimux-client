import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'
import { assetHandler } from '../../src/asset-route.ts'
import { ASSET_ROUTE } from '../../src/contract.ts'
import { createSidebarRoutes } from '../../src/sidebar-routes.ts'

const pluginRoot = fileURLToPath(new URL('../..', import.meta.url))

function findChromiumExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean)
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  const home = process.env.HOME
  if (home) {
    const cacheDirs = [
      join(home, 'Library', 'Caches', 'ms-playwright'),
      join(home, '.cache', 'ms-playwright'),
    ]
    for (const cacheDir of cacheDirs) {
      if (!existsSync(cacheDir)) continue
      for (const entry of readdirSync(cacheDir)) {
        if (entry.startsWith('chromium_headless_shell-')) {
          for (const [sub, binName] of [
            ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'],
            ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'],
            ['chrome-headless-shell-linux', 'chrome-headless-shell'],
            ['chrome-linux', 'headless_shell'],
          ]) {
            const bin = join(cacheDir, entry, sub, binName)
            if (existsSync(bin)) return bin
          }
        }
        if (entry.startsWith('chromium-')) {
          for (const [sub, binName] of [
            ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS', 'Google Chrome for Testing'],
            ['chrome-mac/Chromium.app/Contents/MacOS', 'Chromium'],
            ['chrome-linux64', 'chrome'],
            ['chrome-linux', 'chrome'],
          ]) {
            const bin = join(cacheDir, entry, sub, binName)
            if (existsSync(bin)) return bin
          }
        }
      }
    }
  }
  return undefined
}

async function resolveChromiumExecutable() {
  const found = findChromiumExecutable()
  if (found) return found
  try {
    const qa = await import('../../../../scripts/worktree-web-qa.mjs')
    if (typeof qa.findChromePath === 'function') {
      const qaPath = qa.findChromePath()
      if (qaPath && existsSync(qaPath)) return qaPath
    }
  } catch {
    // fallback helper unavailable
  }
  return undefined
}

function loadPlaywright() {
  const trySpecs = [
    ...(process.env.PLAYWRIGHT_FROM ? [
      [process.env.PLAYWRIGHT_FROM, 'playwright'],
      [process.env.PLAYWRIGHT_FROM, 'playwright-core'],
    ] : []),
    [join(pluginRoot, 'package.json'), 'playwright'],
    [join(pluginRoot, 'package.json'), 'playwright-core'],
    [join(pluginRoot, '../../..', 'app', 'dsh-desktop-next', 'package.json'), 'playwright'],
    [join(pluginRoot, '..', 'omnimux-browser', 'package.json'), 'playwright-core'],
    [join(pluginRoot, '../../..', 'plugins', 'package.json'), 'playwright'],
    [join(pluginRoot, '../../..', 'plugins', 'package.json'), 'playwright-core'],
  ]
  for (const [pkg, mod] of trySpecs) {
    if (!existsSync(pkg)) continue
    try {
      const req = createRequire(pkg)
      return req(mod)
    } catch {
      // try next
    }
  }
  return null
}

function findSystemFontFile() {
  const candidates = [
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/System/Library/Fonts/Supplemental/Helvetica.ttf',
    '/System/Library/Fonts/Helvetica.ttc',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
  ]
  return candidates.find(p => existsSync(p))
}

function makeMinimalZip(entries) {
  const localParts = []
  const cdParts = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const dataBuf = Buffer.from(entry.content, 'utf8')
    const lfh = Buffer.alloc(30 + nameBuf.length)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt32LE(dataBuf.length, 18)
    lfh.writeUInt32LE(dataBuf.length, 22)
    lfh.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(lfh, 30)
    localParts.push(lfh, dataBuf)

    const cd = Buffer.alloc(46 + nameBuf.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt32LE(dataBuf.length, 20)
    cd.writeUInt32LE(dataBuf.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    nameBuf.copy(cd, 46)
    cdParts.push(cd)
    offset += lfh.length + dataBuf.length
  }
  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, cdBuf, eocd])
}

function makeMinimalRgbPsd(width, height) {
  const header = Buffer.alloc(26)
  header.write('8BPS', 0, 'ascii')
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(3, 12)
  header.writeUInt32BE(height, 14)
  header.writeUInt32BE(width, 18)
  header.writeUInt16BE(8, 22)
  header.writeUInt16BE(3, 24)
  const emptySections = Buffer.alloc(12)
  const compression = Buffer.alloc(2)
  const pixels = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    pixels[i] = 79
    pixels[width * height + i] = 70
    pixels[width * height * 2 + i] = 229
  }
  return Buffer.concat([header, emptySections, compression, pixels])
}

function makeWavBuffer(durationSec = 1, sampleRate = 8000) {
  const numSamples = durationSec * sampleRate
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < numSamples; i++) {
    buf.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / sampleRate) * 8000), 44 + i * 2)
  }
  return buf
}

test('real browser E2E: right-sidebar media, PSD, ZIP, SQLite, font, header edit overlay, light theme, and editor + 409 conflict', async (t) => {
  const pw = loadPlaywright()
  const execPath = await resolveChromiumExecutable()
  if (!pw || !execPath) {
    if (process.env.OMNIMUX_REQUIRE_BROWSER_E2E === '1') {
      assert.fail(`playwright or Chromium binary missing (pw=${Boolean(pw)}, execPath=${Boolean(execPath)})`)
    }
    t.skip('[environment-unavailable] playwright or Chromium binary missing')
    return
  }

  const screenshotDir = process.env.OMXSV_E2E_SCREENSHOT_DIR
  if (screenshotDir) mkdirSync(screenshotDir, { recursive: true })

  const root = mkdtempSync(join(tmpdir(), 'omxsv-e2e-'))
  const ws = join(root, 'ws')
  const home = join(root, 'dsh')
  mkdirSync(ws, { recursive: true })
  mkdirSync(home, { recursive: true })

  // Fixtures
  const wavPath = join(ws, 'sample.wav')
  writeFileSync(wavPath, makeWavBuffer(1))

  const mp4Path = join(ws, 'clip.mp4')
  let hasMp4 = false
  try {
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4Path,
    ], { stdio: 'ignore', timeout: 15_000 })
    hasMp4 = existsSync(mp4Path)
  } catch {
    hasMp4 = false
  }
  const badMp4Path = join(ws, 'bad-codec.mp4')
  writeFileSync(badMp4Path, Buffer.from('not-a-valid-mp4-stream'))

  const psdPath = join(ws, 'design.psd')
  writeFileSync(psdPath, makeMinimalRgbPsd(48, 32))

  const zipPath = join(ws, 'bundle.zip')
  writeFileSync(zipPath, makeMinimalZip([
    { name: 'docs/report.md', content: 'hello world' },
    { name: '../escape.sh', content: 'echo unsafe' },
  ]))

  const sqlitePath = join(ws, 'catalog.sqlite')
  const db = new DatabaseSync(sqlitePath)
  db.exec('CREATE TABLE assets (id INTEGER PRIMARY KEY, title TEXT, payload BLOB);')
  const ins = db.prepare('INSERT INTO assets (title, payload) VALUES (?, ?)')
  ins.run('poster-alpha', new Uint8Array([9, 8, 7]))
  ins.run('video-beta', null)
  db.close()

  const mdPath = join(ws, 'notes.md')
  writeFileSync(mdPath, '# Hello\n\n- item one\n')

  const csvPath = join(ws, 'shots.csv')
  writeFileSync(csvPath, 'shot,sec\nintro,4.5\n')

  const txtPath = join(ws, 'readme.txt')
  writeFileSync(txtPath, 'initial plain text\n')

  const sysFont = findSystemFontFile()
  let fontPath
  if (sysFont && (sysFont.endsWith('.ttf') || sysFont.endsWith('.otf'))) {
    fontPath = join(ws, 'sample.ttf')
    copyFileSync(sysFont, fontPath)
  }

  // Bundle minimal harness mount script with real viewer sidebar components
  const harnessPath = join(root, 'harness.jsx')
  writeFileSync(harnessPath, `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { zh } from ${JSON.stringify(join(pluginRoot, 'src/client/locales.ts'))};
    import { SidebarMediaBody } from ${JSON.stringify(join(pluginRoot, 'src/sidebar/SidebarMediaView.tsx'))};
    import { SidebarArchiveBody, SidebarSqliteBody, SidebarFontBody } from ${JSON.stringify(join(pluginRoot, 'src/sidebar/SidebarInspectors.tsx'))};
    import { SidebarEditHeaderAction, SidebarTextEditorBody } from ${JSON.stringify(join(pluginRoot, 'src/sidebar/SidebarTextEditor.tsx'))};
    import { installSidebarViewerStyles } from ${JSON.stringify(join(pluginRoot, 'src/sidebar/styles.ts'))};
    const fakeCtx = { effect: (fn) => { const d = fn(); return d; } };
    installSidebarViewerStyles(fakeCtx);
    const t = (k) => zh[k] || k;
    window.__mountView = (kind, filePath) => {
      const addr = 'dsh-resource://file/session/sess-e2e/' + filePath.split('/').map(encodeURIComponent).join('/');
      const el = document.getElementById('app');
      if (!window.__root) window.__root = createRoot(el);
      if (kind === 'header-edit') {
        window.__root.render(
          React.createElement('div', { style: { padding: '12px' } },
            React.createElement(SidebarEditHeaderAction, { absolutePath: filePath, sessionId: 'sess-e2e', t })
          )
        );
        return;
      }
      const props = { resourceAddress: addr, content: { kind: 'renderer', revision: 1 }, t };
      const map = {
        media: SidebarMediaBody,
        archive: SidebarArchiveBody,
        sqlite: SidebarSqliteBody,
        font: SidebarFontBody,
        editor: SidebarTextEditorBody,
      };
      const Comp = map[kind];
      window.__root.render(React.createElement(Comp, props));
    };
  `)
  const bundled = await build({
    entryPoints: [harnessPath],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    absWorkingDir: pluginRoot,
    nodePaths: [join(pluginRoot, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const harnessJs = bundled.outputFiles[0].text

  const html = `<!doctype html>
  <html data-theme="dark">
  <head>
    <meta charset="utf-8" />
    <style>
      :root, [data-theme="dark"] {
        --dsw-alias-bg-base: #151517;
        --dsw-alias-bg-layer-1: #232324;
        --dsw-alias-bg-layer-2: #2c2c2e;
        --dsw-alias-bg-layer-3: #353638;
        --dsw-alias-label-primary: #f9fafb;
        --dsw-alias-label-secondary: #cfd3d6;
        --dsw-alias-label-tertiary: #adb2b8;
        --dsw-alias-border-l1: rgba(255,255,255,0.08);
        --dsw-alias-border-l2: rgba(255,255,255,0.16);
        --dsw-alias-brand-primary: #b0b2ff;
        --dsw-alias-state-business-primary: #b0b2ff;
        --dsw-alias-state-business-tertiary: rgba(176,178,255,0.17);
        --dsw-alias-state-success-primary: #6ee7b7;
        --dsw-alias-state-success-tertiary: rgba(110,231,183,0.14);
        --dsw-alias-state-warn-label: #fbbf24;
        --dsw-alias-state-warn-tertiary: rgba(251,191,36,0.14);
        --dsw-alias-state-error-primary: #f87171;
        --dsw-alias-interactive-bg-hover-danger: rgba(248,113,113,0.14);
        --dsw-alias-interactive-bg-hover: rgba(255,255,255,0.08);
        --dsw-alias-button-primary-fill: #6366f1;
        --dsw-alias-button-primary-hover: #4f46e5;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-bg-mask-1: rgba(0,0,0,0.56);
      }
      [data-theme="light"] {
        --dsw-alias-bg-base: #ffffff;
        --dsw-alias-bg-layer-1: #ffffff;
        --dsw-alias-bg-layer-2: #f5f7fa;
        --dsw-alias-bg-layer-3: #ebeef2;
        --dsw-alias-label-primary: #0f1115;
        --dsw-alias-label-secondary: #61666b;
        --dsw-alias-label-tertiary: #81858c;
        --dsw-alias-border-l1: rgba(0,0,0,0.08);
        --dsw-alias-border-l2: rgba(0,0,0,0.14);
        --dsw-alias-brand-primary: #4f46e5;
        --dsw-alias-state-business-primary: #4f46e5;
        --dsw-alias-state-business-tertiary: rgba(79,70,229,0.12);
        --dsw-alias-state-success-primary: #059669;
        --dsw-alias-state-success-tertiary: rgba(5,150,105,0.12);
        --dsw-alias-state-warn-label: #b45309;
        --dsw-alias-state-warn-tertiary: rgba(217,119,6,0.12);
        --dsw-alias-state-error-primary: #dc2626;
        --dsw-alias-interactive-bg-hover-danger: rgba(220,38,38,0.10);
        --dsw-alias-interactive-bg-hover: rgba(15,17,21,0.06);
        --dsw-alias-button-primary-fill: #4f46e5;
        --dsw-alias-button-primary-hover: #4338ca;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-bg-mask-1: rgba(0,0,0,0.24);
      }
      body { margin: 0; font-family: -apple-system, sans-serif; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }
      #app { width: 100%; height: 100vh; }
    </style>
  </head>
  <body><div id="app"></div><script>${harnessJs}</script></body>
  </html>`

  const secret = randomBytes(32)
  const asset = assetHandler(() => secret, {
    getConnection: () => ({ requestRejection: () => undefined }),
  })
  const sidebarRoutes = createSidebarRoutes({
    secret: () => secret,
    cacheDir: join(home, '.dsh-viewer-cache'),
    dshHomeDir: home,
    getConnection: () => ({ requestRejection: () => undefined }),
    getWorkspaceFiles: () => ({
      scopeOf: async (sid) => (sid === 'sess-e2e' ? { roots: [{ host: { kind: 'local' }, rootDir: ws }] } : undefined),
    }),
  })
  const routeMap = new Map(sidebarRoutes.map(r => [r.path, r.handler]))

  const server = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?', 1)[0]
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
      return
    }
    if (pathname === ASSET_ROUTE) {
      void asset(req, res)
      return
    }
    const handler = routeMap.get(pathname)
    if (handler) {
      void handler(req, res)
      return
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`

  let browser
  const pageErrors = []
  try {
    browser = await pw.chromium.launch({ headless: true, executablePath: execPath })
    const page = await browser.newPage({ viewport: { width: 900, height: 680 } })
    page.on('pageerror', err => pageErrors.push(err.message))
    await page.goto(baseUrl)

    // 1. Video streaming (assert HTTP 206 Range response) & codec error fallback
    if (hasMp4) {
      const rangeStatuses = []
      const onResp = (resp) => {
        if (resp.url().includes('/omnimux-viewer/asset') && resp.request().headers().range) {
          rangeStatuses.push(resp.status())
        }
      }
      page.on('response', onResp)
      await page.evaluate((p) => window.__mountView('media', p), mp4Path)
      await page.waitForSelector('video', { timeout: 10_000 })
      const videoDims = await page.evaluate(async () => {
        const v = document.querySelector('video')
        if (v.readyState < 1) {
          await new Promise(r => v.addEventListener('loadedmetadata', r, { once: true }))
        }
        return { w: v.videoWidth, h: v.videoHeight, d: v.duration }
      })
      page.off('response', onResp)
      assert.ok(videoDims.w > 0 && videoDims.h > 0, `expected video frame dims, got ${JSON.stringify(videoDims)}`)
      assert.ok(rangeStatuses.includes(206), `expected HTTP 206 Range response for video, got ${JSON.stringify(rangeStatuses)}`)
      if (screenshotDir) {
        await page.screenshot({ path: join(screenshotDir, 'e2e-real-dark-video.png') })
      }
    }
    await page.evaluate((p) => window.__mountView('media', p), badMp4Path)
    await page.waitForSelector('[data-omxsv-codec-error="true"]', { timeout: 10_000 })

    // 2. Audio WAV playback metadata
    await page.evaluate((p) => window.__mountView('media', p), wavPath)
    await page.waitForSelector('audio', { timeout: 10_000 })
    const audioDur = await page.evaluate(async () => {
      const a = document.querySelector('audio')
      if (a.readyState < 1) {
        await new Promise(r => a.addEventListener('loadedmetadata', r, { once: true }))
      }
      return a.duration
    })
    assert.ok(audioDur > 0.5, `expected audio duration > 0.5s, got ${audioDur}`)

    // 3. Extended image PSD -> PNG conversion
    await page.evaluate((p) => window.__mountView('media', p), psdPath)
    await page.waitForSelector('img.omxsv-img', { timeout: 10_000 })
    const imgSize = await page.evaluate(async () => {
      const img = document.querySelector('img.omxsv-img')
      if (!img.complete) await new Promise(r => img.addEventListener('load', r, { once: true }))
      return { w: img.naturalWidth, h: img.naturalHeight }
    })
    assert.deepEqual(imgSize, { w: 48, h: 32 })

    // 4. Font specimen preview (when a system TTF/OTF font is present)
    if (fontPath) {
      await page.evaluate((p) => window.__mountView('font', p), fontPath)
      await page.waitForSelector('[data-omxsv-kind="font"]', { timeout: 10_000 })
      await page.fill('input.omxsv-search', 'OmniMux Font Test 123')
      const specimenCheck = await page.evaluate(() => {
        const samples = Array.from(document.querySelectorAll('.omxsv-waterfallSample'))
        const glyphs = document.querySelectorAll('.omxsv-glyphCell').length
        return {
          count: samples.length,
          firstText: samples[0]?.textContent ?? '',
          fontFamily: samples[0]?.style.fontFamily ?? '',
          glyphs,
        }
      })
      assert.ok(specimenCheck.count >= 3, `expected waterfall samples, got ${JSON.stringify(specimenCheck)}`)
      assert.equal(specimenCheck.firstText, 'OmniMux Font Test 123')
      assert.ok(specimenCheck.fontFamily.includes('omxsv-font-'), `expected loaded FontFace family, got ${specimenCheck.fontFamily}`)
      assert.ok(specimenCheck.glyphs > 20, `expected glyph grid cells, got ${specimenCheck.glyphs}`)
    }

    // 5. Archive ZIP TOC + search + traversal badge
    await page.evaluate((p) => window.__mountView('archive', p), zipPath)
    await page.waitForSelector('[data-omxsv-unsafe="true"]', { timeout: 10_000 })
    await page.fill('input.omxsv-search', 'escape')
    const visibleRows = await page.locator('tbody tr').count()
    assert.equal(visibleRows, 1)

    // Light theme check on archive view
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    const archiveBox = await page.locator('.omxsv-root').boundingBox()
    assert.ok(archiveBox && archiveBox.width > 0 && archiveBox.height > 0)

    // 6. SQLite Data & Schema (380px narrow + light theme)
    await page.setViewportSize({ width: 380, height: 680 })
    await page.evaluate((p) => window.__mountView('sqlite', p), sqlitePath)
    await page.waitForSelector('text=poster-alpha', { timeout: 10_000 })
    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, 'e2e-real-light-narrow-sqlite.png') })
    }
    const sqliteBox = await page.locator('.omxsv-root').boundingBox()
    assert.ok(sqliteBox && sqliteBox.width > 0 && sqliteBox.height > 0)
    await page.click('button:has-text("结构")')
    await page.waitForSelector('text=payload', { timeout: 10_000 })

    // Switch back to dark theme for editor + conflict screenshot
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))

    // 7. Markdown editor save + external update -> 409 conflict banner -> reload latest
    await page.setViewportSize({ width: 900, height: 680 })
    await page.evaluate((p) => window.__mountView('editor', p), mdPath)
    await page.waitForSelector('[data-omxsv-editor-textarea="true"]', { timeout: 10_000 })
    await page.fill('[data-omxsv-editor-textarea="true"]', '# Updated\n\n- saved\n')
    await page.click('[data-omxsv-save="true"]')
    await page.waitForSelector('[data-omxsv-save-notice="ok"]', { timeout: 10_000 })
    assert.equal(readFileSync(mdPath, 'utf8'), '# Updated\n\n- saved\n')

    // Trigger 409 conflict
    writeFileSync(mdPath, '# External Change\n')
    await page.fill('[data-omxsv-editor-textarea="true"]', '# Conflicting Edit\n')
    await page.click('[data-omxsv-save="true"]')
    await page.waitForSelector('[data-omxsv-conflict="true"]', { timeout: 10_000 })
    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, 'e2e-real-dark-editor-conflict.png') })
    }
    await page.click('button:has-text("加载最新")')
    const reloaded = await page.inputValue('[data-omxsv-editor-textarea="true"]')
    assert.equal(reloaded, '# External Change\n')

    // 8. CSV interactive grid edit -> save to disk
    await page.evaluate((p) => window.__mountView('editor', p), csvPath)
    await page.waitForSelector('[data-omxsv-csv-grid="true"]', { timeout: 10_000 })
    await page.fill('input[aria-label="r2c2"]', '9.0')
    await page.click('[data-omxsv-save="true"]')
    await page.waitForSelector('[data-omxsv-save-notice="ok"]', { timeout: 10_000 })
    assert.equal(readFileSync(csvPath, 'utf8'), 'shot,sec\nintro,9.0\n')

    // 9. Header "编辑" button overlay for .txt file + save + Escape close
    await page.evaluate((p) => window.__mountView('header-edit', p), txtPath)
    await page.waitForSelector('[data-omxsv-open-editor="true"]', { timeout: 10_000 })
    await page.click('[data-omxsv-open-editor="true"]')
    await page.waitForSelector('[role="dialog"]', { timeout: 10_000 })
    await page.waitForSelector('[data-omxsv-editor-textarea="true"]', { timeout: 10_000 })
    assert.equal(await page.inputValue('[data-omxsv-editor-textarea="true"]'), 'initial plain text\n')
    await page.fill('[data-omxsv-editor-textarea="true"]', 'updated via header edit\n')
    await page.click('[data-omxsv-save="true"]')
    await page.waitForSelector('[data-omxsv-save-notice="ok"]', { timeout: 10_000 })
    assert.equal(readFileSync(txtPath, 'utf8'), 'updated via header edit\n')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="dialog"]', { state: 'detached', timeout: 5_000 })

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`)
  } finally {
    await browser?.close()
    await new Promise(resolve => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
})
