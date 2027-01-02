/**
 * End-to-end verification in real Chrome for X/Twitter share menu "加入灵感库".
 *
 * Loads the built unpacked extension (`extension/dist`), runs a real local
 * loopback inspiration server, serves authentic modern XDS markup (photo tweet,
 * video tweet, text tweet, Share Menu popup, unrelated More menu), and verifies
 * every click path through the real MV3 service worker and content script.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const PLUGIN_ROOT = resolve(import.meta.dirname, '../..')
const REPO_ROOT = resolve(PLUGIN_ROOT, '../../..')
const DIST = join(PLUGIN_ROOT, 'extension/dist')
const EVIDENCE_DIR = join(REPO_ROOT, '.workbuddy/evidence/twitter-share-inspiration')

const PHOTO_TWEET_ID = '2137494587354874351'
const VIDEO_TWEET_ID = '2137707726507831466'
const VIDEO_MEDIA_ID = '2137707682647986176'
const TEXT_TWEET_ID = '2137888888888888888'
const BRIDGE_TOKEN = 'e2e-bridge-token-0123456789abcdef'
const VIDEO_MP4_URL = `https://video.twimg.com/amplify_video/${VIDEO_MEDIA_ID}/vid/avc1/1280x720/sample.mp4`
const VIDEO_POSTER_URL = `https://pbs.twimg.com/amplify_video_thumb/${VIDEO_MEDIA_ID}/img/h4Mlq24f9xW6nL4l?format=webp&name=medium`
const PHOTO_1 = 'https://pbs.twimg.com/media/HannuPbWYAAfuch?format=jpg&name=large'
const PHOTO_2 = 'https://pbs.twimg.com/media/HannuP1WoAAqgLF?format=jpg&name=large'

const X_HOME_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>主页 / X</title>
  <style>
    :root { --x-hover-subtle: #ffffff14; }
    body { margin: 0; background: #000; color: #e7e9ea; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 24px 60px; }
    article { border: 1px solid #2f3336; border-radius: 16px; padding: 16px; margin-bottom: 20px; max-width: 560px; position: relative; }
    a { color: #71767b; text-decoration: none; font-size: 14px; }
    .row-actions { display: flex; gap: 16px; align-items: center; margin-top: 12px; }
    button { background: transparent; color: #71767b; border: 1px solid #2f3336; border-radius: 999px; padding: 6px 12px; cursor: pointer; font: inherit; }
    .menu-portal { position: fixed; right: 80px; top: 180px; width: 240px; background: #16181c; border: 1px solid rgba(255,255,255,0.16); border-radius: 12px; padding: 4px; z-index: 50; }
    [role="menuitem"] { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 6px; color: #fff; font-size: 15px; font-weight: 500; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <article role="none" id="card-photo">
      <div id="_r_1_-author">
        <a href="/Timojoy713"><div>炼金金</div></a>
        <span aria-label="认证账号"><svg><use href="#icon-verified-premium-color"></use></svg></span>
        <a href="/Timojoy713"><span>@Timojoy713</span></a>
      </div>
      <div class="x-avatar"><img alt="@Timojoy713" src="https://pbs.twimg.com/profile_images/2124/avatar_normal.jpg" style="width:40px;height:40px;border-radius:50%;" /></div>
      <a id="_r_1_-time" href="/Timojoy713/status/${PHOTO_TWEET_ID}">21小时</a>
      <span id="_r_1_-text">我拆了 250 个 X 爆款开头。</span>
      <div>
        <img src="${PHOTO_1}" alt="图像" style="width:120px;height:80px;background:#222;" />
        <img src="${PHOTO_2}" alt="图像" style="width:120px;height:80px;background:#222;" />
      </div>
      <div class="row-actions">
        <button data-engagement-action="reply" type="button">15</button>
        <button data-engagement-action="retweet" type="button">5</button>
        <button data-engagement-action="like" type="button">50</button>
        <a href="/Timojoy713/status/${PHOTO_TWEET_ID}/analytics">1万浏览</a>
        <button id="more-btn-photo" type="button" aria-haspopup="menu" aria-label="更多">更多</button>
        <button id="share-btn-photo" data-engagement-action="share" data-slot="xds-menu-trigger" type="button" aria-haspopup="menu" aria-label="分享">分享</button>
      </div>
    </article>

    <article role="none" id="card-video">
      <div id="_r_2_-author"><a href="/Pluvio9yte"><div>雪踏乌云</div></a></div>
      <a id="_r_2_-time" href="/Pluvio9yte/status/${VIDEO_TWEET_ID}">1小时</a>
      <span id="_r_2_-text">视频帖子示例正文</span>
      <video poster="${VIDEO_POSTER_URL}" src="blob:https://x.com/video-blob" style="width:240px;height:135px;background:#16202a;"></video>
      <div class="row-actions">
        <button data-engagement-action="like" type="button">115</button>
        <button id="share-btn-video" data-engagement-action="share" data-slot="xds-menu-trigger" type="button" aria-haspopup="menu" aria-label="分享">分享</button>
      </div>
    </article>

    <article role="none" id="card-text">
      <div id="_r_3_-author"><a href="/writer"><div>Writer</div></a></div>
      <a id="_r_3_-time" href="/writer/status/${TEXT_TWEET_ID}">10m</a>
      <span id="_r_3_-text">纯文字观点记录测试内容</span>
      <div class="row-actions">
        <button data-engagement-action="like" type="button">9</button>
        <button id="share-btn-text" data-engagement-action="share" data-slot="xds-menu-trigger" type="button" aria-haspopup="menu" aria-label="分享">分享</button>
      </div>
    </article>
  </main>

  <script>
    let openMenu = null;
    function closeMenu() {
      if (openMenu) { openMenu.remove(); openMenu = null; }
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMenu();
    });
    function openShareMenu(triggerId, includePublishVideo) {
      closeMenu();
      const wrap = document.createElement('div');
      wrap.className = 'menu-portal';
      wrap.innerHTML = \`
        <div role="menu" id="share-menu-open" aria-labelledby="\${triggerId}" data-slot="xds-menu-content" data-share-menu="">
          <div class="min-h-0 overflow-y-auto p-1">
            <div><div role="menuitem" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-chat" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="9"/></svg></span><div class="relative min-w-0 flex-1">通过聊天发送</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-link" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="9" width="16" height="6" rx="3"/></svg></span><div class="relative min-w-0 flex-1">复制链接</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><span class="relative shrink-0"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4l6 6h-4v8h-4v-8H6z"/></svg></span><div class="relative min-w-0 flex-1">帖子分享途径…</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-bookmarks-plus" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M6 3h12v18l-6-4-6 4z"/></svg></span><div class="relative min-w-0 flex-1">添加到书签文件夹</div></div></div>
            \${includePublishVideo ? '<div><div role="menuitem" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-edit-plus" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M4 17l10-10 3 3-10 10H4z"/></svg></span><div class="relative min-w-0 flex-1">发布视频</div></div></div>' : ''}
          </div>
        </div>\`;
      document.body.appendChild(wrap);
      openMenu = wrap;
    }
    document.getElementById('more-btn-photo').addEventListener('click', () => {
      closeMenu();
      const wrap = document.createElement('div');
      wrap.className = 'menu-portal';
      wrap.innerHTML = '<div role="menu" id="more-menu-open"><div class="min-h-0 overflow-y-auto p-1"><div><div role="menuitem">不感兴趣</div></div><div><div role="menuitem">屏蔽 @Timojoy713</div></div></div></div>';
      document.body.appendChild(wrap);
      openMenu = wrap;
    });
    document.getElementById('share-btn-photo').addEventListener('click', () => openShareMenu('share-btn-photo', true));
    document.getElementById('share-btn-video').addEventListener('click', () => openShareMenu('share-btn-video', true));
    document.getElementById('share-btn-text').addEventListener('click', () => openShareMenu('share-btn-text', false));
  </script>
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

type RecordedRequest = {
  path: string
  token: string | undefined
  cookie: string | undefined
  body: Record<string, unknown>
}

async function createMockHostServer(): Promise<{
  hostServer: ReturnType<typeof createServer>
  hostPort: number
  recorded: RecordedRequest[]
}> {
  const recorded: RecordedRequest[] = []
  const seenUrls = new Set<string>()
  const seenAccounts = new Set<string>()
  const hostServer = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const jsonHeaders = { 'Content-Type': 'application/json', Connection: 'close' }
    if (req.method === 'GET' && url.pathname === '/ext/bridge-config') {
      const port = (hostServer.address() as AddressInfo).port
      res.writeHead(200, jsonHeaders)
      res.end(JSON.stringify({ wsUrl: `ws://127.0.0.1:${port}/ext/ws` }))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(404, jsonHeaders)
      res.end(JSON.stringify({ error: 'not found' }))
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
      recorded.push({
        path: url.pathname,
        token: typeof req.headers['x-omnimux-bridge-token'] === 'string' ? req.headers['x-omnimux-bridge-token'] : undefined,
        cookie: typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined,
        body,
      })
      const sourceUrl = String(body.source_url || body.url || '')
      if (url.pathname === '/omnimux/inspiration/local/rival-accounts') {
        const key = sourceUrl.toLowerCase()
        const existing = seenAccounts.has(key)
        seenAccounts.add(key)
        const handle = `@${sourceUrl.replace(/^https?:\/\/[^/]+\/@?/i, '').replace(/\/.*$/, '')}`
        res.writeHead(existing ? 200 : 201, jsonHeaders)
        res.end(JSON.stringify({
          data: { handle, platform: 'x' },
          ...(existing ? { existing: true, is_duplicate: true } : { job: 'running' }),
        }))
        return
      }
      if (url.pathname === '/omnimux/inspiration/local/capture') {
        const existing = seenUrls.has(sourceUrl)
        seenUrls.add(sourceUrl)
        res.writeHead(existing ? 200 : 202, jsonHeaders)
        res.end(JSON.stringify({ existing, accepted: !existing }))
        return
      }
      if (url.pathname === '/omnimux/inspiration/local') {
        seenUrls.add(sourceUrl)
        res.writeHead(201, jsonHeaders)
        res.end(JSON.stringify({ data: { id: 'insp_text_1' } }))
        return
      }
      res.writeHead(404, jsonHeaders)
      res.end(JSON.stringify({ error: 'not found' }))
    })
  })
  hostServer.keepAliveTimeout = 0
  await new Promise<void>((resolveListen) => hostServer.listen(0, '127.0.0.1', () => resolveListen()))
  return { hostServer, hostPort: (hostServer.address() as AddressInfo).port, recorded }
}

async function installToastObserver(page: { addInitScript: (fn: () => void) => Promise<void> }): Promise<void> {
  await page.addInitScript(() => {
    const win = window as unknown as { __seenToasts?: string[] }
    win.__seenToasts = []
    const record = (): void => {
      const text = document.getElementById('omnimux-x-share-toast')?.textContent
      if (text && !win.__seenToasts!.includes(text)) {
        win.__seenToasts!.push(text)
      }
    }
    const start = (): void => {
      const observer = new MutationObserver(record)
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true })
      record()
    }
    if (document.documentElement) start()
    else document.addEventListener('DOMContentLoaded', start, { once: true })
  })
}

async function resetObservedToasts(page: { evaluate: (fn: () => void) => Promise<void> }): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as { __seenToasts?: string[] }
    win.__seenToasts = []
    document.getElementById('omnimux-x-share-toast')?.remove()
  })
}

async function waitForToast(
  page: {
    waitForFunction: <T>(
      fn: (arg: T) => boolean,
      arg: T,
      options: { timeout: number },
    ) => Promise<unknown>
  },
  expectedText: string,
  menuIdToClose?: string,
  timeout = 45_000,
): Promise<void> {
  await page.waitForFunction(
    ({ expected, menuId }) => {
      if (menuId && document.getElementById(menuId) !== null) return false
      const live = document.getElementById('omnimux-x-share-toast')?.textContent
      if (live === expected) return true
      const seen = (window as unknown as { __seenToasts?: string[] }).__seenToasts ?? []
      return seen.includes(expected)
    },
    { expected: expectedText, menuId: menuIdToClose },
    { timeout },
  )
}

async function seedExtensionSettings(
  context: { newPage: () => Promise<{ goto: (u: string, o?: { waitUntil?: 'domcontentloaded' }) => Promise<unknown>; evaluate: <T, A>(fn: (arg: A) => Promise<T>, arg: A) => Promise<T>; close: () => Promise<void> }> },
  worker: { url: () => string },
  hostPort: number,
  token: string,
): Promise<void> {
  // Use the lightweight static welcome page (no React panel / no 28-port discovery scan)
  // to send SETTINGS_UPDATED so background in-memory settings and bridge token update cleanly.
  const extOrigin = `chrome-extension://${new URL(worker.url()).host}`
  const setupPage = await context.newPage()
  await setupPage.goto(`${extOrigin}/welcome/index.html`, { waitUntil: 'domcontentloaded' })
  const updateRes = await setupPage.evaluate(async ({ url, bridgeToken }) => {
    return await chrome.runtime.sendMessage({
      type: 'SETTINGS_UPDATED',
      payload: { bridgeUrl: url, token: bridgeToken },
    }) as { ok?: boolean } | undefined
  }, { url: `ws://127.0.0.1:${hostPort}/ext/ws`, bridgeToken: token })
  expect(updateRes?.ok).toBe(true)
  await setupPage.close()
}

describe.skipIf(!runnable)('[environment-unavailable] X share menu 加入灵感库 in real Chrome', () => {
  it('injects into share menu only and saves photo, duplicate, video, and text tweets via local loopback', { timeout: 180_000 }, async () => {
    const { chromium } = await import('playwright-core')
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    const profile = mkdtempSync(join(tmpdir(), 'omnimux-x-share-e2e-'))
    const { hostServer, hostPort, recorded } = await createMockHostServer()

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
      await seedExtensionSettings(context, worker, hostPort, BRIDGE_TOKEN)

      await context.route('https://x.com/home', async (route) => {
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: X_HOME_HTML })
      })
      await context.route('https://api.fxtwitter.com/i/status/*', async (route) => {
        // Keep the E2E run offline-deterministic while exercising the syndication fallback branch.
        await route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"Forbidden."}' })
      })
      await context.route('https://cdn.syndication.twimg.com/tweet-result*', async (route) => {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            mediaDetails: [{
              type: 'video',
              media_url_https: `https://pbs.twimg.com/amplify_video_thumb/${VIDEO_MEDIA_ID}/img/h4Mlq24f9xW6nL4l.jpg`,
              video_info: {
                variants: [
                  { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/master.m3u8' },
                  { content_type: 'video/mp4', bitrate: 2176000, url: VIDEO_MP4_URL },
                ],
              },
            }],
          }),
        })
      })
      // Avoid external image fetch noise in offline test run.
      await context.route('https://pbs.twimg.com/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.alloc(16, 0x00) })
      })

      const page = await context.newPage()
      await installToastObserver(page)
      await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(600)

      // 1. Unrelated More menu MUST NOT receive OmniMux item.
      await page.click('#more-btn-photo')
      await page.waitForSelector('#more-menu-open')
      expect(await page.locator('#more-menu-open [data-omnimux-share-inspiration="1"]').count()).toBe(0)
      await page.keyboard.press('Escape')

      // 2. Photo tweet Share Menu: verify position, icon, screenshot, and save.
      await page.click('#share-btn-photo')
      await page.waitForSelector('[data-omnimux-share-inspiration="1"]')
      const labels = await page.locator('#share-menu-open [role="menuitem"]').allInnerTexts()
      expect(labels.map((s) => s.trim())).toEqual([
        '通过聊天发送',
        '复制链接',
        '帖子分享途径…',
        '加入灵感库',
        '添加到书签文件夹',
        '发布视频',
      ])
      await page.hover('[data-omnimux-share-inspiration="1"]')
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(EVIDENCE_DIR, 'x-share-menu-dark.png') })

      await resetObservedToasts(page)
      await page.click('[data-omnimux-share-inspiration="1"]')
      await waitForToast(page, '已加入灵感库', 'share-menu-open')
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(EVIDENCE_DIR, 'x-share-menu-saved-toast.png') })

      expect(recorded[0].path).toBe('/omnimux/inspiration/local/capture')
      expect(recorded[0].token).toBe(BRIDGE_TOKEN)
      expect(recorded[0].cookie).toBeUndefined()
      expect(recorded[0].body.source_url).toBe(`https://x.com/Timojoy713/status/${PHOTO_TWEET_ID}`)
      expect((recorded[0].body.media as Array<{ url: string }>).map((m) => m.url)).toEqual([PHOTO_1, PHOTO_2])

      // 3. Re-saving photo tweet reports duplicate toast.
      await resetObservedToasts(page)
      await page.click('#share-btn-photo')
      await page.waitForSelector('[data-omnimux-share-inspiration="1"]')
      await page.click('[data-omnimux-share-inspiration="1"]')
      await waitForToast(page, '已在灵感库中', 'share-menu-open')

      // 4. Video tweet resolves progressive MP4 via syndication and posts to /capture.
      await resetObservedToasts(page)
      await page.click('#share-btn-video')
      await page.waitForSelector('[data-omnimux-share-inspiration="1"]')
      await page.click('[data-omnimux-share-inspiration="1"]')
      await waitForToast(page, '已加入灵感库', 'share-menu-open')
      const videoReq = recorded.find((r) => r.body.source_url === `https://x.com/Pluvio9yte/status/${VIDEO_TWEET_ID}`)
      expect(videoReq?.path).toBe('/omnimux/inspiration/local/capture')
      expect(videoReq?.body.media).toEqual([
        expect.objectContaining({ type: 'video', url: VIDEO_MP4_URL }),
      ])
      expect(videoReq?.body.cover_url).toBe(VIDEO_POSTER_URL)

      // 5. Text-only tweet posts directly to /local with auto_analyze: false.
      await resetObservedToasts(page)
      await page.click('#share-btn-text')
      await page.waitForSelector('[data-omnimux-share-inspiration="1"]')
      await page.click('[data-omnimux-share-inspiration="1"]')
      await waitForToast(page, '已加入灵感库', 'share-menu-open')
      const textReq = recorded.find((r) => r.body.source_url === `https://x.com/writer/status/${TEXT_TWEET_ID}`)
      expect(textReq?.path).toBe('/omnimux/inspiration/local')
      expect(textReq?.body.content_shape).toBe('text')
      expect(textReq?.body.source_platform).toBe('x')
      expect(textReq?.body.auto_analyze).toBe(false)
    } finally {
      await context.close()
      hostServer.close()
      await removeDirWithRetry(profile)
    }
  })

  it('routes X profile More menu 加入灵感库 strictly to rival-accounts without touching tweet or sidebar menus', { timeout: 180_000 }, async () => {
    const { chromium } = await import('playwright-core')
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    const profile = mkdtempSync(join(tmpdir(), 'omnimux-x-profile-e2e-'))
    const { hostServer, hostPort, recorded } = await createMockHostServer()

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
      await seedExtensionSettings(context, worker, hostPort, BRIDGE_TOKEN)

      const profileHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Nathan AI Lab (@KOF97AI) / X</title>
  <style>
    :root { --x-hover-subtle: #ffffff14; }
    body { margin: 0; background: #000; color: #e7e9ea; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 24px 60px; }
    article { border: 1px solid #2f3336; border-radius: 16px; padding: 16px; margin-top: 20px; max-width: 560px; }
    button { background: transparent; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 999px; padding: 6px 12px; cursor: pointer; font: inherit; }
    .menu-portal { position: fixed; right: 80px; top: 180px; width: 260px; background: #16181c; border: 1px solid rgba(255,255,255,0.16); border-radius: 12px; padding: 4px; z-index: 50; }
    [role="menuitem"] { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 6px; color: #fff; font-size: 15px; font-weight: 500; cursor: pointer; }
  </style>
</head>
<body>
  <aside>
    <button id="sidebar-more-btn" type="button" aria-haspopup="menu" aria-label="更多">更多</button>
  </aside>
  <header>
    <h1>Nathan AI Lab</h1>
    <span>@KOF97AI</span>
    <button id="profile-more-btn" type="button" data-testid="userActions" aria-haspopup="menu" aria-label="更多">...</button>
  </header>
  <main>
    <article role="none" id="pinned-tweet">
      <div id="_p_1_-author"><a href="/KOF97AI"><div>Nathan AI Lab</div></a><a href="/KOF97AI"><span>@KOF97AI</span></a></div>
      <a id="_p_1_-time" href="/KOF97AI/status/${PHOTO_TWEET_ID}">2h</a>
      <span id="_p_1_-text">置顶帖子正文测试</span>
      <img src="${PHOTO_1}" alt="图像" style="width:120px;height:80px;background:#222;" />
      <button id="tweet-more-btn" type="button" aria-haspopup="menu" aria-label="更多">...</button>
      <button id="tweet-share-btn" data-engagement-action="share" data-slot="xds-menu-trigger" type="button" aria-haspopup="menu" aria-label="分享">分享</button>
    </article>
  </main>
  <script>
    let openMenu = null;
    function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
    document.getElementById('profile-more-btn').addEventListener('click', () => {
      closeMenu();
      const wrap = document.createElement('div');
      wrap.className = 'menu-portal';
      wrap.innerHTML = \`
        <div role="menu" id="profile-more-menu" data-slot="xds-menu-content">
          <div class="min-h-0 overflow-y-auto p-1">
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">关于此账号</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">从列表中添加/移除</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">查看列表</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">通过聊天发送</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-link" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="9" width="16" height="6" rx="3"/></svg></span><div class="relative min-w-0 flex-1">复制链接到个人资料</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">分享 @KOF97AI，通过...</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">关闭转帖</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">隐藏 @KOF97AI</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">屏蔽 @KOF97AI</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">举报 @KOF97AI</div></div></div>
          </div>
        </div>\`;
      document.body.appendChild(wrap);
      openMenu = wrap;
    });
    document.getElementById('tweet-more-btn').addEventListener('click', () => {
      closeMenu();
      const wrap = document.createElement('div');
      wrap.className = 'menu-portal';
      wrap.innerHTML = '<div role="menu" id="tweet-more-menu" aria-labelledby="tweet-more-btn"><div role="menuitem">不感兴趣</div><div role="menuitem">隐藏 @KOF97AI</div><div role="menuitem">屏蔽 @KOF97AI</div><div role="menuitem">举报 @KOF97AI</div></div>';
      document.body.appendChild(wrap);
      openMenu = wrap;
    });
    document.getElementById('sidebar-more-btn').addEventListener('click', () => {
      closeMenu();
      const wrap = document.createElement('div');
      wrap.className = 'menu-portal';
      wrap.innerHTML = '<div role="menu" id="sidebar-more-menu"><div role="menuitem">设置与隐私</div><div role="menuitem">创作者工作室</div></div>';
      document.body.appendChild(wrap);
      openMenu = wrap;
    });
    document.getElementById('tweet-share-btn').addEventListener('click', () => {
      closeMenu();
      const wrap = document.createElement('div');
      wrap.className = 'menu-portal';
      wrap.innerHTML = \`
        <div role="menu" id="pinned-share-menu" aria-labelledby="tweet-share-btn" data-slot="xds-menu-content" data-share-menu="">
          <div class="min-h-0 overflow-y-auto p-1">
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">通过聊天发送</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">复制链接</div></div></div>
            <div><div role="menuitem" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">添加到书签文件夹</div></div></div>
          </div>
        </div>\`;
      document.body.appendChild(wrap);
      openMenu = wrap;
    });
  </script>
</body>
</html>`
      await context.route('https://x.com/KOF97AI', async (route) => {
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: profileHtml })
      })
      await context.route('https://pbs.twimg.com/**', async (route) => {
        await route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.alloc(16, 0x00) })
      })

      const page = await context.newPage()
      await installToastObserver(page)
      await page.goto('https://x.com/KOF97AI', { waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(600)

      // 1. Profile header More menu injects 加入灵感库 at the bottom and routes strictly to /rival-accounts.
      await page.click('#profile-more-btn')
      await page.waitForSelector('#profile-more-menu [data-omnimux-share-inspiration="1"]')
      const profileLabels = await page.locator('#profile-more-menu [role="menuitem"]').allInnerTexts()
      expect(profileLabels.at(-1)?.trim()).toBe('加入灵感库')
      await resetObservedToasts(page)
      await page.click('#profile-more-menu [data-omnimux-share-inspiration="1"]')
      await waitForToast(page, '已加入账号监控：@KOF97AI', 'profile-more-menu')
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(EVIDENCE_DIR, 'x-profile-more-account-monitor-toast.png') })

      expect(recorded).toHaveLength(1)
      expect(recorded[0].path).toBe('/omnimux/inspiration/local/rival-accounts')
      expect(recorded[0].token).toBe(BRIDGE_TOKEN)
      expect(recorded[0].cookie).toBeUndefined()
      expect(recorded[0].body).toEqual({ url: 'https://x.com/KOF97AI', background: true })

      // 2. Repeating shows duplicate account monitor toast.
      await resetObservedToasts(page)
      await page.click('#profile-more-btn')
      await page.waitForSelector('#profile-more-menu [data-omnimux-share-inspiration="1"]')
      await page.click('#profile-more-menu [data-omnimux-share-inspiration="1"]')
      await waitForToast(page, '该账号已在账号监控中', 'profile-more-menu')

      // 3. Pinned tweet More menu and sidebar More menu MUST NOT receive OmniMux item.
      await page.click('#tweet-more-btn')
      await page.waitForSelector('#tweet-more-menu')
      expect(await page.locator('#tweet-more-menu [data-omnimux-share-inspiration="1"]').count()).toBe(0)
      await page.keyboard.press('Escape')

      await page.click('#sidebar-more-btn')
      await page.waitForSelector('#sidebar-more-menu')
      expect(await page.locator('#sidebar-more-menu [data-omnimux-share-inspiration="1"]').count()).toBe(0)
      await page.keyboard.press('Escape')

      // 4. Pinned tweet Share menu still saves via /capture above 添加到书签文件夹.
      await resetObservedToasts(page)
      await page.click('#tweet-share-btn')
      await page.waitForSelector('#pinned-share-menu [data-omnimux-share-inspiration="1"]')
      const pinnedShareLabels = await page.locator('#pinned-share-menu [role="menuitem"]').allInnerTexts()
      expect(pinnedShareLabels.map((s) => s.trim())).toEqual([
        '通过聊天发送',
        '复制链接',
        '加入灵感库',
        '添加到书签文件夹',
      ])
      await page.click('#pinned-share-menu [data-omnimux-share-inspiration="1"]')
      await waitForToast(page, '已加入灵感库', 'pinned-share-menu')
      const pinnedCapture = recorded.filter((r) => r.path === '/omnimux/inspiration/local/capture')
      expect(pinnedCapture).toHaveLength(1)
      expect(pinnedCapture[0].body.source_url).toBe(`https://x.com/KOF97AI/status/${PHOTO_TWEET_ID}`)
    } finally {
      await context.close()
      hostServer.close()
      await removeDirWithRetry(profile)
    }
  })
})
