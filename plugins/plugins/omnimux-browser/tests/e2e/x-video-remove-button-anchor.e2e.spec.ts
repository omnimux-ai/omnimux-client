/**
 * End-to-end verification in real Chromium for X video hover capsule avoidance
 * around top-right Remove (`×`) buttons and adjacent corner button clusters.
 *
 * Loads the built unpacked extension (`extension/dist`), opens the target X
 * status URL fulfilled with inline reply composer markup, hovers videos, and
 * verifies exact geometry, halo clearance, clickability, and control baseline.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { describe, expect, it } from 'vitest'

const PLUGIN_ROOT = resolve(import.meta.dirname, '../..')
const DIST = join(PLUGIN_ROOT, 'extension/dist')
const TARGET_URL = 'https://x.com/jev_chat/status/2138055638148395304'
const HALO_WIDTH_PX = 2.5

const STATUS_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>回复 / X</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #000; color: #e7e9ea; font-family: -apple-system, sans-serif; padding: 24px; }
    main { max-width: 600px; margin: 0 auto; }
    .reply-card { border: 1px solid #2f3336; border-radius: 16px; padding: 16px; margin-bottom: 24px; }
    .media-frame { position: relative; width: 100%; aspect-ratio: 16 / 9; border-radius: 16px; overflow: hidden; background: #16181c; }
    video { display: block; width: 100%; height: 100%; object-fit: cover; background: #3d5245; }
    .btn-edit {
      position: absolute; top: 12px; left: 12px; height: 32px; padding: 0 16px;
      border-radius: 999px; border: 0; background: rgba(15, 20, 25, 0.78); color: #fff; font-weight: 700; z-index: 4;
    }
    .btn-corner {
      position: absolute; top: 12px; right: 12px; width: 32px; height: 32px;
      border-radius: 50%; border: 0; background: rgba(15, 20, 25, 0.78); color: #fff;
      display: flex; align-items: center; justify-content: center; padding: 0; z-index: 4; cursor: pointer;
    }
    .btn-corner.alt { right: 52px; font-size: 11px; font-weight: 700; }
    .btn-corner svg { width: 18px; height: 18px; display: block; fill: currentColor; }
    .decoy-scrim { position: absolute; top: 0; left: 0; right: 0; height: 64px; pointer-events: none; z-index: 5; }
  </style>
</head>
<body>
  <main>
    <article data-testid="tweet" class="reply-card" id="composer-card">
      <div data-testid="attachments">
        <div class="media-frame">
          <div data-testid="videoComponent" style="width:100%;height:100%;position:relative;">
            <video id="v-composer" controls muted playsinline
              poster="https://pbs.twimg.com/amplify_video_thumb/2138055638148395304/img/poster.jpg"
              src="blob:https://x.com/composer-preview-1"></video>
          </div>
          <button type="button" class="btn-edit" id="edit-btn" aria-label="编辑媒体">编辑</button>
          <button type="button" class="btn-corner" id="remove-btn" aria-label="移除">
            <div dir="ltr">
              <svg viewBox="0 0 24 24" aria-hidden="true"><g><path d="M10.59 12L4.54 5.96l1.42-1.42L12 10.59l6.04-6.05 1.42 1.42L13.41 12l6.05 6.04-1.42 1.42L12 13.41l-6.04 6.05-1.42-1.42L10.59 12z"/></g></svg>
            </div>
          </button>
          <div class="decoy-scrim"></div>
        </div>
      </div>
    </article>

    <article data-testid="tweet" class="reply-card" id="cluster-card">
      <div data-testid="attachments">
        <div class="media-frame">
          <div data-testid="videoComponent" style="width:100%;height:100%;position:relative;">
            <video id="v-cluster" controls muted playsinline
              poster="https://pbs.twimg.com/amplify_video_thumb/2138055638148395305/img/poster.jpg"
              src="blob:https://x.com/composer-preview-2"></video>
          </div>
          <button type="button" class="btn-corner alt" id="alt-btn" aria-label="ALT">ALT</button>
          <button type="button" class="btn-corner" id="cluster-remove-btn" aria-label="移除">
            <div dir="ltr">
              <svg viewBox="0 0 24 24" aria-hidden="true"><g><path d="M10.59 12L4.54 5.96l1.42-1.42L12 10.59l6.04-6.05 1.42 1.42L13.41 12l6.05 6.04-1.42 1.42L12 13.41l-6.04 6.05-1.42-1.42L10.59 12z"/></g></svg>
            </div>
          </button>
        </div>
      </div>
    </article>

    <article data-testid="tweet" class="reply-card" id="timeline-card">
      <div class="media-frame">
        <div data-testid="videoPlayer" style="width:100%;height:100%;position:relative;">
          <video id="v-timeline" controls muted playsinline
            poster="https://pbs.twimg.com/amplify_video_thumb/2138055638148395306/img/poster.jpg"
            src="blob:https://x.com/timeline-video-1"></video>
        </div>
      </div>
    </article>
  </main>
  <script>
    window.__removeClicks = 0;
    document.getElementById('remove-btn').addEventListener('click', () => { window.__removeClicks += 1; });
  </script>
</body>
</html>`

const POSTER_SVG = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#455f4f"/></svg>',
)

function chromiumExecutable(): string | undefined {
  const cacheRoot = join(homedir(), 'Library', 'Caches', 'ms-playwright')
  if (!existsSync(cacheRoot)) return undefined
  for (const dir of readdirSync(cacheRoot).filter((entry) => entry.startsWith('chromium-')).sort().reverse()) {
    const candidate = join(
      cacheRoot,
      dir,
      'chrome-mac-arm64',
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    )
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const hasPlaywright = (() => {
  try {
    createRequire(import.meta.url).resolve('playwright-core')
    return true
  } catch {
    return false
  }
})()
const executable = chromiumExecutable()
const runnable = hasPlaywright && executable !== undefined && existsSync(join(DIST, 'manifest.json'))

describe.skipIf(!runnable)('[environment-unavailable] X video hover capsule avoids top-right remove button', () => {
  it('clears the remove button, two-button cluster, and preserves timeline 14px inset', { timeout: 90_000 }, async () => {
    const profile = mkdtempSync(join(tmpdir(), 'omnimux-x-remove-e2e-'))
    const context = await chromium.launchPersistentContext(profile, {
      executablePath: executable,
      headless: true,
      viewport: { width: 1280, height: 900 },
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        '--no-first-run',
      ],
    })

    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20_000 })
      expect(worker.url().startsWith('chrome-extension://')).toBe(true)

      await context.route('https://pbs.twimg.com/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: POSTER_SVG })
      })
      await context.route(TARGET_URL, async (route) => {
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: STATUS_HTML })
      })

      const page = await context.newPage()
      await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('#omnimux-media-hover-root', { state: 'attached', timeout: 10_000 })

      const readCapsule = async () => page.evaluate(() => {
        const bar = document.getElementById('omnimux-media-hover-root')?.shadowRoot?.querySelector('.omnimux-capsule-bar')
        if (!bar || !bar.classList.contains('is-visible')) return null
        const b = bar.getBoundingClientRect()
        return {
          left: Math.round(b.left),
          top: Math.round(b.top),
          right: Math.round(b.right),
          width: Math.round(b.width),
          expanded: bar.classList.contains('is-expanded'),
        }
      })

      const waitForVisible = async () => {
        await page.waitForFunction(() => {
          const bar = document.getElementById('omnimux-media-hover-root')?.shadowRoot?.querySelector('.omnimux-capsule-bar')
          return Boolean(bar && bar.classList.contains('is-visible'))
        }, { timeout: 10_000 })
        await page.waitForTimeout(250)
      }

      // 1. Composer reply video: collapsed capsule clears Remove button + 2.5px halo.
      const compBox = await page.locator('#v-composer').boundingBox()
      const removeBox = await page.locator('#remove-btn').boundingBox()
      const editBox = await page.locator('#edit-btn').boundingBox()
      expect(compBox !== null && removeBox !== null && editBox !== null).toBe(true)

      await page.mouse.move(compBox!.x + compBox!.width / 2, compBox!.y + compBox!.height / 2)
      await waitForVisible()
      const collapsed = await readCapsule()
      expect(collapsed).not.toBeNull()
      expect(collapsed!.right + HALO_WIDTH_PX).toBeLessThan(removeBox!.x)
      expect(collapsed!.width).toBe(24)

      // 2. Expanded capsule grows leftwards, clearing both Remove and Edit controls.
      await page.mouse.move(collapsed!.left + collapsed!.width / 2, collapsed!.top + 12)
      await page.waitForTimeout(380)
      const expanded = await readCapsule()
      expect(expanded?.expanded).toBe(true)
      expect(expanded!.right + HALO_WIDTH_PX).toBeLessThan(removeBox!.x)
      expect(expanded!.left).toBeGreaterThan(editBox!.x + editBox!.width)

      // 3. Clicking the nested Remove SVG invokes Remove cleanly without occlusion.
      await page.locator('#remove-btn svg').click()
      const removeClicks = await page.evaluate(() => (window as unknown as { __removeClicks: number }).__removeClicks)
      expect(removeClicks).toBe(1)

      // 4. Two-button corner cluster clears both ALT and Remove buttons.
      await page.locator('#cluster-card').scrollIntoViewIfNeeded()
      const clusterBox = await page.locator('#v-cluster').boundingBox()
      const altBox = await page.locator('#alt-btn').boundingBox()
      await page.mouse.move(clusterBox!.x + clusterBox!.width / 2, clusterBox!.y + clusterBox!.height / 2)
      await waitForVisible()
      const clusterCap = await readCapsule()
      expect(clusterCap).not.toBeNull()
      expect(clusterCap!.right + HALO_WIDTH_PX).toBeLessThan(altBox!.x)

      // 5. Normal timeline video without top-right controls keeps default 14px inset.
      await page.locator('#timeline-card').scrollIntoViewIfNeeded()
      const tlBox = await page.locator('#v-timeline').boundingBox()
      await page.mouse.move(tlBox!.x + tlBox!.width / 2, tlBox!.y + tlBox!.height / 2)
      await waitForVisible()
      const tlCap = await readCapsule()
      expect(tlCap).not.toBeNull()
      expect(Math.round(tlBox!.x + tlBox!.width - tlCap!.right)).toBe(14)
    } finally {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    }
  })
})
