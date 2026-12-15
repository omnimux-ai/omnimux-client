/**
 * End-to-end verification in real Chrome for X list-page video downloads.
 *
 * Loads the built unpacked extension (`extension/dist`), navigates to
 * `https://x.com/author` fulfilled with modern X timeline markup (no
 * `data-testid="tweet"` + embedded quote card with custom `/media/` poster),
 * moves the real mouse onto each `<video>`, expands the real Shadow DOM hover
 * capsule, clicks the download icon, and asserts the real MV3 worker resolves
 * progressive MP4s and starts real `chrome.downloads` entries instead of
 * failing with "该视频仅在页面内可播，无法直接下载".
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const PLUGIN_ROOT = resolve(import.meta.dirname, '../..')
const DIST = join(PLUGIN_ROOT, 'extension/dist')

const NORMAL_TWEET_ID = '2132701294515425760'
const NORMAL_MEDIA_ID = '2132700063009054720'
const QUOTED_TWEET_ID = '2132534213522149429'
const QUOTED_MEDIA_ID = '2132529510406909953'

const NORMAL_MP4_PATH = `/amplify_video/${NORMAL_MEDIA_ID}/vid/avc1/1080x1440/C9BW_L_qc0m-pf85.mp4`
const QUOTED_MP4_PATH = `/amplify_video/${QUOTED_MEDIA_ID}/vid/avc1/1920x1080/I4th_NbDC8D9ehaF.mp4`

const X_LIST_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Timeline / X</title>
  <style>
    body { margin: 0; background: #000; color: #e7e9ea; font-family: -apple-system, sans-serif; padding: 24px 120px; }
    article { border: 1px solid #2f3336; border-radius: 16px; padding: 16px; margin-bottom: 24px; max-width: 600px; }
    a { color: #71767b; text-decoration: none; font-size: 14px; }
    video { display: block; width: 518px; height: 292px; background: #16202a; border-radius: 12px; margin-top: 10px; }
    [data-slot="embedded-tweet-frame"] { border: 1px solid #2f3336; border-radius: 12px; padding: 12px; margin-top: 10px; }
    [data-slot="embedded-tweet-frame"] article { border: none; padding: 0; margin: 0; }
  </style>
</head>
<body>
  <main>
    <div role="article" tabindex="0">
      <article class="flex flex-col gap-1" role="none">
        <div><strong>Author</strong> @author <a href="/author/status/${NORMAL_TWEET_ID}">4h</a></div>
        <p>Timeline video card without data-testid=tweet</p>
        <div role="group" aria-label="视频">
          <video id="v-normal" muted playsinline
            poster="https://pbs.twimg.com/amplify_video_thumb/${NORMAL_MEDIA_ID}/img/7kfQkH77WrMKC9Wy?format=jpg&amp;name=medium"
            src="blob:https://x.com/3d0390c0-d8ec-4539-b95b-451090d40670"></video>
        </div>
      </article>
    </div>

    <div role="article" tabindex="0">
      <article class="flex flex-col gap-1" role="none">
        <div><strong>Author</strong> @author <a href="/author/status/2132760816336379999">20m</a></div>
        <p>Quoted video card with custom /media/ poster and nested play-catcher overlay</p>
        <div data-slot="embedded-tweet-frame" role="link" tabindex="0" data-href="/quoted/status/${QUOTED_TWEET_ID}">
          <a href="/quoted/status/${QUOTED_TWEET_ID}"></a>
          <article>
            <div><strong>Quoted</strong> @quoted</div>
            <div role="group" aria-label="视频">
              <div style="position:relative;width:518px;height:292px;margin-top:10px;">
                <video id="v-quoted" muted playsinline style="margin-top:0;width:100%;height:100%;"
                  poster="https://pbs.twimg.com/media/HZhJMW5W0AAMiv2?format=jpg&amp;name=medium"
                  src="blob:https://x.com/53a93be4-ca60-4dce-8c8e-619a12995aa7"></video>
                <div data-slot="xds-context-menu-trigger" style="position:absolute;inset:0;width:100%;height:100%;">
                  <button type="button" aria-label="播放" style="position:absolute;inset:0;width:100%;height:100%;background:transparent;border:0;padding:0;cursor:pointer;"></button>
                  <div style="position:absolute;inset:0;pointer-events:none;">
                    <img alt="视频缩略图" src="https://pbs.twimg.com/media/HZhJMW5W0AAMiv2?format=jpg&amp;name=medium" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;" />
                  </div>
                </div>
              </div>
            </div>
          </article>
        </div>
      </article>
    </div>
  </main>
</body>
</html>`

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

async function removeDirWithRetry(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 4) throw error
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 120 * (attempt + 1)))
    }
  }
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

describe.skipIf(!runnable)('[environment-unavailable] X list-page video download in real Chrome', () => {
  it('downloads both timeline and quoted videos via the real extension capsule and worker', { timeout: 120_000 }, async () => {
    const { chromium } = await import('playwright-core')
    const profile = mkdtempSync(join(tmpdir(), 'omnimux-x-video-e2e-'))
    const downloadDir = join(profile, 'downloads')
    mkdirSync(downloadDir, { recursive: true })

    // Local loopback server so real chrome.downloads fetches stay 100% offline-deterministic.
    const mediaServer = createServer((req, res) => {
      if (req.url === NORMAL_MP4_PATH || req.url === QUOTED_MP4_PATH) {
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '64' })
        res.end(Buffer.alloc(64, 0x00))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolveListen) => mediaServer.listen(0, '127.0.0.1', () => resolveListen()))
    const mediaOrigin = `http://127.0.0.1:${(mediaServer.address() as AddressInfo).port}`
    const NORMAL_MP4 = `${mediaOrigin}${NORMAL_MP4_PATH}`
    const QUOTED_MP4 = `${mediaOrigin}${QUOTED_MP4_PATH}`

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
      const extensionId = new URL(worker.url()).host

      // Intercept syndication & mp4 requests deterministically while keeping real worker code paths.
      await context.route('https://cdn.syndication.twimg.com/tweet-result*', async (route) => {
        const url = new URL(route.request().url())
        const id = url.searchParams.get('id')
        if (id === NORMAL_TWEET_ID) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              mediaDetails: [{
                type: 'video',
                media_url_https: `https://pbs.twimg.com/amplify_video_thumb/${NORMAL_MEDIA_ID}/img/7kfQkH77WrMKC9Wy.jpg`,
                video_info: {
                  variants: [
                    { content_type: 'application/x-mpegURL', url: `https://video.twimg.com/amplify_video/${NORMAL_MEDIA_ID}/pl/m.m3u8` },
                    { bitrate: 10_368_000, content_type: 'video/mp4', url: NORMAL_MP4 },
                  ],
                },
              }],
            }),
          })
          return
        }
        if (id === QUOTED_TWEET_ID) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              mediaDetails: [{
                type: 'video',
                media_url_https: 'https://pbs.twimg.com/media/HZhJMW5W0AAMiv2.jpg',
                video_info: {
                  variants: [
                    { bitrate: 10_368_000, content_type: 'video/mp4', url: QUOTED_MP4 },
                  ],
                },
              }],
            }),
          })
          return
        }
        await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
      })

      await context.route('https://pbs.twimg.com/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.alloc(64) })
      })

      const page = context.pages()[0] ?? await context.newPage()
      const cdp = await context.newCDPSession(page)
      await cdp.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: downloadDir,
      })

      // Ensure mediaHover feature flag is enabled in the extension storage.
      const extPage = await context.newPage()
      await extPage.goto(`chrome-extension://${extensionId}/panel/index.html`)
      await extPage.evaluate(async () => {
        await chrome.storage.local.set({ dsh_media_hover_enabled: true })
      })

      await page.route('https://x.com/author', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: X_LIST_HTML,
        })
      })

      await page.goto('https://x.com/author', { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('#omnimux-media-hover-root', { state: 'attached', timeout: 15_000 })

      async function triggerDownload(videoId: string): Promise<string> {
        const box = await page.locator(`#${videoId}`).boundingBox()
        if (box === null) throw new Error(`Missing video box for ${videoId}`)
        await page.mouse.move(box.x + 120, box.y + 120)
        await page.waitForTimeout(250)

        const capBox = await page.evaluate(() => {
          const host = document.getElementById('omnimux-media-hover-root')
          const cap = host?.shadowRoot?.querySelector('.omnimux-capsule-bar')
          if (!cap) return null
          const r = cap.getBoundingClientRect()
          return { x: r.left, y: r.top, width: r.width, height: r.height, right: r.right }
        })
        expect(capBox, `capsule visible for ${videoId}`).not.toBeNull()
        expect(capBox!.width).toBeGreaterThan(0)
        // Video hover capsules must anchor at top-right (never bottom-left image corner).
        expect(capBox!.y, `video capsule top-right anchor for ${videoId}`).toBeLessThan(box.y + 60)
        expect(capBox!.right, `video capsule right anchor for ${videoId}`).toBeGreaterThan(box.x + box.width - 120)

        await page.mouse.move(capBox!.right - 12, capBox!.y + 12)
        await page.waitForTimeout(350)

        const btnBox = await page.evaluate(() => {
          const host = document.getElementById('omnimux-media-hover-root')
          const btn = host?.shadowRoot?.querySelector('button[data-action="download"]')
          if (!btn) return null
          const r = btn.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width }
        })
        expect(btnBox, `download button visible for ${videoId}`).not.toBeNull()
        expect(btnBox!.width).toBeGreaterThan(0)

        await page.mouse.move(btnBox!.x, btnBox!.y)
        await page.waitForTimeout(80)
        await page.mouse.click(btnBox!.x, btnBox!.y)

        let tooltip = ''
        for (let i = 0; i < 60; i += 1) {
          tooltip = await page.evaluate(() => {
            const host = document.getElementById('omnimux-media-hover-root')
            const tip = host?.shadowRoot?.querySelector('.white-tooltip')
            if (!tip || !tip.classList.contains('is-visible')) return ''
            return (tip.textContent ?? '').trim()
          })
          if (/已开始下载|Download started|无法直接下载|cannot be downloaded|失败|failed/i.test(tooltip)) break
          await page.waitForTimeout(150)
        }

        if (process.env.OMNIMUX_E2E_SHOT_DIR) {
          await page.screenshot({ path: join(process.env.OMNIMUX_E2E_SHOT_DIR, `${videoId}.png`) })
        }

        await page.mouse.move(5, 5)
        await page.waitForTimeout(350)
        return tooltip
      }

      const normalTooltip = await triggerDownload('v-normal')
      const quotedTooltip = await triggerDownload('v-quoted')

      expect(normalTooltip).toMatch(/已开始下载|Download started/i)
      expect(quotedTooltip).toMatch(/已开始下载|Download started/i)

      const downloads = await extPage.evaluate(async () => {
        // Wait briefly for Chrome to resolve determining filenames before cancelling.
        for (let i = 0; i < 20; i += 1) {
          const items = await chrome.downloads.search({ orderBy: ['-startTime'] })
          if (items.length >= 2 && items.every((item) => item.filename !== '')) break
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
        }
        const items = await chrome.downloads.search({ orderBy: ['-startTime'] })
        for (const item of items) {
          if (item.state === 'in_progress') {
            try { await chrome.downloads.cancel(item.id) } catch {}
          }
        }
        return items.map((item) => ({ url: item.url, finalUrl: item.finalUrl, filename: item.filename, state: item.state }))
      })

      expect(downloads, JSON.stringify(downloads)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            url: NORMAL_MP4,
            filename: expect.stringMatching(/\.mp4$/),
          }),
          expect.objectContaining({
            url: QUOTED_MP4,
            filename: expect.stringMatching(/\.mp4$/),
          }),
        ]),
      )
    } finally {
      await context.close().catch(() => {})
      await new Promise<void>((resolveClose) => mediaServer.close(() => resolveClose()))
      await removeDirWithRetry(profile)
    }
  })
})
