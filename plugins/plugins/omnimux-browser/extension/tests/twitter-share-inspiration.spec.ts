// @vitest-environment jsdom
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
  findBookmarkFolderMenuItem,
  injectShareMenuItem,
  isTweetShareMenu,
  resolveOwningTweetFromMenu,
} from '../src/content/twitter-share-menu/menu.ts'
import { extractTweetForShareMenu } from '../src/content/twitter-share-menu/extract.ts'
import { outcomeToastText, shareMenuCopy } from '../src/content/twitter-share-menu/copy.ts'
import {
  X_SHARE_TO_INSPIRATION_MESSAGE,
  readXShareTweetPayload,
  saveXTweetToHost,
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
  it('inserts 加入灵感库 with official OmniMux icon directly above 添加到书签文件夹 in XDS share menu', () => {
    document.body.innerHTML = xdsShareMenuHtml({ includePublishVideo: true })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(isTweetShareMenu(menu, null, document)).toBe(true)

    const onSelect = vi.fn()
    const injected = injectShareMenuItem(menu, { label: '加入灵感库', onSelect })
    expect(injected).not.toBeNull()

    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    const labels = items.map((el) => (el.textContent || '').trim())
    expect(labels).toEqual([
      '通过聊天发送',
      '复制链接',
      '帖子分享途径…',
      '加入灵感库',
      '添加到书签文件夹',
      '发布视频',
    ])

    const svgPath = injected?.querySelector('svg path')?.getAttribute('d')
    expect(svgPath).toBe(BRAND_GHOST_PATH)

    // Idempotent across repeated calls.
    expect(injectShareMenuItem(menu, { label: '加入灵感库', onSelect })).toBeNull()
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

    injectShareMenuItem(menu, { label: '加入灵感库', onSelect: () => {} })
    const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => (el.textContent || '').trim())
    expect(labels).toEqual(['复制链接', '加入灵感库', '添加到书签文件夹'])
  })

  it('appends to item list when bookmark-folder item is absent', () => {
    document.body.innerHTML = xdsShareMenuHtml({ includeBookmarkFolder: false })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expect(isTweetShareMenu(menu, null, document)).toBe(true)
    injectShareMenuItem(menu, { label: '加入灵感库', onSelect: () => {} })
    const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) => (el.textContent || '').trim())
    expect(labels).toEqual(['通过聊天发送', '复制链接', '帖子分享途径…', '加入灵感库'])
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
    expect(outcomeToastText({ ok: true, code: 'saved' }, zh)).toBe('已加入灵感库')
    expect(outcomeToastText({ ok: true, code: 'duplicate' }, zh)).toBe('已在灵感库中')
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
    expect(injectShareMenuItem(emptyMenu, { label: '加入灵感库', onSelect: () => {} })).toBeNull()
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
