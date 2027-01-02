// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://x.com/home" }
/**
 * Unit tests for X/Twitter share menu injection, modern XDS extraction, and
 * background inspiration save routing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAND_GHOST_PATH } from '../src/content/media-hover/overlay-icons.ts'
import { extractTweetCapture } from '../src/content/twitter-capture/extractor.ts'
import { extractTweetIdAndUrl } from '../src/content/twitter-velocity/extractor.ts'
import {
  SHARE_INSPIRATION_ATTR,
  classifyXMenu,
  findBookmarkFolderMenuItem,
  injectShareMenuItem,
  isProfileMoreMenu,
  isTweetShareMenu,
  resolveOwningTweetFromMenu,
} from '../src/content/twitter-share-menu/menu.ts'
import { initTwitterShareMenu } from '../src/content/twitter-share-menu/index.ts'
import { extractProfileForMoreMenu, extractTweetForShareMenu } from '../src/content/twitter-share-menu/extract.ts'
import { outcomeToastText, shareMenuCopy } from '../src/content/twitter-share-menu/copy.ts'
import {
  RIVAL_ACCOUNTS_PATH,
  X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE,
  X_SHARE_TO_INSPIRATION_MESSAGE,
  canonicalizeXProfileUrl,
  readXProfileMonitorPayload,
  readXShareTweetPayload,
  saveXProfileToHost,
  saveXTweetToHost,
  type XProfileSaveDeps,
  type XShareSaveDeps,
  type XShareTweetPayload,
} from '../src/background/x-share-save.ts'

function xdsShareMenuHtml(opts: {
  id?: string
  labelledBy?: string
  includeBookmarkFolder?: boolean
  includePublishVideo?: boolean
  dataShareMenu?: boolean
} = {}): string {
  const id = opts.id ?? 'base-ui-menu-1'
  const labelledBy = opts.labelledBy ? ` aria-labelledby="${opts.labelledBy}"` : ''
  const shareAttr = opts.dataShareMenu === false ? '' : ' data-share-menu=""'
  const bookmark = opts.includeBookmarkFolder === false
    ? ''
    : `<div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item" class="native-row"><span class="relative shrink-0"><svg data-icon="icon-bookmarks-plus" viewBox="0 0 24 24"></svg></span><div class="relative min-w-0 flex-1">添加到书签文件夹</div></div></div>`
  const publishVideo = opts.includePublishVideo
    ? `<div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item" class="native-row"><span class="relative shrink-0"><svg data-icon="icon-edit-plus" viewBox="0 0 24 24"></svg></span><div class="relative min-w-0 flex-1">发布视频</div></div></div>`
    : ''
  return `<div role="menu" id="${id}"${labelledBy}${shareAttr} data-slot="xds-menu-content">
    <div class="min-h-0 overflow-y-auto p-1">
      <div><div role="menuitem" tabindex="0" data-slot="xds-menu-item" class="native-row"><span class="relative shrink-0"><svg data-icon="icon-chat" viewBox="0 0 24 24"></svg></span><div class="relative min-w-0 flex-1">通过聊天发送</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item" class="native-row"><span class="relative shrink-0"><svg data-icon="icon-link" viewBox="0 0 24 24"></svg></span><div class="relative min-w-0 flex-1">复制链接</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item" class="native-row"><span class="relative shrink-0"><svg viewBox="0 0 24 24"><use href="#icon-share-ios"></use></svg></span><div class="relative min-w-0 flex-1">帖子分享途径…</div></div></div>
      ${bookmark}
      ${publishVideo}
    </div>
  </div>`
}

function makeDeps(overrides: Partial<XShareSaveDeps> = {}): {
  deps: XShareSaveDeps
  calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }>
  cached: Array<Record<string, unknown>>
} {
  const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = []
  const cached: Array<Record<string, unknown>> = []
  const deps: XShareSaveDeps = {
    resolveHostBase: vi.fn(async () => 'http://127.0.0.1:43123'),
    clearCachedHostBase: vi.fn(),
    getBridgeToken: vi.fn(async () => 'bridge-secret-token'),
    fetchImpl: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ url: String(input), headers, body })
      return new Response(JSON.stringify({ accepted: true, existing: false }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch,
    lookupXVariant: vi.fn(async () => ({ ok: false as const, error: { code: 'fetch-failed' as const } })),
    cacheSavedPost: vi.fn(async (post) => { cached.push(post as unknown as Record<string, unknown>) }),
    userAgent: 'OmniMuxTestAgent/1.0',
    ...overrides,
  }
  return { deps, calls, cached }
}

const BASE_PAYLOAD: XShareTweetPayload = {
  url: 'https://x.com/alice/status/2137494587354874351',
  tweetId: '2137494587354874351',
  title: 'Hello X',
  content: 'Hello X inspiration body',
  shape: 'photo',
  author: {
    name: 'Alice',
    handle: 'alice',
    avatar: 'https://pbs.twimg.com/profile_images/1/a_400x400.jpg',
    verified: true,
  },
  postedAt: '2026-12-29T00:00:00.000Z',
  coverUrl: 'https://pbs.twimg.com/media/photo1?format=jpg&name=large',
  photoUrls: ['https://pbs.twimg.com/media/photo1?format=jpg&name=large'],
  videoPosters: [],
  hasVideo: false,
  stats: { likes: 50, comments: 15, shares: 5 },
}

beforeEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
})

describe('X share menu detection and injection', () => {
  it('inserts 加入灵感采集 with official OmniMux icon directly above 添加到书签文件夹 in XDS share menu', () => {
    document.body.innerHTML = xdsShareMenuHtml({ includePublishVideo: true })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(isTweetShareMenu(menu, null, document)).toBe(true)

    const onSelect = vi.fn()
    const injected = injectShareMenuItem(menu, { label: '加入灵感采集', onSelect })
    expect(injected).not.toBeNull()

    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    const labels = items.map((el) => (el.textContent || '').trim())
    expect(labels).toEqual([
      '通过聊天发送',
      '复制链接',
      '帖子分享途径…',
      '加入灵感采集',
      '添加到书签文件夹',
      '发布视频',
    ])

    const svgPath = injected?.querySelector('svg path')?.getAttribute('d')
    expect(svgPath).toBe(BRAND_GHOST_PATH)

    // Idempotent across repeated calls.
    expect(injectShareMenuItem(menu, { label: '加入灵感采集', onSelect })).toBeNull()
    expect(menu.querySelectorAll(`[${SHARE_INSPIRATION_ATTR}="1"]`).length).toBe(1)

    injected?.click()
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  it('inserts directly above bookmark-folder item in legacy data-testid Dropdown', () => {
    document.body.innerHTML = `<div data-testid="Dropdown" role="menu">
      <div role="menuitem">复制链接</div>
      <div role="menuitem" data-testid="addBookmarkToFolder">添加到书签文件夹</div>
    </div>`
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(isTweetShareMenu(menu, null, document)).toBe(true)
    expect(findBookmarkFolderMenuItem(menu)?.getAttribute('data-testid')).toBe('addBookmarkToFolder')

    injectShareMenuItem(menu, { label: '加入灵感采集', onSelect: () => {} })
    const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => (el.textContent || '').trim())
    expect(labels).toEqual(['复制链接', '加入灵感采集', '添加到书签文件夹'])
  })

  it('appends to item list when bookmark-folder item is absent', () => {
    document.body.innerHTML = xdsShareMenuHtml({ includeBookmarkFolder: false })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(isTweetShareMenu(menu, null, document)).toBe(true)
    injectShareMenuItem(menu, { label: '加入灵感采集', onSelect: () => {} })
    const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => (el.textContent || '').trim())
    expect(labels).toEqual(['通过聊天发送', '复制链接', '帖子分享途径…', '加入灵感采集'])
  })

  it('rejects non-share menus such as More, Account, and Sidebar menus', () => {
    document.body.innerHTML = `
      <div role="menu" id="more-menu"><div role="menuitem">不感兴趣</div><div role="menuitem">关注 @alice</div><div role="menuitem">屏蔽 @alice</div></div>
      <div role="menu" id="account-menu"><div role="menuitem">添加现有账号</div><div role="menuitem">退出登录</div></div>
      <div role="menu" id="sidebar-menu"><div role="menuitem">设置与隐私</div><div role="menuitem">创作者工作室</div></div>
    `
    for (const id of ['more-menu', 'account-menu', 'sidebar-menu']) {
      const menu = document.getElementById(id)!
      expect(isTweetShareMenu(menu, null, document)).toBe(false)
    }
  })

  it('resolves the exact owning tweet across multiple feed cards via aria-labelledby', () => {
    document.body.innerHTML = `
      <article id="tweet-a">
        <a id="_a-time" href="/alice/status/2137494587354874351">2h</a>
        <button id="share-a" data-engagement-action="share" aria-label="分享"></button>
      </article>
      <article id="tweet-b">
        <a id="_b-time" href="/bob/status/2137707726507831466">1h</a>
        <button id="share-b" data-engagement-action="share" aria-label="分享"></button>
      </article>
      ${xdsShareMenuHtml({ id: 'menu-b', labelledBy: 'share-b' })}
    `
    const menu = document.getElementById('menu-b')!
    const owning = resolveOwningTweetFromMenu(menu, null, document)
    expect(owning?.id).toBe('tweet-b')
  })
})

describe('modern XDS tweet extraction', () => {
  it('extracts photo gallery post without any data-testid attributes', () => {
    document.body.innerHTML = `<article role="none">
      <div id="_r_25_-author">
        <a href="/Timojoy713"><div>炼金金</div></a>
        <span aria-label="认证账号"><svg><use href="#icon-verified-premium-color"></use></svg></span>
        <a href="/Timojoy713"><span>@Timojoy713</span></a>
      </div>
      <a id="_r_25_-time" href="/Timojoy713/status/2137494587354874351/photo/1">21小时</a>
      <div class="x-avatar"><img alt="@Timojoy713" src="https://pbs.twimg.com/profile_images/2124/avatar_normal.jpg" /></div>
      <span id="_r_25_-text">拆解 250 个爆款开头</span>
      <img src="https://pbs.twimg.com/media/HannuPbWYAAfuch?format=jpg&name=large" alt="图像" />
      <img src="https://pbs.twimg.com/media/HannuP1WoAAqgLF?format=jpg&name=large" alt="图像" />
      <button data-engagement-action="reply">15</button>
      <button data-engagement-action="retweet">5</button>
      <button data-engagement-action="like">50</button>
      <a href="/Timojoy713/status/2137494587354874351/analytics">1万浏览</a>
    </article>`
    const article = document.querySelector('article')!
    expect(extractTweetIdAndUrl(article)).toEqual({
      id: '2137494587354874351',
      url: 'https://x.com/Timojoy713/status/2137494587354874351',
    })
    const capture = extractTweetCapture(article)
    expect(capture).not.toBeNull()
    expect(capture?.shape).toBe('gallery')
    expect(capture?.author.name).toBe('炼金金')
    expect(capture?.author.handle).toBe('Timojoy713')
    expect(capture?.author.verified).toBe(true)
    expect(capture?.author.avatar).toBe('https://pbs.twimg.com/profile_images/2124/avatar_400x400.jpg')
    expect(capture?.text).toBe('拆解 250 个爆款开头')
    expect(capture?.mediaUrls).toEqual([
      'https://pbs.twimg.com/media/HannuPbWYAAfuch?format=jpg&name=large',
      'https://pbs.twimg.com/media/HannuP1WoAAqgLF?format=jpg&name=large',
    ])
    expect(capture?.stats).toEqual({ comments: 15, shares: 5, likes: 50, views: 10000 })
  })

  it('extracts XDS video post, skips matching poster image, and keeps absent counters absent', () => {
    const poster = 'https://pbs.twimg.com/amplify_video_thumb/2137707682647986176/img/h4Mlq24f9xW6nL4l?format=webp&name=medium'
    document.body.innerHTML = `<article role="none">
      <div id="_r_4e_-author"><a href="/Pluvio9yte"><div>雪踏乌云</div></a></div>
      <a id="_r_4e_-time" href="/Pluvio9yte/status/2137707726507831466">1小时</a>
      <div class="max-w-full whitespace-pre-wrap" dir="auto"><span>详情页视频正文</span></div>
      <video poster="${poster}" src="blob:https://x.com/video-blob"></video>
      <img src="${poster}" alt="视频缩略图" />
      <button data-engagement-action="like">115</button>
      <button data-engagement-action="reply"></button>
    </article>`
    const article = document.querySelector('article')!
    const payload = extractTweetForShareMenu(article, 'https://x.com/Pluvio9yte/status/2137707726507831466')
    expect(payload).not.toBeNull()
    expect(payload?.shape).toBe('video')
    expect(payload?.hasVideo).toBe(true)
    expect(payload?.videoPosters).toEqual([poster])
    expect(payload?.photoUrls).toEqual([])
    expect(payload?.content).toBe('详情页视频正文')
    expect(payload?.stats).toEqual({ likes: 115 })
    expect('comments' in (payload?.stats ?? {})).toBe(false)
  })

  it('isolates embedded quote frame media and text from owning post', () => {
    document.body.innerHTML = `<article role="none">
      <div id="_r_1_-author"><a href="/outer"><div>Outer</div></a></div>
      <a id="_r_1_-time" href="/outer/status/2137000000000000001">3h</a>
      <span id="_r_1_-text">Outer take</span>
      <div data-slot="embedded-tweet-frame" role="link" data-href="/inner/status/2137000000000000002">
        <a href="/inner/status/2137000000000000002">inner</a>
        <article>
          <div id="_r_2_-author"><a href="/inner"><div>Inner</div></a></div>
          <span id="_r_2_-text">Quoted body</span>
          <img src="https://pbs.twimg.com/media/quotedOnly.jpg" alt="图像" />
        </article>
      </div>
    </article>`
    const article = document.querySelector('article')!
    const capture = extractTweetCapture(article)
    expect(capture?.shape).toBe('quote')
    expect(capture?.url).toBe('https://x.com/outer/status/2137000000000000001')
    expect(capture?.text).toBe('Outer take')
    expect(capture?.mediaUrls).toEqual([])
    expect(capture?.quoted?.text).toBe('Quoted body')
    expect(capture?.quoted?.author.handle).toBe('inner')
    expect(capture?.quoted?.coverUrl).toBe('https://pbs.twimg.com/media/quotedOnly.jpg')
  })
})

describe('saveXTweetToHost routing and errors', () => {
  it('validates runtime message strictly', () => {
    expect(readXShareTweetPayload({ type: X_SHARE_TO_INSPIRATION_MESSAGE, payload: { url: 'javascript:alert(1)', tweetId: '123456' } })).toBeNull()
    expect(readXShareTweetPayload({ type: X_SHARE_TO_INSPIRATION_MESSAGE, payload: BASE_PAYLOAD })?.tweetId).toBe(BASE_PAYLOAD.tweetId)
  })

  it('sends photo tweets to /capture with bridge token and credentials omitted', async () => {
    const { deps, calls, cached } = makeDeps()
    const outcome = await saveXTweetToHost(BASE_PAYLOAD, deps)
    expect(outcome).toEqual({ ok: true, code: 'saved' })
    expect(calls.length).toBe(1)
    expect(calls[0].url).toBe('http://127.0.0.1:43123/omnimux/inspiration/local/capture')
    expect(calls[0].headers.get('X-OmniMux-Bridge-Token')).toBe('bridge-secret-token')
    expect(calls[0].body.platform).toBe('x')
    expect(calls[0].body.media).toHaveLength(1)
    expect(cached).toHaveLength(1)
  })

  it('resolves progressive MP4 via syndication for video tweets and sends to /capture', async () => {
    const poster = 'https://pbs.twimg.com/amplify_video_thumb/2137707682647986176/img/thumb?format=jpg&name=medium'
    const mp4 = 'https://video.twimg.com/amplify_video/2137707682647986176/vid/avc1/1280x720/out.mp4'
    const { deps, calls } = makeDeps({
      lookupXVariant: vi.fn(async () => ({
        ok: true as const,
        result: {
          mediaDetails: [{
            type: 'video',
            media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/2137707682647986176/img/thumb.jpg',
            video_info: {
              variants: [
                { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/x.m3u8' },
                { content_type: 'video/mp4', bitrate: 832000, url: mp4 },
              ],
            },
          }],
        },
      })),
    })
    const outcome = await saveXTweetToHost({
      ...BASE_PAYLOAD,
      shape: 'video',
      hasVideo: true,
      photoUrls: [],
      videoPosters: [poster],
      coverUrl: poster,
    }, deps)
    expect(outcome).toEqual({ ok: true, code: 'saved' })
    expect(calls[0].url).toBe('http://127.0.0.1:43123/omnimux/inspiration/local/capture')
    const media = calls[0].body.media as Array<{ type: string; url: string }>
    expect(media[0].type).toBe('video')
    expect(media[0].url).toBe(mp4)
  })

  it('falls back from /import-url failure to direct /local create for video tweets without MP4', async () => {
    const { deps, calls } = makeDeps({
      fetchImpl: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
        calls.push({ url, headers: new Headers(init?.headers), body })
        if (url.endsWith('/import-url')) {
          return new Response(JSON.stringify({ error: 'upstream failed' }), { status: 502 })
        }
        return new Response(JSON.stringify({ data: { id: 'insp_1' } }), { status: 201 })
      }) as typeof fetch,
    })
    const outcome = await saveXTweetToHost({
      ...BASE_PAYLOAD,
      shape: 'video',
      hasVideo: true,
      photoUrls: [],
      videoPosters: ['https://pbs.twimg.com/amplify_video_thumb/1/img/p.jpg'],
      coverUrl: 'https://pbs.twimg.com/amplify_video_thumb/1/img/p.jpg',
    }, deps)
    expect(outcome).toEqual({ ok: true, code: 'saved' })
    expect(calls.map((c) => c.url)).toEqual([
      'http://127.0.0.1:43123/omnimux/inspiration/local/import-url',
      'http://127.0.0.1:43123/omnimux/inspiration/local',
    ])
    expect(calls[1].body.auto_analyze).toBe(false)
    expect(calls[1].body.source_platform).toBe('x')
  })

  it('sends text/quote/poll tweets directly to /local preserving metadata', async () => {
    const { deps, calls } = makeDeps({
      fetchImpl: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
        calls.push({ url: String(input), headers: new Headers(init?.headers), body })
        return new Response(JSON.stringify({ data: { id: 'insp_2' } }), { status: 201 })
      }) as typeof fetch,
    })
    const outcome = await saveXTweetToHost({
      ...BASE_PAYLOAD,
      shape: 'poll',
      photoUrls: [],
      coverUrl: '',
      poll: { options: [{ label: 'A', pct: 60 }, { label: 'B', pct: 40 }], votes: 120 },
    }, deps)
    expect(outcome).toEqual({ ok: true, code: 'saved' })
    expect(calls[0].url).toBe('http://127.0.0.1:43123/omnimux/inspiration/local')
    expect(calls[0].body.content_shape).toBe('poll')
    expect(calls[0].body.poll).toEqual({ options: [{ label: 'A', pct: 60 }, { label: 'B', pct: 40 }], votes: 120 })
    expect(calls[0].body.auto_analyze).toBe(false)
  })

  it('maps duplicate, 431, 401/403, offline, and dead-cache recovery accurately', async () => {
    const dup = makeDeps({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ existing: true }), { status: 200 })) as typeof fetch,
    })
    expect(await saveXTweetToHost(BASE_PAYLOAD, dup.deps)).toEqual({ ok: true, code: 'duplicate' })

    const overflow = makeDeps({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ error: 'header too big' }), { status: 431 })) as typeof fetch,
    })
    expect(await saveXTweetToHost(BASE_PAYLOAD, overflow.deps)).toEqual({ ok: false, code: 'header-overflow' })

    const unauth = makeDeps({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })) as typeof fetch,
    })
    expect(await saveXTweetToHost(BASE_PAYLOAD, unauth.deps)).toEqual({ ok: false, code: 'unauthorized' })

    const offline = makeDeps({ resolveHostBase: vi.fn(async () => null) })
    expect(await saveXTweetToHost(BASE_PAYLOAD, offline.deps)).toEqual({ ok: false, code: 'unreachable' })

    const clearCachedHostBase = vi.fn()
    const resolveHostBase = vi.fn(async (opts?: { forceProbe?: boolean }) =>
      opts?.forceProbe ? 'http://127.0.0.1:43199' : 'http://127.0.0.1:43100',
    )
    const recoveredCalls: string[] = []
    const recovered = makeDeps({
      resolveHostBase,
      clearCachedHostBase,
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        recoveredCalls.push(url)
        if (url.includes(':43100')) throw new TypeError('Failed to fetch')
        return new Response(JSON.stringify({ accepted: true, existing: false }), { status: 202 })
      }) as typeof fetch,
    })
    expect(await saveXTweetToHost(BASE_PAYLOAD, recovered.deps)).toEqual({ ok: true, code: 'saved' })
    expect(clearCachedHostBase).toHaveBeenCalledTimes(1)
    expect(recoveredCalls).toEqual([
      'http://127.0.0.1:43100/omnimux/inspiration/local/capture',
      'http://127.0.0.1:43199/omnimux/inspiration/local/capture',
    ])

    const zh = shareMenuCopy('zh')
    expect(outcomeToastText({ ok: true, code: 'saved' }, zh)).toBe('已加入灵感采集')
    expect(outcomeToastText({ ok: true, code: 'duplicate' }, zh)).toBe('已在灵感采集中')
    expect(outcomeToastText({ ok: false, code: 'unreachable' }, zh)).toBe('未连接 OmniMux，请先启动桌面端')
    expect(outcomeToastText({ ok: false, code: 'unauthorized' }, zh)).toBe('未完成配对，请先打开扩展侧边栏连接 OmniMux')
    expect(outcomeToastText({ ok: false, code: 'header-overflow' }, zh)).toContain('127.0.0.1')
  })

  it('covers review fixes: reply isolation, card_img exclusion, async menu wait, copy-link non-match, quote author isolation, mixed video+photo routing, lone punctuation stats, and non-X host rejection', async () => {
    // 1. Reply on detail page must NOT be hijacked as focal parent tweet.
    document.body.innerHTML = `<main>
      <article id="parent"><span id="_p-text">Parent post</span></article>
      <article id="reply"><span id="_r-text">Reply body</span><button data-engagement-action="share">分享</button></article>
    </main>`
    const reply = document.getElementById('reply')!
    expect(extractTweetForShareMenu(reply, 'https://x.com/alice/status/2137494587354874351')).toBeNull()

    // 2. card_img thumbnail must NOT become post photo media.
    document.body.innerHTML = `<article role="none">
      <div id="_c-author"><a href="/alice"><div>Alice</div></a></div>
      <a id="_c-time" href="/alice/status/2137494587354874351">1h</a>
      <span id="_c-text">Read article</span>
      <img src="https://pbs.twimg.com/card_img/123/thumb?format=jpg&name=medium" alt="Preview" />
      <button data-engagement-action="like">.</button>
    </article>`
    const cardCapture = extractTweetCapture(document.querySelector('article')!)
    expect(cardCapture?.mediaUrls).toEqual([])
    expect(cardCapture?.stats).toEqual({})

    // 3. Empty async menu returns null until items mount; copy-link alone never matches even with recent fallback.
    document.body.innerHTML = `<div role="menu" id="empty-menu" data-share-menu=""></div>
      <div role="menu" id="other-copy"><div role="menuitem">复制链接</div></div>`
    const emptyMenu = document.getElementById('empty-menu')!
    expect(injectShareMenuItem(emptyMenu, { label: '加入灵感采集', onSelect: () => {} })).toBeNull()
    const otherCopy = document.getElementById('other-copy')!
    const fakeFallback = { trigger: document.createElement('button'), article: null, at: Date.now() }
    expect(isTweetShareMenu(otherCopy, fakeFallback, document)).toBe(false)

    // 4. Quoted card without status link or author block must not inherit window.location handle.
    window.history.pushState({}, '', '/outer/status/2137000000000000001')
    document.body.innerHTML = `<article role="none">
      <div id="_o-author"><a href="/outer"><div>Outer</div></a></div>
      <a id="_o-time" href="/outer/status/2137000000000000001">2h</a>
      <span id="_o-text">Outer text</span>
      <div data-slot="embedded-tweet-frame"><span id="_q-text">Anon quoted</span></div>
    </article>`
    const quoted = extractTweetCapture(document.querySelector('article')!)?.quoted
    expect(quoted?.author.handle).toBe('')
    expect(quoted?.text).toBe('Anon quoted')

    // 5. Non-X host rejected by message validator.
    expect(readXShareTweetPayload({
      type: X_SHARE_TO_INSPIRATION_MESSAGE,
      payload: { ...BASE_PAYLOAD, url: 'https://evil.example/a/status/2137494587354874351' },
    })).toBeNull()

    // 6. Mixed video + photo post with unresolved MP4 tries /import-url first instead of dropping video.
    const mixed = makeDeps()
    const mixedRes = await saveXTweetToHost({
      ...BASE_PAYLOAD,
      shape: 'video',
      hasVideo: true,
      videoPosters: ['https://pbs.twimg.com/amplify_video_thumb/1/img/p.jpg'],
    }, mixed.deps)
    expect(mixedRes).toEqual({ ok: true, code: 'saved' })
    expect(mixed.calls[0].url).toBe('http://127.0.0.1:43123/omnimux/inspiration/local/import-url')
  })
})

function profileMoreMenuHtml(opts: {
  id?: string
  labelledBy?: string
  handle?: string
} = {}): string {
  const id = opts.id ?? 'profile-more-menu'
  const handle = opts.handle ?? 'KOF97AI'
  const labelledBy = opts.labelledBy ? ` aria-labelledby="${opts.labelledBy}"` : ''
  return `<div role="menu" id="${id}"${labelledBy} data-slot="xds-menu-content">
    <div class="min-h-0 overflow-y-auto p-1">
      <div><div role="menuitem" tabindex="0" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-info" viewBox="0 0 24 24"></svg></span><div class="relative min-w-0 flex-1">关于此账号</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">从列表中添加/移除</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">查看列表</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-chat" viewBox="0 0 24 24"></svg></span><div class="relative min-w-0 flex-1">通过聊天发送</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><span class="relative shrink-0"><svg data-icon="icon-link" viewBox="0 0 24 24"></svg></span><div class="relative min-w-0 flex-1">复制链接到个人资料</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><span class="relative shrink-0"><svg viewBox="0 0 24 24"><use href="#icon-share-ios"></use></svg></span><div class="relative min-w-0 flex-1">分享 @${handle}，通过...</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">关闭转帖</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">隐藏 @${handle}</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">屏蔽 @${handle}</div></div></div>
      <div><div role="menuitem" tabindex="-1" data-slot="xds-menu-item"><div class="relative min-w-0 flex-1">举报 @${handle}</div></div></div>
    </div>
  </div>`
}

function makeProfileDeps(overrides: Partial<XProfileSaveDeps> = {}): {
  deps: XProfileSaveDeps
  calls: Array<{ url: string; method: string; credentials: RequestCredentials | undefined; headers: Headers; body: Record<string, unknown> }>
} {
  const calls: Array<{ url: string; method: string; credentials: RequestCredentials | undefined; headers: Headers; body: Record<string, unknown> }> = []
  const deps: XProfileSaveDeps = {
    resolveHostBase: vi.fn(async () => 'http://127.0.0.1:43123'),
    clearCachedHostBase: vi.fn(),
    getBridgeToken: vi.fn(async () => 'bridge-secret-token'),
    fetchImpl: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      calls.push({ url: String(input), method: init?.method ?? 'GET', credentials: init?.credentials, headers, body })
      return new Response(JSON.stringify({ data: { handle: '@KOF97AI', platform: 'x' }, job: 'running' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch,
    ...overrides,
  }
  return { deps, calls }
}

describe('X profile More menu routes to account monitor', () => {
  it('classifies zh-CN, en, zh-TW, ja, userActions, and icon-link+@handle profile More menus as profile-more and never tweet-share', () => {
    document.body.innerHTML = `
      ${profileMoreMenuHtml({ id: 'zh-cn', handle: 'KOF97AI' })}
      <div role="menu" id="en"><div role="menuitem">About this account</div><div role="menuitem">Copy link to profile</div><div role="menuitem">Share @KOF97AI via...</div></div>
      <div role="menu" id="zh-tw"><div role="menuitem">關於此帳號</div><div role="menuitem">複製個人檔案連結</div><div role="menuitem">關閉轉貼</div></div>
      <div role="menu" id="ja"><div role="menuitem">このアカウントについて</div><div role="menuitem">プロフィールへのリンクをコピー</div><div role="menuitem">@KOF97AIさんを共有</div></div>
      <button id="user-actions" data-testid="userActions" aria-haspopup="menu"></button>
      <div role="menu" id="by-trigger" aria-labelledby="user-actions"><div role="menuitem">Action A</div></div>
      <div role="menu" id="by-structure"><div role="menuitem"><svg data-icon="icon-link"></svg>Link</div><div role="menuitem">Block @KOF97AI</div></div>
    `
    for (const id of ['zh-cn', 'en', 'zh-tw', 'ja', 'by-trigger', 'by-structure']) {
      const menu = document.getElementById(id)!
      expect(isProfileMoreMenu(menu, null, document), id).toBe(true)
      expect(isTweetShareMenu(menu, null, document), id).toBe(false)
      expect(classifyXMenu(menu, null, null, document), id).toBe('profile-more')
    }
  })

  it('rejects tweet More (including with @handle on profile page), sidebar More, account switcher, and List Share menus', () => {
    document.body.innerHTML = `
      <article id="pinned">
        <button id="tweet-more-trigger" aria-haspopup="menu"></button>
      </article>
      <div role="menu" id="tweet-more" aria-labelledby="tweet-more-trigger">
        <div role="menuitem">不感兴趣</div>
        <div role="menuitem">从列表中添加/移除 @KOF97AI</div>
        <div role="menuitem">隐藏 @KOF97AI</div>
        <div role="menuitem">屏蔽 @KOF97AI</div>
        <div role="menuitem">举报 @KOF97AI</div>
      </div>
      <div role="menu" id="tweet-more-copy-link" aria-labelledby="tweet-more-trigger">
        <div role="menuitem"><svg data-icon="icon-link"></svg>复制链接到个人资料</div>
        <div role="menuitem">屏蔽 @KOF97AI</div>
      </div>
      <div role="menu" id="sidebar-more">
        <div role="menuitem">设置与隐私</div>
        <div role="menuitem">创作者工作室</div>
      </div>
      <div role="menu" id="account-switcher">
        <div role="menuitem">添加现有账号</div>
        <div role="menuitem">退出登录 @KOF97AI</div>
      </div>
      <div role="menu" id="list-share">
        <div role="menuitem"><svg data-icon="icon-link"></svg>复制链接到列表</div>
        <div role="menuitem">通过聊天发送</div>
      </div>
    `
    for (const id of ['tweet-more', 'tweet-more-copy-link', 'sidebar-more', 'account-switcher']) {
      const menu = document.getElementById(id)!
      expect(isProfileMoreMenu(menu, null, document), id).toBe(false)
      expect(classifyXMenu(menu, null, null, document), id).toBeNull()
    }
    const listShare = document.getElementById('list-share')!
    expect(isProfileMoreMenu(listShare, null, document)).toBe(false)
  })

  it('extracts profile handle from menu or sub-tab URL and rejects non-profile inputs', () => {
    document.body.innerHTML = profileMoreMenuHtml({ handle: 'KOF97AI' })
    const menu = document.getElementById('profile-more-menu')!
    for (const tab of ['', '/with_replies', '/highlights', '/articles', '/media', '/likes']) {
      expect(extractProfileForMoreMenu(menu, `https://x.com/KOF97AI${tab}`)).toEqual({
        url: 'https://x.com/KOF97AI',
        handle: 'KOF97AI',
      })
    }

    document.body.innerHTML = '<div role="menu" id="no-handle"><div role="menuitem">关于此账号</div><div role="menuitem">复制链接到个人资料</div></div>'
    const noHandleMenu = document.getElementById('no-handle')!
    expect(extractProfileForMoreMenu(noHandleMenu, 'https://x.com/KOF97AI/media')).toEqual({
      url: 'https://x.com/KOF97AI',
      handle: 'KOF97AI',
    })
    expect(extractProfileForMoreMenu(noHandleMenu, 'https://x.com/KOF97AI/status/2137494587354874351')).toBeNull()

    expect(canonicalizeXProfileUrl('https://twitter.com/@KOF97AI/with_replies')).toEqual({
      url: 'https://x.com/KOF97AI',
      handle: 'KOF97AI',
    })
    for (const bad of [
      'https://x.com/alice/status/2137494587354874351',
      'https://x.com/home',
      'https://x.com/explore',
      'https://x.com/settings',
      'https://x.com/i',
      'https://evil.example/KOF97AI',
      'javascript:alert(1)',
    ]) {
      expect(canonicalizeXProfileUrl(bad), bad).toBeNull()
      expect(readXProfileMonitorPayload({ type: X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE, payload: { url: bad, handle: 'KOF97AI' } }), bad).toBeNull()
    }
  })

  it('saveXProfileToHost posts strictly to rival-accounts without ever touching inspiration endpoints', async () => {
    const { deps, calls } = makeProfileDeps()
    const saved = await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, deps)
    expect(saved).toEqual({ ok: true, code: 'saved', target: 'account', handle: '@KOF97AI' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`http://127.0.0.1:43123${RIVAL_ACCOUNTS_PATH}`)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].credentials).toBe('omit')
    expect(calls[0].headers.get('X-OmniMux-Bridge-Token')).toBe('bridge-secret-token')
    expect(calls[0].body).toEqual({ url: 'https://x.com/KOF97AI', background: true })

    // Duplicate 200 and 409 both map to duplicate without falling back.
    const dup200 = makeProfileDeps({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ data: { handle: '@KOF97AI' }, existing: true, is_duplicate: true }), { status: 200 })) as typeof fetch,
    })
    expect(await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, dup200.deps))
      .toEqual({ ok: true, code: 'duplicate', target: 'account', handle: '@KOF97AI' })

    const dup409 = makeProfileDeps({
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ data: { handle: '@KOF97AI' }, is_duplicate: true }), { status: 409 })) as typeof fetch,
    })
    expect(await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, dup409.deps))
      .toEqual({ ok: true, code: 'duplicate', target: 'account', handle: '@KOF97AI' })

    // 422 rejection MUST stay failed and NEVER fall back to inspiration library.
    const rejected422 = makeProfileDeps()
    rejected422.deps.fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      rejected422.calls.push({ url: String(input), method: init?.method ?? 'GET', credentials: init?.credentials, headers: new Headers(init?.headers), body: {} })
      return new Response(JSON.stringify({ error: 'identity unresolved' }), { status: 422 })
    }) as typeof fetch
    expect(await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, rejected422.deps))
      .toEqual({ ok: false, code: 'rejected', detail: 'identity unresolved', target: 'account' })
    expect(rejected422.calls).toHaveLength(1)
    expect(rejected422.calls[0].url).toContain(RIVAL_ACCOUNTS_PATH)

    // 431, 401/403, offline, and dead-cache reconnect.
    const overflow = makeProfileDeps({ fetchImpl: vi.fn(async () => new Response('', { status: 431 })) as typeof fetch })
    expect(await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, overflow.deps))
      .toEqual({ ok: false, code: 'header-overflow', target: 'account' })

    const unauth = makeProfileDeps({ fetchImpl: vi.fn(async () => new Response('', { status: 401 })) as typeof fetch })
    expect(await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, unauth.deps))
      .toEqual({ ok: false, code: 'unauthorized', target: 'account' })

    const offline = makeProfileDeps({ resolveHostBase: vi.fn(async () => null) })
    expect(await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, offline.deps))
      .toEqual({ ok: false, code: 'unreachable', target: 'account' })

    const clearCachedHostBase = vi.fn()
    const recoveredUrls: string[] = []
    const recovered = makeProfileDeps({
      clearCachedHostBase,
      resolveHostBase: vi.fn(async (opts?: { forceProbe?: boolean }) =>
        opts?.forceProbe ? 'http://127.0.0.1:43199' : 'http://127.0.0.1:43100',
      ),
      fetchImpl: vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        recoveredUrls.push(url)
        if (url.includes(':43100')) throw new TypeError('Failed to fetch')
        return new Response(JSON.stringify({ data: { handle: '@KOF97AI' } }), { status: 201 })
      }) as typeof fetch,
    })
    expect(await saveXProfileToHost({ url: 'https://x.com/KOF97AI', handle: 'KOF97AI' }, recovered.deps))
      .toEqual({ ok: true, code: 'saved', target: 'account', handle: '@KOF97AI' })
    expect(clearCachedHostBase).toHaveBeenCalledTimes(1)
    expect(recoveredUrls).toEqual([
      `http://127.0.0.1:43100${RIVAL_ACCOUNTS_PATH}`,
      `http://127.0.0.1:43199${RIVAL_ACCOUNTS_PATH}`,
    ])
  })

  it('maps account-monitor toast copy in zh and en without middle dots', () => {
    const zh = shareMenuCopy('zh')
    const en = shareMenuCopy('en')
    expect(outcomeToastText({ ok: true, code: 'saved', target: 'account', handle: '@KOF97AI' }, zh)).toBe('已加入账号监控：@KOF97AI')
    expect(outcomeToastText({ ok: true, code: 'saved', target: 'account', handle: 'KOF97AI' }, en)).toBe('Added to account monitor: @KOF97AI')
    expect(outcomeToastText({ ok: true, code: 'saved', target: 'account' }, zh)).toBe('已加入账号监控')
    expect(outcomeToastText({ ok: true, code: 'duplicate', target: 'account' }, zh)).toBe('该账号已在账号监控中')
    expect(outcomeToastText({ ok: true, code: 'duplicate', target: 'account' }, en)).toBe('Already in account monitor')
    expect(outcomeToastText({ ok: false, code: 'invalid-request', target: 'account' }, zh)).toBe('无法识别当前账号主页链接')
    expect(outcomeToastText({ ok: false, code: 'unreachable', target: 'account' }, zh)).toBe('未连接 OmniMux，请先启动桌面端')
    expect(outcomeToastText({ ok: false, code: 'unauthorized', target: 'account' }, zh)).toBe('未完成配对，请先打开扩展侧边栏连接 OmniMux')
    expect(outcomeToastText({ ok: false, code: 'header-overflow', target: 'account' }, zh)).toContain('127.0.0.1')
    expect(outcomeToastText({ ok: false, code: 'timeout', target: 'account' }, zh)).toBe('OmniMux 响应超时，请稍后重试')
    expect(outcomeToastText({ ok: false, code: 'rejected', target: 'account' }, zh)).toBe('加入账号监控失败，请重试')
    expect(outcomeToastText({ ok: false, code: 'rejected', target: 'account' }, en)).toBe('Failed to add account. Try again.')
  })

  it('dispatches DSH_X_PROFILE_TO_ACCOUNT_MONITOR even immediately after clicking a tweet share button', async () => {
    window.history.pushState({}, '', '/KOF97AI')
    document.documentElement.lang = 'zh-CN'
    document.body.innerHTML = `
      <article id="pinned">
        <a href="/KOF97AI/status/2137494587354874351">1h</a>
        <button id="tweet-share" data-engagement-action="share" aria-label="分享">分享</button>
      </article>
      <button id="profile-more-btn" data-testid="userActions" aria-haspopup="menu">...</button>
    `
    const sent: Array<Record<string, unknown>> = []
    const globalChrome = globalThis as typeof globalThis & { chrome?: unknown }
    const prevChrome = globalChrome.chrome
    const sendMessage = vi.fn(async (msg: Record<string, unknown>) => {
      sent.push(msg)
      return { ok: true, result: { ok: true, code: 'saved', target: 'account', handle: '@KOF97AI' } }
    })
    globalChrome.chrome = {
      runtime: {
        id: 'test-ext-id',
        sendMessage: sendMessage as unknown as typeof chrome.runtime.sendMessage,
      },
    }

    const handle = initTwitterShareMenu(document)
    try {
      // Simulate user clicking a tweet share button right before opening the profile More menu.
      document.getElementById('tweet-share')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
      document.getElementById('tweet-share')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      const wrap = document.createElement('div')
      wrap.innerHTML = profileMoreMenuHtml({ id: 'profile-menu-open', handle: 'KOF97AI' })
      const menu = wrap.firstElementChild as HTMLElement
      document.body.appendChild(wrap)
      await new Promise((resolve) => setTimeout(resolve, 20))

      const injected = menu.querySelector<HTMLElement>(`[${SHARE_INSPIRATION_ATTR}="1"]`)
      expect(injected).not.toBeNull()
      injected!.click()
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(sent).toEqual([
        {
          type: X_PROFILE_TO_ACCOUNT_MONITOR_MESSAGE,
          payload: { url: 'https://x.com/KOF97AI', handle: 'KOF97AI' },
        },
      ])
      expect(document.getElementById('omnimux-x-share-toast')?.textContent).toBe('已加入账号监控：@KOF97AI')
    } finally {
      handle?.dispose()
      globalChrome.chrome = prevChrome
    }
  })
})
